/**
 * server/security.ts
 * ------------------------------------------------------------------
 * Modulen keamanan terpusat untuk API KinetikFlow:
 *  - Sesi/scope per klien (isolasi data lintas user)          [K1]
 *  - Rate limiter per IP (anti-abuse & anti-DoS)              [K3]
 *  - Guard SSRF (blocklist IP privat/metadata + DNS check)    [K2]
 *  - guardedFetch: timeout, redirect manual tervalidasi, cap ukuran body
 *  - Security headers dasar (nosniff, referrer-policy)        [K6]
 */
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import type {
  NextFunction,
  Request,
  RequestHandler,
  Response as ExpressResponse,
} from 'express';

/* ============================================================
 * 1. Scope sesi (isolasi data per klien)
 * ============================================================ */

export interface ScopeStore {
  scopeToken: string;
  /** Workflow milik scope ini saja (tidak bisa diakses scope lain). */
  workflows: Map<string, import('../src/types/workflow').WorkflowDefinition>;
  /** Riwayat eksekusi milik scope ini saja (maks 50). */
  executions: import('../src/types/workflow').ExecutionRun[];
  /** Timestamp eksekusi 24/7 terakhir per workflow. */
  lastScheduledRunAt: Map<string, number>;
  /** Workflow yang sedang berjalan (anti tumpang-tindih scheduler). */
  runningWorkflows: Set<string>;
  createdAt: number;
  /** Aktivitas terakhir scope; dipakai untuk TTL/eviction. */
  lastSeenAt: number;
  /** UID Firebase terverifikasi, atau null untuk sesi tamu. */
  ownerUid: string | null;
  ownerEmail: string | null;
}

export const MAX_WORKFLOWS_PER_SCOPE = 50;
export const MAX_ACTIVE_24X7_PER_SCOPE = 3;
export const MAX_ACTIVE_24X7_GLOBAL = 12;
export const MAX_EXECUTIONS_PER_SCOPE = 50;
/** Batas scope in-memory dan TTL idle untuk mencegah memory leak. */
export const MAX_SCOPES = 500;
export const SCOPE_IDLE_TTL_MS = 24 * 60 * 60 * 1000;

export interface ScopedRequest extends Request {
  scope: ScopeStore;
}

/** Middleware: set req.scope (dipakai sebagai cast, bukan global augmentation). */
export function attachScope(scope: ScopeStore): RequestHandler {
  return (req, _res, next) => {
    (req as ScopedRequest).scope = scope;
    next();
  };
}

export function getScope(req: Request): ScopeStore {
  const scope = (req as ScopedRequest).scope;
  if (!scope) {
    throw new Error('Scope tidak tersedia pada request ini.');
  }
  return scope;
}

export function issueScopeToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

/* ============================================================
 * 2. Rate limiter (sliding window per IP, in-memory)
 * ============================================================ */

const hitBuckets = new Map<string, number[]>();

// Bersihkan bucket yang idle tiap 5 menit agar tidak bocor memori.
const cleanupTimer = setInterval(() => {
  const cutoff = Date.now() - 10 * 60_000;
  for (const [key, hits] of hitBuckets) {
    if (hits.length === 0 || hits[hits.length - 1] < cutoff) {
      hitBuckets.delete(key);
    }
  }
}, 5 * 60_000);
cleanupTimer.unref?.();

export interface RateLimitOptions {
  windowMs: number;
  max: number;
  /** Préfix kunci bucket (mis. 'session', 'run'). */
  key?: string;
}

export function rateLimit(opts: RateLimitOptions): RequestHandler {
  return (req: Request, res: ExpressResponse, next: NextFunction) => {
    const now = Date.now();
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const bucketKey = `${opts.key ?? 'global'}|${ip}`;
    const hits = (hitBuckets.get(bucketKey) ?? []).filter((t) => now - t < opts.windowMs);

    if (hits.length >= opts.max) {
      const retryAfterSec = Math.ceil((hits[0] + opts.windowMs - now) / 1000);
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: `Terlalu banyak permintaan. Coba lagi dalam ${retryAfterSec} detik.`,
      });
      return;
    }

    hits.push(now);
    hitBuckets.set(bucketKey, hits);
    next();
  };
}

/* ============================================================
 * 3. Guard SSRF
 * ============================================================ */

/** Endpoint sandbox internal yang BOLEH dipanggil sendiri (self-call relatif). */
const SELF_SANDBOX_PATH_RE = /^\/api\/(sandbox\/[a-z0-9-]+|health)\/?$/;

export function isSelfSandboxPath(rawPath: string): boolean {
  return SELF_SANDBOX_PATH_RE.test(rawPath.trim());
}

function isPrivateOrReservedIp(ip: string): boolean {
  // IPv6-mapped IPv4 → periksa bagian IPv4-nya.
  const mapped = ip.toLowerCase().startsWith('::ffff:') ? ip.slice(7) : ip;

  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(mapped)) {
    const [a, b] = mapped.split('.').map(Number);
    if (a === undefined || b === undefined) return true;
    if (a === 0 || a === 10 || a === 127) return true; // current network, private, loopback
    if (a === 169 && b === 254) return true; // link-local + cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // private
    if (a === 192 && b === 168) return true; // private
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
    if (a === 192 && b === 0) return true; // IETF protocol assignments
    if (a === 198 && b === 51) return true; // documentation
    if (a === 203 && b === 0) return true; // documentation
    if (a >= 224) return true; // multicast + reserved
    return false;
  }

  const lower = mapped.toLowerCase();
  if (lower === '::' || lower === '::1') return true;
  if (lower.startsWith('fe80') || lower.startsWith('fc') || lower.startsWith('fd')) return true;
  if (lower.startsWith('2') || lower.startsWith('e')) {
    // Global unicast IPv6ffff... sudah ditangani; multicast ff00::/8 diawali 'ff'
  }
  if (lower.startsWith('ff')) return true; // multicast
  return false;
}

/**
 * Validasi URL outbound: hanya http/https, tanpa kredensial,
 * hostname tidak boleh loopback/localhost, dan SEMUA alamat DNS yang
 * di-resolve harus alamat publik (bukan privat/reserved).
 */
export async function assertSafeExternalUrl(rawUrl: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('URL endpoint tidak valid.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Hanya skema http:// dan https:// yang diizinkan.');
  }
  if (url.username || url.password) {
    throw new Error('Kredensial di dalam URL tidak diizinkan.');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) {
    throw new Error('Hostname internal/localhost diblokir (SSRF guard).');
  }

  let addresses: Array<{ address: string }>;
  try {
    addresses = await dns.lookup(host, { all: true });
  } catch {
    throw new Error('Hostname endpoint tidak dapat di-resolve.');
  }
  if (addresses.length === 0) {
    throw new Error('Hostname endpoint tidak memiliki alamat DNS.');
  }
  for (const entry of addresses) {
    if (isPrivateOrReservedIp(entry.address)) {
      throw new Error(
        'Target endpoint resolve ke alamat privat/internal yang diblokir (SSRF guard).',
      );
    }
  }
  return url;
}

/**
 * Resolusi URL node/proxy:
 *  - Path relatif ("/api/...") hanya boleh target sandbox internal server ini.
 *  - URL absolut wajib lolos guard SSRF.
 */
export async function resolveOutboundUrl(rawUrl: string, selfBase: string): Promise<string> {
  const trimmed = rawUrl.trim();
  if (trimmed.startsWith('/')) {
    if (!isSelfSandboxPath(trimmed)) {
      throw new Error(
        'Path relatif hanya diizinkan untuk endpoint sandbox internal (/api/sandbox/* atau /api/health).',
      );
    }
    return `${selfBase}${trimmed}`;
  }
  await assertSafeExternalUrl(trimmed);
  return trimmed;
}

/* ============================================================
 * 4. guardedFetch — fetch aman dengan timeout + redirect tervalidasi
 * ============================================================ */

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export interface GuardedFetchOptions {
  timeoutMs?: number;
  maxRedirects?: number;
  /** True bila URL dijamin dibuat sendiri oleh server (self sandbox call). */
  trustedSelf?: boolean;
}

/**
 * Fetch dengan:
 *  - validasi SSRF per hop (kecuali self-call terpercaya),
 *  - redirect MANUAL (maks 3 hop, tiap hop divalidasi ulang),
 *  - timeout AbortSignal per hop.
 */
export async function guardedFetch(
  initialUrl: string,
  init: RequestInit,
  opts: GuardedFetchOptions = {},
): Promise<globalThis.Response> {
  const { timeoutMs = 15_000, maxRedirects = 3, trustedSelf = false } = opts;
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (!trustedSelf) {
      await assertSafeExternalUrl(currentUrl);
    }
    const resp = await fetch(currentUrl, {
      ...init,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (REDIRECT_STATUSES.has(resp.status)) {
      const location = resp.headers.get('location');
      // Konsumsi body agar socket tidak menggantung.
      await resp.text().catch(() => '');
      if (!location) return resp;
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }
    return resp;
  }
  throw new Error('Terlalu banyak redirect (maks 3 hop).');
}

/**
 * Baca body dengan batas ukuran secara streaming. Berhenti mengunduh setelah
 * maxBytes sehingga respons jahat tidak memenuhi memori server.
 */
export async function readBodyCapped(
  resp: globalThis.Response,
  maxBytes = 1_000_000,
): Promise<string> {
  if (!resp.body) return '';
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const remaining = maxBytes - total;
      chunks.push(value.byteLength > remaining ? value.slice(0, remaining) : value);
      total += Math.min(value.byteLength, remaining);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

/* ============================================================
 * 5. Security headers dasar
 * ============================================================
 * Catatan: CSP & X-Frame-Options sengaja TIDAK dipasang karena aplikasi
 * di-embed pada iframe preview sandbox dan memerlukan koneksi HMR Vite.
 * Tambahkan keduanya saat deployment produksi di belakang domain sendiri.
 */
export const securityHeaders: RequestHandler = (_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  );
  next();
};
/**
 * src/lib/api.ts
 * ------------------------------------------------------------------
 * Klien API ter-scope untuk backend Express KinetikFlow.
 *
 * - Setiap browser/perangkat memperoleh scope token dari POST /api/session
 *   dan mengirimkannya via header X-KF-Scope pada semua panggilan API.
 * - Jika server restart (token tidak valid → 401), sesi baru dibuat
 *   otomatis dan request di-retry satu kali.
 * Ini memastikan data workflow/eksekusi terisolasi per klien. [K1]
 */

const SCOPE_STORAGE_KEY = 'kinetikflow_scope_v1';

let cachedToken: string | null = null;
let pendingSession: Promise<string> | null = null;

function readStoredToken(): string | null {
  try {
    const stored = localStorage.getItem(SCOPE_STORAGE_KEY);
    return stored && stored.length >= 32 ? stored : null;
  } catch {
    return null;
  }
}

async function createSession(): Promise<string> {
  const resp = await fetch('/api/session', { method: 'POST' });
  if (!resp.ok) {
    throw new Error('Gagal membuat sesi server KinetikFlow.');
  }
  const data = (await resp.json()) as { scopeToken?: string };
  if (!data.scopeToken) {
    throw new Error('Respons sesi server tidak valid.');
  }
  cachedToken = data.scopeToken;
  try {
    localStorage.setItem(SCOPE_STORAGE_KEY, data.scopeToken);
  } catch {
    // private mode / storage penuh — tetap lanjut dengan token in-memory
  }
  return data.scopeToken;
}

/** Pastikan sesi scope tersedia (dibuat sekali, di-cache). */
export function ensureScope(forceNew = false): Promise<string> {
  if (!forceNew && cachedToken) return Promise.resolve(cachedToken);
  if (!forceNew) {
    const stored = readStoredToken();
    if (stored) {
      cachedToken = stored;
      return Promise.resolve(stored);
    }
  }
  if (!pendingSession) {
    pendingSession = createSession().finally(() => {
      pendingSession = null;
    });
  }
  return pendingSession;
}

/** Buang token tersimpan (dipanggil saat menerima 401). */
export function invalidateScope(): void {
  cachedToken = null;
  try {
    localStorage.removeItem(SCOPE_STORAGE_KEY);
  } catch {
    // abaikan
  }
}

function fetchWithScope(path: string, token: string, init: RequestInit): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('X-KF-Scope', token);
  return fetch(path, { ...init, headers });
}

/**
 * fetch() ke API backend dengan header scope otomatis + retry saat 401
 * (sesi kedaluwarsa setelah restart server).
 */
export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  let token = await ensureScope();
  let resp = await fetchWithScope(path, token, init);

  if (resp.status === 401) {
    invalidateScope();
    token = await ensureScope(true);
    resp = await fetchWithScope(path, token, init);
  }
  return resp;
}

/** Helper convenience: apiFetch + parse JSON + lempar error API bila !ok. */
export async function apiJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const resp = await apiFetch(path, init);
  const data = await resp.json().catch(() => null);
  if (!resp.ok) {
    const message =
      (data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
        ? data.error
        : null) || `Permintaan gagal (HTTP ${resp.status}).`;
    throw new Error(message);
  }
  return data as T;
}
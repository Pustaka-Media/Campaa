/**
 * src/lib/api.ts
 * ------------------------------------------------------------------
 * Klien API ter-scope + terikat identitas untuk backend KinetikFlow.
 *
 * - Scope token disimpan per identitas (Firebase UID atau tamu), sehingga
 *   logout/login akun lain tidak mewarisi scope, workflow, atau executions.
 * - Setiap request akun mengirim Firebase ID token; server memverifikasi
 *   UID-nya terhadap pemilik scope (scope token saja tidak cukup).
 * - Jika server restart (token tidak valid → 401), sesi baru dibuat
 *   otomatis dan request di-retry satu kali.
 */
import { auth } from './firebase';

const SCOPE_STORAGE_PREFIX = 'kinetikflow_scope_v2';
const LEGACY_SCOPE_KEY = 'kinetikflow_scope_v1';

let cachedToken: string | null = null;
let cachedIdentity: string | null = null;
let pendingSession: Promise<string> | null = null;
let pendingIdentity: string | null = null;

function identityKey(): string {
  const uid = auth.currentUser?.uid;
  return uid ? `uid:${uid}` : 'guest';
}

function storageKey(identity: string): string {
  return `${SCOPE_STORAGE_PREFIX}:${identity}`;
}

function readStoredToken(identity: string): string | null {
  try {
    const stored = localStorage.getItem(storageKey(identity));
    return stored && stored.length >= 32 ? stored : null;
  } catch {
    return null;
  }
}

function storeToken(identity: string, token: string): void {
  try {
    localStorage.setItem(storageKey(identity), token);
  } catch {
    // private mode / storage penuh — tetap lanjut dengan token in-memory
  }
}

async function createSession(identity: string, forceTokenRefresh: boolean): Promise<string> {
  const headers = new Headers();
  const user = auth.currentUser;
  if (user) {
    // Token hanya berasal dari Firebase Auth SDK, tidak pernah dari input UI.
    const idToken = await user.getIdToken(forceTokenRefresh);
    headers.set('Authorization', `Bearer ${idToken}`);
  }

  if (identityKey() !== identity) throw new Error('Identitas berubah selama permintaan.');
  const resp = await fetch('/api/session', { method: 'POST', headers });
  if (!resp.ok) {
    const data = (await resp.json().catch(() => null)) as { error?: string } | null;
    throw new Error(data?.error || 'Gagal membuat sesi server KinetikFlow.');
  }
  const data = (await resp.json()) as { scopeToken?: string };
  if (!data.scopeToken) {
    throw new Error('Respons sesi server tidak valid.');
  }
  if (identityKey() !== identity) throw new Error('Identitas berubah selama permintaan.');
  cachedToken = data.scopeToken;
  cachedIdentity = identity;
  storeToken(identity, data.scopeToken);
  return data.scopeToken;
}

/** Pastikan scope untuk identitas aktif tersedia (dibuat sekali per identitas). */
export function ensureScope(forceNew = false): Promise<string> {
  const identity = identityKey();

  if (!forceNew && cachedToken && cachedIdentity === identity) {
    return Promise.resolve(cachedToken);
  }
  if (!forceNew) {
    const stored = readStoredToken(identity);
    if (stored) {
      cachedToken = stored;
      cachedIdentity = identity;
      return Promise.resolve(stored);
    }
  }

  if (!pendingSession || pendingIdentity !== identity) {
    pendingIdentity = identity;
    const session = createSession(identity, forceNew).finally(() => {
      if (pendingSession === session) {
        pendingSession = null;
        pendingIdentity = null;
      }
    });
    pendingSession = session;
  }
  return pendingSession;
}

/** Buang scope identitas aktif dari memori dan localStorage. */
export function invalidateScope(): void {
  const identity = cachedIdentity ?? identityKey();
  cachedToken = null;
  cachedIdentity = null;
  try {
    localStorage.removeItem(storageKey(identity));
  } catch {
    // abaikan
  }
}

/** Reset cache saat Firebase Auth berganti pengguna. */
export function resetScopeCache(): void {
  cachedToken = null;
  cachedIdentity = null;
  pendingSession = null;
  pendingIdentity = null;
}

/** Hapus scope token milik UID tertentu (atau tamu) saat logout. */
export function purgeScopeForIdentity(uid: string | null): void {
  const identity = uid ? `uid:${uid}` : 'guest';
  try {
    localStorage.removeItem(storageKey(identity));
  } catch {
    // abaikan
  }
  if (cachedIdentity === identity) {
    cachedToken = null;
    cachedIdentity = null;
  }
}

/** Bersihkan token format lama yang tidak terikat identitas. */
export function clearLegacyScopeStorage(): void {
  try {
    localStorage.removeItem(LEGACY_SCOPE_KEY);
  } catch {
    // abaikan
  }
}

async function fetchWithScope(
  path: string,
  token: string,
  init: RequestInit,
  identity: string,
  forceTokenRefresh = false,
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('X-KF-Scope', token);
  const user = auth.currentUser;
  if (user) {
    const idToken = await user.getIdToken(forceTokenRefresh);
    headers.set('Authorization', `Bearer ${idToken}`);
  }
  if (identityKey() !== identity) throw new Error('Identitas berubah selama permintaan.');
  const response = await fetch(path, { ...init, headers });
  if (identityKey() !== identity) throw new Error('Identitas berubah selama permintaan.');
  return response;
}

/**
 * fetch() ke API backend dengan scope + identitas otomatis. Retry sekali
 * dengan refresh Firebase ID token bila sesi/token ditolak server.
 */
export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const identity = identityKey();
  let token = await ensureScope();
  let resp = await fetchWithScope(path, token, init, identity);

  if (resp.status === 401) {
    invalidateScope();
    token = await ensureScope(true);
    resp = await fetchWithScope(path, token, init, identity, true);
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

/**
 * server/store.ts
 * ------------------------------------------------------------------
 * Penyimpanan runtime in-memory dengan isolasi per scope, identitas
 * pemilik (Firebase UID untuk akun), TTL idle, dan batas jumlah scope.
 * Scheduler hanya menjalankan workflow berbasis trigger jadwal.
 */
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { ExecutionRun, WorkflowDefinition } from '../src/types/workflow';
import {
  issueScopeToken,
  MAX_ACTIVE_24X7_GLOBAL,
  MAX_ACTIVE_24X7_PER_SCOPE,
  MAX_EXECUTIONS_PER_SCOPE,
  MAX_SCOPES,
  MAX_WORKFLOWS_PER_SCOPE,
  SCOPE_IDLE_TTL_MS,
  type ScopeStore,
} from './security';
import {
  verifyFirebaseIdToken,
  type VerifiedFirebaseIdentity,
} from './auth';

const scopes = new Map<string, ScopeStore>();

export interface ScopeOwner {
  uid: string;
  email?: string | null;
}

export type FirebaseTokenVerifier = (
  idToken: string,
) => Promise<VerifiedFirebaseIdentity>;

/** Hapus scope yang idle agar Map tidak tumbuh tanpa batas. */
export function pruneScopes(now = Date.now()): void {
  for (const [token, scope] of scopes) {
    if (now - scope.lastSeenAt > SCOPE_IDLE_TTL_MS) {
      scopes.delete(token);
    }
  }
}

export function findScopeByOwnerUid(uid: string): ScopeStore | undefined {
  pruneScopes();
  for (const scope of scopes.values()) {
    if (scope.ownerUid === uid) {
      scope.lastSeenAt = Date.now();
      return scope;
    }
  }
  return undefined;
}

/**
 * Buat scope bersih. Tidak ada seed workflow/eksekusi otomatis: semua
 * workflow harus berasal dari tindakan eksplisit pengguna. Scope akun
 * terikat ke UID Firebase terverifikasi dan dipakai ulang lintas perangkat.
 */
export function createScope(owner: ScopeOwner | null = null): ScopeStore | null {
  pruneScopes();
  if (owner) {
    const existing = findScopeByOwnerUid(owner.uid);
    if (existing) return existing;
  }
  // Jangan evict sesi lain yang masih aktif ketika kapasitas penuh.
  if (scopes.size >= MAX_SCOPES) return null;

  const now = Date.now();
  const scope: ScopeStore = {
    scopeToken: issueScopeToken(),
    workflows: new Map(),
    executions: [],
    lastScheduledRunAt: new Map(),
    runningWorkflows: new Set(),
    createdAt: now,
    lastSeenAt: now,
    ownerUid: owner?.uid ?? null,
    ownerEmail: owner?.email ?? null,
  };
  scopes.set(scope.scopeToken, scope);
  return scope;
}

export function getScopeByToken(token: string | undefined): ScopeStore | undefined {
  if (!token) return undefined;
  const scope = scopes.get(token);
  if (!scope) return undefined;
  if (Date.now() - scope.lastSeenAt > SCOPE_IDLE_TTL_MS) {
    scopes.delete(token);
    return undefined;
  }
  return scope;
}

/** Hentikan seluruh state runtime lalu hapus scope (dipakai saat logout). */
export function destroyScope(token: string | undefined): boolean {
  if (!token) return false;
  const scope = scopes.get(token);
  if (scope) {
    scope.workflows.clear();
    scope.executions = [];
    scope.lastScheduledRunAt.clear();
    scope.runningWorkflows.clear();
  }
  return scopes.delete(token);
}

/** Cari workflow publik berdasarkan webhook key (bukan scope token). */
export function findWorkflowByWebhookKey(
  key: string,
): { scope: ScopeStore; workflow: WorkflowDefinition } | undefined {
  pruneScopes();
  for (const scope of scopes.values()) {
    for (const workflow of scope.workflows.values()) {
      if (workflow.webhookKey === key) {
        scope.lastSeenAt = Date.now();
        return { scope, workflow };
      }
    }
  }
  return undefined;
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  const value = Array.isArray(header) ? header[0] : header;
  if (!value) return null;
  const match = /^Bearer\s+(.+)$/i.exec(value.trim());
  return match?.[1]?.trim() || null;
}

/**
 * Middleware autentikasi scope + identitas.
 *
 * - Scope akun WAJIB disertai Firebase ID token yang valid dan UID-nya
 *   harus sama dengan pemilik scope. Scope token saja tidak cukup.
 * - Scope tamu hanya boleh dipakai tanpa Authorization header.
 * - Token akun tidak boleh dipakai pada scope tamu (mencegah data
 *   tamu dan akun tercampur).
 */
export function createRequireScope(
  verify: FirebaseTokenVerifier = verifyFirebaseIdToken,
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      const header = req.headers['x-kf-scope'];
      const token = Array.isArray(header) ? header[0] : header;
      const scope = getScopeByToken(typeof token === 'string' ? token : undefined);
      if (!scope) {
        res.status(401).json({
          error:
            'Sesi server tidak valid atau sudah kedaluwarsa (server mungkin restart). Muat ulang aplikasi untuk membuat sesi baru.',
          code: 'SCOPE_INVALID',
        });
        return;
      }

      const idToken = extractBearerToken(req);
      let identity: VerifiedFirebaseIdentity | null = null;
      if (idToken) {
        try {
          identity = await verify(idToken);
        } catch {
          res.status(401).json({
            error: 'Token identitas Firebase tidak valid atau sudah kedaluwarsa.',
            code: 'AUTH_INVALID',
          });
          return;
        }
      }

      if (scope.ownerUid) {
        if (!identity) {
          res.status(401).json({
            error: 'Scope ini milik akun dan memerlukan token identitas Firebase.',
            code: 'AUTH_REQUIRED',
          });
          return;
        }
        if (identity.uid !== scope.ownerUid) {
          res.status(403).json({
            error: 'Identitas akun tidak cocok dengan pemilik scope.',
            code: 'SCOPE_OWNER_MISMATCH',
          });
          return;
        }
        scope.ownerEmail = identity.email;
      } else if (identity) {
        res.status(403).json({
          error: 'Scope tamu tidak dapat dipakai oleh sesi akun. Buat sesi akun baru.',
          code: 'GUEST_SCOPE_MISMATCH',
        });
        return;
      }

      scope.lastSeenAt = Date.now();
      (req as Request & { scope?: ScopeStore }).scope = scope;
      next();
    })().catch(() => {
      if (!res.headersSent) {
        res.status(500).json({ error: 'Gagal memverifikasi sesi dan identitas.' });
      }
    });
  };
}

export const requireScope = createRequireScope();

export function readScopeFrom(req: Request): ScopeStore | undefined {
  return (req as Request & { scope?: ScopeStore }).scope;
}

/* ============================================================
 * Batas kuota (quota guards)
 * ============================================================ */

export function countScopeWorkflows(scope: ScopeStore): number {
  return scope.workflows.size;
}

export function countScopeActive(scope: ScopeStore): number {
  let n = 0;
  for (const wf of scope.workflows.values()) if (wf.active24x7) n++;
  return n;
}

export function countGlobalActive(): number {
  pruneScopes();
  let n = 0;
  for (const scope of scopes.values()) n += countScopeActive(scope);
  return n;
}

export function canActivate24x7(scope: ScopeStore): boolean {
  if (countScopeActive(scope) >= MAX_ACTIVE_24X7_PER_SCOPE) return false;
  if (countGlobalActive() >= MAX_ACTIVE_24X7_GLOBAL) return false;
  return true;
}

export const SCOPE_LIMITS = {
  MAX_WORKFLOWS_PER_SCOPE,
  MAX_ACTIVE_24X7_PER_SCOPE,
  MAX_ACTIVE_24X7_GLOBAL,
  MAX_EXECUTIONS_PER_SCOPE,
  MAX_SCOPES,
  SCOPE_IDLE_TTL_MS,
};

/* ============================================================
 * Simpan riwayat eksekusi (per scope, cap 50)
 * ============================================================ */

export function pushExecution(scope: ScopeStore, execution: ExecutionRun): void {
  scope.executions.unshift(execution);
  if (scope.executions.length > MAX_EXECUTIONS_PER_SCOPE) {
    scope.executions.length = MAX_EXECUTIONS_PER_SCOPE;
  }
}

/* ============================================================
 * Scheduler 24/7 — tick 10 detik
 * ============================================================ */

export type DagExecutor = (
  scope: ScopeStore,
  workflow: WorkflowDefinition,
  triggerSource: 'manual' | 'scheduler_24x7' | 'webhook',
  customPayload?: Record<string, unknown>,
) => Promise<ExecutionRun>;

export function isScheduleDriven(workflow: WorkflowDefinition): boolean {
  const triggers = workflow.nodes.filter((n) => n.category === 'trigger');
  if (triggers.length === 0) return workflow.triggerType === 'schedule';
  return triggers.some((node) => node.config.triggerKind === 'schedule');
}

/** Satu tick scheduler; diekspor agar perilaku dapat diuji deterministik. */
export function runSchedulerTick(execute: DagExecutor, now = Date.now()): void {
  pruneScopes(now);
  for (const scope of scopes.values()) {
    for (const wf of scope.workflows.values()) {
      if (!wf.active24x7 || !isScheduleDriven(wf)) continue;
      if (scope.runningWorkflows.has(wf.id)) continue;
      const intervalMs = Math.min(86_400, Math.max(10, wf.scheduleIntervalSec || 45)) * 1000;
      const lastRun = scope.lastScheduledRunAt.get(wf.id) ?? 0;
      if (now - lastRun < intervalMs) continue;

      scope.lastSeenAt = now;
      scope.lastScheduledRunAt.set(wf.id, now);
      scope.runningWorkflows.add(wf.id);
      void execute(scope, wf, 'scheduler_24x7')
        .catch((err) => {
          console.error(`[scheduler] Eksekusi 24/7 "${wf.name}" gagal:`, err);
        })
        .finally(() => {
          scope.runningWorkflows.delete(wf.id);
        });
    }
  }
}

export function startScheduler(execute: DagExecutor): NodeJS.Timeout {
  const timer = setInterval(() => runSchedulerTick(execute), 10_000);
  timer.unref?.();
  return timer;
}

export function scopeCount(): number {
  pruneScopes();
  return scopes.size;
}

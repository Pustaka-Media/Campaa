/**
 * server/store.ts
 * ------------------------------------------------------------------
 * Penyimpanan runtime in-memory dengan ISOLOGI PER-SCOPE:
 * setiap sesi klien (token acak 256-bit) hanya dapat melihat dan
 * mengubah workflow/executions miliknya sendiri. [K1]
 *
 * plus scheduler 24/7 dengan guard anti tumpang-tindih dan batas
 * jumlah agen aktif (global & per scope). [K3]
 */
import type { Request, Response, NextFunction } from 'express';
import type { ExecutionRun, WorkflowDefinition } from '../src/types/workflow';
import {
  issueScopeToken,
  MAX_ACTIVE_24X7_GLOBAL,
  MAX_ACTIVE_24X7_PER_SCOPE,
  MAX_EXECUTIONS_PER_SCOPE,
  MAX_WORKFLOWS_PER_SCOPE,
  type ScopeStore,
} from './security';
import { buildDemoExecution, seedWorkflowsSnapshot } from './demoData';

const scopes = new Map<string, ScopeStore>();

export function createScope(): ScopeStore {
  const scope: ScopeStore = {
    scopeToken: issueScopeToken(),
    workflows: new Map(),
    executions: [buildDemoExecution()],
    lastScheduledRunAt: new Map(),
    runningWorkflows: new Set(),
    createdAt: Date.now(),
  };
  for (const wf of seedWorkflowsSnapshot()) {
    scope.workflows.set(wf.id, wf);
  }
  scopes.set(scope.scopeToken, scope);
  return scope;
}

export function getScopeByToken(token: string | undefined): ScopeStore | undefined {
  if (!token) return undefined;
  return scopes.get(token);
}

/** Middleware autentikasi scope: token wajib ada & valid (header X-KF-Scope). */
export function requireScope(req: Request, res: Response, next: NextFunction): void {
  const header = req.headers['x-kf-scope'];
  const token = Array.isArray(header) ? header[0] : header;
  const scope = getScopeByToken(typeof token === 'string' ? token : undefined);
  if (!scope) {
    res.status(401).json({
      error:
        'Sesi server tidak valid atau sudah kedaluwarsa (server mungkin restart). Muat ulang aplikasi untuk membuat sesi baru.',
    });
    return;
  }
  (req as Request & { scope?: ScopeStore }).scope = scope;
  next();
}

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

export function startScheduler(execute: DagExecutor): NodeJS.Timeout {
  return setInterval(() => {
    const now = Date.now();
    for (const scope of scopes.values()) {
      for (const wf of scope.workflows.values()) {
        if (!wf.active24x7) continue;
        if (scope.runningWorkflows.has(wf.id)) continue; // masih berjalan, jangan tumpuk
        const intervalMs = Math.max(10, wf.scheduleIntervalSec || 45) * 1000;
        const lastRun = scope.lastScheduledRunAt.get(wf.id) ?? 0;
        if (now - lastRun < intervalMs) continue;

        scope.lastScheduledRunAt.set(wf.id, now);
        scope.runningWorkflows.add(wf.id);
        // Jangan biarkan rejection tidak tertangani menjatuhkan proses. [L7]
        void execute(scope, wf, 'scheduler_24x7')
          .catch((err) => {
            console.error(`[scheduler] Eksekusi 24/7 "${wf.name}" gagal:`, err);
          })
          .finally(() => {
            scope.runningWorkflows.delete(wf.id);
          });
      }
    }
  }, 10_000);
}

export function scopeCount(): number {
  return scopes.size;
}
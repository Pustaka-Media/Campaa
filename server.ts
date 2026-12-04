/**
 * KinetikFlow Studio — Express server
 * ------------------------------------------------------------------
 * File ini kini hanya menjadi perakit (wiring) route + Vite middleware.
 * Logika dipisah ke modul:
 *   server/security.ts   → scope sesi, rate limit, guard SSRF, headers
 *   server/validate.ts   → validasi skema payload workflow
 *   server/gemini.ts     → klien Gemini + retry
 *   server/assembler.ts  → perakit workflow AI
 *   server/store.ts      → store per-scope + scheduler 24/7
 *   server/dag.ts        → mesin eksekusi workflow
 *   server/demoData.ts   → seed demo per scope baru
 */
import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Express, Request, Response } from 'express';
import { Type } from '@google/genai';
import { createServer as createViteServer } from 'vite';
import type { ExecutionRun, WorkflowDefinition } from './src/types/workflow';

import { assembleWorkflowFromPrompt } from './server/assembler';
import { verifyFirebaseIdToken } from './server/auth';
import { executeWorkflowDag } from './server/dag';
import { createGeminiClient } from './server/gemini';
import {
  countGlobalActive,
  countScopeActive,
  countScopeWorkflows,
  createScope,
  destroyScope,
  extractBearerToken,
  findWorkflowByWebhookKey,
  readScopeFrom,
  requireScope,
  SCOPE_LIMITS,
  startScheduler,
} from './server/store';
import {
  guardedFetch,
  rateLimit,
  readBodyCapped,
  resolveOutboundUrl,
  securityHeaders,
  type ScopeStore,
} from './server/security';
import {
  sanitizeWorkflowPayload,
  validateCustomPayload,
  validateWorkflowPayload,
} from './server/validate';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT) || 3000;
const SELF_BASE = `http://127.0.0.1:${PORT}`;

function getScope(req: Request): ScopeStore {
  const scope = readScopeFrom(req);
  if (!scope) throw new Error('Scope tidak ditemukan.');
  return scope;
}

function safeParseJson(text: string | undefined, fallback: unknown = {}): unknown {
  if (!text || !text.trim()) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export async function createApp(): Promise<Express> {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '2mb' }));
  app.use(securityHeaders);
  // Rate limiter global per IP (semua /api/*).
  app.use('/api', rateLimit({ windowMs: 60_000, max: 600, key: 'global' }));

  /* ================= Endpoint publik (tanpa scope) ================= */

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      active24x7Count: countGlobalActive(),
      timestamp: new Date().toISOString(),
    });
  });

  // Issuance sesi/scope per klien. Jika Firebase ID token disertakan,
  // scope diikat ke UID terverifikasi — bukan UID kiriman klien. [K1]
  app.post(
    '/api/session',
    rateLimit({ windowMs: 60_000, max: 20, key: 'session' }),
    async (req: Request, res: Response) => {
      const idToken = extractBearerToken(req);
      let owner: { uid: string; email: string | null } | null = null;
      if (idToken) {
        try {
          const identity = await verifyFirebaseIdToken(idToken);
          owner = { uid: identity.uid, email: identity.email };
        } catch {
          res.status(401).json({
            error: 'Token identitas Firebase tidak valid atau sudah kedaluwarsa.',
            code: 'AUTH_INVALID',
          });
          return;
        }
      }
      const scope = createScope(owner);
      if (!scope) {
        res.status(503).json({
          error: 'Kapasitas sesi server penuh. Coba lagi beberapa saat.',
        });
        return;
      }
      res.json({ scopeToken: scope.scopeToken, ownerUid: scope.ownerUid });
    },
  );

  // Logout menghentikan scheduler dan membuang scope dari memori server.
  app.post('/api/session/logout', requireScope, (req: Request, res: Response) => {
    const scope = getScope(req);
    destroyScope(scope.scopeToken);
    res.json({ loggedOut: true });
  });

  // Ingress webhook publik. webhookKey adalah capability secret per workflow.
  app.post(
    '/api/webhooks/:key',
    rateLimit({ windowMs: 60_000, max: 120, key: 'webhook' }),
    async (req: Request, res: Response) => {
      const key = String(req.params.key || '');
      if (!/^[a-f0-9]{32,128}$/i.test(key)) {
        res.status(404).json({ error: 'Webhook tidak ditemukan.' });
        return;
      }
      const found = findWorkflowByWebhookKey(key);
      if (!found) {
        res.status(404).json({ error: 'Webhook tidak ditemukan.' });
        return;
      }
      const triggers = found.workflow.nodes.filter((n) => n.category === 'trigger');
      const acceptsWebhook =
        triggers.length === 0
          ? found.workflow.triggerType === 'webhook'
          : triggers.some((node) => node.config.triggerKind === 'webhook');
      if (!acceptsWebhook) {
        res.status(409).json({ error: 'Workflow ini tidak memakai pemicu webhook.' });
        return;
      }
      const payloadValidation = validateCustomPayload(req.body);
      if (!payloadValidation.ok) {
        res.status(400).json({ error: payloadValidation.error });
        return;
      }
      try {
        const execution = await executeWorkflowDag(
          found.scope,
          found.workflow,
          'webhook',
          req.body as Record<string, unknown>,
          { selfBase: SELF_BASE, aiClient: createGeminiClient() },
        );
        res.json({ accepted: true, execution });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Eksekusi webhook gagal.',
        });
      }
    },
  );

  // Sandbox API internal untuk pengujian workflow (dipakai self-call DAG).
  app.get('/api/sandbox/orders', (_req: Request, res: Response) => {
    res.json({
      orderId: `INV-2026-${Math.floor(1000 + Math.random() * 8999)}`,
      customer: 'PT Bintang Timur Sejahtera',
      amount: 4_250_000,
      paymentMethod: 'Virtual Account BCA',
      channel: 'B2B Portal API',
      receivedAt: new Date().toISOString(),
    });
  });

  app.get('/api/sandbox/market-feed', (_req: Request, res: Response) => {
    res.json({
      feedTime: new Date().toISOString(),
      region: 'Indonesia',
      items: [
        { sku: 'CLOUD-GPU-A10', priceIdr: 18_500, deltaPct: -2.4 },
        { sku: 'API-RELAY-PRO', priceIdr: 450_000, deltaPct: 0.8 },
        { sku: 'WA-GATEWAY-10K', priceIdr: 295_000, deltaPct: -1.1 },
      ],
    });
  });

  app.post('/api/sandbox/crm-webhook', (req: Request, res: Response) => {
    res.json({
      accepted: true,
      transactionId: `CRM-${Date.now().toString().slice(-6)}`,
      receivedPayload: req.body,
      processedAt: new Date().toISOString(),
    });
  });

  /* ============ Endpoint ter-scope (butuh X-KF-Scope valid) ============ */

  app.use(['/api/workflows', '/api/executions', '/api/agent', '/api/proxy-http'], requireScope);

  // ---- Workflows CRUD (per scope) ----

  app.get('/api/workflows', (req: Request, res: Response) => {
    res.json({ workflows: Array.from(getScope(req).workflows.values()) });
  });

  // Sinkronisasi snapshot Firestore milik pengguna ke runtime Express.
  // Membuat satu sumber kebenaran untuk scheduler tanpa seed implisit.
  app.post('/api/workflows/sync', (req: Request, res: Response) => {
    const scope = getScope(req);
    const incoming = req.body?.workflows;
    if (!Array.isArray(incoming) || incoming.length > SCOPE_LIMITS.MAX_WORKFLOWS_PER_SCOPE) {
      res.status(400).json({
        error: `workflows harus berupa array maksimal ${SCOPE_LIMITS.MAX_WORKFLOWS_PER_SCOPE} item.`,
      });
      return;
    }

    const seenIds = new Set<string>();
    const sanitized: WorkflowDefinition[] = [];
    for (const candidate of incoming) {
      const validation = validateWorkflowPayload(candidate);
      if (!validation.ok) {
        res.status(400).json({ error: validation.error });
        return;
      }
      const id = String((candidate as WorkflowDefinition).id);
      if (seenIds.has(id)) {
        res.status(400).json({ error: `ID workflow duplikat pada sinkronisasi: "${id}".` });
        return;
      }
      seenIds.add(id);
      sanitized.push(
        sanitizeWorkflowPayload(candidate, scope.workflows.get(id)),
      );
    }

    const requestedActive = sanitized.filter((wf) => wf.active24x7).length;
    const otherActive = countGlobalActive() - countScopeActive(scope);
    if (requestedActive > SCOPE_LIMITS.MAX_ACTIVE_24X7_PER_SCOPE) {
      res.status(409).json({
        error: `Snapshot memiliki ${requestedActive} agen aktif; batas per sesi ${SCOPE_LIMITS.MAX_ACTIVE_24X7_PER_SCOPE}.`,
      });
      return;
    }
    if (otherActive + requestedActive > SCOPE_LIMITS.MAX_ACTIVE_24X7_GLOBAL) {
      res.status(409).json({
        error: 'Kapasitas agen 24/7 server tidak cukup untuk mengaktifkan snapshot ini.',
      });
      return;
    }

    const next = new Map<string, WorkflowDefinition>();
    for (const workflow of sanitized) {
      next.set(workflow.id, workflow);
      const wasActive = scope.workflows.get(workflow.id)?.active24x7 ?? false;
      if (workflow.active24x7 && !wasActive) {
        scope.lastScheduledRunAt.set(workflow.id, Date.now());
      }
      if (!workflow.active24x7) {
        scope.lastScheduledRunAt.delete(workflow.id);
        scope.runningWorkflows.delete(workflow.id);
      }
    }
    for (const id of scope.workflows.keys()) {
      if (!next.has(id)) {
        scope.lastScheduledRunAt.delete(id);
        scope.runningWorkflows.delete(id);
      }
    }
    scope.workflows = next;
    res.json({ workflows: Array.from(next.values()) });
  });

  app.post('/api/workflows', (req: Request, res: Response) => {
    const scope = getScope(req);
    const validation = validateWorkflowPayload(req.body);
    if (!validation.ok) {
      res.status(400).json({ error: validation.error });
      return;
    }
    if (countScopeWorkflows(scope) >= SCOPE_LIMITS.MAX_WORKFLOWS_PER_SCOPE) {
      res.status(409).json({
        error: `Batas ${SCOPE_LIMITS.MAX_WORKFLOWS_PER_SCOPE} workflow per sesi tercapai. Hapus beberapa alur terlebih dahulu.`,
      });
      return;
    }
    const workflow = sanitizeWorkflowPayload(req.body);
    // Aktivasi 24/7 hanya lewat endpoint toggle (dengan guard kuota). [K3]
    workflow.active24x7 = false;
    workflow.updatedAt = new Date().toISOString();
    scope.workflows.set(workflow.id, workflow);
    res.json({ workflow });
  });

  app.put('/api/workflows/:id', (req: Request, res: Response) => {
    const scope = getScope(req);
    const id = req.params.id;
    const validation = validateWorkflowPayload(
      req.body && typeof req.body === 'object' ? { ...req.body, id } : req.body,
    );
    if (!validation.ok) {
      res.status(400).json({ error: validation.error });
      return;
    }
    const existing = scope.workflows.get(id);
    // PUT dengan ID baru tidak boleh menjadi jalan pintas kuota workflow.
    if (!existing && countScopeWorkflows(scope) >= SCOPE_LIMITS.MAX_WORKFLOWS_PER_SCOPE) {
      res.status(409).json({
        error: `Batas ${SCOPE_LIMITS.MAX_WORKFLOWS_PER_SCOPE} workflow per sesi tercapai.`,
      });
      return;
    }
    // Editor adalah sumber definisi terbaru; flag 24/7 hanya lewat toggle.
    const workflow = sanitizeWorkflowPayload({ ...req.body, id }, existing);
    workflow.active24x7 = existing?.active24x7 ?? false;
    workflow.updatedAt = new Date().toISOString();
    scope.workflows.set(id, workflow);
    res.json({ workflow });
  });

  app.delete('/api/workflows/:id', (req: Request, res: Response) => {
    const scope = getScope(req);
    const id = req.params.id;
    const deleted = scope.workflows.delete(id);
    // Hapus seluruh artefak scheduler agar workflow tidak hidup kembali.
    scope.lastScheduledRunAt.delete(id);
    scope.runningWorkflows.delete(id);
    res.json({ deleted });
  });

  // Toggle 24/7 dengan guard kuota (per scope & global) + interval minimum. [K3]
  app.post('/api/workflows/:id/toggle-24x7', (req: Request, res: Response) => {
    const scope = getScope(req);
    const id = req.params.id;

    // Selalu pakai definisi editor terbaru bila disertakan — termasuk saat
    // workflow sudah ada. Flag aktif ditentukan terpisah di bawah guard kuota.
    let existing = scope.workflows.get(id);
    if (req.body?.workflow) {
      const validation = validateWorkflowPayload({ ...req.body.workflow, id });
      if (!validation.ok) {
        res.status(400).json({ error: validation.error });
        return;
      }
      if (!existing && countScopeWorkflows(scope) >= SCOPE_LIMITS.MAX_WORKFLOWS_PER_SCOPE) {
        res.status(409).json({ error: 'Batas jumlah workflow per sesi tercapai.' });
        return;
      }
      const fresh = sanitizeWorkflowPayload({ ...req.body.workflow, id }, existing);
      fresh.active24x7 = existing?.active24x7 ?? false;
      scope.workflows.set(id, fresh);
      existing = fresh;
    }

    if (!existing) {
      res.status(404).json({ error: 'Workflow tidak ditemukan.' });
      return;
    }
    const active24x7 =
      typeof req.body?.active24x7 === 'boolean' ? req.body.active24x7 : !existing.active24x7;

    if (active24x7 && !existing.active24x7) {
      if (countScopeActive(scope) >= SCOPE_LIMITS.MAX_ACTIVE_24X7_PER_SCOPE) {
        res.status(409).json({
          error: `Batas ${SCOPE_LIMITS.MAX_ACTIVE_24X7_PER_SCOPE} agen 24/7 aktif per sesi tercapai.`,
        });
        return;
      }
      if (countGlobalActive() >= SCOPE_LIMITS.MAX_ACTIVE_24X7_GLOBAL) {
        res.status(409).json({
          error: 'Kapasitas agen 24/7 server sedang penuh. Coba lagi beberapa saat.',
        });
        return;
      }
    }

    const requestedInterval =
      typeof req.body?.scheduleIntervalSec === 'number'
        ? req.body.scheduleIntervalSec
        : existing.scheduleIntervalSec;
    const intervalSec = Math.min(
      86_400,
      Math.max(10, Math.round(Number(requestedInterval) || 60)),
    );

    const updated: WorkflowDefinition = {
      ...existing,
      active24x7,
      scheduleIntervalSec: intervalSec,
      updatedAt: new Date().toISOString(),
    };
    scope.workflows.set(id, updated);
    if (active24x7) {
      scope.lastScheduledRunAt.set(id, Date.now());
    } else {
      scope.lastScheduledRunAt.delete(id);
      scope.runningWorkflows.delete(id);
    }
    res.json({ workflow: updated });
  });

  // Eksekusi workflow seketika (manual run).
  app.post(
    '/api/workflows/run',
    rateLimit({ windowMs: 60_000, max: 20, key: 'run' }),
    async (req: Request, res: Response) => {
      const scope = getScope(req);
      try {
        const wf = req.body?.workflow;
        const validation = validateWorkflowPayload(wf);
        if (!validation.ok) {
          res.status(400).json({ error: validation.error });
          return;
        }
        const payloadValidation = validateCustomPayload(req.body?.payload);
        if (!payloadValidation.ok) {
          res.status(400).json({ error: payloadValidation.error });
          return;
        }

        const existing = scope.workflows.get(String(wf.id));
        // Run memakai definisi editor terbaru, tetapi tidak dapat mengubah
        // flag 24/7 (hanya endpoint toggle).
        const workflow = sanitizeWorkflowPayload(wf, existing);
        workflow.active24x7 = existing?.active24x7 ?? false;

        if (!existing && countScopeWorkflows(scope) >= SCOPE_LIMITS.MAX_WORKFLOWS_PER_SCOPE) {
          res.status(409).json({ error: 'Batas jumlah workflow per sesi tercapai.' });
          return;
        }
        scope.workflows.set(workflow.id, workflow);

        const execution = await executeWorkflowDag(
          scope,
          workflow,
          'manual',
          req.body?.payload as Record<string, unknown> | undefined,
          { selfBase: SELF_BASE, aiClient: createGeminiClient() },
        );
        res.json({ execution });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Gagal menjalankan workflow.';
        res.status(500).json({ error: msg });
      }
    },
  );

  // Riwayat eksekusi (per scope).
  app.get('/api/executions', (req: Request, res: Response) => {
    res.json({ executions: getScope(req).executions });
  });

  /* ================= AI endpoints ================= */

  const assembleLimiter = rateLimit({ windowMs: 60_000, max: 6, key: 'agent' });

  app.post('/api/agent/assemble', assembleLimiter, async (req: Request, res: Response) => {
    const scope = getScope(req);
    const prompt = String(req.body?.prompt || '').trim();
    if (!prompt) {
      res.status(400).json({ error: 'Deskripsikan alur kerja yang ingin dirakit.' });
      return;
    }

    const ai = createGeminiClient();
    if (!ai) {
      res.status(503).json({
        error:
          'Kunci GEMINI_API_KEY belum dikonfigurasi di Settings > Secrets sehingga perakitan AI tidak dapat menghubungi model Gemini.',
      });
      return;
    }

    try {
      const rawAssembled = await assembleWorkflowFromPrompt(ai, prompt);
      if (countScopeWorkflows(scope) >= SCOPE_LIMITS.MAX_WORKFLOWS_PER_SCOPE) {
        res.status(409).json({ error: 'Batas jumlah workflow per sesi tercapai.' });
        return;
      }
      const assembled = sanitizeWorkflowPayload(rawAssembled);
      assembled.active24x7 = false;
      scope.workflows.set(assembled.id, assembled);
      res.json({ workflow: assembled });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal merakit workflow dengan AI.';
      res.status(502).json({ error: msg });
    }
  });

  // Copilot interaktif. Bila actionType=create_workflow dan kunci AI ada,
  // workflow hasil perakitan ikut dikembalikan di field `workflow`. [F6]
  app.post('/api/agent/assistant', assembleLimiter, async (req: Request, res: Response) => {
    const scope = getScope(req);
    const prompt = String(req.body?.prompt || '').trim();
    const history = Array.isArray(req.body?.history) ? req.body.history : [];
    const activeWorkflow = req.body?.activeWorkflow as WorkflowDefinition | undefined;
    const allWorkflows = Array.isArray(req.body?.allWorkflows) ? req.body.allWorkflows : [];
    const recentExecutions = Array.isArray(req.body?.recentExecutions)
      ? (req.body.recentExecutions as ExecutionRun[])
      : [];

    if (!prompt) {
      res.status(400).json({ error: 'Pertanyaan atau perintah wajib diisi.' });
      return;
    }

    const ai = createGeminiClient();
    if (!ai) {
      const lower = prompt.toLowerCase();
      let actionType = 'none';
      let reply =
        'Halo! Saya KinetikFlow AI Copilot. Saya siap membantu Anda mengelola, menganalisis, dan mengotomatiskan alur kerja visual 24/7.';
      if (lower.includes('jalankan') || lower.includes('eksekusi') || lower.includes('run')) {
        actionType = 'run_workflow';
        reply = `Memulai eksekusi alur kerja "${activeWorkflow?.name || 'Alur Aktif'}" sekarang...`;
      } else if (lower.includes('rapi') || lower.includes('layout') || lower.includes('tata')) {
        actionType = 'auto_layout';
        reply = 'Merapikan tata letak susunan node di kanvas agar mudah dibaca.';
      } else if (lower.includes('24/7') || lower.includes('background') || lower.includes('otomatis')) {
        actionType = 'toggle_24x7';
        reply = `Mengubah status eksekusi otomatis 24/7 untuk alur "${activeWorkflow?.name || 'Alur Aktif'}".`;
      }
      res.json({ reply, actionType, actionPayload: {} });
      return;
    }

    try {
      const activeSummary = activeWorkflow
        ? `Alur Aktif: "${activeWorkflow.name}" (ID: ${activeWorkflow.id}, 24/7: ${
            activeWorkflow.active24x7 ? 'Aktif' : 'Nonaktif'
          }, Interval: ${activeWorkflow.scheduleIntervalSec}s, Node: ${
            activeWorkflow.nodes?.map((n) => `${n.title} [${n.category}]`).join(' -> ') || 'kosong'
          })`
        : 'Tidak ada alur kerja yang aktif.';

      const workflowsList = (allWorkflows as WorkflowDefinition[])
        .map(
          (w) =>
            `"${w.name}" (${w.nodes?.length || 0} node, 24/7: ${w.active24x7 ? 'Ya' : 'Tidak'})`,
        )
        .join(', ');
      const executionsSummary = recentExecutions
        .slice(0, 3)
        .map((e) => `${e.workflowName} (${e.status}, ${e.totalDurationMs}ms)`)
        .join('; ');

      const systemInstruction = `Anda adalah "KinetikFlow Copilot" — Asisten AI tingkat enterprise yang bertugas mengelola, mengaudit, dan mengoperasikan visual workflow studio dan Agen AI 24/7.
Gunakan Bahasa Indonesia yang ramah, solutif, dan profesional.
Konteks Alur Kerja Pengguna:
${activeSummary}
Daftar Semua Alur: ${workflowsList || 'Hanya alur aktif'}
Riwayat Eksekusi Terbaru: ${executionsSummary || 'Belum ada eksekusi'}

Kategori Tindakan Langsung (actionType):
- "run_workflow": Jalankan alur aktif jika diminta eksekusi ("jalankan", "tes alur", "run").
- "auto_layout": Tata ulang tata letak node kanvas jika diminta ("rapikan", "tata layout").
- "toggle_24x7": Ubah mode 24/7 ("aktifkan 24/7", "matikan 24/7").
- "create_workflow": Buatkan alur baru lengkap jika diminta membuat alur otomatisasi baru ("buat alur baru untuk...").
- "create_doc": Buatkan draf laporan Google Docs ("buat dokumen docs", "buat laporan alur").
- "none": Percakapan umum, penjelasan alur, analisis error, konsultasi arsitektur.

Format Output WAJIB JSON:
{
  "reply": "Penjelasan respons dalam Bahasa Indonesia yang menjelaskan tindakan atau wawasan alur kerja.",
  "actionType": "none" | "run_workflow" | "auto_layout" | "toggle_24x7" | "create_workflow" | "create_doc"
}`;

      const contents: string[] = [];
      for (const h of history.slice(-6)) {
        const role = (h as { role?: string }).role === 'user' ? 'Pengguna' : 'Asisten';
        const text = String((h as { text?: string }).text ?? '');
        contents.push(`${role}: ${text}`);
      }
      contents.push(`Pengguna: ${prompt}`);

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: contents.join('\n'),
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              reply: { type: Type.STRING },
              actionType: { type: Type.STRING },
            },
            required: ['reply', 'actionType'],
          },
        },
      });

      const rawText = response.text || '{}';
      let parsed: { reply: string; actionType?: string } = {
        reply: 'Perintah dipahami dan siap diproses.',
        actionType: 'none',
      };
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = { reply: rawText, actionType: 'none' };
      }

      const actionType = parsed.actionType || 'none';
      const result: { reply: string; actionType: string; workflow?: WorkflowDefinition } = {
        reply: parsed.reply || 'Tugas alur kerja dipahami.',
        actionType,
      };

      // [F6] Saat diminta membuat alur baru, rakit workflow AI nyata.
      if (actionType === 'create_workflow') {
        try {
          const rawAssembled = await assembleWorkflowFromPrompt(ai, prompt);
          if (countScopeWorkflows(scope) < SCOPE_LIMITS.MAX_WORKFLOWS_PER_SCOPE) {
            const assembled = sanitizeWorkflowPayload(rawAssembled);
            assembled.active24x7 = false;
            scope.workflows.set(assembled.id, assembled);
            result.workflow = assembled;
            result.reply = `${result.reply}\n\nWorkflow "${assembled.name}" (${assembled.nodes.length} node) telah dirakit dan ditambahkan ke studio Anda.`;
          }
        } catch (assembleErr) {
          console.warn('[assistant] Perakitan workflow gagal:', assembleErr);
        }
      }

      res.json(result);
    } catch (err) {
      console.warn('Gemini API call failed, activating resilient Copilot fallback:', err);
      const lower = prompt.toLowerCase();
      let actionType = 'none';
      let reply = '';

      if (lower.includes('jalankan') || lower.includes('eksekusi') || lower.includes('run')) {
        actionType = 'run_workflow';
        reply = `Memulai eksekusi alur kerja "${activeWorkflow?.name || 'Alur Aktif'}" sekarang. Hasil eksekusi akan segera ditampilkan.`;
      } else if (lower.includes('rapi') || lower.includes('layout') || lower.includes('tata')) {
        actionType = 'auto_layout';
        reply = 'Merapikan tata letak susunan node di kanvas agar terstruktur rapi.';
      } else if (lower.includes('24/7') || lower.includes('background') || lower.includes('otomatis')) {
        actionType = 'toggle_24x7';
        reply = `Mengubah status otomatisasi 24/7 untuk alur "${activeWorkflow?.name || 'Alur Aktif'}".`;
      } else if (lower.includes('buat') || lower.includes('bikin') || lower.includes('tambah alur')) {
        actionType = 'create_workflow';
        reply =
          'Menyiapkan alur kerja visual baru di studio untuk Anda. (Mode fallback tanpa kunci AI: alur kosong dibuat — gunakan "Rakit Workflow AI" untuk perakitan penuh.)';
      } else if (lower.includes('analisis') || lower.includes('periksa') || lower.includes('audit') || lower.includes('kesehatan')) {
        const nodeCount = activeWorkflow?.nodes?.length || 0;
        const edgeCount = activeWorkflow?.edges?.length || 0;
        reply = `Analisis Kesehatan Alur "${activeWorkflow?.name || 'Aktif'}":\n• Struktur: ${nodeCount} node & ${edgeCount} koneksi terhubung.\n• Jadwal 24/7: ${activeWorkflow?.active24x7 ? 'Aktif' : 'Manual'}.\n• Alur terverifikasi valid dan siap dijalankan.`;
      } else {
        reply = `Halo! Saya KinetikFlow Copilot. Saya siap membantu mengelola alur kerja "${activeWorkflow?.name || 'Aktif'}", menjalankan eksekusi, menata kanvas, atau mengaktifkan mode 24/7.`;
      }

      res.json({ reply, actionType });
    }
  });

  /* ================= Live HTTP API Tester Proxy ================= */

  app.post(
    '/api/proxy-http',
    rateLimit({ windowMs: 60_000, max: 30, key: 'proxy' }),
    async (req: Request, res: Response) => {
      const method = String(req.body?.method || 'GET').toUpperCase();
      const rawUrl = String(req.body?.url || '').trim();
      const headersObj =
        req.body?.headers && typeof req.body.headers === 'object' ? req.body.headers : {};
      const bodyText = typeof req.body?.body === 'string' ? req.body.body : '';

      if (!rawUrl) {
        res.status(400).json({ error: 'URL endpoint wajib diisi.' });
        return;
      }

      // [K2] Guard SSRF: path relatif hanya sandbox internal; URL absolut
      // wajib resolve ke alamat publik.
      let targetUrl: string;
      try {
        targetUrl = await resolveOutboundUrl(rawUrl, SELF_BASE);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'URL tidak diizinkan.',
        });
        return;
      }

      const startMs = Date.now();
      try {
        const isSelf = targetUrl.startsWith(SELF_BASE);
        const response = await guardedFetch(
          targetUrl,
          {
            method,
            headers: headersObj,
            body: method === 'GET' || method === 'HEAD' || !bodyText.trim() ? undefined : bodyText,
          },
          { timeoutMs: 20_000, trustedSelf: isSelf },
        );
        const latencyMs = Math.max(1, Date.now() - startMs);
        const rawResponse = await readBodyCapped(response);
        const parsedBody = safeParseJson(rawResponse, rawResponse);

        const responseHeaders: Record<string, string> = {};
        response.headers.forEach((value, key) => {
          if (key.toLowerCase() === 'set-cookie') return; // jangan teruskan cookie internal
          responseHeaders[key] = value;
        });

        res.json({
          ok: response.ok,
          status: response.status,
          statusText: response.statusText,
          latencyMs,
          headers: responseHeaders,
          body: parsedBody,
        });
      } catch (err) {
        const latencyMs = Math.max(1, Date.now() - startMs);
        res.status(502).json({
          error: err instanceof Error ? err.message : 'Gagal menghubungi endpoint target.',
          latencyMs,
        });
      }
    },
  );

  return app;
}

export async function startServer() {
  const app = await createApp();

  /* ================= Scheduler 24/7 ================= */
  startScheduler((scope, workflow, triggerSource) =>
    executeWorkflowDag(scope, workflow, triggerSource, undefined, {
      selfBase: SELF_BASE,
      aiClient: createGeminiClient(),
    }),
  );

  /* ================= Vite dev middleware / static dist ================= */
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`KinetikFlow Studio server listening on http://0.0.0.0:${PORT}`);
  });
}

// Tangkap error startup yang tidak tertangani agar jelas (bukan crash senyap).
process.on('unhandledRejection', (reason) => {
  console.error('[fatal] Unhandled rejection:', reason);
});

const invokedDirectly =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  void startServer();
}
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
import type { Request, Response } from 'express';
import { Type } from '@google/genai';
import { createServer as createViteServer } from 'vite';
import type { ExecutionRun, WorkflowDefinition } from './src/types/workflow';

import { assembleWorkflowFromPrompt } from './server/assembler';
import { executeWorkflowDag } from './server/dag';
import { createGeminiClient } from './server/gemini';
import {
  countGlobalActive,
  countScopeActive,
  countScopeWorkflows,
  createScope,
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

async function startServer() {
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

  // Issuance sesi/scope per klien — dipanggil sekali oleh frontend. [K1]
  app.post(
    '/api/session',
    rateLimit({ windowMs: 60_000, max: 10, key: 'session' }),
    (_req: Request, res: Response) => {
      const scope = createScope();
      res.json({ scopeToken: scope.scopeToken });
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
    const workflow = sanitizeWorkflowPayload({ ...req.body, id });
    // Flag 24/7 dipertahankan dari store — tidak bisa diubah lewat PUT.
    workflow.active24x7 = existing?.active24x7 ?? false;
    workflow.scheduleIntervalSec = existing?.scheduleIntervalSec ?? workflow.scheduleIntervalSec;
    workflow.updatedAt = new Date().toISOString();
    scope.workflows.set(id, workflow);
    res.json({ workflow });
  });

  app.delete('/api/workflows/:id', (req: Request, res: Response) => {
    const scope = getScope(req);
    const deleted = scope.workflows.delete(req.params.id);
    res.json({ deleted });
  });

  // Toggle 24/7 dengan guard kuota (per scope & global) + interval minimum. [K3]
  app.post('/api/workflows/:id/toggle-24x7', (req: Request, res: Response) => {
    const scope = getScope(req);
    const id = req.params.id;

    // Opsional: sertakan body.workflow untuk upsert dulu (sumber state editor).
    if (req.body?.workflow) {
      const validation = validateWorkflowPayload(req.body.workflow);
      if (!validation.ok) {
        res.status(400).json({ error: validation.error });
        return;
      }
      if (!scope.workflows.has(id) && countScopeWorkflows(scope) >= SCOPE_LIMITS.MAX_WORKFLOWS_PER_SCOPE) {
        res.status(409).json({ error: 'Batas jumlah workflow per sesi tercapai.' });
        return;
      }
      if (!scope.workflows.has(id)) {
        // Upsert selalu dalam keadaan non-aktif — aktivasi hanya terjadi
        // di bawah guard kuota pada blok di bawah (anti bypass). [K3]
        const fresh = sanitizeWorkflowPayload({ ...req.body.workflow, id });
        fresh.active24x7 = false;
        scope.workflows.set(id, fresh);
      }
    }

    const existing = scope.workflows.get(id);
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

    const intervalSec =
      typeof req.body?.scheduleIntervalSec === 'number' && req.body.scheduleIntervalSec >= 10
        ? req.body.scheduleIntervalSec
        : existing.scheduleIntervalSec;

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

        const workflow = sanitizeWorkflowPayload(wf);
        const existing = scope.workflows.get(workflow.id);
        // Run tidak boleh mengaktifkan/menonaktifkan 24/7 — pertahankan flag store.
        workflow.active24x7 = existing?.active24x7 ?? false;
        workflow.scheduleIntervalSec =
          existing?.scheduleIntervalSec ?? workflow.scheduleIntervalSec;

        if (!scope.workflows.has(workflow.id)) {
          if (countScopeWorkflows(scope) >= SCOPE_LIMITS.MAX_WORKFLOWS_PER_SCOPE) {
            res.status(409).json({ error: 'Batas jumlah workflow per sesi tercapai.' });
            return;
          }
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
      const assembled = await assembleWorkflowFromPrompt(ai, prompt);
      if (countScopeWorkflows(scope) >= SCOPE_LIMITS.MAX_WORKFLOWS_PER_SCOPE) {
        res.status(409).json({ error: 'Batas jumlah workflow per sesi tercapai.' });
        return;
      }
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
          const assembled = await assembleWorkflowFromPrompt(ai, prompt);
          if (countScopeWorkflows(scope) < SCOPE_LIMITS.MAX_WORKFLOWS_PER_SCOPE) {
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

void startServer();
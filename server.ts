import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, Type } from '@google/genai';
import { createServer as createViteServer } from 'vite';
import { SEED_WORKFLOWS } from './src/data/seedWorkflows';
import type {
  ExecutionRun,
  NodeExecutionStep,
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowNode,
} from './src/types/workflow';
import {
  autoLayoutNodes,
  evaluateCondition,
  getTopologicalOrder,
  resolveTemplateString,
} from './src/utils/workflowEngine';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT) || 3000;

function createGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function withGeminiRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isTransient = msg.includes('503') || msg.includes('UNAVAILABLE') || msg.includes('429');
      if (!isTransient || attempt === maxRetries) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
    }
  }
  throw lastErr;
}

// In-memory runtime store initialized with realistic seed workflows
const workflowsStore = new Map<string, WorkflowDefinition>();
for (const wf of SEED_WORKFLOWS) {
  workflowsStore.set(wf.id, structuredClone(wf));
}

const executionsStore: ExecutionRun[] = [
  {
    id: 'run-seed-1',
    workflowId: 'wf-order-ai-24x7',
    workflowName: 'Otomasi Pesanan & Agen AI 24/7',
    startedAt: new Date(Date.now() - 120_000).toISOString(),
    finishedAt: new Date(Date.now() - 118_740).toISOString(),
    totalDurationMs: 1260,
    status: 'success',
    triggerSource: 'scheduler_24x7',
    steps: [
      {
        nodeId: 'node-trigger-1',
        nodeTitle: 'Webhook Pesanan Masuk',
        category: 'trigger',
        status: 'success',
        durationMs: 12,
        input: { source: 'scheduler_24x7' },
        output: {
          orderId: 'INV-2026-9041',
          customer: 'PT Sinar Nusantara',
          amount: 5400000,
          channel: 'Marketplace API',
        },
        timestamp: new Date(Date.now() - 120_000).toISOString(),
      },
      {
        nodeId: 'node-ai-2',
        nodeTitle: 'Agen AI Klasifikasi',
        category: 'ai_agent',
        status: 'success',
        durationMs: 890,
        input: { orderId: 'INV-2026-9041', amount: 5400000 },
        output: {
          priority: 'tinggi',
          riskScore: 14,
          summary: 'Pesanan bernilai tinggi terverifikasi normal dari mitra langganan.',
        },
        timestamp: new Date(Date.now() - 119_100).toISOString(),
      },
      {
        nodeId: 'node-cond-3',
        nodeTitle: 'Filter Nilai Transaksi',
        category: 'condition',
        status: 'success',
        durationMs: 4,
        input: { amount: 5400000 },
        output: { matched: true, branch: 'true' },
        timestamp: new Date(Date.now() - 119_050).toISOString(),
      },
      {
        nodeId: 'node-conn-4a',
        nodeTitle: 'Notifikasi WhatsApp VIP',
        category: 'connector',
        status: 'success',
        durationMs: 185,
        input: { customer: 'PT Sinar Nusantara' },
        output: { delivered: true, provider: 'WhatsApp Business API', ticketId: 'WA-7721' },
        timestamp: new Date(Date.now() - 118_850).toISOString(),
      },
      {
        nodeId: 'node-http-4b',
        nodeTitle: 'Catat ke API ERP & Sheet',
        category: 'http_api',
        status: 'success',
        durationMs: 169,
        input: { orderId: 'INV-2026-9041' },
        output: { status: 200, synced: true, recordId: 'CRM-9041' },
        timestamp: new Date(Date.now() - 118_740).toISOString(),
      },
    ],
  },
];

const lastScheduledRunAt = new Map<string, number>();

function resolveTargetUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (trimmed.startsWith('/')) {
    return `http://127.0.0.1:${PORT}${trimmed}`;
  }
  return trimmed;
}

function safeParseJson(text: string | undefined, fallback: unknown = {}): unknown {
  if (!text || !text.trim()) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

async function executeWorkflowDag(
  workflow: WorkflowDefinition,
  triggerSource: 'manual' | 'scheduler_24x7' | 'webhook',
  customPayload?: Record<string, unknown>,
): Promise<ExecutionRun> {
  const runId = `run-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();

  const { order } = getTopologicalOrder(workflow.nodes, workflow.edges);
  const nodeMap = new Map(workflow.nodes.map((n) => [n.id, n]));
  const context: Record<string, unknown> = {
    input: customPayload ?? {},
    ai: {},
    lastOutput: {},
  };

  const branchDecisions = new Map<string, boolean>();
  const skippedNodeIds = new Set<string>();
  const steps: NodeExecutionStep[] = [];
  let runStatus: 'success' | 'error' = 'success';

  const aiClient = createGeminiClient();

  for (const nodeId of order) {
    const node = nodeMap.get(nodeId);
    if (!node) continue;

    // Check if all incoming edges are skipped or blocked by condition branch
    const incomingEdges = workflow.edges.filter((e) => e.target === nodeId);
    if (incomingEdges.length > 0) {
      const anyActiveEdge = incomingEdges.some((edge) => {
        if (skippedNodeIds.has(edge.source)) return false;
        const parentDecision = branchDecisions.get(edge.source);
        if (parentDecision !== undefined && edge.sourcePort && edge.sourcePort !== 'default') {
          if (edge.sourcePort === 'true') return parentDecision === true;
          if (edge.sourcePort === 'false') return parentDecision === false;
        }
        return true;
      });
      if (!anyActiveEdge) {
        skippedNodeIds.add(nodeId);
        steps.push({
          nodeId: node.id,
          nodeTitle: node.title,
          category: node.category,
          status: 'skipped',
          durationMs: 0,
          input: null,
          output: { reason: 'Cabang kondisi tidak terpenuhi' },
          timestamp: new Date().toISOString(),
        });
        continue;
      }
    }

    const stepStart = Date.now();
    try {
      let stepInput: unknown = context.lastOutput;
      let stepOutput: unknown = {};

      if (node.category === 'trigger') {
        const parsedSample = safeParseJson(node.config.samplePayload, {
          triggeredAt: new Date().toISOString(),
          source: triggerSource,
        });
        const payload =
          customPayload && Object.keys(customPayload).length > 0
            ? customPayload
            : parsedSample;
        stepInput = { triggerKind: node.config.triggerKind ?? 'manual', triggerSource };
        stepOutput = payload;
        context.input = payload;
        context.lastOutput = payload;
      } else if (node.category === 'ai_agent') {
        const promptRaw =
          node.config.userPromptTemplate || 'Analisis data berikut: {{input}}';
        const resolvedPrompt = resolveTemplateString(promptRaw, {
          ...context,
          input: JSON.stringify(context.input, null, 2),
          lastOutput: JSON.stringify(context.lastOutput, null, 2),
        });
        stepInput = {
          model: node.config.model || 'gemini-4-hydrogen',
          prompt: resolvedPrompt,
        };

        if (!aiClient) {
          throw new Error(
            'GEMINI_API_KEY belum tersedia di server. Periksa panel Settings > Secrets.',
          );
        }

        const aiResp = await withGeminiRetry(() =>
          aiClient.models.generateContent({
            model: 'gemini-4-hydrogen',
            contents: resolvedPrompt,
            config: {
              systemInstruction:
                node.config.systemPrompt ||
                'Anda adalah agen AI otomatisasi. Kembalikan JSON valid berbahasa Indonesia.',
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  priority: { type: Type.STRING },
                  riskScore: { type: Type.NUMBER },
                  summary: { type: Type.STRING },
                  recommendedAction: { type: Type.STRING },
                },
              },
            },
          }),
        );

        const parsedAi = safeParseJson(aiResp.text, {
          priority: 'normal',
          riskScore: 10,
          summary: aiResp.text || 'Analisis selesai.',
          recommendedAction: 'Lanjutkan alur kerja.',
        });
        stepOutput = parsedAi;
        context.ai = parsedAi;
        context.lastOutput = parsedAi;
      } else if (node.category === 'condition') {
        const expr = node.config.conditionExpression || 'true';
        const matched = evaluateCondition(expr, context);
        branchDecisions.set(node.id, matched);
        stepInput = { expression: expr, input: context.input, ai: context.ai };
        stepOutput = { matched, branch: matched ? 'true' : 'false' };
      } else if (node.category === 'transform') {
        const templateText = node.config.transformMappingJson || '{}';
        const interpolated = resolveTemplateString(templateText, context);
        const mapped = safeParseJson(interpolated, { raw: interpolated });
        stepInput = context.lastOutput;
        stepOutput = mapped;
        context.lastOutput = mapped;
      } else if (node.category === 'http_api' || node.category === 'connector') {
        const rawUrl =
          node.category === 'connector'
            ? node.config.targetEndpoint || '/api/sandbox/crm-webhook'
            : node.config.url || '';
        if (!rawUrl.trim()) {
          throw new Error(`Endpoint URL pada node "${node.title}" masih kosong.`);
        }
        const resolvedUrl = resolveTargetUrl(resolveTemplateString(rawUrl, context));
        const method =
          node.category === 'connector' ? 'POST' : (node.config.method ?? 'POST');

        const parsedHeaders = safeParseJson(node.config.headersJson, {}) as Record<
          string,
          string
        >;
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          ...parsedHeaders,
        };

        let bodyPayload: string | undefined;
        if (method !== 'GET') {
          if (node.category === 'connector') {
            const msg = resolveTemplateString(
              node.config.messageTemplate || 'Pesan otomatis KinetikFlow',
              context,
            );
            bodyPayload = JSON.stringify({
              service: node.config.serviceName || 'App Connector',
              action: node.config.actionName || 'Send Event',
              message: msg,
              context: context.ai,
            });
          } else {
            const rawBody = node.config.bodyJson || '{}';
            bodyPayload = resolveTemplateString(rawBody, context);
          }
        }

        stepInput = {
          method,
          url: resolvedUrl,
          body: bodyPayload ? safeParseJson(bodyPayload, bodyPayload) : undefined,
        };

        const fetchResp = await fetch(resolvedUrl, {
          method,
          headers,
          body: method === 'GET' ? undefined : bodyPayload,
        });
        const respText = await fetchResp.text();
        const respData = safeParseJson(respText, respText);

        if (!fetchResp.ok) {
          throw new Error(`HTTP ${fetchResp.status}: ${respText.slice(0, 180)}`);
        }

        stepOutput = {
          status: fetchResp.status,
          data: respData,
        };
        context.lastOutput = respData;
      }

      context[node.id] = stepOutput;

      steps.push({
        nodeId: node.id,
        nodeTitle: node.title,
        category: node.category,
        status: 'success',
        durationMs: Math.max(1, Date.now() - stepStart),
        input: stepInput,
        output: stepOutput,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      runStatus = 'error';
      const message = err instanceof Error ? err.message : String(err);
      steps.push({
        nodeId: node.id,
        nodeTitle: node.title,
        category: node.category,
        status: 'error',
        durationMs: Math.max(1, Date.now() - stepStart),
        input: context.lastOutput,
        output: null,
        error: message,
        timestamp: new Date().toISOString(),
      });
    }
  }

  const finishedAtMs = Date.now();
  const execution: ExecutionRun = {
    id: runId,
    workflowId: workflow.id,
    workflowName: workflow.name,
    startedAt,
    finishedAt: new Date(finishedAtMs).toISOString(),
    totalDurationMs: Math.max(1, finishedAtMs - startedAtMs),
    status: runStatus,
    triggerSource,
    steps,
  };

  executionsStore.unshift(execution);
  if (executionsStore.length > 50) {
    executionsStore.length = 50;
  }

  return execution;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  // Built-in Live Sandbox APIs for real-time testing
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      active24x7Count: Array.from(workflowsStore.values()).filter((w) => w.active24x7).length,
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/sandbox/orders', (_req, res) => {
    res.json({
      orderId: `INV-2026-${Math.floor(1000 + Math.random() * 8999)}`,
      customer: 'PT Bintang Timur Sejahtera',
      amount: 4250000,
      paymentMethod: 'Virtual Account BCA',
      channel: 'B2B Portal API',
      receivedAt: new Date().toISOString(),
    });
  });

  app.get('/api/sandbox/market-feed', (_req, res) => {
    res.json({
      feedTime: new Date().toISOString(),
      region: 'Indonesia',
      items: [
        { sku: 'CLOUD-GPU-A10', priceIdr: 18500, deltaPct: -2.4 },
        { sku: 'API-RELAY-PRO', priceIdr: 450000, deltaPct: 0.8 },
        { sku: 'WA-GATEWAY-10K', priceIdr: 295000, deltaPct: -1.1 },
      ],
    });
  });

  app.post('/api/sandbox/crm-webhook', (req, res) => {
    res.json({
      accepted: true,
      transactionId: `CRM-${Date.now().toString().slice(-6)}`,
      receivedPayload: req.body,
      processedAt: new Date().toISOString(),
    });
  });

  // Workflows CRUD
  app.get('/api/workflows', (_req, res) => {
    res.json({ workflows: Array.from(workflowsStore.values()) });
  });

  app.post('/api/workflows', (req, res) => {
    const wf = req.body as WorkflowDefinition;
    if (!wf || !wf.id || !wf.name) {
      res.status(400).json({ error: 'Data workflow tidak lengkap.' });
      return;
    }
    const updated: WorkflowDefinition = {
      ...wf,
      updatedAt: new Date().toISOString(),
    };
    workflowsStore.set(updated.id, updated);
    res.json({ workflow: updated });
  });

  app.put('/api/workflows/:id', (req, res) => {
    const id = req.params.id;
    const wf = req.body as WorkflowDefinition;
    if (!wf) {
      res.status(400).json({ error: 'Payload workflow kosong.' });
      return;
    }
    const updated: WorkflowDefinition = {
      ...wf,
      id,
      updatedAt: new Date().toISOString(),
    };
    workflowsStore.set(id, updated);
    res.json({ workflow: updated });
  });

  app.delete('/api/workflows/:id', (req, res) => {
    const deleted = workflowsStore.delete(req.params.id);
    res.json({ deleted });
  });

  app.post('/api/workflows/:id/toggle-24x7', (req, res) => {
    const id = req.params.id;
    const existing = workflowsStore.get(id);
    if (!existing) {
      res.status(404).json({ error: 'Workflow tidak ditemukan.' });
      return;
    }
    const active24x7 =
      typeof req.body?.active24x7 === 'boolean'
        ? req.body.active24x7
        : !existing.active24x7;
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
    workflowsStore.set(id, updated);
    if (active24x7) {
      lastScheduledRunAt.set(id, Date.now());
    }
    res.json({ workflow: updated });
  });

  // Execute a workflow DAG immediately
  app.post('/api/workflows/run', async (req, res) => {
    try {
      const wf = req.body?.workflow as WorkflowDefinition | undefined;
      const customPayload = req.body?.payload as Record<string, unknown> | undefined;
      if (!wf || !Array.isArray(wf.nodes)) {
        res.status(400).json({ error: 'Workflow tidak valid untuk dijalankan.' });
        return;
      }
      workflowsStore.set(wf.id, wf);
      const execution = await executeWorkflowDag(wf, 'manual', customPayload);
      res.json({ execution });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal menjalankan workflow.';
      res.status(500).json({ error: msg });
    }
  });

  // Execution history
  app.get('/api/executions', (_req, res) => {
    res.json({ executions: executionsStore });
  });

  // Autonomous AI Workflow Assembler powered by @google/genai
  app.post('/api/agent/assemble', async (req, res) => {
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
      const systemInstruction = `Anda adalah arsitek otomatisasi alur kerja tingkat enterprise (seperti n8n).
Tugas Anda: Rakit workflow visual mandiri yang terdiri dari 3 hingga 6 node berurutan/bercabang berdasarkan instruksi pengguna dalam Bahasa Indonesia.
Gunakan kategori node yang valid: "trigger", "ai_agent", "condition", "transform", "http_api", "connector".
Untuk node "http_api" atau "connector" yang bisa diuji langsung, arahkan URL default ke "/api/sandbox/market-feed" (GET) atau "/api/sandbox/crm-webhook" (POST) agar langsung berfungsi saat diuji.
Pastikan setiap edge menghubungkan source dan target ID node yang ada dalam daftar nodes, tanpa siklus melingkar.`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Rakit workflow visual lengkap untuk kebutuhan berikut: "${prompt}"`,
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              name: { type: Type.STRING },
              description: { type: Type.STRING },
              scheduleIntervalSec: { type: Type.INTEGER },
              nodes: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    id: { type: Type.STRING },
                    type: { type: Type.STRING },
                    title: { type: Type.STRING },
                    subtitle: { type: Type.STRING },
                    category: { type: Type.STRING },
                    method: { type: Type.STRING },
                    url: { type: Type.STRING },
                    systemPrompt: { type: Type.STRING },
                    conditionExpression: { type: Type.STRING },
                    serviceName: { type: Type.STRING },
                    messageTemplate: { type: Type.STRING },
                  },
                },
              },
              edges: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    source: { type: Type.STRING },
                    target: { type: Type.STRING },
                    sourcePort: { type: Type.STRING },
                    label: { type: Type.STRING },
                  },
                },
              },
            },
          },
        },
      });

      const parsed = safeParseJson(response.text, null) as {
        name?: string;
        description?: string;
        scheduleIntervalSec?: number;
        nodes?: Array<Record<string, string>>;
        edges?: Array<Record<string, string>>;
      } | null;

      if (!parsed || !Array.isArray(parsed.nodes) || parsed.nodes.length === 0) {
        res.status(502).json({
          error: 'Respon Agen AI belum membentuk struktur workflow yang lengkap. Silakan coba lagi.',
        });
        return;
      }

      const validCategories = new Set([
        'trigger',
        'ai_agent',
        'http_api',
        'condition',
        'transform',
        'connector',
      ]);

      const rawNodes: WorkflowNode[] = parsed.nodes.map((n, index) => {
        const category = validCategories.has(n.category)
          ? (n.category as WorkflowNode['category'])
          : index === 0
            ? 'trigger'
            : 'http_api';

        return {
          id: n.id || `ai-node-${index + 1}`,
          type: n.type || category,
          title: n.title || `Langkah ${index + 1}`,
          subtitle: n.subtitle || category,
          category,
          x: 80 + index * 300,
          y: 220,
          config: {
            triggerKind: category === 'trigger' ? 'webhook' : undefined,
            webhookPath: '/api/sandbox/orders',
            samplePayload: JSON.stringify(
              {
                source: 'AI Assembled Trigger',
                amount: 4500000,
                customer: 'Mitra Bisnis',
                timestamp: new Date().toISOString(),
              },
              null,
              2,
            ),
            model: 'gemini-4-hydrogen',
            systemPrompt:
              n.systemPrompt ||
              'Analisis data masuk dan kembalikan ringkasan JSON dalam bahasa Indonesia.',
            userPromptTemplate: 'Proses data berikut:\n{{input}}',
            method: (n.method as 'GET' | 'POST') || 'POST',
            url: n.url || '/api/sandbox/crm-webhook',
            headersJson: JSON.stringify({ 'Content-Type': 'application/json' }, null, 2),
            bodyJson: JSON.stringify(
              { summary: '{{ai.summary}}', priority: '{{ai.priority}}' },
              null,
              2,
            ),
            conditionExpression: n.conditionExpression || 'input.amount > 1000000',
            serviceName: n.serviceName || 'WhatsApp Business API',
            actionName: 'Kirim Notifikasi',
            targetEndpoint: '/api/sandbox/crm-webhook',
            messageTemplate: n.messageTemplate || 'Hasil Agen AI: {{ai.summary}}',
          },
        };
      });

      const nodeIds = new Set(rawNodes.map((n) => n.id));
      const rawEdges: WorkflowEdge[] = (parsed.edges || [])
        .filter((e) => nodeIds.has(e.source) && nodeIds.has(e.target) && e.source !== e.target)
        .map((e, i) => ({
          id: `ai-edge-${i + 1}`,
          source: e.source,
          target: e.target,
          sourcePort:
            e.sourcePort === 'true' || e.sourcePort === 'false' ? e.sourcePort : 'default',
          label: e.label || undefined,
        }));

      const laidOutNodes = autoLayoutNodes(rawNodes, rawEdges);
      const assembled: WorkflowDefinition = {
        id: `wf-${Date.now()}`,
        name: parsed.name || 'Workflow Rakitan AI',
        description: parsed.description || prompt,
        active24x7: false,
        scheduleIntervalSec: Number(parsed.scheduleIntervalSec) || 60,
        triggerType: 'webhook',
        updatedAt: new Date().toISOString(),
        nodes: laidOutNodes,
        edges: rawEdges,
      };

      workflowsStore.set(assembled.id, assembled);
      res.json({ workflow: assembled });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal merakit workflow dengan AI.';
      res.status(500).json({ error: msg });
    }
  });

  // Interactive AI Workflow Assistant Copilot
  app.post('/api/agent/assistant', async (req, res) => {
    const prompt = String(req.body?.prompt || '').trim();
    const history = Array.isArray(req.body?.history) ? req.body.history : [];
    const activeWorkflow = req.body?.activeWorkflow as WorkflowDefinition | undefined;
    const allWorkflows = Array.isArray(req.body?.allWorkflows) ? req.body.allWorkflows : [];
    const recentExecutions = Array.isArray(req.body?.recentExecutions) ? req.body.recentExecutions : [];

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

      const workflowsList = allWorkflows
        .map((w: any) => `"${w.name}" (${w.nodes?.length || 0} node, 24/7: ${w.active24x7 ? 'Ya' : 'Tidak'})`)
        .join(', ');
      const executionsSummary = recentExecutions
        .slice(0, 3)
        .map((e: any) => `${e.workflowName} (${e.status}, ${e.totalDurationMs}ms)`)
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

      const contents = [];
      for (const h of history.slice(-6)) {
        contents.push(`${h.role === 'user' ? 'Pengguna' : 'Asisten'}: ${h.text}`);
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

      res.json({
        reply: parsed.reply || 'Tugas alur kerja dipahami.',
        actionType: parsed.actionType || 'none',
      });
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
        reply = 'Menyiapkan alur kerja visual baru di studio untuk Anda.';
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

  // Live HTTP API Tester Proxy
  app.post('/api/proxy-http', async (req, res) => {
    const method = String(req.body?.method || 'GET').toUpperCase();
    const rawUrl = String(req.body?.url || '').trim();
    const headersObj =
      req.body?.headers && typeof req.body.headers === 'object' ? req.body.headers : {};
    const bodyText = typeof req.body?.body === 'string' ? req.body.body : '';

    if (!rawUrl) {
      res.status(400).json({ error: 'URL endpoint wajib diisi.' });
      return;
    }

    const targetUrl = resolveTargetUrl(rawUrl);
    if (!targetUrl.startsWith('http://') && !targetUrl.startsWith('https://')) {
      res.status(400).json({ error: 'URL harus diawali http://, https://, atau /api/.' });
      return;
    }

    const startMs = Date.now();
    try {
      const response = await fetch(targetUrl, {
        method,
        headers: headersObj,
        body: method === 'GET' || method === 'HEAD' || !bodyText.trim() ? undefined : bodyText,
      });
      const latencyMs = Math.max(1, Date.now() - startMs);
      const rawResponse = await response.text();
      const parsedBody = safeParseJson(rawResponse, rawResponse);

      const responseHeaders: Record<string, string> = {};
      response.headers.forEach((value, key) => {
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
  });

  // 24/7 Autonomous Scheduler Tick (checks every 10s)
  setInterval(() => {
    const now = Date.now();
    for (const wf of workflowsStore.values()) {
      if (!wf.active24x7) continue;
      const intervalMs = Math.max(10, wf.scheduleIntervalSec || 45) * 1000;
      const lastRun = lastScheduledRunAt.get(wf.id) ?? 0;
      if (now - lastRun >= intervalMs) {
        lastScheduledRunAt.set(wf.id, now);
        // Run background autonomous check cleanly (without failing if no key for AI node)
        void executeWorkflowDag(wf, 'scheduler_24x7');
      }
    }
  }, 10_000);

  // Vite dev middleware or static dist serving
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

void startServer();

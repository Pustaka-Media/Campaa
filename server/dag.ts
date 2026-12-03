/**
 * server/dag.ts
 * ------------------------------------------------------------------
 * Mesin eksekusi workflow (DAG) di server.
 *
 * Perbaikan yang diterapkan di sini:
 *  - [L1] Node yang gagal membuat seluruh downstream-nya SKIP
 *         (semantik "skip downstream", bukan lanjut dengan konteks basi).
 *  - [L2] Model AI mengikuti node.config.model (fallback default).
 *  - [K2] Semua fetch outbound melewati resolveOutboundUrl (guard SSRF)
 *         + guardedFetch (timeout, redirect manual tervalidasi)
 *         + readBodyCapped (batas ukuran respons).
 *  - [L7] runId memakai crypto random agar tidak mungkin tabrakan.
 */
import crypto from 'node:crypto';
import { Type, type GoogleGenAI } from '@google/genai';
import type {
  ExecutionRun,
  NodeExecutionStep,
  WorkflowDefinition,
} from '../src/types/workflow';
import {
  evaluateCondition,
  getTopologicalOrder,
  resolveTemplateString,
} from '../src/utils/workflowEngine';
import { DEFAULT_GEMINI_MODEL, withGeminiRetry } from './gemini';
import {
  guardedFetch,
  readBodyCapped,
  resolveOutboundUrl,
  type ScopeStore,
} from './security';
import { pushExecution } from './store';

function safeParseJson(text: string | undefined, fallback: unknown = {}): unknown {
  if (!text || !text.trim()) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export interface DagRunContext {
  selfBase: string;
  aiClient: GoogleGenAI | null;
}

export async function executeWorkflowDag(
  scope: ScopeStore,
  workflow: WorkflowDefinition,
  triggerSource: 'manual' | 'scheduler_24x7' | 'webhook',
  customPayload: Record<string, unknown> | undefined,
  ctx: DagRunContext,
): Promise<ExecutionRun> {
  const runId = `run-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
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
  const failedNodeIds = new Set<string>(); // [L1]
  const steps: NodeExecutionStep[] = [];
  let runStatus: 'success' | 'error' = 'success';

  for (const nodeId of order) {
    const node = nodeMap.get(nodeId);
    if (!node) continue;

    // Apakah ada edge masuk yang masih aktif?
    const incomingEdges = workflow.edges.filter((e) => e.target === nodeId);
    if (incomingEdges.length > 0) {
      const anyActiveEdge = incomingEdges.some((edge) => {
        if (skippedNodeIds.has(edge.source)) return false;
        if (failedNodeIds.has(edge.source)) return false; // [L1] sumber gagal → cabang mati
        const parentDecision = branchDecisions.get(edge.source);
        if (parentDecision !== undefined && edge.sourcePort && edge.sourcePort !== 'default') {
          if (edge.sourcePort === 'true') return parentDecision === true;
          if (edge.sourcePort === 'false') return parentDecision === false;
        }
        return true;
      });
      if (!anyActiveEdge) {
        const sourceFailed = incomingEdges.some((e) => failedNodeIds.has(e.source));
        skippedNodeIds.add(nodeId);
        steps.push({
          nodeId: node.id,
          nodeTitle: node.title,
          category: node.category,
          status: 'skipped',
          durationMs: 0,
          input: null,
          output: {
            reason: sourceFailed
              ? 'Dilewati karena node sebelumnya gagal'
              : 'Cabang kondisi tidak terpenuhi',
          },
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
        const promptRaw = node.config.userPromptTemplate || 'Analisis data berikut: {{input}}';
        const resolvedPrompt = resolveTemplateString(promptRaw, {
          ...context,
          input: JSON.stringify(context.input, null, 2),
          lastOutput: JSON.stringify(context.lastOutput, null, 2),
        });
        // [L2] hormati pilihan model pada node; fallback ke model default.
        const model = node.config.model?.trim() || DEFAULT_GEMINI_MODEL;
        stepInput = { model, prompt: resolvedPrompt };

        if (!ctx.aiClient) {
          throw new Error(
            'GEMINI_API_KEY belum tersedia di server. Periksa panel Settings > Secrets.',
          );
        }

        const aiClient = ctx.aiClient;
        const aiResp = await withGeminiRetry(() =>
          aiClient.models.generateContent({
            model,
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
        // [K2] resolusi + guard SSRF sebelum fetch.
        const resolvedUrl = await resolveOutboundUrl(
          resolveTemplateString(rawUrl, context),
          ctx.selfBase,
        );
        const method =
          node.category === 'connector' ? 'POST' : (node.config.method ?? 'POST');

        const parsedHeaders = safeParseJson(node.config.headersJson, {}) as Record<string, string>;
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

        // [K2] timeout 15 dtk, redirect manual tervalidasi per hop.
        const isSelf = resolvedUrl.startsWith(ctx.selfBase);
        const fetchResp = await guardedFetch(
          resolvedUrl,
          {
            method,
            headers,
            body: method === 'GET' ? undefined : bodyPayload,
          },
          { timeoutMs: 15_000, trustedSelf: isSelf },
        );
        const respText = await readBodyCapped(fetchResp);
        const respData = safeParseJson(respText, respText);

        if (!fetchResp.ok) {
          throw new Error(`HTTP ${fetchResp.status}: ${respText.slice(0, 180)}`);
        }

        stepOutput = { status: fetchResp.status, data: respData };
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
      failedNodeIds.add(node.id); // [L1] downstream node akan dilewati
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

  pushExecution(scope, execution);
  return execution;
}
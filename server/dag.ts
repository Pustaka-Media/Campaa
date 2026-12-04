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
import { applyNodeAuthHeaders, hasRequiredAuthSecret } from '../src/utils/httpAuth';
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

  const { order, hasCycle } = getTopologicalOrder(workflow.nodes, workflow.edges);
  if (hasCycle) {
    throw new Error('Workflow mengandung siklus dan tidak dapat dieksekusi.');
  }
  const nodeMap = new Map(workflow.nodes.map((n) => [n.id, n]));
  const context: Record<string, unknown> = {
    input: customPayload ?? {},
    ai: {},
    lastOutput: {},
  };

  const branchDecisions = new Map<string, boolean>();
  const skippedNodeIds = new Set<string>();
  const failedNodeIds = new Set<string>();
  // Node gagal atau node yang dilewati karena kegagalan leluhur. Berbeda dari
  // skip akibat cabang kondisi, taint ini mematikan join downstream.
  const failureTaintedNodeIds = new Set<string>();
  const steps: NodeExecutionStep[] = [];
  let runStatus: 'success' | 'error' = 'success';

  for (const nodeId of order) {
    const node = nodeMap.get(nodeId);
    if (!node) continue;

    // Evaluasi edge masuk. Kegagalan pada SATU parent membuat join downstream
    // ikut dilewati, walaupun parent lain sukses. Skip akibat cabang kondisi
    // tidak menularkan kegagalan sehingga pola if/else tetap dapat merge.
    const incomingEdges = workflow.edges.filter((e) => e.target === nodeId);
    if (incomingEdges.length > 0) {
      const hasFailedParent = incomingEdges.some((edge) =>
        failureTaintedNodeIds.has(edge.source),
      );
      const anyActiveEdge =
        !hasFailedParent &&
        incomingEdges.some((edge) => {
          if (skippedNodeIds.has(edge.source)) return false;
          if (failedNodeIds.has(edge.source)) return false;
          const parentDecision = branchDecisions.get(edge.source);
          if (parentDecision !== undefined && edge.sourcePort && edge.sourcePort !== 'default') {
            if (edge.sourcePort === 'true') return parentDecision === true;
            if (edge.sourcePort === 'false') return parentDecision === false;
          }
          return true;
        });
      if (hasFailedParent || !anyActiveEdge) {
        skippedNodeIds.add(nodeId);
        if (hasFailedParent) failureTaintedNodeIds.add(nodeId);
        steps.push({
          nodeId: node.id,
          nodeTitle: node.title,
          category: node.category,
          status: 'skipped',
          durationMs: 0,
          input: null,
          output: {
            reason: hasFailedParent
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
        // resolveTemplateString sudah men-stringify object. Jangan ubah input
        // menjadi string lebih dulu karena {{input.field}} harus tetap valid.
        const resolvedPrompt = resolveTemplateString(promptRaw, context);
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

        if (!hasRequiredAuthSecret(node.config)) {
          throw new Error(
            `Secret autentikasi untuk node "${node.title}" belum diisi (authType: ${node.config.authType}).`,
          );
        }
        const parsedHeadersRaw = safeParseJson(node.config.headersJson, {});
        const parsedHeaders =
          parsedHeadersRaw && typeof parsedHeadersRaw === 'object' && !Array.isArray(parsedHeadersRaw)
            ? (parsedHeadersRaw as Record<string, string>)
            : {};
        const headers = applyNodeAuthHeaders(
          {
            'Content-Type': 'application/json',
            ...parsedHeaders,
          },
          node.config,
        );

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
      failedNodeIds.add(node.id);
      failureTaintedNodeIds.add(node.id);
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
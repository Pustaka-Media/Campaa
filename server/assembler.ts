/**
 * server/assembler.ts
 * ------------------------------------------------------------------
 * "Autonomous AI Workflow Assembler" — merakit definisi workflow visual
 * dari deskripsi natural language menggunakan Gemini. Dipakai bersama
 * oleh endpoint /api/agent/assemble dan /api/agent/assistant.       [Q5]
 */
import crypto from 'node:crypto';
import { Type, type GoogleGenAI } from '@google/genai';
import { autoLayoutNodes } from '../src/utils/workflowEngine';
import type { WorkflowDefinition, WorkflowEdge, WorkflowNode } from '../src/types/workflow';
import { DEFAULT_GEMINI_MODEL } from './gemini';

const ASSEMBLER_SYSTEM_INSTRUCTION = `Anda adalah arsitek otomatisasi alur kerja tingkat enterprise (seperti n8n).
Tugas Anda: Rakit workflow visual mandiri yang terdiri dari 3 hingga 6 node berurutan/bercabang berdasarkan instruksi pengguna dalam Bahasa Indonesia.
Gunakan kategori node yang valid: "trigger", "ai_agent", "condition", "transform", "http_api", "connector".
Untuk node "http_api" atau "connector" yang bisa diuji langsung, arahkan URL default ke "/api/sandbox/market-feed" (GET) atau "/api/sandbox/crm-webhook" (POST) agar langsung berfungsi saat diuji.
Pastikan setiap edge menghubungkan source dan target ID node yang ada dalam daftar nodes, tanpa siklus melingkar.`;

interface AssemblerNode {
  id?: string;
  type?: string;
  title?: string;
  subtitle?: string;
  category?: string;
  method?: string;
  url?: string;
  systemPrompt?: string;
  conditionExpression?: string;
  serviceName?: string;
  messageTemplate?: string;
}

interface AssemblerResult {
  name?: string;
  description?: string;
  scheduleIntervalSec?: number;
  nodes?: AssemblerNode[];
  edges?: Array<Record<string, string>>;
}

function safeParseJson(text: string | undefined, fallback: unknown = {}): unknown {
  if (!text || !text.trim()) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

/**
 * Rakit workflow dari prompt pengguna. Melempar Error dengan pesan
 * Bahasa Indonesia bila AI tidak mengembalikan struktur yang valid.
 */
export async function assembleWorkflowFromPrompt(
  ai: GoogleGenAI,
  prompt: string,
): Promise<WorkflowDefinition> {
  const response = await ai.models.generateContent({
    model: DEFAULT_GEMINI_MODEL,
    contents: `Rakit workflow visual lengkap untuk kebutuhan berikut: "${prompt}"`,
    config: {
      systemInstruction: ASSEMBLER_SYSTEM_INSTRUCTION,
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

  const parsed = safeParseJson(response.text, null) as AssemblerResult | null;
  if (!parsed || !Array.isArray(parsed.nodes) || parsed.nodes.length === 0) {
    throw new Error(
      'Respon Agen AI belum membentuk struktur workflow yang lengkap. Silakan coba lagi.',
    );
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
    const category = validCategories.has(n.category ?? '')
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
            amount: 4_500_000,
            customer: 'Mitra Bisnis',
            timestamp: new Date().toISOString(),
          },
          null,
          2,
        ),
        model: DEFAULT_GEMINI_MODEL,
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
  return {
    id: `wf-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
    name: parsed.name || 'Workflow Rakitan AI',
    description: parsed.description || prompt,
    active24x7: false,
    scheduleIntervalSec: Number(parsed.scheduleIntervalSec) || 60,
    triggerType: 'webhook',
    updatedAt: new Date().toISOString(),
    nodes: laidOutNodes,
    edges: rawEdges,
  };
}
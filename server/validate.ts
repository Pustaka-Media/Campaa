/**
 * server/validate.ts
 * ------------------------------------------------------------------
 * Validasi skema runtime untuk payload workflow yang masuk dari klien
 * (POST/PUT /api/workflows, POST /api/workflows/run). Mencegah body
 * JSON arbitrer disimpan atau dieksekusi oleh server.            [K4]
 */
import crypto from 'node:crypto';
import { getTopologicalOrder } from '../src/utils/workflowEngine';
import type {
  NodeCategory,
  SourcePort,
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowNode,
} from '../src/types/workflow';

const ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

const NODE_CATEGORIES: NodeCategory[] = [
  'trigger',
  'ai_agent',
  'http_api',
  'condition',
  'transform',
  'connector',
];

const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const TRIGGER_TYPES = new Set(['webhook', 'schedule', 'manual']);
const TRIGGER_KINDS = new Set(['webhook', 'schedule', 'manual']);
const SOURCE_PORTS: SourcePort[] = ['default', 'true', 'false'];
const AUTH_TYPES = new Set(['none', 'bearer', 'api_key']);

export interface ValidationResult {
  ok: boolean;
  error?: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function checkString(
  value: unknown,
  field: string,
  { required = false, max = 512 }: { required?: boolean; max?: number } = {},
): string | null {
  if (value === undefined || value === null || value === '') {
    if (required) return `${field} wajib diisi.`;
    return null;
  }
  if (typeof value !== 'string') return `${field} harus berupa string.`;
  if (value.length > max) return `${field} terlalu panjang (maks ${max} karakter).`;
  return null;
}

function checkId(value: unknown, field: string): string | null {
  if (typeof value !== 'string' || !ID_RE.test(value)) {
    return `${field} tidak valid (harus 1-128 karakter: a-z, A-Z, 0-9, - atau _).`;
  }
  return null;
}

function validateNodeConfig(config: unknown, nodeId: string): string | null {
  if (!isPlainObject(config)) return `Konfigurasi node "${nodeId}" tidak valid.`;

  const limits: Record<string, number> = {
    webhookPath: 500,
    samplePayload: 20_000,
    model: 120,
    systemPrompt: 8_000,
    userPromptTemplate: 8_000,
    url: 2_000,
    headersJson: 8_000,
    bodyJson: 20_000,
    authHeaderName: 120,
    authSecret: 4_000,
    conditionExpression: 500,
    transformMappingJson: 20_000,
    serviceName: 120,
    actionName: 120,
    targetEndpoint: 2_000,
    messageTemplate: 4_000,
  };

  // Field non-string yang divalidasi terpisah di bawah.
  const specialFields = new Set(['method', 'authType', 'triggerKind', 'intervalSeconds']);

  for (const [key, value] of Object.entries(config)) {
    if (value === undefined || value === null) continue;
    if (specialFields.has(key)) continue;
    const max = limits[key];
    if (max === undefined) return `Field konfigurasi "${key}" pada node "${nodeId}" tidak dikenal.`;
    const err = checkString(value, `config.${key} (node ${nodeId})`, { max });
    if (err) return err;
  }

  if (config.method !== undefined && !HTTP_METHODS.has(String(config.method))) {
    return `Method HTTP tidak valid pada node "${nodeId}".`;
  }
  if (config.authType !== undefined && !AUTH_TYPES.has(String(config.authType))) {
    return `authType tidak valid pada node "${nodeId}".`;
  }
  if (
    config.triggerKind !== undefined &&
    !TRIGGER_KINDS.has(String(config.triggerKind))
  ) {
    return `triggerKind tidak valid pada node "${nodeId}".`;
  }
  if (config.intervalSeconds !== undefined) {
    const n = Number(config.intervalSeconds);
    if (!Number.isFinite(n) || n < 5 || n > 86_400) {
      return `intervalSeconds tidak valid pada node "${nodeId}" (5-86400).`;
    }
  }
  return null;
}

function validateNode(raw: unknown, index: number): string | null {
  if (!isPlainObject(raw)) return `Node#${index + 1} bukan objek yang valid.`;

  const idErr = checkId(raw.id, `id node#${index + 1}`);
  if (idErr) return idErr;

  if (typeof raw.title !== 'string' || raw.title.trim() === '' || raw.title.length > 128) {
    return `Judul node#${index + 1} wajib diisi (maks 128 karakter).`;
  }
  const subErr = checkString(raw.subtitle, `subtitle node#${index + 1}`, { max: 200 });
  if (subErr) return subErr;

  if (typeof raw.category !== 'string' || !NODE_CATEGORIES.includes(raw.category as NodeCategory)) {
    return `Kategori node#${index + 1} tidak valid.`;
  }
  if (typeof raw.type !== 'string' || raw.type.length > 120) return `type node#${index + 1} tidak valid.`;
  if (!Number.isFinite(Number(raw.x)) || !Number.isFinite(Number(raw.y))) {
    return `Posisi node#${index + 1} tidak valid.`;
  }
  return validateNodeConfig(raw.config, String(raw.id));
}

function validateEdge(raw: unknown, index: number, nodeIds: Set<string>): string | null {
  if (!isPlainObject(raw)) return `Edge#${index + 1} bukan objek yang valid.`;
  if (typeof raw.id !== 'string' || raw.id.length === 0 || raw.id.length > 128) {
    return `id edge#${index + 1} tidak valid.`;
  }
  if (typeof raw.source !== 'string' || !nodeIds.has(raw.source)) {
    return `Edge#${index + 1}: node sumber tidak ditemukan.`;
  }
  if (typeof raw.target !== 'string' || !nodeIds.has(raw.target)) {
    return `Edge#${index + 1}: node target tidak ditemukan.`;
  }
  if (raw.source === raw.target) return `Edge#${index + 1}: tidak boleh menghubungkan node ke dirinya sendiri.`;
  if (raw.sourcePort !== undefined && !SOURCE_PORTS.includes(raw.sourcePort as SourcePort)) {
    return `sourcePort edge#${index + 1} tidak valid.`;
  }
  const labelErr = checkString(raw.label, `label edge#${index + 1}`, { max: 60 });
  return labelErr;
}

/**
 * Validasi payload workflow penuh. Mengembalikan {ok:true} bila valid,
 * atau {ok:false, error} dengan pesan Bahasa Indonesia yang jelas.
 */
export function validateWorkflowPayload(raw: unknown): ValidationResult {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'Payload workflow harus berupa objek JSON.' };
  }

  const idErr = checkId(raw.id, 'id workflow');
  if (idErr) return { ok: false, error: idErr };

  const nameErr = checkString(raw.name, 'name', { required: true, max: 128 });
  if (nameErr) return { ok: false, error: nameErr };

  const descErr = checkString(raw.description, 'description', { max: 512 });
  if (descErr) return { ok: false, error: descErr };

  if (raw.active24x7 !== undefined && typeof raw.active24x7 !== 'boolean') {
    return { ok: false, error: 'active24x7 harus berupa boolean.' };
  }
  if (raw.scheduleIntervalSec !== undefined) {
    const n = Number(raw.scheduleIntervalSec);
    if (!Number.isFinite(n) || n < 10 || n > 86_400) {
      return { ok: false, error: 'scheduleIntervalSec harus angka 10-86400.' };
    }
  }
  if (
    raw.triggerType !== undefined &&
    !TRIGGER_TYPES.has(String(raw.triggerType))
  ) {
    return { ok: false, error: 'triggerType tidak valid.' };
  }
  if (
    raw.webhookKey !== undefined &&
    (typeof raw.webhookKey !== 'string' || !/^[a-f0-9]{32,128}$/i.test(raw.webhookKey))
  ) {
    return { ok: false, error: 'webhookKey tidak valid.' };
  }

  if (!Array.isArray(raw.nodes) || raw.nodes.length === 0 || raw.nodes.length > 100) {
    return { ok: false, error: 'nodes harus berupa array 1-100 item.' };
  }
  if (!Array.isArray(raw.edges) || raw.edges.length > 200) {
    return { ok: false, error: 'edges harus berupa array maksimal 200 item.' };
  }

  const nodeIds = new Set<string>();
  for (let i = 0; i < raw.nodes.length; i++) {
    const nodeErr = validateNode(raw.nodes[i], i);
    if (nodeErr) return { ok: false, error: nodeErr };
    const id = String((raw.nodes[i] as WorkflowNode).id);
    if (nodeIds.has(id)) return { ok: false, error: `ID node duplikat: "${id}".` };
    nodeIds.add(id);
  }

  const edgeIds = new Set<string>();
  for (let i = 0; i < raw.edges.length; i++) {
    const edgeErr = validateEdge(raw.edges[i], i, nodeIds);
    if (edgeErr) return { ok: false, error: edgeErr };
    const edgeId = String((raw.edges[i] as WorkflowEdge).id);
    if (edgeIds.has(edgeId)) return { ok: false, error: `ID edge duplikat: "${edgeId}".` };
    edgeIds.add(edgeId);
  }

  const { hasCycle } = getTopologicalOrder(
    raw.nodes as WorkflowNode[],
    raw.edges as WorkflowEdge[],
  );
  if (hasCycle) {
    return { ok: false, error: 'Workflow mengandung koneksi melingkar (cycle).' };
  }

  return { ok: true };
}

/** Normalisasi payload tervalidasi menjadi objek WorkflowDefinition bersih. */
export function sanitizeWorkflowPayload(
  raw: unknown,
  existing?: WorkflowDefinition,
): WorkflowDefinition {
  const wf = raw as WorkflowDefinition;
  const existingKey =
    existing?.webhookKey && /^[a-f0-9]{32,128}$/i.test(existing.webhookKey)
      ? existing.webhookKey
      : undefined;
  const incomingKey =
    typeof wf.webhookKey === 'string' && /^[a-f0-9]{32,128}$/i.test(wf.webhookKey)
      ? wf.webhookKey
      : undefined;
  return {
    id: wf.id,
    webhookKey: existingKey ?? incomingKey ?? crypto.randomBytes(24).toString('hex'),
    name: wf.name.trim(),
    description: typeof wf.description === 'string' ? wf.description : '',
    active24x7: Boolean(wf.active24x7),
    scheduleIntervalSec: Math.min(86_400, Math.max(10, Number(wf.scheduleIntervalSec) || 60)),
    triggerType: TRIGGER_TYPES.has(wf.triggerType) ? wf.triggerType : 'webhook',
    updatedAt: new Date().toISOString(),
    nodes: wf.nodes.map((n) => ({
      id: n.id,
      type: n.type,
      title: n.title,
      subtitle: typeof n.subtitle === 'string' ? n.subtitle : '',
      category: n.category,
      x: Math.round(Number(n.x) || 0),
      y: Math.round(Number(n.y) || 0),
      config: n.config ?? {},
    })),
    edges: wf.edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      sourcePort: e.sourcePort ?? 'default',
      label: typeof e.label === 'string' ? e.label : undefined,
    })),
  };
}

/** Validasi payload kustom (webhook/payload run) — objek data biasa. */
export function validateCustomPayload(raw: unknown): ValidationResult {
  if (raw === undefined || raw === null) return { ok: true };
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'payload harus berupa objek JSON.' };
  }
  const size = JSON.stringify(raw).length;
  if (size > 100_000) {
    return { ok: false, error: 'payload terlalu besar (maks 100 KB).' };
  }
  return { ok: true };
}
import type { WorkflowEdge, WorkflowNode } from '../types/workflow';

export interface GraphValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

export function getTopologicalOrder(
  nodes: WorkflowNode[],
  edges: WorkflowEdge[],
): { order: string[]; hasCycle: boolean } {
  const nodeIds = new Set(nodes.map((n) => n.id));
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();

  for (const id of nodeIds) {
    inDegree.set(id, 0);
    adj.set(id, []);
  }

  for (const edge of edges) {
    if (!nodeIds.has(edge.source) || !nodeIds.has(edge.target)) continue;
    adj.get(edge.source)!.push(edge.target);
    inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1);
  }

  const queue: string[] = [];
  for (const node of nodes) {
    if ((inDegree.get(node.id) ?? 0) === 0) {
      queue.push(node.id);
    }
  }

  const order: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift()!;
    order.push(current);
    for (const next of adj.get(current) ?? []) {
      const nextDeg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) {
        queue.push(next);
      }
    }
  }

  const hasCycle = order.length < nodes.length;
  if (hasCycle) {
    for (const node of nodes) {
      if (!order.includes(node.id)) {
        order.push(node.id);
      }
    }
  }

  return { order, hasCycle };
}

export function lookupPath(obj: unknown, pathExpr: string): unknown {
  if (!obj || typeof obj !== 'object') return undefined;
  const parts = pathExpr.trim().split('.');
  let current: unknown = obj;
  for (const part of parts) {
    if (current === null || current === undefined || typeof current !== 'object') {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

export function resolveTemplateString(
  template: string,
  context: Record<string, unknown>,
): string {
  if (!template) return '';
  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_match, keyPath: string) => {
    const val = lookupPath(context, keyPath);
    if (val === undefined || val === null) return '';
    if (typeof val === 'object') return JSON.stringify(val);
    return String(val);
  });
}

function parseLiteral(raw: string): unknown {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed === 'null') return null;
  const num = Number(trimmed);
  if (trimmed !== '' && !Number.isNaN(num)) return num;
  return undefined;
}

export function evaluateCondition(
  expression: string,
  context: Record<string, unknown>,
): boolean {
  const expr = expression.trim();
  if (!expr) return true;

  const operators = ['===', '!==', '==', '!=', '>=', '<=', '>', '<', ' contains '];
  for (const op of operators) {
    const idx = expr.indexOf(op);
    if (idx !== -1) {
      const leftRaw = expr.slice(0, idx).trim();
      const rightRaw = expr.slice(idx + op.length).trim();

      const leftVal = parseLiteral(leftRaw) ?? lookupPath(context, leftRaw);
      const rightVal = parseLiteral(rightRaw) ?? lookupPath(context, rightRaw);

      if (op === '===' || op === '==') {
        return String(leftVal) === String(rightVal);
      }
      if (op === '!==' || op === '!=') {
        return String(leftVal) !== String(rightVal);
      }
      if (op === '>') return Number(leftVal) > Number(rightVal);
      if (op === '<') return Number(leftVal) < Number(rightVal);
      if (op === '>=') return Number(leftVal) >= Number(rightVal);
      if (op === '<=') return Number(leftVal) <= Number(rightVal);
      if (op === ' contains ') {
        return String(leftVal ?? '')
          .toLowerCase()
          .includes(String(rightVal ?? '').toLowerCase());
      }
    }
  }

  const resolved = lookupPath(context, expr);
  return Boolean(resolved);
}

export function validateWorkflowGraph(
  nodes: WorkflowNode[],
  edges: WorkflowEdge[],
): GraphValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (nodes.length === 0) {
    errors.push('Workflow harus memiliki minimal 1 node.');
    return { valid: false, errors, warnings };
  }

  const triggers = nodes.filter((n) => n.category === 'trigger');
  if (triggers.length === 0) {
    warnings.push('Tidak ada node Pemicu (Trigger); eksekusi dimulai dari node awal.');
  }

  const { hasCycle } = getTopologicalOrder(nodes, edges);
  if (hasCycle) {
    errors.push('Terdeteksi koneksi melingkar (cycle) antar node.');
  }

  for (const node of nodes) {
    if (node.category === 'http_api' && !node.config.url?.trim()) {
      errors.push(`Node API "${node.title}" belum memiliki URL endpoint.`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

export function autoLayoutNodes(
  nodes: WorkflowNode[],
  edges: WorkflowEdge[],
): WorkflowNode[] {
  if (nodes.length === 0) return [];
  const { order } = getTopologicalOrder(nodes, edges);
  const depthMap = new Map<string, number>();

  for (const id of order) {
    const incoming = edges.filter((e) => e.target === id);
    if (incoming.length === 0) {
      depthMap.set(id, 0);
    } else {
      const maxParentDepth = Math.max(
        ...incoming.map((e) => depthMap.get(e.source) ?? 0),
      );
      depthMap.set(id, maxParentDepth + 1);
    }
  }

  const columns = new Map<number, string[]>();
  for (const id of order) {
    const col = depthMap.get(id) ?? 0;
    if (!columns.has(col)) columns.set(col, []);
    columns.get(col)!.push(id);
  }

  const startX = 80;
  const colStep = 310;
  const rowStep = 175;
  const centerY = 230;

  const posMap = new Map<string, { x: number; y: number }>();
  for (const [col, ids] of columns.entries()) {
    const totalHeight = (ids.length - 1) * rowStep;
    ids.forEach((id, idx) => {
      posMap.set(id, {
        x: startX + col * colStep,
        y: Math.round(centerY - totalHeight / 2 + idx * rowStep),
      });
    });
  }

  return nodes.map((n) => {
    const pos = posMap.get(n.id);
    return pos ? { ...n, x: pos.x, y: pos.y } : n;
  });
}

export function computeBezierPath(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): string {
  const dx = Math.max(64, Math.abs(x2 - x1) * 0.5);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

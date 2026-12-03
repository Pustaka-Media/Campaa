import test from 'node:test';
import assert from 'node:assert/strict';
import {
  autoLayoutNodes,
  computeBezierPath,
  evaluateCondition,
  getTopologicalOrder,
  resolveTemplateString,
  validateWorkflowGraph,
} from './workflowEngine';
import type { WorkflowEdge, WorkflowNode } from '../types/workflow';

const sampleNodes: WorkflowNode[] = [
  {
    id: 'n1',
    type: 'webhook',
    title: 'Webhook Masuk',
    subtitle: 'POST /order',
    category: 'trigger',
    x: 0,
    y: 0,
    config: {},
  },
  {
    id: 'n2',
    type: 'ai_agent',
    title: 'Agen AI',
    subtitle: 'Gemini',
    category: 'ai_agent',
    x: 0,
    y: 0,
    config: {},
  },
  {
    id: 'n3',
    type: 'http',
    title: 'Kirim API',
    subtitle: 'POST',
    category: 'http_api',
    x: 0,
    y: 0,
    config: { url: '/api/sandbox/crm-webhook' },
  },
];

const sampleEdges: WorkflowEdge[] = [
  { id: 'e1', source: 'n1', target: 'n2' },
  { id: 'e2', source: 'n2', target: 'n3' },
];

test('getTopologicalOrder sorts connected nodes from trigger to action', () => {
  const { order, hasCycle } = getTopologicalOrder(sampleNodes, sampleEdges);
  assert.equal(hasCycle, false);
  assert.deepEqual(order, ['n1', 'n2', 'n3']);
});

test('getTopologicalOrder detects cycles safely', () => {
  const cyclicEdges: WorkflowEdge[] = [
    ...sampleEdges,
    { id: 'e3', source: 'n3', target: 'n1' },
  ];
  const { hasCycle } = getTopologicalOrder(sampleNodes, cyclicEdges);
  assert.equal(hasCycle, true);
});

test('resolveTemplateString interpolates nested context paths', () => {
  const result = resolveTemplateString(
    'Pesanan {{input.orderId}} prioritas {{ai.priority}}',
    {
      input: { orderId: 'ORD-901' },
      ai: { priority: 'tinggi' },
    },
  );
  assert.equal(result, 'Pesanan ORD-901 prioritas tinggi');
});

test('evaluateCondition handles numeric, equality, and string contains rules', () => {
  const ctx = {
    input: { total: 750000, channel: 'WhatsApp Business' },
    ai: { priority: 'tinggi' },
  };
  assert.equal(evaluateCondition('input.total > 500000', ctx), true);
  assert.equal(evaluateCondition('input.total < 100000', ctx), false);
  assert.equal(evaluateCondition('ai.priority === "tinggi"', ctx), true);
  assert.equal(evaluateCondition('input.channel contains "whatsapp"', ctx), true);
});

test('validateWorkflowGraph flags missing HTTP URLs and valid graphs', () => {
  const validResult = validateWorkflowGraph(sampleNodes, sampleEdges);
  assert.equal(validResult.valid, true);

  const brokenNodes = sampleNodes.map((n) =>
    n.id === 'n3' ? { ...n, config: { url: '' } } : n,
  );
  const invalidResult = validateWorkflowGraph(brokenNodes, sampleEdges);
  assert.equal(invalidResult.valid, false);
  assert.equal(invalidResult.errors.length, 1);
});

test('autoLayoutNodes assigns distinct non-overlapping horizontal columns', () => {
  const laidOut = autoLayoutNodes(sampleNodes, sampleEdges);
  assert.ok(laidOut[0].x < laidOut[1].x);
  assert.ok(laidOut[1].x < laidOut[2].x);
});

test('computeBezierPath outputs valid SVG cubic path string', () => {
  const path = computeBezierPath(100, 200, 400, 300);
  assert.ok(path.startsWith('M 100 200 C'));
  assert.ok(path.endsWith('400 300'));
});

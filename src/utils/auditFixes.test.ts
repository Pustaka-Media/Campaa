import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { GoogleGenAI } from '@google/genai';

import { executeWorkflowDag } from '../../server/dag';
import { createFirebaseTokenVerifier } from '../../server/auth';
import {
  createScope,
  getScopeByToken,
  runSchedulerTick,
} from '../../server/store';
import { SCOPE_IDLE_TTL_MS } from '../../server/security';
import {
  sanitizeWorkflowPayload,
  validateWorkflowPayload,
} from '../../server/validate';
import type {
  ExecutionRun,
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowNode,
} from '../types/workflow';
import { applyNodeAuthHeaders, hasRequiredAuthSecret } from './httpAuth';

function makeNode(
  id: string,
  category: WorkflowNode['category'],
  config: WorkflowNode['config'] = {},
): WorkflowNode {
  return {
    id,
    type: category,
    title: `Node ${id}`,
    subtitle: '',
    category,
    x: 0,
    y: 0,
    config,
  };
}

function makeWorkflow(
  id: string,
  options: {
    triggerKind?: 'webhook' | 'schedule' | 'manual';
    webhookKey?: string;
    scheduleIntervalSec?: number;
    active24x7?: boolean;
  } = {},
): WorkflowDefinition {
  return {
    id,
    name: `Workflow ${id}`,
    description: '',
    active24x7: options.active24x7 ?? false,
    scheduleIntervalSec: options.scheduleIntervalSec ?? 60,
    triggerType: options.triggerKind === 'schedule' ? 'schedule' : 'webhook',
    updatedAt: new Date().toISOString(),
    webhookKey: options.webhookKey ?? 'a'.repeat(48),
    nodes: [
      makeNode('trigger', 'trigger', {
        triggerKind: options.triggerKind ?? 'webhook',
        samplePayload: JSON.stringify({ amount: 4_250_000, orderId: 'ORD-1' }),
      }),
    ],
    edges: [],
  };
}

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve((server.address() as AddressInfo).port);
    });
  });
}

function close(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

test('validateWorkflowPayload menolak graph siklik di sisi server', () => {
  const nodes = [
    makeNode('n1', 'trigger', { triggerKind: 'manual' }),
    makeNode('n2', 'transform', { transformMappingJson: '{}' }),
  ];
  const edges: WorkflowEdge[] = [
    { id: 'e1', source: 'n1', target: 'n2' },
    { id: 'e2', source: 'n2', target: 'n1' },
  ];
  const result = validateWorkflowPayload({
    ...makeWorkflow('wf-cycle'),
    nodes,
    edges,
  });
  assert.equal(result.ok, false);
  assert.match(result.error || '', /siklus|melingkar/i);
});

test('sanitizeWorkflowPayload membuat dan mempertahankan webhookKey', () => {
  const base = makeWorkflow('wf-key');
  delete (base as Partial<WorkflowDefinition>).webhookKey;
  const generated = sanitizeWorkflowPayload(base);
  assert.match(generated.webhookKey || '', /^[a-f0-9]{48}$/);

  const existing = { ...generated, webhookKey: 'b'.repeat(48) };
  const updated = sanitizeWorkflowPayload(
    { ...base, webhookKey: 'c'.repeat(48) },
    existing,
  );
  assert.equal(updated.webhookKey, 'b'.repeat(48));
});

test('scope baru kosong tanpa seed dan scope akun terikat ke UID', () => {
  const guest = createScope();
  assert.ok(guest);
  assert.equal(guest.workflows.size, 0);
  assert.equal(guest.executions.length, 0);
  assert.equal(guest.ownerUid, null);

  const account = createScope({ uid: 'uid-test-1', email: 'a@example.test' });
  assert.ok(account);
  assert.equal(account.ownerUid, 'uid-test-1');
  const sameAccount = createScope({ uid: 'uid-test-1', email: 'a@example.test' });
  assert.equal(sameAccount?.scopeToken, account.scopeToken);
});

test('scope idle melewati TTL dievict dari memori', () => {
  const scope = createScope({ uid: 'uid-ttl-test' });
  assert.ok(scope);
  scope.lastSeenAt = Date.now() - SCOPE_IDLE_TTL_MS - 1_000;
  assert.equal(getScopeByToken(scope.scopeToken), undefined);
});

test('scheduler hanya menjalankan workflow dengan trigger jadwal', async () => {
  const scope = createScope({ uid: 'uid-scheduler-test' });
  assert.ok(scope);
  const scheduled = makeWorkflow('wf-scheduled', {
    triggerKind: 'schedule',
    active24x7: true,
    scheduleIntervalSec: 10,
  });
  const webhook = makeWorkflow('wf-webhook-active', {
    triggerKind: 'webhook',
    active24x7: true,
    scheduleIntervalSec: 10,
  });
  scope.workflows.set(scheduled.id, scheduled);
  scope.workflows.set(webhook.id, webhook);

  const calls: string[] = [];
  const execute = async (
    _scope: typeof scope,
    workflow: WorkflowDefinition,
  ): Promise<ExecutionRun> => {
    calls.push(workflow.id);
    return {
      id: `run-${calls.length}`,
      workflowId: workflow.id,
      workflowName: workflow.name,
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      totalDurationMs: 1,
      status: 'success',
      triggerSource: 'scheduler_24x7',
      steps: [],
    };
  };

  const now = Date.now();
  runSchedulerTick(execute, now);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ['wf-scheduled']);

  runSchedulerTick(execute, now + 5_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ['wf-scheduled']);

  runSchedulerTick(execute, now + 10_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ['wf-scheduled', 'wf-scheduled']);
});

test('executor AI mempertahankan interpolasi {{input.amount}}', async () => {
  const scope = createScope({ uid: 'uid-ai-interpolation' });
  assert.ok(scope);
  const workflow = makeWorkflow('wf-ai-interpolation');
  workflow.nodes.push(
    makeNode('ai', 'ai_agent', {
      userPromptTemplate: 'Nilai transaksi: {{input.amount}}',
      systemPrompt: 'test',
    }),
  );
  workflow.edges.push({ id: 'e1', source: 'trigger', target: 'ai' });

  let capturedPrompt = '';
  const aiClient = {
    models: {
      generateContent: async (request: { contents: string }) => {
        capturedPrompt = request.contents;
        return { text: '{"priority":"normal","riskScore":1,"summary":"ok"}' };
      },
    },
  } as unknown as GoogleGenAI;

  const run = await executeWorkflowDag(scope, workflow, 'manual', undefined, {
    selfBase: 'http://127.0.0.1:1',
    aiClient,
  });
  const aiStep = run.steps.find((step) => step.nodeId === 'ai');
  assert.equal(aiStep?.status, 'success');
  assert.match(capturedPrompt, /4250000/);
  assert.doesNotMatch(capturedPrompt, /\{\{input\.amount\}\}/);
});

test('join tidak berjalan ketika salah satu parent gagal', async () => {
  const scope = createScope({ uid: 'uid-join-failure' });
  assert.ok(scope);
  const workflow = makeWorkflow('wf-join-failure');
  workflow.nodes = [
    makeNode('trigger', 'trigger', {
      triggerKind: 'manual',
      samplePayload: '{"amount":10}',
    }),
    makeNode('fail', 'http_api', { method: 'GET', url: '' }),
    makeNode('success', 'transform', { transformMappingJson: '{"ok":true}' }),
    makeNode('join', 'transform', { transformMappingJson: '{"joined":true}' }),
  ];
  workflow.edges = [
    { id: 'e1', source: 'trigger', target: 'fail' },
    { id: 'e2', source: 'trigger', target: 'success' },
    { id: 'e3', source: 'fail', target: 'join' },
    { id: 'e4', source: 'success', target: 'join' },
  ];

  const run = await executeWorkflowDag(scope, workflow, 'manual', undefined, {
    selfBase: 'http://127.0.0.1:1',
    aiClient: null,
  });
  const joinStep = run.steps.find((step) => step.nodeId === 'join');
  const successStep = run.steps.find((step) => step.nodeId === 'success');
  assert.equal(run.status, 'error');
  assert.equal(successStep?.status, 'success');
  assert.equal(joinStep?.status, 'skipped');
  assert.match(String((joinStep?.output as { reason?: string })?.reason), /gagal/i);
});

test('executor menolak graph siklik', async () => {
  const scope = createScope({ uid: 'uid-cycle-executor' });
  assert.ok(scope);
  const workflow = makeWorkflow('wf-cycle-executor');
  workflow.nodes.push(makeNode('n2', 'transform'));
  workflow.edges = [
    { id: 'e1', source: 'trigger', target: 'n2' },
    { id: 'e2', source: 'n2', target: 'trigger' },
  ];
  await assert.rejects(
    executeWorkflowDag(scope, workflow, 'manual', undefined, {
      selfBase: 'http://127.0.0.1:1',
      aiClient: null,
    }),
    /siklus/i,
  );
});

test('executor HTTP menerapkan authType/authHeaderName beserta secret', async () => {
  const scope = createScope({ uid: 'uid-http-auth' });
  assert.ok(scope);
  let receivedAuth: string | undefined;
  const server = http.createServer((req, res) => {
    receivedAuth = req.headers['x-custom-auth'] as string | undefined;
    res.setHeader('content-type', 'application/json');
    res.end('{"ok":true}');
  });
  const port = await listen(server);
  try {
    const workflow = makeWorkflow('wf-http-auth');
    workflow.nodes.push(
      makeNode('http', 'http_api', {
        method: 'POST',
        url: '/api/sandbox/auth-echo',
        authType: 'bearer',
        authHeaderName: 'X-Custom-Auth',
        authSecret: 'secret-123',
        bodyJson: '{"hello":"world"}',
      }),
    );
    workflow.edges.push({ id: 'e1', source: 'trigger', target: 'http' });
    const run = await executeWorkflowDag(scope, workflow, 'manual', undefined, {
      selfBase: `http://127.0.0.1:${port}`,
      aiClient: null,
    });
    assert.equal(run.steps.find((step) => step.nodeId === 'http')?.status, 'success');
    assert.equal(receivedAuth, 'Bearer secret-123');
  } finally {
    await close(server);
  }
});

test('helper auth HTTP mendukung bearer, API key, dan secret wajib', () => {
  assert.deepEqual(
    applyNodeAuthHeaders({}, { authType: 'api_key', authHeaderName: 'X-Key', authSecret: 'k' }),
    { 'X-Key': 'k' },
  );
  assert.deepEqual(
    applyNodeAuthHeaders({}, { authType: 'bearer', authSecret: 't' }),
    { Authorization: 'Bearer t' },
  );
  assert.equal(hasRequiredAuthSecret({ authType: 'bearer', authSecret: '' }), false);
  assert.equal(hasRequiredAuthSecret({ authType: 'none' }), true);
});

test('verifikasi Firebase ID token memeriksa signature, issuer, audience, dan subject', async () => {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = await exportJWK(publicKey);
  jwk.kid = 'test-key';
  jwk.alg = 'RS256';
  jwk.use = 'sig';

  const server = http.createServer((req, res) => {
    if (req.url === '/jwks') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ keys: [jwk] }));
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });
  const port = await listen(server);
  try {
    const verify = createFirebaseTokenVerifier({
      projectId: 'test-project',
      jwksUrl: `http://127.0.0.1:${port}/jwks`,
    });
    const now = Math.floor(Date.now() / 1000);
    const token = await new SignJWT({ email: 'user@example.test', auth_time: now })
      .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
      .setIssuer('https://securetoken.google.com/test-project')
      .setAudience('test-project')
      .setSubject('firebase-user-123')
      .setIssuedAt(now)
      .setExpirationTime(now + 3600)
      .sign(privateKey);

    const identity = await verify(token);
    assert.deepEqual(identity, { uid: 'firebase-user-123', email: 'user@example.test' });

    const wrongAudience = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
      .setIssuer('https://securetoken.google.com/test-project')
      .setAudience('other-project')
      .setSubject('firebase-user-123')
      .setIssuedAt(now)
      .setExpirationTime(now + 3600)
      .sign(privateKey);
    await assert.rejects(verify(wrongAudience));
    const missingExpiry = await new SignJWT({ auth_time: now })
      .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
      .setIssuer('https://securetoken.google.com/test-project')
      .setAudience('test-project')
      .setSubject('firebase-user-123')
      .setIssuedAt(now)
      .sign(privateKey);
    await assert.rejects(verify(missingExpiry));
  } finally {
    await close(server);
  }
});

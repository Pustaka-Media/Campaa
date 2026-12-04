import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { WorkflowDefinition } from '../types/workflow';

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

function makeWorkflow(
  id: string,
  options: {
    name?: string;
    triggerKind?: 'webhook' | 'schedule' | 'manual';
    webhookKey?: string;
    scheduleIntervalSec?: number;
  } = {},
): WorkflowDefinition {
  const triggerKind = options.triggerKind ?? 'schedule';
  return {
    id,
    name: options.name ?? `Workflow ${id}`,
    description: '',
    active24x7: false,
    scheduleIntervalSec: options.scheduleIntervalSec ?? 60,
    triggerType: triggerKind === 'schedule' ? 'schedule' : 'webhook',
    updatedAt: new Date().toISOString(),
    webhookKey: options.webhookKey ?? 'a'.repeat(48),
    nodes: [
      {
        id: 'trigger',
        type: `${triggerKind}_trigger`,
        title: 'Pemicu',
        subtitle: '',
        category: 'trigger',
        x: 0,
        y: 0,
        config: {
          triggerKind,
          samplePayload: JSON.stringify({ source: 'test' }),
        },
      },
    ],
    edges: [],
  };
}

interface ApiResponse {
  status: number;
  data: any;
}

async function api(
  base: string,
  path: string,
  options: {
    method?: string;
    scope?: string;
    token?: string;
    body?: unknown;
  } = {},
): Promise<ApiResponse> {
  const headers = new Headers();
  if (options.scope) headers.set('X-KF-Scope', options.scope);
  if (options.token) headers.set('Authorization', `Bearer ${options.token}`);
  if (options.body !== undefined) headers.set('Content-Type', 'application/json');
  const response = await fetch(`${base}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const data = await response.json().catch(() => null);
  return { status: response.status, data };
}

test('API: isolasi identitas, kuota PUT, versi toggle, webhook, dan delete scheduler', async () => {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = await exportJWK(publicKey);
  jwk.kid = 'api-test-key';
  jwk.alg = 'RS256';
  jwk.use = 'sig';

  const jwksServer = http.createServer((req, res) => {
    if (req.url === '/jwks') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ keys: [jwk] }));
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });
  const jwksPort = await listen(jwksServer);

  process.env.FIREBASE_PROJECT_ID = 'test-project';
  process.env.FIREBASE_JWKS_URL = `http://127.0.0.1:${jwksPort}/jwks`;
  process.env.NODE_ENV = 'test';

  const { createApp } = await import('../../server');
  const app = await createApp();
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const makeToken = async (uid: string) => {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({ email: `${uid}@example.test`, auth_time: now })
      .setProtectedHeader({ alg: 'RS256', kid: 'api-test-key' })
      .setIssuer('https://securetoken.google.com/test-project')
      .setAudience('test-project')
      .setSubject(uid)
      .setIssuedAt(now)
      .setExpirationTime(now + 3600)
      .sign(privateKey);
  };

  try {
    const tokenA = await makeToken('user-a');
    const tokenB = await makeToken('user-b');

    // Scope akun terikat pada UID terverifikasi; token scope saja tidak cukup.
    const sessionA1 = await api(base, '/api/session', { method: 'POST', token: tokenA });
    assert.equal(sessionA1.status, 200);
    const scopeA = sessionA1.data.scopeToken as string;
    assert.ok(scopeA);

    const sessionA2 = await api(base, '/api/session', { method: 'POST', token: tokenA });
    assert.equal(sessionA2.data.scopeToken, scopeA);

    const sessionB = await api(base, '/api/session', { method: 'POST', token: tokenB });
    assert.equal(sessionB.status, 200);
    assert.notEqual(sessionB.data.scopeToken, scopeA);

    const guestSession = await api(base, '/api/session', { method: 'POST' });
    assert.equal(guestSession.status, 200);
    const guestScope = guestSession.data.scopeToken as string;

    const noIdentity = await api(base, '/api/workflows', { scope: scopeA });
    assert.equal(noIdentity.status, 401);

    const wrongIdentity = await api(base, '/api/workflows', {
      scope: scopeA,
      token: tokenB,
    });
    assert.equal(wrongIdentity.status, 403);

    const ownerRead = await api(base, '/api/workflows', { scope: scopeA, token: tokenA });
    assert.equal(ownerRead.status, 200);
    assert.deepEqual(ownerRead.data.workflows, []);

    const guestRead = await api(base, '/api/workflows', { scope: guestScope });
    assert.equal(guestRead.status, 200);
    assert.deepEqual(guestRead.data.workflows, []);
    assert.deepEqual(
      (await api(base, '/api/executions', { scope: guestScope })).data.executions,
      [],
    );

    const logout = await api(base, '/api/session/logout', {
      method: 'POST',
      scope: scopeA,
      token: tokenA,
    });
    assert.equal(logout.status, 200);
    const afterLogout = await api(base, '/api/workflows', {
      scope: scopeA,
      token: tokenA,
    });
    assert.equal(afterLogout.status, 401);

    // PUT dengan ID baru tidak boleh menembus batas 50 workflow.
    for (let i = 0; i < 50; i++) {
      const created = await api(base, '/api/workflows', {
        method: 'POST',
        scope: guestScope,
        body: makeWorkflow(`wf-${i}`),
      });
      assert.equal(created.status, 200);
    }
    const overPost = await api(base, '/api/workflows', {
      method: 'POST',
      scope: guestScope,
      body: makeWorkflow('wf-51'),
    });
    assert.equal(overPost.status, 409);

    const overPut = await api(base, '/api/workflows/wf-new', {
      method: 'PUT',
      scope: guestScope,
      body: makeWorkflow('wf-new'),
    });
    assert.equal(overPut.status, 409);

    const updateExisting = await api(base, '/api/workflows/wf-0', {
      method: 'PUT',
      scope: guestScope,
      body: { ...makeWorkflow('wf-0'), name: 'Versi PUT Terbaru' },
    });
    assert.equal(updateExisting.status, 200);
    assert.equal(updateExisting.data.workflow.name, 'Versi PUT Terbaru');

    // Toggle memakai definisi editor terbaru, bukan versi lama di store.
    const latestDefinition = {
      ...makeWorkflow('wf-0'),
      name: 'Versi Toggle Terbaru',
      scheduleIntervalSec: 30,
    };
    const toggled = await api(base, '/api/workflows/wf-0/toggle-24x7', {
      method: 'POST',
      scope: guestScope,
      body: {
        active24x7: true,
        scheduleIntervalSec: 30,
        workflow: latestDefinition,
      },
    });
    assert.equal(toggled.status, 200);
    assert.equal(toggled.data.workflow.name, 'Versi Toggle Terbaru');
    assert.equal(toggled.data.workflow.scheduleIntervalSec, 30);
    assert.equal(toggled.data.workflow.active24x7, true);

    const afterToggle = await api(base, '/api/workflows', { scope: guestScope });
    const storedToggle = afterToggle.data.workflows.find(
      (workflow: WorkflowDefinition) => workflow.id === 'wf-0',
    );
    assert.equal(storedToggle.name, 'Versi Toggle Terbaru');
    assert.equal(storedToggle.scheduleIntervalSec, 30);

    const healthActive = await api(base, '/api/health');
    assert.equal(healthActive.data.active24x7Count, 1);

    // DELETE membersihkan workflow dan artefak scheduler.
    const deleted = await api(base, '/api/workflows/wf-0', {
      method: 'DELETE',
      scope: guestScope,
    });
    assert.equal(deleted.status, 200);
    assert.equal(deleted.data.deleted, true);
    const healthAfterDelete = await api(base, '/api/health');
    assert.equal(healthAfterDelete.data.active24x7Count, 0);

    // Graph siklik ditolak server meskipun kuota penuh.
    const cyclic = makeWorkflow('wf-cycle');
    cyclic.nodes.push({
      id: 'n2',
      type: 'transform',
      title: 'Transform',
      subtitle: '',
      category: 'transform',
      x: 0,
      y: 0,
      config: { transformMappingJson: '{}' },
    });
    cyclic.edges = [
      { id: 'e1', source: 'trigger', target: 'n2' },
      { id: 'e2', source: 'n2', target: 'trigger' },
    ];
    const cycleResponse = await api(base, '/api/workflows', {
      method: 'POST',
      scope: guestScope,
      body: cyclic,
    });
    assert.equal(cycleResponse.status, 400);
    assert.match(cycleResponse.data.error, /siklus|melingkar/i);

    // Webhook ingress publik mengeksekusi workflow berdasarkan key.
    const webhookKey = 'd'.repeat(48);
    const webhookWorkflow = makeWorkflow('wf-hook', {
      triggerKind: 'webhook',
      webhookKey,
    });
    const createdHook = await api(base, '/api/workflows', {
      method: 'POST',
      scope: guestScope,
      body: webhookWorkflow,
    });
    assert.equal(createdHook.status, 200);
    assert.equal(createdHook.data.workflow.webhookKey, webhookKey);

    const webhookResponse = await api(base, `/api/webhooks/${webhookKey}`, {
      method: 'POST',
      body: { orderId: 'ORD-WEBHOOK-1', amount: 99_000 },
    });
    assert.equal(webhookResponse.status, 200);
    assert.equal(webhookResponse.data.accepted, true);
    assert.equal(webhookResponse.data.execution.triggerSource, 'webhook');
    assert.equal(
      webhookResponse.data.execution.steps[0].output.orderId,
      'ORD-WEBHOOK-1',
    );

    const executions = await api(base, '/api/executions', { scope: guestScope });
    assert.equal(executions.status, 200);
    assert.ok(
      executions.data.executions.some(
        (run: { triggerSource: string }) => run.triggerSource === 'webhook',
      ),
    );

    const missingWebhook = await api(base, `/api/webhooks/${'e'.repeat(48)}`, {
      method: 'POST',
      body: {},
    });
    assert.equal(missingWebhook.status, 404);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await close(jwksServer);
  }
});

/**
 * server/demoData.ts
 * ------------------------------------------------------------------
 * Data demo (seed workflow + riwayat eksekusi contoh) yang ditanam
 * setiap kali scope/sesi klien baru dibuat, agar studio langsung
 * terasa hidup saat pertama kali dibuka.
 */
import { SEED_WORKFLOWS } from '../src/data/seedWorkflows';
import type { ExecutionRun } from '../src/types/workflow';

export function seedWorkflowsSnapshot() {
  return SEED_WORKFLOWS.map((wf) => ({
    ...structuredClone(wf),
    // Seed adalah contoh, bukan job yang disetujui pengguna.
    active24x7: false,
  }));
}

export function buildDemoExecution(): ExecutionRun {
  return {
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
          amount: 5_400_000,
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
        input: { orderId: 'INV-2026-9041', amount: 5_400_000 },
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
        input: { amount: 5_400_000 },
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
  };
}
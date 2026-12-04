import { lazy, Suspense, useEffect, useState } from 'react';
import {
  Bot,
  GitBranch,
  Globe,
  Layers,
  Loader2,
  PanelLeft,
  Plus,
  Power,
  Save,
  Send,
  Sparkles,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { AiAssistantDrawer } from './components/AiAssistantDrawer';
import { ExecutionDrawer } from './components/ExecutionDrawer';
import { NodeInspector } from './components/NodeInspector';
import { type AppView, type SyncStatus, TopBar } from './components/TopBar';
import { WorkflowCanvas } from './components/WorkflowCanvas';
import { NODE_PALETTE, type NodePaletteItem } from './data/seedWorkflows';
import {
  auth,
  deleteWorkflowFromFirestore,
  googleSignIn,
  initAuth,
  logout,
  saveExecutionToFirestore,
  saveWorkflowToFirestore,
  subscribeUserExecutions,
  subscribeUserWorkflows,
  type User,
} from './lib/firebase';
import type {
  ApiConnectorTemplate,
  ExecutionRun,
  NodeCategory,
  NodeRunStatus,
  SourcePort,
  WorkflowDefinition,
  WorkflowNode,
} from './types/workflow';
import {
  apiFetch,
  clearLegacyScopeStorage,
  purgeScopeForIdentity,
  resetScopeCache,
} from './lib/api';
import {
  autoLayoutNodes,
  getTopologicalOrder,
  validateWorkflowGraph,
} from './utils/workflowEngine';

// [U3] Code-splitting: view berat dimuat per-chunk saat pertama diakses,
// memangkas initial bundle (sebelumnya satu chunk ~935 kB).
const Agents24x7View = lazy(() =>
  import('./components/Agents24x7View').then((m) => ({ default: m.Agents24x7View })),
);
const ApiCatalogView = lazy(() =>
  import('./components/ApiCatalogView').then((m) => ({ default: m.ApiCatalogView })),
);
const ExecutionHistoryView = lazy(() =>
  import('./components/ExecutionHistoryView').then((m) => ({ default: m.ExecutionHistoryView })),
);
const GoogleWorkspaceHub = lazy(() =>
  import('./components/GoogleWorkspaceHub').then((m) => ({ default: m.GoogleWorkspaceHub })),
);

const WORKFLOW_STORAGE_PREFIX = 'kinetikflow_workflows_v2';
const EXECUTION_STORAGE_PREFIX = 'kinetikflow_executions_v2';
const LEGACY_WORKFLOW_KEY = 'kinetikflow_workflows_v1';
const DARK_MODE_KEY = 'kinetikflow_dark_v1';

function identityStorageSuffix(uid: string | null): string {
  return uid ? `uid:${uid}` : 'guest';
}

function workflowStorageKey(uid: string | null): string {
  return `${WORKFLOW_STORAGE_PREFIX}:${identityStorageSuffix(uid)}`;
}

function executionStorageKey(uid: string | null): string {
  return `${EXECUTION_STORAGE_PREFIX}:${identityStorageSuffix(uid)}`;
}

function loadStoredArray<T>(key: string): T[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function createWebhookKey(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function ViewFallback() {
  return (
    <div className="flex-1 flex items-center justify-center bg-slate-50 dark:bg-slate-950">
      <Loader2 className="w-5 h-5 animate-spin text-slate-400" aria-label="Memuat tampilan" />
    </div>
  );
}

function getPaletteIcon(category: NodeCategory) {
  switch (category) {
    case 'trigger':
      return Zap;
    case 'ai_agent':
      return Bot;
    case 'http_api':
      return Globe;
    case 'condition':
      return GitBranch;
    case 'transform':
      return Layers;
    case 'connector':
      return Send;
  }
}

export default function App() {
  // Dark mode dipertahankan antar-reload. [U5]
  const [darkMode, setDarkMode] = useState(() => {
    try {
      return localStorage.getItem(DARK_MODE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [activeView, setActiveView] = useState<AppView>('editor');

  // Firebase Auth & Cloud Firestore sync state
  const [currentUser, setCurrentUser] = useState<User | null>(() => auth.currentUser);
  const [isAuthLoading, setIsAuthLoading] = useState(true);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('offline');

  // Workspace dimulai kosong dan dimuat per identitas setelah Firebase Auth
  // selesai resolve. Tidak ada seed workflow otomatis. [K1]
  const [identityUid, setIdentityUid] = useState<string | null | undefined>(undefined);
  const [workspaceIdentity, setWorkspaceIdentity] = useState<string | null | undefined>(undefined);
  const [workflows, setWorkflows] = useState<WorkflowDefinition[]>([]);
  const [activeWorkflowId, setActiveWorkflowId] = useState<string>('');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [mobilePaletteOpen, setMobilePaletteOpen] = useState(false);

  const [aiPrompt, setAiPrompt] = useState('');
  const [isAssembling, setIsAssembling] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const [bannerMessage, setBannerMessage] = useState<{
    type: 'info' | 'error';
    text: string;
  } | null>(null);

  const [nodeStatuses, setNodeStatuses] = useState<
    Record<string, { status: NodeRunStatus; durationMs?: number }>
  >({});
  const [executions, setExecutions] = useState<ExecutionRun[]>([]);
  const [latestRun, setLatestRun] = useState<ExecutionRun | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [isAiAssistantOpen, setIsAiAssistantOpen] = useState(false);
  const [avatarError, setAvatarError] = useState(false);

  const activeWorkflow =
    workflows.find((w) => w.id === activeWorkflowId) ?? workflows[0];

  const selectedNode =
    activeWorkflow?.nodes.find((n) => n.id === selectedNodeId) ?? null;

  // Sync dark mode class on <html> + persist preferensi [U5]
  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem(DARK_MODE_KEY, darkMode ? '1' : '0');
    } catch {
      // abaikan storage error
    }
  }, [darkMode]);

  // Persist hanya ke namespace identitas aktif. Guard workspaceIdentity
  // mencegah state akun lama tertulis ke namespace akun berikutnya.
  useEffect(() => {
    if (workspaceIdentity === undefined) return;
    try {
      localStorage.setItem(workflowStorageKey(workspaceIdentity), JSON.stringify(workflows));
    } catch {
      // ignore storage errors
    }
  }, [workflows, workspaceIdentity]);

  useEffect(() => {
    if (workspaceIdentity === undefined) return;
    try {
      localStorage.setItem(executionStorageKey(workspaceIdentity), JSON.stringify(executions));
    } catch {
      // ignore storage errors
    }
  }, [executions, workspaceIdentity]);

  // Firebase Auth state listener
  useEffect(() => {
    clearLegacyScopeStorage();
    try {
      // Format lama tidak terikat akun; hapus agar tidak bocor antar-login.
      localStorage.removeItem(LEGACY_WORKFLOW_KEY);
    } catch {
      // abaikan
    }
    const unsub = initAuth(
      (user) => {
        setCurrentUser(user);
        setIdentityUid(user.uid);
        setIsAuthLoading(false);
      },
      () => {
        setCurrentUser(null);
        setIdentityUid(null);
        setIsAuthLoading(false);
        setSyncStatus('offline');
      },
    );
    return () => unsub();
  }, []);

  // Reset workspace ketika identitas berubah (login, logout, ganti akun).
  useEffect(() => {
    if (identityUid === undefined) return;
    resetScopeCache();
    const storedWorkflows = loadStoredArray<WorkflowDefinition>(
      workflowStorageKey(identityUid),
    );
    const storedExecutions = loadStoredArray<ExecutionRun>(
      executionStorageKey(identityUid),
    );
    setWorkflows(storedWorkflows);
    setActiveWorkflowId(storedWorkflows[0]?.id ?? '');
    setSelectedNodeId(
      typeof window !== 'undefined' && window.innerWidth >= 1024
        ? (storedWorkflows[0]?.nodes[1]?.id ?? storedWorkflows[0]?.nodes[0]?.id ?? null)
        : null,
    );
    setExecutions(storedExecutions);
    setLatestRun(storedExecutions[0] ?? null);
    setNodeStatuses({});
    setDrawerOpen(false);
    setWorkspaceIdentity(identityUid);
  }, [identityUid]);

  // Real-time Firestore sync when user is authenticated
  useEffect(() => {
    if (!currentUser) {
      setSyncStatus('offline');
      return;
    }

    setSyncStatus('syncing');
    const subscribedUid = currentUser.uid;

    // Firestore adalah sumber kebenaran cloud. Snapshot kosong tetap
    // diterapkan (tidak lagi memicu seed otomatis) dan disinkronkan ke
    // runtime Express agar scheduler memakai versi yang sama.
    const unsubWorkflows = subscribeUserWorkflows(
      subscribedUid,
      async (cloudWorkflows) => {
        if (auth.currentUser?.uid !== subscribedUid) return;
        setWorkflows(cloudWorkflows);
        setActiveWorkflowId((currId) => {
          const exists = cloudWorkflows.some((w) => w.id === currId);
          return exists ? currId : (cloudWorkflows[0]?.id ?? '');
        });
        try {
          const resp = await apiFetch('/api/workflows/sync', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ workflows: cloudWorkflows }),
          });
          const data = (await resp.json().catch(() => null)) as
            | { workflows?: WorkflowDefinition[]; error?: string }
            | null;
          if (!resp.ok) throw new Error(data?.error || 'Gagal sinkronisasi ke server.');
          if (Array.isArray(data?.workflows)) {
            setWorkflows(data.workflows);
            setActiveWorkflowId((currId) => {
              const exists = data.workflows!.some((w) => w.id === currId);
              return exists ? currId : (data.workflows![0]?.id ?? '');
            });
          }
          setSyncStatus('synced');
        } catch (err) {
          console.error('Express workflow sync error:', err);
          setSyncStatus('error');
          setBannerMessage({
            type: 'error',
            text:
              err instanceof Error
                ? err.message
                : 'Gagal menyinkronkan workflow ke runtime server.',
          });
        }
      },
      (err) => {
        console.error('Firestore workflow sync error:', err);
        setSyncStatus('error');
      },
    );

    // Subscribe to user's executions in Cloud Firestore
    const unsubExecutions = subscribeUserExecutions(
      subscribedUid,
      (cloudRuns) => {
        if (auth.currentUser?.uid !== subscribedUid) return;
        setExecutions(cloudRuns);
        setLatestRun(cloudRuns[0] ?? null);
      },
      (err) => {
        console.error('Firestore executions sync error:', err);
      },
    );

    return () => {
      unsubWorkflows();
      unsubExecutions();
    };
  }, [currentUser]);

  // Polling riwayat eksekusi dari server. [L6] Gabungkan (dedupe by id)
  // dengan riwayat Firestore alih-alih mengabaikan hasil polling.
  const fetchExecutions = async () => {
    try {
      const resp = await apiFetch('/api/executions');
      if (!resp.ok) return;
      const data = (await resp.json()) as { executions?: ExecutionRun[] };
      const serverRuns = Array.isArray(data.executions) ? data.executions : null;
      if (!serverRuns || serverRuns.length === 0) return;
      setExecutions((prev) => {
        const byId = new Map<string, ExecutionRun>();
        for (const run of serverRuns) byId.set(run.id, run);
        for (const run of prev) if (!byId.has(run.id)) byId.set(run.id, run);
        return Array.from(byId.values()).sort(
          (a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime(),
        );
      });
      if (!latestRun && serverRuns[0]) {
        setLatestRun(serverRuns[0]);
      }
    } catch {
      // ignore offline polling errors
    }
  };

  useEffect(() => {
    if (identityUid === undefined) return;
    void fetchExecutions();
    const timer = setInterval(() => {
      void fetchExecutions();
    }, 15_000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identityUid]);

  const updateActiveWorkflow = (
    updater: (wf: WorkflowDefinition) => WorkflowDefinition,
  ) => {
    setWorkflows((prev) =>
      prev.map((w) =>
        w.id === activeWorkflow.id
          ? { ...updater(w), updatedAt: new Date().toISOString() }
          : w,
      ),
    );
  };

  const handleMoveNode = (id: string, x: number, y: number) => {
    updateActiveWorkflow((wf) => ({
      ...wf,
      nodes: wf.nodes.map((n) => (n.id === id ? { ...n, x, y } : n)),
    }));
  };

  const handleUpdateNode = (id: string, patch: Partial<WorkflowNode>) => {
    updateActiveWorkflow((wf) => ({
      ...wf,
      nodes: wf.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)),
    }));
  };

  const handleAddNodeFromPalette = (item: NodePaletteItem) => {
    const id = `node-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const offsetCount = activeWorkflow.nodes.length;
    const newNode: WorkflowNode = {
      id,
      type: item.type,
      title: item.title,
      subtitle: item.subtitle,
      category: item.category,
      x: 100 + (offsetCount % 4) * 280,
      y: 160 + Math.floor(offsetCount / 4) * 160,
      config: structuredClone(item.defaultConfig),
    };

    // [F2] Jangkarkan dari node yang SEDANG DIPILIH, bukan node terakhir.
    const anchorNode = activeWorkflow.nodes.find((n) => n.id === selectedNodeId) ?? null;
    updateActiveWorkflow((wf) => ({
      ...wf,
      nodes: [...wf.nodes, newNode],
      edges: anchorNode
        ? [
            ...wf.edges,
            {
              id: `edge-${Date.now().toString(36)}`,
              source: anchorNode.id,
              target: id,
              sourcePort: 'default',
            },
          ]
        : wf.edges,
    }));
    setSelectedNodeId(id);
  };

  const handleAddConnectorToWorkflow = (tpl: ApiConnectorTemplate) => {
    const id = `node-api-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const offsetCount = activeWorkflow.nodes.length;
    const newNode: WorkflowNode = {
      id,
      type: 'http_request',
      title: tpl.name,
      subtitle: `${tpl.method} ${tpl.baseUrl}`,
      category: 'http_api',
      x: 120 + (offsetCount % 4) * 280,
      y: 200,
      config: {
        method: tpl.method,
        url: tpl.baseUrl,
        authType: tpl.authType,
        authHeaderName: tpl.authHeaderName,
        headersJson: tpl.sampleHeadersJson,
        bodyJson: tpl.sampleBodyJson,
      },
    };
    // [F2] Sama seperti palet: jangkar dari node terpilih.
    const anchorNode = activeWorkflow.nodes.find((n) => n.id === selectedNodeId) ?? null;
    updateActiveWorkflow((wf) => ({
      ...wf,
      nodes: [...wf.nodes, newNode],
      edges: anchorNode
        ? [
            ...wf.edges,
            {
              id: `edge-${Date.now().toString(36)}`,
              source: anchorNode.id,
              target: id,
              sourcePort: 'default',
            },
          ]
        : wf.edges,
    }));
    setSelectedNodeId(id);
    setActiveView('editor');
    setBannerMessage({
      type: 'info',
      text: `Konektor "${tpl.name}" berhasil ditambahkan ke kanvas alur kerja.`,
    });
  };

  const handleDuplicateNode = (id: string) => {
    const orig = activeWorkflow.nodes.find((n) => n.id === id);
    if (!orig) return;
    const copyId = `node-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const copy: WorkflowNode = {
      ...structuredClone(orig),
      id: copyId,
      title: `${orig.title} (Salinan)`,
      x: orig.x + 40,
      y: orig.y + 130,
    };
    updateActiveWorkflow((wf) => ({
      ...wf,
      nodes: [...wf.nodes, copy],
    }));
    setSelectedNodeId(copyId);
  };

  const handleDeleteNode = (id: string) => {
    updateActiveWorkflow((wf) => ({
      ...wf,
      nodes: wf.nodes.filter((n) => n.id !== id),
      edges: wf.edges.filter((e) => e.source !== id && e.target !== id),
    }));
    if (selectedNodeId === id) setSelectedNodeId(null);
  };

  const handleConnectNodes = (
    sourceId: string,
    targetId: string,
    sourcePort: SourcePort,
  ) => {
    const exists = activeWorkflow.edges.some(
      (e) =>
        e.source === sourceId &&
        e.target === targetId &&
        (e.sourcePort ?? 'default') === sourcePort,
    );
    if (exists) return;

    // [L5] Tolak self-connection & koneksi yang menciptakan siklus.
    if (sourceId === targetId) {
      setBannerMessage({
        type: 'error',
        text: 'Node tidak dapat disambungkan ke dirinya sendiri.',
      });
      return;
    }
    const candidateEdges = [
      ...activeWorkflow.edges,
      { id: 'edge-preview', source: sourceId, target: targetId, sourcePort },
    ];
    const { hasCycle } = getTopologicalOrder(activeWorkflow.nodes, candidateEdges);
    if (hasCycle) {
      setBannerMessage({
        type: 'error',
        text: 'Koneksi ditolak: akan menciptakan siklus (cycle) pada alur kerja. Hubungkan node secara berurutan tanpa kembali ke node sebelumnya.',
      });
      return;
    }

    updateActiveWorkflow((wf) => ({
      ...wf,
      edges: [
        ...wf.edges,
        {
          id: `edge-${Date.now().toString(36)}`,
          source: sourceId,
          target: targetId,
          sourcePort,
          label:
            sourcePort === 'true'
              ? 'True'
              : sourcePort === 'false'
                ? 'False'
                : undefined,
        },
      ],
    }));
  };

  const handleDeleteEdge = (edgeId: string) => {
    updateActiveWorkflow((wf) => ({
      ...wf,
      edges: wf.edges.filter((e) => e.id !== edgeId),
    }));
    setSelectedEdgeId(null);
  };

  const handleAutoLayout = () => {
    updateActiveWorkflow((wf) => ({
      ...wf,
      nodes: autoLayoutNodes(wf.nodes, wf.edges),
    }));
  };

  const handleCreateBlankWorkflow = () => {
    const id = `wf-${Date.now().toString(36)}`;
    const blank: WorkflowDefinition = {
      id,
      name: `Alur Baru ${workflows.length + 1}`,
      description: 'Alur otomatisasi visual baru siap dikustomisasi.',
      active24x7: false,
      scheduleIntervalSec: 60,
      triggerType: 'webhook',
      updatedAt: new Date().toISOString(),
      webhookKey: createWebhookKey(),
      nodes: [
        {
          id: `trig-${Date.now().toString(36)}`,
          type: 'webhook_trigger',
          title: 'Webhook Pemicu',
          subtitle: 'POST /webhook/baru',
          category: 'trigger',
          x: 80,
          y: 220,
          config: structuredClone(NODE_PALETTE[0].defaultConfig),
        },
      ],
      edges: [],
    };
    setWorkflows((prev) => [blank, ...prev]);
    setActiveWorkflowId(id);
    setSelectedNodeId(blank.nodes[0].id);
    setActiveView('editor');
    if (currentUser) {
      void saveWorkflowToFirestore(blank, currentUser.uid);
    }
  };

  const handleDeleteWorkflow = async (workflowId: string) => {
    // Hapus dari runtime Express lebih dulu agar scheduler berhenti,
    // termasuk saat penghapusan Firestore gagal.
    try {
      const resp = await apiFetch(`/api/workflows/${workflowId}`, { method: 'DELETE' });
      const data = (await resp.json().catch(() => null)) as { error?: string } | null;
      if (!resp.ok) throw new Error(data?.error || 'Gagal menghapus dari server.');
    } catch (err) {
      setBannerMessage({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Gagal menghentikan workflow di server. Coba lagi.',
      });
      return;
    }

    let cloudDeleteFailed = false;
    if (currentUser) {
      try {
        await deleteWorkflowFromFirestore(workflowId);
      } catch (err) {
        cloudDeleteFailed = true;
        console.error('Failed to delete workflow from Firestore:', err);
      }
    }

    const nextWorkflows = workflows.filter((w) => w.id !== workflowId);
    setWorkflows(nextWorkflows);
    if (activeWorkflowId === workflowId) {
      setActiveWorkflowId(nextWorkflows[0]?.id ?? '');
      setSelectedNodeId(nextWorkflows[0]?.nodes[0]?.id ?? null);
      setNodeStatuses({});
    }
    setBannerMessage({
      type: cloudDeleteFailed ? 'error' : 'info',
      text: cloudDeleteFailed
        ? 'Workflow dihentikan di server dan dihapus lokal, tetapi penghapusan Cloud Firestore gagal. Sinkronisasi ulang mungkin diperlukan.'
        : 'Alur kerja berhasil dihapus dan scheduler dihentikan.',
    });
  };

  const handleSaveWorkflow = async () => {
    setBannerMessage(null);
    if (currentUser) setSyncStatus('syncing');
    const toSave: WorkflowDefinition = {
      ...activeWorkflow,
      webhookKey: activeWorkflow.webhookKey || createWebhookKey(),
      updatedAt: new Date().toISOString(),
    };
    setWorkflows((prev) => prev.map((w) => (w.id === toSave.id ? toSave : w)));
    try {
      const resp = await apiFetch(`/api/workflows/${toSave.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(toSave),
      });
      const data = (await resp.json().catch(() => null)) as
        | { workflow?: WorkflowDefinition; error?: string }
        | null;
      if (!resp.ok || !data?.workflow) {
        throw new Error(data?.error || 'Gagal menyimpan ke server.');
      }
      const saved = data.workflow;
      setWorkflows((prev) => prev.map((w) => (w.id === saved.id ? saved : w)));

      if (currentUser) {
        await saveWorkflowToFirestore(saved, currentUser.uid);
        setSyncStatus('synced');
      }

      setBannerMessage({
        type: 'info',
        text: `Workflow "${saved.name}" tersimpan${
          currentUser ? ' ke Cloud Firestore' : ' secara lokal'
        } dan siap dijalankan.`,
      });
    } catch (err) {
      if (currentUser) setSyncStatus('error');
      setBannerMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Gagal menyimpan workflow.',
      });
    }
  };

  const handleToggle24x7 = async (workflowId: string, active: boolean) => {
    const target = workflows.find((w) => w.id === workflowId);
    if (!target) return;
    const previousState = target.active24x7;
    const keyedTarget: WorkflowDefinition = {
      ...target,
      webhookKey: target.webhookKey || createWebhookKey(),
    };

    // Update optimis di UI.
    setWorkflows((prev) =>
      prev.map((w) =>
        w.id === workflowId
          ? { ...keyedTarget, active24x7: active }
          : w,
      ),
    );
    try {
      // Kirim definisi editor terbaru; server tidak lagi mengabaikan body
      // hanya karena workflow sudah ada di store.
      const resp = await apiFetch(`/api/workflows/${workflowId}/toggle-24x7`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          active24x7: active,
          scheduleIntervalSec: keyedTarget.scheduleIntervalSec,
          workflow: { ...keyedTarget, active24x7: active },
        }),
      });
      const data = (await resp.json().catch(() => null)) as
        | { workflow?: WorkflowDefinition; error?: string }
        | null;
      if (!resp.ok || !data?.workflow) {
        throw new Error(data?.error || 'Gagal mengubah status 24/7.');
      }
      const updated = data.workflow;
      setWorkflows((prev) => prev.map((w) => (w.id === workflowId ? updated : w)));
      if (currentUser) {
        await saveWorkflowToFirestore(updated, currentUser.uid);
      }
    } catch (err) {
      // [F3] Kembalikan state optimis & tampilkan alasan (kuota penuh, dsb.)
      setWorkflows((prev) =>
        prev.map((w) => (w.id === workflowId ? { ...w, active24x7: previousState } : w)),
      );
      setBannerMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Gagal mengubah status 24/7.',
      });
    }
  };

  const handleUpdateInterval = async (workflowId: string, seconds: number) => {
    const target = workflows.find((w) => w.id === workflowId);
    if (!target) return;
    const intervalSec = Math.min(86_400, Math.max(10, Math.round(seconds)));
    if (intervalSec === target.scheduleIntervalSec) return;
    const previousInterval = target.scheduleIntervalSec;
    const updatedTarget: WorkflowDefinition = {
      ...target,
      scheduleIntervalSec: intervalSec,
      webhookKey: target.webhookKey || createWebhookKey(),
    };

    setWorkflows((prev) =>
      prev.map((w) => (w.id === workflowId ? updatedTarget : w)),
    );
    try {
      const resp = await apiFetch(`/api/workflows/${workflowId}/toggle-24x7`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          active24x7: target.active24x7,
          scheduleIntervalSec: intervalSec,
          workflow: updatedTarget,
        }),
      });
      const data = (await resp.json().catch(() => null)) as
        | { workflow?: WorkflowDefinition; error?: string }
        | null;
      if (!resp.ok || !data?.workflow) {
        throw new Error(data?.error || 'Gagal memperbarui interval scheduler.');
      }
      setWorkflows((prev) =>
        prev.map((w) => (w.id === workflowId ? data.workflow! : w)),
      );
      if (currentUser) {
        await saveWorkflowToFirestore(data.workflow, currentUser.uid);
      }
    } catch (err) {
      setWorkflows((prev) =>
        prev.map((w) =>
          w.id === workflowId ? { ...w, scheduleIntervalSec: previousInterval } : w,
        ),
      );
      setBannerMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Gagal memperbarui interval scheduler.',
      });
    }
  };

  const handleRunWorkflow = async (wfToRun: WorkflowDefinition = activeWorkflow) => {
    // [L5] Validasi graf sebelum dieksekusi (siklus, URL kosong, dsb.)
    const validation = validateWorkflowGraph(wfToRun.nodes, wfToRun.edges);
    if (!validation.valid) {
      setBannerMessage({
        type: 'error',
        text: `Alur tidak dapat dijalankan: ${validation.errors[0]}`,
      });
      return;
    }

    setIsRunning(true);
    setBannerMessage(null);
    // [F4] Jangan menandai semua node "running" — gunakan pill global
    // di kanvas; status per node diisi dari hasil eksekusi sungguhan.
    setNodeStatuses({});

    try {
      const resp = await apiFetch('/api/workflows/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workflow: wfToRun }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.execution) {
        throw new Error(data.error || 'Gagal menjalankan alur kerja.');
      }
      const run = data.execution as ExecutionRun;
      const resultMap: Record<string, { status: NodeRunStatus; durationMs?: number }> = {};
      for (const step of run.steps) {
        resultMap[step.nodeId] = {
          status: step.status,
          durationMs: step.durationMs,
        };
      }
      setNodeStatuses(resultMap);
      setLatestRun(run);
      setExecutions((prev) => [run, ...prev]);
      setDrawerOpen(true);

      // Persist run history to Cloud Firestore if signed in
      if (currentUser) {
        void saveExecutionToFirestore(run, currentUser.uid);
      }

      if (run.status === 'error') {
        const firstErr = run.steps.find((s) => s.error)?.error;
        setBannerMessage({
          type: 'error',
          text: firstErr || 'Eksekusi berhenti karena ada node yang gagal.',
        });
      }
    } catch (err) {
      setNodeStatuses({});
      setBannerMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Terjadi kesalahan saat eksekusi.',
      });
    } finally {
      setIsRunning(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setIsAuthLoading(true);
    setBannerMessage(null);
    try {
      const res = await googleSignIn();
      if (res?.user) {
        setCurrentUser(res.user);
        setBannerMessage({
          type: 'info',
          text: `Berhasil masuk sebagai ${res.user.displayName || res.user.email}. Cloud Firestore tersambung!`,
        });
      }
    } catch (err) {
      setBannerMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Gagal masuk dengan Google.',
      });
    } finally {
      setIsAuthLoading(false);
    }
  };

  const handleSignOut = async () => {
    const uid = currentUser?.uid ?? null;
    let serverLogoutFailed = false;
    try {
      // Panggil saat Firebase ID token masih tersedia: server menghentikan
      // scheduler dan membuang scope akun.
      const resp = await apiFetch('/api/session/logout', { method: 'POST' });
      if (!resp.ok) serverLogoutFailed = true;
    } catch {
      serverLogoutFailed = true;
    }

    try {
      await logout();
      purgeScopeForIdentity(uid);
      if (uid) {
        try {
          localStorage.removeItem(workflowStorageKey(uid));
          localStorage.removeItem(executionStorageKey(uid));
        } catch {
          // abaikan
        }
      }
      resetScopeCache();
      setCurrentUser(null);
      setSyncStatus('offline');
      setWorkflows([]);
      setExecutions([]);
      setLatestRun(null);
      setActiveWorkflowId('');
      setSelectedNodeId(null);
      setNodeStatuses({});
      setIdentityUid(null);
      setBannerMessage({
        type: serverLogoutFailed ? 'error' : 'info',
        text: serverLogoutFailed
          ? 'Anda keluar, tetapi sesi server tidak dapat dikonfirmasi berhenti. Scheduler akan dibersihkan oleh TTL.'
          : 'Anda telah keluar. Scope server, scheduler, dan data lokal akun telah dibersihkan.',
      });
    } catch {
      setBannerMessage({
        type: 'error',
        text: 'Gagal keluar dari akun.',
      });
    }
  };

  // [F6] Dipakai bersama oleh bilah Rakit AI dan respons copilot
  // yang membawa workflow hasil perakitan.
  const addAssembledWorkflow = (assembled: WorkflowDefinition) => {
    const withWebhookKey: WorkflowDefinition = {
      ...assembled,
      webhookKey: assembled.webhookKey || createWebhookKey(),
    };
    setWorkflows((prev) => [withWebhookKey, ...prev]);
    setActiveWorkflowId(withWebhookKey.id);
    setSelectedNodeId(withWebhookKey.nodes[0]?.id ?? null);
    setNodeStatuses({});
    if (currentUser) {
      void saveWorkflowToFirestore(withWebhookKey, currentUser.uid);
    }
  };

  const handleAssembleWithAi = async (e: React.FormEvent) => {
    e.preventDefault();
    const prompt = aiPrompt.trim();
    if (!prompt) {
      setBannerMessage({
        type: 'error',
        text: 'Tuliskan deskripsi alur kerja yang ingin dirakit terlebih dahulu.',
      });
      return;
    }

    setIsAssembling(true);
    setBannerMessage(null);
    try {
      const resp = await apiFetch('/api/agent/assemble', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.workflow) {
        throw new Error(data.error || 'Gagal merakit workflow otomatis.');
      }
      const assembled = data.workflow as WorkflowDefinition;
      addAssembledWorkflow(assembled);
      setAiPrompt('');
      setBannerMessage({
        type: 'info',
        text: `Agen AI berhasil merakit "${assembled.name}" (${assembled.nodes.length} node).`,
      });
    } catch (err) {
      setBannerMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Gagal menghubungi Agen AI.',
      });
    } finally {
      setIsAssembling(false);
    }
  };

  const handleQuickTestApi = async (
    method: string,
    url: string,
    headersJson: string,
    bodyJson: string,
  ) => {
    try {
      const headers = headersJson.trim() ? JSON.parse(headersJson) : {};
      const resp = await apiFetch('/api/proxy-http', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ method, url, headers, body: bodyJson }),
      });
      return await resp.json();
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Gagal menguji API.',
      };
    }
  };

  // Tunggu Firebase Auth agar data akun tidak sempat terbaca sebagai tamu.
  if (identityUid === undefined) {
    return (
      <div className="h-screen w-full flex items-center justify-center bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300">
        <Loader2 className="w-5 h-5 animate-spin text-slate-400" aria-label="Memuat sesi" />
      </div>
    );
  }

  // Workspace kosong adalah keadaan valid (tidak ada seed otomatis).
  if (!activeWorkflow) {
    return (
      <div className="h-screen w-full flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 overflow-hidden">
        <TopBar
          activeView={activeView}
          onChangeView={setActiveView}
          onRunActiveWorkflow={() => undefined}
          isRunning={false}
          darkMode={darkMode}
          onToggleDarkMode={() => setDarkMode((d) => !d)}
          user={currentUser}
          syncStatus={syncStatus}
          isAuthLoading={isAuthLoading}
          onSignIn={() => void handleGoogleSignIn()}
          onSignOut={() => void handleSignOut()}
          onToggleAiAssistant={() => setIsAiAssistantOpen((o) => !o)}
          isAiAssistantOpen={isAiAssistantOpen}
        />
        <main className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-md text-center">
            <div className="mx-auto w-12 h-12 rounded-xl bg-blue-600 text-white flex items-center justify-center">
              <Zap className="w-6 h-6" />
            </div>
            <h1 className="mt-4 font-display text-xl font-bold">
              {currentUser && syncStatus === 'syncing'
                ? 'Memuat workflow dari Cloud Firestore…'
                : 'Belum ada alur kerja'}
            </h1>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              Mulai dengan alur kosong atau rakit memakai AI. Tidak ada workflow contoh
              maupun agen 24/7 yang diaktifkan tanpa persetujuan Anda.
            </p>
            <button
              type="button"
              onClick={handleCreateBlankWorkflow}
              className="mt-5 h-10 px-4 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium inline-flex items-center gap-2 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Buat Workflow Pertama
            </button>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="h-screen w-full flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 overflow-hidden">
      <TopBar
        activeView={activeView}
        onChangeView={setActiveView}
        onRunActiveWorkflow={() => void handleRunWorkflow(activeWorkflow)}
        isRunning={isRunning}
        darkMode={darkMode}
        onToggleDarkMode={() => setDarkMode((d) => !d)}
        user={currentUser}
        syncStatus={syncStatus}
        isAuthLoading={isAuthLoading}
        onSignIn={() => void handleGoogleSignIn()}
        onSignOut={() => void handleSignOut()}
        onToggleAiAssistant={() => setIsAiAssistantOpen((o) => !o)}
        isAiAssistantOpen={isAiAssistantOpen}
      />

      {activeView === 'editor' && (
        <div className="flex-1 flex min-h-0 overflow-hidden relative">
          {/* Left Studio Sidebar */}
          <aside
            className={`${
              mobilePaletteOpen
                ? 'fixed inset-y-0 left-0 z-40 flex shadow-xl'
                : 'hidden lg:flex'
            } w-60 shrink-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 flex-col justify-between overflow-hidden`}
          >
            <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-slate-200 dark:border-slate-800 lg:hidden">
              <span className="font-display text-xs font-semibold text-slate-900 dark:text-slate-100">
                Alur &amp; Komponen Node
              </span>
              <button
                type="button"
                onClick={() => setMobilePaletteOpen(false)}
                aria-label="Tutup panel komponen"
                className="w-7 h-7 rounded hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-3.5 space-y-5">
              {/* Workflow Switcher */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                    Alur Kerja Anda
                  </span>
                  <button
                    type="button"
                    onClick={handleCreateBlankWorkflow}
                    aria-label="Buat alur kerja baru"
                    className="h-6 px-2 rounded-sm hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-blue-600 dark:text-blue-400 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Baru</span>
                  </button>
                </div>
                <div className="space-y-1">
                  {workflows.map((wf) => {
                    const isCurrent = wf.id === activeWorkflow.id;
                    return (
                      <div
                        key={wf.id}
                        className={`group relative flex items-center justify-between rounded-md transition-colors ${
                          isCurrent
                            ? 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-900 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setActiveWorkflowId(wf.id);
                            setSelectedNodeId(wf.nodes[0]?.id ?? null);
                            setNodeStatuses({});
                          }}
                          className="flex-1 px-2.5 py-2 text-left cursor-pointer min-w-0"
                        >
                          <p className="text-xs font-semibold truncate">{wf.name}</p>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 font-mono tabular-nums">
                            {wf.nodes.length} node · {wf.active24x7 ? 'Aktif 24/7' : 'Manual'}
                          </p>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleDeleteWorkflow(wf.id);
                          }}
                          title={`Hapus ${wf.name}`}
                          className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1.5 mr-1 text-slate-400 hover:text-red-600 rounded cursor-pointer transition-opacity"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Node Palette */}
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800">
                <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-2">
                  Tambah Komponen Node
                </p>
                <div className="space-y-1.5">
                  {NODE_PALETTE.map((item) => {
                    const Icon = getPaletteIcon(item.category);
                    return (
                      <button
                        key={item.type}
                        type="button"
                        onClick={() => handleAddNodeFromPalette(item)}
                        className="w-full p-2 rounded-md border border-slate-200 dark:border-slate-800 hover:border-blue-400 dark:hover:border-blue-600 bg-white dark:bg-slate-900 text-left flex items-start gap-2.5 transition-colors cursor-pointer"
                      >
                        <div className="w-7 h-7 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 flex items-center justify-center shrink-0 mt-0.5">
                          <Icon className="w-3.5 h-3.5" />
                        </div>
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">
                            {item.title}
                          </p>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {item.subtitle}
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Operator Profile Footer */}
            <div className="p-3 border-t border-slate-200 dark:border-slate-800 flex items-center gap-2.5">
              {currentUser?.photoURL && !avatarError ? (
                <img
                  src={currentUser.photoURL}
                  alt={currentUser.displayName || 'Foto profil'}
                  referrerPolicy="no-referrer"
                  onError={() => setAvatarError(true)}
                  className="w-8 h-8 rounded-full object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                />
              ) : !avatarError ? (
                <img
                  src="/src/assets/images/avatar_operator_1796331387521.jpg"
                  alt="Foto profil arsitek otomatisasi"
                  referrerPolicy="no-referrer"
                  onError={() => setAvatarError(true)}
                  className="w-8 h-8 rounded-full object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                />
              ) : (
                <div className="w-8 h-8 rounded-full bg-blue-600 text-white text-xs font-semibold flex items-center justify-center shrink-0">
                  {currentUser
                    ? (currentUser.displayName || currentUser.email || 'U').charAt(0).toUpperCase()
                    : 'KF'}
                </div>
              )}
              <div className="min-w-0">
                <p className="text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">
                  {currentUser?.displayName || 'Studio Otomatisasi'}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {currentUser ? 'Akun Cloud Firestore' : 'Mode Offline / Tamu'}
                </p>
              </div>
            </div>
          </aside>

          {/* Center Canvas Column */}
          <main className="flex-1 flex flex-col min-w-0 overflow-hidden">
            {/* Workspace Contextual Sub-Toolbar */}
            <div className="px-3 sm:px-4 py-2 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0 flex-1 basis-56">
                <button
                  type="button"
                  onClick={() => setMobilePaletteOpen(true)}
                  aria-label="Buka daftar komponen node"
                  className="lg:hidden h-8 px-2.5 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                >
                  <PanelLeft className="w-3.5 h-3.5" />
                  <span>Node</span>
                </button>
                <input
                  type="text"
                  aria-label="Judul alur kerja"
                  value={activeWorkflow.name}
                  onChange={(e) =>
                    updateActiveWorkflow((wf) => ({ ...wf, name: e.target.value }))
                  }
                  className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100 bg-transparent border-b border-transparent hover:border-slate-300 focus:border-blue-600 focus:outline-none px-1 py-0.5 flex-1 min-w-0 truncate"
                />
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    void handleToggle24x7(activeWorkflow.id, !activeWorkflow.active24x7)
                  }
                  aria-pressed={activeWorkflow.active24x7}
                  className={`h-8 px-2.5 rounded-md border text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                    activeWorkflow.active24x7
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                      : 'bg-slate-50 dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  <Power className="w-3 h-3" />
                  <span>{activeWorkflow.active24x7 ? 'Agen 24/7 Aktif' : 'Aktifkan 24/7'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleSaveWorkflow()}
                  className="h-8 px-3 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>Simpan</span>
                </button>
              </div>
            </div>

            {/* Autonomous AI Workflow Assembler Bar */}
            <form
              onSubmit={handleAssembleWithAi}
              className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-900/70 flex items-center gap-2.5"
            >
              <label htmlFor="ai-assembler-input" className="sr-only">
                Perintah rakit alur kerja otomatis dengan AI
              </label>
              <div className="relative flex-1">
                <Sparkles className="w-4 h-4 text-blue-600 dark:text-blue-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="ai-assembler-input"
                  type="text"
                  value={aiPrompt}
                  onChange={(e) => setAiPrompt(e.target.value)}
                  placeholder="Rakit workflow mandiri dengan AI... Contoh: Pantau webhook order, analisis risiko dengan AI, lalu kirim alert WhatsApp"
                  className="w-full h-9 pl-9 pr-3 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs sm:text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <button
                type="submit"
                disabled={isAssembling}
                className="h-9 px-4 rounded-md bg-slate-900 hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {isAssembling ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Merakit...</span>
                  </>
                ) : (
                  <span>Rakit Workflow AI</span>
                )}
              </button>
            </form>

            {/* Feedback Banner */}
            {bannerMessage && (
              <div
                role="status"
                className={`px-4 py-2 text-xs flex items-center justify-between gap-4 border-b ${
                  bannerMessage.type === 'error'
                    ? 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900 text-red-700 dark:text-red-300'
                    : 'bg-blue-50 dark:bg-blue-950/40 border-blue-200 dark:border-blue-900 text-blue-700 dark:text-blue-300'
                }`}
              >
                <span>{bannerMessage.text}</span>
                <button
                  type="button"
                  onClick={() => setBannerMessage(null)}
                  className="font-medium underline cursor-pointer shrink-0"
                >
                  Tutup
                </button>
              </div>
            )}

            {/* Visual Graph Canvas */}
            <WorkflowCanvas
              nodes={activeWorkflow.nodes}
              edges={activeWorkflow.edges}
              selectedNodeId={selectedNodeId}
              selectedEdgeId={selectedEdgeId}
              nodeStatuses={nodeStatuses}
              isExecuting={isRunning}
              onSelectNode={setSelectedNodeId}
              onSelectEdge={setSelectedEdgeId}
              onMoveNode={handleMoveNode}
              onConnectNodes={handleConnectNodes}
              onDeleteEdge={handleDeleteEdge}
              onAutoLayout={handleAutoLayout}
            />

            {/* Collapsible Execution Result Drawer */}
            <ExecutionDrawer
              execution={latestRun}
              isOpen={drawerOpen}
              onToggleOpen={() => setDrawerOpen((o) => !o)}
            />
          </main>

          {/* Right Node Inspector */}
          <NodeInspector
            node={selectedNode}
            webhookKey={activeWorkflow.webhookKey}
            onUpdateNode={handleUpdateNode}
            onDuplicateNode={handleDuplicateNode}
            onDeleteNode={handleDeleteNode}
            onClose={() => setSelectedNodeId(null)}
            onQuickTestApi={handleQuickTestApi}
          />
        </div>
      )}

      {activeView === 'integrations' && (
        <Suspense fallback={<ViewFallback />}>
          <ApiCatalogView onAddConnectorToWorkflow={handleAddConnectorToWorkflow} />
        </Suspense>
      )}

      {activeView === 'agents' && (
        <Suspense fallback={<ViewFallback />}>
          <Agents24x7View
            workflows={workflows}
            executions={executions}
            onToggle24x7={(id, active) => void handleToggle24x7(id, active)}
            onUpdateInterval={(id, seconds) => void handleUpdateInterval(id, seconds)}
            onRunWorkflow={(wf) => {
              setActiveWorkflowId(wf.id);
              setActiveView('editor');
              void handleRunWorkflow(wf);
            }}
            onOpenInEditor={(id) => {
              setActiveWorkflowId(id);
              setActiveView('editor');
            }}
          />
        </Suspense>
      )}

      {activeView === 'history' && (
        <Suspense fallback={<ViewFallback />}>
          <ExecutionHistoryView
            executions={executions}
            onRefresh={() => void fetchExecutions()}
          />
        </Suspense>
      )}

      {activeView === 'drive' && (
        <Suspense fallback={<ViewFallback />}>
          <GoogleWorkspaceHub
            workflows={workflows}
            onImportWorkflow={(rawImported) => {
              const imported: WorkflowDefinition = {
                ...rawImported,
                webhookKey: rawImported.webhookKey || createWebhookKey(),
              };
              setWorkflows((prev) => {
                const existingIdx = prev.findIndex((w) => w.id === imported.id);
                if (existingIdx !== -1) {
                  const copy = [...prev];
                  copy[existingIdx] = imported;
                  return copy;
                }
                return [imported, ...prev];
              });
              if (currentUser) {
                void saveWorkflowToFirestore(imported, currentUser.uid);
              }
              setActiveWorkflowId(imported.id);
              setActiveView('editor');
            }}
          />
        </Suspense>
      )}

      {/* Floating Copilot Launcher Button */}
      {!isAiAssistantOpen && (
        <button
          type="button"
          onClick={() => setIsAiAssistantOpen(true)}
          aria-label="Buka Asisten AI Copilot"
          className="fixed bottom-5 right-5 z-40 h-11 px-4 rounded-full bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white text-xs sm:text-sm font-semibold shadow-lg hover:shadow-xl inline-flex items-center gap-2 cursor-pointer transition-all transform hover:-translate-y-0.5 active:scale-95"
        >
          <Sparkles className="w-4 h-4 fill-current text-amber-300 animate-pulse" />
          <span>Copilot AI</span>
        </button>
      )}

      {/* Interactive AI Workflow Assistant Drawer */}
      <AiAssistantDrawer
        isOpen={isAiAssistantOpen}
        onClose={() => setIsAiAssistantOpen(false)}
        activeWorkflow={activeWorkflow}
        allWorkflows={workflows}
        recentExecutions={executions}
        onRunWorkflow={(wf) => void handleRunWorkflow(wf || activeWorkflow)}
        onToggle24x7={(id, active) => void handleToggle24x7(id, active)}
        onAutoLayout={handleAutoLayout}
        onCreateWorkflow={handleCreateBlankWorkflow}
        onAddWorkflow={addAssembledWorkflow}
        onOpenWorkspaceHub={() => setActiveView('drive')}
      />
    </div>
  );
}

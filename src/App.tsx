import { useEffect, useState } from 'react';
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
import { Agents24x7View } from './components/Agents24x7View';
import { AiAssistantDrawer } from './components/AiAssistantDrawer';
import { ApiCatalogView } from './components/ApiCatalogView';
import { ExecutionDrawer } from './components/ExecutionDrawer';
import { GoogleWorkspaceHub } from './components/GoogleWorkspaceHub';
import { ExecutionHistoryView } from './components/ExecutionHistoryView';
import { NodeInspector } from './components/NodeInspector';
import { type AppView, type SyncStatus, TopBar } from './components/TopBar';
import { WorkflowCanvas } from './components/WorkflowCanvas';
import { NODE_PALETTE, type NodePaletteItem, SEED_WORKFLOWS } from './data/seedWorkflows';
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
import { autoLayoutNodes } from './utils/workflowEngine';

const STORAGE_KEY = 'kinetikflow_workflows_v1';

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
  const [darkMode, setDarkMode] = useState(false);
  const [activeView, setActiveView] = useState<AppView>('editor');

  // Firebase Auth & Cloud Firestore sync state
  const [currentUser, setCurrentUser] = useState<User | null>(() => auth.currentUser);
  const [isAuthLoading, setIsAuthLoading] = useState(true);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('offline');

  const [workflows, setWorkflows] = useState<WorkflowDefinition[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {
      // ignore storage errors
    }
    return SEED_WORKFLOWS;
  });

  const [activeWorkflowId, setActiveWorkflowId] = useState<string>(
    () => workflows[0]?.id ?? SEED_WORKFLOWS[0].id,
  );
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(() =>
    typeof window !== 'undefined' && window.innerWidth >= 1024
      ? (workflows[0]?.nodes[1]?.id ?? null)
      : null,
  );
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

  // Sync dark mode class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [darkMode]);

  // Persist workflows locally
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(workflows));
    } catch {
      // ignore storage errors
    }
  }, [workflows]);

  // Firebase Auth state listener
  useEffect(() => {
    const unsub = initAuth(
      (user) => {
        setCurrentUser(user);
        setIsAuthLoading(false);
      },
      () => {
        setCurrentUser(null);
        setIsAuthLoading(false);
        setSyncStatus('offline');
      },
    );
    return () => unsub();
  }, []);

  // Real-time Firestore sync when user is authenticated
  useEffect(() => {
    if (!currentUser) {
      setSyncStatus('offline');
      return;
    }

    setSyncStatus('syncing');

    // Subscribe to user's workflows in Cloud Firestore
    const unsubWorkflows = subscribeUserWorkflows(
      currentUser.uid,
      async (cloudWorkflows) => {
        setSyncStatus('synced');
        if (cloudWorkflows.length > 0) {
          setWorkflows(cloudWorkflows);
          setActiveWorkflowId((currId) => {
            const exists = cloudWorkflows.some((w) => w.id === currId);
            return exists ? currId : cloudWorkflows[0].id;
          });
        } else {
          // Newly registered user: seed initial workflows to user's Firestore collection
          setSyncStatus('syncing');
          try {
            for (const sw of SEED_WORKFLOWS) {
              await saveWorkflowToFirestore(sw, currentUser.uid);
            }
            setSyncStatus('synced');
          } catch (err) {
            console.error('Error seeding workflows to Firestore:', err);
            setSyncStatus('error');
          }
        }
      },
      (err) => {
        console.error('Firestore workflow sync error:', err);
        setSyncStatus('error');
      },
    );

    // Subscribe to user's executions in Cloud Firestore
    const unsubExecutions = subscribeUserExecutions(
      currentUser.uid,
      (cloudRuns) => {
        if (cloudRuns.length > 0) {
          setExecutions(cloudRuns);
          setLatestRun((prev) => prev ?? cloudRuns[0]);
        }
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

  // Initial fetch of execution history from server
  const fetchExecutions = async () => {
    try {
      const resp = await fetch('/api/executions');
      if (resp.ok) {
        const data = await resp.json();
        if (Array.isArray(data.executions) && data.executions.length > 0) {
          setExecutions((prev) => (prev.length > 0 ? prev : data.executions));
          if (!latestRun && data.executions[0]) {
            setLatestRun(data.executions[0]);
          }
        }
      }
    } catch {
      // ignore offline polling errors
    }
  };

  useEffect(() => {
    void fetchExecutions();
    const timer = setInterval(() => {
      void fetchExecutions();
    }, 15_000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
    const id = `node-${Date.now().toString(36)}`;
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

    const lastNode = activeWorkflow.nodes[activeWorkflow.nodes.length - 1];
    updateActiveWorkflow((wf) => ({
      ...wf,
      nodes: [...wf.nodes, newNode],
      edges: lastNode
        ? [
            ...wf.edges,
            {
              id: `edge-${Date.now().toString(36)}`,
              source: lastNode.id,
              target: id,
              sourcePort: 'default',
            },
          ]
        : wf.edges,
    }));
    setSelectedNodeId(id);
  };

  const handleAddConnectorToWorkflow = (tpl: ApiConnectorTemplate) => {
    const id = `node-api-${Date.now().toString(36)}`;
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
    const lastNode = activeWorkflow.nodes[activeWorkflow.nodes.length - 1];
    updateActiveWorkflow((wf) => ({
      ...wf,
      nodes: [...wf.nodes, newNode],
      edges: lastNode
        ? [
            ...wf.edges,
            {
              id: `edge-${Date.now().toString(36)}`,
              source: lastNode.id,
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
    const copyId = `node-${Date.now().toString(36)}`;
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
    if (workflows.length <= 1) {
      setBannerMessage({
        type: 'error',
        text: 'Minimal harus ada 1 alur kerja di dalam studio.',
      });
      return;
    }
    if (currentUser) {
      try {
        await deleteWorkflowFromFirestore(workflowId);
      } catch (err) {
        console.error('Failed to delete workflow from Firestore:', err);
      }
    }
    const nextWorkflows = workflows.filter((w) => w.id !== workflowId);
    setWorkflows(nextWorkflows);
    if (activeWorkflowId === workflowId) {
      setActiveWorkflowId(nextWorkflows[0].id);
      setSelectedNodeId(nextWorkflows[0].nodes[0]?.id ?? null);
      setNodeStatuses({});
    }
    setBannerMessage({
      type: 'info',
      text: 'Alur kerja berhasil dihapus.',
    });
  };

  const handleSaveWorkflow = async () => {
    setBannerMessage(null);
    if (currentUser) setSyncStatus('syncing');
    try {
      const resp = await fetch(`/api/workflows/${activeWorkflow.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(activeWorkflow),
      });
      if (!resp.ok) throw new Error('Gagal menyimpan ke server.');

      if (currentUser) {
        await saveWorkflowToFirestore(activeWorkflow, currentUser.uid);
        setSyncStatus('synced');
      }

      setBannerMessage({
        type: 'info',
        text: `Workflow "${activeWorkflow.name}" tersimpan${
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
    setWorkflows((prev) =>
      prev.map((w) => (w.id === workflowId ? { ...w, active24x7: active } : w)),
    );
    try {
      const target = workflows.find((w) => w.id === workflowId);
      if (target) {
        await fetch('/api/workflows', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...target, active24x7: active }),
        });
        if (currentUser) {
          await saveWorkflowToFirestore({ ...target, active24x7: active }, currentUser.uid);
        }
      }
      await fetch(`/api/workflows/${workflowId}/toggle-24x7`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ active24x7: active }),
      });
    } catch {
      // keep optimistic UI if transient
    }
  };

  const handleRunWorkflow = async (wfToRun: WorkflowDefinition = activeWorkflow) => {
    setIsRunning(true);
    setBannerMessage(null);
    const initialMap: Record<string, { status: NodeRunStatus }> = {};
    for (const n of wfToRun.nodes) {
      initialMap[n.id] = { status: 'running' };
    }
    setNodeStatuses(initialMap);

    try {
      const resp = await fetch('/api/workflows/run', {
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
    try {
      await logout();
      setCurrentUser(null);
      setSyncStatus('offline');
      setBannerMessage({
        type: 'info',
        text: 'Anda telah keluar. Studio kini beroperasi dalam mode penyimpanan lokal.',
      });
    } catch {
      setBannerMessage({
        type: 'error',
        text: 'Gagal keluar dari akun.',
      });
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
      const resp = await fetch('/api/agent/assemble', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.workflow) {
        throw new Error(data.error || 'Gagal merakit workflow otomatis.');
      }
      const assembled = data.workflow as WorkflowDefinition;
      setWorkflows((prev) => [assembled, ...prev]);
      setActiveWorkflowId(assembled.id);
      setSelectedNodeId(assembled.nodes[0]?.id ?? null);
      setNodeStatuses({});
      setAiPrompt('');
      if (currentUser) {
        void saveWorkflowToFirestore(assembled, currentUser.uid);
      }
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
      const resp = await fetch('/api/proxy-http', {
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
                        {workflows.length > 1 && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDeleteWorkflow(wf.id);
                            }}
                            title={`Hapus ${wf.name}`}
                            className="opacity-0 group-hover:opacity-100 p-1.5 mr-1 text-slate-400 hover:text-red-600 rounded cursor-pointer transition-opacity"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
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
            onUpdateNode={handleUpdateNode}
            onDuplicateNode={handleDuplicateNode}
            onDeleteNode={handleDeleteNode}
            onClose={() => setSelectedNodeId(null)}
            onQuickTestApi={handleQuickTestApi}
          />
        </div>
      )}

      {activeView === 'integrations' && (
        <ApiCatalogView onAddConnectorToWorkflow={handleAddConnectorToWorkflow} />
      )}

      {activeView === 'agents' && (
        <Agents24x7View
          workflows={workflows}
          executions={executions}
          onToggle24x7={(id, active) => void handleToggle24x7(id, active)}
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
      )}

      {activeView === 'history' && (
        <ExecutionHistoryView
          executions={executions}
          onRefresh={() => void fetchExecutions()}
        />
      )}

      {activeView === 'drive' && (
        <GoogleWorkspaceHub
          workflows={workflows}
          onImportWorkflow={(imported) => {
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
        onOpenWorkspaceHub={() => setActiveView('drive')}
      />
    </div>
  );
}

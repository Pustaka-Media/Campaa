import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bot,
  CheckCircle2,
  GitBranch,
  Globe,
  Layers,
  Loader2,
  Maximize2,
  Minus,
  Plus,
  Send,
  Trash2,
  XCircle,
  Zap,
} from 'lucide-react';
import type {
  NodeCategory,
  NodeRunStatus,
  SourcePort,
  WorkflowEdge,
  WorkflowNode,
} from '../types/workflow';
import { computeBezierPath } from '../utils/workflowEngine';

interface WorkflowCanvasProps {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  nodeStatuses: Record<string, { status: NodeRunStatus; durationMs?: number }>;
  /** [F4] Sedang ada eksekusi — tampilkan pill status global. */
  isExecuting?: boolean;
  onSelectNode: (id: string | null) => void;
  onSelectEdge: (id: string | null) => void;
  onMoveNode: (id: string, x: number, y: number) => void;
  onConnectNodes: (sourceId: string, targetId: string, sourcePort: SourcePort) => void;
  onDeleteEdge: (edgeId: string) => void;
  onAutoLayout: () => void;
}

const NODE_WIDTH = 248;
const NODE_HEIGHT = 104;

function getCategoryMeta(category: NodeCategory) {
  switch (category) {
    case 'trigger':
      return {
        label: 'Pemicu',
        icon: Zap,
        iconBg: 'bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300',
      };
    case 'ai_agent':
      return {
        label: 'Agen AI',
        icon: Bot,
        iconBg: 'bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300',
      };
    case 'http_api':
      return {
        label: 'HTTP API',
        icon: Globe,
        iconBg: 'bg-sky-50 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300',
      };
    case 'condition':
      return {
        label: 'Kondisi',
        icon: GitBranch,
        iconBg: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
      };
    case 'transform':
      return {
        label: 'Transformasi',
        icon: Layers,
        iconBg: 'bg-teal-50 text-teal-700 dark:bg-teal-950/60 dark:text-teal-300',
      };
    case 'connector':
      return {
        label: 'Konektor',
        icon: Send,
        iconBg: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300',
      };
  }
}

export function WorkflowCanvas({
  nodes,
  edges,
  selectedNodeId,
  selectedEdgeId,
  nodeStatuses,
  isExecuting = false,
  onSelectNode,
  onSelectEdge,
  onMoveNode,
  onConnectNodes,
  onDeleteEdge,
  onAutoLayout,
}: WorkflowCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(0.75);
  const [pan, setPan] = useState({ x: 0, y: 0 });

  const fitToViewport = useCallback(() => {
    const el = containerRef.current;
    if (!el || nodes.length === 0) return;
    const rect = el.getBoundingClientRect();
    if (rect.width < 100 || rect.height < 100) return;

    const minX = Math.min(...nodes.map((n) => n.x));
    const maxX = Math.max(...nodes.map((n) => n.x + NODE_WIDTH));
    const minY = Math.min(...nodes.map((n) => n.y));
    const maxY = Math.max(...nodes.map((n) => n.y + NODE_HEIGHT));

    const graphW = Math.max(240, maxX - minX);
    const graphH = Math.max(140, maxY - minY);
    const padX = 48;
    const padY = 48;

    const scaleX = (rect.width - padX * 2) / graphW;
    const scaleY = (rect.height - padY * 2) / graphH;
    const nextZoom = Math.min(1, Math.max(0.28, Number(Math.min(scaleX, scaleY).toFixed(2))));

    const nextPanX = Math.round((rect.width - graphW * nextZoom) / 2 - minX * nextZoom);
    const nextPanY = Math.round((rect.height - graphH * nextZoom) / 2 - minY * nextZoom);

    setZoom(nextZoom);
    setPan({ x: nextPanX, y: nextPanY });
  }, [nodes]);

  const graphSignature = nodes.map((n) => n.id).join(',');
  const lastSignatureRef = useRef<string>('');

  useEffect(() => {
    if (nodes.length > 0 && lastSignatureRef.current !== graphSignature) {
      lastSignatureRef.current = graphSignature;
      fitToViewport();
    }
  }, [graphSignature, nodes.length, fitToViewport]);
  const [draggingNode, setDraggingNode] = useState<{
    id: string;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
  } | null>(null);
  const [panning, setPanning] = useState<{
    startClientX: number;
    startClientY: number;
    origPanX: number;
    origPanY: number;
  } | null>(null);
  const [connectingFrom, setConnectingFrom] = useState<{
    nodeId: string;
    port: SourcePort;
    x: number;
    y: number;
    cursorX: number;
    cursorY: number;
  } | null>(null);

  const nodeMap = new Map(nodes.map((n) => [n.id, n]));

  const getPortPosition = (node: WorkflowNode, side: 'in' | 'out', port: SourcePort = 'default') => {
    if (side === 'in') {
      return { x: node.x, y: node.y + NODE_HEIGHT / 2 };
    }
    if (node.category === 'condition') {
      if (port === 'true') return { x: node.x + NODE_WIDTH, y: node.y + 34 };
      if (port === 'false') return { x: node.x + NODE_WIDTH, y: node.y + 72 };
    }
    return { x: node.x + NODE_WIDTH, y: node.y + NODE_HEIGHT / 2 };
  };

  const toCanvasCoords = (clientX: number, clientY: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return {
      x: (clientX - rect.left - pan.x) / zoom,
      y: (clientY - rect.top - pan.y) / zoom,
    };
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target.closest('[data-node-card]') || target.closest('[data-edge-action]')) {
      return;
    }
    onSelectNode(null);
    onSelectEdge(null);
    // [U4] Tangkap pointer agar pan tetap-tracking walau kursor keluar
    // dari kontainer sebelum tombol dilepas.
    containerRef.current?.setPointerCapture(e.pointerId);
    setPanning({
      startClientX: e.clientX,
      startClientY: e.clientY,
      origPanX: pan.x,
      origPanY: pan.y,
    });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingNode) {
      const dx = (e.clientX - draggingNode.startClientX) / zoom;
      const dy = (e.clientY - draggingNode.startClientY) / zoom;
      onMoveNode(
        draggingNode.id,
        Math.max(16, Math.round(draggingNode.origX + dx)),
        Math.max(16, Math.round(draggingNode.origY + dy)),
      );
      return;
    }

    if (panning) {
      setPan({
        x: panning.origPanX + (e.clientX - panning.startClientX),
        y: panning.origPanY + (e.clientY - panning.startClientY),
      });
      return;
    }

    if (connectingFrom) {
      const coords = toCanvasCoords(e.clientX, e.clientY);
      setConnectingFrom((prev) =>
        prev ? { ...prev, cursorX: coords.x, cursorY: coords.y } : null,
      );
    }
  };

  const handlePointerUp = () => {
    setDraggingNode(null);
    setPanning(null);
    setConnectingFrom(null);
  };

  return (
    <div
      ref={containerRef}
      data-testid="workflow-canvas"
      onPointerDown={handleCanvasPointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      className="relative flex-1 overflow-hidden canvas-dot-grid select-none"
    >
      {/* Transformed Canvas Layer */}
      <div
        style={{
          transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
          transformOrigin: '0 0',
        }}
        className="absolute inset-0"
      >
        {/* SVG Edges Layer */}
        <svg
          className="absolute inset-0 w-[4000px] h-[3000px] pointer-events-none overflow-visible"
          aria-hidden="true"
        >
          <defs>
            <marker
              id="arrow-default"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="#94a3b8" />
            </marker>
            <marker
              id="arrow-active"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="#2563eb" />
            </marker>
          </defs>

          {edges.map((edge) => {
            const sourceNode = nodeMap.get(edge.source);
            const targetNode = nodeMap.get(edge.target);
            if (!sourceNode || !targetNode) return null;

            const start = getPortPosition(sourceNode, 'out', edge.sourcePort ?? 'default');
            const end = getPortPosition(targetNode, 'in');
            const pathD = computeBezierPath(start.x, start.y, end.x, end.y);
            const isSelected = selectedEdgeId === edge.id;
            const sourceRun = nodeStatuses[sourceNode.id]?.status;
            const isFlowing = sourceRun === 'running' || sourceRun === 'success';

            const midX = (start.x + end.x) / 2;
            const midY = (start.y + end.y) / 2;

            return (
              <g key={edge.id} className="pointer-events-auto">
                {/* Invisible wider hit target */}
                <path
                  d={pathD}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={16}
                  className="cursor-pointer"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    onSelectEdge(edge.id);
                    onSelectNode(null);
                  }}
                />
                <path
                  d={pathD}
                  fill="none"
                  stroke={isSelected ? '#2563eb' : isFlowing ? '#3b82f6' : '#94a3b8'}
                  strokeWidth={isSelected ? 2.5 : 2}
                  markerEnd={isSelected || isFlowing ? 'url(#arrow-active)' : 'url(#arrow-default)'}
                />
                {edge.label && (
                  <g transform={`translate(${midX}, ${midY - 12})`}>
                    <rect
                      x={-38}
                      y={-10}
                      width={76}
                      height={20}
                      rx={4}
                      className="fill-white dark:fill-slate-900 stroke-slate-200 dark:stroke-slate-700"
                      strokeWidth={1}
                    />
                    <text
                      textAnchor="middle"
                      dominantBaseline="central"
                      className="fill-slate-600 dark:fill-slate-300 text-[10px] font-medium"
                    >
                      {edge.label}
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {/* In-progress connection preview line */}
          {connectingFrom && (
            <path
              d={computeBezierPath(
                connectingFrom.x,
                connectingFrom.y,
                connectingFrom.cursorX,
                connectingFrom.cursorY,
              )}
              fill="none"
              stroke="#2563eb"
              strokeWidth={2}
              strokeDasharray="5 5"
            />
          )}
        </svg>

        {/* Delete button for selected edge */}
        {selectedEdgeId && (() => {
          const edge = edges.find((e) => e.id === selectedEdgeId);
          const s = edge ? nodeMap.get(edge.source) : undefined;
          const t = edge ? nodeMap.get(edge.target) : undefined;
          if (!edge || !s || !t) return null;
          const p1 = getPortPosition(s, 'out', edge.sourcePort ?? 'default');
          const p2 = getPortPosition(t, 'in');
          return (
            <button
              type="button"
              data-edge-action
              aria-label="Hapus koneksi terpilih"
              onClick={() => onDeleteEdge(edge.id)}
              style={{
                left: `${(p1.x + p2.x) / 2 - 14}px`,
                top: `${(p1.y + p2.y) / 2 - 14}px`,
              }}
              className="absolute z-30 w-7 h-7 rounded-md bg-red-600 hover:bg-red-700 text-white shadow-sm flex items-center justify-center cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          );
        })()}

        {/* Nodes Layer */}
        {nodes.map((node) => {
          const meta = getCategoryMeta(node.category);
          const Icon = meta.icon;
          const isSelected = selectedNodeId === node.id;
          const runInfo = nodeStatuses[node.id];
          const runStatus = runInfo?.status ?? 'idle';

          return (
            <div
              key={node.id}
              data-node-card
              data-testid={`workflow-node-${node.id}`}
              style={{
                left: `${node.x}px`,
                top: `${node.y}px`,
                width: `${NODE_WIDTH}px`,
                minHeight: `${NODE_HEIGHT}px`,
              }}
              onPointerDown={(e) => {
                const target = e.target as HTMLElement;
                if (target.closest('[data-port-handle]')) return;
                e.stopPropagation();
                onSelectNode(node.id);
                onSelectEdge(null);
                // [U4] Pointer capture: drag tidak "menempel" saat kursor
                // keluar dari kontainer kanvas.
                containerRef.current?.setPointerCapture(e.pointerId);
                setDraggingNode({
                  id: node.id,
                  startClientX: e.clientX,
                  startClientY: e.clientY,
                  origX: node.x,
                  origY: node.y,
                });
              }}
              className={`absolute rounded-lg bg-white dark:bg-slate-900 border transition-shadow cursor-grab active:cursor-grabbing ${
                isSelected
                  ? 'border-blue-600 ring-2 ring-blue-600/20 shadow-md z-20'
                  : runStatus === 'running'
                    ? 'border-blue-500 shadow-sm z-10'
                    : runStatus === 'error'
                      ? 'border-red-500 shadow-sm z-10'
                      : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 shadow-xs z-10'
              }`}
            >
              {/* Input Handle */}
              {node.category !== 'trigger' && (
                <button
                  type="button"
                  data-port-handle
                  aria-label={`Port masuk ${node.title}`}
                  onPointerUp={(e) => {
                    e.stopPropagation();
                    if (connectingFrom && connectingFrom.nodeId !== node.id) {
                      onConnectNodes(connectingFrom.nodeId, node.id, connectingFrom.port);
                      setConnectingFrom(null);
                    }
                  }}
                  className="absolute -left-2 top-1/2 -translate-y-1/2 w-4 h-4 rounded-full bg-white dark:bg-slate-900 border-2 border-slate-400 dark:border-slate-600 hover:border-blue-600 hover:scale-110 transition-transform cursor-crosshair"
                />
              )}

              {/* Card Body */}
              <div className="p-3.5">
                <div className="flex items-start gap-2.5">
                  <div
                    className={`w-8 h-8 rounded-md flex items-center justify-center shrink-0 ${meta.iconBg}`}
                  >
                    <Icon className="w-4 h-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
                        {meta.label}
                      </span>
                      {runStatus === 'running' && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 dark:text-blue-400 shrink-0">
                          <Loader2 className="w-3 h-3 animate-spin" />
                          Proses
                        </span>
                      )}
                      {runStatus === 'success' && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400 tabular-nums shrink-0">
                          <CheckCircle2 className="w-3 h-3" />
                          {runInfo?.durationMs ?? 0}ms
                        </span>
                      )}
                      {runStatus === 'error' && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-red-600 dark:text-red-400 shrink-0">
                          <XCircle className="w-3 h-3" />
                          Gagal
                        </span>
                      )}
                    </div>
                    <h4 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100 truncate mt-0.5">
                      {node.title}
                    </h4>
                  </div>
                </div>

                {/* Unboxed metadata footer */}
                <div className="mt-2.5 pt-2 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <span className="truncate font-mono text-[11px]">{node.subtitle}</span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectNode(node.id);
                    }}
                    className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline shrink-0 cursor-pointer"
                  >
                    Atur
                  </button>
                </div>
              </div>

              {/* Output Handle(s) */}
              {node.category === 'condition' ? (
                <>
                  <button
                    type="button"
                    data-port-handle
                    title="Tarik untuk sambungkan cabang True"
                    aria-label={`Port keluar True ${node.title}`}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      const pos = getPortPosition(node, 'out', 'true');
                      setConnectingFrom({
                        nodeId: node.id,
                        port: 'true',
                        x: pos.x,
                        y: pos.y,
                        cursorX: pos.x + 40,
                        cursorY: pos.y,
                      });
                    }}
                    className="absolute -right-2 top-[30px] w-4 h-4 rounded-full bg-emerald-500 border-2 border-white dark:border-slate-900 hover:scale-110 transition-transform cursor-crosshair"
                  />
                  <button
                    type="button"
                    data-port-handle
                    title="Tarik untuk sambungkan cabang False"
                    aria-label={`Port keluar False ${node.title}`}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      const pos = getPortPosition(node, 'out', 'false');
                      setConnectingFrom({
                        nodeId: node.id,
                        port: 'false',
                        x: pos.x,
                        y: pos.y,
                        cursorX: pos.x + 40,
                        cursorY: pos.y,
                      });
                    }}
                    className="absolute -right-2 top-[68px] w-4 h-4 rounded-full bg-slate-400 border-2 border-white dark:border-slate-900 hover:scale-110 transition-transform cursor-crosshair"
                  />
                </>
              ) : (
                <button
                  type="button"
                  data-port-handle
                  title="Tarik ke port masuk node lain"
                  aria-label={`Port keluar ${node.title}`}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    const pos = getPortPosition(node, 'out', 'default');
                    setConnectingFrom({
                      nodeId: node.id,
                      port: 'default',
                      x: pos.x,
                      y: pos.y,
                      cursorX: pos.x + 40,
                      cursorY: pos.y,
                    });
                  }}
                  className="absolute -right-2 top-1/2 -translate-y-1/2 w-4 h-4 rounded-full bg-blue-600 border-2 border-white dark:border-slate-900 hover:scale-110 transition-transform cursor-crosshair"
                />
              )}
            </div>
          );
        })}
      </div>

      {/* Empty Canvas Guide */}
      {nodes.length === 0 && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg px-6 py-5 text-center max-w-sm shadow-xs">
            <p className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Kanvas Alur Kerja Masih Kosong
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Tambahkan node dari palet kiri atau ketik perintah di bilah Rakit AI di atas.
            </p>
          </div>
        </div>
      )}

      {/* [F4] Global execution indicator */}
      {isExecuting && (
        <div
          role="status"
          className="absolute top-4 right-4 z-20 flex items-center gap-2 bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-800 rounded-md px-3 py-2 shadow-xs text-xs font-medium text-blue-700 dark:text-blue-300"
        >
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          <span>Menjalankan alur kerja…</span>
        </div>
      )}

      {/* Bottom-Left Canvas Controls */}
      <div className="absolute bottom-4 left-4 z-20 flex items-center gap-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md p-1 shadow-xs">
        <button
          type="button"
          onClick={() => setZoom((z) => Math.max(0.55, Number((z - 0.1).toFixed(2))))}
          aria-label="Perkecil kanvas"
          className="w-8 h-8 rounded-sm hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 flex items-center justify-center cursor-pointer"
        >
          <Minus className="w-3.5 h-3.5" />
        </button>
        <span className="px-2 text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
          {Math.round(zoom * 100)}%
        </span>
        <button
          type="button"
          onClick={() => setZoom((z) => Math.min(1.5, Number((z + 0.1).toFixed(2))))}
          aria-label="Perbesar kanvas"
          className="w-8 h-8 rounded-sm hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 flex items-center justify-center cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
        <div className="w-px h-5 bg-slate-200 dark:bg-slate-800 mx-0.5" />
        <button
          type="button"
          onClick={() => {
            onAutoLayout();
            setTimeout(() => fitToViewport(), 20);
          }}
          className="h-8 px-2.5 rounded-sm hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-300 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
        >
          <Maximize2 className="w-3.5 h-3.5" />
          <span>Rapikan</span>
        </button>
      </div>
    </div>
  );
}

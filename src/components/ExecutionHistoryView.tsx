import { useState } from 'react';
import { CheckCircle2, RefreshCw, XCircle } from 'lucide-react';
import type { ExecutionRun } from '../types/workflow';

interface ExecutionHistoryViewProps {
  executions: ExecutionRun[];
  onRefresh: () => void;
}

export function ExecutionHistoryView({
  executions,
  onRefresh,
}: ExecutionHistoryViewProps) {
  const [statusFilter, setStatusFilter] = useState<'all' | 'success' | 'error'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedRunId, setSelectedRunId] = useState<string | null>(
    executions[0]?.id ?? null,
  );

  const filtered = executions.filter((run) => {
    const matchesStatus = statusFilter === 'all' || run.status === statusFilter;
    const q = searchQuery.trim().toLowerCase();
    const matchesSearch =
      !q ||
      run.workflowName.toLowerCase().includes(q) ||
      run.id.toLowerCase().includes(q);
    return matchesStatus && matchesSearch;
  });

  const activeRun =
    filtered.find((r) => r.id === selectedRunId) ?? filtered[0] ?? null;

  return (
    <div className="flex-1 overflow-y-auto bg-slate-50 dark:bg-slate-950 p-6">
      <div className="max-w-7xl mx-auto space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-slate-100">
              Riwayat Eksekusi Real-Time
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              Jejak audit lengkap dari eksekusi manual maupun agen otonom 24/7.
            </p>
          </div>
          <button
            type="button"
            onClick={onRefresh}
            className="h-9 px-3.5 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-2 cursor-pointer self-start sm:self-auto"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Muat Ulang Log</span>
          </button>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-1 bg-slate-200/70 dark:bg-slate-900 rounded-lg w-fit">
            {[
              { id: 'all', label: 'Semua' },
              { id: 'success', label: 'Sukses' },
              { id: 'error', label: 'Gagal' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id as 'all' | 'success' | 'error')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  statusFilter === tab.id
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <input
            type="search"
            aria-label="Cari riwayat eksekusi"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Cari nama workflow atau ID..."
            className="w-full sm:w-72 h-9 px-3 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100"
          />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <div className="lg:col-span-6 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            {filtered.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                Belum ada catatan eksekusi yang sesuai filter.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {filtered.map((run) => {
                  const isSelected = activeRun?.id === run.id;
                  return (
                    <button
                      key={run.id}
                      type="button"
                      onClick={() => setSelectedRunId(run.id)}
                      className={`w-full px-4 py-3 text-left flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-blue-50/80 dark:bg-blue-950/30'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          {run.status === 'success' ? (
                            <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                          ) : (
                            <XCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
                          )}
                          <span className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {run.workflowName}
                          </span>
                        </div>
                        <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono">
                          <span>
                            {run.triggerSource === 'scheduler_24x7' ? 'Agen 24/7' : 'Manual'}
                          </span>
                          <span aria-hidden="true" className="mx-1.5">
                            ·
                          </span>
                          <span className="tabular-nums">
                            {new Date(run.startedAt).toLocaleTimeString('id-ID')}
                          </span>
                        </div>
                      </div>
                      <span className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300 shrink-0">
                        {run.totalDurationMs} ms
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="lg:col-span-6 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
            {activeRun ? (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
                  <div>
                    <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
                      {activeRun.workflowName}
                    </h2>
                    <p className="font-mono text-xs text-slate-500 mt-0.5 tabular-nums">
                      ID: {activeRun.id} · {activeRun.steps.length} langkah
                    </p>
                  </div>
                  <span
                    className={`text-xs font-medium ${
                      activeRun.status === 'success'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-red-600 dark:text-red-400'
                    }`}
                  >
                    {activeRun.status === 'success' ? 'Sukses' : 'Gagal'}
                  </span>
                </div>

                <div className="space-y-3 max-h-[460px] overflow-y-auto pr-1">
                  {activeRun.steps.map((step) => (
                    <div
                      key={`${activeRun.id}-${step.nodeId}`}
                      className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 space-y-2"
                    >
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          {step.nodeTitle}
                        </span>
                        <span className="font-mono tabular-nums text-slate-500">
                          {step.status} · {step.durationMs} ms
                        </span>
                      </div>
                      <pre className="p-2 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 font-mono text-[11px] text-slate-700 dark:text-slate-300 overflow-x-auto whitespace-pre-wrap break-words">
                        {step.error
                          ? `Error: ${step.error}`
                          : JSON.stringify(step.output, null, 2)}
                      </pre>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <p className="text-xs text-slate-500">Pilih salah satu eksekusi untuk melihat detail.</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

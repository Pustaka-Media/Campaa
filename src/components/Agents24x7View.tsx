import { Play, Power } from 'lucide-react';
import type { ExecutionRun, WorkflowDefinition } from '../types/workflow';

interface Agents24x7ViewProps {
  workflows: WorkflowDefinition[];
  executions: ExecutionRun[];
  onToggle24x7: (workflowId: string, active: boolean) => void;
  onUpdateInterval: (workflowId: string, seconds: number) => void;
  onRunWorkflow: (workflow: WorkflowDefinition) => void;
  onOpenInEditor: (workflowId: string) => void;
}

export function Agents24x7View({
  workflows,
  executions,
  onToggle24x7,
  onUpdateInterval,
  onRunWorkflow,
  onOpenInEditor,
}: Agents24x7ViewProps) {
  const activeCount = workflows.filter((w) => w.active24x7).length;

  return (
    <div className="flex-1 overflow-y-auto bg-slate-50 dark:bg-slate-950 p-6">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-slate-100">
              Monitor Agen Otonom 24/7
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              Kelola alur kerja yang berjalan otomatis di latar belakang setiap interval waktu atau pemicu webhook.
            </p>
          </div>
          <div className="text-xs text-slate-600 dark:text-slate-400 font-mono tabular-nums">
            <span>{activeCount} agen aktif 24/7</span>
            <span aria-hidden="true" className="mx-2 text-slate-300 dark:text-slate-700">
              ·
            </span>
            <span>{workflows.length} total alur kerja</span>
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-900">
                  <th className="py-3 px-4">Nama Alur Kerja</th>
                  <th className="py-3 px-4">Pemicu</th>
                  <th className="py-3 px-4 text-right">Interval</th>
                  <th className="py-3 px-4 text-right">Total Eksekusi</th>
                  <th className="py-3 px-4">Status 24/7</th>
                  <th className="py-3 px-4 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                {workflows.map((wf) => {
                  const runCount = executions.filter((e) => e.workflowId === wf.id).length;
                  return (
                    <tr
                      key={wf.id}
                      className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="py-3.5 px-4">
                        <p className="font-display font-semibold text-slate-900 dark:text-slate-100">
                          {wf.name}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 line-clamp-1">
                          {wf.description}
                        </p>
                      </td>
                      <td className="py-3.5 px-4 text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {wf.triggerType === 'webhook' ? 'Webhook HTTP' : 'Jadwal Berkala'} ·{' '}
                        <span className="font-mono tabular-nums">{wf.nodes.length} node</span>
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums text-xs text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <input
                            key={`${wf.id}-${wf.scheduleIntervalSec}`}
                            type="number"
                            min={10}
                            max={86400}
                            step={5}
                            defaultValue={wf.scheduleIntervalSec}
                            aria-label={`Interval scheduler ${wf.name}`}
                            title="Interval scheduler (10-86400 detik). Perubahan disimpan saat fokus keluar."
                            onBlur={(e) => {
                              const value = Number(e.currentTarget.value);
                              if (Number.isFinite(value)) onUpdateInterval(wf.id, value);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') e.currentTarget.blur();
                            }}
                            className="w-20 h-8 px-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-right text-xs text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-600"
                          />
                          <span>detik</span>
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums text-xs text-slate-700 dark:text-slate-300">
                        {runCount}
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onToggle24x7(wf.id, !wf.active24x7)}
                          aria-pressed={wf.active24x7}
                          className={`h-8 px-3 rounded-md text-xs font-medium inline-flex items-center gap-1.5 border transition-colors cursor-pointer ${
                            wf.active24x7
                              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                              : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                          }`}
                        >
                          <Power className="w-3.5 h-3.5" />
                          <span>{wf.active24x7 ? 'Aktif 24/7' : 'Nonaktif'}</span>
                        </button>
                      </td>
                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onRunWorkflow(wf)}
                            className="h-8 px-2.5 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Play className="w-3 h-3" />
                            <span>Uji</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenInEditor(wf.id)}
                            className="h-8 px-2.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium cursor-pointer"
                          >
                            Buka Editor
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}

import { useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronUp, Clock, MinusCircle, XCircle } from 'lucide-react';
import type { ExecutionRun } from '../types/workflow';

interface ExecutionDrawerProps {
  execution: ExecutionRun | null;
  isOpen: boolean;
  onToggleOpen: () => void;
}

export function ExecutionDrawer({
  execution,
  isOpen,
  onToggleOpen,
}: ExecutionDrawerProps) {
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);

  if (!execution) return null;

  const activeStep =
    execution.steps.find((s) => s.nodeId === selectedStepId) ?? execution.steps[0] ?? null;

  return (
    <section
      aria-label="Output eksekusi alur kerja"
      className="shrink-0 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950"
    >
      <div className="h-10 px-3 sm:px-4 flex items-center justify-between gap-2 sm:gap-4 border-b border-slate-100 dark:border-slate-800/80">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0 text-xs overflow-hidden">
          <span className="font-display font-semibold text-slate-900 dark:text-slate-100 truncate">
            <span className="hidden sm:inline">Hasil Eksekusi Terakhir</span>
            <span className="sm:hidden">Eksekusi</span>
          </span>
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-700 shrink-0">
            ·
          </span>
          <span
            className={`inline-flex items-center gap-1 font-medium whitespace-nowrap shrink-0 ${
              execution.status === 'success'
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-red-600 dark:text-red-400'
            }`}
          >
            {execution.status === 'success' ? (
              <CheckCircle2 className="w-3.5 h-3.5" />
            ) : (
              <XCircle className="w-3.5 h-3.5" />
            )}
            <span>{execution.status === 'success' ? 'Berhasil' : 'Ada Kesalahan'}</span>
          </span>
          <span aria-hidden="true" className="hidden sm:inline text-slate-300 dark:text-slate-700 shrink-0">
            ·
          </span>
          <span className="hidden sm:inline-flex items-center gap-1 text-slate-500 dark:text-slate-400 font-mono tabular-nums whitespace-nowrap shrink-0">
            <Clock className="w-3 h-3" />
            {execution.totalDurationMs} ms
          </span>
        </div>

        <button
          type="button"
          onClick={onToggleOpen}
          className="h-7 px-2.5 rounded-sm hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-600 dark:text-slate-300 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
        >
          <span>{isOpen ? 'Tutup Log' : 'Detail JSON'}</span>
          {isOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
        </button>
      </div>

      {isOpen && (
        <div className="h-56 grid grid-cols-1 md:grid-cols-12 divide-y md:divide-y-0 md:divide-x divide-slate-200 dark:divide-slate-800">
          {/* Left: Step List */}
          <div className="md:col-span-5 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/70">
            {execution.steps.map((step) => {
              const isSelected = activeStep?.nodeId === step.nodeId;
              return (
                <button
                  key={step.nodeId}
                  type="button"
                  onClick={() => setSelectedStepId(step.nodeId)}
                  className={`w-full px-4 py-2.5 text-left flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-blue-50/80 dark:bg-blue-950/30'
                      : 'hover:bg-slate-50 dark:hover:bg-slate-900'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {step.status === 'success' && (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    )}
                    {step.status === 'error' && (
                      <XCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
                    )}
                    {step.status === 'skipped' && (
                      <MinusCircle className="w-4 h-4 text-slate-400 shrink-0" />
                    )}
                    <span className="text-xs font-medium text-slate-800 dark:text-slate-200 truncate">
                      {step.nodeTitle}
                    </span>
                  </div>
                  <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 shrink-0">
                    {step.durationMs} ms
                  </span>
                </button>
              );
            })}
          </div>

          {/* Right: Step JSON Input/Output */}
          <div className="md:col-span-7 overflow-y-auto p-3.5 bg-slate-50 dark:bg-slate-900/60">
            {activeStep ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-800 dark:text-slate-200">
                    {activeStep.nodeTitle}
                  </span>
                  <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                    {activeStep.status === 'error' ? 'Error' : 'Output JSON'}
                  </span>
                </div>
                {activeStep.error ? (
                  <div className="p-2.5 rounded-md bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300 font-mono">
                    {activeStep.error}
                  </div>
                ) : (
                  <pre className="p-2.5 rounded-md bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 font-mono text-[11px] text-slate-800 dark:text-slate-200 overflow-x-auto">
                    {JSON.stringify(activeStep.output, null, 2)}
                  </pre>
                )}
              </div>
            ) : (
              <p className="text-xs text-slate-500">Pilih langkah untuk melihat data JSON.</p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

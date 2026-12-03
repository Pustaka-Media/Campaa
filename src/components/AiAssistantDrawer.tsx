import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  HelpCircle,
  Loader2,
  Play,
  Power,
  RotateCcw,
  Send,
  Sparkles,
  Wand2,
  Workflow,
  X,
} from 'lucide-react';
import type { ExecutionRun, WorkflowDefinition } from '../types/workflow';
import { apiFetch } from '../lib/api';

interface AiAssistantDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  activeWorkflow: WorkflowDefinition;
  allWorkflows: WorkflowDefinition[];
  recentExecutions: ExecutionRun[];
  onRunWorkflow: (wf?: WorkflowDefinition) => void;
  onToggle24x7: (id: string, active: boolean) => void;
  onAutoLayout: () => void;
  onCreateWorkflow: (wf?: WorkflowDefinition) => void;
  /** [F6] Menambahkan workflow hasil perakitan AI dari respons copilot. */
  onAddWorkflow?: (wf: WorkflowDefinition) => void;
  onOpenWorkspaceHub?: () => void;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  actionExecuted?: {
    type: string;
    label: string;
  };
  time: string;
}

const SUGGESTED_PROMPTS = [
  {
    label: 'Jalankan alur aktif sekarang',
    prompt: 'Tolong jalankan alur kerja yang sedang aktif saat ini.',
    icon: Play,
  },
  {
    label: 'Tata rapi posisi node di kanvas',
    prompt: 'Tata rapi posisi semua node pada alur ini dengan auto layout.',
    icon: Wand2,
  },
  {
    label: 'Aktifkan mode 24/7 background',
    prompt: 'Aktifkan eksekusi otomatis 24/7 untuk alur kerja ini.',
    icon: Power,
  },
  {
    label: 'Audit & analisis kesehatan alur',
    prompt: 'Periksa alur kerja ini apakah ada konfigurasi node yang error atau berisiko.',
    icon: HelpCircle,
  },
  {
    label: 'Buat alur baru sinkronisasi CRM',
    prompt: 'Buatkan alur kerja baru untuk memantau webhook transaksi dan mengirim data ke CRM.',
    icon: Workflow,
  },
];

export function AiAssistantDrawer({
  isOpen,
  onClose,
  activeWorkflow,
  allWorkflows,
  recentExecutions,
  onRunWorkflow,
  onToggle24x7,
  onAutoLayout,
  onCreateWorkflow,
  onAddWorkflow,
  onOpenWorkspaceHub,
}: AiAssistantDrawerProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome-msg',
      role: 'assistant',
      text: `Halo! Saya KinetikFlow AI Copilot, asisten cerdas pengelola alur kerja visual Anda.

Saya bisa membantu Anda:
• Menjalankan alur aktif secara langsung
• Menata rapi posisi node di kanvas secara otomatis
• Mengaktifkan dan memantau mode mandiri 24/7
• Merakit alur kerja baru berbasis instruksi Anda
• Menganalisis log error dan optimasi performa

Apa yang ingin Anda kerjakan sekarang?`,
      time: new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }),
    },
  ]);
  const [inputText, setInputText] = useState('');
  const [isThinking, setIsThinking] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isOpen) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, isOpen]);

  if (!isOpen) return null;

  const handleSendMessage = async (textToSend?: string) => {
    const text = (textToSend || inputText).trim();
    if (!text || isThinking) return;

    const userMsg: ChatMessage = {
      id: `msg-${Date.now()}-user`,
      role: 'user',
      text,
      time: new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }),
    };

    setMessages((prev) => [...prev, userMsg]);
    setInputText('');
    setIsThinking(true);

    try {
      const resp = await apiFetch('/api/agent/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: text,
          history: messages.map((m) => ({ role: m.role, text: m.text })),
          activeWorkflow,
          allWorkflows,
          recentExecutions,
        }),
      });

      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || 'Gagal menghubungi Asisten AI.');
      }

      let actionExecuted: { type: string; label: string } | undefined;

      // Dispatch real actions in the studio
      if (data.actionType === 'run_workflow') {
        onRunWorkflow(activeWorkflow);
        actionExecuted = {
          type: 'run_workflow',
          label: `Alur "${activeWorkflow.name}" sedang dijalankan`,
        };
      } else if (data.actionType === 'auto_layout') {
        onAutoLayout();
        actionExecuted = {
          type: 'auto_layout',
          label: 'Tata letak kanvas berhasil dirapikan',
        };
      } else if (data.actionType === 'toggle_24x7') {
        onToggle24x7(activeWorkflow.id, !activeWorkflow.active24x7);
        actionExecuted = {
          type: 'toggle_24x7',
          label: `Mode 24/7 diubah menjadi: ${!activeWorkflow.active24x7 ? 'Aktif' : 'Nonaktif'}`,
        };
      } else if (data.actionType === 'create_doc' && onOpenWorkspaceHub) {
        onOpenWorkspaceHub();
        actionExecuted = {
          type: 'create_doc',
          label: 'Membuka Google Workspace Hub untuk draf dokumen',
        };
      } else if (data.actionType === 'create_workflow') {
        // [F6] Bila server mengembalikan workflow hasil perakitan AI,
        // pakai itu; fallback ke alur kosong bila perakitan tidak tersedia.
        const assembled = data.workflow as WorkflowDefinition | undefined;
        if (assembled && onAddWorkflow) {
          onAddWorkflow(assembled);
          actionExecuted = {
            type: 'create_workflow',
            label: `Alur AI "${assembled.name}" (${assembled.nodes.length} node) berhasil dirakit`,
          };
        } else {
          onCreateWorkflow();
          actionExecuted = {
            type: 'create_workflow',
            label: 'Alur kerja baru (kosong) dibuat — gunakan Rakit Workflow AI untuk perakitan penuh',
          };
        }
      }

      const assistantMsg: ChatMessage = {
        id: `msg-${Date.now()}-assistant`,
        role: 'assistant',
        text: data.reply || 'Tugas telah selesai diproses.',
        actionExecuted,
        time: new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }),
      };

      setMessages((prev) => [...prev, assistantMsg]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `msg-${Date.now()}-err`,
          role: 'assistant',
          text:
            err instanceof Error
              ? `Terjadi kendala: ${err.message}`
              : 'Gagal memproses permintaan asisten.',
          time: new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }),
        },
      ]);
    } finally {
      setIsThinking(false);
    }
  };

  const handleClearHistory = () => {
    setMessages([
      {
        id: `msg-${Date.now()}`,
        role: 'assistant',
        text: 'Riwayat percakapan dibersihkan. Apa yang ingin Anda kelola selanjutnya?',
        time: new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }),
      },
    ]);
  };

  return (
    <div
      role="dialog"
      aria-modal="false"
      aria-label="Asisten AI KinetikFlow"
      className="fixed inset-y-0 right-0 z-50 w-full sm:w-[420px] md:w-[460px] bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col justify-between overflow-hidden animate-in slide-in-from-right duration-200"
    >
      {/* Top Header */}
      <div className="h-14 px-4 border-b border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/80 backdrop-blur-xs flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-gradient-to-tr from-blue-600 to-indigo-600 text-white flex items-center justify-center shrink-0 shadow-xs">
            <Sparkles className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h2 className="font-display text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5 truncate">
              <span>KinetikFlow Copilot</span>
              <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" title="Online" />
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              Asisten Cerdas Alur Kerja Visual
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={handleClearHistory}
            title="Bersihkan riwayat percakapan"
            className="w-8 h-8 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 flex items-center justify-center cursor-pointer transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup Asisten AI"
            className="w-8 h-8 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 flex items-center justify-center cursor-pointer transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Active Workflow Context Strip */}
      <div className="px-4 py-2 border-b border-slate-100 dark:border-slate-800/80 bg-slate-50/80 dark:bg-slate-950/60 flex items-center justify-between text-xs shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Workflow className="w-3.5 h-3.5 text-blue-600 shrink-0" />
          <span className="text-slate-500 dark:text-slate-400 shrink-0">Fokus:</span>
          <span className="font-semibold text-slate-800 dark:text-slate-200 truncate">
            {activeWorkflow.name}
          </span>
        </div>
        <span
          className={`px-2 py-0.5 rounded text-[10px] font-mono shrink-0 ${
            activeWorkflow.active24x7
              ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
              : 'bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
          }`}
        >
          {activeWorkflow.active24x7 ? '24/7 Aktif' : 'Manual'}
        </span>
      </div>

      {/* Chat Messages Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {messages.map((m) => (
          <div
            key={m.id}
            className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'} space-y-1`}
          >
            <div
              className={`max-w-[90%] rounded-xl px-3.5 py-2.5 text-xs sm:text-[13px] leading-relaxed shadow-xs ${
                m.role === 'user'
                  ? 'bg-blue-600 text-white rounded-br-xs'
                  : 'bg-slate-100 dark:bg-slate-800/90 text-slate-900 dark:text-slate-100 rounded-bl-xs border border-slate-200/60 dark:border-slate-700/60'
              }`}
            >
              <p className="whitespace-pre-wrap">{m.text}</p>

              {/* Action Result Badge */}
              {m.actionExecuted && (
                <div className="mt-2.5 pt-2 border-t border-slate-200/60 dark:border-slate-700 flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 font-semibold text-[11px]">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>{m.actionExecuted.label}</span>
                </div>
              )}
            </div>
            <span className="text-[10px] text-slate-400 font-mono px-1">{m.time}</span>
          </div>
        ))}

        {isThinking && (
          <div className="flex items-center gap-2 p-3 rounded-lg bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 text-xs text-slate-500 animate-pulse">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
            <span>KinetikFlow Copilot sedang menganalisis &amp; merencanakan tindakan...</span>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Suggested Quick Action Chips */}
      <div className="px-4 py-2 border-t border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40 shrink-0">
        <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1.5">
          Perintah Cepat
        </p>
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar">
          {SUGGESTED_PROMPTS.map((item, idx) => {
            const Icon = item.icon;
            return (
              <button
                key={idx}
                type="button"
                disabled={isThinking}
                onClick={() => handleSendMessage(item.prompt)}
                className="px-2.5 py-1.5 rounded-full bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:border-blue-400 text-[11px] text-slate-700 dark:text-slate-300 font-medium whitespace-nowrap inline-flex items-center gap-1 cursor-pointer transition-colors shrink-0 shadow-2xs"
              >
                <Icon className="w-3 h-3 text-blue-600" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Text Input Form Footer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleSendMessage();
        }}
        className="p-3 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center gap-2 shrink-0"
      >
        <input
          type="text"
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          placeholder="Ketik perintah (contoh: Jalankan alur, tata rapi kanvas, dll)..."
          disabled={isThinking}
          className="flex-1 h-9 px-3 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs sm:text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
        />
        <button
          type="submit"
          disabled={isThinking || !inputText.trim()}
          className="w-9 h-9 rounded-md bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white flex items-center justify-center cursor-pointer transition-colors shrink-0"
        >
          <Send className="w-4 h-4" />
        </button>
      </form>
    </div>
  );
}

import { useState } from 'react';
import { Copy, Play, Trash2, X } from 'lucide-react';
import type { NodeConfig, WorkflowNode } from '../types/workflow';
import { applyNodeAuthHeaders } from '../utils/httpAuth';

interface NodeInspectorProps {
  node: WorkflowNode | null;
  /** Kunci publik workflow untuk membentuk URL webhook ingress. */
  webhookKey?: string;
  onUpdateNode: (id: string, patch: Partial<WorkflowNode>) => void;
  onDuplicateNode: (id: string) => void;
  onDeleteNode: (id: string) => void;
  onClose: () => void;
  onQuickTestApi?: (method: string, url: string, headersJson: string, bodyJson: string) => Promise<{
    ok: boolean;
    status?: number;
    latencyMs?: number;
    body?: unknown;
    error?: string;
  }>;
}

export function NodeInspector({
  node,
  webhookKey,
  onUpdateNode,
  onDuplicateNode,
  onDeleteNode,
  onClose,
  onQuickTestApi,
}: NodeInspectorProps) {
  const [testingApi, setTestingApi] = useState(false);
  const [apiTestOutput, setApiTestOutput] = useState<string | null>(null);

  if (!node) {
    return (
      <aside className="hidden lg:flex w-72 xl:w-[304px] shrink-0 border-l border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 flex-col justify-between">
        <div>
          <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
            Inspektor Node
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-2 leading-relaxed">
            Klik salah satu node di kanvas untuk mengubah endpoint API, prompt Agen AI, jadwal pemicu, atau aturan cabang kondisi.
          </p>
          <div className="mt-6 pt-5 border-t border-slate-100 dark:border-slate-800 space-y-3 text-xs text-slate-600 dark:text-slate-400">
            <p className="font-medium text-slate-800 dark:text-slate-200">Panduan Singkat</p>
            <p>1. Seret node untuk mengatur posisi alur.</p>
            <p>2. Tarik titik biru di kanan node ke titik kiri node tujuan untuk menyambung.</p>
            <p>3. Klik garis koneksi lalu ikon hapus untuk memutus sambungan.</p>
          </div>
        </div>
      </aside>
    );
  }

  const updateConfig = (patch: Partial<NodeConfig>) => {
    onUpdateNode(node.id, {
      config: { ...node.config, ...patch },
    });
  };

  const handleTestEndpoint = async () => {
    if (!onQuickTestApi) return;
    setTestingApi(true);
    setApiTestOutput(null);
    let parsedHeaders: Record<string, string> = {};
    try {
      const parsed = JSON.parse(node.config.headersJson || '{}');
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        parsedHeaders = parsed as Record<string, string>;
      }
    } catch {
      parsedHeaders = {};
    }
    const headersWithAuth = applyNodeAuthHeaders(parsedHeaders, node.config);
    const res = await onQuickTestApi(
      node.config.method || 'GET',
      node.config.url || node.config.targetEndpoint || '',
      JSON.stringify(headersWithAuth),
      node.config.bodyJson || '',
    );
    setTestingApi(false);
    if (res.error) {
      setApiTestOutput(`Error: ${res.error}`);
    } else {
      setApiTestOutput(
        `HTTP ${res.status} (${res.latencyMs}ms)\n${JSON.stringify(res.body, null, 2)}`,
      );
    }
  };

  return (
    <aside className="fixed inset-y-0 right-0 z-40 w-[320px] max-w-[90vw] shadow-xl lg:shadow-none lg:static lg:w-72 xl:w-[304px] shrink-0 border-l border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 flex flex-col h-full overflow-hidden">
      <div className="px-4 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            Konfigurasi Node
          </p>
          <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
            {node.title}
          </h3>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Tutup inspektor"
          className="w-8 h-8 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 flex items-center justify-center cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* Common Title & Subtitle */}
        <div>
          <label
            htmlFor="node-title-input"
            className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
          >
            Nama Node
          </label>
          <input
            id="node-title-input"
            type="text"
            value={node.title}
            onChange={(e) => onUpdateNode(node.id, { title: e.target.value })}
            className="w-full h-9 px-3 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
        </div>

        <div>
          <label
            htmlFor="node-subtitle-input"
            className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
          >
            Ringkasan Label
          </label>
          <input
            id="node-subtitle-input"
            type="text"
            value={node.subtitle}
            onChange={(e) => onUpdateNode(node.id, { subtitle: e.target.value })}
            className="w-full h-9 px-3 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
        </div>

        {/* Trigger Fields */}
        {node.category === 'trigger' && (
          <>
            <div>
              <label
                htmlFor="trigger-kind"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
              >
                Jenis Pemicu
              </label>
              <select
                id="trigger-kind"
                value={node.config.triggerKind || 'webhook'}
                onChange={(e) =>
                  updateConfig({ triggerKind: e.target.value as 'webhook' | 'schedule' | 'manual' })
                }
                className="w-full h-9 px-3 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100"
              >
                <option value="webhook">Webhook HTTP Real-Time</option>
                <option value="schedule">Jadwal Agen 24/7</option>
                <option value="manual">Pemicu Manual</option>
              </select>
            </div>
            {(node.config.triggerKind || 'webhook') === 'webhook' && (
              <div>
                <label
                  htmlFor="trigger-webhook-url"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  URL Webhook Masuk
                </label>
                {webhookKey ? (
                  <div className="flex items-center gap-1.5">
                    <input
                      id="trigger-webhook-url"
                      type="text"
                      readOnly
                      value={`${window.location.origin}/api/webhooks/${webhookKey}`}
                      className="min-w-0 flex-1 h-9 px-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono text-[11px] text-slate-700 dark:text-slate-200"
                    />
                    <button
                      type="button"
                      title="Salin URL webhook"
                      onClick={() => {
                        void navigator.clipboard?.writeText(
                          `${window.location.origin}/api/webhooks/${webhookKey}`,
                        );
                      }}
                      className="h-9 px-2.5 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Simpan workflow terlebih dahulu untuk membuat URL webhook.
                  </p>
                )}
              </div>
            )}
            <div>
              <label
                htmlFor="trigger-payload"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
              >
                Contoh Payload JSON
              </label>
              <textarea
                id="trigger-payload"
                rows={6}
                value={node.config.samplePayload || ''}
                onChange={(e) => updateConfig({ samplePayload: e.target.value })}
                className="w-full p-2.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono text-xs text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
          </>
        )}

        {/* AI Agent Fields */}
        {node.category === 'ai_agent' && (
          <>
            <div>
              <label
                htmlFor="ai-model"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
              >
                Model Penalaran Agen
              </label>
              <select
                id="ai-model"
                value={node.config.model || 'gemini-4-hydrogen'}
                onChange={(e) => updateConfig({ model: e.target.value })}
                className="w-full h-9 px-3 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100"
              >
                <option value="gemini-4-hydrogen">Gemini 4 Hydrogen (Cepat &amp; Terstruktur)</option>
              </select>
            </div>
            <div>
              <label
                htmlFor="ai-system-prompt"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
              >
                Instruksi Sistem Agen
              </label>
              <textarea
                id="ai-system-prompt"
                rows={4}
                value={node.config.systemPrompt || ''}
                onChange={(e) => updateConfig({ systemPrompt: e.target.value })}
                className="w-full p-2.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
            <div>
              <label
                htmlFor="ai-user-prompt"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
              >
                Template Input Variabel
              </label>
              <textarea
                id="ai-user-prompt"
                rows={3}
                value={node.config.userPromptTemplate || ''}
                onChange={(e) => updateConfig({ userPromptTemplate: e.target.value })}
                className="w-full p-2.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono text-xs text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
          </>
        )}

        {/* HTTP API Fields */}
        {node.category === 'http_api' && (
          <>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label
                  htmlFor="http-method"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Metode
                </label>
                <select
                  id="http-method"
                  value={node.config.method || 'POST'}
                  onChange={(e) =>
                    updateConfig({
                      method: e.target.value as 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
                    })
                  }
                  className="w-full h-9 px-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-xs text-slate-900 dark:text-slate-100"
                >
                  <option value="GET">GET</option>
                  <option value="POST">POST</option>
                  <option value="PUT">PUT</option>
                  <option value="PATCH">PATCH</option>
                  <option value="DELETE">DELETE</option>
                </select>
              </div>
              <div className="col-span-2">
                <label
                  htmlFor="http-auth"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Autentikasi
                </label>
                <select
                  id="http-auth"
                  value={node.config.authType || 'none'}
                  onChange={(e) =>
                    updateConfig({ authType: e.target.value as 'none' | 'bearer' | 'api_key' })
                  }
                  className="w-full h-9 px-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-slate-100"
                >
                  <option value="none">Tanpa Auth</option>
                  <option value="bearer">Bearer Token</option>
                  <option value="api_key">Header API Key</option>
                </select>
              </div>
            </div>

            {(node.config.authType || 'none') !== 'none' && (
              <div className="grid grid-cols-1 gap-2">
                <div>
                  <label
                    htmlFor="http-auth-header"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Nama Header Auth
                  </label>
                  <input
                    id="http-auth-header"
                    type="text"
                    value={node.config.authHeaderName || ''}
                    onChange={(e) => updateConfig({ authHeaderName: e.target.value })}
                    placeholder={
                      node.config.authType === 'api_key' ? 'X-API-Key' : 'Authorization'
                    }
                    className="w-full h-9 px-3 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-xs text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label
                    htmlFor="http-auth-secret"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    {node.config.authType === 'api_key' ? 'Nilai API Key' : 'Bearer Token'}
                  </label>
                  <input
                    id="http-auth-secret"
                    type="password"
                    autoComplete="off"
                    value={node.config.authSecret || ''}
                    onChange={(e) => updateConfig({ authSecret: e.target.value })}
                    placeholder="Secret tersimpan di workflow"
                    className="w-full h-9 px-3 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-xs text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>
            )}

            <div>
              <label
                htmlFor="http-url"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
              >
                URL Endpoint
              </label>
              <input
                id="http-url"
                type="text"
                value={node.config.url || ''}
                onChange={(e) => {
                  const val = e.target.value;
                  onUpdateNode(node.id, {
                    subtitle: `${node.config.method || 'POST'} ${val}`,
                    config: { ...node.config, url: val },
                  });
                }}
                placeholder="https://api.domain.com/v1/..."
                className="w-full h-9 px-3 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div>
              <label
                htmlFor="http-headers"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
              >
                Headers JSON
              </label>
              <textarea
                id="http-headers"
                rows={3}
                value={node.config.headersJson || '{}'}
                onChange={(e) => updateConfig({ headersJson: e.target.value })}
                className="w-full p-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono text-xs text-slate-800 dark:text-slate-200"
              />
            </div>

            {(node.config.method || 'POST') !== 'GET' && (
              <div>
                <label
                  htmlFor="http-body"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Body JSON
                </label>
                <textarea
                  id="http-body"
                  rows={5}
                  value={node.config.bodyJson || '{}'}
                  onChange={(e) => updateConfig({ bodyJson: e.target.value })}
                  className="w-full p-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono text-xs text-slate-800 dark:text-slate-200"
                />
              </div>
            )}

            {onQuickTestApi && (
              <div>
                <button
                  type="button"
                  onClick={handleTestEndpoint}
                  disabled={testingApi}
                  className="w-full h-9 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-800 dark:text-slate-200 inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>{testingApi ? 'Menguji Endpoint...' : 'Uji Koneksi API Ini'}</span>
                </button>
                {apiTestOutput && (
                  <pre className="mt-2 p-2.5 rounded-md bg-slate-900 text-slate-100 font-mono text-[11px] overflow-x-auto max-h-36">
                    {apiTestOutput}
                  </pre>
                )}
              </div>
            )}
          </>
        )}

        {/* Condition Fields */}
        {node.category === 'condition' && (
          <div>
            <label
              htmlFor="condition-expr"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
            >
              Ekspresi Kondisi
            </label>
            <input
              id="condition-expr"
              type="text"
              value={node.config.conditionExpression || ''}
              onChange={(e) => {
                const expr = e.target.value;
                onUpdateNode(node.id, {
                  subtitle: expr || 'Kondisi',
                  config: { ...node.config, conditionExpression: expr },
                });
              }}
              placeholder="input.amount > 3000000"
              className="w-full h-9 px-3 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono text-xs text-slate-900 dark:text-slate-100"
            />
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1.5">
              Contoh: <code className="font-mono">ai.priority === "tinggi"</code> atau{' '}
              <code className="font-mono">input.amount &gt; 1000000</code>
            </p>
            {/* [L4] Dokumentasikan operator yang didukung engine kondisi. */}
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
              Operator didukung (satu kondisi per node):{' '}
              <code className="font-mono">&gt; &lt; &gt;= &lt;= == === != !== contains</code>.
              Gunakan beberapa node kondisi berantai untuk logika AND/OR.
            </p>
          </div>
        )}

        {/* Transform Fields */}
        {node.category === 'transform' && (
          <div>
            <label
              htmlFor="transform-json"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
            >
              Pemetaan Output JSON
            </label>
            <textarea
              id="transform-json"
              rows={6}
              value={node.config.transformMappingJson || '{}'}
              onChange={(e) => updateConfig({ transformMappingJson: e.target.value })}
              className="w-full p-2.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono text-xs text-slate-800 dark:text-slate-200"
            />
          </div>
        )}

        {/* Connector Fields */}
        {node.category === 'connector' && (
          <>
            <div>
              <label
                htmlFor="connector-service"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
              >
                Layanan Terhubung
              </label>
              <select
                id="connector-service"
                value={node.config.serviceName || 'WhatsApp Business API'}
                onChange={(e) => {
                  const svc = e.target.value;
                  onUpdateNode(node.id, {
                    subtitle: svc,
                    config: { ...node.config, serviceName: svc },
                  });
                }}
                className="w-full h-9 px-3 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100"
              >
                <option value="WhatsApp Business API">WhatsApp Business API</option>
                <option value="Telegram Bot API">Telegram Bot API</option>
                <option value="Google Sheets API">Google Sheets API</option>
                <option value="Slack Incoming Webhook">Slack Incoming Webhook</option>
                <option value="Midtrans Notification">Midtrans Notification</option>
              </select>
            </div>
            <div>
              <label
                htmlFor="connector-endpoint"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
              >
                Webhook / API Endpoint Tujuan
              </label>
              <input
                id="connector-endpoint"
                type="text"
                value={node.config.targetEndpoint || '/api/sandbox/crm-webhook'}
                onChange={(e) => updateConfig({ targetEndpoint: e.target.value })}
                className="w-full h-9 px-3 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono text-xs text-slate-900 dark:text-slate-100"
              />
            </div>
            <div>
              <label
                htmlFor="connector-template"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
              >
                Template Pesan / Payload
              </label>
              <textarea
                id="connector-template"
                rows={4}
                value={node.config.messageTemplate || ''}
                onChange={(e) => updateConfig({ messageTemplate: e.target.value })}
                className="w-full p-2.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-800 dark:text-slate-200"
              />
            </div>
          </>
        )}
      </div>

      {/* Inspector Footer Actions */}
      <div className="p-3.5 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => onDuplicateNode(node.id)}
          className="h-8 px-3 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-300 inline-flex items-center gap-1.5 cursor-pointer"
        >
          <Copy className="w-3.5 h-3.5" />
          <span>Duplikat</span>
        </button>
        <button
          type="button"
          onClick={() => onDeleteNode(node.id)}
          className="h-8 px-3 rounded-md border border-red-200 dark:border-red-900/60 hover:bg-red-50 dark:hover:bg-red-950/40 text-xs font-medium text-red-600 dark:text-red-400 inline-flex items-center gap-1.5 cursor-pointer"
        >
          <Trash2 className="w-3.5 h-3.5" />
          <span>Hapus</span>
        </button>
      </div>
    </aside>
  );
}

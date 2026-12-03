import { useState } from 'react';
import { ArrowRight, Plus, Send } from 'lucide-react';
import { API_CONNECTOR_CATALOG } from '../data/seedWorkflows';
import { apiFetch } from '../lib/api';
import type { ApiConnectorTemplate } from '../types/workflow';

interface ApiCatalogViewProps {
  onAddConnectorToWorkflow: (template: ApiConnectorTemplate) => void;
}

const CATEGORIES = ['Semua', 'Messaging', 'Productivity', 'AI & Data', 'Payments', 'Developer'] as const;

export function ApiCatalogView({ onAddConnectorToWorkflow }: ApiCatalogViewProps) {
  const [selectedCategory, setSelectedCategory] = useState<string>('Semua');
  const [searchQuery, setSearchQuery] = useState('');

  // Live API Tester State
  const [method, setMethod] = useState<'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'>('GET');
  const [url, setUrl] = useState('/api/sandbox/market-feed');
  const [headersJson, setHeadersJson] = useState(
    JSON.stringify({ Accept: 'application/json' }, null, 2),
  );
  const [bodyJson, setBodyJson] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [testResult, setTestResult] = useState<{
    status?: number;
    statusText?: string;
    latencyMs?: number;
    headers?: Record<string, string>;
    body?: unknown;
    error?: string;
  } | null>(null);

  const filteredCatalog = API_CONNECTOR_CATALOG.filter((item) => {
    const matchesCat = selectedCategory === 'Semua' || item.category === selectedCategory;
    const q = searchQuery.trim().toLowerCase();
    const matchesSearch =
      !q ||
      item.name.toLowerCase().includes(q) ||
      item.vendor.toLowerCase().includes(q) ||
      item.description.toLowerCase().includes(q);
    return matchesCat && matchesSearch;
  });

  const loadIntoTester = (item: ApiConnectorTemplate) => {
    setMethod(item.method);
    setUrl(item.baseUrl);
    setHeadersJson(item.sampleHeadersJson);
    setBodyJson(item.sampleBodyJson);
    setTestResult(null);
  };

  const handleSendTest = async () => {
    setIsSending(true);
    setTestResult(null);
    let parsedHeaders: Record<string, string> = {};
    try {
      parsedHeaders = headersJson.trim() ? JSON.parse(headersJson) : {};
    } catch {
      setIsSending(false);
      setTestResult({ error: 'Format Headers JSON tidak valid.' });
      return;
    }

    try {
      const resp = await apiFetch('/api/proxy-http', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          method,
          url,
          headers: parsedHeaders,
          body: bodyJson,
        }),
      });
      const data = await resp.json();
      if (!resp.ok && data.error) {
        setTestResult({ error: data.error, latencyMs: data.latencyMs });
      } else {
        setTestResult(data);
      }
    } catch (err) {
      setTestResult({
        error: err instanceof Error ? err.message : 'Gagal mengirim permintaan uji.',
      });
    } finally {
      setIsSending(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto bg-slate-50 dark:bg-slate-950 p-6">
      <div className="max-w-7xl mx-auto space-y-6">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-slate-100">
              Katalog &amp; Penguji Integrasi API
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              Hubungkan layanan eksternal secara mendalam, uji endpoint REST secara real-time, lalu sisipkan ke kanvas alur kerja.
            </p>
          </div>
          <div className="w-full md:w-72">
            <label htmlFor="api-search" className="sr-only">
              Cari integrasi API
            </label>
            <input
              id="api-search"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari konektor atau vendor..."
              className="w-full h-9 px-3 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>
        </div>

        {/* Category Filter Tabs */}
        <div className="flex items-center gap-1 p-1 bg-slate-200/70 dark:bg-slate-900 rounded-lg w-fit overflow-x-auto max-w-full">
          {CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setSelectedCategory(cat)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                selectedCategory === cat
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left: Connector Directory */}
          <div className="lg:col-span-7 space-y-3">
            {filteredCatalog.length === 0 ? (
              <div className="p-8 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-center">
                <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                  Konektor tidak ditemukan
                </p>
                <p className="text-xs text-slate-500 mt-1">
                  Ubah kata kunci pencarian atau pilih kategori Semua.
                </p>
              </div>
            ) : (
              filteredCatalog.map((item) => (
                <div
                  key={item.id}
                  className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <span className="font-mono font-semibold text-blue-600 dark:text-blue-400">
                        {item.method}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{item.vendor}</span>
                      <span aria-hidden="true">·</span>
                      <span>{item.category}</span>
                    </div>
                    <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {item.name}
                    </h2>
                    <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                      {item.description}
                    </p>
                    <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      {item.baseUrl}
                    </p>
                  </div>

                  <div className="flex sm:flex-col items-center sm:items-end gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => loadIntoTester(item)}
                      className="h-8 px-3 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      <span>Uji di Tester</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onAddConnectorToWorkflow(item)}
                      className="h-8 px-3 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Pakai di Alur</span>
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Right: Live HTTP API Tester */}
          <div className="lg:col-span-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
                Penguji Endpoint Real-Time
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Kirim permintaan HTTP langsung melalui proxy server KinetikFlow.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <label htmlFor="tester-method" className="sr-only">
                Metode HTTP
              </label>
              <select
                id="tester-method"
                value={method}
                onChange={(e) =>
                  setMethod(e.target.value as 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE')
                }
                className="h-9 px-2.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono text-xs font-semibold text-slate-900 dark:text-slate-100"
              >
                <option value="GET">GET</option>
                <option value="POST">POST</option>
                <option value="PUT">PUT</option>
                <option value="PATCH">PATCH</option>
                <option value="DELETE">DELETE</option>
              </select>

              <label htmlFor="tester-url" className="sr-only">
                URL Endpoint
              </label>
              <input
                id="tester-url"
                type="text"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="/api/sandbox/market-feed"
                className="flex-1 h-9 px-3 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label
                htmlFor="tester-headers"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
              >
                Headers (JSON)
              </label>
              <textarea
                id="tester-headers"
                rows={3}
                value={headersJson}
                onChange={(e) => setHeadersJson(e.target.value)}
                className="w-full p-2.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono text-xs text-slate-800 dark:text-slate-200"
              />
            </div>

            {method !== 'GET' && (
              <div>
                <label
                  htmlFor="tester-body"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Payload Body (JSON)
                </label>
                <textarea
                  id="tester-body"
                  rows={4}
                  value={bodyJson}
                  onChange={(e) => setBodyJson(e.target.value)}
                  className="w-full p-2.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono text-xs text-slate-800 dark:text-slate-200"
                />
              </div>
            )}

            <button
              type="button"
              onClick={handleSendTest}
              disabled={isSending}
              className="w-full h-9 rounded-md bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-sm font-medium inline-flex items-center justify-center gap-2 cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{isSending ? 'Mengirim Permintaan...' : 'Kirim Permintaan'}</span>
            </button>

            {testResult && (
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  {testResult.error ? (
                    <span className="font-medium text-red-600 dark:text-red-400">
                      Gagal: {testResult.error}
                    </span>
                  ) : (
                    <span className="font-mono font-semibold text-emerald-600 dark:text-emerald-400">
                      Status {testResult.status} {testResult.statusText}
                    </span>
                  )}
                  {typeof testResult.latencyMs === 'number' && (
                    <span className="font-mono tabular-nums text-slate-500">
                      {testResult.latencyMs} ms
                    </span>
                  )}
                </div>
                {!testResult.error && (
                  <pre className="p-3 rounded-md bg-slate-900 text-slate-100 font-mono text-[11px] overflow-x-auto max-h-60">
                    {JSON.stringify(testResult.body, null, 2)}
                  </pre>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

import { useEffect, useState } from 'react';
import { Cloud, FileText, FolderPlus, LogIn, LogOut, RefreshCw, Trash2, Upload, Workflow } from 'lucide-react';
import { auth, getCachedAccessToken, googleSignIn, initAuth, logout, type User } from '../lib/firebase';
import type { WorkflowDefinition } from '../types/workflow';

interface GoogleDriveSyncProps {
  workflows: WorkflowDefinition[];
  onImportWorkflow: (imported: WorkflowDefinition) => void;
}

interface DriveFileItem {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
}

export function GoogleDriveSync({ workflows, onImportWorkflow }: GoogleDriveSyncProps) {
  const [user, setUser] = useState<User | null>(auth.currentUser);
  const [accessToken, setAccessToken] = useState<string | null>(() => getCachedAccessToken());
  const [files, setFiles] = useState<DriveFileItem[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ type: 'info' | 'error'; text: string } | null>(null);

  useEffect(() => {
    const token = getCachedAccessToken();
    if (token) {
      setAccessToken(token);
      void fetchDriveFiles(token);
    }
    const unsub = initAuth(
      (currentUser, liveToken) => {
        setUser(currentUser);
        const resolvedToken = liveToken || getCachedAccessToken();
        if (resolvedToken) {
          setAccessToken(resolvedToken);
          void fetchDriveFiles(resolvedToken);
        }
      },
      () => {
        setUser(null);
        setAccessToken(null);
        setFiles([]);
      },
    );
    return () => unsub();
  }, []);

  const handleSignIn = async () => {
    setStatusMsg(null);
    try {
      const res = await googleSignIn();
      if (res) {
        setUser(res.user);
        setAccessToken(res.accessToken);
        setStatusMsg({ type: 'info', text: 'Berhasil masuk dengan Google Drive.' });
        await fetchDriveFiles(res.accessToken);
      }
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'Gagal otentikasi Google Drive.',
      });
    }
  };

  const handleSignOut = async () => {
    await logout();
    setUser(null);
    setAccessToken(null);
    setFiles([]);
    setStatusMsg(null);
  };

  const fetchDriveFiles = async (token: string) => {
    setIsLoading(true);
    setStatusMsg(null);
    try {
      const resp = await fetch(
        "https://www.googleapis.com/drive/v3/files?q=name contains 'kinetikflow' and trashed=false&fields=files(id,name,mimeType,modifiedTime)",
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error?.message || 'Gagal memuat file Google Drive.');
      }
      setFiles(data.files || []);
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'Kesalahan jaringan Google Drive.',
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleBackupWorkflow = async (wf: WorkflowDefinition) => {
    if (!accessToken) {
      setStatusMsg({ type: 'error', text: 'Harap masuk dengan Google terlebih dahulu.' });
      return;
    }
    setIsLoading(true);
    setStatusMsg(null);
    try {
      const fileName = `kinetikflow_${wf.id}_${Date.now()}.json`;
      const fileContent = JSON.stringify(wf, null, 2);

      const metadata = {
        name: fileName,
        mimeType: 'application/json',
      };

      const form = new FormData();
      form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
      form.append('file', new Blob([fileContent], { type: 'application/json' }));

      const resp = await fetch(
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart',
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}` },
          body: form,
        },
      );
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error?.message || 'Gagal mencadangkan file ke Drive.');
      }
      setStatusMsg({
        type: 'info',
        text: `Berhasil mencadangkan "${wf.name}" ke Google Drive!`,
      });
      await fetchDriveFiles(accessToken);
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'Gagal cadangan file.',
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleImportFile = async (fileId: string, fileName: string) => {
    if (!accessToken) return;
    const confirmed = window.confirm(`Impor workflow dari file Google Drive "${fileName}"?`);
    if (!confirmed) return;

    setIsLoading(true);
    try {
      const resp = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error('Gagal mengunduh isi file Google Drive.');
      }
      if (data && typeof data === 'object' && 'nodes' in data && 'edges' in data) {
        onImportWorkflow(data as WorkflowDefinition);
        setStatusMsg({ type: 'info', text: `Berhasil mengimpor "${data.name || fileName}" dari Google Drive.` });
      } else {
        throw new Error('Format isi file JSON tidak sesuai struktur Workflow KinetikFlow.');
      }
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'Gagal mengimpor file.',
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleDeleteFile = async (fileId: string, fileName: string) => {
    if (!accessToken) return;
    const confirmed = window.confirm(`Hapus permanen file Google Drive "${fileName}"?`);
    if (!confirmed) return;

    setIsLoading(true);
    try {
      const resp = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!resp.ok) {
        throw new Error('Gagal menghapus file Google Drive.');
      }
      setStatusMsg({ type: 'info', text: `File "${fileName}" berhasil dihapus dari Drive.` });
      await fetchDriveFiles(accessToken);
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'Gagal menghapus file.',
      });
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto bg-slate-50 dark:bg-slate-950 p-6">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2.5">
              <Cloud className="w-7 h-7 text-blue-600" />
              <span>Penyimpanan Google Drive</span>
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              Cadangkan alur kerja otomatisasi langsung ke akun Google Drive pribadi Anda dan pulihkan kapan saja.
            </p>
          </div>

          <div>
            {!user ? (
              <button
                type="button"
                onClick={() => void handleSignIn()}
                className="h-9 px-4 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium inline-flex items-center gap-2 cursor-pointer shadow-sm"
              >
                <LogIn className="w-4 h-4" />
                <span>Masuk dengan Google</span>
              </button>
            ) : (
              <div className="flex items-center gap-3">
                <div className="text-right hidden sm:block">
                  <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                    {user.displayName || user.email}
                  </p>
                  <p className="text-[11px] text-slate-500">Terhubung ke Drive</p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  className="h-9 px-3 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-300 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Keluar</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {statusMsg && (
          <div
            role="status"
            className={`p-3 rounded-md text-xs ${
              statusMsg.type === 'error'
                ? 'bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300'
                : 'bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900 text-blue-700 dark:text-blue-300'
            }`}
          >
            {statusMsg.text}
          </div>
        )}

        {user ? (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Left: Local Workflows to Backup */}
            <div className="lg:col-span-6 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <Workflow className="w-4 h-4 text-blue-600" />
                  <span>Alur Kerja Lokal</span>
                </h2>
                <span className="text-xs font-mono text-slate-500">{workflows.length} alur</span>
              </div>

              <div className="space-y-2.5 max-h-[380px] overflow-y-auto pr-1">
                {workflows.map((wf) => (
                  <div
                    key={wf.id}
                    className="p-3.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="font-display text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {wf.name}
                      </p>
                      <p className="text-[11px] text-slate-500 mt-0.5 font-mono">
                        {wf.nodes.length} node · {wf.active24x7 ? 'Aktif 24/7' : 'Manual'}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={isLoading}
                      onClick={() => void handleBackupWorkflow(wf)}
                      className="h-8 px-3 rounded-md bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>Cadangkan</span>
                    </button>
                  </div>
                ))}
              </div>
            </div>

            {/* Right: Drive Backups */}
            <div className="lg:col-span-6 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <Cloud className="w-4 h-4 text-emerald-600" />
                  <span>File Cadangan di Drive</span>
                </h2>
                <button
                  type="button"
                  disabled={isLoading}
                  onClick={() => accessToken && void fetchDriveFiles(accessToken)}
                  className="h-7 px-2.5 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-300 inline-flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Segarkan</span>
                </button>
              </div>

              {files.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500 border border-dashed border-slate-200 dark:border-slate-800 rounded-md">
                  Belum ada file cadangan KinetikFlow ditemukan di Google Drive Anda.
                </div>
              ) : (
                <div className="space-y-2.5 max-h-[380px] overflow-y-auto pr-1">
                  {files.map((file) => (
                    <div
                      key={file.id}
                      className="p-3.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0 flex items-center gap-2.5">
                        <FileText className="w-4 h-4 text-blue-600 shrink-0" />
                        <div className="min-w-0">
                          <p className="font-display text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {file.name}
                          </p>
                          <p className="text-[11px] text-slate-500 font-mono">
                            ID: {file.id.slice(0, 10)}...
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={isLoading}
                          onClick={() => void handleImportFile(file.id, file.name)}
                          className="h-8 px-2.5 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-300 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <FolderPlus className="w-3.5 h-3.5" />
                          <span>Impor</span>
                        </button>
                        <button
                          type="button"
                          disabled={isLoading}
                          onClick={() => void handleDeleteFile(file.id, file.name)}
                          aria-label={`Hapus ${file.name}`}
                          className="w-8 h-8 rounded-md border border-red-200 dark:border-red-900/60 hover:bg-red-50 text-red-600 inline-flex items-center justify-center cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="p-12 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-center max-w-md mx-auto space-y-4">
            <div className="w-12 h-12 rounded-full bg-blue-50 dark:bg-blue-950/60 text-blue-600 flex items-center justify-center mx-auto">
              <Cloud className="w-6 h-6" />
            </div>
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
                Sambungkan Google Drive
              </h2>
              <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                Masuk dengan akun Google Anda untuk mengakses, mencadangkan, dan menyinkronkan file alur kerja secara aman.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleSignIn()}
              className="h-9 px-5 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium inline-flex items-center gap-2 cursor-pointer shadow-sm mx-auto"
            >
              <LogIn className="w-4 h-4" />
              <span>Masuk dengan Google</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

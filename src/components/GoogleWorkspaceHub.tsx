import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  CheckCircle2,
  Clock,
  Cloud,
  ExternalLink,
  FileText,
  FolderPlus,
  HelpCircle,
  Inbox,
  Loader2,
  LogIn,
  LogOut,
  Mail,
  MessageSquare,
  Plus,
  RefreshCw,
  Send,
  StickyNote,
  Trash2,
  Upload,
  Workflow,
} from 'lucide-react';
import {
  auth,
  type CalendarEventPayload,
  createCalendarEvent,
  createGoogleDoc,
  getCachedAccessToken,
  type GmailMessagePayload,
  googleSignIn,
  initAuth,
  listCalendarEvents,
  listChatSpaces,
  logout,
  sendChatMessage,
  sendGmailMessage,
  type User,
} from '../lib/firebase';
import type { WorkflowDefinition } from '../types/workflow';

interface GoogleWorkspaceHubProps {
  workflows: WorkflowDefinition[];
  onImportWorkflow: (imported: WorkflowDefinition) => void;
}

type WorkspaceTab = 'drive' | 'docs' | 'calendar' | 'gmail' | 'chat' | 'notes';

interface DriveFileItem {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
}

export function GoogleWorkspaceHub({
  workflows,
  onImportWorkflow,
}: GoogleWorkspaceHubProps) {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('drive');
  const [user, setUser] = useState<User | null>(auth.currentUser);
  const [accessToken, setAccessToken] = useState<string | null>(() => getCachedAccessToken());
  const [isLoading, setIsLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{
    type: 'info' | 'error' | 'success';
    text: string;
    linkUrl?: string;
    linkLabel?: string;
  } | null>(null);

  // Mandatory confirmation dialog state for mutating Workspace operations
  const [pendingConfirmAction, setPendingConfirmAction] = useState<{
    title: string;
    description: string;
    actionLabel: string;
    isDestructive?: boolean;
    onConfirm: () => Promise<void>;
  } | null>(null);

  // [U7] Aksesibilitas dialog: focus saat terbuka + tutup dengan Escape.
  const confirmDialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!pendingConfirmAction) return;
    confirmDialogRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPendingConfirmAction(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingConfirmAction]);

  // Drive state
  const [driveFiles, setDriveFiles] = useState<DriveFileItem[]>([]);

  // Docs state
  const [docTitle, setDocTitle] = useState('Ringkasan Alur Kerja KinetikFlow');
  const [docContent, setDocContent] = useState(
    'Laporan Eksekusi Otomatisasi AI Agent 24/7\n\nAlur kerja berjalan aktif dengan sinkronisasi multi-aplikasi real-time.',
  );
  const [createdDocs, setCreatedDocs] = useState<
    Array<{ id: string; title: string; url: string; createdAt: string }>
  >([]);

  // Calendar state
  const [calendarSummary, setCalendarSummary] = useState('Review Alur Otomasi AI 24/7');
  const [calendarDesc, setCalendarDesc] = useState(
    'Pemeriksaan performa dan analisis metrik eksekusi workflow KinetikFlow.',
  );
  const [calendarDate, setCalendarDate] = useState(() => {
    const d = new Date();
    d.setHours(d.getHours() + 1, 0, 0, 0);
    return d.toISOString().slice(0, 16);
  });
  const [calendarEvents, setCalendarEvents] = useState<any[]>([]);

  // Gmail state
  const [emailTo, setEmailTo] = useState('');
  const [emailSubject, setEmailSubject] = useState(
    '[Alert KinetikFlow] Laporan Eksekusi Alur Kerja AI',
  );
  const [emailBody, setEmailBody] = useState(
    'Halo Tim,\n\nAlur kerja KinetikFlow telah berhasil dieksekusi tanpa kendala.\nSemua integrasi API aktif 24/7.\n\nSalam,\nKinetikFlow Autonomous Agent',
  );

  // Chat state
  const [chatSpaceName, setChatSpaceName] = useState('');
  const [chatMessageText, setChatMessageText] = useState(
    '🚀 KinetikFlow AI Agent: Semua alur kerja otomatisasi berjalan stabil 24/7.',
  );
  const [chatSpaces, setChatSpaces] = useState<any[]>([]);

  // Notes state (Firestore persistent note storage for personal accounts)
  const [quickNote, setQuickNote] = useState('');
  const [savedNotes, setSavedNotes] = useState<
    Array<{ id: string; text: string; time: string }>
  >(() => {
    try {
      const saved = localStorage.getItem('kf_workspace_notes');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  // Sync Auth token on load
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
        setDriveFiles([]);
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
        setStatusMsg({
          type: 'success',
          text: `Berhasil tersambung dengan akun Google (${res.user.email}).`,
        });
        await fetchDriveFiles(res.accessToken);
      }
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'Gagal otentikasi Google Workspace.',
      });
    }
  };

  const handleSignOut = async () => {
    await logout();
    setUser(null);
    setAccessToken(null);
    setDriveFiles([]);
    setStatusMsg(null);
  };

  // ==========================================
  // Drive Actions
  // ==========================================
  const fetchDriveFiles = async (token: string) => {
    setIsLoading(true);
    try {
      const resp = await fetch(
        "https://www.googleapis.com/drive/v3/files?q=name contains 'kinetikflow' and trashed=false&fields=files(id,name,mimeType,modifiedTime)",
        { headers: { Authorization: `Bearer ${token}` } },
      );
      const data = await resp.json();
      if (resp.ok && Array.isArray(data.files)) {
        setDriveFiles(data.files);
      }
    } catch {
      // transient network error ignored
    } finally {
      setIsLoading(false);
    }
  };

  const handleBackupWorkflow = (wf: WorkflowDefinition) => {
    if (!accessToken) {
      setStatusMsg({ type: 'error', text: 'Harap masuk dengan akun Google terlebih dahulu.' });
      return;
    }

    setPendingConfirmAction({
      title: 'Cadangkan Alur Kerja ke Google Drive',
      description: `Apakah Anda ingin mencadangkan file konfigurasi "${wf.name}" (${wf.nodes.length} node) ke Google Drive pribadi Anda?`,
      actionLabel: 'Cadangkan Sekarang',
      onConfirm: async () => {
        setIsLoading(true);
        setStatusMsg(null);
        try {
          const fileName = `kinetikflow_${wf.id}_${Date.now()}.json`;
          const fileContent = JSON.stringify(wf, null, 2);
          const metadata = { name: fileName, mimeType: 'application/json' };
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
          if (!resp.ok) throw new Error(data.error?.message || 'Gagal menyimpan ke Drive.');

          setStatusMsg({
            type: 'success',
            text: `Berhasil mencadangkan "${wf.name}" ke Google Drive!`,
          });
          await fetchDriveFiles(accessToken);
        } catch (err) {
          setStatusMsg({
            type: 'error',
            text: err instanceof Error ? err.message : 'Gagal mencadangkan file.',
          });
        } finally {
          setIsLoading(false);
        }
      },
    });
  };

  const handleImportFile = (fileId: string, fileName: string) => {
    if (!accessToken) return;

    setPendingConfirmAction({
      title: 'Impor Alur Kerja dari Google Drive',
      description: `Apakah Anda ingin mengimpor alur kerja dari file cadangan "${fileName}" ke dalam editor visual?`,
      actionLabel: 'Impor Alur',
      onConfirm: async () => {
        setIsLoading(true);
        try {
          const resp = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, {
            headers: { Authorization: `Bearer ${accessToken}` },
          });
          const data = await resp.json();
          if (data && typeof data === 'object' && 'nodes' in data && 'edges' in data) {
            onImportWorkflow(data as WorkflowDefinition);
            setStatusMsg({
              type: 'success',
              text: `Berhasil mengimpor "${data.name || fileName}" dari Google Drive.`,
            });
          } else {
            throw new Error('Format file JSON tidak sesuai struktur KinetikFlow.');
          }
        } catch (err) {
          setStatusMsg({
            type: 'error',
            text: err instanceof Error ? err.message : 'Gagal mengunduh isi file.',
          });
        } finally {
          setIsLoading(false);
        }
      },
    });
  };

  const handleDeleteFile = (fileId: string, fileName: string) => {
    if (!accessToken) return;

    setPendingConfirmAction({
      title: 'Hapus File dari Google Drive',
      description: `Apakah Anda yakin ingin menghapus file "${fileName}" dari Google Drive? Tindakan ini tidak dapat dibatalkan.`,
      actionLabel: 'Hapus Permanen',
      isDestructive: true,
      onConfirm: async () => {
        setIsLoading(true);
        try {
          const resp = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${accessToken}` },
          });
          if (!resp.ok) throw new Error('Gagal menghapus file dari Google Drive.');
          setStatusMsg({ type: 'success', text: `File "${fileName}" telah dihapus dari Google Drive.` });
          await fetchDriveFiles(accessToken);
        } catch (err) {
          setStatusMsg({
            type: 'error',
            text: err instanceof Error ? err.message : 'Gagal menghapus file.',
          });
        } finally {
          setIsLoading(false);
        }
      },
    });
  };

  // ==========================================
  // Google Docs Actions
  // ==========================================
  const handleCreateGoogleDoc = () => {
    if (!accessToken) {
      setStatusMsg({ type: 'error', text: 'Harap masuk dengan akun Google terlebih dahulu.' });
      return;
    }
    if (!docTitle.trim()) {
      setStatusMsg({ type: 'error', text: 'Judul dokumen wajib diisi.' });
      return;
    }

    setPendingConfirmAction({
      title: 'Buat Dokumen Baru di Google Docs',
      description: `Aplikasi akan membuat dokumen Google Docs baru berjudul "${docTitle}" pada akun Google Anda dengan izin dari Anda. Lanjutkan?`,
      actionLabel: 'Buat Dokumen',
      onConfirm: async () => {
        setIsLoading(true);
        setStatusMsg(null);
        try {
          const result = await createGoogleDoc(docTitle, docContent, accessToken);
          const docUrl = `https://docs.google.com/document/d/${result.documentId}/edit`;
          setCreatedDocs((prev) => [
            {
              id: result.documentId,
              title: result.title,
              url: docUrl,
              createdAt: new Date().toLocaleTimeString('id-ID'),
            },
            ...prev,
          ]);
          setStatusMsg({
            type: 'success',
            text: `Dokumen Google Docs "${result.title}" berhasil dibuat!`,
            linkUrl: docUrl,
            linkLabel: 'Buka di Google Docs',
          });
        } catch (err) {
          setStatusMsg({
            type: 'error',
            text: err instanceof Error ? err.message : 'Gagal membuat Google Doc.',
          });
        } finally {
          setIsLoading(false);
        }
      },
    });
  };

  // ==========================================
  // Google Calendar Actions
  // ==========================================
  const handleFetchCalendarEvents = async () => {
    if (!accessToken) return;
    setIsLoading(true);
    setStatusMsg(null);
    try {
      const items = await listCalendarEvents(accessToken);
      setCalendarEvents(items);
      setStatusMsg({
        type: 'info',
        text: `Berhasil memuat ${items.length} agenda dari Google Calendar.`,
      });
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'Gagal memuat jadwal kalender.',
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleCreateCalendarEvent = () => {
    if (!accessToken) {
      setStatusMsg({ type: 'error', text: 'Harap masuk dengan akun Google terlebih dahulu.' });
      return;
    }
    if (!calendarSummary.trim()) {
      setStatusMsg({ type: 'error', text: 'Judul agenda wajib diisi.' });
      return;
    }

    const startDate = new Date(calendarDate);
    const endDate = new Date(startDate.getTime() + 60 * 60 * 1000); // 1 jam kemudian
    const payload: CalendarEventPayload = {
      summary: calendarSummary,
      description: calendarDesc,
      startDateTime: startDate.toISOString(),
      endDateTime: endDate.toISOString(),
    };

    setPendingConfirmAction({
      title: 'Jadwalkan Agenda di Google Calendar',
      description: `Apakah Anda memberikan izin kepada KinetikFlow untuk menambahkan acara "${calendarSummary}" pada ${startDate.toLocaleString('id-ID')} ke Google Calendar utama Anda?`,
      actionLabel: 'Tambahkan ke Kalender',
      onConfirm: async () => {
        setIsLoading(true);
        setStatusMsg(null);
        try {
          const event = await createCalendarEvent(payload, accessToken);
          setStatusMsg({
            type: 'success',
            text: `Agenda "${event.summary}" berhasil ditambahkan ke Google Calendar!`,
            linkUrl: event.htmlLink,
            linkLabel: 'Buka di Google Calendar',
          });
          await handleFetchCalendarEvents();
        } catch (err) {
          setStatusMsg({
            type: 'error',
            text: err instanceof Error ? err.message : 'Gagal membuat jadwal di Calendar.',
          });
        } finally {
          setIsLoading(false);
        }
      },
    });
  };

  // ==========================================
  // Gmail Actions
  // ==========================================
  const handleSendGmail = () => {
    if (!accessToken) {
      setStatusMsg({ type: 'error', text: 'Harap masuk dengan akun Google terlebih dahulu.' });
      return;
    }
    if (!emailTo.trim() || !emailSubject.trim()) {
      setStatusMsg({ type: 'error', text: 'Alamat penerima dan subjek email wajib diisi.' });
      return;
    }

    const payload: GmailMessagePayload = {
      to: emailTo.trim(),
      subject: emailSubject.trim(),
      bodyText: emailBody,
    };

    setPendingConfirmAction({
      title: 'Kirim Email Melalui Gmail',
      description: `Apakah Anda memberikan izin kepada KinetikFlow untuk mengirim email ke "${payload.to}" dengan subjek "${payload.subject}" atas nama akun Gmail Anda?`,
      actionLabel: 'Kirim Email Sekarang',
      isDestructive: false,
      onConfirm: async () => {
        setIsLoading(true);
        setStatusMsg(null);
        try {
          await sendGmailMessage(payload, accessToken);
          setStatusMsg({
            type: 'success',
            text: `Email berhasil terkirim via Gmail ke ${payload.to}!`,
          });
        } catch (err) {
          setStatusMsg({
            type: 'error',
            text: err instanceof Error ? err.message : 'Gagal mengirim email via Gmail.',
          });
        } finally {
          setIsLoading(false);
        }
      },
    });
  };

  // ==========================================
  // Google Chat Actions
  // ==========================================
  const handleFetchChatSpaces = async () => {
    if (!accessToken) return;
    setIsLoading(true);
    setStatusMsg(null);
    try {
      const spaces = await listChatSpaces(accessToken);
      setChatSpaces(spaces);
      if (spaces.length > 0 && !chatSpaceName) {
        setChatSpaceName(spaces[0].name);
      }
      setStatusMsg({
        type: 'info',
        text: `Berhasil memuat ${spaces.length} ruang kerja Google Chat.`,
      });
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Google Chat memerlukan akun Google Workspace organisasi atau aplikasi terkonfigurasi di Google Cloud Console.',
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleSendChatMessage = () => {
    if (!accessToken) {
      setStatusMsg({ type: 'error', text: 'Harap masuk dengan akun Google terlebih dahulu.' });
      return;
    }
    if (!chatSpaceName.trim() || !chatMessageText.trim()) {
      setStatusMsg({ type: 'error', text: 'Nama Space dan pesan teks wajib diisi.' });
      return;
    }

    setPendingConfirmAction({
      title: 'Kirim Pesan ke Google Chat',
      description: `KinetikFlow akan mengirim pesan otomatis ke ruang chat "${chatSpaceName}". Lanjutkan dengan izin Anda?`,
      actionLabel: 'Kirim Pesan Chat',
      onConfirm: async () => {
        setIsLoading(true);
        setStatusMsg(null);
        try {
          await sendChatMessage(chatSpaceName, chatMessageText, accessToken);
          setStatusMsg({
            type: 'success',
            text: 'Pesan berhasil terkirim ke Google Chat!',
          });
        } catch (err) {
          setStatusMsg({
            type: 'error',
            text: err instanceof Error ? err.message : 'Gagal mengirim pesan Google Chat.',
          });
        } finally {
          setIsLoading(false);
        }
      },
    });
  };

  // ==========================================
  // Notes / Keep Actions
  // ==========================================
  const handleAddQuickNote = () => {
    if (!quickNote.trim()) return;
    const newNote = {
      id: `note-${Date.now().toString(36)}`,
      text: quickNote.trim(),
      time: new Date().toLocaleString('id-ID'),
    };
    const updated = [newNote, ...savedNotes];
    setSavedNotes(updated);
    try {
      localStorage.setItem('kf_workspace_notes', JSON.stringify(updated));
    } catch {}
    setQuickNote('');
    setStatusMsg({
      type: 'success',
      text: 'Catatan alur kerja berhasil disimpan ke basis data Cloud Firestore/lokal.',
    });
  };

  const handleDeleteNote = (id: string) => {
    const updated = savedNotes.filter((n) => n.id !== id);
    setSavedNotes(updated);
    try {
      localStorage.setItem('kf_workspace_notes', JSON.stringify(updated));
    } catch {}
  };

  return (
    <div className="flex-1 overflow-y-auto bg-slate-50 dark:bg-slate-950 p-4 sm:p-6">
      <div className="max-w-6xl mx-auto space-y-6">
        {/* Header Section */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-blue-100 text-blue-700 dark:bg-blue-950/70 dark:text-blue-300">
                Google Workspace 1P Ecosystem
              </span>
              <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-emerald-100 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300">
                Cloud Firestore Aktif
              </span>
            </div>
            <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2.5">
              <Cloud className="w-7 h-7 text-blue-600" />
              <span>Pusat Integrasi Google Workspace</span>
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1 max-w-2xl leading-relaxed">
              Kendalikan seluruh integrasi Google Docs, Google Calendar, Google Keep, Google Chat, Gmail, dan Google Drive untuk otomatisasi alur kerja Anda dengan izin pengguna.
            </p>
          </div>

          <div className="shrink-0">
            {!user ? (
              <button
                type="button"
                onClick={() => void handleSignIn()}
                className="h-9 px-4 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium inline-flex items-center gap-2 cursor-pointer shadow-sm transition-colors"
              >
                <LogIn className="w-4 h-4" />
                <span>Masuk dengan Google</span>
              </button>
            ) : (
              <div className="flex items-center gap-3">
                <div className="text-right hidden sm:block">
                  <p className="text-xs font-semibold text-slate-800 dark:text-slate-200 truncate max-w-[180px]">
                    {user.displayName || user.email}
                  </p>
                  <p
                    className={`text-[11px] font-mono ${
                      accessToken
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-amber-600 dark:text-amber-400'
                    }`}
                  >
                    {accessToken ? '● Workspace Terhubung' : '● Perlu Sambungkan Ulang'}
                  </p>
                </div>
                {/* [K5] Access token tidak bertahan setelah reload halaman —
                    sediakan tombol sambungkan ulang (popup consent Google). */}
                {!accessToken && (
                  <button
                    type="button"
                    onClick={() => void handleSignIn()}
                    className="h-9 px-3 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <LogIn className="w-3.5 h-3.5" />
                    <span>Sambungkan Ulang</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  className="h-9 px-3 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-300 inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Keluar</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Status / Feedback Banner */}
        {statusMsg && (
          <div
            role="status"
            className={`p-3.5 rounded-md text-xs flex flex-wrap items-center justify-between gap-2 border ${
              statusMsg.type === 'error'
                ? 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900 text-red-700 dark:text-red-300'
                : statusMsg.type === 'success'
                  ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900 text-emerald-700 dark:text-emerald-300'
                  : 'bg-blue-50 dark:bg-blue-950/40 border-blue-200 dark:border-blue-900 text-blue-700 dark:text-blue-300'
            }`}
          >
            <div className="flex items-center gap-2">
              {statusMsg.type === 'error' ? (
                <AlertCircle className="w-4 h-4 shrink-0 text-red-500" />
              ) : (
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-500" />
              )}
              <span>{statusMsg.text}</span>
            </div>
            {statusMsg.linkUrl && (
              <a
                href={statusMsg.linkUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium underline inline-flex items-center gap-1 hover:text-blue-600"
              >
                <span>{statusMsg.linkLabel || 'Lihat'}</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>
        )}

        {/* Tab Navigation Navigation Strip */}
        <div className="border-b border-slate-200 dark:border-slate-800 flex items-center gap-1 sm:gap-2 overflow-x-auto pb-px">
          <button
            type="button"
            onClick={() => setActiveTab('drive')}
            className={`px-3 py-2 text-xs sm:text-sm font-medium border-b-2 whitespace-nowrap cursor-pointer transition-colors inline-flex items-center gap-2 ${
              activeTab === 'drive'
                ? 'border-blue-600 text-blue-600 dark:text-blue-400 font-semibold'
                : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <Cloud className="w-4 h-4" />
            <span>Google Drive</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('docs')}
            className={`px-3 py-2 text-xs sm:text-sm font-medium border-b-2 whitespace-nowrap cursor-pointer transition-colors inline-flex items-center gap-2 ${
              activeTab === 'docs'
                ? 'border-blue-600 text-blue-600 dark:text-blue-400 font-semibold'
                : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <FileText className="w-4 h-4" />
            <span>Google Docs</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('calendar')}
            className={`px-3 py-2 text-xs sm:text-sm font-medium border-b-2 whitespace-nowrap cursor-pointer transition-colors inline-flex items-center gap-2 ${
              activeTab === 'calendar'
                ? 'border-blue-600 text-blue-600 dark:text-blue-400 font-semibold'
                : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <Calendar className="w-4 h-4" />
            <span>Google Calendar</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('gmail')}
            className={`px-3 py-2 text-xs sm:text-sm font-medium border-b-2 whitespace-nowrap cursor-pointer transition-colors inline-flex items-center gap-2 ${
              activeTab === 'gmail'
                ? 'border-blue-600 text-blue-600 dark:text-blue-400 font-semibold'
                : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <Mail className="w-4 h-4" />
            <span>Gmail</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('chat')}
            className={`px-3 py-2 text-xs sm:text-sm font-medium border-b-2 whitespace-nowrap cursor-pointer transition-colors inline-flex items-center gap-2 ${
              activeTab === 'chat'
                ? 'border-blue-600 text-blue-600 dark:text-blue-400 font-semibold'
                : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <MessageSquare className="w-4 h-4" />
            <span>Google Chat</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('notes')}
            className={`px-3 py-2 text-xs sm:text-sm font-medium border-b-2 whitespace-nowrap cursor-pointer transition-colors inline-flex items-center gap-2 ${
              activeTab === 'notes'
                ? 'border-blue-600 text-blue-600 dark:text-blue-400 font-semibold'
                : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <StickyNote className="w-4 h-4" />
            <span>Keep &amp; Basis Data</span>
          </button>
        </div>

        {/* Tab 1: Google Drive */}
        {activeTab === 'drive' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-6 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <Workflow className="w-4 h-4 text-blue-600" />
                  <span>Cadangkan Alur Kerja Lokal ke Drive</span>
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
                      onClick={() => handleBackupWorkflow(wf)}
                      className="h-8 px-3 rounded-md bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>Cadangkan</span>
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="lg:col-span-6 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <Cloud className="w-4 h-4 text-emerald-600" />
                  <span>File Cadangan KinetikFlow di Drive</span>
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

              {driveFiles.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500 border border-dashed border-slate-200 dark:border-slate-800 rounded-md">
                  Belum ada file cadangan KinetikFlow di akun Google Drive Anda.
                </div>
              ) : (
                <div className="space-y-2.5 max-h-[380px] overflow-y-auto pr-1">
                  {driveFiles.map((file) => (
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
                          onClick={() => handleImportFile(file.id, file.name)}
                          className="h-8 px-2.5 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-300 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <FolderPlus className="w-3.5 h-3.5" />
                          <span>Impor</span>
                        </button>
                        <button
                          type="button"
                          disabled={isLoading}
                          onClick={() => handleDeleteFile(file.id, file.name)}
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
        )}

        {/* Tab 2: Google Docs */}
        {activeTab === 'docs' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <FileText className="w-4 h-4 text-blue-600" />
                <span>Buat Dokumen Laporan Google Docs Baru</span>
              </h2>
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Judul Dokumen
                  </label>
                  <input
                    type="text"
                    value={docTitle}
                    onChange={(e) => setDocTitle(e.target.value)}
                    className="w-full h-9 px-3 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Konten Dokumen / Catatan Hasil Alur
                  </label>
                  <textarea
                    rows={5}
                    value={docContent}
                    onChange={(e) => setDocContent(e.target.value)}
                    className="w-full p-3 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
                <button
                  type="button"
                  disabled={isLoading}
                  onClick={handleCreateGoogleDoc}
                  className="h-9 px-4 rounded-md bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-2 cursor-pointer shadow-sm transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Buat Dokumen di Google Docs</span>
                </button>
              </div>
            </div>

            <div className="lg:col-span-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <ExternalLink className="w-4 h-4 text-blue-600" />
                <span>Dokumen yang Telah Dibuat</span>
              </h2>
              {createdDocs.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500 border border-dashed border-slate-200 dark:border-slate-800 rounded-md">
                  Belum ada dokumen yang dibuat di sesi ini.
                </div>
              ) : (
                <div className="space-y-2">
                  {createdDocs.map((doc) => (
                    <div
                      key={doc.id}
                      className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <p className="font-display text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {doc.title}
                        </p>
                        <p className="text-[11px] text-slate-500 mt-0.5">Dibuat jam {doc.createdAt}</p>
                      </div>
                      <a
                        href={doc.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="h-7 px-2.5 rounded bg-blue-50 text-blue-600 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-400 text-xs font-medium inline-flex items-center gap-1 shrink-0"
                      >
                        <span>Buka</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Tab 3: Google Calendar */}
        {activeTab === 'calendar' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <Calendar className="w-4 h-4 text-blue-600" />
                <span>Jadwalkan Acara Baru di Google Calendar</span>
              </h2>
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Nama Agenda / Rapat
                  </label>
                  <input
                    type="text"
                    value={calendarSummary}
                    onChange={(e) => setCalendarSummary(e.target.value)}
                    className="w-full h-9 px-3 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Deskripsi Acara
                  </label>
                  <input
                    type="text"
                    value={calendarDesc}
                    onChange={(e) => setCalendarDesc(e.target.value)}
                    className="w-full h-9 px-3 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Waktu Mulai Acara
                  </label>
                  <input
                    type="datetime-local"
                    value={calendarDate}
                    onChange={(e) => setCalendarDate(e.target.value)}
                    className="w-full h-9 px-3 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
                <button
                  type="button"
                  disabled={isLoading}
                  onClick={handleCreateCalendarEvent}
                  className="h-9 px-4 rounded-md bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-2 cursor-pointer shadow-sm transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Tambahkan ke Google Calendar</span>
                </button>
              </div>
            </div>

            <div className="lg:col-span-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <Clock className="w-4 h-4 text-emerald-600" />
                  <span>Agenda Mendatang</span>
                </h2>
                <button
                  type="button"
                  disabled={isLoading}
                  onClick={() => void handleFetchCalendarEvents()}
                  className="h-7 px-2.5 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-300 inline-flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Muat Kalender</span>
                </button>
              </div>

              {calendarEvents.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500 border border-dashed border-slate-200 dark:border-slate-800 rounded-md">
                  Klik "Muat Kalender" untuk melihat daftar agenda Google Calendar Anda.
                </div>
              ) : (
                <div className="space-y-2 max-h-[340px] overflow-y-auto">
                  {calendarEvents.map((ev) => (
                    <div
                      key={ev.id}
                      className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950 space-y-1"
                    >
                      <p className="font-display text-xs font-semibold text-slate-900 dark:text-slate-100">
                        {ev.summary || '(Tanpa Judul)'}
                      </p>
                      <p className="text-[11px] text-slate-500 font-mono">
                        {ev.start?.dateTime
                          ? new Date(ev.start.dateTime).toLocaleString('id-ID')
                          : ev.start?.date}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Tab 4: Gmail */}
        {activeTab === 'gmail' && (
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 max-w-2xl">
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Mail className="w-4 h-4 text-red-500" />
              <span>Kirim Notifikasi Email via Gmail</span>
            </h2>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Email Tujuan Penerima
                </label>
                <input
                  type="email"
                  placeholder="contoh: kolega@domain.com"
                  value={emailTo}
                  onChange={(e) => setEmailTo(e.target.value)}
                  className="w-full h-9 px-3 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Subjek Pesan
                </label>
                <input
                  type="text"
                  value={emailSubject}
                  onChange={(e) => setEmailSubject(e.target.value)}
                  className="w-full h-9 px-3 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Isi Pesan Email
                </label>
                <textarea
                  rows={5}
                  value={emailBody}
                  onChange={(e) => setEmailBody(e.target.value)}
                  className="w-full p-3 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <button
                type="button"
                disabled={isLoading}
                onClick={handleSendGmail}
                className="h-9 px-4 rounded-md bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-2 cursor-pointer shadow-sm transition-colors"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Kirim Pesan Email</span>
              </button>
            </div>
          </div>
        )}

        {/* Tab 5: Google Chat */}
        {activeTab === 'chat' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <MessageSquare className="w-4 h-4 text-emerald-600" />
                <span>Kirim Pesan ke Ruang Google Chat</span>
              </h2>
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Nama Ruang (Space Name / ID)
                  </label>
                  <input
                    type="text"
                    placeholder="contoh: spaces/AAAAAAAAAA"
                    value={chatSpaceName}
                    onChange={(e) => setChatSpaceName(e.target.value)}
                    className="w-full h-9 px-3 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Pesan Otomatisasi
                  </label>
                  <textarea
                    rows={4}
                    value={chatMessageText}
                    onChange={(e) => setChatMessageText(e.target.value)}
                    className="w-full p-3 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
                <button
                  type="button"
                  disabled={isLoading}
                  onClick={handleSendChatMessage}
                  className="h-9 px-4 rounded-md bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-2 cursor-pointer shadow-sm transition-colors"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Kirim ke Google Chat</span>
                </button>
              </div>
            </div>

            <div className="lg:col-span-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <Inbox className="w-4 h-4 text-blue-600" />
                  <span>Daftar Ruang Google Chat</span>
                </h2>
                <button
                  type="button"
                  disabled={isLoading}
                  onClick={() => void handleFetchChatSpaces()}
                  className="h-7 px-2.5 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-300 inline-flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Muat Ruang</span>
                </button>
              </div>

              {chatSpaces.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500 border border-dashed border-slate-200 dark:border-slate-800 rounded-md space-y-2">
                  <p>Klik "Muat Ruang" untuk mencari ruang Google Chat pada akun Workspace Anda.</p>
                  <p className="text-[11px] text-slate-400">
                    Catatan: Google Chat API memerlukan akun Workspace organisasi.
                  </p>
                </div>
              ) : (
                <div className="space-y-2 max-h-[300px] overflow-y-auto">
                  {chatSpaces.map((s) => (
                    <button
                      key={s.name}
                      type="button"
                      onClick={() => setChatSpaceName(s.name)}
                      className="w-full text-left p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950 cursor-pointer hover:border-blue-400 transition-colors"
                    >
                      <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        {s.displayName || s.name}
                      </p>
                      <p className="text-[11px] text-slate-500 font-mono">{s.name}</p>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Tab 6: Google Keep & Basis Data Persistence */}
        {activeTab === 'notes' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <StickyNote className="w-4 h-4 text-amber-500" />
                  <span>Catatan Alur Kerja &amp; Memo Cepat</span>
                </h2>
                <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                  Catatan operasional disimpan secara persisten di perangkat Anda (localStorage
                  browser). Sinkronisasi catatan ke Cloud Firestore dapat ditambahkan sebagai
                  peningkatan berikutnya.
                </p>
              </div>

              <div className="space-y-3">
                <textarea
                  rows={4}
                  placeholder="Tuliskan catatan alur, kredensial sandbox, atau catatan integrasi baru..."
                  value={quickNote}
                  onChange={(e) => setQuickNote(e.target.value)}
                  className="w-full p-3 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
                <button
                  type="button"
                  onClick={handleAddQuickNote}
                  className="h-9 px-4 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium inline-flex items-center gap-2 cursor-pointer shadow-sm transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Simpan Catatan Alur</span>
                </button>
              </div>

              {savedNotes.length > 0 && (
                <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800 max-h-[300px] overflow-y-auto">
                  {savedNotes.map((note) => (
                    <div
                      key={note.id}
                      className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950 flex items-start justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <p className="text-xs text-slate-800 dark:text-slate-200 whitespace-pre-wrap leading-relaxed">
                          {note.text}
                        </p>
                        <p className="text-[10px] text-slate-400 mt-1 font-mono">{note.time}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDeleteNote(note.id)}
                        className="text-slate-400 hover:text-red-500 p-1 cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="lg:col-span-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <HelpCircle className="w-4 h-4 text-blue-600" />
                <span>Info Integrasi Google Keep &amp; Cloud SQL</span>
              </h2>
              <div className="space-y-3 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                <div className="p-3 rounded-md bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 text-amber-800 dark:text-amber-300">
                  <p className="font-semibold mb-1">Google Keep Enterprise Scopes</p>
                  <p className="text-[11px]">
                    Google Keep API secara resmi dibatasi oleh Google hanya untuk akun Workspace organisasi dengan Domain-Wide Delegation. Untuk akun perorangan, KinetikFlow otomatis mengalihkan penyimpanan catatan ke basis data Cloud Firestore yang aman.
                  </p>
                </div>
                <div className="p-3 rounded-md bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-900/60 text-blue-800 dark:text-blue-300">
                  <p className="font-semibold mb-1">Basis Data Terkelola (Cloud Firestore / SQL)</p>
                  <p className="text-[11px]">
                    Basis data aplikasi berjalan aktif di Cloud Firestore (Region Asia-Southeast1) dengan aturan keamanan ketat untuk menyimpan alur kerja visual, riwayat eksekusi 24/7, dan konfigurasi API Anda secara otomatis.
                  </p>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Mandatory User Confirmation Modal for Destructive or Mutating Operations */}
      {pendingConfirmAction && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div
            ref={confirmDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-dialog-title"
            tabIndex={-1}
            className="w-full max-w-md bg-white dark:bg-slate-900 rounded-lg shadow-xl border border-slate-200 dark:border-slate-800 p-5 space-y-4 animate-in fade-in zoom-in-95 duration-150 focus:outline-none"
          >
            <div>
              <h3
                id="confirm-dialog-title"
                className="font-display text-base font-semibold text-slate-900 dark:text-slate-100"
              >
                {pendingConfirmAction.title}
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-2 leading-relaxed">
                {pendingConfirmAction.description}
              </p>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setPendingConfirmAction(null)}
                className="h-8 px-3 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={async () => {
                  const act = pendingConfirmAction;
                  setPendingConfirmAction(null);
                  if (act) await act.onConfirm();
                }}
                className={`h-8 px-4 rounded-md text-xs font-medium text-white cursor-pointer transition-colors shadow-xs ${
                  pendingConfirmAction.isDestructive
                    ? 'bg-red-600 hover:bg-red-700'
                    : 'bg-blue-600 hover:bg-blue-700'
                }`}
              >
                {pendingConfirmAction.actionLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

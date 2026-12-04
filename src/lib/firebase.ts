import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDocFromServer,
  getFirestore,
  onSnapshot,
  query,
  setDoc,
  where,
} from 'firebase/firestore';
import type { ExecutionRun, WorkflowDefinition } from '../types/workflow';

// @ts-ignore
import rawConfig from '../../firebase-applet-config.json';

export type { User };

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
) {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

const config = rawConfig as {
  projectId: string;
  appId: string;
  apiKey: string;
  authDomain: string;
  firestoreDatabaseId?: string;
  storageBucket: string;
  messagingSenderId: string;
};

const app = initializeApp({
  apiKey: config.apiKey,
  authDomain: config.authDomain,
  projectId: config.projectId,
  storageBucket: config.storageBucket,
  messagingSenderId: config.messagingSenderId,
  appId: config.appId,
});

const databaseId =
  config.firestoreDatabaseId ||
  'ai-studio-kinetikflowaiage-64024264-06c3-4c95-a91e-aeb793d2060e';

export const db = getFirestore(app, databaseId);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();

// Scopes for Google Workspace & Drive integration.
// [K5] Prinsip least-privilege: hanya scope yang benar-benar dipakai fitur.
// - drive.file (BUKAN drive penuh): akses hanya file yang dibuat aplikasi ini.
// - gmail.send saja (modify/readonly tidak dipakai fitur saat ini).
export const WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/documents',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/chat.spaces',
  'https://www.googleapis.com/auth/chat.messages',
  'https://www.googleapis.com/auth/gmail.send',
];

WORKSPACE_SCOPES.forEach((scope) => {
  googleProvider.addScope(scope);
});

let cachedAccessToken: string | null = null;
let isSigningIn = false;

export const initAuth = (
  onAuthSuccess?: (user: User, token: string | null) => void,
  onAuthFailure?: () => void,
) => {
  return onAuthStateChanged(auth, async (user: User | null) => {
    if (user) {
      if (onAuthSuccess) onAuthSuccess(user, cachedAccessToken);
    } else {
      cachedAccessToken = null;
      if (onAuthFailure) onAuthFailure();
    }
  });
};

export async function googleSignIn(): Promise<{ user: User; accessToken: string }> {
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, googleProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    const token = credential?.accessToken;
    if (token) {
      cachedAccessToken = token;
    }
    return { user: result.user, accessToken: token || '' };
  } catch (error) {
    console.error('Google Sign-In error:', error);
    throw error;
  } finally {
    isSigningIn = false;
  }
}

export async function logout(): Promise<void> {
  try {
    await signOut(auth);
    cachedAccessToken = null;
  } catch (error) {
    console.error('Logout error:', error);
    throw error;
  }
}

export function getCachedAccessToken(): string | null {
  return cachedAccessToken;
}

// Startup connection verification
async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

// Firestore Sync Helpers
export function subscribeUserWorkflows(
  userId: string,
  onWorkflows: (workflows: WorkflowDefinition[]) => void,
  onError?: (err: unknown) => void,
) {
  const path = 'workflows';
  try {
    const q = query(collection(db, path), where('userId', '==', userId));
    return onSnapshot(
      q,
      (snapshot) => {
        const list: WorkflowDefinition[] = [];
        snapshot.forEach((docSnap) => {
          const data = docSnap.data();
          let nodes = [];
          let edges = [];
          try {
            nodes = typeof data.nodes === 'string' ? JSON.parse(data.nodes) : data.nodes;
          } catch {
            nodes = [];
          }
          try {
            edges = typeof data.edges === 'string' ? JSON.parse(data.edges) : data.edges;
          } catch {
            edges = [];
          }
          list.push({
            id: data.id || docSnap.id,
            name: data.name,
            description: data.description || '',
            active24x7: Boolean(data.active24x7),
            scheduleIntervalSec: Number(data.scheduleIntervalSec) || 60,
            triggerType: data.triggerType || 'webhook',
            updatedAt: data.updatedAt || new Date().toISOString(),
            webhookKey:
              typeof data.webhookKey === 'string' && /^[a-f0-9]{32,128}$/i.test(data.webhookKey)
                ? data.webhookKey
                : undefined,
            nodes: Array.isArray(nodes) ? nodes : [],
            edges: Array.isArray(edges) ? edges : [],
          });
        });
        onWorkflows(list);
      },
      (error) => {
        if (onError) onError(error);
        handleFirestoreError(error, OperationType.LIST, path);
      },
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
    return () => {};
  }
}

export async function saveWorkflowToFirestore(
  workflow: WorkflowDefinition,
  userId: string,
): Promise<void> {
  const path = `workflows/${workflow.id}`;
  try {
    const docRef = doc(db, 'workflows', workflow.id);
    await setDoc(
      docRef,
      {
        id: workflow.id,
        userId,
        name: workflow.name,
        description: workflow.description || '',
        active24x7: Boolean(workflow.active24x7),
        scheduleIntervalSec: Number(workflow.scheduleIntervalSec) || 60,
        triggerType: workflow.triggerType || 'webhook',
        updatedAt: workflow.updatedAt || new Date().toISOString(),
        webhookKey: workflow.webhookKey || null,
        nodes: JSON.stringify(workflow.nodes),
        edges: JSON.stringify(workflow.edges),
      },
      { merge: true },
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteWorkflowFromFirestore(workflowId: string): Promise<void> {
  const path = `workflows/${workflowId}`;
  try {
    const docRef = doc(db, 'workflows', workflowId);
    await deleteDoc(docRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export function subscribeUserExecutions(
  userId: string,
  onExecutions: (runs: ExecutionRun[]) => void,
  onError?: (err: unknown) => void,
) {
  const path = 'executions';
  try {
    const q = query(collection(db, path), where('userId', '==', userId));
    return onSnapshot(
      q,
      (snapshot) => {
        const list: ExecutionRun[] = [];
        snapshot.forEach((docSnap) => {
          const d = docSnap.data();
          let steps = [];
          try {
            steps = typeof d.stepsJson === 'string' ? JSON.parse(d.stepsJson) : [];
          } catch {
            steps = [];
          }
          list.push({
            id: d.id || docSnap.id,
            workflowId: d.workflowId,
            workflowName: d.workflowName || 'Workflow',
            startedAt: d.startedAt,
            finishedAt: d.finishedAt || d.startedAt,
            totalDurationMs: Number(d.totalDurationMs) || 0,
            status: d.status === 'error' ? 'error' : 'success',
            triggerSource: d.triggerSource || 'manual',
            steps: Array.isArray(steps) ? steps : [],
          });
        });
        list.sort(
          (a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime(),
        );
        onExecutions(list);
      },
      (error) => {
        if (onError) onError(error);
        handleFirestoreError(error, OperationType.LIST, path);
      },
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
    return () => {};
  }
}

export async function saveExecutionToFirestore(
  run: ExecutionRun,
  userId: string,
): Promise<void> {
  const path = `executions/${run.id}`;
  try {
    const docRef = doc(db, 'executions', run.id);
    await setDoc(docRef, {
      id: run.id,
      workflowId: run.workflowId,
      userId,
      workflowName: run.workflowName,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      totalDurationMs: run.totalDurationMs,
      status: run.status,
      triggerSource: run.triggerSource,
      stepsJson: JSON.stringify(run.steps),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

// ==========================================
// Google Workspace 1P API Helpers
// ==========================================

export interface CalendarEventPayload {
  summary: string;
  description?: string;
  startDateTime: string;
  endDateTime: string;
}

export interface GmailMessagePayload {
  to: string;
  subject: string;
  bodyText: string;
}

// Google Docs: Buat dokumen baru dan isi konten awal
export async function createGoogleDoc(
  title: string,
  content: string,
  token: string,
): Promise<{ documentId: string; title: string }> {
  const res = await fetch('https://docs.googleapis.com/v1/documents', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ title }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error?.message || 'Gagal membuat Google Doc.');
  }

  const documentId = data.documentId;
  if (content && content.trim()) {
    try {
      await fetch(`https://docs.googleapis.com/v1/documents/${documentId}:batchUpdate`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          requests: [
            {
              insertText: {
                location: { index: 1 },
                text: content,
              },
            },
          ],
        }),
      });
    } catch {
      // jika batch update gagal dokumen tetap terbuat
    }
  }

  return { documentId, title: data.title || title };
}

// Google Calendar: Muat agenda mendatang
export async function listCalendarEvents(token: string): Promise<any[]> {
  const timeMin = new Date().toISOString();
  const res = await fetch(
    `https://www.googleapis.com/calendar/v3/calendars/primary/events?maxResults=10&orderBy=startTime&singleEvents=true&timeMin=${encodeURIComponent(timeMin)}`,
    {
      headers: { Authorization: `Bearer ${token}` },
    },
  );
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error?.message || 'Gagal memuat jadwal Google Calendar.');
  }
  return data.items || [];
}

// Google Calendar: Tambahkan agenda baru
export async function createCalendarEvent(
  payload: CalendarEventPayload,
  token: string,
): Promise<{ id: string; htmlLink?: string; summary: string }> {
  const res = await fetch('https://www.googleapis.com/calendar/v3/calendars/primary/events', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      summary: payload.summary,
      description: payload.description || '',
      start: { dateTime: payload.startDateTime },
      end: { dateTime: payload.endDateTime },
    }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error?.message || 'Gagal membuat jadwal Google Calendar.');
  }
  return { id: data.id, htmlLink: data.htmlLink, summary: data.summary };
}

// Gmail: Kirim email aman dengan format RFC 2822 base64url
export async function sendGmailMessage(
  payload: GmailMessagePayload,
  token: string,
): Promise<{ id: string }> {
  const emailLines = [
    `To: ${payload.to}`,
    'Content-Type: text/plain; charset=utf-8',
    'MIME-Version: 1.0',
    `Subject: =?utf-8?B?${btoa(unescape(encodeURIComponent(payload.subject)))}?=`,
    '',
    payload.bodyText,
  ];
  const rawEmail = btoa(unescape(encodeURIComponent(emailLines.join('\r\n'))))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ raw: rawEmail }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error?.message || 'Gagal mengirim email via Gmail.');
  }
  return { id: data.id };
}

// Google Chat: Muat ruang kerja
export async function listChatSpaces(token: string): Promise<any[]> {
  const res = await fetch('https://chat.googleapis.com/v1/spaces', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error?.message || 'Gagal memuat ruang Google Chat.');
  }
  return data.spaces || [];
}

// Google Chat: Kirim pesan ke space
export async function sendChatMessage(
  spaceName: string,
  text: string,
  token: string,
): Promise<{ name: string }> {
  const cleanSpace = spaceName.startsWith('spaces/') ? spaceName : `spaces/${spaceName}`;
  const res = await fetch(`https://chat.googleapis.com/v1/${cleanSpace}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ text }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error?.message || 'Gagal mengirim pesan ke Google Chat.');
  }
  return data;
}

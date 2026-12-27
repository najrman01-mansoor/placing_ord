import { initializeApp, deleteApp, type FirebaseOptions } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import { getFirestore, doc, getDocFromServer } from 'firebase/firestore';
import defaultFirebaseConfig from '../../firebase-applet-config.json';

export interface CustomFirebaseConfig extends FirebaseOptions {
  projectId: string;
  firestoreDatabaseId: string;
  apiKey: string;
  authDomain: string;
  appId: string;
  storageBucket?: string;
  messagingSenderId?: string;
}

const OVERRIDE_STORAGE_KEY = 'shreeji_firebase_override_v1';

function loadStoredOverride(): CustomFirebaseConfig | null {
  try {
    const raw = window.localStorage.getItem(OVERRIDE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CustomFirebaseConfig>;
    if (!parsed.projectId || !parsed.apiKey || !parsed.authDomain || !parsed.appId) {
      return null;
    }
    return {
      projectId: parsed.projectId.trim(),
      firestoreDatabaseId: (parsed.firestoreDatabaseId || '(default)').trim(),
      apiKey: parsed.apiKey.trim(),
      authDomain: parsed.authDomain.trim(),
      appId: parsed.appId.trim(),
      storageBucket: (parsed.storageBucket || '').trim(),
      messagingSenderId: (parsed.messagingSenderId || '').trim(),
    };
  } catch {
    return null;
  }
}

const overrideConfig = typeof window !== 'undefined' ? loadStoredOverride() : null;
const activeConfig: CustomFirebaseConfig = overrideConfig || {
  projectId: defaultFirebaseConfig.projectId,
  firestoreDatabaseId: defaultFirebaseConfig.firestoreDatabaseId,
  apiKey: defaultFirebaseConfig.apiKey,
  authDomain: defaultFirebaseConfig.authDomain,
  appId: defaultFirebaseConfig.appId,
  storageBucket: defaultFirebaseConfig.storageBucket,
  messagingSenderId: defaultFirebaseConfig.messagingSenderId,
};

const app = initializeApp(activeConfig);
export const db =
  activeConfig.firestoreDatabaseId && activeConfig.firestoreDatabaseId !== '(default)'
    ? getFirestore(app, activeConfig.firestoreDatabaseId)
    : getFirestore(app);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export const DEFAULT_FIREBASE_META: CustomFirebaseConfig = {
  projectId: defaultFirebaseConfig.projectId,
  firestoreDatabaseId: defaultFirebaseConfig.firestoreDatabaseId,
  apiKey: defaultFirebaseConfig.apiKey,
  authDomain: defaultFirebaseConfig.authDomain,
  appId: defaultFirebaseConfig.appId,
  storageBucket: defaultFirebaseConfig.storageBucket,
  messagingSenderId: defaultFirebaseConfig.messagingSenderId,
};

export const FIREBASE_META = {
  projectId: activeConfig.projectId,
  firestoreDatabaseId: activeConfig.firestoreDatabaseId,
  authDomain: activeConfig.authDomain,
  appId: activeConfig.appId,
  storageBucket: activeConfig.storageBucket || '',
  messagingSenderId: activeConfig.messagingSenderId || '',
  isCustomOverride: Boolean(overrideConfig),
};

export function saveCustomFirebaseConfig(cfg: CustomFirebaseConfig) {
  window.localStorage.setItem(OVERRIDE_STORAGE_KEY, JSON.stringify(cfg));
}

export function resetCustomFirebaseConfig() {
  window.localStorage.removeItem(OVERRIDE_STORAGE_KEY);
}

export async function testTargetFirebaseConnection(
  cfg: CustomFirebaseConfig
): Promise<{ ok: boolean; message: string }> {
  const probeName = `shreeji-probe-${Date.now()}`;
  let probeApp = null;
  try {
    probeApp = initializeApp(
      {
        apiKey: cfg.apiKey,
        authDomain: cfg.authDomain,
        projectId: cfg.projectId,
        appId: cfg.appId,
        storageBucket: cfg.storageBucket || undefined,
        messagingSenderId: cfg.messagingSenderId || undefined,
      },
      probeName
    );
    const probeDb =
      cfg.firestoreDatabaseId && cfg.firestoreDatabaseId !== '(default)'
        ? getFirestore(probeApp, cfg.firestoreDatabaseId)
        : getFirestore(probeApp);

    await getDocFromServer(doc(probeDb, 'test', 'connection'));
    return { ok: true, message: `Connected to ${cfg.projectId} / ${cfg.firestoreDatabaseId || '(default)'}.` };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes('permission') || msg.includes('PERMISSION_DENIED') || msg.includes('Missing or insufficient')) {
      return {
        ok: true,
        message: `Reachable (${cfg.projectId} / ${cfg.firestoreDatabaseId || '(default)'}). Security rules responded normally.`,
      };
    }
    if (msg.includes('offline') || msg.includes('not found') || msg.includes('invalid')) {
      return { ok: false, message: msg };
    }
    return { ok: false, message: `Connection test failed: ${msg}` };
  } finally {
    if (probeApp) {
      try {
        await deleteApp(probeApp);
      } catch {
        // Ignore cleanup errors
      }
    }
  }
}

export const BOOTSTRAPPED_ADMIN_EMAIL = 'najaruddinmansoor785@gmail.com';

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
  path: string | null
): never {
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

export async function testConnection(): Promise<{ ok: boolean; error?: string }> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return { ok: true };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
      return { ok: false, error: 'Client is offline. Check Firebase configuration.' };
    }
    // Permission denied confirms Firestore server responded cleanly
    return { ok: true };
  }
}

void testConnection();

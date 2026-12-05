import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signInWithCredential,
  GoogleAuthProvider,
  signOut as firebaseSignOut,
  User,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  onSnapshot,
  collection,
  query,
  where,
  orderBy,
  limit,
  getDocs,
  deleteDoc,
  serverTimestamp,
  Timestamp,
} from 'firebase/firestore';
import {
  auth,
  db,
  googleProvider,
  OperationType,
  handleFirestoreError,
} from '../services/firebase';
import { isDesktopApp, nativeBridge } from '../services/nativeBridge';

export type PcUsageFocus = 'competitive_gaming' | 'aaa_gaming' | 'work_creation' | 'balanced';

export interface UserPersonalProfile {
  uid: string;
  isConnected: boolean;
  isGoogleAuthenticated: boolean;
  displayName: string;
  email: string;
  photoURL: string;
  usageFocus: PcUsageFocus;
  favoriteGames: string;
  hardwareNotes: string;
  assistantCustomInstructions: string;
  updatedAt: string;
}

export interface AssistantChatMessage {
  id?: string;
  role: 'assistant' | 'user';
  text: string;
  timestamp: string;
  isError?: boolean;
  retryQuestion?: string;
}

export interface CloudAppBackupItem {
  name: string;
  wingetId: string;
  publisher?: string;
}

export interface CloudAppBackup {
  id: string;
  name: string;
  apps: CloudAppBackupItem[];
  appCount: number;
  updatedAt: string;
}

const PROFILE_STORAGE_KEY = 'pc_control_ultimate_personal_profile_v1';
const CHAT_HISTORY_STORAGE_KEY = 'pc_control_ultimate_ai_chat_history_v1';

const defaultProfile: UserPersonalProfile = {
  uid: '',
  isConnected: false,
  isGoogleAuthenticated: false,
  displayName: '',
  email: '',
  photoURL: '',
  usageFocus: 'competitive_gaming',
  favoriteGames: 'Counter-Strike 2, VALORANT, Fortnite',
  hardwareNotes: '',
  assistantCustomInstructions:
    'Priorizar estabilidade de frametime (1% Low), menor latência de entrada e ajustes reversíveis.',
  updatedAt: '',
};

interface UserProfileContextValue {
  profile: UserPersonalProfile;
  firebaseUser: User | null;
  isAuthReady: boolean;
  isSigningIn: boolean;
  authError: string | null;
  desktopAuthLaunchUrl: string | null;
  isProfileModalOpen: boolean;
  openProfileModal: () => void;
  closeProfileModal: () => void;
  signInWithGoogle: () => Promise<boolean>;
  completeGoogleAuthWithCode: (encodedCode: string) => Promise<boolean>;
  cancelDesktopGoogleAuth: () => void;
  signOutGoogle: () => Promise<void>;
  saveProfile: (updated: Partial<UserPersonalProfile>) => Promise<void>;
  exportProfileJson: () => void;
  importProfileJson: (jsonText: string) => Promise<boolean>;
  chatHistory: AssistantChatMessage[];
  appendChatMessage: (msg: AssistantChatMessage) => Promise<void>;
  clearChatHistory: (initialGreeting: string, nowLabel: string) => Promise<void>;
  cloudAppBackups: CloudAppBackup[];
  saveAppBackupToCloud: (
    name: string,
    apps: CloudAppBackupItem[]
  ) => Promise<{ success: boolean; error?: string }>;
  deleteAppBackupFromCloud: (backupId: string) => Promise<void>;
}

const UserProfileContext = createContext<UserProfileContextValue | undefined>(undefined);

function clampStr(val: string | undefined | null, maxLen: number, fallback = ''): string {
  const s = (val ?? fallback).trim();
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

export const UserProfileProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [isAuthReady, setIsAuthReady] = useState(false);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [desktopAuthLaunchUrl, setDesktopAuthLaunchUrl] = useState<string | null>(null);
  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false);
  const [cloudAppBackups, setCloudAppBackups] = useState<CloudAppBackup[]>([]);
  const desktopAuthCancelledRef = useRef(false);

  const [profile, setProfile] = useState<UserPersonalProfile>(() => {
    try {
      const saved = localStorage.getItem(PROFILE_STORAGE_KEY);
      if (saved) {
        return { ...defaultProfile, ...JSON.parse(saved) };
      }
    } catch {
      // ignore storage errors
    }
    return defaultProfile;
  });

  const [chatHistory, setChatHistory] = useState<AssistantChatMessage[]>(() => {
    try {
      const saved = localStorage.getItem(CHAT_HISTORY_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed;
        }
      }
    } catch {
      // ignore storage errors
    }
    return [];
  });

  // Persist local fallback copy
  useEffect(() => {
    try {
      localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profile));
    } catch {
      // ignore
    }
  }, [profile]);

  useEffect(() => {
    try {
      if (chatHistory.length > 0) {
        localStorage.setItem(CHAT_HISTORY_STORAGE_KEY, JSON.stringify(chatHistory.slice(-60)));
      }
    } catch {
      // ignore
    }
  }, [chatHistory]);

  // Listen to Firebase Auth state changes
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      setFirebaseUser(user);
      setIsAuthReady(true);

      if (!user) {
        setProfile((prev) => ({
          ...prev,
          uid: '',
          isGoogleAuthenticated: false,
        }));
        return;
      }

      // Ensure user profile document exists in Firestore (/users/{uid})
      const userPath = `users/${user.uid}`;
      const userRef = doc(db, 'users', user.uid);
      try {
        const snap = await getDoc(userRef);
        if (!snap.exists()) {
          const initialDoc = {
            uid: user.uid,
            displayName: clampStr(user.displayName, 120, 'Usuário Google') || 'Usuário Google',
            email: clampStr(user.email, 254, 'usuario@gmail.com') || 'usuario@gmail.com',
            photoURL: clampStr(user.photoURL, 1024, ''),
            usageFocus: profile.usageFocus || 'competitive_gaming',
            favoriteGames: clampStr(
              profile.favoriteGames,
              500,
              'Counter-Strike 2, VALORANT, Fortnite'
            ),
            hardwareNotes: clampStr(profile.hardwareNotes, 600, ''),
            assistantCustomInstructions: clampStr(
              profile.assistantCustomInstructions,
              1000,
              defaultProfile.assistantCustomInstructions
            ),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          await setDoc(userRef, initialDoc);
        }
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, userPath);
      }
    });

    return () => unsubscribe();
  }, []);

  // Real-time Firestore listener for Profile & Assistant Messages when signed in with Google
  useEffect(() => {
    if (!isAuthReady || !firebaseUser) return;

    const uid = firebaseUser.uid;
    const userPath = `users/${uid}`;
    const userRef = doc(db, 'users', uid);

    const unsubProfile = onSnapshot(
      userRef,
      (snap) => {
        if (snap.exists()) {
          const data = snap.data();
          const updatedAtIso =
            data.updatedAt instanceof Timestamp
              ? data.updatedAt.toDate().toISOString()
              : new Date().toISOString();
          setProfile({
            uid,
            isConnected: true,
            isGoogleAuthenticated: true,
            displayName: data.displayName || firebaseUser.displayName || 'Usuário Google',
            email: data.email || firebaseUser.email || '',
            photoURL: data.photoURL ?? firebaseUser.photoURL ?? '',
            usageFocus: (data.usageFocus as PcUsageFocus) || 'competitive_gaming',
            favoriteGames: data.favoriteGames ?? '',
            hardwareNotes: data.hardwareNotes ?? '',
            assistantCustomInstructions: data.assistantCustomInstructions ?? '',
            updatedAt: updatedAtIso,
          });
        }
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, userPath);
      }
    );

    const messagesQuery = query(
      collection(db, 'users', uid, 'assistantMessages'),
      where('userId', '==', uid),
      limit(60)
    );

    const unsubMessages = onSnapshot(
      messagesQuery,
      (snapshot) => {
        if (!snapshot.empty) {
          const loaded = snapshot.docs
            .map((d) => {
              const data = d.data();
              const createdAtMs =
                data.createdAt instanceof Timestamp ? data.createdAt.toMillis() : 0;
              return {
                id: d.id,
                role: (data.role === 'user' ? 'user' : 'assistant') as 'user' | 'assistant',
                text: String(data.text || ''),
                timestamp: String(data.timestampLabel || ''),
                createdAtMs,
              };
            })
            .sort((a, b) => a.createdAtMs - b.createdAtMs)
            .map(({ createdAtMs: _ts, ...msg }) => msg);
          setChatHistory(loaded);
        }
      },
      (error) => {
        console.warn('[UserProfileContext] Assistant chat sync warning:', error);
      }
    );

    const backupsPath = `users/${uid}/appBackups`;
    const backupsQuery = query(
      collection(db, 'users', uid, 'appBackups'),
      where('userId', '==', uid),
      orderBy('updatedAt', 'desc'),
      limit(20)
    );

    const unsubBackups = onSnapshot(
      backupsQuery,
      (snapshot) => {
        const list: CloudAppBackup[] = snapshot.docs.map((d) => {
          const data = d.data();
          const rawApps: string[] = Array.isArray(data.apps) ? data.apps : [];
          const parsedApps: CloudAppBackupItem[] = rawApps
            .map((entry) => {
              const [name = '', wingetId = '', publisher = ''] = String(entry).split('|');
              return { name: name.trim(), wingetId: wingetId.trim(), publisher: publisher.trim() };
            })
            .filter((item) => item.name.length > 0);
          const updatedAtIso =
            data.updatedAt instanceof Timestamp
              ? data.updatedAt.toDate().toISOString()
              : new Date().toISOString();
          return {
            id: d.id,
            name: String(data.name || 'Backup Pós-Formatação'),
            apps: parsedApps,
            appCount: parsedApps.length,
            updatedAt: updatedAtIso,
          };
        });
        setCloudAppBackups(list);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, backupsPath);
      }
    );

    return () => {
      unsubProfile();
      unsubMessages();
      unsubBackups();
    };
  }, [isAuthReady, firebaseUser]);

  const PUBLIC_SHARED_BRIDGE_BASE = 'https://ais-pre-rhttoc5nxfhhjlswhbk4ld-678459138200.us-east1.run.app';
  const DEV_BRIDGE_BASE = 'https://ais-dev-rhttoc5nxfhhjlswhbk4ld-678459138200.us-east1.run.app';

  const resolveActiveCloudBridgeBase = async (): Promise<string> => {
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 2500);
      const res = await fetch(
        `${PUBLIC_SHARED_BRIDGE_BASE}/api/auth/desktop-session/poll?state=ping`,
        { signal: controller.signal }
      );
      window.clearTimeout(timer);
      if (res.ok) {
        return PUBLIC_SHARED_BRIDGE_BASE;
      }
    } catch {
      // ais-pre not published yet; use ais-dev
    }
    return DEV_BRIDGE_BASE;
  };

  const normalizeBridgeLaunchUrl = (rawUrl: string | null | undefined, chosenBase: string): string => {
    if (!rawUrl) {
      return `${chosenBase}/?desktop_auth=1&state=web_relay&port=52194`;
    }
    try {
      const parsed = new URL(rawUrl);
      if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') {
        const stateParam = parsed.searchParams.get('state') || 'web_relay';
        const portParam = parsed.searchParams.get('port') || '52194';
        return `${chosenBase}/?desktop_auth=1&state=${encodeURIComponent(stateParam)}&port=${encodeURIComponent(portParam)}`;
      }
      return rawUrl;
    } catch {
      return rawUrl;
    }
  };

  const completeGoogleAuthWithTokens = async (
    idToken?: string | null,
    accessToken?: string | null
  ): Promise<boolean> => {
    if (!idToken && !accessToken) {
      setAuthError('O código de login não contém um token Google válido.');
      return false;
    }
    try {
      const cred = GoogleAuthProvider.credential(
        idToken || undefined,
        accessToken || undefined
      );
      const signed = await signInWithCredential(auth, cred);
      if (signed.user) {
        desktopAuthCancelledRef.current = true;
        setDesktopAuthLaunchUrl(null);
        setAuthError(null);
        setIsSigningIn(false);
        return true;
      }
      return false;
    } catch (err: any) {
      setAuthError(err?.message || 'Falha ao validar credencial Google no Firebase.');
      return false;
    }
  };

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onMessage = (event: MessageEvent) => {
      const data = event.data;
      if (data && typeof data === 'object' && data.type === 'PCCONTROL_GOOGLE_AUTH_SUCCESS') {
        void completeGoogleAuthWithTokens(data.idToken, data.accessToken);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const completeGoogleAuthWithCode = async (encodedCode: string): Promise<boolean> => {
    const trimmed = encodedCode.trim();
    if (!trimmed) {
      setAuthError('Cole o Código de Login gerado no navegador antes de confirmar.');
      return false;
    }
    try {
      const jsonStr = decodeURIComponent(atob(trimmed));
      const parsed = JSON.parse(jsonStr);
      return await completeGoogleAuthWithTokens(parsed.idToken, parsed.accessToken);
    } catch {
      setAuthError('Código de Login inválido. Use o botão "Copiar Código de Login" na guia do navegador.');
      return false;
    }
  };

  const cancelDesktopGoogleAuth = () => {
    desktopAuthCancelledRef.current = true;
    setDesktopAuthLaunchUrl(null);
    setIsSigningIn(false);
  };

  const pollCloudDesktopSession = async (
    state: string
  ): Promise<{
    status: 'pending' | 'completed' | 'expired';
    idToken?: string | null;
    accessToken?: string | null;
  }> => {
    const origins = [PUBLIC_SHARED_BRIDGE_BASE, DEV_BRIDGE_BASE];
    for (const origin of origins) {
      try {
        const res = await fetch(
          `${origin}/api/auth/desktop-session/poll?state=${encodeURIComponent(state)}`
        );
        if (!res.ok) continue;
        const data = await res.json();
        if (data?.status === 'completed') {
          return {
            status: 'completed',
            idToken: data.idToken || null,
            accessToken: data.accessToken || null,
          };
        }
      } catch {
        // try next origin
      }
    }
    return { status: 'pending' };
  };

  const runDesktopLoopbackFlow = async (): Promise<boolean> => {
    setIsProfileModalOpen(true);
    const chosenBridgeBase = await resolveActiveCloudBridgeBase();
    const startRes = await nativeBridge.startDesktopGoogleAuth(chosenBridgeBase);

    const activeState =
      startRes.success && startRes.state
        ? startRes.state
        : `cloud_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

    const safeLaunchUrl =
      startRes.success && startRes.launchUrl
        ? normalizeBridgeLaunchUrl(startRes.launchUrl, chosenBridgeBase)
        : `${chosenBridgeBase}/?desktop_auth=1&state=${encodeURIComponent(activeState)}&port=52194`;

    setDesktopAuthLaunchUrl(safeLaunchUrl);

    // If startDesktopGoogleAuth didn't already launch the browser via the Windows agent, open a new tab
    if (!startRes.success && typeof window !== 'undefined') {
      try {
        const anchor = document.createElement('a');
        anchor.href = safeLaunchUrl;
        anchor.target = '_blank';
        anchor.rel = 'noopener noreferrer';
        document.body.appendChild(anchor);
        anchor.click();
        document.body.removeChild(anchor);
      } catch {
        // user can click the button in the modal
      }
    }

    for (let attempt = 0; attempt < 120; attempt++) {
      if (desktopAuthCancelledRef.current) return false;
      await new Promise((resolve) => setTimeout(resolve, 1500));
      if (desktopAuthCancelledRef.current) return false;

      // 1. Check Cloud Relay first (works even if Chrome PNA blocks 127.0.0.1 or user is on an older .EXE)
      const cloudPoll = await pollCloudDesktopSession(activeState);
      if (cloudPoll.status === 'completed') {
        return await completeGoogleAuthWithTokens(cloudPoll.idToken, cloudPoll.accessToken);
      }

      // 2. Also check local Windows agent loopback if session was registered there
      if (startRes.success && startRes.state) {
        const poll = await nativeBridge.pollDesktopGoogleAuth(startRes.state);
        if (poll.status === 'expired') {
          setAuthError('A sessão de login pelo navegador expirou. Clique em "Entrar com Google" novamente.');
          return false;
        }
        if (poll.status === 'completed') {
          return await completeGoogleAuthWithTokens(poll.idToken, poll.accessToken);
        }
      }
    }

    setAuthError('Tempo limite excedido aguardando o login no navegador padrão.');
    return false;
  };

  const signInWithGoogle = async (): Promise<boolean> => {
    setIsSigningIn(true);
    setAuthError(null);
    setDesktopAuthLaunchUrl(null);
    desktopAuthCancelledRef.current = false;

    try {
      if (isDesktopApp()) {
        return await runDesktopLoopbackFlow();
      }

      const result = await signInWithPopup(auth, googleProvider);
      if (result.user) {
        return true;
      }
      return false;
    } catch (err: any) {
      const code = String(err?.code || '');
      if (code === 'auth/popup-closed-by-user') {
        setAuthError('Janela de login do Google foi fechada antes de concluir.');
        return false;
      }

      // Automatically transition to the authorized bridge + cloud/local polling flow
      return await runDesktopLoopbackFlow();
    } finally {
      setIsSigningIn(false);
    }
  };

  const signOutGoogle = async (): Promise<void> => {
    setAuthError(null);
    await firebaseSignOut(auth);
    setProfile({
      ...defaultProfile,
      isConnected: false,
      isGoogleAuthenticated: false,
      updatedAt: new Date().toISOString(),
    });
    try {
      localStorage.removeItem(PROFILE_STORAGE_KEY);
    } catch {
      // ignore
    }
  };

  const saveProfile = async (updated: Partial<UserPersonalProfile>): Promise<void> => {
    setAuthError(null);
    const merged: UserPersonalProfile = {
      ...profile,
      ...updated,
      displayName: clampStr(
        updated.displayName ?? profile.displayName,
        120,
        firebaseUser?.displayName || 'Usuário PC Control'
      ) || 'Usuário PC Control',
      email: clampStr(
        updated.email ?? profile.email,
        254,
        firebaseUser?.email || 'usuario@local'
      ) || 'usuario@local',
      photoURL: clampStr(updated.photoURL ?? profile.photoURL, 1024, ''),
      usageFocus: (updated.usageFocus ?? profile.usageFocus ?? 'competitive_gaming') as PcUsageFocus,
      favoriteGames: clampStr(updated.favoriteGames ?? profile.favoriteGames, 500, ''),
      hardwareNotes: clampStr(updated.hardwareNotes ?? profile.hardwareNotes, 600, ''),
      assistantCustomInstructions: clampStr(
        updated.assistantCustomInstructions ?? profile.assistantCustomInstructions,
        1000,
        ''
      ),
      isConnected: true,
      isGoogleAuthenticated: Boolean(firebaseUser),
      updatedAt: new Date().toISOString(),
    };

    setProfile(merged);

    if (firebaseUser) {
      const userPath = `users/${firebaseUser.uid}`;
      const userRef = doc(db, 'users', firebaseUser.uid);
      try {
        await updateDoc(userRef, {
          displayName: merged.displayName,
          email: merged.email,
          photoURL: merged.photoURL,
          usageFocus: merged.usageFocus,
          favoriteGames: merged.favoriteGames,
          hardwareNotes: merged.hardwareNotes,
          assistantCustomInstructions: merged.assistantCustomInstructions,
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, userPath);
      }
    }
  };

  const appendChatMessage = async (msg: AssistantChatMessage): Promise<void> => {
    const localMsg: AssistantChatMessage = {
      ...msg,
      id: msg.id || `local_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    };
    setChatHistory((prev) => [...prev, localMsg]);

    // Never persist transient error bubbles to Firestore and never let sync errors interrupt live chat
    if (firebaseUser && !msg.isError) {
      const msgId = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const msgRef = doc(db, 'users', firebaseUser.uid, 'assistantMessages', msgId);
      try {
        await setDoc(msgRef, {
          userId: firebaseUser.uid,
          role: msg.role,
          text: clampStr(msg.text, 12000, ' '),
          timestampLabel: clampStr(msg.timestamp, 32, 'Agora'),
          createdAt: serverTimestamp(),
        });
      } catch (error) {
        console.warn('[UserProfileContext] Non-blocking chat sync failure:', error);
      }
    }
  };

  const clearChatHistory = async (initialGreeting: string, nowLabel: string): Promise<void> => {
    const reset: AssistantChatMessage[] = [
      {
        role: 'assistant',
        text: initialGreeting,
        timestamp: nowLabel,
      },
    ];
    setChatHistory(reset);
    try {
      localStorage.setItem(CHAT_HISTORY_STORAGE_KEY, JSON.stringify(reset));
    } catch {
      // ignore
    }

    if (firebaseUser) {
      const messagesPath = `users/${firebaseUser.uid}/assistantMessages`;
      try {
        const q = query(
          collection(db, 'users', firebaseUser.uid, 'assistantMessages'),
          where('userId', '==', firebaseUser.uid)
        );
        const snap = await getDocs(q);
        for (const docSnap of snap.docs) {
          await deleteDoc(docSnap.ref);
        }
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, messagesPath);
      }
    }
  };

  const exportProfileJson = () => {
    const payload = {
      schema: 'PCControlUltimate.PersonalProfile.v1',
      exportedAt: new Date().toISOString(),
      profile,
      chatHistory,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `PCControlUltimate-Perfil-${(profile.displayName || 'Usuario').replace(
      /[^a-z0-9_-]/gi,
      '_'
    )}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const importProfileJson = async (jsonText: string): Promise<boolean> => {
    try {
      const parsed = JSON.parse(jsonText);
      const importedProfile = parsed.profile || parsed;
      if (typeof importedProfile !== 'object' || !importedProfile) return false;
      await saveProfile({
        displayName: importedProfile.displayName,
        email: importedProfile.email,
        photoURL: importedProfile.photoURL,
        usageFocus: importedProfile.usageFocus,
        favoriteGames: importedProfile.favoriteGames,
        hardwareNotes: importedProfile.hardwareNotes,
        assistantCustomInstructions: importedProfile.assistantCustomInstructions,
      });
      if (Array.isArray(parsed.chatHistory) && parsed.chatHistory.length > 0) {
        setChatHistory(parsed.chatHistory);
      }
      return true;
    } catch {
      return false;
    }
  };

  const saveAppBackupToCloud = async (
    name: string,
    apps: CloudAppBackupItem[]
  ): Promise<{ success: boolean; error?: string }> => {
    if (!firebaseUser) {
      return { success: false, error: 'Entre com sua Conta Google para salvar o backup na nuvem.' };
    }
    const sanitizedApps = apps
      .slice(0, 200)
      .map((item) => {
        const safeName = clampStr(item.name.replace(/\|/g, ' '), 80, 'App');
        const safeWinget = clampStr((item.wingetId || '').replace(/\|/g, ''), 90, '');
        const safePub = clampStr((item.publisher || '').replace(/\|/g, ' '), 60, '');
        return `${safeName}|${safeWinget}|${safePub}`;
      });
    const backupId = `backup_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const backupPath = `users/${firebaseUser.uid}/appBackups/${backupId}`;
    try {
      await setDoc(doc(db, 'users', firebaseUser.uid, 'appBackups', backupId), {
        userId: firebaseUser.uid,
        name: clampStr(name, 120, 'Backup Pós-Formatação') || 'Backup Pós-Formatação',
        apps: sanitizedApps,
        appCount: sanitizedApps.length,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return { success: true };
    } catch (error: any) {
      handleFirestoreError(error, OperationType.CREATE, backupPath);
      return { success: false, error: error?.message || 'Falha ao salvar backup na nuvem Google.' };
    }
  };

  const deleteAppBackupFromCloud = async (backupId: string): Promise<void> => {
    if (!firebaseUser || !backupId) return;
    const backupPath = `users/${firebaseUser.uid}/appBackups/${backupId}`;
    try {
      await deleteDoc(doc(db, 'users', firebaseUser.uid, 'appBackups', backupId));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, backupPath);
    }
  };

  return (
    <UserProfileContext.Provider
      value={{
        profile,
        firebaseUser,
        isAuthReady,
        isSigningIn,
        authError,
        desktopAuthLaunchUrl,
        isProfileModalOpen,
        openProfileModal: () => setIsProfileModalOpen(true),
        closeProfileModal: () => setIsProfileModalOpen(false),
        signInWithGoogle,
        completeGoogleAuthWithCode,
        cancelDesktopGoogleAuth,
        signOutGoogle,
        saveProfile,
        exportProfileJson,
        importProfileJson,
        chatHistory,
        appendChatMessage,
        clearChatHistory,
        cloudAppBackups,
        saveAppBackupToCloud,
        deleteAppBackupFromCloud,
      }}
    >
      {children}
    </UserProfileContext.Provider>
  );
};

export const useUserProfile = (): UserProfileContextValue => {
  const ctx = useContext(UserProfileContext);
  if (!ctx) {
    throw new Error('useUserProfile must be used inside UserProfileProvider');
  }
  return ctx;
};

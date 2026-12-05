import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import {
  doc,
  onSnapshot,
  runTransaction,
  setDoc,
  updateDoc,
  deleteDoc,
  collection,
  query,
  orderBy,
  limit,
  serverTimestamp,
  Timestamp,
} from 'firebase/firestore';
import { db, OperationType, handleFirestoreError } from '../services/firebase';
import { useUserProfile } from './UserProfileContext';
import { TabId } from '../types';

export const ADMIN_EMAIL = 'paulinho.rle@gmail.com';

export const PRO_TABS = new Set<TabId>([
  'ai-assistant',
  'boost-center',
  'windows-tweaks',
  'performance-lab',
  'benchmarks',
  'game-network-accelerator',
  'gpu-health',
  'network-lab',
  'software-hub',
]);

export type LicenseDurationType = 'lifetime' | 'yearly' | 'monthly' | 'hourly';
export type LicenseKeyStatus = 'available' | 'redeemed' | 'revoked';

export interface LicenseKeyRecord {
  code: string;
  tier: 'pro';
  durationType: LicenseDurationType;
  status: LicenseKeyStatus;
  note: string;
  createdByUid: string;
  createdAtIso: string;
  redeemedByUid: string;
  redeemedByEmail: string;
  redeemedAtMs: number;
}

export interface UserLicenseRecord {
  uid: string;
  email: string;
  plan: 'pro';
  licenseCode: string;
  durationType: LicenseDurationType;
  activatedAtIso: string;
  expiresAtMs: number;
}

interface LicenseContextValue {
  isAdmin: boolean;
  isPro: boolean;
  isLicenseLoading: boolean;
  userLicense: UserLicenseRecord | null;
  planLabel: string;
  isTabLocked: (tabId: TabId) => boolean;
  isActivationModalOpen: boolean;
  openActivationModal: () => void;
  closeActivationModal: () => void;
  redeemLicenseCode: (rawCode: string) => Promise<{ success: boolean; message: string }>;
  generateLicenseKeys: (params: {
    count: number;
    durationType: LicenseDurationType;
    note: string;
  }) => Promise<{ success: boolean; codes: string[]; error?: string }>;
  revokeLicenseKey: (code: string) => Promise<{ success: boolean; error?: string }>;
  deleteAvailableLicenseKey: (code: string) => Promise<{ success: boolean; error?: string }>;
  subscribeAdminLicenseKeys: (
    onUpdate: (keys: LicenseKeyRecord[]) => void,
    onError?: (err: string) => void
  ) => () => void;
}

const LicenseContext = createContext<LicenseContextValue | undefined>(undefined);

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateHighEntropyProCode(): string {
  const randomBytes = new Uint8Array(12);
  crypto.getRandomValues(randomBytes);
  let chars = '';
  for (let i = 0; i < randomBytes.length; i++) {
    chars += CODE_ALPHABET[randomBytes[i] % CODE_ALPHABET.length];
  }
  return `PCC-PRO-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

export function normalizeLicenseCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
}

export function formatLicenseDuration(durationType: LicenseDurationType): string {
  if (durationType === 'lifetime') return 'Vitalício';
  if (durationType === 'yearly') return 'Anual (365 dias)';
  if (durationType === 'monthly') return 'Mensal (30 dias)';
  return 'Acesso temporário (1 hora)';
}

export const LicenseProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { firebaseUser, isAuthReady } = useUserProfile();
  const [userLicense, setUserLicense] = useState<UserLicenseRecord | null>(null);
  const [isLicenseLoading, setIsLicenseLoading] = useState<boolean>(false);
  const [isActivationModalOpen, setIsActivationModalOpen] = useState<boolean>(false);
  const [clockTickMs, setClockTickMs] = useState<number>(() => Date.now());

  const isAdmin = useMemo(() => {
    if (!firebaseUser || !firebaseUser.emailVerified || !firebaseUser.email) return false;
    return firebaseUser.email.trim().toLowerCase() === ADMIN_EMAIL;
  }, [firebaseUser]);

  useEffect(() => {
    if (!isAuthReady) return;
    if (!firebaseUser || !firebaseUser.emailVerified) {
      setUserLicense(null);
      setIsLicenseLoading(false);
      return;
    }

    setIsLicenseLoading(true);
    const licensePath = `userLicenses/${firebaseUser.uid}`;
    const licenseRef = doc(db, 'userLicenses', firebaseUser.uid);

    const unsub = onSnapshot(
      licenseRef,
      (snap) => {
        if (snap.exists()) {
          const data = snap.data();
          const activatedAtIso =
            data.activatedAt instanceof Timestamp
              ? data.activatedAt.toDate().toISOString()
              : new Date().toISOString();
          setUserLicense({
            uid: String(data.uid || firebaseUser.uid),
            email: String(data.email || firebaseUser.email || ''),
            plan: 'pro',
            licenseCode: String(data.licenseCode || ''),
            durationType: (data.durationType as LicenseDurationType) || 'lifetime',
            activatedAtIso,
            expiresAtMs: Number(data.expiresAtMs || 0),
          });
        } else {
          setUserLicense(null);
        }
        setIsLicenseLoading(false);
      },
      (error) => {
        setIsLicenseLoading(false);
        try {
          handleFirestoreError(error, OperationType.GET, licensePath);
        } catch {
          // Logged by handleFirestoreError
        }
      }
    );

    return () => unsub();
  }, [isAuthReady, firebaseUser]);

  useEffect(() => {
    if (!userLicense || userLicense.expiresAtMs <= 0) return;
    const remainingMs = userLicense.expiresAtMs - Date.now();
    if (remainingMs <= 0) {
      setClockTickMs(Date.now());
      return;
    }
    const timeoutId = window.setTimeout(
      () => setClockTickMs(Date.now()),
      Math.min(remainingMs + 500, 60 * 60 * 1000)
    );
    return () => window.clearTimeout(timeoutId);
  }, [userLicense, clockTickMs]);

  const isPro = useMemo(() => {
    if (isAdmin) return true;
    if (!userLicense || userLicense.plan !== 'pro') return false;
    if (userLicense.expiresAtMs === 0) return true;
    return userLicense.expiresAtMs > Math.max(Date.now(), clockTickMs);
  }, [isAdmin, userLicense, clockTickMs]);

  const wasProRef = React.useRef<boolean>(false);
  useEffect(() => {
    if (wasProRef.current && !isPro && !isAdmin) {
      // Automatically revert PRO network DNS/TCP optimizations when license expires or is revoked
      void import('../services/nativeBridge').then(({ nativeBridge }) => {
        if (nativeBridge.getStatus().isConnected) {
          void nativeBridge.applyWindowsDns({ mode: 'dhcp' });
          void nativeBridge.applyGamingTcpOptimization(false);
        }
      });
    }
    wasProRef.current = isPro;
  }, [isPro, isAdmin]);

  const planLabel = useMemo(() => {
    if (isAdmin) return 'PRO (Admin)';
    if (!isPro || !userLicense) return 'Gratuito';
    if (userLicense.durationType === 'lifetime') return 'PRO Vitalício';
    if (userLicense.durationType === 'yearly') return 'PRO Anual';
    if (userLicense.durationType === 'hourly') return 'PRO (1 hora)';
    return 'PRO Mensal';
  }, [isAdmin, isPro, userLicense]);

  const isTabLocked = useCallback(
    (tabId: TabId) => PRO_TABS.has(tabId) && !isPro,
    [isPro]
  );

  const redeemLicenseCode = useCallback(
    async (rawCode: string): Promise<{ success: boolean; message: string }> => {
      if (!firebaseUser || !firebaseUser.email || !firebaseUser.emailVerified) {
        return {
          success: false,
          message: 'Entre com sua Conta Google antes de ativar um código PRO.',
        };
      }

      const code = normalizeLicenseCode(rawCode);
      if (code.length < 8 || code.length > 64) {
        return {
          success: false,
          message: 'Formato de código inválido. Exemplo esperado: PCC-PRO-XXXX-XXXX-XXXX.',
        };
      }

      const keyRef = doc(db, 'licenseKeys', code);
      const userLicenseRef = doc(db, 'userLicenses', firebaseUser.uid);

      try {
        const resultDuration = await runTransaction(db, async (tx) => {
          const keySnap = await tx.get(keyRef);
          if (!keySnap.exists()) {
            throw new Error('CODE_NOT_FOUND');
          }

          const keyData = keySnap.data();
          if (keyData.status === 'redeemed') {
            throw new Error('CODE_ALREADY_REDEEMED');
          }
          if (keyData.status !== 'available') {
            throw new Error('CODE_REVOKED');
          }

          const durationType = (keyData.durationType as LicenseDurationType) || 'lifetime';
          const nowMs = Date.now();
          const expiresAtMs =
            durationType === 'lifetime'
              ? 0
              : durationType === 'yearly'
              ? nowMs + 365 * 24 * 60 * 60 * 1000
              : durationType === 'monthly'
              ? nowMs + 30 * 24 * 60 * 60 * 1000
              : nowMs + 60 * 60 * 1000;

          tx.update(keyRef, {
            status: 'redeemed',
            redeemedByUid: firebaseUser.uid,
            redeemedByEmail: firebaseUser.email,
            redeemedAtMs: nowMs,
          });

          tx.set(userLicenseRef, {
            uid: firebaseUser.uid,
            email: firebaseUser.email,
            plan: 'pro',
            licenseCode: code,
            durationType,
            activatedAt: serverTimestamp(),
            expiresAtMs,
          });

          return durationType;
        });

        return {
          success: true,
          message: `Licença PRO (${formatLicenseDuration(resultDuration)}) ativada e vinculada à sua Conta Google.`,
        };
      } catch (err: any) {
        const msg = String(err?.message || '');
        const codeErr = String(err?.code || '');
        if (msg === 'CODE_NOT_FOUND') {
          return {
            success: false,
            message: 'Código não encontrado. Confira se digitou exatamente como recebido.',
          };
        }
        if (msg === 'CODE_ALREADY_REDEEMED') {
          return {
            success: false,
            message: 'Este código já foi ativado anteriormente.',
          };
        }
        if (msg === 'CODE_REVOKED') {
          return {
            success: false,
            message: 'Este código foi revogado pelo administrador.',
          };
        }
        if (codeErr === 'permission-denied' || msg.toLowerCase().includes('permission')) {
          return {
            success: false,
            message: 'Código inválido, já utilizado por outra conta ou revogado.',
          };
        }
        return {
          success: false,
          message: 'Não foi possível validar o código agora. Verifique sua conexão e tente novamente.',
        };
      }
    },
    [firebaseUser]
  );

  const generateLicenseKeys = useCallback(
    async (params: {
      count: number;
      durationType: LicenseDurationType;
      note: string;
    }): Promise<{ success: boolean; codes: string[]; error?: string }> => {
      if (!isAdmin || !firebaseUser) {
        return { success: false, codes: [], error: 'Acesso restrito ao administrador.' };
      }

      const safeCount = Math.max(1, Math.min(25, Math.floor(params.count || 1)));
      const safeNote = (params.note || '').trim().slice(0, 200);
      const createdCodes: string[] = [];

      try {
        for (let i = 0; i < safeCount; i++) {
          const code = generateHighEntropyProCode();
          const keyPath = `licenseKeys/${code}`;
          try {
            await setDoc(doc(db, 'licenseKeys', code), {
              code,
              tier: 'pro',
              durationType: params.durationType,
              status: 'available',
              note: safeNote,
              createdByUid: firebaseUser.uid,
              createdAt: serverTimestamp(),
              redeemedByUid: '',
              redeemedByEmail: '',
              redeemedAtMs: 0,
            });
            createdCodes.push(code);
          } catch (error) {
            handleFirestoreError(error, OperationType.CREATE, keyPath);
          }
        }
        return { success: true, codes: createdCodes };
      } catch (err: any) {
        return {
          success: false,
          codes: createdCodes,
          error: err?.message || 'Falha ao gerar códigos de licença no Firestore.',
        };
      }
    },
    [isAdmin, firebaseUser]
  );

  const revokeLicenseKey = useCallback(
    async (code: string): Promise<{ success: boolean; error?: string }> => {
      if (!isAdmin) return { success: false, error: 'Acesso restrito ao administrador.' };
      const normalized = normalizeLicenseCode(code);
      const keyPath = `licenseKeys/${normalized}`;
      try {
        await runTransaction(db, async (tx) => {
          const keyRef = doc(db, 'licenseKeys', normalized);
          const snap = await tx.get(keyRef);
          if (!snap.exists()) return;
          const data = snap.data();
          const redeemedUid = String(data.redeemedByUid || '');
          tx.update(keyRef, { status: 'revoked' });
          if (redeemedUid) {
            tx.delete(doc(db, 'userLicenses', redeemedUid));
          }
        });
        return { success: true };
      } catch (error: any) {
        try {
          handleFirestoreError(error, OperationType.UPDATE, keyPath);
        } catch {
          // logged
        }
        return { success: false, error: error?.message || 'Falha ao revogar código.' };
      }
    },
    [isAdmin]
  );

  const deleteAvailableLicenseKey = useCallback(
    async (code: string): Promise<{ success: boolean; error?: string }> => {
      if (!isAdmin) return { success: false, error: 'Acesso restrito ao administrador.' };
      const normalized = normalizeLicenseCode(code);
      const keyPath = `licenseKeys/${normalized}`;
      try {
        await deleteDoc(doc(db, 'licenseKeys', normalized));
        return { success: true };
      } catch (error: any) {
        try {
          handleFirestoreError(error, OperationType.DELETE, keyPath);
        } catch {
          // logged
        }
        return { success: false, error: error?.message || 'Falha ao excluir código.' };
      }
    },
    [isAdmin]
  );

  const subscribeAdminLicenseKeys = useCallback(
    (onUpdate: (keys: LicenseKeyRecord[]) => void, onError?: (err: string) => void) => {
      if (!isAdmin) {
        onUpdate([]);
        return () => {};
      }

      const q = query(collection(db, 'licenseKeys'), orderBy('createdAt', 'desc'), limit(200));
      return onSnapshot(
        q,
        (snapshot) => {
          const rows: LicenseKeyRecord[] = snapshot.docs.map((d) => {
            const data = d.data();
            const createdAtIso =
              data.createdAt instanceof Timestamp
                ? data.createdAt.toDate().toISOString()
                : new Date().toISOString();
            return {
              code: String(data.code || d.id),
              tier: 'pro',
              durationType: (data.durationType as LicenseDurationType) || 'lifetime',
              status: (data.status as LicenseKeyStatus) || 'available',
              note: String(data.note || ''),
              createdByUid: String(data.createdByUid || ''),
              createdAtIso,
              redeemedByUid: String(data.redeemedByUid || ''),
              redeemedByEmail: String(data.redeemedByEmail || ''),
              redeemedAtMs: Number(data.redeemedAtMs || 0),
            };
          });
          onUpdate(rows);
        },
        (error) => {
          onError?.(error?.message || 'Erro ao carregar licenças.');
          try {
            handleFirestoreError(error, OperationType.LIST, 'licenseKeys');
          } catch {
            // logged
          }
        }
      );
    },
    [isAdmin]
  );

  return (
    <LicenseContext.Provider
      value={{
        isAdmin,
        isPro,
        isLicenseLoading,
        userLicense,
        planLabel,
        isTabLocked,
        isActivationModalOpen,
        openActivationModal: () => setIsActivationModalOpen(true),
        closeActivationModal: () => setIsActivationModalOpen(false),
        redeemLicenseCode,
        generateLicenseKeys,
        revokeLicenseKey,
        deleteAvailableLicenseKey,
        subscribeAdminLicenseKeys,
      }}
    >
      {children}
    </LicenseContext.Provider>
  );
};

export const useLicense = (): LicenseContextValue => {
  const ctx = useContext(LicenseContext);
  if (!ctx) {
    throw new Error('useLicense must be used inside LicenseProvider');
  }
  return ctx;
};

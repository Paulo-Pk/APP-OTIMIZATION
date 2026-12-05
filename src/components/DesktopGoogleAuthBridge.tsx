import React, { useState, useEffect } from 'react';
import { GoogleAuthProvider, signInWithPopup } from 'firebase/auth';
import { ShieldCheck, CheckCircle2, AlertCircle, Cpu, Copy, ExternalLink } from 'lucide-react';
import { auth, googleProvider } from '../services/firebase';

const AUTHORIZED_BRIDGE_ORIGIN = 'https://ais-pre-rhttoc5nxfhhjlswhbk4ld-678459138200.us-east1.run.app';
const FALLBACK_DEV_ORIGIN = 'https://ais-dev-rhttoc5nxfhhjlswhbk4ld-678459138200.us-east1.run.app';

interface DesktopGoogleAuthBridgeProps {
  stateToken: string;
  agentPort: number;
}

export const DesktopGoogleAuthBridge: React.FC<DesktopGoogleAuthBridgeProps> = ({
  stateToken,
  agentPort,
}) => {
  const [status, setStatus] = useState<'idle' | 'signing_in' | 'sending' | 'done' | 'code_ready' | 'error'>('idle');
  const [message, setMessage] = useState<string>(
    'Clique no botão abaixo para autenticar sua Conta Google e sincronizar com o PC Control Ultimate.'
  );
  const [signedEmail, setSignedEmail] = useState<string | null>(null);
  const [manualAuthCode, setManualAuthCode] = useState<string | null>(null);
  const [directCallbackUrl, setDirectCallbackUrl] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);

  const safePort = Number.isInteger(agentPort) && agentPort >= 1024 && agentPort <= 65535 ? agentPort : 52194;

  // Firebase Auth on AI Studio's managed project only authorizes the Cloud Run domains (ais-pre and ais-dev),
  // not localhost/127.0.0.1. Probe ais-pre first (public for all users once shared in AI Studio);
  // if ais-pre returns 404 (not published yet), fall back to ais-dev so the owner never gets 404 or unauthorized-domain.
  const redirectFromUntrustedOrigin = async () => {
    if (typeof window === 'undefined') return;
    const host = window.location.hostname.toLowerCase();
    const isAuthorizedCloudHost =
      host.endsWith('.run.app') || host.endsWith('.firebaseapp.com') || host.endsWith('.web.app');
    if (isAuthorizedCloudHost) return;

    setMessage('Conectando ao domínio autorizado pelo Firebase Auth...');
    const targetQuery = `?desktop_auth=1&state=${encodeURIComponent(stateToken)}&port=${safePort}`;

    try {
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 2500);
      const res = await fetch(
        `${AUTHORIZED_BRIDGE_ORIGIN}/api/auth/desktop-session/poll?state=ping`,
        { signal: controller.signal }
      );
      window.clearTimeout(timeoutId);
      if (res.ok) {
        window.location.replace(`${AUTHORIZED_BRIDGE_ORIGIN}/${targetQuery}`);
        return;
      }
    } catch {
      // ais-pre is not published yet or unreachable; fall back to ais-dev
    }

    window.location.replace(`${FALLBACK_DEV_ORIGIN}/${targetQuery}`);
  };

  useEffect(() => {
    void redirectFromUntrustedOrigin();
  }, [stateToken, safePort]);

  const handleAuthenticate = async () => {
    setStatus('signing_in');
    setMessage('Abrindo seleção de Conta Google...');
    setCopiedCode(false);

    try {
      googleProvider.setCustomParameters({ prompt: 'select_account' });
      const result = await signInWithPopup(auth, googleProvider);
      const credential = GoogleAuthProvider.credentialFromResult(result);
      const idToken = credential?.idToken || null;
      const accessToken = credential?.accessToken || null;
      const user = result.user;

      if (!idToken && !accessToken) {
        throw new Error('O Google não retornou as credenciais OAuth esperadas.');
      }

      const payload = {
        state: stateToken,
        idToken,
        accessToken,
        email: user.email || '',
        displayName: user.displayName || '',
        photoURL: user.photoURL || '',
      };

      const encodedManualCode = btoa(
        encodeURIComponent(
          JSON.stringify({
            idToken,
            accessToken,
            email: payload.email,
            displayName: payload.displayName,
            photoURL: payload.photoURL,
          })
        )
      );
      setManualAuthCode(encodedManualCode);

      const callbackParams = new URLSearchParams();
      callbackParams.set('state', stateToken);
      if (idToken) callbackParams.set('idToken', idToken);
      if (accessToken) callbackParams.set('accessToken', accessToken);
      if (payload.email) callbackParams.set('email', payload.email);
      if (payload.displayName) callbackParams.set('displayName', payload.displayName);
      if (payload.photoURL) callbackParams.set('photoURL', payload.photoURL);
      const loopbackCallbackUrl = `http://127.0.0.1:${safePort}/api/auth/google/callback?${callbackParams.toString()}`;
      setDirectCallbackUrl(loopbackCallbackUrl);

      setSignedEmail(user.email || user.displayName || 'Conta Google');
      setStatus('sending');
      setMessage('Enviando confirmação segura para o PC Control Ultimate...');

      // 1. If opened via window.open from the Web Preview iframe, postMessage back immediately
      let deliveredToOpener = false;
      try {
        if (typeof window !== 'undefined' && window.opener && window.opener !== window) {
          window.opener.postMessage(
            {
              type: 'PCCONTROL_GOOGLE_AUTH_SUCCESS',
              idToken,
              accessToken,
              email: payload.email,
              displayName: payload.displayName,
              photoURL: payload.photoURL,
            },
            '*'
          );
          deliveredToOpener = true;
        }
      } catch {
        // ignore cross-origin opener errors
      }

      if (stateToken === 'web_relay' && deliveredToOpener) {
        setStatus('done');
        setMessage('Login concluído e enviado para a janela principal! Você já pode fechar esta guia.');
        return;
      }

      // 2. Deliver to same-origin Cloud Relay first (immune to browser Private Network Access / Firewall blocks)
      let deliveredToCloudRelay = false;
      const cloudRelayCandidates = Array.from(
        new Set([
          '/api/auth/desktop-session/complete',
          `${AUTHORIZED_BRIDGE_ORIGIN}/api/auth/desktop-session/complete`,
          `${FALLBACK_DEV_ORIGIN}/api/auth/desktop-session/complete`,
        ])
      );
      for (const relayUrl of cloudRelayCandidates) {
        try {
          const relayRes = await fetch(relayUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          const relayData = await relayRes.json().catch(() => ({}));
          if (relayRes.ok && relayData.success === true) {
            deliveredToCloudRelay = true;
            break;
          }
        } catch {
          // try next relay candidate
        }
      }

      // 3. Also try posting to the local Windows agent across candidate loopback URLs
      const candidateUrls = Array.from(
        new Set([
          `http://127.0.0.1:${safePort}/api/auth/google/complete`,
          `http://localhost:${safePort}/api/auth/google/complete`,
          'http://127.0.0.1:52194/api/auth/google/complete',
          'http://localhost:52194/api/auth/google/complete',
        ])
      );

      let deliveredToLocalAgent = false;
      for (const url of candidateUrls) {
        try {
          const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          const data = await response.json().catch(() => ({}));
          if (response.ok && data.success === true) {
            deliveredToLocalAgent = true;
            break;
          }
        } catch {
          // Try next loopback candidate
        }
      }

      if (deliveredToCloudRelay || deliveredToLocalAgent || deliveredToOpener) {
        setStatus('done');
        setMessage('Login concluído e sincronizado automaticamente com o PC Control Ultimate! Você já pode voltar para o aplicativo.');
      } else {
        setStatus('code_ready');
        setMessage(
          'Sua Conta Google foi autenticada! Clique em "Copiar Código de Login" abaixo e cole no PC Control Ultimate para concluir.'
        );
      }
    } catch (err: any) {
      const code = err?.code || '';
      if (code === 'auth/unauthorized-domain') {
        void redirectFromUntrustedOrigin();
        return;
      }

      setStatus('error');
      if (code === 'auth/popup-closed-by-user') {
        setMessage('A janela do Google foi fechada antes de finalizar o login. Clique novamente para tentar outra vez.');
      } else if (code === 'auth/popup-blocked') {
        setMessage('O navegador bloqueou o pop-up do Google. Permita pop-ups para este site e clique novamente.');
      } else {
        setMessage(
          err?.message ||
            'Não foi possível concluir o login Google. Tente novamente ou use o Código de Login Manual.'
        );
      }
    }
  };

  const handleCopyManualCode = () => {
    if (!manualAuthCode) return;
    void navigator.clipboard?.writeText(manualAuthCode);
    setCopiedCode(true);
  };

  return (
    <div className="min-h-screen bg-[#08090e] text-slate-100 flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl bg-[#0f121b] border border-purple-500/40 shadow-2xl shadow-purple-950/50 overflow-hidden">
        <div className="p-5 bg-gradient-to-r from-[#171228] via-[#1a1430] to-[#0f111a] border-b border-purple-900/40 flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-purple-600 to-indigo-700 flex items-center justify-center text-white border border-purple-400/40 shadow-lg shadow-purple-600/30">
            <Cpu className="w-5 h-5" />
          </div>
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-purple-400">
              PC Control Ultimate v2.5 • Feito por Paulo_PK
            </div>
            <h1 className="text-base font-black text-white">
              Autenticação Segura da Conta Google
            </h1>
          </div>
        </div>

        <div className="p-6 space-y-4 text-xs">
          <div className="p-3.5 rounded-xl bg-[#0a0c13] border border-purple-900/40 space-y-1.5">
            <div className="font-bold text-white flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-purple-400" />
              <span>Ponte OAuth Oficial para Aplicativo Windows</span>
            </div>
            <p className="text-[11px] text-slate-400 leading-relaxed">
              {message}
            </p>
          </div>

          {status === 'done' && (
            <div className="p-4 rounded-xl bg-[#101c18] border border-emerald-500/50 text-emerald-200 space-y-2">
              <div className="flex items-center gap-2 font-bold text-emerald-300">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>Autenticado como {signedEmail}</span>
              </div>
              <p className="text-[11px] text-emerald-100/80 leading-relaxed">
                Seu perfil pessoal e histórico do Intelligent Assistant já estão ativos no aplicativo desktop.
              </p>
            </div>
          )}

          {(status === 'code_ready' || (status === 'done' && manualAuthCode)) && manualAuthCode && (
            <div className="p-4 rounded-xl bg-[#13182b] border border-purple-500/40 text-purple-100 space-y-2.5">
              <div className="font-bold text-purple-300 flex items-center justify-between">
                <span>Código de Sincronização ({signedEmail})</span>
                {copiedCode && (
                  <span className="text-[10px] font-mono text-emerald-300 bg-emerald-950/80 px-2 py-0.5 rounded border border-emerald-500/40">
                    Copiado!
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-300 leading-relaxed">
                Caso o aplicativo ainda esteja aguardando, copie o código abaixo e cole no campo{' '}
                <strong>"Colar Código de Login"</strong> dentro do PC Control Ultimate:
              </p>
              <div className="flex flex-col sm:flex-row gap-2">
                <button
                  type="button"
                  onClick={handleCopyManualCode}
                  className="flex-1 py-2 px-3 rounded-lg bg-purple-600 hover:bg-purple-500 text-white font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer shadow-md"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>{copiedCode ? 'Código Copiado!' : 'Copiar Código de Login'}</span>
                </button>
                {directCallbackUrl && stateToken !== 'web_relay' && (
                  <a
                    href={directCallbackUrl}
                    className="py-2 px-3 rounded-lg bg-[#1c2237] hover:bg-[#252d47] border border-purple-400/30 text-purple-200 font-semibold text-xs flex items-center justify-center gap-1.5"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Enviar Direto ao App</span>
                  </a>
                )}
              </div>
            </div>
          )}

          {status === 'error' && (
            <div className="p-3.5 rounded-xl bg-[#1e1115] border border-rose-500/50 text-rose-200 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{message}</span>
            </div>
          )}

          {status !== 'done' && status !== 'code_ready' && (
            <button
              type="button"
              onClick={handleAuthenticate}
              disabled={status === 'signing_in' || status === 'sending'}
              className="w-full py-2.5 px-4 rounded-xl bg-white hover:bg-slate-100 text-slate-900 font-bold text-xs flex items-center justify-center gap-2.5 cursor-pointer shadow-lg disabled:opacity-60"
            >
              <svg className="w-4 h-4" viewBox="0 0 48 48">
                <path
                  fill="#EA4335"
                  d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                />
                <path
                  fill="#4285F4"
                  d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                />
                <path
                  fill="#FBBC05"
                  d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                />
                <path
                  fill="#34A853"
                  d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                />
              </svg>
              <span>
                {status === 'signing_in'
                  ? 'Aguardando Google...'
                  : status === 'sending'
                  ? 'Sincronizando com o App...'
                  : 'Autenticar com Google'}
              </span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

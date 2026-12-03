import React, { useState } from 'react';
import { GoogleAuthProvider, signInWithPopup } from 'firebase/auth';
import { Zap, ShieldCheck, CheckCircle2, AlertCircle, Loader2, LogIn } from 'lucide-react';
import { auth, googleProvider } from '../services/firebase';

interface DesktopGoogleAuthBridgeProps {
  stateToken: string;
  agentPort: number;
}

export const DesktopGoogleAuthBridge: React.FC<DesktopGoogleAuthBridgeProps> = ({
  stateToken,
  agentPort,
}) => {
  const [status, setStatus] = useState<'idle' | 'signing_in' | 'sending' | 'done' | 'error'>('idle');
  const [message, setMessage] = useState<string>(
    'Clique no botão abaixo para autenticar sua Conta Google e retornar automaticamente ao PC Control Ultimate no Windows.'
  );
  const [signedEmail, setSignedEmail] = useState<string | null>(null);

  const handleAuthenticate = async () => {
    setStatus('signing_in');
    setMessage('Abrindo seleção de Conta Google...');
    try {
      const result = await signInWithPopup(auth, googleProvider);
      const credential = GoogleAuthProvider.credentialFromResult(result);
      const idToken = credential?.idToken || null;
      const accessToken = credential?.accessToken || null;
      const user = result.user;

      if (!idToken && !accessToken) {
        throw new Error('O Google não retornou as credenciais OAuth esperadas.');
      }

      setSignedEmail(user.email || user.displayName || 'Conta Google');
      setStatus('sending');
      setMessage('Enviando confirmação segura para o PC Control Ultimate instalado...');

      const safePort = Number.isInteger(agentPort) && agentPort >= 1024 && agentPort <= 65535 ? agentPort : 52194;
      const isSameOriginLoopback =
        typeof window !== 'undefined' &&
        (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') &&
        Number(window.location.port || (window.location.protocol === 'https:' ? '443' : '80')) === safePort;
      const callbackUrl = isSameOriginLoopback
        ? `${window.location.origin}/api/auth/google/complete`
        : `http://127.0.0.1:${safePort}/api/auth/google/complete`;

      const response = await fetch(callbackUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          state: stateToken,
          idToken,
          accessToken,
          email: user.email || '',
          displayName: user.displayName || '',
          photoURL: user.photoURL || '',
        }),
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.success !== true) {
        throw new Error(
          data.error === 'INVALID_OR_EXPIRED_OAUTH_STATE'
            ? 'Sessão de login expirada (mais de 5 minutos). Clique novamente em "Entrar com Google" dentro do aplicativo Windows.'
            : data.message || `O aplicativo local respondeu HTTP ${response.status}.`
        );
      }

      setStatus('done');
      setMessage('Login concluído e sincronizado! Você já pode fechar esta aba e voltar para o PC Control Ultimate.');
    } catch (err: any) {
      setStatus('error');
      const code = err?.code || '';
      if (code === 'auth/popup-closed-by-user') {
        setMessage('A janela do Google foi fechada antes de finalizar o login. Clique novamente para tentar outra vez.');
      } else if (code === 'auth/popup-blocked') {
        setMessage('O navegador bloqueou o pop-up do Google. Permita pop-ups para localhost e clique novamente.');
      } else if (code === 'auth/unauthorized-domain') {
        setMessage('Este domínio não está autorizado no Firebase Auth. Use http://localhost para concluir o login.');
      } else {
        setMessage(
          err?.message ||
            'Não foi possível enviar o login ao aplicativo Windows. Confirme se o PC Control Ultimate está aberto neste PC.'
        );
      }
    }
  };

  return (
    <div className="min-h-screen bg-[#07090e] text-slate-100 flex items-center justify-center p-6 font-sans">
      <div className="w-full max-w-md rounded-2xl bg-[#0f121b] border border-purple-500/40 shadow-2xl shadow-purple-950/40 p-6 space-y-5">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-purple-600 via-indigo-600 to-violet-800 flex items-center justify-center shadow-lg shadow-purple-600/30 border border-purple-400/30">
            <Zap className="w-5 h-5 text-white" />
          </div>
          <div>
            <div className="font-black text-base tracking-wider text-white">
              PC CONTROL <span className="text-purple-400">ULTIMATE</span>
            </div>
            <div className="text-[11px] text-slate-400">
              Autenticação Segura para Aplicativo Windows
            </div>
          </div>
        </div>

        <div className="p-4 rounded-xl bg-[#0a0c13] border border-slate-800 space-y-2 text-xs leading-relaxed text-slate-300">
          <div className="flex items-center gap-2 font-bold text-purple-300">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>Retorno automático criptografado via Loopback (127.0.0.1)</span>
          </div>
          <p>{message}</p>
          {signedEmail && (
            <div className="pt-1 font-mono text-emerald-300">Conta: {signedEmail}</div>
          )}
        </div>

        {status === 'done' ? (
          <div className="p-4 rounded-xl bg-emerald-950/40 border border-emerald-500/40 flex items-center gap-3 text-emerald-200 text-xs font-semibold">
            <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
            <span>Tudo pronto! Volte para a janela do PC Control Ultimate no Windows.</span>
          </div>
        ) : (
          <div className="space-y-3">
            {status === 'error' && (
              <div className="p-3 rounded-lg bg-rose-950/40 border border-rose-500/40 flex items-start gap-2 text-rose-200 text-xs">
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <span>{message}</span>
              </div>
            )}

            <button
              onClick={handleAuthenticate}
              disabled={status === 'signing_in' || status === 'sending'}
              className="w-full flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-gradient-to-r from-purple-600 to-violet-600 hover:from-purple-500 hover:to-violet-500 disabled:opacity-60 text-white text-xs font-bold uppercase tracking-wider shadow-lg shadow-purple-600/30 transition-all cursor-pointer border border-purple-400/40"
            >
              {status === 'signing_in' || status === 'sending' ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{status === 'sending' ? 'Retornando ao App...' : 'Conectando com Google...'}</span>
                </>
              ) : (
                <>
                  <LogIn className="w-4 h-4" />
                  <span>Entrar com minha Conta Google</span>
                </>
              )}
            </button>
          </div>
        )}

        <div className="pt-3 border-t border-slate-800/80 text-center text-[10px] text-slate-500">
          feito por <span className="font-bold text-purple-300">PAULO_PK</span> · Token de uso único (expira em 5 min)
        </div>
      </div>
    </div>
  );
};

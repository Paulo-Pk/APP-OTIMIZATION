import React, { useState } from 'react';
import { X, KeyRound, CheckCircle2, AlertCircle, ShieldCheck, Crown, LogIn } from 'lucide-react';
import { useLicense, formatLicenseDuration } from '../../contexts/LicenseContext';
import { useUserProfile } from '../../contexts/UserProfileContext';

export const LicenseActivationModal: React.FC = () => {
  const {
    isActivationModalOpen,
    closeActivationModal,
    isPro,
    isAdmin,
    userLicense,
    planLabel,
    redeemLicenseCode,
  } = useLicense();
  const { firebaseUser, signInWithGoogle, isSigningIn } = useUserProfile();

  const [codeInput, setCodeInput] = useState('');
  const [isRedeeming, setIsRedeeming] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  if (!isActivationModalOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!codeInput.trim() || isRedeeming) return;
    setIsRedeeming(true);
    setFeedback(null);
    const res = await redeemLicenseCode(codeInput);
    setIsRedeeming(false);
    setFeedback({ type: res.success ? 'success' : 'error', text: res.message });
    if (res.success) {
      setCodeInput('');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
      <div className="w-full max-w-md bg-[#0f121b] border border-purple-500/40 rounded-xl p-6 shadow-2xl space-y-5">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-4">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-purple-600/20 border border-purple-500/40 flex items-center justify-center text-purple-300">
              <Crown className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-black text-white">Licença PC Control Ultimate PRO</h2>
              <p className="text-xs text-slate-400">
                Plano atual:{' '}
                <span className={isPro ? 'text-emerald-400 font-bold' : 'text-slate-300 font-semibold'}>
                  {planLabel}
                </span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={closeActivationModal}
            className="text-slate-400 hover:text-white cursor-pointer p-1"
            aria-label="Fechar modal de licença"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Active License Summary */}
        {isPro && (
          <div className="p-3.5 rounded-lg bg-emerald-950/30 border border-emerald-500/40 space-y-1.5 text-xs">
            <div className="flex items-center gap-2 text-emerald-300 font-bold">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{isAdmin ? 'Acesso PRO Vitalício (Conta Administrador)' : 'Licença PRO Ativa'}</span>
            </div>
            {userLicense && (
              <div className="text-slate-300 space-y-0.5 font-mono tabular-nums text-[11px] pl-6">
                <div>Código: {userLicense.licenseCode}</div>
                <div>Modalidade: {formatLicenseDuration(userLicense.durationType)}</div>
                {userLicense.expiresAtMs > 0 && (
                  <div>
                    Válida até:{' '}
                    {new Date(userLicense.expiresAtMs).toLocaleString('pt-BR', {
                      day: '2-digit',
                      month: '2-digit',
                      year: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Google Account Sign-In Required Notice */}
        {!firebaseUser ? (
          <div className="space-y-4">
            <div className="p-4 rounded-lg bg-[#0a0c13] border border-slate-800 space-y-2 text-xs text-slate-300 leading-relaxed">
              <div className="flex items-center gap-2 text-purple-300 font-bold">
                <ShieldCheck className="w-4 h-4 shrink-0" />
                <span>Sua licença fica salva na sua Conta Google</span>
              </div>
              <p>
                Para ativar um código PRO pago, entre primeiro com sua Conta Google. Assim, sua licença continua ativa mesmo se você formatar o Windows ou trocar de PC.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void signInWithGoogle()}
              disabled={isSigningIn}
              className="w-full py-2.5 px-4 rounded-lg bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white text-xs font-bold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <LogIn className="w-4 h-4" />
              <span>{isSigningIn ? 'Conectando Conta Google...' : 'Entrar com Conta Google'}</span>
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-300 block">
                Código de Ativação PRO
              </label>
              <div className="relative">
                <KeyRound className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={codeInput}
                  onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
                  placeholder="PCC-PRO-XXXX-XXXX-XXXX"
                  disabled={isRedeeming}
                  className="w-full pl-9 pr-3 py-2.5 rounded-lg bg-[#0a0c13] border border-slate-700 focus:border-purple-500 text-white font-mono tabular-nums tracking-wider text-xs outline-none uppercase"
                />
              </div>
              <p className="text-[11px] text-slate-400">
                Vinculado à conta: <span className="text-slate-200 font-mono">{firebaseUser.email}</span>
              </p>
            </div>

            {feedback && (
              <div
                className={`p-3 rounded-lg border text-xs flex items-start gap-2 ${
                  feedback.type === 'success'
                    ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-200'
                    : 'bg-rose-950/40 border-rose-500/40 text-rose-200'
                }`}
              >
                {feedback.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                )}
                <span>{feedback.text}</span>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={closeActivationModal}
                className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold cursor-pointer"
              >
                Fechar
              </button>
              <button
                type="submit"
                disabled={isRedeeming || !codeInput.trim()}
                className="px-4 py-2 rounded-lg bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {isRedeeming ? 'Validando código...' : 'Ativar Licença PRO'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};

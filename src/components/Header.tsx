import React, { useState, useEffect } from 'react';
import {
  Zap,
  Download,
  ShieldCheck,
  AlertTriangle,
  Globe,
  RefreshCw,
  User,
  Crown,
} from 'lucide-react';
import { TabId } from '../types';
import { useI18n } from '../i18n';
import { nativeBridge, NativeAgentStatus, isDesktopApp } from '../services/nativeBridge';
import { useUserProfile } from '../contexts/UserProfileContext';
import { useLicense } from '../contexts/LicenseContext';
import { DownloadAppModal } from './modals/DownloadAppModal';

interface HeaderProps {
  currentTab: TabId;
  onNavigate: (tab: TabId) => void;
  onOpenBoostModal: () => void;
  isSimulatedMode: boolean;
  onDownloadSolution: () => void;
  overallScore: number;
  onNotify?: (notice: { type: 'error' | 'success' | 'warning'; title?: string; message: string }) => void;
}

export const Header: React.FC<HeaderProps> = ({
  onNavigate,
  onOpenBoostModal,
  isSimulatedMode,
  onDownloadSolution,
  overallScore,
  onNotify,
}) => {
  const { language, setLanguage, t } = useI18n();
  const { profile, openProfileModal } = useUserProfile();
  const { isPro, planLabel, openActivationModal } = useLicense();
  const [agentStatus, setAgentStatus] = useState<NativeAgentStatus>(nativeBridge.getStatus());
  const [isCheckingAgent, setIsCheckingAgent] = useState<boolean>(false);
  const [isDownloadModalOpen, setIsDownloadModalOpen] = useState<boolean>(false);
  const desktopMode = isDesktopApp();

  useEffect(() => {
    return nativeBridge.subscribe((status) => {
      setAgentStatus(status);
    });
  }, []);

  const handleRetryAgent = async () => {
    setIsCheckingAgent(true);
    await nativeBridge.checkConnection();
    setIsCheckingAgent(false);
  };

  const toggleLanguage = () => {
    setLanguage(language === 'pt-BR' ? 'en-US' : 'pt-BR');
  };

  return (
    <header className="h-14 bg-[#0d0f17] border-b border-purple-900/30 px-4 flex items-center justify-between select-none shrink-0 z-20">
      {/* Brand & Identity */}
      <div className="flex items-center gap-3">
        <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-purple-600 via-indigo-600 to-violet-800 flex items-center justify-center shadow-lg shadow-purple-600/30 border border-purple-400/30">
          <Zap className="w-4 h-4 text-white" />
        </div>
        <div>
          <div className="flex items-center gap-2">
            <span className="font-black text-sm tracking-wider text-white">
              {t.common.appName}
            </span>
            <span className="font-bold text-xs tracking-widest text-purple-400 uppercase">
              {t.common.appSubtitle}
            </span>
            <span className="text-[10px] text-slate-400 font-mono">
              {t.common.version}
            </span>
          </div>
        </div>
      </div>

      {/* Center Notice: Environment & Native Windows Agent State */}
      <div className="hidden lg:flex items-center gap-2 bg-[#131622] px-3 py-1 rounded-md border border-slate-800 text-xs">
        {agentStatus.isConnected ? (
          <div className="flex items-center gap-2 text-emerald-300">
            <span className="w-2 h-2 rounded-full bg-emerald-400" />
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span className="font-semibold">Windows Conectado</span>
            <span className="text-[10px] text-slate-400 font-mono">
              {agentStatus.isElevated ? 'Admin' : 'Padrão'}
              {agentStatus.isPortable ? ' · Portátil' : ''}
            </span>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span className="text-slate-300">{t.common.demoModeNotice}</span>
            <span className="text-slate-600 font-mono text-[11px]">·</span>
            <button
              onClick={handleRetryAgent}
              disabled={isCheckingAgent}
              className="text-purple-400 hover:text-purple-300 underline font-medium cursor-pointer flex items-center gap-1"
              title="Testar conexão com o serviço Windows nativo em localhost:52194"
            >
              <RefreshCw className={`w-3 h-3 ${isCheckingAgent ? 'animate-spin' : ''}`} />
              <span>{t.common.connectAgent}</span>
            </button>
          </div>
        )}
      </div>

      {/* Right Controls & Actions */}
      <div className="flex items-center gap-3">
        {/* PRO License Status / Activation Button */}
        <button
          type="button"
          onClick={openActivationModal}
          className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs transition-colors cursor-pointer ${
            isPro
              ? 'bg-emerald-950/40 hover:bg-emerald-950/70 border-emerald-500/40 text-emerald-300'
              : 'bg-purple-950/50 hover:bg-purple-900/60 border-purple-500/40 text-purple-200'
          }`}
          title={isPro ? `Licença ativa: ${planLabel}` : 'Inserir código pago para desbloquear PC Control Ultimate PRO'}
        >
          <Crown className={`w-3.5 h-3.5 ${isPro ? 'text-emerald-400' : 'text-purple-400'}`} />
          <span className="font-bold text-[11px] whitespace-nowrap">
            {isPro ? planLabel : 'Ativar PRO'}
          </span>
        </button>

        {/* Google Account / Personal Profile Button */}
        <button
          onClick={openProfileModal}
          className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#161a27] hover:bg-[#1d2233] border border-purple-900/40 text-xs text-slate-300 hover:text-white transition-colors cursor-pointer"
          title={
            profile.isConnected
              ? `Perfil Pessoal: ${profile.displayName} (${profile.email})`
              : 'Conectar Conta Google / Configurar Perfil do Intelligent Assistant'
          }
        >
          {profile.photoURL ? (
            <img
              src={profile.photoURL}
              alt={profile.displayName}
              referrerPolicy="no-referrer"
              className="w-4 h-4 rounded-full object-cover border border-purple-400/50"
            />
          ) : (
            <User className="w-3.5 h-3.5 text-purple-400" />
          )}
          <span className="font-bold text-[11px] max-w-[110px] truncate">
            {profile.isConnected ? profile.displayName : 'Conta Google'}
          </span>
          {profile.isGoogleAuthenticated && (
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
          )}
        </button>

        {/* Language Switcher Button (PT-BR / EN-US) */}
        <button
          onClick={toggleLanguage}
          className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#161a27] hover:bg-[#1d2233] border border-purple-900/40 text-xs text-slate-300 hover:text-white transition-colors cursor-pointer"
          title={t.common.language}
        >
          <Globe className="w-3.5 h-3.5 text-purple-400" />
          <span className="font-mono font-bold text-[11px]">
            {language === 'pt-BR' ? 'PT-BR' : 'EN-US'}
          </span>
        </button>

        {/* Score indicator */}
        <div
          onClick={() => onNavigate('diagnostics')}
          className="cursor-pointer hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#161a27] hover:bg-[#1a2030] border border-purple-900/40 text-xs transition-colors"
          title="Ver Diagnóstico do PC"
        >
          <span className="text-slate-400">{t.common.overallHealth}:</span>
          <span
            className={`font-bold font-mono tabular-nums ${
              overallScore >= 85
                ? 'text-emerald-400'
                : overallScore >= 65
                ? 'text-amber-400'
                : overallScore > 0
                ? 'text-rose-400'
                : 'text-slate-400'
            }`}
          >
            {overallScore > 0 ? `${overallScore}/100` : '--'}
          </span>
        </div>

        {/* Web-only installers: hidden automatically inside the installed Windows desktop app */}
        {!desktopMode && (
          <>
            <button
              onClick={() => setIsDownloadModalOpen(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-emerald-950/80 hover:bg-emerald-900/80 border border-emerald-500/50 text-emerald-300 hover:text-emerald-100 text-xs font-bold transition-colors cursor-pointer shadow-sm"
              title="Baixar Instalador Padrão Windows (.EXE) ou Versão Portátil (.ZIP)"
            >
              <Download className="w-3.5 h-3.5 text-emerald-400" />
              <span className="hidden sm:inline">Baixar App (.EXE / Portátil)</span>
            </button>

            <button
              onClick={onDownloadSolution}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#181c2b] hover:bg-[#20263a] border border-purple-500/40 text-purple-300 hover:text-purple-200 text-xs font-semibold transition-colors cursor-pointer shadow-sm"
              title="Baixar Solução Completa C# .NET 10 (.zip)"
            >
              <Download className="w-3.5 h-3.5 text-purple-400" />
              <span className="hidden xl:inline">{t.common.downloadSolution}</span>
            </button>
          </>
        )}

        {/* BOOST NOW Primary Action */}
        <button
          onClick={onOpenBoostModal}
          className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-gradient-to-r from-purple-600 to-violet-600 hover:from-purple-500 hover:to-violet-500 text-white text-xs font-bold uppercase tracking-wider shadow-lg shadow-purple-600/30 transition-all cursor-pointer border border-purple-400/40 active:scale-95"
        >
          <Zap className="w-3.5 h-3.5 fill-current" />
          <span>{t.common.boostNow}</span>
        </button>
      </div>

      {!desktopMode && (
        <DownloadAppModal
          isOpen={isDownloadModalOpen}
          onClose={() => setIsDownloadModalOpen(false)}
          onNotify={onNotify}
        />
      )}
    </header>
  );
};

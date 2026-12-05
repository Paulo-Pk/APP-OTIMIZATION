import React, { useState, useEffect, useRef } from 'react';
import {
  User,
  X,
  CheckCircle2,
  LogOut,
  Download,
  Upload,
  Brain,
  Gamepad2,
  Cpu,
  ShieldCheck,
  AlertCircle,
} from 'lucide-react';
import { useUserProfile, PcUsageFocus } from '../../contexts/UserProfileContext';

export const UserProfileModal: React.FC = () => {
  const {
    profile,
    isProfileModalOpen,
    closeProfileModal,
    signInWithGoogle,
    completeGoogleAuthWithCode,
    cancelDesktopGoogleAuth,
    signOutGoogle,
    isSigningIn,
    authError,
    desktopAuthLaunchUrl,
    saveProfile,
    exportProfileJson,
    importProfileJson,
  } = useUserProfile();

  const [displayName, setDisplayName] = useState(profile.displayName);
  const [email, setEmail] = useState(profile.email);
  const [usageFocus, setUsageFocus] = useState<PcUsageFocus>(profile.usageFocus);
  const [favoriteGames, setFavoriteGames] = useState(profile.favoriteGames);
  const [hardwareNotes, setHardwareNotes] = useState(profile.hardwareNotes);
  const [assistantCustomInstructions, setAssistantCustomInstructions] = useState(
    profile.assistantCustomInstructions
  );
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [manualAuthCodeInput, setManualAuthCodeInput] = useState('');
  const [showManualCodeBox, setShowManualCodeBox] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (isProfileModalOpen) {
      setDisplayName(profile.displayName);
      setEmail(profile.email);
      setUsageFocus(profile.usageFocus);
      setFavoriteGames(profile.favoriteGames);
      setHardwareNotes(profile.hardwareNotes);
      setAssistantCustomInstructions(profile.assistantCustomInstructions);
      setSaveMessage(null);
    }
  }, [isProfileModalOpen, profile]);

  if (!isProfileModalOpen) return null;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    await saveProfile({
      displayName: displayName.trim() || 'Usuário PC Control',
      email: email.trim() || 'usuario@local',
      usageFocus,
      favoriteGames,
      hardwareNotes,
      assistantCustomInstructions,
    });
    setSaveMessage(
      profile.isGoogleAuthenticated
        ? 'Perfil pessoal sincronizado na sua Conta Google e aplicado ao Intelligent Assistant.'
        : 'Perfil salvo localmente e aplicado ao Intelligent Assistant.'
    );
  };

  const handleGoogleLogin = async () => {
    const ok = await signInWithGoogle();
    if (ok) {
      setSaveMessage('Conta Google autenticada! Seu perfil e histórico agora estão sincronizados.');
    }
  };

  const handleConfirmManualCode = async () => {
    const ok = await completeGoogleAuthWithCode(manualAuthCodeInput);
    if (ok) {
      setManualAuthCodeInput('');
      setShowManualCodeBox(false);
      setSaveMessage('Conta Google vinculada via Código de Login! Seu perfil está sincronizado.');
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const ok = await importProfileJson(text);
    if (ok) {
      setSaveMessage('Arquivo de perfil importado com sucesso.');
    } else {
      setSaveMessage('Arquivo JSON inválido para importação de perfil.');
    }
    e.target.value = '';
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4 animate-fade-in">
      <div className="w-full max-w-xl rounded-2xl bg-[#0f121b] border border-purple-500/40 shadow-2xl shadow-purple-950/50 overflow-hidden">
        {/* Header */}
        <div className="p-4 bg-gradient-to-r from-[#171228] via-[#1a1430] to-[#0f111a] border-b border-purple-900/40 flex items-center justify-between">
          <div className="flex items-center gap-3">
            {profile.photoURL ? (
              <img
                src={profile.photoURL}
                alt={profile.displayName}
                referrerPolicy="no-referrer"
                className="w-9 h-9 rounded-lg border border-purple-400/50 object-cover"
              />
            ) : (
              <div className="w-9 h-9 rounded-lg bg-gradient-to-br from-purple-600 to-indigo-700 flex items-center justify-center text-white border border-purple-400/40">
                <User className="w-4 h-4" />
              </div>
            )}
            <div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-purple-400">
                  Perfil Pessoal & Conta Google
                </span>
                {profile.isGoogleAuthenticated && (
                  <span className="px-2 py-0.5 rounded bg-emerald-950/80 border border-emerald-500/40 text-[10px] font-mono text-emerald-300">
                    Google Sincronizado
                  </span>
                )}
              </div>
              <h2 className="text-sm font-black text-white">
                {profile.isConnected
                  ? `${profile.displayName} (${profile.email})`
                  : 'Conectar Conta Google para o Intelligent Assistant'}
              </h2>
            </div>
          </div>

          <button
            onClick={closeProfileModal}
            className="p-1.5 rounded-lg bg-[#161a27] hover:bg-[#1e2436] text-slate-400 hover:text-white border border-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[80vh] overflow-y-auto text-xs">
          {/* Google Sign-In Section */}
          <div className="p-3.5 rounded-xl bg-[#0a0c13] border border-purple-900/40 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="font-bold text-white flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-purple-400" />
                <span>
                  {profile.isGoogleAuthenticated
                    ? 'Autenticado via Google Authentication'
                    : 'Login com Conta Google (Opcional)'}
                </span>
              </div>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                Sincroniza seu perfil de hardware, jogos prioritários e histórico de conversas do
                Intelligent Assistant na sua conta pessoal.
              </p>
            </div>

            {profile.isGoogleAuthenticated ? (
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={async () => {
                    await signOutGoogle();
                    await handleGoogleLogin();
                  }}
                  disabled={isSigningIn}
                  className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-bold text-xs cursor-pointer disabled:opacity-50"
                >
                  Trocar Conta
                </button>
                <button
                  type="button"
                  onClick={signOutGoogle}
                  className="px-3 py-2 rounded-lg bg-rose-950/60 hover:bg-rose-900/70 border border-rose-500/40 text-rose-200 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Desconectar</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={handleGoogleLogin}
                disabled={isSigningIn}
                className="px-3.5 py-2 rounded-lg bg-white hover:bg-slate-100 text-slate-900 font-bold text-xs flex items-center gap-2 shrink-0 cursor-pointer shadow-md disabled:opacity-60"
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
                <span>{isSigningIn ? 'Conectando...' : 'Entrar com Google'}</span>
              </button>
            )}
          </div>

          {!profile.isGoogleAuthenticated && (isSigningIn || desktopAuthLaunchUrl || showManualCodeBox) && (
            <div className="p-3.5 rounded-xl bg-[#13182b] border border-purple-500/40 text-purple-100 space-y-2.5">
              <div className="font-bold text-purple-300">
                {isSigningIn
                  ? 'Aguardando login na janela do navegador padrão...'
                  : 'Autenticação Google via Navegador / Código de Sincronização'}
              </div>
              <p className="text-[11px] text-slate-300 leading-relaxed">
                Conclua a autenticação da sua Conta Google no navegador. Se o retorno automático for bloqueado pelo navegador, clique em <strong>"Copiar Código de Login"</strong> na guia aberta e cole abaixo:
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={
                    desktopAuthLaunchUrl ||
                    'https://ais-pre-rhttoc5nxfhhjlswhbk4ld-678459138200.us-east1.run.app/?desktop_auth=1&state=web_relay&port=52194'
                  }
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3 py-1.5 rounded-lg bg-purple-600 hover:bg-purple-500 text-[11px] font-bold text-white cursor-pointer shadow-sm"
                >
                  Abrir Login Google em Nova Guia
                </a>
                <button
                  type="button"
                  onClick={() => {
                    const urlToCopy =
                      desktopAuthLaunchUrl ||
                      'https://ais-pre-rhttoc5nxfhhjlswhbk4ld-678459138200.us-east1.run.app/?desktop_auth=1&state=web_relay&port=52194';
                    void navigator.clipboard?.writeText(urlToCopy);
                    setSaveMessage('Link de login copiado! Cole no Chrome ou Edge para autenticar.');
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-purple-600/30 hover:bg-purple-600/50 border border-purple-400/40 text-[11px] font-semibold text-purple-100 cursor-pointer"
                >
                  Copiar link de login
                </button>
                {isSigningIn && (
                  <button
                    type="button"
                    onClick={cancelDesktopGoogleAuth}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-300 cursor-pointer"
                  >
                    Cancelar espera
                  </button>
                )}
              </div>

              <div className="pt-1 flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={manualAuthCodeInput}
                  onChange={(e) => setManualAuthCodeInput(e.target.value)}
                  placeholder="Cole aqui o Código de Login copiado do navegador..."
                  className="flex-1 bg-[#0a0c13] border border-purple-500/40 rounded-lg px-3 py-1.5 text-white text-xs focus:outline-none focus:border-purple-400"
                />
                <button
                  type="button"
                  onClick={handleConfirmManualCode}
                  className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs cursor-pointer shrink-0"
                >
                  Validar Código
                </button>
              </div>
            </div>
          )}

          {!profile.isGoogleAuthenticated && !isSigningIn && !desktopAuthLaunchUrl && !showManualCodeBox && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setShowManualCodeBox(true)}
                className="text-[11px] text-purple-400 hover:text-purple-300 underline cursor-pointer"
              >
                Pop-up bloqueado ou no App Desktop? Autenticar via Nova Guia / Código de Login
              </button>
            </div>
          )}

          {authError && (
            <div className="p-3 rounded-lg bg-[#1e1115] border border-rose-500/50 text-rose-200 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
              <span>{authError}</span>
            </div>
          )}

          {saveMessage && (
            <div className="p-3 rounded-lg bg-[#101c18] border border-emerald-500/50 text-emerald-200 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>{saveMessage}</span>
            </div>
          )}

          {/* Profile Preferences Form */}
          <form onSubmit={handleSave} className="space-y-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">
                  Nome no Perfil
                </label>
                <input
                  type="text"
                  maxLength={120}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Ex.: Paulo_PK"
                  className="w-full bg-[#0a0c13] border border-slate-800 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-purple-500"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">
                  E-mail da Conta
                </label>
                <input
                  type="email"
                  maxLength={254}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="seuemail@gmail.com"
                  disabled={profile.isGoogleAuthenticated}
                  className="w-full bg-[#0a0c13] border border-slate-800 rounded-lg px-3 py-2 text-white disabled:opacity-60 focus:outline-none focus:border-purple-500"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-300 mb-1 flex items-center gap-1.5">
                <Gamepad2 className="w-3.5 h-3.5 text-purple-400" />
                <span>Objetivo Principal de Uso do PC (Usado pelo Intelligent Assistant)</span>
              </label>
              <select
                value={usageFocus}
                onChange={(e) => setUsageFocus(e.target.value as PcUsageFocus)}
                className="w-full bg-[#0a0c13] border border-slate-800 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-purple-500"
              >
                <option value="competitive_gaming">
                  Jogos Competitivos / eSports (Foco em 1% Low FPS & Latência Mínima)
                </option>
                <option value="aaa_gaming">
                  Jogos AAA & Qualidade Gráfica (Estabilidade Térmica GPU/VRAM)
                </option>
                <option value="work_creation">
                  Trabalho, Edição & Desenvolvimento (Multitarefa, RAM & Disco)
                </option>
                <option value="balanced">
                  Uso Equilibrado Diário (Silêncio, Eficiência & Segurança)
                </option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-300 mb-1">
                Jogos ou Aplicativos Principais (até 500 caracteres)
              </label>
              <input
                type="text"
                maxLength={500}
                value={favoriteGames}
                onChange={(e) => setFavoriteGames(e.target.value)}
                placeholder="Ex.: Counter-Strike 2, VALORANT, Cyberpunk 2077, Visual Studio"
                className="w-full bg-[#0a0c13] border border-slate-800 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-purple-500"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-300 mb-1 flex items-center gap-1.5">
                <Cpu className="w-3.5 h-3.5 text-purple-400" />
                <span>Detalhes do Seu Setup / Refrigeração / Monitor (até 600 caracteres)</span>
              </label>
              <input
                type="text"
                maxLength={600}
                value={hardwareNotes}
                onChange={(e) => setHardwareNotes(e.target.value)}
                placeholder="Ex.: Monitor 240Hz, WaterCooler 240mm, Windows 11 24H2, fibra 600 Mbps"
                className="w-full bg-[#0a0c13] border border-slate-800 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-purple-500"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-300 mb-1 flex items-center gap-1.5">
                <Brain className="w-3.5 h-3.5 text-purple-400" />
                <span>Instruções Pessoais para o Intelligent Assistant (até 1000 caracteres)</span>
              </label>
              <textarea
                rows={3}
                maxLength={1000}
                value={assistantCustomInstructions}
                onChange={(e) => setAssistantCustomInstructions(e.target.value)}
                placeholder="Como você prefere que o Intelligent Assistant responda e priorize seus diagnósticos..."
                className="w-full bg-[#0a0c13] border border-slate-800 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-purple-500 resize-none"
              />
            </div>

            <div className="pt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={exportProfileJson}
                  className="px-2.5 py-1.5 rounded-lg bg-[#161a27] hover:bg-[#1e2436] border border-slate-800 text-slate-300 hover:text-white flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5 text-purple-400" />
                  <span>Exportar JSON</span>
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="px-2.5 py-1.5 rounded-lg bg-[#161a27] hover:bg-[#1e2436] border border-slate-800 text-slate-300 hover:text-white flex items-center gap-1.5 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5 text-purple-400" />
                  <span>Importar JSON</span>
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/json"
                  onChange={handleImportFile}
                  className="hidden"
                />
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={closeProfileModal}
                  className="px-3.5 py-1.5 rounded-lg bg-[#161a27] hover:bg-[#1e2436] border border-slate-800 text-slate-300 cursor-pointer"
                >
                  Fechar
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 rounded-lg bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white font-bold uppercase tracking-wider border border-purple-400/40 cursor-pointer shadow-lg shadow-purple-600/25"
                >
                  Salvar Perfil
                </button>
              </div>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};

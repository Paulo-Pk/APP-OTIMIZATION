import React, { useState, useCallback, useEffect } from 'react';
import {
  Gamepad2,
  SlidersHorizontal,
  ShieldCheck,
  Zap,
  RotateCcw,
  RefreshCw,
  AlertCircle,
  XCircle,
  Plus,
  Trash2,
  X,
  Layers,
} from 'lucide-react';
import { GameProfile } from '../../types';
import { useI18n } from '../../i18n';
import { nativeBridge } from '../../services/nativeBridge';

interface GameCenterViewProps {
  games: GameProfile[];
  onOpenProfileModal: (game: GameProfile) => void;
  isScanningGames?: boolean;
  onRefreshGames?: () => void;
  onAddManualGame?: (game: GameProfile) => void;
  onRemoveManualGame?: (id: string) => void;
}

type GameCenterSubTab = 'library' | 'gamemode';

const read = (obj: any, key: string) => obj?.[key] ?? obj?.[key.charAt(0).toUpperCase() + key.slice(1)];

function buildCoverFallbackList(coverImage: string): string[] {
  if (!coverImage) return [];
  const urls = [coverImage];
  const steamMatch = coverImage.match(/\/steam\/apps\/(\d+)\//i);
  if (steamMatch) {
    const appId = steamMatch[1];
    const candidates = [
      `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appId}/header.jpg`,
      `https://cdn.akamai.steamstatic.com/steam/apps/${appId}/header.jpg`,
      `https://cdn.cloudflare.steamstatic.com/steam/apps/${appId}/header.jpg`,
      `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appId}/capsule_616x353.jpg`,
    ];
    for (const c of candidates) {
      if (!urls.includes(c)) urls.push(c);
    }
  }
  return urls;
}

const resolvedCoverMemoryCache = new Map<string, string>();

const GameCoverArtwork: React.FC<{ title: string; platform: string; coverImage: string }> = ({
  title,
  platform,
  coverImage,
}) => {
  const [dynamicCover, setDynamicCover] = useState<string>(() => {
    const key = title.trim().toLowerCase();
    return resolvedCoverMemoryCache.get(key) || '';
  });
  const [attemptedLookup, setAttemptedLookup] = useState(false);

  const candidates = React.useMemo(() => {
    const baseList = buildCoverFallbackList(coverImage);
    if (dynamicCover && !baseList.includes(dynamicCover)) {
      return [dynamicCover, ...baseList];
    }
    return baseList;
  }, [coverImage, dynamicCover]);

  const [urlIndex, setUrlIndex] = useState(0);

  useEffect(() => {
    setUrlIndex(0);
    setAttemptedLookup(false);
  }, [coverImage, title]);

  const currentUrl = candidates[urlIndex];

  useEffect(() => {
    if (currentUrl || attemptedLookup || !title.trim()) return;
    setAttemptedLookup(true);

    const cacheKey = title.trim().toLowerCase();
    const cached = resolvedCoverMemoryCache.get(cacheKey);
    if (cached) {
      setDynamicCover(cached);
      setUrlIndex(0);
      return;
    }

    const steamMatch = coverImage.match(/\/steam\/apps\/(\d+)\//i);
    const extractedAppId = steamMatch ? steamMatch[1] : undefined;

    let cancelled = false;
    void nativeBridge.resolveGameCover(title, extractedAppId).then((url) => {
      if (cancelled || !url) return;
      resolvedCoverMemoryCache.set(cacheKey, url);
      setDynamicCover(url);
      setUrlIndex(0);
    });

    return () => {
      cancelled = true;
    };
  }, [currentUrl, attemptedLookup, title, coverImage]);

  const initials = title
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() || '')
    .join('');

  if (currentUrl) {
    return (
      <img
        src={currentUrl}
        alt={title}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setUrlIndex((i) => i + 1)}
        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
      />
    );
  }

  return (
    <div className="w-full h-full flex flex-col items-center justify-center gap-1.5 bg-gradient-to-br from-[#231842] via-[#12182b] to-[#0a0f1d] px-4 text-center">
      <div className="w-12 h-12 rounded-xl bg-purple-500/15 border border-purple-400/30 flex items-center justify-center text-base font-black text-purple-200 tracking-wider">
        {initials || <Gamepad2 className="w-6 h-6 text-purple-300" />}
      </div>
      <span className="text-[10px] text-slate-400 font-semibold uppercase tracking-widest truncate max-w-full">
        {platform}
      </span>
    </div>
  );
};

export const GameCenterView: React.FC<GameCenterViewProps> = ({
  games,
  onOpenProfileModal,
  isScanningGames = false,
  onRefreshGames,
  onAddManualGame,
  onRemoveManualGame,
}) => {
  const { t } = useI18n();
  const [activeSubTab, setActiveSubTab] = useState<GameCenterSubTab>('library');
  const [activePlatformFilter, setActivePlatformFilter] = useState<string>('all');
  const [showComplements, setShowComplements] = useState<boolean>(false);

  // Reversible Game Mode state
  const [gameModeSession, setGameModeSession] = useState<any | null>(null);
  const [backgroundCandidates, setBackgroundCandidates] = useState<any[]>([]);
  const [selectedGameTitle, setSelectedGameTitle] = useState<string>('Sessão Geral de Jogo');
  const [switchPowerPlan, setSwitchPowerPlan] = useState<boolean>(true);
  const [isLoadingMode, setIsLoadingMode] = useState<boolean>(false);
  const [modeFeedback, setModeFeedback] = useState<string | null>(null);
  const [confirmActivateModal, setConfirmActivateModal] = useState<boolean>(false);
  const [confirmKillCandidate, setConfirmKillCandidate] = useState<{ pid: number; name: string } | null>(null);
  const [isAddGameModalOpen, setIsAddGameModalOpen] = useState<boolean>(false);
  const [manualTitle, setManualTitle] = useState<string>('');
  const [manualPlatform, setManualPlatform] = useState<GameProfile['platform']>('Steam');
  const [manualExePath, setManualExePath] = useState<string>('');

  const handleSubmitManualGame = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = manualTitle.trim();
    if (!trimmed || !onAddManualGame) return;
    const resolvedCover = await nativeBridge.resolveGameCover(trimmed).catch(() => '');
    onAddManualGame({
      id: `manual-${Date.now()}-${trimmed.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      title: trimmed,
      platform: manualPlatform,
      executablePath: manualExePath.trim(),
      coverImage: resolvedCover || '',
      processPriority: 'Normal',
      cpuAffinity: 'Todos',
      gpuPreference: 'Alto Desempenho',
      powerProfile: 'Equilibrado',
      monitorFps: true,
      monitorTemps: true,
      boostEnabled: false,
    });
    setManualTitle('');
    setManualExePath('');
    setIsAddGameModalOpen(false);
  };

  const loadGameModeStatus = useCallback(async () => {
    if (!nativeBridge.getStatus().isConnected) return;
    setIsLoadingMode(true);
    const res = await nativeBridge.getGameModeStatus();
    setIsLoadingMode(false);
    if (res) {
      setGameModeSession(res.session || null);
      setBackgroundCandidates(Array.isArray(res.backgroundCandidates) ? res.backgroundCandidates : []);
    }
  }, []);

  useEffect(() => {
    if (activeSubTab === 'gamemode') void loadGameModeStatus();
  }, [activeSubTab, loadGameModeStatus]);

  const handleActivateGameMode = async () => {
    setConfirmActivateModal(false);
    setIsLoadingMode(true);
    const res = await nativeBridge.activateGameMode(selectedGameTitle, switchPowerPlan, true);
    setIsLoadingMode(false);
    if (res.ok) {
      setGameModeSession(read(res.data, 'session'));
      setModeFeedback(read(res.data, 'message') || 'Modo Jogo Reversível ativado.');
    } else {
      setModeFeedback(res.error || 'Não foi possível ativar o Modo Jogo.');
    }
  };

  const handleDeactivateGameMode = async () => {
    setIsLoadingMode(true);
    const res = await nativeBridge.deactivateGameMode();
    setIsLoadingMode(false);
    if (res.ok) {
      setGameModeSession(read(res.data, 'session'));
      setModeFeedback(read(res.data, 'message') || 'Modo Jogo encerrado e configurações anteriores restauradas.');
    } else {
      setModeFeedback(res.error || 'Não foi possível encerrar o Modo Jogo.');
    }
  };

  const handleTerminateCandidate = async () => {
    if (!confirmKillCandidate) return;
    const { pid, name } = confirmKillCandidate;
    setConfirmKillCandidate(null);
    const res = await nativeBridge.terminateProcess(pid, name, true);
    setModeFeedback(res.ok ? (read(res.data, 'message') || `${name} encerrado.`) : (res.error || 'Não foi possível encerrar o processo.'));
    await loadGameModeStatus();
  };

  const mainGames = games.filter((g) => !g.isComplement);
  const complementGames = games.filter((g) => g.isComplement);
  const visibleBaseGames = showComplements ? games : mainGames;

  const availablePlatforms = Array.from(
    new Set(visibleBaseGames.map((g) => g.platform).filter(Boolean))
  );

  const effectivePlatformFilter =
    activePlatformFilter === 'all' || availablePlatforms.includes(activePlatformFilter as GameProfile['platform'])
      ? activePlatformFilter
      : 'all';

  const filteredGames = visibleBaseGames.filter((g) => {
    if (effectivePlatformFilter === 'all') return true;
    return g.platform.toLowerCase() === effectivePlatformFilter.toLowerCase();
  });

  const isGameModeActive = Boolean(read(gameModeSession, 'isActive'));

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Top Banner */}
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 p-5 rounded-xl bg-gradient-to-r from-[#121522] via-[#161a29] to-[#0f111a] border border-purple-900/30">
        <div>
          <div className="flex items-center gap-2 text-xs uppercase tracking-wider text-purple-400 font-bold">
            <Gamepad2 className="w-4 h-4" /> {t.gameCenter.subtitle}
          </div>
          <h1 className="text-xl font-black text-white mt-0.5">{t.gameCenter.title}</h1>
          <p className="text-xs text-slate-400 mt-1 max-w-xl leading-relaxed">
            {t.gameCenter.description}
          </p>
        </div>

        <div className="text-right text-[11px] leading-relaxed text-slate-400 font-mono tabular-nums">
          {mainGames.length} jogo(s) principais
          {complementGames.length > 0 && ` · ${complementGames.length} complemento(s)/DLC`}
        </div>
      </div>

      {/* Sub-tabs Bar */}
      <div className="flex flex-wrap items-center gap-2 p-3 rounded-xl bg-[#0f121b] border border-slate-800">
        {[
          { id: 'library' as const, label: 'Biblioteca de Jogos', icon: Gamepad2 },
          { id: 'gamemode' as const, label: 'Modo Jogo Reversível', icon: Zap },
        ].map((tab) => {
          const Icon = tab.icon;
          const isActive = activeSubTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveSubTab(tab.id)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                isActive
                  ? 'bg-purple-600 text-white shadow-md shadow-purple-600/30 border border-purple-400/40'
                  : 'bg-[#151926] text-slate-400 hover:text-slate-200 border border-slate-800'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
              {tab.id === 'gamemode' && isGameModeActive && (
                <span className="ml-1 w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              )}
            </button>
          );
        })}
      </div>

      {/* TAB 1: EXISTING GAME LIBRARY */}
      {activeSubTab === 'library' && (
        <>
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 p-3 rounded-xl bg-[#0f121b] border border-slate-800">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-slate-400 font-semibold mr-1">{t.gameCenter.platformLabel}</span>
              {['all', ...availablePlatforms].map((platform) => {
                const isActive = effectivePlatformFilter === platform;
                return (
                  <button
                    key={platform}
                    onClick={() => setActivePlatformFilter(platform)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                      isActive
                        ? 'bg-purple-600 text-white shadow-md shadow-purple-600/30 border border-purple-400/40'
                        : 'bg-[#151926] text-slate-400 hover:text-slate-200 hover:bg-[#1a2030] border border-slate-800'
                    }`}
                  >
                    {platform === 'all' ? `${t.gameCenter.allGames} (${visibleBaseGames.length})` : platform}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setShowComplements((prev) => !prev)}
                className={`px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors ${
                  showComplements
                    ? 'bg-purple-600/20 border-purple-500/50 text-purple-200'
                    : 'bg-[#151926] hover:bg-[#1c2133] border-slate-700 text-slate-300'
                }`}
                title="Exibir ou ocultar DLCs, expansões e conteúdos complementares do mesmo jogo"
              >
                <Layers className="w-3.5 h-3.5 text-purple-400" />
                <span>
                  {showComplements
                    ? `Ocultar complementos/DLCs (${complementGames.length})`
                    : `Mostrar complementos/DLCs (${complementGames.length})`}
                </span>
              </button>
              {onRefreshGames && (
                <button
                  type="button"
                  onClick={onRefreshGames}
                  disabled={isScanningGames}
                  className="px-3 py-1.5 rounded-lg bg-[#171b2a] hover:bg-[#20263b] border border-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 text-purple-400 ${isScanningGames ? 'animate-spin' : ''}`} />
                  <span>{isScanningGames ? 'Escaneando...' : 'Reescanear Jogos'}</span>
                </button>
              )}
              {onAddManualGame && (
                <button
                  type="button"
                  onClick={() => setIsAddGameModalOpen(true)}
                  className="px-3 py-1.5 rounded-lg bg-purple-600 hover:bg-purple-500 border border-purple-400/40 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer shadow-md shadow-purple-600/20"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Adicionar Jogo</span>
                </button>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs text-slate-400 px-1">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{t.gameCenter.antiCheatNotice}</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {filteredGames.length === 0 && (
              <div className="col-span-full p-8 rounded-xl bg-[#0f121b] border border-slate-800 text-center space-y-3">
                <Gamepad2 className="w-9 h-9 text-purple-400 mx-auto" />
                <p className="text-sm font-semibold text-white">Nenhum jogo instalado foi encontrado neste filtro</p>
                <p className="text-xs text-slate-400 max-w-lg mx-auto">
                  O PC Control consulta automaticamente Steam (todos os discos), Epic Games, Riot Games, Battle.net, Rockstar, Xbox, GOG, Ubisoft Connect, EA app e o Registro do Windows. Você também pode clicar em Reescanear ou adicionar jogos manualmente.
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  {onRefreshGames && (
                    <button
                      type="button"
                      onClick={onRefreshGames}
                      disabled={isScanningGames}
                      className="px-3.5 py-2 rounded-lg bg-[#171b2a] hover:bg-[#20263b] border border-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 text-purple-400 ${isScanningGames ? 'animate-spin' : ''}`} />
                      <span>Reescanear Jogos</span>
                    </button>
                  )}
                  {onAddManualGame && (
                    <button
                      type="button"
                      onClick={() => setIsAddGameModalOpen(true)}
                      className="px-3.5 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Adicionar Jogo Manualmente</span>
                    </button>
                  )}
                </div>
              </div>
            )}
            {filteredGames.map((game) => (
              <div
                key={game.id}
                className="rounded-xl overflow-hidden border transition-all flex flex-col justify-between bg-[#0f121b] border-slate-800 hover:border-purple-600/40"
              >
                <div className="relative h-40 bg-slate-900 overflow-hidden group">
                  <GameCoverArtwork
                    title={game.title}
                    platform={game.platform}
                    coverImage={game.coverImage}
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-[#0f121b] via-transparent to-black/50 pointer-events-none" />

                  <div className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded bg-black/70 backdrop-blur-md text-[10px] font-bold text-slate-300 border border-slate-700/60 uppercase">
                    {game.platform}
                  </div>
                </div>

                <div className="p-4 space-y-3 flex-1 flex flex-col justify-between">
                  <div>
                    <h3 className="font-bold text-sm text-white truncate" title={game.title}>
                      {game.title}
                    </h3>
                    {game.isComplement && (
                      <div className="text-[11px] text-purple-300/90 truncate mt-0.5">
                        Complemento · {game.parentGameTitle || 'DLC / Conteúdo adicional'}
                      </div>
                    )}
                    <div className="text-[11px] font-mono text-slate-500 truncate mt-0.5" title={game.executablePath}>
                      {game.executablePath.split('\\').pop()}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-xs pt-1 border-t border-slate-800/80">
                    <div className="p-2 rounded bg-[#0a0c13] border border-slate-900">
                      <span className="text-slate-500 block text-[9px] uppercase">Prioridade local</span>
                      <span className="font-semibold text-purple-300">{game.processPriority}</span>
                    </div>
                    <div className="p-2 rounded bg-[#0a0c13] border border-slate-900">
                      <span className="text-slate-500 block text-[9px] uppercase">Afinidade local</span>
                      <span className="font-semibold text-cyan-300">{game.cpuAffinity}</span>
                    </div>
                  </div>

                  {game.averageFps && (
                    <div className="flex items-center justify-between text-xs px-2.5 py-1.5 rounded-lg bg-[#0a0c13] border border-slate-800/60 font-mono">
                      <span className="text-slate-400 text-[11px]">{t.gameCenter.averageFps}</span>
                      <span className="font-bold text-emerald-400">{game.averageFps} FPS</span>
                    </div>
                  )}

                  <div className="pt-2 border-t border-slate-800/60">
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => onOpenProfileModal(game)}
                        className="flex-1 py-2 px-3 rounded-lg bg-[#141724] hover:bg-[#1a2032] border border-slate-700 text-slate-300 hover:text-white transition-colors cursor-pointer text-xs font-semibold flex items-center justify-center gap-2"
                        title="Editar preferências locais do jogo"
                      >
                        <SlidersHorizontal className="w-4 h-4" />
                        <span>Preferências</span>
                      </button>
                      {game.id.startsWith('manual-') && onRemoveManualGame && (
                        <button
                          type="button"
                          onClick={() => onRemoveManualGame(game.id)}
                          className="p-2 rounded-lg bg-[#1a131c] hover:bg-rose-600/80 border border-rose-500/30 text-rose-300 hover:text-white transition-colors cursor-pointer"
                          title="Remover jogo adicionado manualmente"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {/* TAB 2: REVERSIBLE GAME MODE */}
      {activeSubTab === 'gamemode' && (
        <div className="space-y-4">
          {modeFeedback && (
            <div className="p-3.5 rounded-xl bg-[#141829] border border-purple-500/40 text-xs text-purple-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-purple-400 shrink-0" />
                <span>{modeFeedback}</span>
              </div>
              <button onClick={() => setModeFeedback(null)} className="text-slate-400 hover:text-white cursor-pointer">Fechar</button>
            </div>
          )}

          <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-4">
            <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 border-b border-slate-800 pb-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <Zap className="w-4 h-4 text-purple-400" />
                  <h2 className="text-sm font-bold text-white uppercase tracking-wider">Sessão Reversível do Modo Jogo</h2>
                  <span className={`text-[10px] font-mono px-2 py-0.5 rounded border ${isGameModeActive ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' : 'bg-slate-800 text-slate-400 border-slate-700'}`}>
                    {isGameModeActive ? 'ATIVO' : 'INATIVO'}
                  </span>
                </div>
                <p className="text-xs text-slate-400 max-w-2xl leading-relaxed">
                  Salva seu plano de energia atual do Windows antes de alternar para Alto Desempenho e restaura exatamente a configuração original ao encerrar. Nunca encerra processos essenciais do Windows ou anti-cheats. Não promete ganho de FPS sem medição real.
                </p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => void loadGameModeStatus()}
                  disabled={isLoadingMode}
                  className="px-3 py-2 rounded-lg bg-[#171b2a] border border-slate-700 text-slate-200 text-xs flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isLoadingMode ? 'animate-spin' : ''}`} />
                  <span>Atualizar</span>
                </button>
                {!isGameModeActive ? (
                  <button
                    onClick={() => setConfirmActivateModal(true)}
                    disabled={isLoadingMode}
                    className="px-4 py-2 rounded-lg bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white text-xs font-bold cursor-pointer"
                  >
                    Ativar Modo Jogo
                  </button>
                ) : (
                  <button
                    onClick={() => void handleDeactivateGameMode()}
                    disabled={isLoadingMode}
                    className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Encerrar e Restaurar</span>
                  </button>
                )}
              </div>
            </div>

            {!isGameModeActive ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                <div className="space-y-1.5">
                  <label className="text-slate-400 font-semibold block">Jogo ou sessão alvo</label>
                  <select
                    value={selectedGameTitle}
                    onChange={(e) => setSelectedGameTitle(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#0a0c13] border border-slate-800 text-white outline-none focus:border-purple-500"
                  >
                    <option value="Sessão Geral de Jogo">Sessão Geral de Jogo</option>
                    {mainGames.map((g) => (
                      <option key={g.id} value={g.title}>{g.title} ({g.platform})</option>
                    ))}
                  </select>
                </div>

                <label className="p-3 rounded-lg bg-[#0a0c13] border border-slate-800 flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={switchPowerPlan}
                    onChange={(e) => setSwitchPowerPlan(e.target.checked)}
                    className="mt-0.5"
                  />
                  <div>
                    <div className="font-semibold text-white">Alternar plano de energia para Alto Desempenho durante o jogo</div>
                    <div className="text-[11px] text-slate-400">O GUID do seu plano atual é salvo em disco e restaurado ao desativar o Modo Jogo.</div>
                  </div>
                </label>
              </div>
            ) : (
              <div className="p-3.5 rounded-lg bg-[#0a0c13] border border-emerald-500/30 text-xs space-y-1 font-mono">
                <div className="text-emerald-300 font-bold">Sessão ativa: {String(read(gameModeSession, 'targetGameTitle') || read(gameModeSession, 'gameTitle') || '')}</div>
                <div className="text-slate-400">Iniciada em: {String(read(gameModeSession, 'startedAtUtc') || read(gameModeSession, 'activatedAtUtc') || '').replace('T', ' ').slice(0, 19)} UTC</div>
                <div className="text-slate-400">Plano anterior salvo: {String(read(gameModeSession, 'previousPowerSchemeGuid') || 'Nenhuma alteração de energia')}</div>
                <div className="text-slate-300 font-sans pt-1">{String(read(gameModeSession, 'honestNoticePt') || read(gameModeSession, 'honestyNotice') || '')}</div>
              </div>
            )}
          </div>

          {/* Non-Essential Background Process Candidates */}
          <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-3">
            <div className="flex items-center justify-between border-b border-slate-800 pb-2 text-xs">
              <div>
                <span className="font-bold text-white uppercase tracking-wider block">Processos Não Essenciais em Segundo Plano</span>
                <span className="text-slate-400">Apenas aplicativos comuns (navegadores, mídia, sincronização). Nenhum processo é fechado automaticamente sem seu clique.</span>
              </div>
              <span className="font-mono text-slate-400">{backgroundCandidates.length} candidato(s)</span>
            </div>

            {backgroundCandidates.length === 0 ? (
              <p className="text-xs text-slate-500">Nenhum aplicativo pesado em segundo plano detectado ou agente Windows desconectado.</p>
            ) : (
              <div className="divide-y divide-slate-800/80">
                {backgroundCandidates.map((cand) => {
                  const pid = Number(read(cand, 'processId') || 0);
                  const name = String(read(cand, 'processName') || read(cand, 'name') || '');
                  const ramMb = Number(read(cand, 'memoryMb') || 0);
                  const reason = String(read(cand, 'reasonPt') || read(cand, 'reason') || '');
                  return (
                    <div key={pid} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                      <div>
                        <div className="font-bold text-white">{name} <span className="font-mono text-[10px] text-slate-500">PID {pid}</span></div>
                        <div className="text-[11px] text-slate-400">{reason}</div>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <span className="font-mono text-purple-300">{ramMb.toFixed(0)} MB RAM</span>
                        <button
                          onClick={() => setConfirmKillCandidate({ pid, name })}
                          className="px-2.5 py-1 rounded bg-[#181c2d] hover:bg-rose-600/80 border border-slate-700 text-slate-200 text-[11px] flex items-center gap-1 cursor-pointer"
                        >
                          <XCircle className="w-3 h-3" />
                          <span>Fechar</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Confirmation Modal: Activate Game Mode */}
      {confirmActivateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
          <div className="w-full max-w-md bg-[#0f121b] border border-purple-500/40 rounded-xl p-6 shadow-2xl space-y-4">
            <h3 className="font-bold text-base text-white">Ativar Modo Jogo Reversível</h3>
            <p className="text-xs text-slate-300 leading-relaxed">
              O PC Control Ultimate registrará sua configuração atual do Windows para restauração completa ao encerrar a sessão "{selectedGameTitle}". Nenhum processo será encerrado automaticamente.
            </p>
            <div className="flex justify-end gap-3">
              <button onClick={() => setConfirmActivateModal(false)} className="px-4 py-2 rounded-lg bg-slate-800 text-slate-300 text-xs font-semibold cursor-pointer">Cancelar</button>
              <button onClick={() => void handleActivateGameMode()} className="px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold cursor-pointer">Ativar</button>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Modal: Close Non-Essential Process */}
      {confirmKillCandidate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
          <div className="w-full max-w-md bg-[#0f121b] border border-purple-500/40 rounded-xl p-6 shadow-2xl space-y-4">
            <h3 className="font-bold text-base text-white">Fechar Aplicativo em Segundo Plano</h3>
            <p className="text-xs text-slate-300">
              Confirma encerrar <strong className="text-white">{confirmKillCandidate.name}</strong> (PID {confirmKillCandidate.pid}) para liberar memória antes de jogar?
            </p>
            <div className="flex justify-end gap-3">
              <button onClick={() => setConfirmKillCandidate(null)} className="px-4 py-2 rounded-lg bg-slate-800 text-slate-300 text-xs font-semibold cursor-pointer">Cancelar</button>
              <button onClick={() => void handleTerminateCandidate()} className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold cursor-pointer">Encerrar</button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Add Manual Game */}
      {isAddGameModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
          <form
            onSubmit={handleSubmitManualGame}
            className="w-full max-w-md bg-[#0f121b] border border-purple-500/40 rounded-xl p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base text-white flex items-center gap-2">
                <Gamepad2 className="w-4 h-4 text-purple-400" />
                <span>Adicionar Jogo Manualmente</span>
              </h3>
              <button
                type="button"
                onClick={() => setIsAddGameModalOpen(false)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div className="space-y-1">
                <label className="text-slate-300 font-semibold block">Nome do jogo *</label>
                <input
                  type="text"
                  required
                  value={manualTitle}
                  onChange={(e) => setManualTitle(e.target.value)}
                  placeholder="Ex: VALORANT, Counter-Strike 2, GTA V..."
                  className="w-full px-3 py-2 rounded-lg bg-[#0a0c13] border border-slate-700 text-white outline-none focus:border-purple-500"
                />
              </div>

              <div className="space-y-1">
                <label className="text-slate-300 font-semibold block">Plataforma / Launcher</label>
                <select
                  value={manualPlatform}
                  onChange={(e) => setManualPlatform(e.target.value as GameProfile['platform'])}
                  className="w-full px-3 py-2 rounded-lg bg-[#0a0c13] border border-slate-700 text-white outline-none focus:border-purple-500"
                >
                  <option value="Steam">Steam</option>
                  <option value="Epic Games">Epic Games</option>
                  <option value="Riot Games">Riot Games</option>
                  <option value="Battle.net">Battle.net</option>
                  <option value="Rockstar Games">Rockstar Games</option>
                  <option value="Xbox / Microsoft Store">Xbox / Microsoft Store</option>
                  <option value="GOG">GOG</option>
                  <option value="Ubisoft Connect">Ubisoft Connect</option>
                  <option value="EA app">EA app</option>
                  <option value="Manual">Manual / Outro</option>
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-slate-300 font-semibold block">Caminho do executável (opcional)</label>
                <input
                  type="text"
                  value={manualExePath}
                  onChange={(e) => setManualExePath(e.target.value)}
                  placeholder="Ex: C:\Games\Valorant\VALORANT.exe"
                  className="w-full px-3 py-2 rounded-lg bg-[#0a0c13] border border-slate-700 text-white font-mono outline-none focus:border-purple-500"
                />
              </div>
            </div>

            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setIsAddGameModalOpen(false)}
                className="px-4 py-2 rounded-lg bg-slate-800 text-slate-300 text-xs font-semibold cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold cursor-pointer"
              >
                Salvar na Biblioteca
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

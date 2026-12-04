import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  TabId,
  SystemTweak,
  GameProfile,
  RestoreItem,
  OptimizationLevel,
} from './types';
import { initialTweaks } from './data/defaultTweaks';
import { initialHardwareTelemetry } from './services/hardwareService';
import { exportCompleteSolutionZip, downloadBlob } from './services/solutionExporter';
import { nativeBridge, NativeAgentStatus } from './services/nativeBridge';
import { useI18n } from './i18n';
import { AlertCircle, CheckCircle2, AlertTriangle, X, Terminal, ArrowRight } from 'lucide-react';

// Components
import { Header } from './components/Header';
import { Sidebar } from './components/Sidebar';

// Views
import { DashboardView } from './components/views/DashboardView';
import { BoostCenterView } from './components/views/BoostCenterView';
import { GameCenterView } from './components/views/GameCenterView';
import { HardwareMonitorView } from './components/views/HardwareMonitorView';
import { GpuHealthLabView } from './components/views/GpuHealthLabView';
import { PerformanceLabView } from './components/views/PerformanceLabView';
import { BenchmarkCenterView } from './components/views/BenchmarkCenterView';
import { DiagnosticsView } from './components/views/DiagnosticsView';
import { WindowsTweaksView } from './components/views/WindowsTweaksView';
import { DebloatView } from './components/views/DebloatView';
import { NetworkLabView } from './components/views/NetworkLabView';
import { GameNetworkAcceleratorView } from './components/views/GameNetworkAcceleratorView';
import { PeripheralTestView } from './components/views/PeripheralTestView';
import { DriverCenterView } from './components/views/DriverCenterView';
import { SoftwareHubView } from './components/views/SoftwareHubView';
import { RestoreCenterView } from './components/views/RestoreCenterView';
import { AiAssistantView } from './components/views/AiAssistantView';
import { DotnetSolutionView } from './components/views/DotnetSolutionView';
import { ProFeatureGate } from './components/views/ProFeatureGate';
import { AdminLicensesView } from './components/views/AdminLicensesView';

// Modals
import { BoostConfirmModal } from './components/modals/BoostConfirmModal';
import { GameProfileModal } from './components/modals/GameProfileModal';
import { UserProfileModal } from './components/modals/UserProfileModal';
import { LicenseActivationModal } from './components/modals/LicenseActivationModal';
import { DesktopGoogleAuthBridge } from './components/DesktopGoogleAuthBridge';
import { UserProfileProvider } from './contexts/UserProfileContext';
import { LicenseProvider, useLicense } from './contexts/LicenseContext';

interface NotificationState {
  type: 'error' | 'success' | 'warning';
  title?: string;
  message: string;
}

export default function App() {
  // Dedicated browser OAuth callback handoff for the installed Windows desktop app
  const desktopAuthParams = useMemo(() => {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    if (params.get('desktop_auth') === '1' && params.get('state')) {
      const parsedPort = Number(params.get('port') || '52194');
      return {
        state: params.get('state') || '',
        port: Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 52194,
      };
    }
    return null;
  }, []);

  if (desktopAuthParams) {
    return (
      <DesktopGoogleAuthBridge
        stateToken={desktopAuthParams.state}
        agentPort={desktopAuthParams.port}
      />
    );
  }

  return (
    <UserProfileProvider>
      <LicenseProvider>
        <PCControlMainApp />
      </LicenseProvider>
    </UserProfileProvider>
  );
}

const MANUAL_GAMES_STORAGE_KEY = 'pc_control_manual_games_v1';
const DETECTED_GAMES_STORAGE_KEY = 'pc_control_detected_games_v1';
const BASELINE_PROFILE_STORAGE_KEY = 'pc_control_baseline_profile_v1';

// System runtimes / anti-cheats that are never games or DLCs
const SYSTEM_TOOL_NON_GAME_REGEX =
  /\b(redistributables?|runtimes?|proton(?:\s*experimental|\s*hotfix|\s*\d+)?|steamworks\s*common|anti[\s-]?cheat|riot\s*vanguard|battleye|punkbuster|unreal\s*engine)\b/i;

// DLCs, expansions, packs, soundtracks, betas, chapters, and complementary game add-ons
const COMPLEMENT_OR_DLC_REGEX =
  /\b(dlcs?|season\s*pass|passe\s*de\s*temporada|battle\s*pass|passe\s*de\s*batalha|expansions?(?:\s*pass|\s*pack)?|expans[aã]o|expans[oõ]es|add[\s-]?ons?|complementos?|conte[uú]do\s*adicional|content\s*packs?|texture\s*packs?|hd\s*textures?|high[\s-]?res(?:olution)?\s*textures?|soundtracks?|original\s*soundtrack|trilha\s*sonora|ost|supporter\s*packs?|upgrade\s*packs?|deluxe\s*upgrade|edition\s*upgrade|cosmetic\s*packs?|bonus\s*content|art\s*books?|artbook|map\s*packs?|character\s*packs?|character\s*pass|fighters?\s*pass|year\s*\d+\s*pass|mission\s*packs?|story\s*packs?|starter\s*packs?|stuff\s*packs?|game\s*packs?|skin\s*packs?|weapon\s*packs?|voice\s*packs?|language\s*packs?|pacotes?(?:\s+de)?|pre[\s-]?order|demos?|playtests?|public\s*test|pts|betas?|test\s*servers?|test\s*application|dedicated\s*servers?|server\s*tools?|workshop\s*tools?|mod(?:ding)?\s*tools?|creation\s*kit|sdk|editors?|bundles?|episode\s*\d+|chapter\s*\d+|cap[ií]tulo\s*\d+)\b/i;

const PRO_FEATURE_META: Partial<Record<TabId, { name: string; description: string }>> = {
  'ai-assistant': {
    name: 'Assistente de IA',
    description: 'Converse com a IA treinada para responder diretamente suas dúvidas sobre jogos, Windows e hardware.',
  },
  'boost-center': {
    name: 'Central de Otimização (Boost)',
    description: 'Aplique perfis completos de otimização no Registro do Windows com backup do Perfil Atual e reversão garantida.',
  },
  'windows-tweaks': {
    name: 'Ajustes Avançados do Windows',
    description: 'Inspecione e aplique ajustes individuais de latência, energia e rede com auditoria de estado real.',
  },
  'performance-lab': {
    name: 'Laboratório de Desempenho',
    description: 'Meça FPS médio, 1% Low, frametime e micro-stuttering em sessões reais via PresentMon.',
  },
  benchmarks: {
    name: 'Central de Benchmarks',
    description: 'Compare estabilidade, carga térmica e pontuações antes e depois de cada otimização.',
  },
  'game-network-accelerator': {
    name: 'Acelerador de Rede para Jogos',
    description: 'Teste rotas, reduza jitter e otimize DNS e parâmetros de rede para seus jogos competitivos.',
  },
  'gpu-health': {
    name: 'Laboratório de Saúde da GPU',
    description: 'Monitore Hotspot, delta térmico, degradação de pasta térmica e sensores detalhados da placa de vídeo.',
  },
  'network-lab': {
    name: 'Laboratório de Rede',
    description: 'Execute testes avançados de latência, perda de pacotes, DNS e largura de banda externa.',
  },
  'software-hub': {
    name: 'Software Hub & Backup Pós-Formatação',
    description: 'Salve a lista de aplicativos na sua Conta Google e reinstale tudo em 1 clique após formatar o Windows.',
  },
};

function normalizeGameTitleForMatch(title: string): string {
  return title
    .replace(/[™®©]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function extractParentInstallFolder(exeOrPath?: string): string {
  if (!exeOrPath) return '';
  const clean = exeOrPath.replace(/\//g, '\\').trim().replace(/\\+$/, '');
  if (!clean) return '';
  if (/\.[a-z0-9]{2,5}$/i.test(clean)) {
    const idx = clean.lastIndexOf('\\');
    return idx > 2 ? clean.slice(0, idx).toLowerCase() : '';
  }
  return clean.toLowerCase();
}

function classifyGameComplements(rawGames: GameProfile[]): GameProfile[] {
  const cleaned = rawGames
    .filter((g) => g?.title && !SYSTEM_TOOL_NON_GAME_REGEX.test(g.title))
    .map((g) => ({
      ...g,
      isComplement: COMPLEMENT_OR_DLC_REGEX.test(g.title),
      parentGameTitle: undefined as string | undefined,
    }));

  // Evaluate shortest non-complement titles first so base games establish parent identity
  const sortedMainCandidates = cleaned
    .filter((g) => !g.isComplement)
    .sort((a, b) => a.title.length - b.title.length);

  const acceptedMains: Array<{
    game: GameProfile;
    normTitle: string;
    folder: string;
  }> = [];

  for (const item of sortedMainCandidates) {
    const normTitle = normalizeGameTitleForMatch(item.title);
    const folder = extractParentInstallFolder(item.executablePath);

    const matchedParent = acceptedMains.find((base) => {
      if (base.normTitle.length < 4 || base.normTitle === normTitle) return false;

      const samePlatform =
        base.game.platform.toLowerCase() === item.platform.toLowerCase();

      if (samePlatform && normTitle.startsWith(base.normTitle)) {
        const remainder = normTitle.slice(base.normTitle.length);
        if (/^(\s*[:\-–—/|]|\s+\()/.test(remainder)) {
          return true;
        }
      }

      if (
        folder &&
        base.folder &&
        folder === base.folder &&
        samePlatform &&
        item.title.length > base.game.title.length
      ) {
        return true;
      }

      return false;
    });

    if (matchedParent) {
      item.isComplement = true;
      item.parentGameTitle = matchedParent.game.title;
    } else {
      acceptedMains.push({ game: item, normTitle, folder });
    }
  }

  // Link regex-flagged DLCs/complements to their parent game when possible
  for (const item of cleaned) {
    if (!item.isComplement || item.parentGameTitle) continue;
    const normTitle = normalizeGameTitleForMatch(item.title);
    const parent = acceptedMains.find(
      (base) => base.normTitle.length >= 4 && normTitle.startsWith(base.normTitle)
    );
    if (parent) {
      item.parentGameTitle = parent.game.title;
    }
  }

  return cleaned;
}

export interface BaselineProfileSnapshot {
  capturedAt: string;
  appliedTweakIds: string[];
  totalInspected: number;
}

function normalizeLauncherPlatform(launcher: string): GameProfile['platform'] {
  const allowed: GameProfile['platform'][] = [
    'Steam',
    'Epic',
    'Epic Games',
    'Riot Games',
    'Battle.net',
    'Rockstar Games',
    'Xbox',
    'Xbox / Microsoft Store',
    'GOG',
    'Ubisoft Connect',
    'EA app',
    'Manual',
  ];
  const exact = allowed.find((item) => item.toLowerCase() === launcher.toLowerCase());
  if (exact) return exact;
  if (/riot/i.test(launcher)) return 'Riot Games';
  if (/battle\.?net|blizzard/i.test(launcher)) return 'Battle.net';
  if (/rockstar/i.test(launcher)) return 'Rockstar Games';
  if (/xbox|microsoft/i.test(launcher)) return 'Xbox / Microsoft Store';
  if (/epic/i.test(launcher)) return 'Epic Games';
  if (/ubisoft/i.test(launcher)) return 'Ubisoft Connect';
  if (/ea\b|electronic\s+arts/i.test(launcher)) return 'EA app';
  if (/gog/i.test(launcher)) return 'GOG';
  if (/steam/i.test(launcher)) return 'Steam';
  return 'Manual';
}

function PCControlMainApp() {
  const { t } = useI18n();
  const { isPro, isTabLocked, openActivationModal } = useLicense();
  const [currentTab, setCurrentTab] = useState<TabId>('dashboard');
  const [telemetry, setTelemetry] = useState(initialHardwareTelemetry);
  const [tweaks, setTweaks] = useState<SystemTweak[]>(() =>
    initialTweaks.map((tweak) => ({
      ...tweak,
      currentValue: 'Não consultado',
      registryState: 'Não consultado',
      registryDiagnostic: 'Aguardando conexão autenticada com o agente Windows.',
      canApply: false,
      canRestore: false,
      isUndeterminable: true,
    }))
  );
  const [games, setGames] = useState<GameProfile[]>(() => {
    try {
      const saved = localStorage.getItem(DETECTED_GAMES_STORAGE_KEY);
      const parsed = saved ? JSON.parse(saved) : [];
      if (!Array.isArray(parsed)) return [];
      return classifyGameComplements(parsed as GameProfile[]);
    } catch {
      return [];
    }
  });
  const [manualGames, setManualGames] = useState<GameProfile[]>(() => {
    try {
      const saved = localStorage.getItem(MANUAL_GAMES_STORAGE_KEY);
      const parsed = saved ? JSON.parse(saved) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  const [isScanningGames, setIsScanningGames] = useState(false);
  const gameDiscoveryInFlight = useRef(false);
  const [agentStatus, setAgentStatus] = useState<NativeAgentStatus>(nativeBridge.getStatus());

  // Restore records: strictly no fake entries. Loaded from local storage or empty.
  const [restoreItems, setRestoreItems] = useState<RestoreItem[]>(() => {
    try {
      const saved = localStorage.getItem('pc_control_restore_records');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const [notification, setNotification] = useState<NotificationState | null>(null);
  const [isBoostModalOpen, setIsBoostModalOpen] = useState<boolean>(false);
  const [pendingBoostLevel, setPendingBoostLevel] = useState<OptimizationLevel>('balanced');
  const [gameProfileToEdit, setGameProfileToEdit] = useState<GameProfile | null>(null);
  const [isRefreshingTweakStates, setIsRefreshingTweakStates] = useState(false);
  const [tweakInspectionSummary, setTweakInspectionSummary] = useState('Aguardando consulta autenticada do Registro.');
  const tweakInspectionInFlight = useRef(false);
  const [baselineProfile, setBaselineProfile] = useState<BaselineProfileSnapshot | null>(() => {
    try {
      const saved = localStorage.getItem(BASELINE_PROFILE_STORAGE_KEY);
      if (!saved) return null;
      const parsed = JSON.parse(saved);
      if (parsed && Array.isArray(parsed.appliedTweakIds) && typeof parsed.capturedAt === 'string') {
        return parsed as BaselineProfileSnapshot;
      }
      return null;
    } catch {
      return null;
    }
  });

  useEffect(() => {
    try {
      if (baselineProfile) {
        localStorage.setItem(BASELINE_PROFILE_STORAGE_KEY, JSON.stringify(baselineProfile));
      }
    } catch {
      // ignore storage errors
    }
  }, [baselineProfile]);

  const openBoostModalForLevel = (level: OptimizationLevel = 'balanced') => {
    if (!isPro) {
      openActivationModal();
      return;
    }
    setPendingBoostLevel(level);
    setIsBoostModalOpen(true);
  };

  const handleRefreshTweakStates = async () => {
    if (tweakInspectionInFlight.current) return;
    tweakInspectionInFlight.current = true;
    setIsRefreshingTweakStates(true);
    setTweakInspectionSummary('Consultando os ajustes em modo somente leitura...');

    try {
      const result = await nativeBridge.inspectRegistryTweaks();
      if (!result.success) {
        const message = result.error === 'AGENT_DISCONNECTED'
          ? 'Agente Windows desconectado ou não autenticado; nenhum estado foi presumido.'
          : `Falha na consulta do Registro: ${result.error || 'erro desconhecido'}`;
        setTweaks((previous) => previous.map((item) => ({
          ...item,
          canApply: false,
          canRestore: false,
          registryState: 'Consulta indisponível',
          registryDiagnostic: message,
          isUndeterminable: true,
        })));
        setTweakInspectionSummary(message);
        return;
      }

      const byId = new Map(result.inspections.map((item) => [item.tweakId.toLowerCase(), item]));
      setTweaks((previous) => previous.map((item) => {
        const inspection = byId.get(item.id.toLowerCase());
        if (!inspection) {
          return {
            ...item,
            canApply: false,
            canRestore: false,
            registryState: 'Não encontrado no catálogo nativo',
            registryDiagnostic: 'Este item não foi retornado pelo catálogo autorizado do agente.',
            isUndeterminable: true,
          };
        }

        const absenceLabel = inspection.absenceKind === 'ChaveAusente'
          ? 'Chave ausente'
          : inspection.absenceKind === 'ValorAusenteChaveVazia'
            ? 'Valor ausente; chave vazia'
            : inspection.absenceKind === 'ValorAusenteChaveComConteudo'
              ? 'Valor ausente; chave contém outros dados'
              : 'Valor não informado';
        return {
          ...item,
          isApplied: inspection.state === 'Ativo',
          currentValue: inspection.currentValue ?? absenceLabel,
          registryState: inspection.state,
          registryDiagnostic: inspection.diagnosticDetail || '',
          actualRegistryKind: inspection.actualValueKind || 'N/D',
          expectedRegistryKind: inspection.expectedValueKind,
          canApply: inspection.canApply,
          canRestore: inspection.canRestore,
          isUndeterminable: inspection.isUndeterminable,
        };
      }));

      const activeIds = result.inspections
        .filter((item) => item.state === 'Ativo')
        .map((item) => item.tweakId);
      setBaselineProfile((existing) =>
        existing ?? {
          capturedAt: new Date().toLocaleString('pt-BR', {
            day: '2-digit',
            month: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
          }),
          appliedTweakIds: activeIds,
          totalInspected: result.inspections.length,
        }
      );

      const active = activeIds.length;
      const inactive = result.inspections.filter((item) => item.state === 'Inativo').length;
      const custom = result.inspections.filter((item) => item.state === 'Personalizado').length;
      const blocked = result.inspections.filter((item) =>
        item.isUndeterminable || item.state === 'Acesso Negado' || item.state === 'Erro de Leitura'
      ).length;
      setTweakInspectionSummary(
        `Leitura confirmada: ${result.inspections.length} ajustes — ${active} ativos, ${inactive} inativos, ${custom} personalizados e ${blocked} com estado indeterminável/bloqueado. Nenhuma chave foi gravada.`
      );
    } catch (error: any) {
      const message = `Erro ao consultar o Registro: ${error?.message || 'falha inesperada'}`;
      setTweakInspectionSummary(message);
      setTweaks((previous) => previous.map((item) => ({
        ...item,
        canApply: false,
        canRestore: false,
        registryState: 'Erro de consulta',
        registryDiagnostic: message,
        isUndeterminable: true,
      })));
    } finally {
      tweakInspectionInFlight.current = false;
      setIsRefreshingTweakStates(false);
    }
  };

  useEffect(() => {
    try {
      localStorage.setItem('pc_control_restore_records', JSON.stringify(restoreItems));
    } catch (e) {
      console.warn('Failed to persist restore records:', e);
    }
  }, [restoreItems]);

  useEffect(() => {
    const unsubscribe = nativeBridge.subscribe((status) => {
      setAgentStatus(status);
      if (!status.isConnected) {
        setTelemetry(initialHardwareTelemetry);
        setTweakInspectionSummary('Agente Windows desconectado; aplicação e restauração ficam bloqueadas até nova consulta.');
        setTweaks((previous) => previous.map((item) => ({
          ...item,
          canApply: false,
          canRestore: false,
        })));
      } else {
        void handleRefreshTweakStates();
      }
    });

    // Re-check authentication periodically without overloading the local agent.
    const connectionInterval = setInterval(() => {
      void nativeBridge.checkConnection();
    }, 8000);

    let telemetryRefreshInFlight = false;
    const interval = setInterval(async () => {
      if (!nativeBridge.getStatus().isConnected || telemetryRefreshInFlight) return;

      telemetryRefreshInFlight = true;
      try {
        const real = await nativeBridge.fetchRealTelemetry();
        if (real) {
          // Compute an honest health score exclusively from measured real sensors
          let score = 100;
          let measuredSignals = 0;
          if (real.ram.totalGB > 0) {
            measuredSignals++;
            if (real.ram.percentage >= 90) score -= 20;
            else if (real.ram.percentage >= 80) score -= 10;
          }
          if (real.cpu.load > 0 || real.cpu.cores > 0) {
            measuredSignals++;
            if (real.cpu.load >= 90) score -= 12;
          }
          if (real.cpu.temperatureAvailable && real.cpu.temperature > 0) {
            measuredSignals++;
            if (real.cpu.temperature >= 90) score -= 22;
            else if (real.cpu.temperature >= 80) score -= 10;
          }
          if (real.gpu.temperatureAvailable && real.gpu.temperature > 0) {
            measuredSignals++;
            if (real.gpu.temperature >= 88) score -= 18;
            else if (real.gpu.temperature >= 80) score -= 8;
          }
          const sysDisk = real.disks.find((d) => d.isSystemDisk && d.capacityGB > 0) ?? real.disks.find((d) => d.capacityGB > 0);
          if (sysDisk && sysDisk.capacityGB > 0) {
            measuredSignals++;
            const freePct = (sysDisk.freeSpaceGB / sysDisk.capacityGB) * 100;
            if (freePct < 8) score -= 15;
            else if (freePct < 15) score -= 7;
          }
          setTelemetry({
            ...real,
            overallScore: measuredSignals > 0 ? Math.max(20, Math.min(100, Math.round(score))) : 0,
          });
        }
      } catch (error) {
        // A temporary sensor/agent failure must not create an unhandled rejection
        // from the polling timer or stop future telemetry refresh attempts.
        console.warn('Falha temporária ao atualizar a telemetria do hardware:', error);
      } finally {
        telemetryRefreshInFlight = false;
      }
    // Atualiza os sensores reais a cada 1,5 segundo, sem sobrepor consultas lentas.
    }, 1500);

    return () => {
      unsubscribe();
      clearInterval(connectionInterval);
      clearInterval(interval);
    };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(MANUAL_GAMES_STORAGE_KEY, JSON.stringify(manualGames));
    } catch (e) {
      console.warn('Failed to persist manual games:', e);
    }
  }, [manualGames]);

  useEffect(() => {
    try {
      localStorage.setItem(DETECTED_GAMES_STORAGE_KEY, JSON.stringify(games));
    } catch {
      // ignore storage errors
    }
  }, [games]);

  const refreshInstalledGames = useCallback(async (force = false) => {
    if (!nativeBridge.getStatus().isConnected) {
      return;
    }
    if (gameDiscoveryInFlight.current) return;
    gameDiscoveryInFlight.current = true;
    setIsScanningGames(true);
    try {
      const found = await nativeBridge.discoverInstalledGames(force);
      if (!found) return;
      const mapped: GameProfile[] = classifyGameComplements(
        found
          .filter((game) => game.isInstalled && game.title && !SYSTEM_TOOL_NON_GAME_REGEX.test(game.title))
          .map((game, index) => ({
            id: `installed-${game.launcher.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${game.appId || index}`,
            title: game.title,
            platform: normalizeLauncherPlatform(game.launcher),
            executablePath: game.executablePath || game.installLocation || '',
            coverImage:
              game.coverImageUrl ||
              (game.launcher === 'Steam' && /^\d+$/.test(game.appId)
                ? `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${game.appId}/header.jpg`
                : ''),
            processPriority: 'Normal',
            cpuAffinity: 'Todos',
            gpuPreference: 'Alto Desempenho',
            powerProfile: 'Equilibrado',
            monitorFps: true,
            monitorTemps: true,
            boostEnabled: false,
          }))
      );
      setGames((previous) => mapped.map((detected) => {
        const existing = previous.find((game) => game.id === detected.id);
        if (!existing) return detected;
        return {
          ...detected,
          coverImage: detected.coverImage || existing.coverImage,
          processPriority: existing.processPriority,
          cpuAffinity: existing.cpuAffinity,
          gpuPreference: existing.gpuPreference,
          powerProfile: existing.powerProfile,
          monitorFps: existing.monitorFps,
          monitorTemps: existing.monitorTemps,
          boostEnabled: existing.boostEnabled,
          averageFps: existing.averageFps,
          lastPlayed: existing.lastPlayed,
        };
      }));
    } catch (error) {
      console.warn('Falha temporária ao atualizar a lista de jogos instalados:', error);
    } finally {
      gameDiscoveryInFlight.current = false;
      setIsScanningGames(false);
    }
  }, []);

  useEffect(() => {
    if (!agentStatus.isConnected) {
      // Preserve last known installed games across brief reconnects instead of wiping the library.
      return;
    }
    void refreshInstalledGames(true);
  }, [agentStatus.isConnected, refreshInstalledGames]);

  const allGames = useMemo(() => {
    const seen = new Set<string>();
    const combined: GameProfile[] = [];
    for (const g of [...games, ...manualGames]) {
      const key = `${g.title.trim().toLowerCase()}|${g.platform.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      combined.push(g);
    }
    return classifyGameComplements(combined);
  }, [games, manualGames]);

  const handleAddManualGame = (newGame: GameProfile) => {
    setManualGames((prev) => [newGame, ...prev]);
    setNotification({
      type: 'success',
      message: `${newGame.title} adicionado à sua biblioteca local de jogos.`,
    });
  };

  const handleRemoveManualGame = (gameId: string) => {
    setManualGames((prev) => prev.filter((g) => g.id !== gameId));
  };

  // Toggle single tweak with authentic Windows Registry catalog verification
  const handleToggleTweak = async (id: string) => {
    const target = tweaks.find((tweak) => tweak.id === id);
    if (!target) return;

    const nextApplied = !target.isApplied;

    if (nextApplied) {
      if (target.canApply !== true) {
        setNotification({
          type: 'warning',
          title: 'Ajuste bloqueado por segurança',
          message: target.registryDiagnostic || 'A aplicação exige leitura confirmada de um estado padrão/inativo conhecido.',
        });
        return;
      }
      const res = await nativeBridge.applyRegistryTweak(
        target.id,
        target.registryKey || '',
        target.valueName || 'TargetDword',
        target.targetRawValue ?? 1,
        target.valueKind || 'DWord'
      );

      if (!res.success) {
        if (res.error === 'AGENT_DISCONNECTED') {
          setNotification({
            type: 'error',
            title: t.common.agentDisconnectedAlert,
            message: t.common.agentDisconnectedDesc,
          });
        } else {
          setNotification({
            type: 'error',
            message: `${t.common.tweakExecutionFailed} (${res.error || 'Unknown'})`,
          });
        }
        await handleRefreshTweakStates();
        return;
      }

      const newRestore: RestoreItem = {
        id: `rest-${Date.now()}-${target.id}`,
        tweakId: target.id,
        operationId: res.operationId,
        registryKey: target.registryKey,
        valueName: target.valueName || 'TargetDword',
        valueKind: res.valueKind || target.valueKind || 'DWord',
        wasInitiallyAbsent: !!res.wasInitiallyAbsent,
        keyCreatedByApp: !!res.keyCreatedByApp,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        actionName: target.name,
        component: target.category.toUpperCase(),
        previousValue: res.wasInitiallyAbsent
          ? '[Originalmente Inexistente]'
          : res.previousValue || target.currentValue,
        newValue: res.verifiedValue || target.recommendedValue,
        reversible: target.reversible,
        userInitiated: true,
      };

      setRestoreItems((r) => [newRestore, ...r]);
      await handleRefreshTweakStates();
      setNotification({
        type: 'success',
        message: `${target.name}: ${t.common.tweakAppliedSuccess}`,
      });
    } else {
      if (target.canRestore !== true) {
        setNotification({
          type: 'warning',
          title: 'Restauração indisponível',
          message: target.registryDiagnostic || 'Não existe uma operação confiável pendente para restaurar este ajuste.',
        });
        return;
      }
      const existingRecord = restoreItems.find(
        (r) => r.tweakId === target.id || r.actionName === target.name
      );

      const res = await nativeBridge.restoreRegistryTweak(
        target.id,
        existingRecord?.operationId
      );

      if (!res.success) {
        if (res.error === 'AGENT_DISCONNECTED') {
          setNotification({
            type: 'error',
            title: t.common.agentDisconnectedAlert,
            message: t.common.agentDisconnectedDesc,
          });
        } else {
          setNotification({
            type: 'error',
            message: `${t.common.tweakExecutionFailed} (${res.error || 'Unknown'})`,
          });
        }
        await handleRefreshTweakStates();
        return;
      }

      setRestoreItems((r) =>
        r.filter((item) => item.tweakId !== target.id && item.actionName !== target.name)
      );
      await handleRefreshTweakStates();
      setNotification({
        type: 'success',
        message: `${target.name}: ${t.common.tweakRestoredSuccess}`,
      });
    }
  };

  // Apply all tweaks of a level
  const handleApplyAllLevel = async (level: OptimizationLevel) => {
    if (!agentStatus.isConnected) {
      setNotification({
        type: 'error',
        title: t.common.agentDisconnectedAlert,
        message: t.common.agentDisconnectedDesc,
      });
      return;
    }

    const appliedIds: string[] = [];
    const failedApplyMessages: string[] = [];
    const blockedIds: string[] = [];

    for (const item of tweaks) {
      const shouldApply =
        level === 'advanced'
          ? true
          : level === 'balanced'
          ? item.level === 'conservative' || item.level === 'balanced'
          : item.level === 'conservative';

      if (shouldApply && !item.isApplied && item.canApply !== true) {
        blockedIds.push(item.id);
        continue;
      }

      if (shouldApply && !item.isApplied && item.canApply === true) {
        const res = await nativeBridge.applyRegistryTweak(
          item.id,
          item.registryKey || '',
          item.valueName || 'TargetDword',
          item.targetRawValue ?? 1,
          item.valueKind || 'DWord'
        );

        if (res.success) {
          appliedIds.push(item.id);
          const newRestore: RestoreItem = {
            id: `rest-${Date.now()}-${item.id}`,
            tweakId: item.id,
            operationId: res.operationId,
            registryKey: item.registryKey,
            valueName: item.valueName || 'TargetDword',
            valueKind: res.valueKind || item.valueKind || 'DWord',
            wasInitiallyAbsent: !!res.wasInitiallyAbsent,
            keyCreatedByApp: !!res.keyCreatedByApp,
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            actionName: item.name,
            component: item.category.toUpperCase(),
            previousValue: res.wasInitiallyAbsent
              ? '[Originalmente Inexistente]'
              : res.previousValue || item.currentValue,
            newValue: res.verifiedValue || item.recommendedValue,
            reversible: item.reversible,
            userInitiated: true,
          };
          setRestoreItems((r) => [newRestore, ...r]);
        } else {
          failedApplyMessages.push(`${item.name}: ${res.error || 'falha sem confirmação do agente'}`);
        }
      }
    }

    if (appliedIds.length > 0) {
      await handleRefreshTweakStates();
      if (failedApplyMessages.length > 0 || blockedIds.length > 0) {
        setNotification({
          type: 'warning',
          title: 'Aplicação parcial do perfil',
          message: `${appliedIds.length} aplicados e verificados; ${failedApplyMessages.length} falharam; ${blockedIds.length} bloqueados por estado não elegível. ${failedApplyMessages.slice(0, 3).join(' | ')}`,
        });
      } else {
        setNotification({
          type: 'success',
          message: `${appliedIds.length} otimizações verificadas e aplicadas no Registro do Windows.`,
        });
      }
    } else if (failedApplyMessages.length > 0 || blockedIds.length > 0) {
      await handleRefreshTweakStates();
      setNotification({
        type: 'warning',
        title: 'Nenhum ajuste aplicado',
        message: `${failedApplyMessages.length} falhas e ${blockedIds.length} ajustes bloqueados. Atualize os estados e confira os diagnósticos antes de tentar novamente. ${failedApplyMessages.slice(0, 3).join(' | ')}`,
      });
    }
  };

  // Restore all tweaks to default with strict failure tracking and record preservation
  const handleRestoreAll = async () => {
    if (!agentStatus.isConnected) {
      setNotification({
        type: 'error',
        title: t.common.agentDisconnectedAlert,
        message: t.common.agentDisconnectedDesc,
      });
      return;
    }

    const restoredIds: string[] = [];
    const restoredActionNames = new Set<string>();
    const failedIds: string[] = [];

    for (const item of tweaks) {
      if (item.isApplied) {
        if (item.canRestore !== true) {
          failedIds.push(item.id);
          continue;
        }
        const existingRecord = restoreItems.find(
          (r) => r.tweakId === item.id || r.actionName === item.name
        );

        const res = await nativeBridge.restoreRegistryTweak(
          item.id,
          existingRecord?.operationId
        );

        if (res.success && res.verified) {
          restoredIds.push(item.id);
          restoredActionNames.add(item.name);
        } else {
          failedIds.push(item.id);
        }
      }
    }

    if (restoredIds.length > 0) {
      setTweaks((prev) =>
        prev.map((tweak) => (restoredIds.includes(tweak.id) ? { ...tweak, isApplied: false } : tweak))
      );
    }

    // Remove ONLY confirmed restored tweaks from history; preserve failed records intact
    setRestoreItems((prev) => prev.filter((item) => !restoredActionNames.has(item.actionName)));
    await handleRefreshTweakStates();

    if (failedIds.length > 0 && restoredIds.length > 0) {
      setNotification({
        type: 'warning',
        title: 'Restauração Parcial',
        message: t.restoreCenter.partialRestoreWarning
          .replace('{success}', String(restoredIds.length))
          .replace('{failed}', String(failedIds.length)),
      });
    } else if (failedIds.length > 0 && restoredIds.length === 0) {
      setNotification({
        type: 'error',
        title: 'Falha na Restauração',
        message: t.restoreCenter.restoreFailedAll.replace('{count}', String(failedIds.length)),
      });
    } else if (restoredIds.length > 0 && failedIds.length === 0) {
      setNotification({
        type: 'success',
        message: t.restoreCenter.restoreAllComplete.replace('{count}', String(restoredIds.length)),
      });
    }
  };

  // Rollback single item or full backup from Restore Center
  const handleRollbackItem = async (id: string) => {
    if (!agentStatus.isConnected) {
      setNotification({
        type: 'error',
        title: t.common.agentDisconnectedAlert,
        message: t.common.agentDisconnectedDesc,
      });
      return;
    }

    const item = restoreItems.find((r) => r.id === id);
    if (!item) return;

    // Handle full supported-settings backup file restoration
    if (item.component === 'REGISTRY BACKUP' && item.snapshotFilePath) {
      const verify = await nativeBridge.verifySnapshotIntegrity(item.snapshotFilePath);
      if (!verify.success || !verify.isValid) {
        setNotification({
          type: 'error',
          title: 'Falha de Integridade SHA-256',
          message: verify.error || 'O arquivo de backup falhou na verificação de integridade ou whitelist.',
        });
        return;
      }

      const snapRes = await nativeBridge.restoreRegistrySnapshot(item.snapshotFilePath);
      if (!snapRes.success) {
        setNotification({
          type: snapRes.partialSuccess ? 'warning' : 'error',
          title: snapRes.partialSuccess ? 'Restauração Parcial do Backup' : 'Falha na Restauração do Backup',
          message:
            snapRes.error ||
            `Restauradas: ${snapRes.restoredKeysCount ?? 0}, Falhas: ${snapRes.failedKeysCount ?? 0}`,
        });
        return;
      }

      setNotification({
        type: 'success',
        message: `Backup restaurado e verificado com sucesso (${snapRes.restoredKeysCount ?? 0} chaves).`,
      });
      return;
    }

    const matchedTweak = tweaks.find(
      (tweak) => tweak.id === item.tweakId || tweak.name === item.actionName
    );
    const targetTweakId = item.tweakId || matchedTweak?.id || '';

    const res = await nativeBridge.restoreRegistryTweak(
      targetTweakId,
      item.operationId
    );

    if (!res.success || !res.verified) {
      setNotification({
        type: 'error',
        message: `${t.common.tweakExecutionFailed}: ${res.error || 'Erro no Agente Windows'}`,
      });
      return;
    }

    if (matchedTweak) {
      setTweaks((prev) =>
        prev.map((tweak) => (tweak.id === matchedTweak.id ? { ...tweak, isApplied: false } : tweak))
      );
    }

    setRestoreItems((prev) => prev.filter((r) => r.id !== id));
    await handleRefreshTweakStates();
    setNotification({
      type: 'success',
      message: `${item.actionName}: ${t.common.tweakRestoredSuccess}`,
    });
  };

  // Real Backup of Supported Registry Settings (Canonical SHA-256)
  const handleCreateSnapshot = async () => {
    if (!agentStatus.isConnected) {
      setNotification({
        type: 'error',
        title: t.restoreCenter.snapshotUnavailableTitle,
        message: t.restoreCenter.snapshotUnavailableDesc,
      });
      return;
    }

    const res = await nativeBridge.createRegistrySnapshot();
    if (!res.success) {
      setNotification({
        type: 'error',
        title: t.restoreCenter.snapshotFailed,
        message: res.error || 'Falha ao comunicar com o serviço de backup dos ajustes suportados.',
      });
      return;
    }

    const readFailures = res.readFailuresCount ?? 0;
    const snapshotIsComplete = res.isComplete !== false && readFailures === 0;
    const snapItem: RestoreItem = {
      id: res.snapshotId || `snap-${Date.now()}`,
      snapshotFilePath: res.filePath,
      checksumSha256: res.checksumSha256,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      actionName: `Backup dos Ajustes Suportados (${res.filePath ? res.filePath.split('\\').pop() : 'HKLM+HKCU'})`,
      component: 'REGISTRY BACKUP',
      previousValue: res.checksumSha256
        ? `SHA-256: ${res.checksumSha256.substring(0, 16)}...`
        : 'Estado Original Capturado',
      newValue: `${res.capturedKeysCount ?? 0} chaves · ${res.fileSizeBytes ? (res.fileSizeBytes / 1024).toFixed(1) : '0'} KB`,
      reversible: snapshotIsComplete,
      userInitiated: true,
    };
    setRestoreItems((prev) => [snapItem, ...prev]);
    if (res.isComplete === false || readFailures > 0) {
      setNotification({
        type: 'warning',
        title: 'Backup criado, mas incompleto',
        message: `O arquivo foi gravado e teve sua integridade verificada, mas ${readFailures} item(ns) não puderam ser lidos. Ele foi mantido, mas o agente bloqueará a restauração padrão desse backup incompleto por segurança.`,
      });
    } else {
      setNotification({
        type: 'success',
        message: `${t.restoreCenter.snapshotCreatedSuccess}`,
      });
    }
  };

  // Apply diagnostic fix with verified registry execution and restore record
  const handleApplyDiagnosticFix = async (
    tweakId: string,
    issueTitle: string,
    component: string
  ): Promise<{ success: boolean; error?: string }> => {
    if (!agentStatus.isConnected) {
      setNotification({
        type: 'error',
        title: t.common.agentDisconnectedAlert,
        message: t.diagnostics.agentRequiredDiag,
      });
      return { success: false, error: 'AGENT_DISCONNECTED' };
    }

    const target = tweaks.find((tw) => tw.id === tweakId);
    if (!target) {
      return { success: false, error: 'Configuração não encontrada no catálogo de otimizações.' };
    }

    const res = await nativeBridge.applyRegistryTweak(
      target.id,
      target.registryKey || '',
      target.valueName || 'TargetDword',
      target.targetRawValue ?? 1,
      target.valueKind || 'DWord'
    );

    if (!res.success) {
      setNotification({
        type: 'error',
        title: t.diagnostics.fixFailed,
        message: res.error || 'Erro na chamada com o Agente Windows',
      });
      return { success: false, error: res.error };
    }

    const newRestore: RestoreItem = {
      id: `rest-${Date.now()}-${target.id}`,
      tweakId: target.id,
      registryKey: target.registryKey,
      valueName: target.valueName || 'TargetDword',
      valueKind: res.valueKind || target.valueKind || 'DWord',
      wasInitiallyAbsent: !!res.wasInitiallyAbsent,
      keyCreatedByApp: !!res.keyCreatedByApp,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      actionName: `${issueTitle} (${target.name})`,
      component: component.toUpperCase(),
      previousValue: res.wasInitiallyAbsent
        ? '[Originalmente Inexistente]'
        : res.previousValue || target.currentValue,
      newValue: res.verifiedValue || target.recommendedValue,
      reversible: target.reversible,
      userInitiated: true,
    };

    setRestoreItems((prev) => [newRestore, ...prev]);
    setTweaks((prev) =>
      prev.map((tw) => (tw.id === target.id ? { ...tw, isApplied: true } : tw))
    );

    setNotification({
      type: 'success',
      message: `${issueTitle}: ${t.common.tweakAppliedSuccess}`,
    });

    return { success: true };
  };

  const handleCaptureBaselineProfile = () => {
    const activeIds = tweaks.filter((tw) => tw.isApplied).map((tw) => tw.id);
    const snapshot: BaselineProfileSnapshot = {
      capturedAt: new Date().toLocaleString('pt-BR', {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      }),
      appliedTweakIds: activeIds,
      totalInspected: tweaks.length,
    };
    setBaselineProfile(snapshot);
    setNotification({
      type: 'success',
      title: 'Perfil Atual salvo',
      message: `Configuração atual registrada (${activeIds.length} ajuste(s) ativo(s)). Você pode voltar a este estado a qualquer momento.`,
    });
  };

  const handleRestoreBaselineProfile = async () => {
    if (!agentStatus.isConnected) {
      setNotification({
        type: 'error',
        title: t.common.agentDisconnectedAlert,
        message: t.common.agentDisconnectedDesc,
      });
      return;
    }

    const originalSet = new Set((baselineProfile?.appliedTweakIds ?? []).map((id) => id.toLowerCase()));
    let restoredCount = 0;
    let reappliedCount = 0;
    let failedCount = 0;

    for (const item of tweaks) {
      const shouldBeActive = originalSet.has(item.id.toLowerCase());
      if (item.isApplied && !shouldBeActive) {
        if (item.canRestore !== true) {
          failedCount++;
          continue;
        }
        const existingRecord = restoreItems.find(
          (r) => r.tweakId === item.id || r.actionName === item.name
        );
        const res = await nativeBridge.restoreRegistryTweak(item.id, existingRecord?.operationId);
        if (res.success && res.verified) {
          restoredCount++;
          setRestoreItems((prev) => prev.filter((r) => r.tweakId !== item.id && r.actionName !== item.name));
        } else {
          failedCount++;
        }
      } else if (!item.isApplied && shouldBeActive && item.canApply === true) {
        const res = await nativeBridge.applyRegistryTweak(
          item.id,
          item.registryKey || '',
          item.valueName || 'TargetDword',
          item.targetRawValue ?? 1,
          item.valueKind || 'DWord'
        );
        if (res.success) reappliedCount++;
        else failedCount++;
      }
    }

    await handleRefreshTweakStates();

    if (restoredCount === 0 && reappliedCount === 0 && failedCount === 0) {
      setNotification({
        type: 'success',
        message: 'O Windows já está exatamente igual ao seu Perfil Atual salvo.',
      });
    } else if (failedCount > 0) {
      setNotification({
        type: 'warning',
        title: 'Restauração parcial do Perfil Atual',
        message: `${restoredCount + reappliedCount} ajuste(s) voltaram ao estado original; ${failedCount} não puderam ser revertidos automaticamente.`,
      });
    } else {
      setNotification({
        type: 'success',
        title: 'Perfil Atual restaurado',
        message: `${restoredCount + reappliedCount} ajuste(s) retornaram ao estado original salvo antes das otimizações.`,
      });
    }
  };

  const handleConfirmBoost = () => {
    setIsBoostModalOpen(false);
    void handleApplyAllLevel(pendingBoostLevel);
  };

  const handleSaveGameProfile = (updated: GameProfile) => {
    setGames((prev) => prev.map((g) => (g.id === updated.id ? updated : g)));
    setManualGames((prev) => prev.map((g) => (g.id === updated.id ? updated : g)));
    setNotification({
      type: 'warning',
      message: `${updated.title}: preferências guardadas apenas nesta sessão. Elas ainda não foram aplicadas ao processo do jogo ou ao plano de energia do Windows.`,
    });
  };

  const handleDownloadSolution = async () => {
    try {
      const blob = await exportCompleteSolutionZip();
      downloadBlob(blob, 'PCControlUltimate_DotNet10_Solution.zip');
    } catch (err) {
      console.error('Error generating solution zip:', err);
    }
  };

  const appliedTweaksCount = tweaks.filter((tweak) => tweak.isApplied).length;
  const pendingTweaks = tweaks.filter((tweak) => {
    if (tweak.isApplied || tweak.canApply !== true) return false;
    if (pendingBoostLevel === 'advanced') return true;
    if (pendingBoostLevel === 'balanced') {
      return tweak.level === 'conservative' || tweak.level === 'balanced';
    }
    return tweak.level === 'conservative';
  });

  const isCurrentTabProLocked = isTabLocked(currentTab);
  const lockedMeta = PRO_FEATURE_META[currentTab];

  return (
    <div className="flex flex-col h-screen bg-[#07090e] text-slate-100 font-sans overflow-hidden select-none">
      <Header
        currentTab={currentTab}
        onNavigate={setCurrentTab}
        onOpenBoostModal={() => openBoostModalForLevel('balanced')}
        isSimulatedMode={!agentStatus.isConnected}
        onDownloadSolution={handleDownloadSolution}
        overallScore={telemetry.overallScore}
        onNotify={setNotification}
      />

      <div className="flex-1 flex overflow-hidden relative">
        <Sidebar
          currentTab={currentTab}
          onSelectTab={setCurrentTab}
          appliedTweaksCount={appliedTweaksCount}
          ramTelemetry={telemetry.ram}
          isAgentConnected={agentStatus.isConnected}
        />

        <main className="flex-1 overflow-y-auto p-4 lg:p-6 bg-[#080a11]">
          {notification && (
            <div
              className={`mb-5 p-4 rounded-xl border flex items-start justify-between gap-3 text-xs animate-scale-in shadow-xl ${
                notification.type === 'error'
                  ? 'bg-[#1e1115] border-rose-500/60 text-rose-200'
                  : notification.type === 'warning'
                  ? 'bg-[#221c11] border-amber-500/60 text-amber-200'
                  : 'bg-[#101c18] border-emerald-500/60 text-emerald-200'
              }`}
            >
              <div className="flex items-start gap-3">
                {notification.type === 'error' ? (
                  <AlertCircle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                ) : notification.type === 'warning' ? (
                  <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                ) : (
                  <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
                )}
                <div className="space-y-1">
                  {notification.title && (
                    <div className="font-bold text-sm text-white">
                      {notification.title}
                    </div>
                  )}
                  <p className="leading-relaxed">{notification.message}</p>
                  {notification.type === 'error' && !agentStatus.isConnected && (
                    <div className="pt-2 flex items-center gap-3">
                      <button
                        onClick={() => setCurrentTab('dotnet-solution')}
                        className="px-3 py-1 rounded bg-purple-600/30 hover:bg-purple-600/50 text-purple-200 border border-purple-400/40 text-[11px] font-bold cursor-pointer transition-colors flex items-center gap-1.5"
                      >
                        <Terminal className="w-3.5 h-3.5" />
                        <span>Ver Código do Agente C# .NET 10</span>
                        <ArrowRight className="w-3 h-3" />
                      </button>
                    </div>
                  )}
                </div>
              </div>

              <button
                onClick={() => setNotification(null)}
                className="text-slate-400 hover:text-white font-bold text-base cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {isCurrentTabProLocked ? (
            <ProFeatureGate
              featureName={lockedMeta?.name || 'Módulo PRO'}
              featureDescription={
                lockedMeta?.description ||
                'Este módulo avançado faz parte da versão PRO do PC Control Ultimate.'
              }
              onBackToDashboard={() => setCurrentTab('dashboard')}
            />
          ) : (
            <>
              {currentTab === 'dashboard' && (
                <DashboardView
                  telemetry={telemetry}
                  onNavigate={setCurrentTab}
                  onOpenBoostModal={() => openBoostModalForLevel('balanced')}
                  isAgentConnected={agentStatus.isConnected}
                  isElevated={agentStatus.isElevated}
                />
              )}

              {currentTab === 'boost-center' && (
                <BoostCenterView
                  tweaks={tweaks}
                  onToggleTweak={handleToggleTweak}
                  onApplyAllLevel={handleApplyAllLevel}
                  onRestoreAll={handleRestoreAll}
                  onOpenBoostModal={openBoostModalForLevel}
                  baselineProfile={baselineProfile}
                  onCaptureBaseline={handleCaptureBaselineProfile}
                  onRestoreBaseline={() => void handleRestoreBaselineProfile()}
                />
              )}

              {currentTab === 'game-center' && (
                <GameCenterView
                  games={allGames}
                  onOpenProfileModal={setGameProfileToEdit}
                  isScanningGames={isScanningGames}
                  onRefreshGames={() => void refreshInstalledGames(true)}
                  onAddManualGame={handleAddManualGame}
                  onRemoveManualGame={handleRemoveManualGame}
                />
              )}

              {currentTab === 'hardware-monitor' && (
                <HardwareMonitorView telemetry={telemetry} />
              )}

              {currentTab === 'gpu-health' && (
                <GpuHealthLabView gpu={telemetry.gpu} sensors={telemetry.sensors || []} />
              )}

              {currentTab === 'performance-lab' && (
                <PerformanceLabView telemetry={telemetry} games={allGames} />
              )}

              {currentTab === 'benchmarks' && (
                <BenchmarkCenterView telemetry={telemetry} />
              )}

              {currentTab === 'diagnostics' && (
                <DiagnosticsView
                  telemetry={telemetry}
                  onNavigate={setCurrentTab}
                  onOpenBoostModal={() => openBoostModalForLevel('balanced')}
                  onApplyDiagnosticFix={handleApplyDiagnosticFix}
                />
              )}

              {currentTab === 'windows-tweaks' && (
                <WindowsTweaksView
                  tweaks={tweaks}
                  onToggleTweak={handleToggleTweak}
                  onRestoreAll={handleRestoreAll}
                  onRefreshTweakStates={handleRefreshTweakStates}
                  isRefreshingTweakStates={isRefreshingTweakStates}
                  inspectionSummary={tweakInspectionSummary}
                />
              )}

              {currentTab === 'debloat' && <DebloatView />}

              {currentTab === 'network-lab' && <NetworkLabView />}

              {currentTab === 'game-network-accelerator' && (
                <GameNetworkAcceleratorView
                  games={allGames}
                  isScanningGames={isScanningGames}
                  onRefreshGames={() => void refreshInstalledGames(true)}
                  onNavigate={setCurrentTab}
                />
              )}

              {currentTab === 'peripherals' && <PeripheralTestView />}

              {currentTab === 'drivers' && <DriverCenterView />}

              {currentTab === 'software-hub' && <SoftwareHubView />}

              {currentTab === 'restore-center' && (
                <RestoreCenterView
                  restoreItems={restoreItems}
                  onRollbackItem={handleRollbackItem}
                  onRestoreAllPoints={handleRestoreAll}
                  onCreateSnapshot={handleCreateSnapshot}
                />
              )}

              {currentTab === 'ai-assistant' && <AiAssistantView telemetry={telemetry} />}

              {currentTab === 'admin-licenses' && <AdminLicensesView />}

              {currentTab === 'dotnet-solution' && (
                <DotnetSolutionView onDownloadSolution={handleDownloadSolution} />
              )}
            </>
          )}
        </main>
      </div>

      <BoostConfirmModal
        isOpen={isBoostModalOpen}
        onClose={() => setIsBoostModalOpen(false)}
        onConfirm={handleConfirmBoost}
        pendingTweaks={pendingTweaks}
        profileLevel={pendingBoostLevel}
      />

      <GameProfileModal
        game={gameProfileToEdit}
        isOpen={gameProfileToEdit !== null}
        onClose={() => setGameProfileToEdit(null)}
        onSave={handleSaveGameProfile}
      />

      <UserProfileModal />
      <LicenseActivationModal />
    </div>
  );
}

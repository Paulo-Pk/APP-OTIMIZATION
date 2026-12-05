import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Globe,
  RefreshCw,
  CheckCircle2,
  Gamepad2,
  AlertTriangle,
  Wifi,
  Cable,
  Zap,
  RotateCcw,
  ShieldCheck,
  Server,
} from 'lucide-react';
import { GameProfile, TabId } from '../../types';
import { nativeBridge } from '../../services/nativeBridge';

interface GameNetworkAcceleratorViewProps {
  games?: GameProfile[];
  onRefreshGames?: () => void;
  isScanningGames?: boolean;
  onNavigate?: (tab: TabId) => void;
}

interface RealServerTarget {
  id: string;
  server: string;
  location: string;
  host: string;
  protocol: string;
  pingMs: number | null;
  jitterMs: number | null;
  tcpFailurePercent: number;
  tcpHandshakeState: string;
  samples: number[];
  isSuccess: boolean;
}

interface DnsResultItem {
  id: string;
  provider: string;
  dnsIp: string;
  secondaryIp: string;
  description: string;
  resolveTimeMs: number | null;
  minMs: number | null;
  maxMs: number | null;
  successRatePercent: number;
  status: string;
  isSuccess: boolean;
  isSystemDefault: boolean;
}

interface AdapterItem {
  id: string;
  name: string;
  description: string;
  adapterType: string;
  speedMbps: number;
  currentDnsServers: string[];
  gatewayIp: string;
  gatewayPingMs: number | null;
  isPrimary: boolean;
}

interface TcpStatusItem {
  isApplied: boolean;
  networkThrottlingDisabled: boolean;
  tcpNoDelayActive: boolean;
  activeInterfaceName: string;
  qosZeroReserveActive?: boolean;
  mmcssGamingPriorityActive?: boolean;
  wifiScanSuppressionActive?: boolean;
}

const KNOWN_GAME_CATALOG: { id: string; name: string; keywords: string[] }[] = [
  { id: 'cs2', name: 'Counter-Strike 2', keywords: ['counter-strike', 'cs2', 'cs:go', 'csgo'] },
  { id: 'valorant', name: 'VALORANT', keywords: ['valorant'] },
  { id: 'fortnite', name: 'Fortnite', keywords: ['fortnite'] },
  { id: 'apex', name: 'Apex Legends', keywords: ['apex legends', 'apex'] },
  { id: 'lol', name: 'League of Legends', keywords: ['league of legends', 'lol'] },
  { id: 'r6', name: 'Rainbow Six Siege', keywords: ['rainbow six', 'r6'] },
  { id: 'rocketleague', name: 'Rocket League', keywords: ['rocket league'] },
];

function resolveReferenceKeyForGame(game: GameProfile): string {
  const titleLower = (game.title || '').toLowerCase();
  const known = KNOWN_GAME_CATALOG.find((k) => k.keywords.some((kw) => titleLower.includes(kw)));
  if (known) return known.id;

  const platformLower = (game.platform || '').toLowerCase();
  if (platformLower.includes('steam')) return 'steam';
  if (platformLower.includes('riot')) return 'riot';
  if (platformLower.includes('epic')) return 'epic';
  if (platformLower.includes('ea') || platformLower.includes('origin')) return 'ea';
  if (platformLower.includes('ubisoft')) return 'ubisoft';
  if (platformLower.includes('battle')) return 'battlenet';
  if (platformLower.includes('xbox') || platformLower.includes('microsoft')) return 'xbox';
  if (platformLower.includes('rockstar')) return 'rockstar';
  if (platformLower.includes('gog')) return 'gog';
  return 'cloudflare';
}

export const GameNetworkAcceleratorView: React.FC<GameNetworkAcceleratorViewProps> = ({
  games = [],
  onRefreshGames,
  isScanningGames = false,
}) => {
  const [agentConnected, setAgentConnected] = useState<boolean>(nativeBridge.getStatus().isConnected);

  // DNS & Route Optimizer State
  const [isBenchmarkingDns, setIsBenchmarkingDns] = useState<boolean>(false);
  const [adapters, setAdapters] = useState<AdapterItem[]>([]);
  const [selectedAdapterName, setSelectedAdapterName] = useState<string>('');
  const [dnsResults, setDnsResults] = useState<DnsResultItem[]>([]);
  const [recommendedDns, setRecommendedDns] = useState<{
    id: string;
    provider: string;
    dnsIp: string;
    secondaryIp: string;
    resolveTimeMs: number | null;
  } | null>(null);
  const [tcpStatus, setTcpStatus] = useState<TcpStatusItem | null>(null);
  const [dnsSource, setDnsSource] = useState<'windows_agent' | 'cloud_preview' | null>(null);
  const [beforeDnsMs, setBeforeDnsMs] = useState<number | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [isApplyingDns, setIsApplyingDns] = useState<boolean>(false);
  const [isApplyingTcp, setIsApplyingTcp] = useState<boolean>(false);

  // Game Targets State
  const installedDetectedGames = useMemo(() => {
    const unique = new Map<string, { id: string; title: string; platform: string; queryEntry: string }>();
    for (const g of games) {
      if (g.isComplement) continue;
      const title = (g.title || '').trim();
      if (!title) continue;
      const refKey = resolveReferenceKeyForGame(g);
      const dedupeKey = `${refKey}|${title.toLowerCase()}`;
      if (!unique.has(dedupeKey)) {
        const safeTitle = title.replace(/[,|]/g, ' ').slice(0, 60);
        unique.set(dedupeKey, {
          id: g.id,
          title,
          platform: g.platform || 'PC',
          queryEntry: `${refKey}|${safeTitle}`,
        });
      }
    }
    return Array.from(unique.values());
  }, [games]);

  const [selectedGames, setSelectedGames] = useState<string[]>([]);
  const [targets, setTargets] = useState<RealServerTarget[]>([]);
  const [isMeasuringGames, setIsMeasuringGames] = useState<boolean>(false);
  const [lastMeasuredAt, setLastMeasuredAt] = useState<string | null>(null);
  const [measurementError, setMeasurementError] = useState<string | null>(null);

  useEffect(() => {
    const unsub = nativeBridge.subscribe((s) => setAgentConnected(s.isConnected));
    return unsub;
  }, []);

  useEffect(() => {
    if (installedDetectedGames.length === 0) {
      setSelectedGames([]);
      return;
    }
    setSelectedGames((prev) => {
      const validSet = new Set(installedDetectedGames.map((g) => g.queryEntry));
      const kept = prev.filter((item) => validSet.has(item));
      if (kept.length > 0) return kept;
      return installedDetectedGames.slice(0, 4).map((g) => g.queryEntry);
    });
  }, [installedDetectedGames]);

  const runDnsBenchmark = useCallback(async () => {
    setIsBenchmarkingDns(true);
    try {
      const report = await nativeBridge.benchmarkDnsAndAdapters();
      if (report) {
        setDnsSource(report.source);
        setAdapters(report.adapters);
        setDnsResults(report.results);
        setRecommendedDns(report.recommended);
        setTcpStatus(report.tcpStatus);
        if (report.adapters.length > 0) {
          setSelectedAdapterName((prev) =>
            prev && report.adapters.some((a) => a.name === prev)
              ? prev
              : report.adapters.find((a) => a.isPrimary)?.name || report.adapters[0].name
          );
        }
        const sysEntry = report.results.find((r) => r.isSystemDefault);
        if (beforeDnsMs === null && sysEntry?.resolveTimeMs != null) {
          setBeforeDnsMs(sysEntry.resolveTimeMs);
        }
      }
    } finally {
      setIsBenchmarkingDns(false);
    }
  }, [beforeDnsMs]);

  useEffect(() => {
    void runDnsBenchmark();
  }, []);

  const handleApplyDns = async (primaryDns: string, secondaryDns: string, providerLabel: string) => {
    setIsApplyingDns(true);
    setActionFeedback(null);
    const currentSys = dnsResults.find((r) => r.isSystemDefault)?.resolveTimeMs ?? null;
    if (currentSys !== null) setBeforeDnsMs(currentSys);

    const res = await nativeBridge.applyWindowsDns({
      interfaceName: selectedAdapterName || undefined,
      primaryDns,
      secondaryDns,
      mode: 'static',
    });
    setActionFeedback({
      ok: res.success,
      text: res.success ? `${providerLabel}: ${res.message}` : res.message,
    });
    setIsApplyingDns(false);
    if (res.success) {
      await runDnsBenchmark();
    }
  };

  const handleRestoreDhcp = async () => {
    setIsApplyingDns(true);
    setActionFeedback(null);
    const res = await nativeBridge.applyWindowsDns({
      interfaceName: selectedAdapterName || undefined,
      mode: 'dhcp',
    });
    setActionFeedback({ ok: res.success, text: res.message });
    setIsApplyingDns(false);
    if (res.success) {
      await runDnsBenchmark();
    }
  };

  const handleToggleGamingTcp = async (enable: boolean) => {
    setIsApplyingTcp(true);
    setActionFeedback(null);
    const res = await nativeBridge.applyGamingTcpOptimization(enable);
    setActionFeedback({ ok: res.success, text: res.message });
    setIsApplyingTcp(false);
    if (res.success) {
      await runDnsBenchmark();
    }
  };

  const [activeTweakLoading, setActiveTweakLoading] = useState<string | null>(null);
  const handleApplyLatencyTweak = async (
    tweakKey: 'qos-zero-reserve' | 'mmcss-gaming-priority' | 'wifi-anti-lag' | 'flush-network-stack',
    enable: boolean
  ) => {
    setActiveTweakLoading(tweakKey);
    setActionFeedback(null);
    const res = await nativeBridge.applyNetworkLatencyTweak(tweakKey, enable);
    setActionFeedback({ ok: res.success, text: res.message });
    setActiveTweakLoading(null);
    if (res.success) {
      await runDnsBenchmark();
    }
  };

  const toggleGame = (queryEntry: string) => {
    setSelectedGames((prev) =>
      prev.includes(queryEntry) ? prev.filter((item) => item !== queryEntry) : [...prev, queryEntry]
    );
  };

  const measureRealServers = useCallback(async () => {
    if (selectedGames.length === 0) {
      setTargets([]);
      return;
    }

    setIsMeasuringGames(true);
    setMeasurementError(null);
    try {
      const agentData = await nativeBridge.measureGameReferenceTargets(selectedGames);
      if (agentData && Array.isArray(agentData.results)) {
        setTargets(agentData.results);
        setLastMeasuredAt(new Date().toLocaleTimeString());
        return;
      }

      const query = encodeURIComponent(selectedGames.join(','));
      const res = await fetch(`/api/network/measure-targets?games=${query}`);
      const data = await res.json().catch(() => null);
      if (res.ok && data?.results) {
        setTargets(data.results);
        setLastMeasuredAt(new Date().toLocaleTimeString());
      } else {
        setMeasurementError(data?.error || 'Não foi possível concluir o teste TCP.');
      }
    } catch {
      setMeasurementError('Erro de comunicação ao testar os servidores de jogos.');
    } finally {
      setIsMeasuringGames(false);
    }
  }, [selectedGames]);

  useEffect(() => {
    if (selectedGames.length > 0) {
      void measureRealServers();
    } else {
      setTargets([]);
    }
  }, [measureRealServers, selectedGames.length]);

  const currentSystemDns = dnsResults.find((r) => r.isSystemDefault);
  const primaryAdapter =
    adapters.find((a) => a.name === selectedAdapterName) || adapters.find((a) => a.isPrimary) || adapters[0];

  const estimatedGainMs =
    currentSystemDns?.resolveTimeMs != null &&
    recommendedDns?.resolveTimeMs != null &&
    currentSystemDns.dnsIp !== recommendedDns.dnsIp
      ? Number((currentSystemDns.resolveTimeMs - recommendedDns.resolveTimeMs).toFixed(1))
      : null;

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-800/80">
        <div>
          <h1 className="text-xl font-bold text-white flex items-center gap-2">
            <Globe className="w-5 h-5 text-cyan-400" />
            Rede para Jogos & Otimizador de DNS/TCP
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            Escaneia servidores DNS reais, analisa seu adaptador de rede e aplica ajustes reversíveis no Windows para menor latência e jitter.
          </p>
        </div>

        <button
          onClick={() => void runDnsBenchmark()}
          disabled={isBenchmarkingDns}
          className="px-4 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer transition-colors whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isBenchmarkingDns ? 'animate-spin' : ''}`} />
          <span>{isBenchmarkingDns ? 'Testando DNS e Rotas...' : 'Reescanear DNS e Rede'}</span>
        </button>
      </div>

      {/* Action feedback banner */}
      {actionFeedback && (
        <div
          className={`p-3.5 rounded-lg border text-xs flex items-start gap-2.5 ${
            actionFeedback.ok
              ? 'bg-emerald-950/30 border-emerald-500/40 text-emerald-200'
              : 'bg-amber-950/30 border-amber-500/40 text-amber-200'
          }`}
        >
          {actionFeedback.ok ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          )}
          <span>{actionFeedback.text}</span>
        </div>
      )}

      {/* Active Network Adapter & Reversible TCP Gaming Row */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Active Adapter Card */}
        <div className="p-4 rounded-xl bg-[#0e111a] border border-slate-800/90 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-white flex items-center gap-2">
              {primaryAdapter?.adapterType === 'Wi-Fi' ? (
                <Wifi className="w-4 h-4 text-amber-400" />
              ) : (
                <Cable className="w-4 h-4 text-emerald-400" />
              )}
              Adaptador de Rede Ativo
            </h2>
            {adapters.length > 1 && (
              <select
                value={selectedAdapterName}
                onChange={(e) => setSelectedAdapterName(e.target.value)}
                className="bg-[#090b12] border border-slate-700 rounded-md px-2.5 py-1 text-xs text-slate-200 focus:outline-none focus:border-cyan-500"
              >
                {adapters.map((a) => (
                  <option key={a.id} value={a.name}>
                    {a.name} ({a.adapterType})
                  </option>
                ))}
              </select>
            )}
          </div>

          {primaryAdapter ? (
            <div className="space-y-2.5 text-xs">
              <div className="flex items-center justify-between text-slate-300">
                <span className="font-medium text-white">{primaryAdapter.name}</span>
                <span className="font-mono text-slate-400 tabular-nums">
                  {primaryAdapter.adapterType} · {primaryAdapter.speedMbps > 0 ? `${primaryAdapter.speedMbps} Mbps` : 'Link ativo'}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-800/80 text-[11px]">
                <div>
                  <span className="text-slate-500 block">DNS Atual</span>
                  <span className="font-mono text-slate-200">
                    {primaryAdapter.currentDnsServers.length > 0
                      ? primaryAdapter.currentDnsServers.join(', ')
                      : 'Automático (DHCP)'}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Roteador (Gateway)</span>
                  <span className="font-mono text-slate-200 tabular-nums">
                    {primaryAdapter.gatewayIp}
                    {primaryAdapter.gatewayPingMs != null ? ` (${primaryAdapter.gatewayPingMs} ms)` : ''}
                  </span>
                </div>
              </div>
              {primaryAdapter.adapterType === 'Wi-Fi' && (
                <p className="text-[11px] text-amber-300/90 pt-1">
                  Conexão via Wi-Fi detectada. Se houver cabo Ethernet disponível, usá-lo reduz oscilações de jitter em jogos competitivos.
                </p>
              )}
            </div>
          ) : (
            <p className="text-xs text-slate-400">
              {agentConnected
                ? 'Clique em "Reescanear DNS e Rede" para inspecionar os adaptadores locais.'
                : 'No modo prévia web o benchmark testa servidores DNS públicos. No aplicativo Windows (.EXE) você vê e configura diretamente sua placa de rede.'}
            </p>
          )}
        </div>

        {/* Reversible Gaming TCP Card */}
        <div className="p-4 rounded-xl bg-[#0e111a] border border-slate-800/90 flex flex-col justify-between gap-3">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                <Zap className="w-4 h-4 text-cyan-400" />
                Ajustes TCP/IP Reversíveis para Jogos
              </h2>
              <span
                className={`text-[11px] font-mono font-semibold ${
                  tcpStatus?.isApplied ? 'text-emerald-400' : 'text-slate-400'
                }`}
              >
                {tcpStatus?.isApplied ? 'Ativo' : 'Padrão Windows'}
              </span>
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              Remove o atraso artificial de pacotes do Windows (<span className="font-mono text-slate-300">TCPNoDelay</span>, <span className="font-mono text-slate-300">TcpAckFrequency</span>, <span className="font-mono text-slate-300">TcpDelAckTicks</span> e <span className="font-mono text-slate-300">NetworkThrottlingIndex</span>) e limpa o cache DNS local.
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/80">
            <span className="text-[11px] text-slate-500 flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
              100% reversível em 1 clique
            </span>
            <div className="flex items-center gap-2">
              {tcpStatus?.isApplied ? (
                <button
                  onClick={() => void handleToggleGamingTcp(false)}
                  disabled={isApplyingTcp || !agentConnected}
                  className="px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>{isApplyingTcp ? 'Restaurando...' : 'Restaurar Padrão'}</span>
                </button>
              ) : (
                <button
                  onClick={() => void handleToggleGamingTcp(true)}
                  disabled={isApplyingTcp || !agentConnected}
                  className="px-3.5 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-40 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <Zap className="w-3.5 h-3.5" />
                  <span>{isApplyingTcp ? 'Aplicando...' : 'Ativar Perfil TCP Jogos'}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Additional Low-Latency Response Controls */}
      <div className="rounded-xl bg-[#0e111a] border border-slate-800/90 overflow-hidden">
        <div className="p-4 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-white flex items-center gap-2">
              <Zap className="w-4 h-4 text-emerald-400" />
              Controles Avançados de Tempo de Resposta (Reversíveis)
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Reduzem atrasos de fila de pacotes, escalonamento de CPU/GPU para jogos e picos de latência em conexões Wi-Fi.
            </p>
          </div>

          <button
            onClick={() => void handleApplyLatencyTweak('flush-network-stack', true)}
            disabled={activeTweakLoading !== null || !agentConnected}
            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 text-xs font-medium flex items-center gap-1.5 cursor-pointer transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${activeTweakLoading === 'flush-network-stack' ? 'animate-spin' : ''}`} />
            <span>
              {activeTweakLoading === 'flush-network-stack'
                ? 'Recalibrando...'
                : 'Limpar Fila ARP/DNS e Recalibrar TCP'}
            </span>
          </button>
        </div>

        <div className="divide-y divide-slate-800/70">
          {/* Control 1: QoS Packet Scheduler Zero Reserve */}
          <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 max-w-2xl">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-white">
                  Desbloqueio de Reserva de Banda QoS (NonBestEffortLimit = 0%)
                </span>
                <span
                  className={`text-[11px] font-mono ${
                    tcpStatus?.qosZeroReserveActive ? 'text-emerald-400' : 'text-slate-500'
                  }`}
                >
                  · {tcpStatus?.qosZeroReserveActive ? 'Ativo' : 'Padrão (20%)'}
                </span>
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                Libera 100% da fila do agendador de pacotes QoS do Windows para o tráfego do jogo em tempo real.
              </p>
            </div>
            <button
              onClick={() =>
                void handleApplyLatencyTweak('qos-zero-reserve', !tcpStatus?.qosZeroReserveActive)
              }
              disabled={activeTweakLoading !== null || !agentConnected}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-40 transition-colors ${
                tcpStatus?.qosZeroReserveActive
                  ? 'bg-slate-800 hover:bg-slate-700 text-slate-200'
                  : 'bg-cyan-600 hover:bg-cyan-500 text-white'
              }`}
            >
              {activeTweakLoading === 'qos-zero-reserve'
                ? 'Aplicando...'
                : tcpStatus?.qosZeroReserveActive
                ? 'Restaurar'
                : 'Ativar'}
            </button>
          </div>

          {/* Control 2: MMCSS Gaming CPU/GPU Priority */}
          <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 max-w-2xl">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-white">
                  Prioridade Máxima no Agendador MMCSS de Jogos (GPU Priority 8 / SFIO High)
                </span>
                <span
                  className={`text-[11px] font-mono ${
                    tcpStatus?.mmcssGamingPriorityActive ? 'text-emerald-400' : 'text-slate-500'
                  }`}
                >
                  · {tcpStatus?.mmcssGamingPriorityActive ? 'Ativo' : 'Padrão'}
                </span>
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                Prioriza as threads de rede e renderização do jogo ativo sobre tarefas de segundo plano do Windows, reduzindo input lag e atrasos de pacote.
              </p>
            </div>
            <button
              onClick={() =>
                void handleApplyLatencyTweak(
                  'mmcss-gaming-priority',
                  !tcpStatus?.mmcssGamingPriorityActive
                )
              }
              disabled={activeTweakLoading !== null || !agentConnected}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-40 transition-colors ${
                tcpStatus?.mmcssGamingPriorityActive
                  ? 'bg-slate-800 hover:bg-slate-700 text-slate-200'
                  : 'bg-cyan-600 hover:bg-cyan-500 text-white'
              }`}
            >
              {activeTweakLoading === 'mmcss-gaming-priority'
                ? 'Aplicando...'
                : tcpStatus?.mmcssGamingPriorityActive
                ? 'Restaurar'
                : 'Ativar'}
            </button>
          </div>

          {/* Control 3: Wi-Fi Anti-Lag Scan Suppression */}
          <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 max-w-2xl">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-white">
                  Anti-Lag Wi-Fi (Suspender Varredura de Redes durante o Jogo)
                </span>
                <span
                  className={`text-[11px] font-mono ${
                    tcpStatus?.wifiScanSuppressionActive ? 'text-emerald-400' : 'text-slate-500'
                  }`}
                >
                  · {tcpStatus?.wifiScanSuppressionActive ? 'Ativo' : 'Padrão'}
                </span>
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                Impede que o Windows escaneie outras redes Wi-Fi a cada 60 segundos — elimina os travamentos bruscos de 100 ms+ quem joga no Wi-Fi. (Restaure quando quiser trocar de rede Wi-Fi).
              </p>
            </div>
            <button
              onClick={() =>
                void handleApplyLatencyTweak(
                  'wifi-anti-lag',
                  !tcpStatus?.wifiScanSuppressionActive
                )
              }
              disabled={activeTweakLoading !== null || !agentConnected}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-40 transition-colors ${
                tcpStatus?.wifiScanSuppressionActive
                  ? 'bg-slate-800 hover:bg-slate-700 text-slate-200'
                  : 'bg-cyan-600 hover:bg-cyan-500 text-white'
              }`}
            >
              {activeTweakLoading === 'wifi-anti-lag'
                ? 'Aplicando...'
                : tcpStatus?.wifiScanSuppressionActive
                ? 'Restaurar'
                : 'Ativar'}
            </button>
          </div>
        </div>
      </div>

      {/* DNS Multi-Server Benchmark Table */}
      <div className="rounded-xl bg-[#0e111a] border border-slate-800/90 overflow-hidden">
        <div className="p-4 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-white flex items-center gap-2">
              <Server className="w-4 h-4 text-cyan-400" />
              Comparativo Real de Servidores DNS (Porta UDP 53)
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {recommendedDns && recommendedDns.resolveTimeMs != null
                ? `Mais rápido agora: ${recommendedDns.provider} (${recommendedDns.dnsIp}) com mediana de ${recommendedDns.resolveTimeMs} ms.${
                    estimatedGainMs !== null && estimatedGainMs > 1
                      ? ` Até ${estimatedGainMs} ms mais rápido na resolução que o DNS atual.`
                      : ''
                  }`
                : 'Medição real de tempo de resolução contra domínios Steam, Riot e Epic.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {recommendedDns && (
              <button
                onClick={() =>
                  void handleApplyDns(
                    recommendedDns.dnsIp,
                    recommendedDns.secondaryIp,
                    recommendedDns.provider
                  )
                }
                disabled={isApplyingDns || !agentConnected}
                className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-semibold cursor-pointer transition-colors"
              >
                {isApplyingDns
                  ? 'Aplicando...'
                  : `Aplicar Melhor DNS (${recommendedDns.dnsIp})`}
              </button>
            )}
            <button
              onClick={() => void handleRestoreDhcp()}
              disabled={isApplyingDns || !agentConnected}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 text-xs font-medium flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Restaurar DHCP</span>
            </button>
          </div>
        </div>

        <div className="divide-y divide-slate-800/70">
          {dnsResults.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400">
              {isBenchmarkingDns ? 'Executando testes UDP 53 em 6 servidores DNS...' : 'Nenhum resultado DNS ainda.'}
            </div>
          ) : (
            dnsResults.map((entry) => {
              const isBest = recommendedDns?.id === entry.id;
              const isCurrentlyActive =
                !entry.isSystemDefault &&
                primaryAdapter?.currentDnsServers.includes(entry.dnsIp);

              return (
                <div
                  key={entry.id}
                  className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-900/40 transition-colors"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-white">{entry.provider}</span>
                      {isBest && (
                        <span className="text-[11px] font-semibold text-emerald-400">
                          · Mais rápido
                        </span>
                      )}
                      {isCurrentlyActive && (
                        <span className="text-[11px] font-semibold text-cyan-400">
                          · Em uso
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      <span className="font-mono text-slate-300">
                        {entry.dnsIp}
                        {entry.secondaryIp ? ` / ${entry.secondaryIp}` : ''}
                      </span>
                      <span className="mx-1.5 text-slate-600">·</span>
                      <span>{entry.description}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-4 shrink-0">
                    <div className="text-right font-mono tabular-nums">
                      <div
                        className={`text-sm font-bold ${
                          !entry.isSuccess || entry.resolveTimeMs === null
                            ? 'text-slate-500'
                            : entry.resolveTimeMs <= 20
                            ? 'text-emerald-400'
                            : entry.resolveTimeMs <= 50
                            ? 'text-cyan-400'
                            : 'text-amber-400'
                        }`}
                      >
                        {entry.resolveTimeMs != null ? `${entry.resolveTimeMs} ms` : 'Falhou'}
                      </div>
                      {entry.minMs != null && entry.maxMs != null && (
                        <div className="text-[10px] text-slate-500">
                          min {entry.minMs} / max {entry.maxMs} ms
                        </div>
                      )}
                    </div>

                    {!entry.isSystemDefault && entry.isSuccess && (
                      <button
                        onClick={() =>
                          void handleApplyDns(entry.dnsIp, entry.secondaryIp, entry.provider)
                        }
                        disabled={isApplyingDns || !agentConnected || isCurrentlyActive}
                        className="px-3 py-1.5 rounded-md border border-slate-700 hover:border-cyan-500/60 hover:text-white disabled:opacity-40 text-xs text-slate-300 cursor-pointer transition-colors"
                      >
                        {isCurrentlyActive ? 'Ativo' : 'Usar'}
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {dnsSource === 'cloud_preview' && !agentConnected && (
          <div className="px-4 py-2.5 bg-slate-950/60 border-t border-slate-800/80 text-[11px] text-slate-400">
            Medições feitas pelo servidor de prévia. Para medir diretamente da sua operadora e aplicar o DNS/TCP no Windows em 1 clique, abra o aplicativo Windows instalado ou portátil.
          </div>
        )}
      </div>

      {/* Game Reference Latency Monitor */}
      <div className="rounded-xl bg-[#0e111a] border border-slate-800/90 p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-white flex items-center gap-2">
              <Gamepad2 className="w-4 h-4 text-cyan-400" />
              Latência TCP para Jogos Instalados ({installedDetectedGames.length})
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {lastMeasuredAt
                ? `Último teste às ${lastMeasuredAt} · Selecione os jogos abaixo para medir handshake TCP e jitter.`
                : 'Selecione seus jogos instalados para verificar latência e estabilidade até os serviços oficiais.'}
            </p>
          </div>

          <div className="flex items-center gap-2">
            {onRefreshGames && (
              <button
                onClick={onRefreshGames}
                disabled={isScanningGames}
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 text-xs font-medium cursor-pointer"
              >
                {isScanningGames ? 'Buscando...' : 'Atualizar Jogos'}
              </button>
            )}
            <button
              onClick={() => void measureRealServers()}
              disabled={isMeasuringGames || selectedGames.length === 0}
              className="px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-cyan-600/80 disabled:opacity-40 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isMeasuringGames ? 'animate-spin' : ''}`} />
              <span>{isMeasuringGames ? 'Medindo...' : 'Testar Latência'}</span>
            </button>
          </div>
        </div>

        {installedDetectedGames.length === 0 ? (
          <div className="p-4 rounded-lg bg-slate-950/60 border border-slate-800/80 text-xs text-slate-400">
            Nenhum jogo instalado foi detectado ainda. Abra o aplicativo no Windows ou clique em "Atualizar Jogos".
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            {installedDetectedGames.map((game) => {
              const isSelected = selectedGames.includes(game.queryEntry);
              return (
                <button
                  key={game.id}
                  onClick={() => toggleGame(game.queryEntry)}
                  className={`px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-cyan-950/50 border-cyan-500/60 text-cyan-100'
                      : 'bg-[#090b12] border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {game.title}
                </button>
              );
            })}
          </div>
        )}

        {measurementError && (
          <div className="text-xs text-amber-300 bg-amber-950/30 border border-amber-500/30 rounded-lg p-3">
            {measurementError}
          </div>
        )}

        {targets.length > 0 && (
          <div className="divide-y divide-slate-800/70 border border-slate-800/80 rounded-lg overflow-hidden">
            {targets.map((srv) => (
              <div
                key={srv.id}
                className="px-4 py-2.5 bg-[#0a0d14] flex flex-wrap items-center justify-between gap-3 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-medium text-white truncate">{srv.server}</div>
                  <div className="text-[11px] text-slate-500 font-mono">
                    {srv.host} · {srv.protocol}
                  </div>
                </div>

                <div className="flex items-center gap-5 font-mono tabular-nums">
                  <div className="text-right">
                    <span className="block text-[10px] text-slate-500">Latência TCP</span>
                    <span
                      className={`font-bold ${
                        !srv.isSuccess || srv.pingMs === null
                          ? 'text-rose-400'
                          : srv.pingMs <= 45
                          ? 'text-emerald-400'
                          : srv.pingMs <= 95
                          ? 'text-cyan-400'
                          : 'text-amber-400'
                      }`}
                    >
                      {srv.pingMs !== null ? `${srv.pingMs} ms` : srv.tcpHandshakeState}
                    </span>
                  </div>
                  <div className="text-right">
                    <span className="block text-[10px] text-slate-500">Jitter</span>
                    <span className="text-slate-300">
                      {srv.jitterMs !== null ? `${srv.jitterMs} ms` : '--'}
                    </span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

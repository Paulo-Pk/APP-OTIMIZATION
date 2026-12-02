import React, { useState, useEffect, useMemo } from 'react';
import { nativeBridge } from '../../services/nativeBridge';
import { GameProfile, TabId } from '../../types';
import {
  Globe,
  ShieldCheck,
  Activity,
  Server,
  Play,
  ChevronDown,
  ChevronUp,
  AlertCircle,
  RefreshCw,
  Gamepad2,
  ArrowRight,
} from 'lucide-react';

interface GameNetworkAcceleratorViewProps {
  games?: GameProfile[];
  isScanningGames?: boolean;
  onRefreshGames?: () => void;
  onNavigate?: (tab: TabId) => void;
}

interface TargetMeasurement {
  id: string;
  server: string;
  location: string;
  host: string;
  protocol?: string;
  pingMs: number | null;
  jitterMs: number | null;
  tcpFailurePercent: number;
  tcpHandshakeState?: string;
  samples: number[];
  isSuccess: boolean;
}

interface MeasurementResponse {
  measurementMethod?: string;
  tcpReachabilityPercent?: number;
  structuredDiagnostic?: {
    whatWasTested?: string;
    whatFailed?: string;
    evidenceFound?: string;
    probableCause?: string;
    recommendedSolution?: string;
    verificationSteps?: string;
  };
  results?: TargetMeasurement[];
}

interface ResolvedGameTarget {
  id: string;
  queryToken: string;
  label: string;
  publisher: string;
  endpoint: string;
  isInstalled: boolean;
}

const REFERENCE_FALLBACK_TARGETS: ResolvedGameTarget[] = [
  { id: 'ref-steam', queryToken: 'steam|Steam (Referência)', label: 'Steam (Referência)', publisher: 'Valve / Steam', endpoint: 'steampowered.com:443', isInstalled: false },
  { id: 'ref-riot', queryToken: 'riot|Riot Games (Referência)', label: 'Riot Games (Referência)', publisher: 'Riot Games', endpoint: 'riotgames.com:443', isInstalled: false },
  { id: 'ref-epic', queryToken: 'epic|Epic Games (Referência)', label: 'Epic Games (Referência)', publisher: 'Epic Games', endpoint: 'epicgames.com:443', isInstalled: false },
  { id: 'ref-battlenet', queryToken: 'battlenet|Battle.net (Referência)', label: 'Battle.net (Referência)', publisher: 'Blizzard', endpoint: 'battle.net:443', isInstalled: false },
  { id: 'ref-ea', queryToken: 'ea|EA (Referência)', label: 'EA (Referência)', publisher: 'Electronic Arts', endpoint: 'ea.com:443', isInstalled: false },
  { id: 'ref-ubisoft', queryToken: 'ubisoft|Ubisoft Connect (Referência)', label: 'Ubisoft Connect (Referência)', publisher: 'Ubisoft', endpoint: 'ubisoft.com:443', isInstalled: false },
];

function resolveGameTarget(game: GameProfile): ResolvedGameTarget {
  const titleLower = game.title.toLowerCase();
  const platformLower = game.platform.toLowerCase();

  let targetKey = 'cloudflare';
  let endpoint = '1.1.1.1:443';

  if (/counter-?strike|cs\s*2|csgo/i.test(titleLower)) {
    targetKey = 'cs2';
    endpoint = 'steampowered.com:443';
  } else if (/valorant/i.test(titleLower)) {
    targetKey = 'valorant';
    endpoint = 'riotgames.com:443';
  } else if (/league of legends|\blol\b/i.test(titleLower)) {
    targetKey = 'lol';
    endpoint = 'leagueoflegends.com:443';
  } else if (/fortnite/i.test(titleLower)) {
    targetKey = 'fortnite';
    endpoint = 'epicgames.com:443';
  } else if (/apex legends/i.test(titleLower)) {
    targetKey = 'apex';
    endpoint = 'ea.com:443';
  } else if (/rainbow six/i.test(titleLower)) {
    targetKey = 'r6';
    endpoint = 'ubisoft.com:443';
  } else if (/rocket league/i.test(titleLower)) {
    targetKey = 'rocketleague';
    endpoint = 'rocketleague.com:443';
  } else if (platformLower.includes('steam')) {
    targetKey = 'steam';
    endpoint = 'steampowered.com:443';
  } else if (platformLower.includes('riot')) {
    targetKey = 'riot';
    endpoint = 'riotgames.com:443';
  } else if (platformLower.includes('epic')) {
    targetKey = 'epic';
    endpoint = 'epicgames.com:443';
  } else if (platformLower.includes('battle') || /call of duty|overwatch|diablo|warcraft|hearthstone/i.test(titleLower)) {
    targetKey = 'battlenet';
    endpoint = 'battle.net:443';
  } else if (platformLower.includes('rockstar') || /grand theft auto|gta|red dead/i.test(titleLower)) {
    targetKey = 'rockstar';
    endpoint = 'rockstargames.com:443';
  } else if (platformLower.includes('ea') || /fifa|fc 2[456]|battlefield/i.test(titleLower)) {
    targetKey = 'ea';
    endpoint = 'ea.com:443';
  } else if (platformLower.includes('ubisoft') || /assassin|far cry/i.test(titleLower)) {
    targetKey = 'ubisoft';
    endpoint = 'ubisoft.com:443';
  } else if (platformLower.includes('xbox') || platformLower.includes('microsoft') || /minecraft|forza|halo/i.test(titleLower)) {
    targetKey = 'xbox';
    endpoint = 'xbox.com:443';
  } else if (platformLower.includes('gog')) {
    targetKey = 'gog';
    endpoint = 'gog.com:443';
  }

  const safeLabel = game.title.replace(/[|,]/g, ' ').trim().slice(0, 60);
  return {
    id: game.id,
    queryToken: `${targetKey}|${safeLabel}`,
    label: game.title,
    publisher: game.platform,
    endpoint,
    isInstalled: true,
  };
}

export const GameNetworkAcceleratorView: React.FC<GameNetworkAcceleratorViewProps> = ({
  games = [],
  isScanningGames = false,
  onRefreshGames,
  onNavigate,
}) => {
  const [isProbing, setIsProbing] = useState(false);
  const [showReferenceFallback, setShowReferenceFallback] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [showTechnicalDetails, setShowTechnicalDetails] = useState(true);
  const [results, setResults] = useState<TargetMeasurement[]>([]);
  const [summary, setSummary] = useState('Nenhuma medição executada nesta sessão.');
  const [diagnostic, setDiagnostic] = useState<MeasurementResponse['structuredDiagnostic']>();
  const [measurementMethod, setMeasurementMethod] = useState<string | null>(null);
  const [measuredAt, setMeasuredAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const installedTargets = useMemo(() => games.map(resolveGameTarget), [games]);
  const activeCatalog = installedTargets.length > 0 ? installedTargets : (showReferenceFallback ? REFERENCE_FALLBACK_TARGETS : []);

  useEffect(() => {
    if (installedTargets.length > 0) {
      setSelectedIds((prev) => {
        const validPrev = prev.filter((id) => installedTargets.some((t) => t.id === id));
        if (validPrev.length > 0) return validPrev;
        return installedTargets.slice(0, 6).map((t) => t.id);
      });
    } else if (showReferenceFallback) {
      setSelectedIds((prev) => {
        const validPrev = prev.filter((id) => REFERENCE_FALLBACK_TARGETS.some((t) => t.id === id));
        if (validPrev.length > 0) return validPrev;
        return REFERENCE_FALLBACK_TARGETS.slice(0, 3).map((t) => t.id);
      });
    } else {
      setSelectedIds([]);
    }
  }, [installedTargets, showReferenceFallback]);

  const selectedTargets = useMemo(
    () => activeCatalog.filter((item) => selectedIds.includes(item.id)),
    [activeCatalog, selectedIds]
  );

  const handleEvaluateRoute = async () => {
    setIsProbing(true);
    setError(null);
    try {
      if (selectedTargets.length === 0) {
        throw new Error('Selecione ao menos um jogo para medir os endpoints de referência.');
      }

      const tokens = selectedTargets.map((item) => item.queryToken);
      let data: MeasurementResponse | null = null;

      if (nativeBridge.getStatus().isConnected) {
        data = (await nativeBridge.measureGameReferenceTargets(tokens)) as MeasurementResponse | null;
      } else {
        const res = await fetch(`/api/network/measure-targets?games=${encodeURIComponent(tokens.join(','))}`);
        if (res.ok) {
          data = (await res.json()) as MeasurementResponse;
        }
      }

      if (!data) {
        throw new Error('Não foi possível executar a medição de rede. Verifique a conexão com o agente Windows ou com a internet.');
      }
      if (!Array.isArray(data.results)) {
        throw new Error('A resposta não contém resultados de medição válidos.');
      }

      const measured = data.results;
      const successful = measured.filter((item) => item.isSuccess && item.pingMs !== null);
      setResults(measured);
      setDiagnostic(data.structuredDiagnostic);
      setMeasurementMethod(data.measurementMethod ?? 'TCP Handshake');
      setMeasuredAt(new Date().toLocaleString());

      if (successful.length > 0) {
        const average = successful.reduce((sum, item) => sum + (item.pingMs ?? 0), 0) / successful.length;
        setSummary(
          `${successful.length}/${measured.length} jogos responderam ao handshake TCP. Média das conexões: ${average.toFixed(1)} ms.`
        );
      } else {
        setSummary('Nenhum endpoint respondeu ao handshake TCP. Verifique firewall ou conectividade da internet.');
      }
    } catch (err) {
      setResults([]);
      setDiagnostic(undefined);
      setSummary('Medição indisponível; nenhum resultado foi presumido.');
      setError(err instanceof Error ? err.message : 'Falha desconhecida ao executar a medição.');
    } finally {
      setIsProbing(false);
    }
  };

  return (
    <div className="space-y-5 animate-fade-in">
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 p-5 rounded-xl bg-gradient-to-r from-[#121522] via-[#161a29] to-[#0f111a] border border-purple-900/30">
        <div>
          <div className="flex items-center gap-2 text-xs uppercase tracking-wider text-purple-400 font-bold">
            <Globe className="w-4 h-4" /> Diagnóstico de rede para seus jogos instalados
          </div>
          <h1 className="text-xl font-black text-white mt-0.5">REDE PARA JOGOS</h1>
          <p className="text-xs text-slate-400 mt-1 max-w-2xl leading-relaxed">
            Identifica os jogos instalados no seu PC e executa medições TCP reais nos serviços dos respectivos publishers/launchers. Não altera rotas nem injeta nada no jogo.
          </p>
        </div>

        <button
          onClick={handleEvaluateRoute}
          disabled={isProbing || selectedTargets.length === 0}
          className="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white font-bold text-xs uppercase tracking-wider shadow-lg shadow-purple-600/30 transition-all cursor-pointer border border-purple-400/40 disabled:opacity-50"
        >
          <Play className="w-4 h-4 fill-current" />
          <span>{isProbing ? 'Medindo endpoints...' : 'Testar conexão dos jogos selecionados'}</span>
        </button>
      </div>

      {/* Installed Games Picker */}
      <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-white flex items-center gap-2">
              <Gamepad2 className="w-4 h-4 text-purple-400" />
              <span>
                {installedTargets.length > 0
                  ? `Seus Jogos Detectados na Máquina (${installedTargets.length})`
                  : 'Jogos Instalados na Máquina'}
              </span>
            </h2>
            <p className="text-[11px] text-slate-400 mt-0.5">
              {installedTargets.length > 0
                ? 'Selecione abaixo os jogos instalados que deseja testar contra o serviço de rede do publisher.'
                : 'A lista é sincronizada automaticamente com a Central de Jogos (Steam, Epic, Riot, Battle.net, Rockstar, Xbox, GOG, Ubisoft, EA e manuais).'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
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
            {onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate('game-center')}
                className="px-3 py-1.5 rounded-lg bg-[#141829] hover:bg-[#1b2238] border border-purple-500/30 text-purple-300 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <span>Central de Jogos</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {installedTargets.length === 0 && (
          <div className="p-4 rounded-lg bg-[#0a0c13] border border-slate-800 space-y-3 text-xs">
            <p className="text-slate-300">
              Nenhum jogo instalado foi detectado ainda nesta sessão. No aplicativo Windows, clique em <strong className="text-white">Reescanear Jogos</strong> ou adicione seus jogos na <strong className="text-purple-300">Central de Jogos</strong>.
            </p>
            <button
              type="button"
              onClick={() => setShowReferenceFallback((prev) => !prev)}
              className="text-[11px] font-semibold text-purple-300 hover:text-purple-200 underline cursor-pointer"
            >
              {showReferenceFallback
                ? 'Ocultar endpoints gerais de referência das plataformas'
                : 'Testar endpoints públicos gerais de plataformas (Steam, Riot, Epic, Battle.net, EA, Ubisoft)'}
            </button>
          </div>
        )}

        {activeCatalog.length > 0 && (
          <>
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>{selectedIds.length} de {activeCatalog.length} selecionado(s)</span>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setSelectedIds(activeCatalog.slice(0, 12).map((g) => g.id))}
                  className="text-purple-300 hover:text-white cursor-pointer"
                >
                  Selecionar até 12
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedIds([])}
                  className="text-slate-400 hover:text-white cursor-pointer"
                >
                  Limpar seleção
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-64 overflow-y-auto pr-1">
              {activeCatalog.map((game) => (
                <label
                  key={game.id}
                  className={`flex items-center gap-2 rounded-lg border px-3 py-2 cursor-pointer transition-colors ${
                    selectedIds.includes(game.id)
                      ? 'border-purple-500/50 bg-purple-500/10 text-white'
                      : 'border-slate-800 bg-[#0a0c13] text-slate-300 hover:border-slate-700'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={selectedIds.includes(game.id)}
                    onChange={(e) =>
                      setSelectedIds((previous) =>
                        e.target.checked
                          ? [...previous, game.id]
                          : previous.filter((id) => id !== game.id)
                      )
                    }
                  />
                  <span className="text-xs font-semibold text-slate-100 truncate">{game.label}</span>
                  <span className="ml-auto text-[10px] text-purple-300 shrink-0">{game.publisher}</span>
                </label>
              ))}
            </div>

            {selectedTargets.length > 0 && (
              <div className="rounded-lg border border-slate-800 bg-[#090c14] p-3 space-y-2">
                <div className="text-[11px] font-bold uppercase tracking-wide text-slate-300">
                  Destinos de referência por jogo selecionado
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {selectedTargets.map((game) => (
                    <div key={game.id} className="flex items-center justify-between gap-3 text-[11px]">
                      <span className="text-slate-200 truncate">{game.label}</span>
                      <span className="font-mono text-cyan-300 shrink-0">{game.endpoint}</span>
                    </div>
                  ))}
                </div>
                <p className="text-[10px] text-slate-400">
                  Cada jogo instalado é mapeado ao serviço público oficial do seu launcher/publisher para medir latência TCP e jitter reais sem alterar rotas ou arquivos do jogo.
                </p>
              </div>
            )}
          </>
        )}
      </div>

      <div className="p-4 rounded-xl bg-[#0e121e] border border-amber-500/30 text-xs text-amber-200 leading-relaxed flex items-start gap-3">
        <ShieldCheck className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
        <div>
          <strong className="text-amber-400">Transparência da medição:</strong> no app instalado no Windows, os handshakes TCP saem diretamente da sua placa de rede. Na prévia web em nuvem, a medição é executada pelo servidor de hospedagem.
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-[#261316] border border-rose-500/60 text-xs text-rose-300 flex items-center gap-2.5">
          <AlertCircle className="w-5 h-5 text-rose-400 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="p-4 rounded-xl bg-[#0f121b] border border-slate-800 space-y-2">
          <div className="flex items-center gap-2 text-xs text-slate-400 font-bold uppercase">
            <Activity className="w-4 h-4 text-purple-400" /> Resultado da medição
          </div>
          <p className="text-sm text-emerald-300 font-semibold leading-relaxed">{summary}</p>
          {measuredAt && <p className="text-[10px] text-slate-500">Executado em: {measuredAt}</p>}
          {measurementMethod && <p className="text-[10px] text-slate-500">Método: {measurementMethod}</p>}
        </div>

        <div className="p-4 rounded-xl bg-[#0f121b] border border-slate-800 space-y-2">
          <div className="flex items-center gap-2 text-xs text-slate-400 font-bold uppercase">
            <Server className="w-4 h-4 text-purple-400" /> Segurança Anti-Cheat
          </div>
          <p className="text-xs text-slate-300 leading-relaxed">
            Este módulo realiza apenas testes de conectividade TCP fora do processo do jogo. Nenhuma DLL é injetada, nenhum arquivo de jogo é modificado e nenhuma rota de VPN/WireGuard é forçada automaticamente.
          </p>
        </div>
      </div>

      <div className="rounded-xl bg-[#0f121b] border border-slate-800 overflow-hidden">
        <button
          onClick={() => setShowTechnicalDetails((previous) => !previous)}
          className="w-full px-5 py-3.5 flex items-center justify-between text-xs font-bold text-purple-300 hover:bg-[#131724] transition-colors cursor-pointer"
        >
          <span>Ver endpoints, amostras e diagnóstico técnico ({results.length})</span>
          {showTechnicalDetails ? (
            <ChevronUp className="w-4 h-4 text-purple-400" />
          ) : (
            <ChevronDown className="w-4 h-4 text-purple-400" />
          )}
        </button>

        {showTechnicalDetails && (
          <div className="p-5 border-t border-slate-800 space-y-4">
            {results.length === 0 ? (
              <p className="text-xs text-slate-500">Ainda não há resultados reais nesta sessão. Selecione seus jogos e clique em testar.</p>
            ) : (
              <div className="space-y-3">
                {results.map((item) => (
                  <div key={item.id} className="p-3 rounded-lg bg-[#0a0c13] border border-slate-800 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <strong className="text-xs text-white">{item.server}</strong>
                      <span className={`text-[10px] font-semibold ${item.isSuccess ? 'text-emerald-400' : 'text-amber-300'}`}>
                        {item.tcpHandshakeState ?? (item.isSuccess ? 'Conectado' : 'Sem conexão')}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400">{item.host} · {item.location} · {item.protocol ?? 'TCP'}</div>
                    <div className="flex flex-wrap gap-x-5 gap-y-1 text-[11px] font-mono">
                      <span className="text-cyan-300">Handshake: {item.pingMs === null ? 'N/M' : `${item.pingMs} ms`}</span>
                      <span className="text-purple-300">Jitter TCP: {item.jitterMs === null ? 'N/M' : `${item.jitterMs} ms`}</span>
                      <span className="text-slate-400">Falhas TCP: {item.tcpFailurePercent}%</span>
                    </div>
                    <div className="text-[10px] text-slate-500">
                      Amostras TCP: {item.samples.length ? `${item.samples.join(' · ')} ms` : 'Nenhum handshake concluído'}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {diagnostic && (
              <div className="p-3 rounded-lg bg-[#0a0c13] border border-slate-800 space-y-1 text-xs">
                <strong className="text-purple-300">Diagnóstico estruturado</strong>
                <p className="text-slate-300">Testado: {diagnostic.whatWasTested ?? 'N/D'}</p>
                <p className="text-slate-300">Falhas: {diagnostic.whatFailed ?? 'N/D'}</p>
                <p className="text-slate-300">Evidência: {diagnostic.evidenceFound ?? 'N/D'}</p>
                <p className="text-slate-300">Causa provável: {diagnostic.probableCause ?? 'N/D'}</p>
                <p className="text-slate-300">Recomendação: {diagnostic.recommendedSolution ?? 'N/D'}</p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  Gauge,
  Activity,
  Play,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  Edit3,
} from 'lucide-react';
import { GameProfile, HardwareTelemetry, PresentMonSession } from '../../types';
import { useI18n } from '../../i18n';
import { nativeBridge } from '../../services/nativeBridge';

interface PerformanceLabViewProps {
  telemetry: HardwareTelemetry;
  games?: GameProfile[];
}

function extractProcessNameFromGame(game: { title: string; executablePath?: string | null }): string {
  if (game.executablePath) {
    const file = game.executablePath.split(/[\\/]/).pop() || '';
    if (file.toLowerCase().endsWith('.exe')) {
      return file.replace(/\.exe$/i, '');
    }
  }
  return game.title.replace(/[^a-zA-Z0-9_-]/g, '');
}

export const PerformanceLabView: React.FC<PerformanceLabViewProps> = ({ telemetry, games = [] }) => {
  const { t } = useI18n();
  const [sessions, setSessions] = useState<PresentMonSession[]>([]);
  const [selectedProcess, setSelectedProcess] = useState<string>('');
  const [manualMode, setManualMode] = useState<boolean>(false);
  const [manualProcess, setManualProcess] = useState<string>('');
  const [runningProcesses, setRunningProcesses] = useState<Array<{ processId: number; processName: string; mainWindowTitle: string }>>([]);
  const [discoveredGames, setDiscoveredGames] = useState<Array<{ title: string; executablePath: string | null; launcher: string }>>([]);
  const [gameTitlesByProcess, setGameTitlesByProcess] = useState<Record<string, string>>({});
  const [processDiscoveryNote, setProcessDiscoveryNote] = useState('');
  const [isLoadingProcesses, setIsLoadingProcesses] = useState(false);

  const [durationSec, setDurationSec] = useState<number>(10);
  const [isRecording, setIsRecording] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const telemetrySamples = useRef<Array<{ cpuLoad: number | null; gpuLoad: number | null; cpuTemp: number | null; gpuTemp: number | null }>>([]);

  // Merge games passed from App state + freshly discovered games from native bridge
  const installedGameOptions = useMemo(() => {
    const map = new Map<string, { processName: string; title: string; platform: string }>();
    const addEntry = (title: string, executablePath: string | null | undefined, platform: string) => {
      const proc = extractProcessNameFromGame({ title, executablePath });
      if (!proc) return;
      const key = proc.toLowerCase();
      if (!map.has(key)) {
        map.set(key, { processName: proc, title, platform });
      }
    };
    for (const g of games) {
      addEntry(g.title, g.executablePath, g.platform);
    }
    for (const g of discoveredGames) {
      addEntry(g.title, g.executablePath, g.launcher);
    }
    return Array.from(map.values()).sort((a, b) => a.title.localeCompare(b.title, 'pt-BR'));
  }, [games, discoveredGames]);

  const refreshRunningProcesses = useCallback(async () => {
    setIsLoadingProcesses(true);
    try {
      const [processes, installedGames] = await Promise.all([
        nativeBridge.listRunningProcesses(),
        nativeBridge.discoverInstalledGames(),
      ]);

      const visibleProcesses = (processes || [])
        .filter((p) => p.processName && p.processId > 4)
        .sort((a, b) => (a.mainWindowTitle || a.processName).localeCompare(b.mainWindowTitle || b.processName, 'pt-BR'));

      const gameEntries = (installedGames || []).filter((game) => game.isInstalled);
      setDiscoveredGames(gameEntries.map((g) => ({ title: g.title, executablePath: g.executablePath, launcher: g.launcher })));

      const titleByProcess: Record<string, string> = {};
      const normalizeLabel = (value: string) => value.toLocaleLowerCase('pt-BR').replace(/[^a-z0-9]/g, '');

      for (const game of [...games.map((g) => ({ title: g.title, executablePath: g.executablePath })), ...gameEntries]) {
        if (game.executablePath) {
          const executableName = game.executablePath.split(/[\\/]/).pop()?.replace(/\.exe$/i, '').toLowerCase();
          if (executableName) titleByProcess[executableName] = game.title;
        }
      }

      const matchedGames = visibleProcesses.filter((process) => {
        const procLower = process.processName.toLowerCase();
        if (titleByProcess[procLower]) return true;
        const winNorm = normalizeLabel(process.mainWindowTitle || '');
        const match = gameEntries.find((g) => {
          const gNorm = normalizeLabel(g.title);
          return gNorm.length >= 4 && winNorm.includes(gNorm);
        });
        if (match) titleByProcess[procLower] = match.title;
        return Boolean(match);
      });

      const candidates = matchedGames.length > 0 ? matchedGames : visibleProcesses;
      setGameTitlesByProcess(titleByProcess);
      setRunningProcesses(candidates);

      if (matchedGames.length > 0) {
        setProcessDiscoveryNote(`${matchedGames.length} jogo(s) em execução identificado(s) automaticamente.`);
      } else if (visibleProcesses.length > 0) {
        setProcessDiscoveryNote(`${visibleProcesses.length} aplicativo(s) em execução disponíveis para seleção.`);
      } else if (gameEntries.length > 0 || games.length > 0) {
        setProcessDiscoveryNote('Nenhum jogo aberto no momento. Você pode selecionar um jogo instalado ou digitar o .exe.');
      } else {
        setProcessDiscoveryNote('Abra um jogo e clique em Atualizar, ou digite o nome do executável manualmente.');
      }

      setSelectedProcess((current) => {
        if (current) return current;
        if (candidates[0]?.processName) return candidates[0].processName;
        if (gameEntries[0]) return extractProcessNameFromGame(gameEntries[0]);
        if (games[0]) return extractProcessNameFromGame(games[0]);
        return '';
      });
    } catch (error) {
      setStatusMessage(
        error instanceof Error
          ? `Falha ao procurar jogos em execução: ${error.message}`
          : 'Falha ao procurar jogos em execução.'
      );
    } finally {
      setIsLoadingProcesses(false);
    }
  }, [games]);

  useEffect(() => {
    if (nativeBridge.getStatus().isConnected) {
      void refreshRunningProcesses();
    } else if (games.length > 0 && !selectedProcess) {
      setSelectedProcess(extractProcessNameFromGame(games[0]));
    }

    const unsubscribe = nativeBridge.subscribe((status) => {
      if (status.isConnected) void refreshRunningProcesses();
      else {
        setRunningProcesses([]);
        setProcessDiscoveryNote('Agente Windows desconectado. Você ainda pode selecionar um jogo da biblioteca ou digitar o executável.');
      }
    });
    return unsubscribe;
  }, [refreshRunningProcesses, games, selectedProcess]);

  useEffect(() => {
    if (!isRecording) return;

    const findAvailableSensor = (hardwarePattern: RegExp, sensorType: string, namePattern: RegExp): number | null => {
      const sensor = telemetry.sensors?.find(
        (item) =>
          hardwarePattern.test(item.hardwareType) &&
          item.sensorType.toLowerCase() === sensorType.toLowerCase() &&
          namePattern.test(item.name) &&
          item.isAvailable &&
          item.value !== null &&
          typeof item.value === 'number' &&
          Number.isFinite(item.value)
      );
      return sensor?.value ?? null;
    };

    telemetrySamples.current.push({
      cpuLoad: findAvailableSensor(/^cpu$/i, 'Load', /total/i),
      gpuLoad: findAvailableSensor(/^gpu/i, 'Load', /core|total/i),
      cpuTemp: Number.isFinite(telemetry.cpu.temperature) && telemetry.cpu.temperature > 0 ? telemetry.cpu.temperature : null,
      gpuTemp: Number.isFinite(telemetry.gpu.temperature) && telemetry.gpu.temperature > 0 ? telemetry.gpu.temperature : null,
    });
  }, [telemetry, isRecording]);

  const effectiveTarget = (manualMode ? manualProcess : selectedProcess).trim().replace(/\.exe$/i, '');

  const handleStartCapture = async () => {
    if (!effectiveTarget) {
      setStatusMessage('Selecione um jogo ou informe o nome do executável antes de iniciar a captura.');
      return;
    }

    telemetrySamples.current = [];
    setIsRecording(true);
    setStatusMessage(t.performanceLab.initializingHook);

    try {
      const nativeResult = await nativeBridge.runPresentMonCapture(effectiveTarget, durationSec);
      if (nativeResult && nativeResult.capturedFrames > 0) {
        const samples = telemetrySamples.current;
        const average = (key: 'cpuLoad' | 'gpuLoad' | 'cpuTemp' | 'gpuTemp') => {
          const values = samples
            .map((sample) => sample[key])
            .filter(
              (value): value is number =>
                typeof value === 'number' &&
                Number.isFinite(value) &&
                (key === 'cpuLoad' || key === 'gpuLoad' ? value >= 0 : value > 0)
            );
          return values.length ? Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(1)) : null;
        };

        const friendlyLabel = gameTitlesByProcess[effectiveTarget.toLowerCase()] || effectiveTarget;
        const newSession: PresentMonSession = {
          id: `session-${Date.now()}`,
          gameTitle: `${friendlyLabel} (PresentMon)`,
          date: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          durationSeconds: durationSec,
          avgFps: nativeResult.avgFps,
          minFps: nativeResult.minFps ?? 0,
          onePercentLow: nativeResult.onePercentLow,
          pointOnePercentLow: null,
          frametimeAvgMs: nativeResult.frametimeAvgMs,
          frametimeStDevMs: nativeResult.frametimeStDevMs,
          cpuLoadAvg: average('cpuLoad'),
          gpuLoadAvg: average('gpuLoad'),
          cpuTempAvg: average('cpuTemp'),
          gpuTempAvg: average('gpuTemp'),
          isOptimized: false,
        };
        setSessions((prev) => [newSession, ...prev]);
        setStatusMessage(t.performanceLab.captureSuccess);
      } else {
        setStatusMessage(nativeResult?.error || t.performanceLab.agentRequiredPresentMon);
      }
    } catch (error) {
      setStatusMessage(
        error instanceof Error
          ? `Não foi possível concluir a captura: ${error.message}`
          : 'Não foi possível concluir a captura PresentMon.'
      );
    } finally {
      setIsRecording(false);
    }
  };

  const hasAnyDropdownOption = runningProcesses.length > 0 || installedGameOptions.length > 0;

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Top Banner */}
      <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4 p-5 rounded-xl bg-gradient-to-r from-[#121522] via-[#161a29] to-[#0f111a] border border-purple-900/30">
        <div>
          <div className="flex items-center gap-2 text-xs uppercase tracking-wider text-purple-400 font-bold">
            <Gauge className="w-4 h-4" /> {t.performanceLab.subtitle}
          </div>
          <h1 className="text-xl font-black text-white mt-0.5">{t.performanceLab.title}</h1>
          <p className="text-xs text-slate-400 mt-1 max-w-xl leading-relaxed">
            {t.performanceLab.description}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {!manualMode ? (
            <select
              value={selectedProcess}
              onChange={(e) => setSelectedProcess(e.target.value)}
              disabled={isLoadingProcesses && !hasAnyDropdownOption}
              className="min-w-[240px] max-w-[300px] px-3 py-2 rounded-lg bg-[#0a0c13] border border-slate-700 text-xs text-white [color-scheme:dark] disabled:opacity-60"
              style={{ colorScheme: 'dark' }}
            >
              <option value="" style={{ backgroundColor: '#0a0c13', color: '#f8fafc' }}>
                {isLoadingProcesses
                  ? 'Procurando jogos...'
                  : hasAnyDropdownOption
                  ? 'Selecione um jogo ou aplicativo'
                  : 'Nenhum processo detectado (clique em Digitar .exe)'}
              </option>

              {runningProcesses.length > 0 && (
                <optgroup label="Em execução agora" style={{ backgroundColor: '#0a0c13', color: '#a855f7' }}>
                  {runningProcesses.map((process) => (
                    <option
                      key={`run-${process.processId}`}
                      value={process.processName}
                      style={{ backgroundColor: '#0a0c13', color: '#f8fafc' }}
                    >
                      {gameTitlesByProcess[process.processName.toLowerCase()] ||
                        process.mainWindowTitle ||
                        process.processName}{' '}
                      ({process.processName}.exe)
                    </option>
                  ))}
                </optgroup>
              )}

              {installedGameOptions.length > 0 && (
                <optgroup label="Jogos instalados" style={{ backgroundColor: '#0a0c13', color: '#38bdf8' }}>
                  {installedGameOptions.map((g) => (
                    <option
                      key={`inst-${g.processName}`}
                      value={g.processName}
                      style={{ backgroundColor: '#0a0c13', color: '#f8fafc' }}
                    >
                      {g.title} ({g.platform})
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          ) : (
            <input
              type="text"
              value={manualProcess}
              onChange={(e) => setManualProcess(e.target.value)}
              placeholder="Ex: cs2.exe ou VALORANT-Win64-Shipping"
              className="min-w-[240px] px-3 py-2 rounded-lg bg-[#0a0c13] border border-purple-500/60 text-xs font-mono text-white placeholder-slate-500 focus:outline-none"
            />
          )}

          <button
            type="button"
            onClick={() => setManualMode((v) => !v)}
            className="px-2.5 py-2 rounded-lg bg-[#171b2a] hover:bg-[#21273d] border border-slate-700 text-xs text-slate-200 flex items-center gap-1.5 cursor-pointer"
            title={manualMode ? 'Voltar à lista automática' : 'Informar nome do .exe manualmente'}
          >
            <Edit3 className="w-3.5 h-3.5 text-purple-400" />
            <span>{manualMode ? 'Usar lista' : 'Digitar .exe'}</span>
          </button>

          <button
            type="button"
            onClick={() => void refreshRunningProcesses()}
            disabled={isLoadingProcesses}
            className="px-2.5 py-2 rounded-lg bg-[#171b2a] hover:bg-[#21273d] border border-slate-700 text-xs text-slate-200 disabled:opacity-50 flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-purple-400 ${isLoadingProcesses ? 'animate-spin' : ''}`} />
            <span>Atualizar</span>
          </button>

          <select
            value={durationSec}
            onChange={(e) => setDurationSec(Number(e.target.value))}
            className="px-3 py-2 rounded-lg bg-[#0a0c13] border border-slate-700 text-xs font-mono text-white [color-scheme:dark]"
            style={{ colorScheme: 'dark' }}
          >
            <option value={10} style={{ backgroundColor: '#0a0c13', color: '#f8fafc' }}>10s</option>
            <option value={30} style={{ backgroundColor: '#0a0c13', color: '#f8fafc' }}>30s</option>
            <option value={60} style={{ backgroundColor: '#0a0c13', color: '#f8fafc' }}>60s</option>
          </select>

          <button
            onClick={handleStartCapture}
            disabled={isRecording || !effectiveTarget}
            className={`flex items-center gap-2 px-4 py-2 rounded-lg font-bold text-xs uppercase tracking-wider transition-all cursor-pointer disabled:opacity-50 ${
              isRecording
                ? 'bg-rose-600 text-white animate-pulse'
                : 'bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white shadow-lg shadow-purple-600/30 border border-purple-400/40'
            }`}
          >
            <Play className="w-4 h-4 fill-current" />
            <span>{isRecording ? t.performanceLab.capturing : t.performanceLab.captureSession}</span>
          </button>
        </div>
      </div>

      {processDiscoveryNote && (
        <p className="text-[11px] text-slate-400 px-1" role="status">
          {processDiscoveryNote}
        </p>
      )}

      {statusMessage && (
        <div className="p-3 bg-[#111626] border border-purple-500/40 rounded-lg text-xs text-purple-300 font-mono flex items-center justify-between gap-2">
          <span>{statusMessage}</span>
          <button
            onClick={() => setStatusMessage(null)}
            className="text-slate-400 hover:text-white cursor-pointer font-bold"
          >
            ×
          </button>
        </div>
      )}

      {sessions.length === 0 ? (
        <div className="p-8 rounded-xl bg-[#0f121b] border border-slate-800 text-center space-y-3">
          <AlertCircle className="w-8 h-8 text-purple-400 mx-auto" />
          <div className="text-sm font-bold text-white">
            Nenhuma captura de FPS registrada nesta sessão
          </div>
          <p className="text-xs text-slate-400 max-w-lg mx-auto leading-relaxed">
            Selecione um jogo em execução, escolha um jogo instalado da sua biblioteca ou clique em <strong>Digitar .exe</strong> para medir FPS Médio, 1% Low e frametime real com o Intel PresentMon.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {sessions.map((s) => (
            <div
              key={s.id}
              className="p-5 rounded-xl bg-[#111524] border border-purple-500/50 space-y-4"
            >
              <div className="flex items-center justify-between pb-2 border-b border-purple-900/40">
                <div className="flex items-center gap-2">
                  <Activity className="w-4 h-4 text-purple-400" />
                  <h3 className="text-sm font-bold text-white">{s.gameTitle}</h3>
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                </div>
                <span className="text-xs font-mono text-purple-300">
                  {s.date} · {s.durationSeconds}s
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono tabular-nums">
                <div className="p-3 rounded-lg bg-[#0a0c13] border border-slate-800">
                  <span className="text-[10px] text-slate-400 uppercase block font-sans">
                    {t.performanceLab.avgFps}
                  </span>
                  <span className="text-xl font-bold text-white">{s.avgFps} FPS</span>
                </div>
                <div className="p-3 rounded-lg bg-[#0a0c13] border border-slate-800">
                  <span className="text-[10px] text-slate-400 uppercase block font-sans">
                    {t.performanceLab.low1Fps}
                  </span>
                  <span className="text-xl font-bold text-emerald-400">{s.onePercentLow} FPS</span>
                </div>
                <div className="p-3 rounded-lg bg-[#0a0c13] border border-slate-800">
                  <span className="text-[10px] text-slate-400 uppercase block font-sans">
                    {t.performanceLab.frametimeAvg}
                  </span>
                  <span className="text-xl font-bold text-purple-300">{s.frametimeAvgMs} ms</span>
                </div>
                <div className="p-3 rounded-lg bg-[#0a0c13] border border-slate-800">
                  <span className="text-[10px] text-slate-400 uppercase block font-sans">
                    {t.performanceLab.frametimeJitter}
                  </span>
                  <span className="text-xl font-bold text-cyan-300">±{s.frametimeStDevMs} ms</span>
                </div>
                <div className="p-3 rounded-lg bg-[#0a0c13] border border-slate-800">
                  <span className="text-[10px] text-slate-400 uppercase block font-sans">CPU Média</span>
                  <span className="text-lg font-bold text-purple-300">
                    {s.cpuLoadAvg === null ? '—' : `${s.cpuLoadAvg}%`}
                  </span>
                </div>
                <div className="p-3 rounded-lg bg-[#0a0c13] border border-slate-800">
                  <span className="text-[10px] text-slate-400 uppercase block font-sans">GPU Média</span>
                  <span className="text-lg font-bold text-cyan-300">
                    {s.gpuLoadAvg === null ? '—' : `${s.gpuLoadAvg}%`}
                  </span>
                </div>
                <div className="p-3 rounded-lg bg-[#0a0c13] border border-slate-800">
                  <span className="text-[10px] text-slate-400 uppercase block font-sans">Temp. CPU</span>
                  <span className="text-lg font-bold text-amber-300">
                    {s.cpuTempAvg === null ? '—' : `${s.cpuTempAvg}°C`}
                  </span>
                </div>
                <div className="p-3 rounded-lg bg-[#0a0c13] border border-slate-800">
                  <span className="text-[10px] text-slate-400 uppercase block font-sans">Temp. GPU</span>
                  <span className="text-lg font-bold text-rose-300">
                    {s.gpuTempAvg === null ? '—' : `${s.gpuTempAvg}°C`}
                  </span>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

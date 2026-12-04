import React, { useState, useEffect } from 'react';
import {
  Cpu,
  Flame,
  HardDrive,
  CircuitBoard,
  Zap,
  Activity,
  CheckCircle2,
  AlertCircle,
  Download,
  RefreshCw,
} from 'lucide-react';
import { HardwareTelemetry, TabId } from '../../types';
import { useI18n } from '../../i18n';
import { nativeBridge } from '../../services/nativeBridge';

interface DashboardViewProps {
  telemetry: HardwareTelemetry;
  onNavigate: (tab: TabId) => void;
  onOpenBoostModal: () => void;
  isAgentConnected?: boolean;
  isElevated?: boolean;
}

const MissingValue: React.FC<{ title?: string }> = ({ title = 'Sensor não reportado por este hardware' }) => (
  <span className="text-slate-500 font-normal" title={title}>—</span>
);

export const DashboardView: React.FC<DashboardViewProps> = ({
  telemetry,
  onOpenBoostModal,
  isAgentConnected = false,
  isElevated = false,
}) => {
  const { t } = useI18n();
  const [installingPawnIo, setInstallingPawnIo] = useState(false);
  const [pawnIoFeedback, setPawnIoFeedback] = useState<string | null>(null);

  const handleInstallPawnIo = async () => {
    setInstallingPawnIo(true);
    setPawnIoFeedback(null);
    const res = await nativeBridge.installThermalDriverPawnIo();
    setInstallingPawnIo(false);
    if (res.success) {
      setPawnIoFeedback(
        res.cpuTemperatureAfter
          ? `Driver PawnIO ativado (${res.cpuTemperatureAfter.toFixed(1)}°C)`
          : res.message || 'Driver térmico PawnIO instalado!'
      );
    } else {
      setPawnIoFeedback(res.error || res.message || 'Não foi possível instalar o driver PawnIO.');
    }
  };

  const isTelemetryAvailable =
    telemetry.cpu.cores > 0 ||
    telemetry.cpu.load > 0 ||
    telemetry.gpu.utilization > 0 ||
    telemetry.ram.totalGB > 0 ||
    (telemetry.sensors?.some((sensor) => sensor.isAvailable && sensor.value !== null) ?? false);

  const hasCpuLoad = telemetry.sensors
    ? telemetry.sensors.some(
        (sensor) =>
          sensor.hardwareType.toLowerCase() === 'cpu' &&
          sensor.sensorType.toLowerCase() === 'load' &&
          /total/i.test(sensor.name) &&
          sensor.isAvailable
      )
    : telemetry.cpu.load > 0;

  const hasGpuLoad = telemetry.sensors
    ? telemetry.sensors.some(
        (sensor) =>
          /^gpu/i.test(sensor.hardwareType) &&
          sensor.sensorType.toLowerCase() === 'load' &&
          /core/i.test(sensor.name) &&
          sensor.isAvailable
      )
    : telemetry.gpu.utilization > 0;

  const hasCpuTemp = Boolean((telemetry.cpu.temperatureAvailable ?? true) && telemetry.cpu.temperature > 0);
  const hasGpuCoreTemperature = Boolean((telemetry.gpu.temperatureAvailable ?? true) && telemetry.gpu.temperature > 0);
  const hasGpuHotspotTemperature = Boolean((telemetry.gpu.hotspotAvailable ?? true) && telemetry.gpu.hotspot > 0);

  const [history, setHistory] = useState<
    { time: number; cpuLoad: number | null; gpuLoad: number | null; cpuTemp: number | null; gpuTemp: number | null }[]
  >([]);

  useEffect(() => {
    if (!isTelemetryAvailable) {
      setHistory([]);
      return;
    }

    setHistory((prev) => {
      const nextPoint = {
        time: Date.now(),
        cpuLoad: hasCpuLoad ? Math.min(100, Math.max(0, telemetry.cpu.load)) : null,
        gpuLoad: hasGpuLoad ? Math.min(100, Math.max(0, telemetry.gpu.utilization)) : null,
        cpuTemp: hasCpuTemp ? Math.min(110, Math.max(0, telemetry.cpu.temperature)) : null,
        gpuTemp: hasGpuCoreTemperature
          ? Math.min(110, Math.max(0, telemetry.gpu.temperature))
          : null,
      };
      return [...prev.slice(-29), nextPoint];
    });
  }, [
    isTelemetryAvailable,
    telemetry.cpu.load,
    telemetry.gpu.utilization,
    telemetry.cpu.temperature,
    telemetry.gpu.temperature,
    hasCpuLoad,
    hasGpuLoad,
    hasCpuTemp,
    hasGpuCoreTemperature,
  ]);

  const hasGpuTemps = hasGpuCoreTemperature && hasGpuHotspotTemperature;
  const hotspotDelta = hasGpuTemps
    ? (telemetry.gpu.hotspot - telemetry.gpu.temperature).toFixed(1)
    : null;

  const primaryDisk =
    telemetry.disks.find((disk) => disk.isSystemDisk && disk.capacityGB > 0) ??
    telemetry.disks.find((disk) => disk.capacityGB > 0) ??
    telemetry.disks[0];
  const diskTemperature =
    telemetry.disks.find((disk) => disk.temperature > 0)?.temperature ??
    (primaryDisk?.temperature || 0);
  const diskUsagePercent =
    primaryDisk && primaryDisk.capacityGB > 0
      ? Math.min(100, Math.max(0, ((primaryDisk.capacityGB - primaryDisk.freeSpaceGB) / primaryDisk.capacityGB) * 100))
      : 0;

  const scoreLabel =
    telemetry.overallScore >= 85
      ? { text: t.common.excellent, color: 'text-emerald-400', ok: true }
      : telemetry.overallScore >= 65
      ? { text: 'Bom', color: 'text-cyan-400', ok: true }
      : telemetry.overallScore > 0
      ? { text: 'Atenção', color: 'text-amber-400', ok: false }
      : { text: isAgentConnected ? 'Coletando...' : 'Aguardando agente', color: 'text-slate-400', ok: false };

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Top Overview Bar */}
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 p-5 rounded-xl bg-gradient-to-r from-[#121520] via-[#151928] to-[#11131c] border border-purple-900/30">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs">
            <span className="uppercase tracking-widest text-purple-400 font-semibold">
              {t.dashboard.panelTitle}
            </span>
            <span className="text-slate-600">·</span>
            <span className="text-slate-400">{t.dashboard.windowsVersion}</span>
          </div>
          <h1 className="text-xl lg:text-2xl font-black text-white tracking-tight">
            PC CONTROL ULTIMATE
          </h1>
          <p className="text-xs text-slate-400 max-w-2xl leading-relaxed">
            {t.dashboard.heroDescription}
          </p>
        </div>

        {/* Overall PC Health Score Card */}
        <div className="flex items-center gap-4 bg-[#0d0f17] px-5 py-3 rounded-xl border border-purple-800/40 shrink-0">
          <div className="relative w-16 h-16 flex items-center justify-center">
            <svg className="w-16 h-16 transform -rotate-90">
              <circle cx="32" cy="32" r="26" stroke="#1f2438" strokeWidth="5" fill="none" />
              <circle
                cx="32"
                cy="32"
                r="26"
                stroke="#a855f7"
                strokeWidth="5"
                fill="none"
                strokeDasharray="163"
                strokeDashoffset={163 - (163 * telemetry.overallScore) / 100}
                strokeLinecap="round"
              />
            </svg>
            <div className="absolute flex flex-col items-center">
              <span className="text-lg font-black font-mono tabular-nums text-white leading-none">
                {telemetry.overallScore > 0 ? telemetry.overallScore : '--'}
              </span>
              <span className="text-[9px] text-slate-400 font-bold uppercase">{t.common.pts}</span>
            </div>
          </div>

          <div>
            <div className="text-xs text-slate-400">{t.common.overallHealth}</div>
            <div className={`text-sm font-bold flex items-center gap-1 ${scoreLabel.color}`}>
              {scoreLabel.ok ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
              <span>{scoreLabel.text}</span>
            </div>
            <div className="text-[10px] text-slate-500">
              {isAgentConnected
                ? isElevated
                  ? 'Leitura completa de sensores'
                  : 'Modo padrão (sem Admin)'
                : 'Conecte o agente Windows'}
            </div>
          </div>
        </div>
      </div>

      {/* Primary Hardware Cards Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* 1. CPU Card */}
        <div className="p-4 rounded-xl bg-[#0f121b] border border-slate-800/80 hover:border-purple-600/40 transition-all space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Cpu className="w-4 h-4 text-purple-400" />
              <span className="text-xs font-bold uppercase text-slate-300">
                {t.dashboard.cpuCardTitle}
              </span>
            </div>
            <span className="text-xs font-mono tabular-nums font-bold text-purple-300">
              {hasCpuLoad ? `${Math.round(telemetry.cpu.load)}%` : <MissingValue />}
            </span>
          </div>

          <div className="text-sm font-bold text-white truncate" title={telemetry.cpu.name}>
            {telemetry.cpu.name || <MissingValue />}
          </div>

          <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-800/60 text-xs font-mono tabular-nums">
            <div>
              <span className="text-slate-500 block text-[10px] font-sans">{t.dashboard.temp}</span>
              <span className="font-semibold text-slate-200">
                {hasCpuTemp ? (
                  `${telemetry.cpu.temperature.toFixed(1)}°C`
                ) : isAgentConnected && !isElevated ? (
                  <span
                    className="text-amber-400 font-sans text-[11px]"
                    title="Sem permissão de administrador o Windows bloqueia sensores MSR da CPU quando a placa-mãe não expõe zona térmica ACPI."
                  >
                    Requer Admin
                  </span>
                ) : (
                  <MissingValue />
                )}
              </span>
            </div>
            <div>
              <span className="text-slate-500 block text-[10px] font-sans">{t.dashboard.frequency}</span>
              <span className="font-semibold text-slate-200">
                {telemetry.cpu.frequencyGHz > 0
                  ? `${Math.round(telemetry.cpu.frequencyGHz * 1000).toLocaleString('pt-BR')} MHz`
                  : <MissingValue />}
              </span>
            </div>
            <div>
              <span className="text-slate-500 block text-[10px] font-sans">{t.dashboard.coresThreads}</span>
              <span className="text-slate-200">
                {telemetry.cpu.cores > 0
                  ? `${telemetry.cpu.cores}C / ${telemetry.cpu.threads}T`
                  : telemetry.cpu.threads > 0
                  ? `${telemetry.cpu.threads}T`
                  : <MissingValue />}
              </span>
            </div>
            <div>
              <span className="text-slate-500 block text-[10px] font-sans">{t.dashboard.powerPackage}</span>
              <span className="text-slate-200">
                {telemetry.cpu.powerWatts > 0 ? `${telemetry.cpu.powerWatts.toFixed(0)} W` : <MissingValue />}
              </span>
            </div>
          </div>

          <div className="w-full bg-slate-800 h-1.5 rounded-full overflow-hidden">
            <div
              className="bg-gradient-to-r from-purple-500 to-indigo-500 h-full transition-all duration-500"
              style={{ width: `${Math.min(100, Math.max(0, telemetry.cpu.load))}%` }}
            />
          </div>

          {isAgentConnected && !hasCpuTemp && (
            <div className="pt-2 border-t border-slate-800/70 space-y-1.5">
              <button
                onClick={() => void handleInstallPawnIo()}
                disabled={installingPawnIo}
                className="w-full flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-purple-600/20 hover:bg-purple-600/35 border border-purple-500/40 text-purple-200 text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-60"
                title="Instala o driver assinado PawnIO necessário para leitura térmica de CPUs Intel e AMD no Windows 10/11"
              >
                {installingPawnIo ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                <span>
                  {installingPawnIo
                    ? 'Instalando driver PawnIO...'
                    : 'Ativar Temperatura CPU (Driver PawnIO)'}
                </span>
              </button>
              {pawnIoFeedback && (
                <p className="text-[10px] text-slate-300 leading-snug">{pawnIoFeedback}</p>
              )}
            </div>
          )}
        </div>

        {/* 2. GPU Card */}
        <div className="p-4 rounded-xl bg-[#0f121b] border border-slate-800/80 hover:border-purple-600/40 transition-all space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Flame className="w-4 h-4 text-rose-400" />
              <span className="text-xs font-bold uppercase text-slate-300">
                {t.dashboard.gpuCardTitle}
              </span>
            </div>
            <span className="text-xs font-mono tabular-nums font-bold text-rose-300">
              {hasGpuLoad ? `${Math.round(telemetry.gpu.utilization)}%` : <MissingValue />}
            </span>
          </div>

          <div className="text-sm font-bold text-white truncate" title={telemetry.gpu.name}>
            {telemetry.gpu.name || <MissingValue />}
          </div>

          <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-800/60 text-xs font-mono tabular-nums">
            <div>
              <span className="text-slate-500 block text-[10px] font-sans">{t.dashboard.coreHotspot}</span>
              <span className="font-semibold text-slate-200">
                {hasGpuCoreTemperature ? `${telemetry.gpu.temperature.toFixed(0)}°C` : <MissingValue />}
                {hasGpuHotspotTemperature && (
                  <span className="text-amber-400"> / {telemetry.gpu.hotspot.toFixed(0)}°C</span>
                )}
              </span>
            </div>
            <div>
              <span className="text-slate-500 block text-[10px] font-sans">{t.dashboard.hotspotDelta}</span>
              <span className="font-semibold text-emerald-400">
                {hotspotDelta ? `+${hotspotDelta}°C` : <MissingValue />}
              </span>
            </div>
            <div>
              <span className="text-slate-500 block text-[10px] font-sans">{t.dashboard.gpuClock}</span>
              <span className="text-slate-200">
                {telemetry.gpu.clockMHz > 0 ? `${Math.round(telemetry.gpu.clockMHz)} MHz` : <MissingValue />}
              </span>
            </div>
            <div>
              <span className="text-slate-500 block text-[10px] font-sans">{t.dashboard.vramAllocated}</span>
              <span className="text-slate-200">
                {telemetry.gpu.vramTotalMB > 0
                  ? `${(telemetry.gpu.vramUsedMB / 1024).toFixed(1)} / ${(telemetry.gpu.vramTotalMB / 1024).toFixed(0)} GB`
                  : telemetry.gpu.vramUsedMB > 0
                  ? `${(telemetry.gpu.vramUsedMB / 1024).toFixed(1)} GB`
                  : <MissingValue />}
              </span>
            </div>
          </div>

          <div className="w-full bg-slate-800 h-1.5 rounded-full overflow-hidden">
            <div
              className="bg-gradient-to-r from-rose-500 to-purple-500 h-full transition-all duration-500"
              style={{ width: `${Math.min(100, Math.max(0, telemetry.gpu.utilization))}%` }}
            />
          </div>
        </div>

        {/* 3. RAM Card */}
        <div className="p-4 rounded-xl bg-[#0f121b] border border-slate-800/80 hover:border-purple-600/40 transition-all space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <CircuitBoard className="w-4 h-4 text-cyan-400" />
              <span className="text-xs font-bold uppercase text-slate-300">
                {t.dashboard.ramCardTitle}
              </span>
            </div>
            <span className="text-xs font-mono tabular-nums font-bold text-cyan-300">
              {telemetry.ram.totalGB > 0 ? `${Math.round(telemetry.ram.percentage)}%` : <MissingValue />}
            </span>
          </div>

          <div className="text-sm font-bold text-white truncate">
            {telemetry.ram.totalGB > 0
              ? `${telemetry.ram.totalGB.toFixed(0)} GB ${telemetry.ram.type !== 'Não informado' ? telemetry.ram.type : 'RAM'}`
              : <MissingValue />}
          </div>

          <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-800/60 text-xs font-mono tabular-nums">
            <div>
              <span className="text-slate-500 block text-[10px] font-sans">{t.dashboard.used}</span>
              <span className="font-semibold text-slate-200">
                {telemetry.ram.totalGB > 0 ? `${telemetry.ram.usedGB.toFixed(1)} GB` : <MissingValue />}
              </span>
            </div>
            <div>
              <span className="text-slate-500 block text-[10px] font-sans">{t.dashboard.available}</span>
              <span className="font-semibold text-slate-200">
                {telemetry.ram.totalGB > 0 ? `${telemetry.ram.availableGB.toFixed(1)} GB` : <MissingValue />}
              </span>
            </div>
            <div>
              <span className="text-slate-500 block text-[10px] font-sans">{t.dashboard.spdFrequency}</span>
              <span className="text-slate-200">
                {telemetry.ram.speedMT > 0 ? `${telemetry.ram.speedMT} MT/s` : <MissingValue />}
              </span>
            </div>
            <div>
              <span className="text-slate-500 block text-[10px] font-sans">{t.dashboard.channels}</span>
              <span className="text-slate-200">
                {telemetry.ram.channels && telemetry.ram.channels !== 'Não informado'
                  ? telemetry.ram.channels
                  : <MissingValue />}
              </span>
            </div>
          </div>

          <div className="w-full bg-slate-800 h-1.5 rounded-full overflow-hidden">
            <div
              className="bg-gradient-to-r from-cyan-500 to-blue-500 h-full transition-all duration-500"
              style={{ width: `${Math.min(100, Math.max(0, telemetry.ram.percentage))}%` }}
            />
          </div>
        </div>

        {/* 4. Storage Card */}
        <div className="p-4 rounded-xl bg-[#0f121b] border border-slate-800/80 hover:border-purple-600/40 transition-all space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <HardDrive className="w-4 h-4 text-emerald-400" />
              <span className="text-xs font-bold uppercase text-slate-300">
                {t.dashboard.storageCardTitle}
              </span>
            </div>
            <span className="text-xs font-mono tabular-nums font-bold text-emerald-300">
              {primaryDisk && primaryDisk.capacityGB > 0
                ? `${Math.round(diskUsagePercent)}% usado`
                : <MissingValue />}
            </span>
          </div>

          <div className="text-sm font-bold text-white truncate" title={primaryDisk?.model}>
            {primaryDisk?.model || <MissingValue />}
          </div>

          <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-800/60 text-xs font-mono tabular-nums">
            <div>
              <span className="text-slate-500 block text-[10px] font-sans">{t.dashboard.freeSpace}</span>
              <span className="font-semibold text-slate-200">
                {primaryDisk && primaryDisk.capacityGB > 0
                  ? `${primaryDisk.freeSpaceGB.toFixed(1)} GB`
                  : <MissingValue />}
              </span>
            </div>
            <div>
              <span className="text-slate-500 block text-[10px] font-sans">{t.dashboard.temp}</span>
              <span className="font-semibold text-slate-200">
                {diskTemperature > 0 ? `${Math.round(diskTemperature)}°C` : <MissingValue />}
              </span>
            </div>
            <div>
              <span className="text-slate-500 block text-[10px] font-sans">Capacidade</span>
              <span className="text-slate-200">
                {primaryDisk && primaryDisk.capacityGB > 0
                  ? `${primaryDisk.capacityGB.toFixed(0)} GB`
                  : <MissingValue />}
              </span>
            </div>
            <div>
              <span className="text-slate-500 block text-[10px] font-sans">{t.dashboard.interface}</span>
              <span className="text-slate-200">
                {primaryDisk?.interface || <MissingValue />}
              </span>
            </div>
          </div>

          <div className="w-full bg-slate-800 h-1.5 rounded-full overflow-hidden">
            <div
              className="bg-gradient-to-r from-emerald-500 to-teal-500 h-full transition-all duration-500"
              style={{ width: `${diskUsagePercent}%` }}
            />
          </div>
        </div>
      </div>

      {/* Real-time Telemetry Graph & Boost Action Row */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* Real-Time SVG History Chart */}
        <div className="lg:col-span-2 p-5 rounded-xl bg-[#0f121b] border border-slate-800/80 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-purple-400" />
              <h2 className="text-sm font-bold text-white">
                {t.dashboard.realtimeTelemetry}
              </h2>
            </div>
            <div className="flex items-center gap-4 text-xs font-mono">
              <span className="flex items-center gap-1.5 text-purple-400">
                <span className="w-2.5 h-2.5 rounded-full bg-purple-500" /> {t.dashboard.cpuLoad}
              </span>
              <span className="flex items-center gap-1.5 text-rose-400">
                <span className="w-2.5 h-2.5 rounded-full bg-rose-500" /> {t.dashboard.gpuLoad}
              </span>
              <span className="flex items-center gap-1.5 text-cyan-400">
                <span className="w-2.5 h-2.5 rounded-full bg-cyan-500" /> {t.dashboard.cpuTemp}
              </span>
            </div>
          </div>

          <div className="h-48 w-full bg-[#0a0c13] rounded-lg border border-slate-800/60 p-2 relative overflow-hidden flex items-center justify-center">
            {history.length > 1 ? (
              <svg className="w-full h-full overflow-visible" viewBox="0 0 500 150" preserveAspectRatio="none">
                <line x1="0" y1="37" x2="500" y2="37" stroke="#1f2438" strokeDasharray="3 3" />
                <line x1="0" y1="75" x2="500" y2="75" stroke="#1f2438" strokeDasharray="3 3" />
                <line x1="0" y1="112" x2="500" y2="112" stroke="#1f2438" strokeDasharray="3 3" />

                <polyline
                  fill="none"
                  stroke="#a855f7"
                  strokeWidth="2"
                  points={history
                    .map((pt, i) =>
                      pt.cpuLoad === null
                        ? null
                        : `${(i / (history.length - 1)) * 500},${150 - (pt.cpuLoad / 100) * 140}`
                    )
                    .filter((point): point is string => point !== null)
                    .join(' ')}
                />

                <polyline
                  fill="none"
                  stroke="#f43f5e"
                  strokeWidth="2"
                  points={history
                    .map((pt, i) =>
                      pt.gpuLoad === null
                        ? null
                        : `${(i / (history.length - 1)) * 500},${150 - (pt.gpuLoad / 100) * 140}`
                    )
                    .filter((point): point is string => point !== null)
                    .join(' ')}
                />

                <polyline
                  fill="none"
                  stroke="#06b6d4"
                  strokeWidth="1.5"
                  strokeDasharray="4 2"
                  points={history
                    .map((pt, i) =>
                      pt.cpuTemp === null
                        ? null
                        : `${(i / (history.length - 1)) * 500},${150 - (pt.cpuTemp / 100) * 140}`
                    )
                    .filter((point): point is string => point !== null)
                    .join(' ')}
                />
              </svg>
            ) : (
              <div className="text-xs text-slate-500 text-center px-4">
                {isAgentConnected
                  ? 'Coletando primeiras amostras de telemetria...'
                  : 'Conecte o Agente Windows Local para visualizar o gráfico em tempo real.'}
              </div>
            )}

            <div className="absolute bottom-1 right-2 text-[10px] text-slate-500 font-mono">
              {t.dashboard.pollingNotice}
            </div>
          </div>
        </div>

        {/* Quick Optimization Callout */}
        <div className="p-5 rounded-xl bg-gradient-to-br from-[#121626] to-[#0c0e17] border border-purple-900/40 flex flex-col justify-between space-y-4">
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <Zap className="w-5 h-5 text-purple-400" />
              <h2 className="text-sm font-bold text-white uppercase tracking-wider">
                {t.dashboard.quickOptimization}
              </h2>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              {t.dashboard.quickOptDesc}
            </p>
          </div>

          <div className="p-3 bg-[#0a0c13] rounded-lg border border-slate-800 space-y-1.5 text-xs">
            <div className="flex items-center justify-between text-slate-400">
              <span>{t.dashboard.riskLevel}</span>
              <span className="font-semibold text-emerald-400">{t.dashboard.zeroRisk}</span>
            </div>
            <div className="flex items-center justify-between text-slate-400">
              <span>{t.dashboard.restorePointLabel}</span>
              <span className="text-slate-300">Backup automático</span>
            </div>
          </div>

          <button
            onClick={onOpenBoostModal}
            className="w-full py-3 px-4 rounded-lg bg-gradient-to-r from-purple-600 via-indigo-600 to-violet-600 hover:from-purple-500 hover:to-violet-500 text-white font-bold text-xs uppercase tracking-wider shadow-lg shadow-purple-600/30 transition-all cursor-pointer border border-purple-400/40 active:scale-[0.98] flex items-center justify-center gap-2"
          >
            <Zap className="w-4 h-4 fill-current" />
            <span>{t.dashboard.executeBoost}</span>
          </button>
        </div>
      </div>

      {/* Motherboard & Platform Telemetry Detail */}
      <div className="p-4 rounded-xl bg-[#0f121b] border border-slate-800/80">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 pb-3 border-b border-slate-800/60">
          <div className="flex items-center gap-2">
            <CircuitBoard className="w-4 h-4 text-indigo-400" />
            <h3 className="text-xs font-bold text-white uppercase tracking-wider">
              {t.dashboard.motherboardSensors}
            </h3>
          </div>
          <div className="text-xs font-mono text-slate-400 truncate">
            {telemetry.motherboard.model && telemetry.motherboard.model !== 'Não informado'
              ? telemetry.motherboard.model
              : 'Placa-mãe padrão'}
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 pt-3 text-xs font-mono tabular-nums">
          <div>
            <span className="text-slate-500 block text-[10px] font-sans">{t.dashboard.vrmTemp}</span>
            <span className="font-semibold text-slate-200">
              {(telemetry.motherboard.temperatures.vrmAvailable ?? (telemetry.motherboard.temperatures.vrm > 0))
                ? `${telemetry.motherboard.temperatures.vrm.toFixed(1)}°C`
                : <MissingValue />}
            </span>
          </div>
          <div>
            <span className="text-slate-500 block text-[10px] font-sans">{t.dashboard.chipsetTemp}</span>
            <span className="font-semibold text-slate-200">
              {(telemetry.motherboard.temperatures.chipsetAvailable ?? (telemetry.motherboard.temperatures.chipset > 0))
                ? `${telemetry.motherboard.temperatures.chipset.toFixed(1)}°C`
                : <MissingValue />}
            </span>
          </div>
          <div>
            <span className="text-slate-500 block text-[10px] font-sans">{t.dashboard.rail12v}</span>
            <span className="font-semibold text-emerald-400">
              {telemetry.motherboard.voltages.v12 > 0
                ? `${telemetry.motherboard.voltages.v12.toFixed(2)} V`
                : <MissingValue />}
            </span>
          </div>
          <div>
            <span className="text-slate-500 block text-[10px] font-sans">{t.dashboard.rail5v}</span>
            <span className="font-semibold text-slate-200">
              {telemetry.motherboard.voltages.v5 > 0
                ? `${telemetry.motherboard.voltages.v5.toFixed(2)} V`
                : <MissingValue />}
            </span>
          </div>
          <div>
            <span className="text-slate-500 block text-[10px] font-sans">{t.dashboard.cpuFan}</span>
            <span className="font-semibold text-slate-200">
              {telemetry.motherboard.fans.cpuFanRPM > 0
                ? `${telemetry.motherboard.fans.cpuFanRPM} RPM`
                : <MissingValue />}
            </span>
          </div>
          <div>
            <span className="text-slate-500 block text-[10px] font-sans">{t.dashboard.pumpAio}</span>
            <span className="font-semibold text-purple-300">
              {telemetry.motherboard.fans.pumpRPM > 0
                ? `${telemetry.motherboard.fans.pumpRPM} RPM`
                : <MissingValue />}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};

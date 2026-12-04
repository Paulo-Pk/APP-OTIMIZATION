import React, { useEffect, useState, useCallback } from 'react';
import {
  Cpu,
  Flame,
  CircuitBoard,
  HardDrive,
  Activity,
  Clock,
  Shield,
  XCircle,
  RefreshCw,
  Download,
} from 'lucide-react';
import { HardwareTelemetry } from '../../types';
import { useI18n } from '../../i18n';
import { nativeBridge } from '../../services/nativeBridge';

interface HardwareMonitorViewProps {
  telemetry: HardwareTelemetry;
}

type MonitorSubTab = 'sensors' | 'processes' | 'history';

interface TelemetrySamplePoint {
  time: string;
  cpuLoad: number | null;
  cpuTemp: number | null;
  gpuTemp: number | null;
  gpuHotspot: number | null;
  ramUsedPercent: number | null;
}

const read = (obj: any, key: string) => obj?.[key] ?? obj?.[key.charAt(0).toUpperCase() + key.slice(1)];

export const HardwareMonitorView: React.FC<HardwareMonitorViewProps> = ({
  telemetry,
}) => {
  const { t } = useI18n();
  const [activeSubTab, setActiveSubTab] = useState<MonitorSubTab>('sensors');

  // SMART real status
  const [smartDisks, setSmartDisks] = useState<any[]>([]);
  const [isLoadingSmart, setIsLoadingSmart] = useState(false);

  // Real-time Processes
  const [processes, setProcesses] = useState<any[]>([]);
  const [processFilter, setProcessFilter] = useState('');
  const [isLoadingProcesses, setIsLoadingProcesses] = useState(false);
  const [processFeedback, setProcessFeedback] = useState<string | null>(null);
  const [confirmTerminateTarget, setConfirmTerminateTarget] = useState<{ pid: number; name: string } | null>(null);

  // In-session rolling 1s telemetry history (strictly real measured points)
  const [historyPoints, setHistoryPoints] = useState<TelemetrySamplePoint[]>([]);
  const [installingPawnIo, setInstallingPawnIo] = useState(false);
  const [pawnIoStatusMsg, setPawnIoStatusMsg] = useState<string | null>(null);

  const handleInstallPawnIo = async () => {
    setInstallingPawnIo(true);
    setPawnIoStatusMsg(null);
    const res = await nativeBridge.installThermalDriverPawnIo();
    setInstallingPawnIo(false);
    if (res.success) {
      setPawnIoStatusMsg(
        res.cpuTemperatureAfter
          ? `Driver PawnIO instalado com sucesso! Temperatura lida agora: ${res.cpuTemperatureAfter.toFixed(1)} °C.`
          : res.message || 'Driver térmico PawnIO instalado e sensores reinicializados.'
      );
    } else {
      setPawnIoStatusMsg(res.error || res.message || 'Não foi possível instalar o driver PawnIO automaticamente.');
    }
  };

  const hasCpuTemperature = Boolean((telemetry.cpu.temperatureAvailable ?? true) && telemetry.cpu.temperature > 0);
  const hasGpuCoreTemperature = Boolean((telemetry.gpu.temperatureAvailable ?? true) && telemetry.gpu.temperature > 0);
  const hasGpuHotspotTemperature = Boolean((telemetry.gpu.hotspotAvailable ?? true) && telemetry.gpu.hotspot > 0);
  const hasGpuTemps = hasGpuCoreTemperature && hasGpuHotspotTemperature;
  const hasCpuLoadReading = (telemetry.sensors || []).some((sensor) => sensor.hardwareType.toLowerCase() === 'cpu' && sensor.sensorType === 'Load' && /total/i.test(sensor.name) && sensor.isAvailable && sensor.value !== null && Number.isFinite(sensor.value));
  const vramUsedMB = telemetry.gpu.vramUsedMB > 0 ? telemetry.gpu.vramUsedMB : null;
  const vramTotalMB = telemetry.gpu.vramTotalMB > 0 ? telemetry.gpu.vramTotalMB : null;
  const sensorTypeLabels: Record<string, string> = { Temperature: 'Temperatura', Fan: 'Ventoinha', Clock: 'Frequência', Load: 'Uso', Voltage: 'Tensão', Power: 'Consumo' };
  const hardwareTypeLabels: Record<string, string> = { Cpu: 'Processador', Gpu: 'Placa de vídeo', Memory: 'Memória', Motherboard: 'Placa-mãe', Storage: 'Armazenamento' };
  const sensorTypeLabel = (type: string) => sensorTypeLabels[type] || type;
  const hardwareTypeLabel = (type: string) => type.toLowerCase().startsWith('gpu') ? 'Placa de vídeo' : type.toLowerCase().startsWith('cpu') ? 'Processador' : hardwareTypeLabels[type] || type;

  // Record real telemetry points into rolling history whenever values update
  useEffect(() => {
    const hasAnyReal = hasCpuLoadReading || hasCpuTemperature || hasGpuCoreTemperature || telemetry.ram.totalGB > 0;
    if (!hasAnyReal) return;
    const now = new Date();
    const label = now.toTimeString().slice(0, 8);
    const ramPct = telemetry.ram.totalGB > 0
      ? Math.round(((telemetry.ram.totalGB - telemetry.ram.availableGB) / telemetry.ram.totalGB) * 100)
      : null;

    setHistoryPoints((prev) => [
      ...prev.slice(-59),
      {
        time: label,
        cpuLoad: hasCpuLoadReading ? Math.round(telemetry.cpu.load) : null,
        cpuTemp: hasCpuTemperature ? Number(telemetry.cpu.temperature.toFixed(1)) : null,
        gpuTemp: hasGpuCoreTemperature ? Number(telemetry.gpu.temperature.toFixed(1)) : null,
        gpuHotspot: hasGpuHotspotTemperature ? Number(telemetry.gpu.hotspot.toFixed(1)) : null,
        ramUsedPercent: ramPct,
      },
    ]);
  }, [
    telemetry.cpu.load,
    telemetry.cpu.temperature,
    telemetry.gpu.temperature,
    telemetry.gpu.hotspot,
    telemetry.ram.availableGB,
    telemetry.ram.totalGB,
    hasCpuLoadReading,
    hasCpuTemperature,
    hasGpuCoreTemperature,
    hasGpuHotspotTemperature,
  ]);

  const loadSmartHealth = useCallback(async () => {
    if (!nativeBridge.getStatus().isConnected) return;
    setIsLoadingSmart(true);
    const res = await nativeBridge.queryDiskSmartHealth();
    setIsLoadingSmart(false);
    if (res?.disks) setSmartDisks(res.disks);
  }, []);

  const loadProcesses = useCallback(async () => {
    if (!nativeBridge.getStatus().isConnected) return;
    setIsLoadingProcesses(true);
    const res = await nativeBridge.fetchTopProcesses(40);
    setIsLoadingProcesses(false);
    if (res?.processes) setProcesses(res.processes);
  }, []);

  useEffect(() => {
    void loadSmartHealth();
  }, [loadSmartHealth]);

  useEffect(() => {
    if (activeSubTab !== 'processes') return;
    void loadProcesses();
    const interval = window.setInterval(() => { void loadProcesses(); }, 3000);
    return () => window.clearInterval(interval);
  }, [activeSubTab, loadProcesses]);

  const handleConfirmTerminate = async () => {
    if (!confirmTerminateTarget) return;
    const { pid, name } = confirmTerminateTarget;
    setConfirmTerminateTarget(null);
    const res = await nativeBridge.terminateProcess(pid, name, true);
    setProcessFeedback(res.ok ? (read(res.data, 'message') || `Processo ${name} encerrado.`) : (res.error || 'Não foi possível encerrar o processo.'));
    await loadProcesses();
  };

  const filteredProcesses = processes.filter((p) => {
    if (!processFilter.trim()) return true;
    const n = String(read(p, 'processName') || read(p, 'name') || '').toLowerCase();
    const title = String(read(p, 'mainWindowTitle') || read(p, 'windowTitle') || '').toLowerCase();
    return n.includes(processFilter.toLowerCase()) || title.includes(processFilter.toLowerCase());
  });

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Title Header */}
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 p-5 rounded-xl bg-gradient-to-r from-[#121522] via-[#161a29] to-[#0f111a] border border-purple-900/30">
        <div>
          <div className="flex items-center gap-2 text-xs uppercase tracking-wider text-purple-400 font-bold">
            <Cpu className="w-4 h-4" /> {t.hardwareMonitor.subtitle}
          </div>
          <h1 className="text-xl font-black text-white mt-0.5">Monitoramento do PC</h1>
          <p className="text-xs text-slate-400 mt-1 max-w-xl leading-relaxed">
            Temperaturas, uso e espaço dos componentes. Os números são lidos do agente Windows; quando um sensor não existe, mostramos “Não disponível” em vez de inventar valores.
          </p>
        </div>

        <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#0e111a] border border-slate-800 text-xs font-mono text-slate-300">
          <span
            className={`w-2 h-2 rounded-full ${
              (hasCpuLoadReading || telemetry.cpu.temperature > 0 || telemetry.cpu.frequencyGHz > 0) ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'
            }`}
          />
          <span>{t.hardwareMonitor.pollingLabel}</span>
        </div>
      </div>

      {/* Sub-tabs Bar */}
      <div className="flex flex-wrap items-center gap-2 p-3 rounded-xl bg-[#0f121b] border border-slate-800">
        {[
          { id: 'sensors' as const, label: 'Sensores & SMART', icon: Cpu },
          { id: 'processes' as const, label: 'Processos em Tempo Real', icon: Activity },
          { id: 'history' as const, label: 'Histórico Térmico & Uso', icon: Clock },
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
            </button>
          );
        })}
      </div>

      {/* TAB 1: SENSORS & SMART (100% existing layout + real SMART section) */}
      {activeSubTab === 'sensors' && (
        <>
          {/* CPU In-Depth Section with Per-Core Load */}
          <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-4">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 pb-3 border-b border-slate-800/80">
              <div className="flex items-center gap-2">
                <Cpu className="w-5 h-5 text-purple-400" />
                <div>
                  <h2 className="text-sm font-bold text-white uppercase tracking-wider">
                    {telemetry.cpu.name || t.common.sensorNotAvailable}
                  </h2>
                  <span className="text-xs font-mono text-slate-500">
                    Socket {telemetry.cpu.socket} ·{' '}
                    {telemetry.cpu.cores > 0
                      ? `${telemetry.cpu.cores} Cores / ${telemetry.cpu.threads} Threads`
                      : telemetry.cpu.threads > 0
                      ? `${telemetry.cpu.threads} Threads`
                      : t.common.sensorNotAvailable}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-4 text-xs font-mono">
                <div>
                  <span className="text-slate-500">{t.hardwareMonitor.vcoreVoltage} </span>
                  <span className="text-slate-200 font-semibold">
                    {telemetry.cpu.voltageV > 0
                      ? `${telemetry.cpu.voltageV.toFixed(3)} V`
                      : t.common.sensorNotAvailable}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500">{t.hardwareMonitor.pptPower} </span>
                  <span className="text-slate-200 font-semibold">
                    {telemetry.cpu.powerWatts > 0
                      ? `${telemetry.cpu.powerWatts.toFixed(1)} W`
                      : t.common.sensorNotAvailable}
                  </span>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="p-3 rounded-lg bg-[#0a0c13] border border-slate-800/80">
                <span className="text-[10px] text-slate-500 uppercase block">Temperatura da CPU</span>
                <span className="text-lg font-mono font-bold text-white">{hasCpuTemperature ? `${telemetry.cpu.temperature.toFixed(1)}°C` : t.common.sensorNotAvailable}</span>
              </div>
              <div className="p-3 rounded-lg bg-[#0a0c13] border border-slate-800/80">
                <span className="text-[10px] text-slate-500 uppercase block">Frequência da CPU</span>
                <span className="text-lg font-mono font-bold text-purple-300">{telemetry.cpu.frequencyGHz > 0 ? `${Math.round(telemetry.cpu.frequencyGHz * 1000).toLocaleString('pt-BR')} MHz` : t.common.sensorNotAvailable}</span>
              </div>
              <div className="p-3 rounded-lg bg-[#0a0c13] border border-slate-800/80">
                <span className="text-[10px] text-slate-500 uppercase block">Uso da CPU</span>
                <span className="text-lg font-mono font-bold text-cyan-300">{hasCpuLoadReading ? `${telemetry.cpu.load.toFixed(0)}%` : t.common.sensorNotAvailable}</span>
              </div>
            </div>

            {nativeBridge.getStatus().isConnected && !hasCpuTemperature && (
              <div className="p-3.5 rounded-lg bg-[#141726] border border-purple-500/35 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="text-xs font-semibold text-white">
                    Leitura térmica da CPU requer o driver assinado PawnIO (Intel e AMD)
                  </div>
                  <p className="text-[11px] text-slate-400">
                    No Windows 10/11 com Integridade de Memória ativa, o leitor de sensores precisa do driver PawnIO para acessar temperaturas de processadores Intel Core, AMD Ryzen e placa-mãe.
                  </p>
                  {pawnIoStatusMsg && (
                    <p className="text-[11px] text-purple-300 font-medium pt-1">{pawnIoStatusMsg}</p>
                  )}
                </div>
                <button
                  onClick={() => void handleInstallPawnIo()}
                  disabled={installingPawnIo}
                  className="shrink-0 flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap"
                >
                  {installingPawnIo ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  <span>{installingPawnIo ? 'Instalando...' : 'Instalar Driver PawnIO'}</span>
                </button>
              </div>
            )}

            <div>
              <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider block mb-2">
                {t.hardwareMonitor.perCoreLoad}
              </span>
              {telemetry.cpu.coreList.length > 0 ? (
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2.5">
                  {telemetry.cpu.coreList.map((core) => (
                    <div
                      key={core.coreId}
                      className="p-2.5 rounded-lg bg-[#0a0c13] border border-slate-800/80 space-y-1.5"
                    >
                      <div className="flex items-center justify-between text-[11px] font-mono">
                        <span className="text-slate-400 font-semibold">
                          {t.hardwareMonitor.coreLabel} #{core.coreId}
                        </span>
                        <span className="text-purple-400 font-bold">{core.load}%</span>
                      </div>
                      <div className="w-full bg-slate-800 h-1.5 rounded-full overflow-hidden">
                        <div
                          className="bg-purple-500 h-full transition-all duration-300"
                          style={{ width: `${core.load}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[10px] font-mono text-slate-500">
                        <span>
                          {core.frequencyGHz !== null && core.frequencyGHz > 0 ? `${Math.round(core.frequencyGHz * 1000).toLocaleString('pt-BR')} MHz` : '--'}
                        </span>
                        <span>{core.temp !== null && core.temp > 0 ? `${core.temp.toFixed(0)}°C` : '--'}</span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="p-4 rounded-lg bg-[#0a0c13] border border-slate-800/80 text-xs text-slate-500 font-mono">
                  {t.common.sensorNotAvailable}
                </div>
              )}
            </div>
          </div>

          {/* GPU In-Depth Section */}
          <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-4">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 pb-3 border-b border-slate-800/80">
              <div className="flex items-center gap-2">
                <Flame className="w-5 h-5 text-rose-400" />
                <div>
                  <h2 className="text-sm font-bold text-white uppercase tracking-wider">
                    {telemetry.gpu.name || t.common.sensorNotAvailable}
                  </h2>
                  <span className="text-xs font-mono text-slate-500">
                    {t.hardwareMonitor.vendor} {telemetry.gpu.vendor} · {t.hardwareMonitor.interface}{' '}
                    {telemetry.gpu.pcieLane}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-3 text-xs font-mono">
                <span className="px-2.5 py-1 rounded bg-slate-800 text-slate-300">
                  {t.hardwareMonitor.gpuFans}{' '}
                  {telemetry.gpu.fansRPM > 0
                    ? `${telemetry.gpu.fansRPM} RPM (${telemetry.gpu.fanSpeedPercent}%)`
                    : t.common.sensorNotAvailable}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
              <div className="p-3 rounded-lg bg-[#0a0c13] border border-slate-800/80">
                <span className="text-[10px] text-slate-500 uppercase block">Temperatura da GPU</span>
                <span className="text-base font-mono font-bold text-white">
                  {hasGpuCoreTemperature ? `${telemetry.gpu.temperature.toFixed(1)}°C` : t.common.sensorNotAvailable}
                </span>
                <span className="text-[10px] text-emerald-400 block mt-0.5">{hasGpuCoreTemperature ? t.common.good : '--'}</span>
              </div>

              <div className="p-3 rounded-lg bg-[#0a0c13] border border-slate-800/80">
                <span className="text-[10px] text-slate-500 uppercase block">Hotspot</span>
                <span className="text-base font-mono font-bold text-amber-400">
                  {hasGpuHotspotTemperature ? `${telemetry.gpu.hotspot.toFixed(1)}°C` : t.common.sensorNotAvailable}
                </span>
                <span className="text-[10px] text-slate-400 block mt-0.5">
                  Delta: {hasGpuTemps ? `+${(telemetry.gpu.hotspot - telemetry.gpu.temperature).toFixed(1)}°C` : t.common.sensorNotAvailable}
                </span>
              </div>

              <div className="p-3 rounded-lg bg-[#0a0c13] border border-slate-800/80">
                <span className="text-[10px] text-slate-500 uppercase block">{t.hardwareMonitor.gpuVramTemp}</span>
                <span className="text-base font-mono font-bold text-slate-200">
                  {(telemetry.gpu.memoryTempAvailable ?? (telemetry.gpu.memoryTemp > 0)) ? `${telemetry.gpu.memoryTemp.toFixed(1)}°C` : t.common.sensorNotAvailable}
                </span>
                <span className="text-[10px] text-slate-400 block mt-0.5">VRAM</span>
              </div>

              <div className="p-3 rounded-lg bg-[#0a0c13] border border-slate-800/80">
                <span className="text-[10px] text-slate-500 uppercase block">{t.hardwareMonitor.gpuClock}</span>
                <span className="text-base font-mono font-bold text-purple-300">
                  {telemetry.gpu.clockMHz > 0 ? `${telemetry.gpu.clockMHz} MHz` : t.common.sensorNotAvailable}
                </span>
                <span className="text-[10px] text-slate-400 block mt-0.5">{telemetry.gpu.clockMHz > 0 ? t.hardwareMonitor.boostActive : '--'}</span>
              </div>

              <div className="p-3 rounded-lg bg-[#0a0c13] border border-slate-800/80">
                <span className="text-[10px] text-slate-500 uppercase block">{t.hardwareMonitor.gpuPower}</span>
                <span className="text-base font-mono font-bold text-slate-200">
                  {telemetry.gpu.powerWatts > 0 ? `${telemetry.gpu.powerWatts.toFixed(0)} W` : t.common.sensorNotAvailable}
                </span>
                <span className="text-[10px] text-slate-400 block mt-0.5">{telemetry.gpu.powerWatts > 0 ? t.hardwareMonitor.tgpNormal : '--'}</span>
              </div>

              <div className="p-3 rounded-lg bg-[#0a0c13] border border-slate-800/80">
                <span className="text-[10px] text-slate-500 uppercase block">{t.hardwareMonitor.vramAllocation}</span>
                <span className="text-base font-mono font-bold text-cyan-300">
                  {vramUsedMB !== null
                    ? `${(vramUsedMB / 1024).toFixed(1)} GB`
                    : vramTotalMB !== null && vramTotalMB > 0
                    ? `${(vramTotalMB / 1024).toFixed(0)} GB`
                    : t.common.sensorNotAvailable}
                </span>
                <span className="text-[10px] text-slate-400 block mt-0.5">
                  {vramTotalMB !== null && vramTotalMB > 0 ? `${t.hardwareMonitor.of} ${(vramTotalMB / 1024).toFixed(0)} GB` : vramUsedMB !== null ? 'Em uso dedicado' : '--'}
                </span>
              </div>
            </div>
          </div>

          {/* Memory & Storage Health Detail */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-3">
              <div className="flex items-center justify-between pb-2 border-b border-slate-800/80">
                <div className="flex items-center gap-2">
                  <CircuitBoard className="w-4 h-4 text-cyan-400" />
                  <h3 className="text-xs font-bold text-white uppercase tracking-wider">{t.hardwareMonitor.ramConfigTitle}</h3>
                </div>
                <span className="text-xs font-mono text-cyan-300">{telemetry.ram.channels}</span>
              </div>

              <div className="space-y-2 text-xs">
                <div className="flex justify-between text-slate-300">
                  <span>{t.hardwareMonitor.ramCapacity}</span>
                  <span className="font-mono font-bold text-white">{telemetry.ram.totalGB > 0 ? `${telemetry.ram.totalGB} GB` : t.common.sensorNotAvailable}</span>
                </div>
                <div className="flex justify-between text-slate-300">
                  <span>{t.hardwareMonitor.ramSpeed}</span>
                  <span className="font-mono text-slate-200">{telemetry.ram.speedMT > 0 ? `${telemetry.ram.speedMT} MT/s (${telemetry.ram.type})` : t.common.sensorNotAvailable}</span>
                </div>
                <div className="flex justify-between text-slate-300">
                  <span>{t.hardwareMonitor.ramAvailable}</span>
                  <span className="font-mono text-slate-200">{telemetry.ram.totalGB > 0 ? `${telemetry.ram.availableGB.toFixed(1)} GB` : t.common.sensorNotAvailable}</span>
                </div>
              </div>
            </div>

            <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold text-white uppercase tracking-wider">Leituras dos componentes</h3>
                <span className="text-[11px] text-slate-500">{(telemetry.sensors || []).filter((sensor) => sensor.isAvailable && sensor.value !== null).length} sensores disponíveis</span>
              </div>
              {(telemetry.sensors || []).filter((sensor) => sensor.isAvailable && sensor.value !== null).length > 0 ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                  {(telemetry.sensors || []).filter((sensor) => sensor.isAvailable && sensor.value !== null).map((sensor) => (
                    <div key={sensor.identifier} className="rounded-lg bg-[#0a0c13] border border-slate-800 px-3 py-2">
                      <div className="text-[10px] text-slate-500">{hardwareTypeLabel(sensor.hardwareType)} · {sensorTypeLabel(sensor.sensorType)}</div>
                      <div className="text-xs text-slate-300 truncate">{sensor.name}</div>
                      <div className="text-sm font-mono font-bold text-white">{Number(sensor.value).toFixed(1)} {sensor.unit}</div>
                    </div>
                  ))}
                </div>
              ) : <p className="text-xs text-slate-500">O agente não disponibilizou leituras individuais nesta sessão.</p>}
            </div>

            <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-3 lg:col-span-2">
              <div className="flex items-center justify-between pb-2 border-b border-slate-800/80">
                <div className="flex items-center gap-2">
                  <HardDrive className="w-4 h-4 text-emerald-400" />
                  <h3 className="text-xs font-bold text-white uppercase tracking-wider">{t.hardwareMonitor.diskDiagnosticsTitle} & SMART</h3>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-mono text-emerald-400">{telemetry.disks.length} {t.hardwareMonitor.drivesDetected}</span>
                  <button
                    onClick={() => void loadSmartHealth()}
                    disabled={isLoadingSmart}
                    className="px-2.5 py-1 rounded bg-[#171b2a] border border-slate-700 text-slate-200 text-[11px] cursor-pointer disabled:opacity-50"
                  >
                    {isLoadingSmart ? 'Consultando SMART...' : 'Atualizar SMART'}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                {telemetry.disks.length > 0 ? (
                  telemetry.disks.map((disk) => (
                    <div key={disk.id} className="p-2.5 rounded-lg bg-[#0a0c13] border border-slate-800/60 space-y-1">
                      <div className="flex justify-between items-center">
                        <span className="font-bold text-white truncate max-w-xs">{disk.model}</span>
                        <span className="text-emerald-400 font-mono text-[11px] font-bold">
                          {disk.smartStatus === 'N/D' ? 'Saúde não informada' : `${t.hardwareMonitor.health} ${disk.healthPercent}%`}
                        </span>
                      </div>
                      <div className="flex justify-between text-slate-400 text-[11px] font-mono">
                        <span>{disk.capacityGB > 0 ? `${disk.freeSpaceGB.toFixed(1)} GB ${t.hardwareMonitor.freeOf} ${disk.capacityGB.toFixed(1)} GB` : t.common.sensorNotAvailable}</span>
                        <span>Temperatura: {disk.temperature > 0 ? `${disk.temperature}°C` : t.common.sensorNotAvailable} · Estado: {disk.smartStatus === 'N/D' ? 'Não informado' : disk.smartStatus}</span>
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="p-3 rounded-lg bg-[#0a0c13] border border-slate-800/60 text-slate-500 font-mono">
                    {t.common.sensorNotAvailable}
                  </div>
                )}

                {smartDisks.map((sd, idx) => (
                  <div key={idx} className="p-2.5 rounded-lg bg-[#0a0c13] border border-slate-800/60 space-y-1">
                    <div className="flex justify-between items-center">
                      <span className="font-bold text-white truncate">{String(read(sd, 'model') || 'Disco físico')}</span>
                      <span className={`font-mono text-[11px] font-bold ${read(sd, 'predictFailure') ? 'text-rose-400' : 'text-cyan-300'}`}>
                        {String(read(sd, 'healthStatus') || read(sd, 'smartStatus') || 'SMART indisponível')}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400 font-mono">
                      Interface: {String(read(sd, 'interfaceType') || 'N/D')} · Capacidade: {Number(read(sd, 'sizeGb') || 0).toFixed(1)} GB
                    </div>
                    <div className="text-[11px] text-slate-500">{String(read(sd, 'diagnosticDetail') || read(sd, 'diagnosticNote') || '')}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </>
      )}

      {/* TAB 2: REAL-TIME PROCESSES */}
      {activeSubTab === 'processes' && (
        <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-2 border-b border-slate-800 text-xs">
            <div>
              <span className="font-bold text-white uppercase tracking-wider block">Processos em Tempo Real</span>
              <span className="text-slate-400">Processos críticos do Windows, drivers e anti-cheat são protegidos e não podem ser encerrados por aqui.</span>
            </div>
            <div className="flex items-center gap-2">
              <input
                value={processFilter}
                onChange={(e) => setProcessFilter(e.target.value)}
                placeholder="Filtrar processo..."
                className="px-3 py-1.5 rounded-lg bg-[#0a0c13] border border-slate-800 text-white text-xs outline-none focus:border-purple-500"
              />
              <button
                onClick={() => void loadProcesses()}
                disabled={isLoadingProcesses}
                className="px-3 py-1.5 rounded-lg bg-[#171b2a] border border-slate-700 text-slate-200 flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isLoadingProcesses ? 'animate-spin' : ''}`} />
                <span>Atualizar</span>
              </button>
            </div>
          </div>

          {processFeedback && (
            <div className="p-3 rounded-lg bg-[#141829] border border-purple-500/40 text-xs text-purple-200 flex justify-between">
              <span>{processFeedback}</span>
              <button onClick={() => setProcessFeedback(null)} className="text-slate-400 hover:text-white cursor-pointer">Fechar</button>
            </div>
          )}

          {filteredProcesses.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400 bg-[#0a0c13] rounded-lg border border-slate-800">
              Conecte o agente Windows para listar o consumo real de CPU e memória RAM por processo.
            </div>
          ) : (
            <div className="divide-y divide-slate-800/80 max-h-[540px] overflow-y-auto">
              {filteredProcesses.map((p) => {
                const pid = Number(read(p, 'processId') || 0);
                const name = String(read(p, 'processName') || read(p, 'name') || '');
                const title = String(read(p, 'mainWindowTitle') || read(p, 'windowTitle') || '');
                const cpuPct = Number(read(p, 'cpuUsagePercent') ?? read(p, 'cpuPercent') ?? 0);
                const ramMb = Number(read(p, 'memoryMb') || 0);
                const threads = Number(read(p, 'threadCount') || 0);
                const isProtected = Boolean(read(p, 'isProtectedSystemProcess') ?? read(p, 'isProtectedSystem'));
                const isHigh = Boolean(read(p, 'isHighResourceConsumer') ?? read(p, 'isHighResource'));
                return (
                  <div key={pid} className="py-2.5 flex items-center justify-between gap-3 text-xs px-2 hover:bg-[#121522] rounded-lg">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-white truncate">{name}</span>
                        <span className="text-[10px] font-mono text-slate-500">PID {pid}</span>
                        {isHigh && (
                          <span className="text-[10px] font-mono px-1.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">Alto consumo</span>
                        )}
                        {isProtected && (
                          <span className="text-[10px] font-mono px-1.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 flex items-center gap-1">
                            <Shield className="w-2.5 h-2.5" /> Protegido
                          </span>
                        )}
                      </div>
                      {title && <div className="text-[11px] text-slate-500 truncate">{title}</div>}
                    </div>

                    <div className="flex items-center gap-4 shrink-0 font-mono">
                      <span className="w-16 text-right text-cyan-300">{cpuPct.toFixed(1)}% CPU</span>
                      <span className="w-20 text-right text-purple-300">{ramMb.toFixed(0)} MB</span>
                      <span className="w-14 text-right text-slate-500 hidden sm:inline">{threads} thr</span>
                      <button
                        disabled={isProtected}
                        onClick={() => setConfirmTerminateTarget({ pid, name })}
                        title={isProtected ? 'Processo essencial protegido pelo PC Control Ultimate' : 'Encerrar processo'}
                        className="px-2.5 py-1 rounded bg-[#181c2d] hover:bg-rose-600/80 border border-slate-700 text-slate-300 hover:text-white text-[11px] disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer flex items-center gap-1 font-sans"
                      >
                        <XCircle className="w-3 h-3" />
                        <span>Encerrar</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: THERMAL & LOAD HISTORY */}
      {activeSubTab === 'history' && (
        <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-4">
          <div className="flex items-center justify-between border-b border-slate-800 pb-2 text-xs">
            <span className="font-bold text-white uppercase tracking-wider">Histórico Recente de Temperaturas e Utilização (Sessão Atual)</span>
            <span className="font-mono text-slate-400">{historyPoints.length} amostra(s) coletada(s)</span>
          </div>

          {historyPoints.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400 bg-[#0a0c13] rounded-lg border border-slate-800">
              Aguardando leituras reais dos sensores pelo agente Windows. Nenhum dado histórico fictício é exibido.
            </div>
          ) : (
            <div className="space-y-2 max-h-[460px] overflow-y-auto font-mono text-xs">
              <div className="grid grid-cols-6 gap-2 px-3 py-1.5 text-[10px] uppercase text-slate-500 border-b border-slate-800">
                <span>Horário</span>
                <span>CPU Uso</span>
                <span>CPU Temp</span>
                <span>GPU Temp</span>
                <span>GPU Hotspot</span>
                <span>RAM Uso</span>
              </div>
              {[...historyPoints].reverse().map((pt, idx) => (
                <div key={idx} className="grid grid-cols-6 gap-2 px-3 py-2 rounded-lg bg-[#0a0c13] border border-slate-800/60">
                  <span className="text-slate-400">{pt.time}</span>
                  <span className="text-cyan-300">{pt.cpuLoad !== null ? `${pt.cpuLoad}%` : 'N/D'}</span>
                  <span className="text-white">{pt.cpuTemp !== null ? `${pt.cpuTemp}°C` : 'N/D'}</span>
                  <span className="text-emerald-300">{pt.gpuTemp !== null ? `${pt.gpuTemp}°C` : 'N/D'}</span>
                  <span className="text-amber-300">{pt.gpuHotspot !== null ? `${pt.gpuHotspot}°C` : 'N/D'}</span>
                  <span className="text-purple-300">{pt.ramUsedPercent !== null ? `${pt.ramUsedPercent}%` : 'N/D'}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Confirmation Modal to Terminate Non-Essential Process */}
      {confirmTerminateTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
          <div className="w-full max-w-md bg-[#0f121b] border border-purple-500/40 rounded-xl p-6 shadow-2xl space-y-4">
            <h3 className="font-bold text-base text-white">Encerrar Processo</h3>
            <p className="text-xs text-slate-300 leading-relaxed">
              Deseja encerrar o processo <strong className="text-white">{confirmTerminateTarget.name}</strong> (PID {confirmTerminateTarget.pid})? Trabalhos não salvos nesse programa podem ser perdidos.
            </p>
            <div className="flex justify-end gap-3">
              <button onClick={() => setConfirmTerminateTarget(null)} className="px-4 py-2 rounded-lg bg-slate-800 text-slate-300 text-xs font-semibold cursor-pointer">Cancelar</button>
              <button onClick={() => void handleConfirmTerminate()} className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold cursor-pointer">Confirmar Encerramento</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

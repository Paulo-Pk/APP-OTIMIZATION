import React, { useState } from 'react';
import {
  Wifi,
  Play,
  Globe,
  Server,
  Activity,
  AlertCircle,
  ShieldCheck,
  RefreshCw,
  AlertTriangle,
} from 'lucide-react';
import { useI18n } from '../../i18n';
import { nativeBridge } from '../../services/nativeBridge';

interface TargetMeasurement {
  id: string;
  server: string;
  location: string;
  host: string;
  protocol?: string;
  pingMs: number | null;
  jitterMs: number | null;
  tcpFailurePercent: number;
  samples: number[];
  isSuccess: boolean;
}

interface DnsMeasurement {
  provider: string;
  dnsIp: string;
  resolveTimeMs: number | null;
  status: string;
  isSuccess: boolean;
}

export const NetworkLabView: React.FC = () => {
  const { t } = useI18n();
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [progressStage, setProgressStage] = useState<string | null>(null);
  const [localPingMs, setLocalPingMs] = useState<number | null>(null);
  const [targetResults, setTargetResults] = useState<TargetMeasurement[]>([]);
  const [avgExternalPing, setAvgExternalPing] = useState<number | null>(null);
  const [avgExternalJitter, setAvgExternalJitter] = useState<number | null>(null);
  const [downloadMbps, setDownloadMbps] = useState<number | null>(null);
  const [dnsResults, setDnsResults] = useState<DnsMeasurement[]>([]);
  const [hasRun, setHasRun] = useState<boolean>(false);
  const [testError, setTestError] = useState<string | null>(null);
  const [partialWarning, setPartialWarning] = useState<string | null>(null);

  const runNetworkAudit = async () => {
    setIsRunning(true);
    setHasRun(true);
    setTestError(null);
    setPartialWarning(null);
    setTargetResults([]);
    setDnsResults([]);
    setLocalPingMs(null);
    setAvgExternalPing(null);
    setAvgExternalJitter(null);
    setDownloadMbps(null);

    const warnings: string[] = [];
    const read = (obj: any, key: string) => obj?.[key] ?? obj?.[key.charAt(0).toUpperCase() + key.slice(1)];

    try {
      const isAgentConnected = nativeBridge.getStatus().isConnected;

      if (isAgentConnected) {
        // STAGE 1 & 2: Native Windows Agent ICMP / TCP / DNS
        setProgressStage('Etapa 1/2: Medindo latência ICMP, handshakes TCP e DNS do Windows...');
        let report: any = null;
        try {
          report = await nativeBridge.runRealNetworkDiagnostics();
        } catch (err) {
          warnings.push(`Falha ao consultar latência/DNS no agente: ${err instanceof Error ? err.message : 'tempo esgotado'}`);
        }

        if (report) {
          const rawTargets = read(report, 'targetResults');
          const mappedTargets: TargetMeasurement[] = (Array.isArray(rawTargets) ? rawTargets : []).map((item: any, index: number) => {
            const tcpLatency = read(item, 'tcpHandshakeMs');
            const connected = Boolean(read(item, 'isTcpConnected'));
            const targetName = String(read(item, 'targetName') || `Destino ${index + 1}`);
            const host = String(read(item, 'hostOrIp') || 'N/D');
            return {
              id: `${index}-${host}`,
              server: targetName,
              location: 'Endpoint público de referência',
              host,
              protocol: 'TCP',
              pingMs: typeof tcpLatency === 'number' ? tcpLatency : null,
              jitterMs: null,
              tcpFailurePercent: connected ? 0 : 100,
              samples: [],
              isSuccess: connected && typeof tcpLatency === 'number',
            };
          });
          setTargetResults(mappedTargets);

          const icmpLatency = read(report, 'averageIcmpLatencyMs');
          const tcpLatency = read(report, 'averageTcpHandshakeMs');
          const jitter = read(report, 'jitterMs');
          setLocalPingMs(typeof icmpLatency === 'number' ? Math.round(icmpLatency) : null);
          setAvgExternalPing(typeof tcpLatency === 'number' ? Math.round(tcpLatency) : null);
          setAvgExternalJitter(typeof jitter === 'number' ? Number(jitter.toFixed(1)) : null);

          const rawDns = read(report, 'dnsChecks');
          const mappedDns: DnsMeasurement[] = (Array.isArray(rawDns) ? rawDns : []).map((item: any) => {
            const resolution = read(item, 'resolutionMs');
            return {
              provider: String(read(item, 'domain') || 'DNS do Windows'),
              dnsIp: 'Servidor configurado no sistema',
              resolveTimeMs: typeof resolution === 'number' && resolution >= 0 ? resolution : null,
              status: String(read(item, 'status') || read(report, 'dnsState') || 'OK'),
              isSuccess: typeof resolution === 'number' && resolution >= 0,
            };
          });
          if (mappedDns.length === 0) {
            const dnsLatency = read(report, 'dnsResolutionMs');
            mappedDns.push({
              provider: 'DNS do Windows',
              dnsIp: 'Servidor configurado no sistema',
              resolveTimeMs: typeof dnsLatency === 'number' && dnsLatency >= 0 ? dnsLatency : null,
              status: String(read(report, 'dnsState') || 'Não informado'),
              isSuccess: typeof dnsLatency === 'number' && dnsLatency >= 0,
            });
          }
          setDnsResults(mappedDns);
        } else {
          warnings.push('O teste de latência/DNS demorou além do limite ou não retornou resposta do agente.');
        }

        // STAGE 2: Independent Throughput test (never invalidates Stage 1 results)
        setProgressStage('Etapa 2/2: Medindo velocidade de download pela internet...');
        try {
          const throughput = await nativeBridge.measureExternalThroughput();
          if (throughput?.available && typeof throughput.downloadMbps === 'number') {
            setDownloadMbps(throughput.downloadMbps);
          } else if (throughput?.error) {
            warnings.push(`Velocidade de download indisponível nesta tentativa (${throughput.error}).`);
          }
        } catch (err) {
          warnings.push(`Teste de download interrompido: ${err instanceof Error ? err.message : 'erro de rede'}.`);
        }

        if (!report && warnings.length > 0) {
          setTestError(warnings.join(' '));
        } else if (warnings.length > 0) {
          setPartialWarning(warnings.join(' '));
        }
      } else {
        // WEB PREVIEW FALLBACK: isolated 3-stage server probes so the module works cleanly in browser preview too
        let anySuccess = false;

        setProgressStage('Etapa 1/3: Medindo latência TCP de serviços externos...');
        try {
          const res = await fetch('/api/network/measure-targets?games=steam,riot,epic,cloudflare', {
            signal: AbortSignal.timeout(25000),
          });
          if (res.ok) {
            const data = await res.json();
            const items: TargetMeasurement[] = Array.isArray(data.results) ? data.results : [];
            setTargetResults(items);
            const okItems = items.filter((i) => i.isSuccess && i.pingMs !== null);
            if (okItems.length > 0) {
              anySuccess = true;
              const avg = okItems.reduce((s, i) => s + (i.pingMs || 0), 0) / okItems.length;
              const jitters = okItems.filter((i) => i.jitterMs !== null).map((i) => i.jitterMs || 0);
              const avgJit = jitters.length > 0 ? jitters.reduce((a, b) => a + b, 0) / jitters.length : 0;
              setLocalPingMs(Math.round(avg));
              setAvgExternalPing(Math.round(avg));
              setAvgExternalJitter(Number(avgJit.toFixed(1)));
            }
          } else {
            warnings.push('Falha ao medir endpoints TCP externos.');
          }
        } catch {
          warnings.push('Tempo esgotado ao medir endpoints TCP externos.');
        }

        setProgressStage('Etapa 2/3: Consultando resolução DNS...');
        try {
          const res = await fetch('/api/network/dns-benchmark', {
            signal: AbortSignal.timeout(15000),
          });
          if (res.ok) {
            const data = await res.json();
            if (Array.isArray(data.results)) {
              setDnsResults(data.results);
              anySuccess = true;
            }
          } else {
            warnings.push('Benchmark de DNS indisponível.');
          }
        } catch {
          warnings.push('Tempo esgotado na consulta de DNS.');
        }

        setProgressStage('Etapa 3/3: Medindo velocidade de download...');
        try {
          const res = await fetch('/api/network/external-throughput', {
            signal: AbortSignal.timeout(20000),
          });
          if (res.ok) {
            const data = await res.json();
            if (data.available && typeof data.downloadMbps === 'number') {
              setDownloadMbps(data.downloadMbps);
              anySuccess = true;
            } else {
              warnings.push(data.error || 'Teste de download indisponível nesta rede.');
            }
          }
        } catch {
          warnings.push('Teste de download demorou além do limite.');
        }

        if (!anySuccess && warnings.length > 0) {
          setTestError(warnings.join(' '));
        } else if (warnings.length > 0) {
          setPartialWarning(warnings.join(' '));
        }
      }
    } catch (error) {
      setTestError(error instanceof Error ? error.message : t.networkLab.measurementUnavailable);
    } finally {
      setProgressStage(null);
      setIsRunning(false);
    }
  };

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Top Banner */}
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 p-5 rounded-xl bg-gradient-to-r from-[#121522] via-[#161a29] to-[#0f111a] border border-purple-900/30">
        <div>
          <div className="flex items-center gap-2 text-xs uppercase tracking-wider text-purple-400 font-bold">
            <Wifi className="w-4 h-4" /> {t.networkLab.subtitle}
          </div>
          <h1 className="text-xl font-black text-white mt-0.5">{t.networkLab.title}</h1>
          <p className="text-xs text-slate-400 mt-1 max-w-xl leading-relaxed">
            {t.networkLab.description}
          </p>
        </div>

        <button
          onClick={runNetworkAudit}
          disabled={isRunning}
          className="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white font-bold text-xs uppercase tracking-wider shadow-lg shadow-purple-600/30 transition-all cursor-pointer border border-purple-400/40 disabled:opacity-50"
        >
          {isRunning ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4 fill-current" />}
          <span>{isRunning ? t.networkLab.testing : t.networkLab.startTest}</span>
        </button>
      </div>

      {/* Live Step-by-Step Progress */}
      {isRunning && progressStage && (
        <div className="p-3.5 rounded-xl bg-[#141829] border border-purple-500/50 text-xs text-purple-200 flex items-center gap-2.5">
          <RefreshCw className="w-4 h-4 text-purple-400 animate-spin shrink-0" />
          <span className="font-semibold">{progressStage}</span>
        </div>
      )}

      {/* Method Distinction Notice */}
      <div className="p-3.5 rounded-xl bg-[#0e121e] border border-purple-500/20 text-xs flex items-center gap-2.5 text-purple-300">
        <ShieldCheck className="w-4 h-4 text-purple-400 shrink-0" />
        <span>
          Em termos simples: verificamos quanto tempo sites e serviços levam para responder, medimos a velocidade de download e conferimos se os endereços da internet estão sendo localizados normalmente. Cada etapa é isolada para que uma falha pontual não cancele as demais medições.
        </span>
      </div>

      {partialWarning && (
        <div className="p-3.5 rounded-xl bg-[#221c11] border border-amber-500/50 text-xs text-amber-200 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
            <span>{partialWarning}</span>
          </div>
          <button
            type="button"
            onClick={runNetworkAudit}
            disabled={isRunning}
            className="px-3 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-200 font-semibold shrink-0 cursor-pointer"
          >
            Tentar novamente
          </button>
        </div>
      )}

      {testError && (
        <div className="p-4 rounded-xl bg-[#261316] border border-rose-500/60 text-xs text-rose-300 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <AlertCircle className="w-5 h-5 text-rose-400 shrink-0" />
            <span>{testError}</span>
          </div>
          <button
            type="button"
            onClick={runNetworkAudit}
            disabled={isRunning}
            className="px-3 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/40 text-rose-200 font-semibold shrink-0 cursor-pointer"
          >
            Tentar novamente
          </button>
        </div>
      )}

      {/* Primary Metrics Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 font-mono tabular-nums">
        <div className="p-4 rounded-xl bg-[#0f121b] border border-slate-800 space-y-1">
          <span className="text-[10px] text-slate-500 uppercase block font-semibold font-sans">
            Latência ICMP externa
          </span>
          <div className="text-2xl font-black text-cyan-400">
            {localPingMs !== null
              ? `${localPingMs} ms`
              : hasRun
              ? t.networkLab.measurementUnavailable
              : '—'}
          </div>
          <span className="text-[10px] text-slate-400 block font-sans">Tempo de resposta dos destinos que responderam</span>
        </div>

        <div className="p-4 rounded-xl bg-[#0f121b] border border-slate-800 space-y-1">
          <span className="text-[10px] text-slate-500 uppercase block font-semibold font-sans">
            Resposta de serviços externos
          </span>
          <div className="text-2xl font-black text-emerald-400">
            {avgExternalPing !== null
              ? `${avgExternalPing} ms`
              : hasRun
              ? t.networkLab.measurementUnavailable
              : '—'}
          </div>
          <span className="text-[10px] text-slate-400 block font-sans">Média de conexão TCP (não é ping da partida)</span>
        </div>

        <div className="p-4 rounded-xl bg-[#0f121b] border border-slate-800 space-y-1">
          <span className="text-[10px] text-slate-500 uppercase block font-semibold font-sans">
            Variação entre as respostas
          </span>
          <div className="text-2xl font-black text-purple-300">
            {avgExternalJitter !== null
              ? `±${avgExternalJitter} ms`
              : hasRun
              ? t.networkLab.measurementUnavailable
              : '—'}
          </div>
          <span className="text-[10px] text-slate-400 block font-sans">{t.networkLab.jitterDesc}</span>
        </div>

        <div className="p-4 rounded-xl bg-[#0f121b] border border-slate-800 space-y-1">
          <span className="text-[10px] text-slate-500 uppercase block font-semibold font-sans">
            Velocidade de download
          </span>
          <div className="text-2xl font-black text-amber-300">
            {downloadMbps !== null
              ? `${downloadMbps} Mbps`
              : hasRun
              ? t.networkLab.measurementUnavailable
              : '—'}
          </div>
          <span className="text-[10px] text-slate-400 block font-sans">Teste de download pela internet</span>
        </div>
      </div>

      <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-white">Comparativo de latência dos serviços</h2>
            <p className="text-[11px] text-slate-400">Comparação visual das conexões medidas nesta verificação</p>
          </div>
          <Activity className="w-5 h-5 text-purple-400" />
        </div>
        {targetResults.length === 0 ? (
          <div className="h-20 flex items-center justify-center rounded-lg bg-[#0a0c13] border border-slate-800 text-xs text-slate-500">
            Execute o teste para preencher este gráfico com medições reais
          </div>
        ) : (
          <div className="space-y-3">
            {targetResults.map((target) => {
              const valid = target.pingMs !== null && target.isSuccess;
              const max = Math.max(1, ...targetResults.map((item) => item.pingMs || 0));
              const width = valid ? Math.max(2, (target.pingMs! / max) * 100) : 0;
              return (
                <div key={target.id} className="grid grid-cols-[minmax(110px,1fr)_3fr_auto] items-center gap-3 text-xs">
                  <span className="truncate text-slate-300">{target.server}</span>
                  <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                    <div className="h-full rounded-full bg-purple-500" style={{ width: `${width}%` }} />
                  </div>
                  <span className="font-mono text-slate-200">{valid ? `${target.pingMs} ms` : 'Sem resposta'}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Real DNS Resolution Benchmark Section */}
      <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-3">
        <div className="flex items-center justify-between pb-2 border-b border-slate-800 text-xs">
          <div className="flex items-center gap-2">
            <Server className="w-4 h-4 text-purple-400" />
            <span className="font-bold text-white uppercase tracking-wider">
              {t.networkLab.dnsTitle}
            </span>
          </div>
          <span className="text-slate-500 font-mono">{t.networkLab.dnsNodeQuery}</span>
        </div>

        {dnsResults.length === 0 ? (
          <div className="text-center py-6 text-xs text-slate-500">
            {hasRun ? t.networkLab.measurementUnavailable : t.networkLab.awaitingTest}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {dnsResults.map((d, i) => (
              <div
                key={i}
                className="p-3.5 rounded-lg bg-[#0a0c13] border border-slate-800 space-y-1.5 text-xs"
              >
                <div className="flex items-center justify-between">
                  <span className="font-bold text-white truncate">{d.provider}</span>
                  <span className="text-[10px] text-slate-500 font-mono">{d.dnsIp}</span>
                </div>
                <div className="flex justify-between items-center text-slate-400 font-mono tabular-nums pt-1">
                  <span>{t.networkLab.resolutionTime}</span>
                  {d.resolveTimeMs !== null ? (
                    <span className="text-emerald-400 font-bold">{d.resolveTimeMs} ms</span>
                  ) : (
                    <span className="text-rose-400 font-semibold">{t.networkLab.measurementUnavailable}</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* External Gaming Servers Real Matrix */}
      <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-3">
        <div className="flex items-center justify-between pb-2 border-b border-slate-800 text-xs">
          <div className="flex items-center gap-2">
            <Globe className="w-4 h-4 text-purple-400" />
            <span className="font-bold text-white uppercase tracking-wider">
              {t.networkLab.externalGamingTargetsTitle}
            </span>
          </div>
          <span className="text-slate-500 font-mono">{t.networkLab.destinationLabel}</span>
        </div>

        {targetResults.length === 0 ? (
          <div className="text-center py-8 text-xs text-slate-500">
            {hasRun ? t.networkLab.measurementUnavailable : t.networkLab.awaitingTest}
          </div>
        ) : (
          <div className="divide-y divide-slate-800/80">
            {targetResults.map((target, idx) => (
              <div key={idx} className="py-3.5 flex items-center justify-between gap-4 text-xs">
                <div className="space-y-0.5">
                  <div className="font-bold text-white flex items-center gap-2">
                    <span>{target.server}</span>
                    <span className="text-[10px] font-mono text-slate-500 font-normal">
                      ({target.host})
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-400">{target.location}</div>
                </div>

                <div className="flex items-center gap-6 font-mono tabular-nums">
                  <div>
                    <span className="text-slate-500 block text-[9px] uppercase">Resposta do serviço</span>
                    {target.pingMs !== null ? (
                      <span
                        className={`text-sm font-bold ${
                          target.pingMs < 60
                            ? 'text-emerald-400'
                            : target.pingMs < 130
                            ? 'text-amber-400'
                            : 'text-slate-300'
                        }`}
                      >
                        {target.pingMs} ms
                      </span>
                    ) : (
                      <span className="text-xs text-rose-400">{t.networkLab.measurementUnavailable}</span>
                    )}
                  </div>

                  <div>
                    <span className="text-slate-500 block text-[9px] uppercase">Variação</span>
                    <span className="text-slate-300 text-sm">
                      {target.jitterMs !== null ? `±${target.jitterMs} ms` : '—'}
                    </span>
                  </div>

                  <div>
                    <span className="text-slate-500 block text-[9px] uppercase">
                      Falha de conexão TCP
                    </span>
                    <span
                      className={`text-sm font-bold ${
                        target.tcpFailurePercent === 0
                          ? 'text-emerald-400'
                          : target.tcpFailurePercent < 30
                          ? 'text-amber-400'
                          : 'text-rose-400'
                      }`}
                    >
                      {target.tcpFailurePercent}%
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

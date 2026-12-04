import React, { useState, useCallback, useEffect } from 'react';
import {
  Stethoscope,
  CheckCircle2,
  AlertTriangle,
  AlertCircle,
  ShieldCheck,
  RefreshCw,
  Wrench,
  Check,
  X,
  Shield,
  Terminal,
  Download,
  Cpu,
  Flame,
  HardDrive,
  MemoryStick,
  Play,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { DiagnosticIssue, HardwareTelemetry, HealthStatus, TabId } from '../../types';
import { useI18n } from '../../i18n';
import { nativeBridge } from '../../services/nativeBridge';
import { computeRealHealthReport } from '../../utils/healthScore';

interface DiagnosticsViewProps {
  telemetry?: HardwareTelemetry;
  onNavigate: (tab: TabId) => void;
  onOpenBoostModal: () => void;
  onApplyDiagnosticFix?: (
    tweakId: string,
    issueTitle: string,
    component: string
  ) => Promise<{ success: boolean; error?: string }>;
}

type DiagSubTab = 'system' | 'tools' | 'security';

interface InteractiveRepairTool {
  id: string;
  title: string;
  category: 'Rede' | 'Integridade do Windows' | 'Armazenamento';
  description: string;
  commandPreview: string;
  requiresAdmin: boolean;
  estimatedTime: string;
}

interface ToolRunResult {
  status: 'idle' | 'running' | 'success' | 'error';
  exitCode?: number;
  commandExecuted?: string;
  outputLog?: string;
  error?: string;
  ranAt?: string;
}

const INTERACTIVE_TOOLS: InteractiveRepairTool[] = [
  {
    id: 'dns-flush',
    title: 'Limpar Cache DNS',
    category: 'Rede',
    description: 'Remove entradas antigas de DNS para resolver lentidão ou sites/jogos que não abrem.',
    commandPreview: 'ipconfig /flushdns',
    requiresAdmin: false,
    estimatedTime: '~2 seg',
  },
  {
    id: 'net-adapter-check',
    title: 'Inspecionar Adaptadores & DNS',
    category: 'Rede',
    description: 'Lista IPs ativos, gateway, servidores DNS configurados e adaptadores de rede reais.',
    commandPreview: 'ipconfig /all',
    requiresAdmin: false,
    estimatedTime: '~2 seg',
  },
  {
    id: 'winsock-audit',
    title: 'Auditoria do Catálogo Winsock',
    category: 'Rede',
    description: 'Inspeciona provedores de rede registrados no Windows sem alterar configurações.',
    commandPreview: 'netsh winsock show catalog',
    requiresAdmin: false,
    estimatedTime: '~3 seg',
  },
  {
    id: 'dns-register',
    title: 'Renovar Registro DNS',
    category: 'Rede',
    description: 'Força o Windows a atualizar o registro dinâmico dos adaptadores DNS.',
    commandPreview: 'ipconfig /registerdns',
    requiresAdmin: true,
    estimatedTime: '~5 seg',
  },
  {
    id: 'dism-checkhealth',
    title: 'DISM CheckHealth (Rápido)',
    category: 'Integridade do Windows',
    description: 'Verifica se a imagem do Windows possui registros de corrupção sinalizados.',
    commandPreview: 'DISM /Online /Cleanup-Image /CheckHealth',
    requiresAdmin: true,
    estimatedTime: '~10 seg',
  },
  {
    id: 'dism-scanhealth',
    title: 'DISM ScanHealth (Profundo)',
    category: 'Integridade do Windows',
    description: 'Escaneia toda a imagem do sistema em busca de arquivos corrompidos sem alterar nada.',
    commandPreview: 'DISM /Online /Cleanup-Image /ScanHealth',
    requiresAdmin: true,
    estimatedTime: '1–3 min',
  },
  {
    id: 'sfc-verifyonly',
    title: 'SFC VerifyOnly (Somente Leitura)',
    category: 'Integridade do Windows',
    description: 'Audita a integridade dos arquivos protegidos do Windows sem modificá-los.',
    commandPreview: 'sfc /verifyonly',
    requiresAdmin: true,
    estimatedTime: '1–2 min',
  },
  {
    id: 'sfc-scannow',
    title: 'SFC ScanNow (Reparar Arquivos)',
    category: 'Integridade do Windows',
    description: 'Escaneia e repara automaticamente arquivos protegidos corrompidos do Windows.',
    commandPreview: 'sfc /scannow',
    requiresAdmin: true,
    estimatedTime: '2–4 min',
  },
  {
    id: 'chkdsk-readonly',
    title: 'CHKDSK Somente-Leitura (C:)',
    category: 'Armazenamento',
    description: 'Inspeciona o sistema de arquivos NTFS da unidade principal sem agendar reinício.',
    commandPreview: 'chkdsk C:',
    requiresAdmin: true,
    estimatedTime: '~30 seg',
  },
];

const read = (obj: any, key: string) => obj?.[key] ?? obj?.[key.charAt(0).toUpperCase() + key.slice(1)];

export const DiagnosticsView: React.FC<DiagnosticsViewProps> = ({
  telemetry,
  onOpenBoostModal,
  onApplyDiagnosticFix,
}) => {
  const { t } = useI18n();
  const [activeSubTab, setActiveSubTab] = useState<DiagSubTab>('system');

  const healthReport = computeRealHealthReport(telemetry);
  const derivedRealIssues: DiagnosticIssue[] = healthReport.detectedIssues.map((issue) => ({
    id: issue.id,
    component: issue.component,
    severity: issue.severity,
    title: issue.title,
    description: issue.evidence,
    recommendation: issue.recommendation,
    autoFixAvailable: Boolean(issue.tweakIdRef),
    tweakIdRef: issue.tweakIdRef,
  }));

  const [fixedIds, setFixedIds] = useState<string[]>([]);
  const [issueToConfirm, setIssueToConfirm] = useState<DiagnosticIssue | null>(null);
  const [toolToConfirm, setToolToConfirm] = useState<InteractiveRepairTool | null>(null);
  const [isFixing, setIsFixing] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isAuditingSystemDoctor, setIsAuditingSystemDoctor] = useState<boolean>(false);
  const [systemDoctorSummary, setSystemDoctorSummary] = useState<string | null>(null);
  const [systemDoctorFindings, setSystemDoctorFindings] = useState<Array<{
    category: string;
    title: string;
    severity: string;
    evidence: string;
    probableCause: string;
    recommendedAction: string;
    requiresAdminForRepair: boolean;
    repairCommandId?: string | null;
  }>>([]);
  const [evidenceRecommendations, setEvidenceRecommendations] = useState<Array<{
    recommendationId: string;
    title: string;
    problemIdentified: string;
    evidenceCollected: string;
    expectedImpact: string;
    riskLevel: string;
    recommendedAction: string;
    targetModule: string;
  }>>([]);

  // Interactive Repair Tools state
  const [toolResults, setToolResults] = useState<Record<string, ToolRunResult>>({});
  const [expandedLogIds, setExpandedLogIds] = useState<Record<string, boolean>>({});
  const [toolCategoryFilter, setToolCategoryFilter] = useState<string>('Todas');

  // Defender & Firewall Security Audit state
  const [securityReport, setSecurityReport] = useState<any | null>(null);
  const [isAuditingSecurity, setIsAuditingSecurity] = useState(false);

  const handleRunSystemDoctorAudit = async () => {
    setErrorMessage(null);
    if (!nativeBridge.getStatus().isConnected) {
      setErrorMessage(t.diagnostics.agentRequiredDiag);
      return;
    }
    setIsAuditingSystemDoctor(true);
    const res = await nativeBridge.runSystemDoctorAudit();
    setIsAuditingSystemDoctor(false);
    if (!res.success) {
      setErrorMessage(res.error || 'Falha ao executar auditoria System Doctor no agente Windows.');
      return;
    }
    setSystemDoctorSummary(res.executiveSummary || null);
    setSystemDoctorFindings(res.findings);
    setEvidenceRecommendations(res.recommendations);
  };

  const handleRunSecurityAudit = useCallback(async () => {
    setErrorMessage(null);
    if (!nativeBridge.getStatus().isConnected) {
      setErrorMessage('Conecte o agente Windows para auditar o Microsoft Defender e as regras do Firewall do Windows.');
      return;
    }
    setIsAuditingSecurity(true);
    const res = await nativeBridge.auditSecurityPosture();
    setIsAuditingSecurity(false);
    if (res?.report) {
      setSecurityReport(res.report);
    } else {
      setErrorMessage('Não foi possível consultar a auditoria de Defender e Firewall.');
    }
  }, []);

  useEffect(() => {
    if (activeSubTab === 'security' && !securityReport && nativeBridge.getStatus().isConnected) {
      void handleRunSecurityAudit();
    }
  }, [activeSubTab, securityReport, handleRunSecurityAudit]);

  const handleExecuteRepairTool = async (tool: InteractiveRepairTool) => {
    setToolToConfirm(null);
    setErrorMessage(null);
    if (!nativeBridge.getStatus().isConnected) {
      setErrorMessage('Esta ferramenta executa comandos reais no Windows e exige o aplicativo desktop instalado com o agente conectado.');
      return;
    }

    setToolResults((prev) => ({
      ...prev,
      [tool.id]: { status: 'running', commandExecuted: tool.commandPreview },
    }));
    setExpandedLogIds((prev) => ({ ...prev, [tool.id]: true }));

    const res = await nativeBridge.executeSystemRepair(tool.id, true);
    setToolResults((prev) => ({
      ...prev,
      [tool.id]: {
        status: res.success ? 'success' : 'error',
        exitCode: res.exitCode,
        commandExecuted: res.commandExecuted || tool.commandPreview,
        outputLog: res.outputLog || res.error || 'Sem saída textual.',
        error: res.error,
        ranAt: new Date().toLocaleTimeString(),
      },
    }));
  };

  const handleExportReport = (format: 'txt' | 'json') => {
    const timestamp = new Date().toISOString();
    const payload = {
      generatedAt: timestamp,
      app: 'PC Control Ultimate — Diagnóstico do PC',
      hardwareSnapshot: telemetry
        ? {
            cpu: { name: telemetry.cpu.name, tempC: telemetry.cpu.temperature, loadPct: telemetry.cpu.load },
            gpu: { name: telemetry.gpu.name, tempC: telemetry.gpu.temperature, hotspotC: telemetry.gpu.hotspot, utilPct: telemetry.gpu.utilization },
            ram: { usedGB: telemetry.ram.usedGB, totalGB: telemetry.ram.totalGB, pct: telemetry.ram.percentage },
            disks: telemetry.disks.map((d) => ({ model: d.model, freeGB: d.freeSpaceGB, capGB: d.capacityGB, tempC: d.temperature })),
          }
        : null,
      systemDoctorSummary,
      systemDoctorFindings,
      evidenceRecommendations,
      executedTools: toolResults,
      securityReport,
    };

    let blob: Blob;
    let filename: string;
    if (format === 'json') {
      blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
      filename = `pc-control-diagnostico-${Date.now()}.json`;
    } else {
      const lines = [
        '=== RELATÓRIO DE DIAGNÓSTICO — PC CONTROL ULTIMATE ===',
        `Data: ${new Date().toLocaleString()}`,
        '',
        '--- HARDWARE EM TEMPO REAL ---',
        `CPU: ${telemetry?.cpu.name || 'N/D'} | Temp: ${telemetry?.cpu.temperature ? telemetry.cpu.temperature.toFixed(1) + '°C' : 'N/D'} | Uso: ${telemetry?.cpu.load ? telemetry.cpu.load.toFixed(0) + '%' : 'N/D'}`,
        `GPU: ${telemetry?.gpu.name || 'N/D'} | Temp: ${telemetry?.gpu.temperature ? telemetry.gpu.temperature.toFixed(1) + '°C' : 'N/D'} | Hotspot: ${telemetry?.gpu.hotspot ? telemetry.gpu.hotspot.toFixed(1) + '°C' : 'N/D'}`,
        `RAM: ${telemetry?.ram.totalGB ? `${telemetry.ram.usedGB.toFixed(1)} / ${telemetry.ram.totalGB.toFixed(1)} GB (${telemetry.ram.percentage.toFixed(0)}%)` : 'N/D'}`,
        '',
        '--- SYSTEM DOCTOR ---',
        systemDoctorSummary || 'Auditoria System Doctor não executada nesta sessão.',
        ...systemDoctorFindings.map((f) => `[${f.severity}] (${f.category}) ${f.title} — ${f.evidence} | Ação: ${f.recommendedAction}`),
        '',
        '--- FERRAMENTAS EXECUTADAS ---',
        ...Object.entries(toolResults).map(([id, res]) => `[${res.status.toUpperCase()}] ${id} (${res.commandExecuted || ''}) @ ${res.ranAt || ''}\n${res.outputLog || ''}\n`),
      ];
      blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
      filename = `pc-control-diagnostico-${Date.now()}.txt`;
    }

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleRequestFix = (issue: DiagnosticIssue) => {
    setErrorMessage(null);
    setIssueToConfirm(issue);
  };

  const handleExecuteFix = async () => {
    if (!issueToConfirm || !issueToConfirm.tweakIdRef) return;
    setIsFixing(true);
    setErrorMessage(null);

    if (!nativeBridge.getStatus().isConnected) {
      setErrorMessage(t.diagnostics.agentRequiredDiag);
      setIsFixing(false);
      setIssueToConfirm(null);
      return;
    }

    if (onApplyDiagnosticFix) {
      const res = await onApplyDiagnosticFix(
        issueToConfirm.tweakIdRef,
        issueToConfirm.title,
        issueToConfirm.component
      );
      if (res.success) {
        setFixedIds((prev) => [...prev, issueToConfirm.id]);
        setIssueToConfirm(null);
      } else {
        setErrorMessage(res.error || t.diagnostics.fixFailed);
      }
    } else {
      setErrorMessage('Gerenciador de correções não inicializado.');
    }

    setIsFixing(false);
  };

  const severityBadges: Record<HealthStatus, { label: string; color: string; icon: React.ElementType }> = {
    Excelente: { label: t.common.excellent, color: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40', icon: CheckCircle2 },
    Bom: { label: t.common.good, color: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40', icon: CheckCircle2 },
    Atenção: { label: t.common.warning, color: 'bg-amber-500/20 text-amber-300 border-amber-500/40', icon: AlertTriangle },
    Crítico: { label: t.common.critical, color: 'bg-rose-500/20 text-rose-300 border-rose-500/40', icon: AlertCircle },
  };

  const firewallProfiles: any[] = Array.isArray(read(securityReport, 'firewallProfiles')) ? read(securityReport, 'firewallProfiles') : [];
  const securityObservations: string[] = Array.isArray(read(securityReport, 'securityObservations')) ? read(securityReport, 'securityObservations') : [];
  const suspiciousExclusions: string[] = Array.isArray(read(securityReport, 'defenderSuspiciousExclusions')) ? read(securityReport, 'defenderSuspiciousExclusions') : [];

  const filteredTools = INTERACTIVE_TOOLS.filter((tool) =>
    toolCategoryFilter === 'Todas' ? true : tool.category === toolCategoryFilter
  );

  const systemDisk = telemetry?.disks.find((d) => d.isSystemDisk) || telemetry?.disks[0];
  const cpuTempStatus = !telemetry || telemetry.cpu.temperature <= 0 ? 'N/D' : telemetry.cpu.temperature >= 88 ? 'Crítico' : telemetry.cpu.temperature >= 75 ? 'Atenção' : 'Saudável';
  const gpuTempStatus = !telemetry || telemetry.gpu.temperature <= 0 ? 'N/D' : telemetry.gpu.temperature >= 85 ? 'Crítico' : telemetry.gpu.temperature >= 75 ? 'Atenção' : 'Saudável';
  const ramStatus = !telemetry || telemetry.ram.totalGB <= 0 ? 'N/D' : telemetry.ram.percentage >= 90 ? 'Crítico' : telemetry.ram.percentage >= 75 ? 'Atenção' : 'Saudável';

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Top Banner */}
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 p-5 rounded-xl bg-gradient-to-r from-[#121522] via-[#161a29] to-[#0f111a] border border-purple-900/30">
        <div>
          <div className="flex items-center gap-2 text-xs uppercase tracking-wider text-purple-400 font-bold">
            <Stethoscope className="w-4 h-4" /> {t.diagnostics.subtitle}
          </div>
          <h1 className="text-xl font-black text-white mt-0.5">{t.diagnostics.title}</h1>
          <p className="text-xs text-slate-400 mt-1 max-w-xl leading-relaxed">
            {t.diagnostics.description}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => handleExportReport('txt')}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#141827] hover:bg-[#1b2135] text-slate-200 font-semibold text-xs transition-all cursor-pointer border border-slate-700"
            title="Baixar relatório completo em texto"
          >
            <Download className="w-3.5 h-3.5 text-cyan-400" />
            <span>Exportar .TXT</span>
          </button>

          <button
            onClick={() => handleExportReport('json')}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#141827] hover:bg-[#1b2135] text-slate-200 font-semibold text-xs transition-all cursor-pointer border border-slate-700"
            title="Baixar relatório técnico em JSON"
          >
            <Download className="w-3.5 h-3.5 text-purple-400" />
            <span>JSON</span>
          </button>

          <button
            onClick={activeSubTab === 'security' ? () => void handleRunSecurityAudit() : handleRunSystemDoctorAudit}
            disabled={isAuditingSystemDoctor || isAuditingSecurity}
            className="flex items-center gap-2 px-4 py-2 rounded-lg bg-[#181c2d] hover:bg-[#20273d] text-purple-200 font-bold text-xs uppercase tracking-wider transition-all cursor-pointer border border-purple-500/40 disabled:opacity-50"
          >
            <RefreshCw className={`w-4 h-4 text-purple-400 ${(isAuditingSystemDoctor || isAuditingSecurity) ? 'animate-spin' : ''}`} />
            <span>
              {activeSubTab === 'security'
                ? (isAuditingSecurity ? 'Auditando...' : 'Auditar Defender & Firewall')
                : (isAuditingSystemDoctor ? 'Verificando...' : 'Auditoria System Doctor')}
            </span>
          </button>

          <button
            onClick={onOpenBoostModal}
            className="flex items-center gap-2 px-4 py-2 rounded-lg bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white font-bold text-xs uppercase tracking-wider shadow-lg shadow-purple-600/30 transition-all cursor-pointer border border-purple-400/40"
          >
            <Wrench className="w-4 h-4" />
            <span>{t.diagnostics.fixWithOneClick}</span>
          </button>
        </div>
      </div>

      {/* Live Hardware Quick-Check Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="p-3.5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-1">
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-slate-400 font-semibold flex items-center gap-1.5"><Cpu className="w-3.5 h-3.5 text-purple-400" /> Saúde Térmica CPU</span>
            <span className={`font-mono font-bold ${cpuTempStatus === 'Saudável' ? 'text-emerald-400' : cpuTempStatus === 'Atenção' ? 'text-amber-300' : cpuTempStatus === 'Crítico' ? 'text-rose-400' : 'text-slate-500'}`}>{cpuTempStatus}</span>
          </div>
          <div className="text-base font-black font-mono text-white">
            {telemetry && telemetry.cpu.temperature > 0 ? `${telemetry.cpu.temperature.toFixed(1)}°C` : 'N/D'}
            <span className="text-xs font-normal text-slate-400 ml-2">Uso: {telemetry && telemetry.cpu.load > 0 ? `${telemetry.cpu.load.toFixed(0)}%` : 'N/D'}</span>
          </div>
        </div>

        <div className="p-3.5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-1">
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-slate-400 font-semibold flex items-center gap-1.5"><Flame className="w-3.5 h-3.5 text-rose-400" /> Saúde Térmica GPU</span>
            <span className={`font-mono font-bold ${gpuTempStatus === 'Saudável' ? 'text-emerald-400' : gpuTempStatus === 'Atenção' ? 'text-amber-300' : gpuTempStatus === 'Crítico' ? 'text-rose-400' : 'text-slate-500'}`}>{gpuTempStatus}</span>
          </div>
          <div className="text-base font-black font-mono text-white">
            {telemetry && telemetry.gpu.temperature > 0 ? `${telemetry.gpu.temperature.toFixed(1)}°C` : 'N/D'}
            <span className="text-xs font-normal text-slate-400 ml-2">Hotspot: {telemetry && telemetry.gpu.hotspot > 0 ? `${telemetry.gpu.hotspot.toFixed(0)}°C` : 'N/D'}</span>
          </div>
        </div>

        <div className="p-3.5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-1">
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-slate-400 font-semibold flex items-center gap-1.5"><MemoryStick className="w-3.5 h-3.5 text-cyan-400" /> Pressão de Memória RAM</span>
            <span className={`font-mono font-bold ${ramStatus === 'Saudável' ? 'text-emerald-400' : ramStatus === 'Atenção' ? 'text-amber-300' : ramStatus === 'Crítico' ? 'text-rose-400' : 'text-slate-500'}`}>{ramStatus}</span>
          </div>
          <div className="text-base font-black font-mono text-white">
            {telemetry && telemetry.ram.totalGB > 0 ? `${telemetry.ram.percentage.toFixed(0)}%` : 'N/D'}
            <span className="text-xs font-normal text-slate-400 ml-2">
              {telemetry && telemetry.ram.totalGB > 0 ? `${telemetry.ram.usedGB.toFixed(1)}/${telemetry.ram.totalGB.toFixed(0)} GB` : 'Aguardando agente'}
            </span>
          </div>
        </div>

        <div className="p-3.5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-1">
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-slate-400 font-semibold flex items-center gap-1.5"><HardDrive className="w-3.5 h-3.5 text-amber-400" /> Disco do Sistema</span>
            <span className="font-mono text-slate-400">{systemDisk ? `${systemDisk.interface}` : 'N/D'}</span>
          </div>
          <div className="text-base font-black font-mono text-white">
            {systemDisk && systemDisk.capacityGB > 0 ? `${systemDisk.freeSpaceGB.toFixed(0)} GB livres` : 'N/D'}
            {systemDisk && systemDisk.temperature > 0 && (
              <span className="text-xs font-normal text-slate-400 ml-2">{systemDisk.temperature}°C</span>
            )}
          </div>
        </div>
      </div>

      {/* Sub-tabs Bar */}
      <div className="flex flex-wrap items-center gap-2 p-3 rounded-xl bg-[#0f121b] border border-slate-800">
        {[
          { id: 'system' as const, label: 'Auditoria do Sistema', icon: Stethoscope },
          { id: 'tools' as const, label: 'Ferramentas Interativas de Reparo (9)', icon: Terminal },
          { id: 'security' as const, label: 'Defender & Firewall', icon: Shield },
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

      {/* Error Message Notice */}
      {errorMessage && (
        <div className="p-4 rounded-xl bg-[#261316] border border-rose-500/60 text-xs text-rose-300 flex items-center justify-between animate-scale-in">
          <div className="flex items-center gap-2.5">
            <AlertCircle className="w-5 h-5 text-rose-400 shrink-0" />
            <span>{errorMessage}</span>
          </div>
          <button
            onClick={() => setErrorMessage(null)}
            className="text-slate-400 hover:text-white font-bold text-xs cursor-pointer ml-3"
          >
            {t.common.close}
          </button>
        </div>
      )}

      {/* TAB 1: SYSTEM DOCTOR REAL AUDIT + VERIFIED QUICK CHECKS */}
      {activeSubTab === 'system' && (
        <>
          {systemDoctorSummary ? (
            <div className="p-4 rounded-xl bg-[#0f121b] border border-purple-500/40 space-y-3">
              <div className="text-xs font-bold text-purple-300 uppercase tracking-wider">
                Resultado da Auditoria Real (System Doctor)
              </div>
              <p className="text-xs text-slate-300">{systemDoctorSummary}</p>
              {systemDoctorFindings.length > 0 && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                  {systemDoctorFindings.map((finding, idx) => {
                    const matchedTool = finding.repairCommandId
                      ? INTERACTIVE_TOOLS.find((tool) => tool.id === finding.repairCommandId)
                      : null;
                    return (
                      <div key={idx} className="p-3 rounded-lg bg-[#0a0c13] border border-slate-800 space-y-1.5">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="font-bold text-purple-400 uppercase">{finding.category}</span>
                          <span className="font-mono text-slate-300">{finding.severity}</span>
                        </div>
                        <div className="text-xs font-bold text-white">{finding.title}</div>
                        <div className="text-[11px] text-slate-400">{finding.evidence}</div>
                        {finding.probableCause && (
                          <div className="text-[11px] text-slate-400">Causa provável: {finding.probableCause}</div>
                        )}
                        <div className="text-[11px] text-emerald-300 font-mono">{finding.recommendedAction}</div>
                        {matchedTool && (
                          <button
                            type="button"
                            onClick={() => {
                              setActiveSubTab('tools');
                              setToolToConfirm(matchedTool);
                            }}
                            className="mt-1 px-2.5 py-1 rounded bg-purple-600/20 hover:bg-purple-600/40 border border-purple-500/40 text-purple-200 text-[11px] font-semibold cursor-pointer"
                          >
                            Executar {matchedTool.title}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
              {evidenceRecommendations.length > 0 && (
                <div className="space-y-2 pt-2 border-t border-slate-800/80">
                  <div className="text-[11px] font-bold text-cyan-300 uppercase">
                    Recomendações Baseadas em Evidências Reais
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {evidenceRecommendations.map((rec) => (
                      <div key={rec.recommendationId} className="p-3 rounded-lg bg-[#0a0c13] border border-slate-800 space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="font-bold text-cyan-400">{rec.targetModule}</span>
                          <span className="font-mono text-emerald-400">{rec.riskLevel}</span>
                        </div>
                        <div className="text-xs font-bold text-white">{rec.title}</div>
                        <div className="text-[11px] text-slate-400">{rec.evidenceCollected}</div>
                        <div className="text-[11px] text-purple-300 font-mono">{rec.recommendedAction}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="p-4 rounded-xl bg-[#0f121b] border border-slate-800 text-xs text-slate-300 leading-relaxed flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <span>
                Clique em <strong className="text-purple-300">Auditoria System Doctor</strong> para executar a inspeção real do Windows (serviços, discos, memória, logs e integridade) ou acesse a aba <strong className="text-cyan-300">Ferramentas Interativas de Reparo</strong> para rodar DISM, SFC, CHKDSK e DNS com logs em tempo real.
              </span>
              <button
                type="button"
                onClick={() => setActiveSubTab('tools')}
                className="px-3 py-1.5 rounded-lg bg-purple-600/20 hover:bg-purple-600/35 border border-purple-500/40 text-purple-200 font-semibold shrink-0 cursor-pointer"
              >
                Abrir Ferramentas Interativas
              </button>
            </div>
          )}

          {/* Transparent Multifactorial Health Score Breakdown */}
          {healthReport.pillars.length > 0 && (
            <div className="p-4 rounded-xl bg-[#0f121b] border border-slate-800 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800/80">
                <div>
                  <div className="text-xs font-bold text-white">
                    Composição Real da Saúde Geral ({healthReport.score > 0 ? `${healthReport.score}/100` : '--'})
                  </div>
                  <p className="text-[11px] text-slate-400">
                    Baseada em {healthReport.measuredPillars} de {healthReport.totalPillars} pilares medidos ({healthReport.coveragePercent}% de cobertura real de sensores).
                  </p>
                </div>
                <span
                  className={`text-xs font-mono font-bold ${
                    healthReport.gradeLabel === 'Excelente'
                      ? 'text-emerald-400'
                      : healthReport.gradeLabel === 'Bom'
                      ? 'text-cyan-400'
                      : healthReport.gradeLabel === 'Atenção'
                      ? 'text-amber-300'
                      : healthReport.gradeLabel === 'Crítico'
                      ? 'text-rose-400'
                      : 'text-slate-400'
                  }`}
                >
                  {healthReport.gradeLabel}
                </span>
              </div>

              <div className="divide-y divide-slate-800/70">
                {healthReport.pillars.map((pillar) => (
                  <div
                    key={pillar.id}
                    className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                  >
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-white">{pillar.label}</span>
                        <span className="font-mono text-[11px] text-slate-300">{pillar.measuredValue}</span>
                        <span
                          className={`text-[11px] font-medium ${
                            pillar.status === 'Saudável'
                              ? 'text-emerald-400'
                              : pillar.status === 'Atenção'
                              ? 'text-amber-300'
                              : pillar.status === 'Crítico'
                              ? 'text-rose-400'
                              : 'text-slate-400'
                          }`}
                        >
                          · {pillar.status}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400">{pillar.reason}</p>
                    </div>
                    <div className="font-mono tabular-nums text-xs font-bold text-slate-200 shrink-0">
                      {pillar.points}/{pillar.maxPoints} pts
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Real Sensor-Derived Findings (Zero Hardcoded/Fake Warnings) */}
          <div className="space-y-3">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
              Alertas reais detectados pelos sensores ({derivedRealIssues.length})
            </div>
            {derivedRealIssues.length === 0 ? (
              <div className="p-4 rounded-xl bg-[#0f1420] border border-emerald-500/30 flex items-center gap-3 text-xs text-emerald-200">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>
                  {healthReport.measuredPillars > 0
                    ? 'Nenhum alerta crítico ou anormalidade detectada nos sensores medidos neste momento.'
                    : 'Conecte o aplicativo Windows para medir sensores reais e gerar alertas precisos.'}
                </span>
              </div>
            ) : (
              derivedRealIssues.map((issue) => {
                const isFixed = fixedIds.includes(issue.id);
                const badge = severityBadges[isFixed ? 'Excelente' : issue.severity];
                const Icon = badge.icon;

                return (
                  <div
                    key={issue.id}
                    className={`p-4 rounded-xl border transition-all ${
                      isFixed
                        ? 'bg-[#0f1422] border-emerald-500/30'
                        : 'bg-[#0f121b] border-slate-800'
                    } flex flex-col md:flex-row items-start md:items-center justify-between gap-4`}
                  >
                    <div className="space-y-1 max-w-3xl">
                      <div className="flex items-center gap-2 text-xs">
                        <Icon className="w-3.5 h-3.5 text-amber-400" />
                        <span className="font-semibold text-purple-300">{issue.component}</span>
                        <span className="text-slate-600">·</span>
                        <span className="text-slate-300 font-mono text-[11px]">
                          {isFixed ? t.diagnostics.fixApplied : issue.severity}
                        </span>
                      </div>

                      <h3 className="font-bold text-sm text-white">{issue.title}</h3>
                      <p className="text-xs text-slate-400 leading-relaxed">{issue.description}</p>
                      <div className="text-xs text-emerald-300/90 pt-0.5">
                        {t.diagnostics.recommendation} {issue.recommendation}
                      </div>
                    </div>

                    {issue.autoFixAvailable && !isFixed && (
                      <button
                        onClick={() => handleRequestFix(issue)}
                        className="px-3.5 py-1.5 rounded-lg bg-[#181c2d] hover:bg-[#20273d] border border-purple-500/40 text-purple-200 text-xs font-semibold cursor-pointer transition-colors shrink-0 flex items-center gap-1.5"
                      >
                        <Wrench className="w-3.5 h-3.5 text-purple-400" />
                        <span>{t.diagnostics.applyFix}</span>
                      </button>
                    )}

                    {isFixed && (
                      <div className="flex items-center gap-1.5 text-xs font-bold text-emerald-400 shrink-0 font-mono">
                        <Check className="w-4 h-4" /> {t.diagnostics.fixApplied}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </>
      )}

      {/* TAB 2: INTERACTIVE DIAGNOSTIC & REPAIR TOOLS */}
      {activeSubTab === 'tools' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-xl bg-[#0f121b] border border-slate-800">
            <div className="flex flex-wrap items-center gap-2">
              {['Todas', 'Rede', 'Integridade do Windows', 'Armazenamento'].map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setToolCategoryFilter(cat)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                    toolCategoryFilter === cat
                      ? 'bg-purple-600 text-white border border-purple-400/40'
                      : 'bg-[#151926] text-slate-400 hover:text-white border border-slate-800'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
            <span className="text-[11px] text-slate-400">
              Comandos nativos oficiais do Windows executados sob demanda com log real
            </span>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {filteredTools.map((tool) => {
              const run = toolResults[tool.id];
              const isRunning = run?.status === 'running';
              const isExpanded = Boolean(expandedLogIds[tool.id]);
              return (
                <div
                  key={tool.id}
                  className="p-4 rounded-xl bg-[#0f121b] border border-slate-800 hover:border-purple-500/40 transition-all flex flex-col justify-between space-y-3"
                >
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-purple-400">
                        {tool.category} · {tool.estimatedTime}
                      </span>
                      <div className="flex items-center gap-1.5">
                        {tool.requiresAdmin && (
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                            Admin (UAC)
                          </span>
                        )}
                        {run && run.status !== 'idle' && (
                          <span
                            className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${
                              run.status === 'running'
                                ? 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30'
                                : run.status === 'success'
                                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                : 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                            }`}
                          >
                            {run.status === 'running'
                              ? 'Executando...'
                              : run.status === 'success'
                              ? `Concluído (${run.ranAt})`
                              : 'Falhou / Permissão'}
                          </span>
                        )}
                      </div>
                    </div>

                    <h3 className="text-sm font-bold text-white">{tool.title}</h3>
                    <p className="text-xs text-slate-400 leading-relaxed">{tool.description}</p>
                    <div className="text-[11px] font-mono text-cyan-300/90 bg-[#090c14] px-2.5 py-1.5 rounded border border-slate-800/80">
                      $ {tool.commandPreview}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-800/70">
                    {run?.outputLog ? (
                      <button
                        type="button"
                        onClick={() => setExpandedLogIds((prev) => ({ ...prev, [tool.id]: !prev[tool.id] }))}
                        className="text-xs text-purple-300 hover:text-white flex items-center gap-1 cursor-pointer"
                      >
                        {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                        <span>{isExpanded ? 'Ocultar saída real' : 'Ver saída real'}</span>
                      </button>
                    ) : (
                      <span className="text-[11px] text-slate-500">Pronto para executar</span>
                    )}

                    <button
                      type="button"
                      disabled={isRunning}
                      onClick={() => setToolToConfirm(tool)}
                      className="px-3.5 py-1.5 rounded-lg bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <Play className="w-3.5 h-3.5 fill-current" />
                      <span>{isRunning ? 'Executando...' : 'Executar'}</span>
                    </button>
                  </div>

                  {isExpanded && run?.outputLog && (
                    <pre className="p-3 rounded-lg bg-[#07090e] border border-slate-800 text-[11px] font-mono text-slate-300 max-h-48 overflow-auto whitespace-pre-wrap break-words">
                      {run.outputLog}
                    </pre>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* TAB 3: MICROSOFT DEFENDER & WINDOWS FIREWALL POSTURE AUDIT */}
      {activeSubTab === 'security' && (
        <div className="space-y-4">
          {!securityReport ? (
            <div className="p-6 rounded-xl bg-[#0f121b] border border-slate-800 text-center text-xs text-slate-400 space-y-2">
              <Shield className="w-8 h-8 text-purple-400 mx-auto" />
              <p>Execute "Auditar Defender & Firewall" para verificar o estado real do Microsoft Defender, exclusões amplas suspeitas e perfis do Firewall do Windows.</p>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="p-4 rounded-xl bg-[#0f121b] border border-slate-800 space-y-1">
                  <span className="text-[10px] uppercase text-slate-500">Microsoft Defender</span>
                  <div className="text-sm font-bold text-white">
                    {read(securityReport, 'defenderAuditAvailable') ? 'Auditado via WMI' : 'Indisponível / permissão'}
                  </div>
                  <div className="text-[11px] font-mono text-slate-400">
                    Assinaturas: {String(read(securityReport, 'defenderSignatureVersion') || 'N/D')}
                  </div>
                </div>

                <div className="p-4 rounded-xl bg-[#0f121b] border border-slate-800 space-y-1">
                  <span className="text-[10px] uppercase text-slate-500">Proteção em Tempo Real</span>
                  <div className={`text-sm font-bold ${read(securityReport, 'defenderRealTimeProtectionEnabled') === true ? 'text-emerald-400' : 'text-amber-300'}`}>
                    {read(securityReport, 'defenderRealTimeProtectionEnabled') === true
                      ? 'Ativa'
                      : read(securityReport, 'defenderRealTimeProtectionEnabled') === false
                      ? 'Desativada'
                      : 'Indisponível / permissão'}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Antivírus: {read(securityReport, 'defenderAntivirusEnabled') === true ? 'Ativo' : read(securityReport, 'defenderAntivirusEnabled') === false ? 'Inativo' : 'N/D'}
                  </div>
                </div>

                <div className="p-4 rounded-xl bg-[#0f121b] border border-slate-800 space-y-1">
                  <span className="text-[10px] uppercase text-slate-500">Perfis do Firewall do Windows</span>
                  <div className="space-y-1 text-xs font-mono pt-1">
                    {firewallProfiles.map((fp, idx) => (
                      <div key={idx} className="flex justify-between">
                        <span className="text-slate-300">{String(read(fp, 'profileName') || '')}</span>
                        <span className={read(fp, 'isEnabled') === true ? 'text-emerald-400' : 'text-amber-300'}>
                          {String(read(fp, 'statusText') || 'N/D')}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-3">
                <div className="flex items-center justify-between border-b border-slate-800 pb-2 text-xs">
                  <span className="font-bold text-white uppercase tracking-wider">Achados de Postura de Segurança</span>
                  <span className="font-mono text-slate-400">{securityObservations.length} observação(ões)</span>
                </div>
                <p className="text-xs text-slate-300">{String(read(securityReport, 'summaryText') || '')}</p>
                {suspiciousExclusions.length > 0 && (
                  <div className="p-3 rounded-lg bg-amber-950/30 border border-amber-500/40 text-xs text-amber-200 space-y-1">
                    <div className="font-bold">Exclusões amplas no Defender detectadas (revise se foram criadas por você):</div>
                    <div className="font-mono text-[11px]">{suspiciousExclusions.join(', ')}</div>
                  </div>
                )}
                {securityObservations.map((obs, idx) => (
                  <div key={idx} className="p-3 rounded-lg bg-[#0a0c13] border border-slate-800 text-xs text-slate-300">
                    {obs}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* Confirmation Modal for Interactive Repair Tool */}
      {toolToConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in">
          <div className="w-full max-w-md bg-[#0f121b] border border-purple-500/40 rounded-xl p-6 shadow-2xl space-y-4 animate-scale-in">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2 text-purple-400">
                <Terminal className="w-5 h-5" />
                <h3 className="font-bold text-base text-white">Executar Ferramenta do Windows</h3>
              </div>
              <button onClick={() => setToolToConfirm(null)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-1.5 text-xs">
              <div className="font-bold text-sm text-white">{toolToConfirm.title}</div>
              <p className="text-slate-300 leading-relaxed">{toolToConfirm.description}</p>
              <div className="font-mono text-cyan-300 bg-[#090c14] p-2.5 rounded border border-slate-800">
                {toolToConfirm.commandPreview}
              </div>
            </div>

            <div className="flex justify-end items-center gap-3 pt-2">
              <button
                onClick={() => setToolToConfirm(null)}
                className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold cursor-pointer"
              >
                Cancelar
              </button>
              <button
                onClick={() => void handleExecuteRepairTool(toolToConfirm)}
                className="px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold cursor-pointer"
              >
                Confirmar e Executar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Modal for Guided Registry Fix */}
      {issueToConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in">
          <div className="w-full max-w-md bg-[#0f121b] border border-purple-500/40 rounded-xl p-6 shadow-2xl space-y-4 animate-scale-in">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2 text-purple-400">
                <Wrench className="w-5 h-5 text-purple-400" />
                <h3 className="font-bold text-base text-white">{t.diagnostics.confirmFixTitle}</h3>
              </div>
              <button
                onClick={() => setIssueToConfirm(null)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-1">
              <span className="text-[11px] font-bold uppercase text-purple-400">
                {issueToConfirm.component}
              </span>
              <p className="text-sm font-bold text-white">{issueToConfirm.title}</p>
              <p className="text-xs text-slate-300 leading-relaxed pt-1">
                {issueToConfirm.recommendation}
              </p>
            </div>

            <div className="p-3 rounded-lg bg-[#141829] border border-slate-800 text-xs flex items-start gap-2 text-slate-300">
              <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <span>{t.diagnostics.confirmFixWarning}</span>
            </div>

            <div className="flex justify-end items-center gap-3 pt-2">
              <button
                onClick={() => setIssueToConfirm(null)}
                className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold cursor-pointer transition-colors"
              >
                {t.diagnostics.confirmFixCancel}
              </button>
              <button
                onClick={handleExecuteFix}
                disabled={isFixing}
                className="px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold cursor-pointer transition-colors shadow-lg shadow-purple-600/30 border border-purple-400/40 disabled:opacity-50"
              >
                {isFixing ? t.common.loading : t.diagnostics.confirmFixConfirm}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

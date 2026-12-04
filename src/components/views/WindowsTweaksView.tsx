import React, { useState, useEffect, useCallback } from 'react';
import {
  Sliders,
  RotateCcw,
  Check,
  Power,
  Shield,
  RefreshCw,
  AlertCircle,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { SystemTweak } from '../../types';
import { useI18n } from '../../i18n';
import { nativeBridge } from '../../services/nativeBridge';

interface WindowsTweaksViewProps {
  tweaks: SystemTweak[];
  onToggleTweak: (id: string) => void;
  onRestoreAll: () => void;
  onRefreshTweakStates: () => void;
  isRefreshingTweakStates: boolean;
  inspectionSummary: string;
}

type TweaksSubTab = 'registry' | 'startup' | 'privacy';

const read = (obj: any, key: string) => obj?.[key] ?? obj?.[key.charAt(0).toUpperCase() + key.slice(1)];

const simpleExplanations: Record<string, string> = {
  'perf-mmcss': 'Ajusta a prioridade do processador para tarefas multimídia em relação a programas em segundo plano.',
  'perf-game-dvr': 'Desativa a gravação automática em segundo plano da Barra de Jogos do Xbox.',
  'perf-hpet': 'Altera a prioridade de agendamento de processos do Windows para programas em primeiro plano.',
  'perf-tcp-nagle': 'Ajusta a limitação de tráfego multimídia de rede do Windows.',
  'start-fast-boot': 'Desativa a inicialização rápida para garantir reinicializações limpas de drivers.',
  'start-edge-preload': 'Impede o Microsoft Edge de pré-carregar em segundo plano ao ligar o PC.',
  'bg-telemetry': 'Reduz a coleta de dados de telemetria e diagnóstico enviados ao Windows.',
  'bg-cortana-news': 'Oculta o painel de notícias, clima e widgets da barra de tarefas.',
  'power-ultimate-plan': 'Impede o Windows de reduzir a energia de processos em segundo plano.',
  'power-pcie-link': 'Aumenta a prioridade do agendador do Windows para jogos.',
  'serv-sysmain': 'Define o serviço SysMain (pré-carregamento em memória) como manual.',
  'serv-spooler': 'Define o serviço de impressão (Spooler) para iniciar apenas quando necessário.',
  'mem-standby-clean': 'Mantém o gerenciamento padrão de cache de arquivos em memória do Windows.',
  'mem-lock-executive': 'Mantém componentes do núcleo do Windows na RAM (indicado apenas com RAM de sobra).',
  'game-hags': 'Ativa o Agendamento de GPU Acelerado por Hardware, quando suportado pela placa.',
  'game-fso-override': 'Ajusta as otimizações de tela cheia do Windows para compatibilidade em jogos.',
  'sys-delivery-p2p': 'Impede o Windows de usar sua conexão para distribuir atualizações para outros PCs.',
  'sys-transparency': 'Desativa efeitos visuais de transparência nas janelas e barra de tarefas.',
  'perf-fso-flags': 'Ajusta sinalizadores auxiliares de compatibilidade em tela cheia.',
  'storage-ntfs-lastaccess': 'Evita gravações extras de data de último acesso em arquivos NTFS.',
  'net-tcp-autotuning': 'Ajusta o limite padrão de retransmissões iniciais de pacotes TCP.',
  'priv-advertising-id': 'Desativa o identificador usado para personalizar anúncios no Windows.',
  'maint-startup-delay': 'Remove o atraso artificial aplicado pelo Windows aos programas da inicialização.',
};

export const WindowsTweaksView: React.FC<WindowsTweaksViewProps> = ({
  tweaks,
  onToggleTweak,
  onRestoreAll,
  onRefreshTweakStates,
  isRefreshingTweakStates,
  inspectionSummary,
}) => {
  const { t } = useI18n();
  const [activeSubTab, setActiveSubTab] = useState<TweaksSubTab>('registry');
  const [activeCategory, setActiveCategory] = useState<string>('all');
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());

  // Startup Manager state
  const [startupItems, setStartupItems] = useState<any[]>([]);
  const [isLoadingStartup, setIsLoadingStartup] = useState(false);

  // Privacy Manager state
  const [privacySettings, setPrivacySettings] = useState<any[]>([]);
  const [isLoadingPrivacy, setIsLoadingPrivacy] = useState(false);

  const [feedback, setFeedback] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<{
    type: 'startup' | 'privacy';
    id: string;
    title: string;
    action: 'disable' | 'restore' | 'apply';
    detail: string;
  } | null>(null);

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const loadStartup = useCallback(async () => {
    if (!nativeBridge.getStatus().isConnected) return;
    setIsLoadingStartup(true);
    const res = await nativeBridge.listStartupItems();
    setIsLoadingStartup(false);
    if (res?.items) setStartupItems(res.items);
  }, []);

  const loadPrivacy = useCallback(async () => {
    if (!nativeBridge.getStatus().isConnected) return;
    setIsLoadingPrivacy(true);
    const res = await nativeBridge.inspectPrivacySettings();
    setIsLoadingPrivacy(false);
    if (res?.settings) setPrivacySettings(res.settings);
  }, []);

  useEffect(() => {
    if (activeSubTab === 'startup') void loadStartup();
    if (activeSubTab === 'privacy') void loadPrivacy();
  }, [activeSubTab, loadStartup, loadPrivacy]);

  const handleConfirmMutation = async () => {
    if (!confirmAction) return;
    const target = confirmAction;
    setConfirmAction(null);
    if (target.type === 'startup') {
      const res = await nativeBridge.setStartupItemState(target.id, target.action === 'disable' ? 'disable' : 'restore', true);
      setFeedback(res.ok ? (read(res.data, 'message') || 'Alteração de inicialização concluída.') : (res.error || 'Falha ao alterar item de inicialização.'));
      await loadStartup();
    } else {
      const res = await nativeBridge.mutatePrivacySetting(target.id, target.action === 'apply' ? 'apply' : 'restore', true);
      setFeedback(res.ok ? (read(res.data, 'message') || 'Configuração de privacidade atualizada com backup.') : (res.error || 'Falha ao alterar configuração de privacidade.'));
      await loadPrivacy();
    }
  };

  const categories = [
    { id: 'all', label: t.boostCenter.allCategories },
    { id: 'gaming', label: t.boostCenter.catGaming },
    { id: 'power', label: t.boostCenter.catPower },
    { id: 'startup', label: t.boostCenter.catStartup },
    { id: 'services', label: t.boostCenter.catServices },
    { id: 'system', label: t.boostCenter.catSystem },
    { id: 'background', label: t.boostCenter.catBackground },
  ];

  const filtered = tweaks.filter((item) => {
    if (activeCategory === 'all') return true;
    return item.category === activeCategory;
  });

  const appliedCount = tweaks.filter((item) => item.isApplied).length;

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Top Header */}
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 p-5 rounded-xl bg-[#0f121b] border border-slate-800">
        <div>
          <div className="flex items-center gap-2 text-[11px] uppercase tracking-wider text-purple-400 font-semibold">
            <Sliders className="w-3.5 h-3.5" /> {t.windowsTweaks.subtitle}
          </div>
          <h1 className="text-xl font-bold text-white mt-0.5">Ajustes do Windows</h1>
          <p className="text-xs text-slate-400 mt-1">
            Todos os ajustes criam backup automático e podem ser revertidos com 1 clique. Clique em &ldquo;Detalhes&rdquo; para ver chave e impacto técnico.
          </p>
        </div>

        {activeSubTab === 'registry' && (
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={onRefreshTweakStates}
              disabled={isRefreshingTweakStates}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#161a27] hover:bg-[#1e2436] border border-slate-800 text-slate-200 text-xs font-medium disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingTweakStates ? 'animate-spin' : ''}`} />
              <span>{isRefreshingTweakStates ? 'Lendo...' : 'Atualizar'}</span>
            </button>
            <button
              onClick={onRestoreAll}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#161a27] hover:bg-[#1e2436] border border-slate-800 text-slate-300 hover:text-white text-xs font-medium transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5 text-slate-400" />
              <span>{t.windowsTweaks.restoreDefaults}</span>
            </button>
          </div>
        )}
      </div>

      {/* Sub-tabs */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-800 pb-2">
        {[
          { id: 'registry' as const, label: `Ajustes do Registro (${appliedCount}/${tweaks.length})`, icon: Sliders },
          { id: 'startup' as const, label: 'Inicialização', icon: Power },
          { id: 'privacy' as const, label: 'Privacidade', icon: Shield },
        ].map((tab) => {
          const Icon = tab.icon;
          const isActive = activeSubTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveSubTab(tab.id)}
              className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                isActive
                  ? 'bg-purple-600/20 text-purple-200 border border-purple-500/40'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-[#141825] border border-transparent'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {feedback && (
        <div className="p-3.5 rounded-xl bg-[#141829] border border-purple-500/40 text-xs text-purple-200 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-purple-400 shrink-0" />
            <span>{feedback}</span>
          </div>
          <button onClick={() => setFeedback(null)} className="text-slate-400 hover:text-white cursor-pointer ml-3">Fechar</button>
        </div>
      )}

      {/* TAB 1: REGISTRY TWEAKS */}
      {activeSubTab === 'registry' && (
        <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-4">
          {/* Compact Category Strip + Status */}
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800">
            <div className="flex flex-wrap items-center gap-1.5">
              {categories.map((c) => {
                const isActive = activeCategory === c.id;
                return (
                  <button
                    key={c.id}
                    onClick={() => setActiveCategory(c.id)}
                    className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                      isActive
                        ? 'bg-purple-600 text-white'
                        : 'text-slate-400 hover:text-slate-200 hover:bg-[#161a27]'
                    }`}
                  >
                    {c.label}
                  </button>
                );
              })}
            </div>
            {inspectionSummary && (
              <span className="text-[11px] text-slate-500">{inspectionSummary}</span>
            )}
          </div>

          {/* Clean Tweak Rows */}
          <div className="divide-y divide-slate-800/70">
            {filtered.map((item) => {
              const isExpanded = expandedIds.has(`tweak-${item.id}`);
              const summary = simpleExplanations[item.id] || item.description;
              return (
                <div key={item.id} className="py-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-2 py-1 hover:bg-[#131724] rounded-lg transition-colors">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-2.5 flex-wrap">
                        <span className="font-medium text-slate-100 text-xs">{item.name}</span>
                        <span
                          className={`text-[11px] font-medium ${
                            item.isApplied ? 'text-emerald-400' : 'text-slate-500'
                          }`}
                        >
                          · {item.isApplied ? 'Aplicado' : 'Padrão'}
                        </span>
                      </div>
                      <p className="text-xs text-slate-400 truncate max-w-2xl">{summary}</p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => toggleExpand(`tweak-${item.id}`)}
                        className="px-2 py-1.5 rounded-md text-slate-400 hover:text-slate-200 hover:bg-[#1a1f30] text-[11px] flex items-center gap-1 cursor-pointer transition-colors"
                      >
                        <span>Detalhes</span>
                        {isExpanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                      </button>

                      <button
                        onClick={() => onToggleTweak(item.id)}
                        disabled={item.isApplied ? item.canRestore !== true : item.canApply !== true}
                        title={
                          item.isApplied
                            ? item.canRestore
                              ? 'Restaurar valor original'
                              : 'Sem backup pendente para restaurar'
                            : item.canApply
                            ? 'Aplicar ajuste com backup automático'
                            : 'Conecte o agente e atualize a leitura para aplicar'
                        }
                        className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1.5 ${
                          item.isApplied
                            ? 'bg-[#181c2d] text-slate-300 hover:bg-[#222840] border border-slate-700'
                            : 'bg-purple-600 hover:bg-purple-500 text-white'
                        }`}
                      >
                        {item.isApplied ? (
                          <>
                            <RotateCcw className="w-3 h-3" />
                            <span>{t.common.undo}</span>
                          </>
                        ) : (
                          <>
                            <Check className="w-3 h-3" />
                            <span>{t.windowsTweaks.enable}</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="mt-2 mx-2 p-3.5 rounded-lg bg-[#0b0e16] border border-slate-800/80 space-y-2 text-xs">
                      <p className="text-slate-300 leading-relaxed">{summary}</p>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1 text-[11px] text-slate-400">
                        <div>
                          <span className="text-slate-500">Impacto esperado: </span>
                          <span className="text-slate-200">{item.expectedBenefit}</span>
                        </div>
                        <div>
                          <span className="text-slate-500">Risco: </span>
                          <span className="text-slate-200">
                            {item.risk === 'Baixo' ? 'Baixo' : item.risk === 'Médio' ? 'Moderado' : 'Alto'}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-500">Estado lido: </span>
                          <span className="text-slate-200">{item.registryState || 'Não verificado'}</span>
                        </div>
                      </div>
                      {item.registryDiagnostic && (
                        <p className="text-[11px] text-amber-300/90">{item.registryDiagnostic}</p>
                      )}
                      <div className="pt-2 border-t border-slate-800/70 font-mono text-[10px] text-slate-500 space-y-0.5 break-all">
                        <div>
                          Valor atual: <span className="text-slate-300">{item.isApplied ? item.recommendedValue : item.currentValue}</span>
                          {' · '}Tipo: {item.actualRegistryKind || 'N/D'} (esperado: {item.expectedRegistryKind || item.valueKind || 'N/D'})
                        </div>
                        <div>
                          {t.windowsTweaks.keyLabel} {item.registryKey || item.commandScript || t.windowsTweaks.systemRegistryLabel}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* TAB 2: STARTUP MANAGER */}
      {activeSubTab === 'startup' && (
        <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800 text-xs">
            <span className="font-semibold text-white">Programas na Inicialização do Windows</span>
            <button
              onClick={() => void loadStartup()}
              disabled={isLoadingStartup}
              className="px-3 py-1.5 rounded-md bg-[#161a27] hover:bg-[#1e2436] border border-slate-800 text-slate-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoadingStartup ? 'animate-spin' : ''}`} />
              <span>{isLoadingStartup ? 'Lendo...' : 'Atualizar'}</span>
            </button>
          </div>

          {startupItems.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400 bg-[#0a0c13] rounded-lg border border-slate-800">
              Conecte o agente Windows para inspecionar os programas que iniciam com o sistema.
            </div>
          ) : (
            <div className="divide-y divide-slate-800/70">
              {startupItems.map((item) => {
                const id = String(read(item, 'itemId') || '');
                const name = String(read(item, 'name') || '');
                const publisher = String(read(item, 'publisher') || 'Não informado');
                const source = String(read(item, 'sourceLocation') || '');
                const command = String(read(item, 'command') || '');
                const impact = String(read(item, 'impactEstimate') || 'Não mensurado');
                const isEnabled = Boolean(read(item, 'isEnabled'));
                const isProtected = Boolean(read(item, 'isProtectedSystemItem') ?? read(item, 'isProtectedSystem'));
                const isExpanded = expandedIds.has(`startup-${id}`);

                return (
                  <div key={id} className="py-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-2 py-1 hover:bg-[#131724] rounded-lg">
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-medium text-slate-100 text-xs">{name}</span>
                          <span className={`text-[11px] ${isEnabled ? 'text-emerald-400' : 'text-slate-500'}`}>
                            · {isEnabled ? 'Ativo' : 'Desativado'}
                          </span>
                          {isProtected && <span className="text-[11px] text-amber-400">· Protegido</span>}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {publisher} · Impacto: {impact}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => toggleExpand(`startup-${id}`)}
                          className="px-2 py-1.5 rounded-md text-slate-400 hover:text-slate-200 hover:bg-[#1a1f30] text-[11px] flex items-center gap-1 cursor-pointer"
                        >
                          <span>Detalhes</span>
                          {isExpanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                        </button>
                        <button
                          disabled={isProtected}
                          onClick={() =>
                            setConfirmAction({
                              type: 'startup',
                              id,
                              title: name,
                              action: isEnabled ? 'disable' : 'restore',
                              detail: isEnabled
                                ? `O item "${name}" será removido da inicialização automática com backup salvo para restauração.`
                                : `O item "${name}" será restaurado à sua entrada original de inicialização.`,
                            })
                          }
                          className={`px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                            isEnabled
                              ? 'bg-[#181c2d] hover:bg-[#222840] border border-slate-700 text-slate-200'
                              : 'bg-purple-600 hover:bg-purple-500 text-white'
                          }`}
                        >
                          {isEnabled ? 'Desativar' : 'Restaurar'}
                        </button>
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="mt-2 mx-2 p-3 rounded-lg bg-[#0b0e16] border border-slate-800/80 text-[11px] text-slate-400 space-y-1 font-mono break-all">
                        <div>Origem: {source || 'N/D'}</div>
                        <div>Comando: {command || 'N/D'}</div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: WINDOWS PRIVACY MANAGER */}
      {activeSubTab === 'privacy' && (
        <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800 text-xs">
            <span className="font-semibold text-white">Privacidade do Windows (com Backup Automático)</span>
            <button
              onClick={() => void loadPrivacy()}
              disabled={isLoadingPrivacy}
              className="px-3 py-1.5 rounded-md bg-[#161a27] hover:bg-[#1e2436] border border-slate-800 text-slate-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoadingPrivacy ? 'animate-spin' : ''}`} />
              <span>{isLoadingPrivacy ? 'Inspecionando...' : 'Atualizar'}</span>
            </button>
          </div>

          {privacySettings.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400 bg-[#0a0c13] rounded-lg border border-slate-800">
              Conecte o agente Windows para inspecionar e gerenciar as configurações de privacidade.
            </div>
          ) : (
            <div className="divide-y divide-slate-800/70">
              {privacySettings.map((setting) => {
                const id = String(read(setting, 'settingId') || '');
                const title = String(read(setting, 'namePt') || read(setting, 'title') || '');
                const desc = String(read(setting, 'explanationPt') || read(setting, 'description') || '');
                const impact = String(read(setting, 'impactNoticePt') || read(setting, 'impactExplanation') || '');
                const currentText = String(read(setting, 'currentState') || read(setting, 'currentStateText') || '');
                const isHardened = currentText.toLowerCase().includes('aplicada') || Boolean(read(setting, 'isHardened'));
                const hasBackup = Boolean(read(setting, 'hasBackupForRestore') ?? read(setting, 'hasBackup'));
                const requiresAdmin = Boolean(read(setting, 'requiresAdmin'));
                const isExpanded = expandedIds.has(`privacy-${id}`);

                return (
                  <div key={id} className="py-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-2 py-1 hover:bg-[#131724] rounded-lg">
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-medium text-slate-100 text-xs">{title}</span>
                          <span className={`text-[11px] ${isHardened ? 'text-emerald-400' : 'text-slate-500'}`}>
                            · {currentText || (isHardened ? 'Protegido' : 'Padrão')}
                          </span>
                          {requiresAdmin && <span className="text-[11px] text-amber-400">· Admin</span>}
                        </div>
                        <p className="text-xs text-slate-400 truncate max-w-2xl">{desc}</p>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => toggleExpand(`privacy-${id}`)}
                          className="px-2 py-1.5 rounded-md text-slate-400 hover:text-slate-200 hover:bg-[#1a1f30] text-[11px] flex items-center gap-1 cursor-pointer"
                        >
                          <span>Detalhes</span>
                          {isExpanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                        </button>
                        {!isHardened ? (
                          <button
                            onClick={() =>
                              setConfirmAction({
                                type: 'privacy',
                                id,
                                title,
                                action: 'apply',
                                detail: `${desc} Um backup do estado atual será gravado antes da mudança.`,
                              })
                            }
                            className="px-3 py-1.5 rounded-md bg-purple-600 hover:bg-purple-500 text-white text-xs font-medium cursor-pointer"
                          >
                            Aplicar
                          </button>
                        ) : (
                          <button
                            disabled={!hasBackup}
                            onClick={() =>
                              setConfirmAction({
                                type: 'privacy',
                                id,
                                title,
                                action: 'restore',
                                detail: `Restaurar "${title}" ao valor original gravado no backup.`,
                              })
                            }
                            className="px-3 py-1.5 rounded-md bg-[#181c2d] hover:bg-[#222840] border border-slate-700 text-slate-200 text-xs font-medium disabled:opacity-40 cursor-pointer flex items-center gap-1"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>{hasBackup ? 'Restaurar' : 'Protegido'}</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="mt-2 mx-2 p-3 rounded-lg bg-[#0b0e16] border border-slate-800/80 text-xs text-slate-300 space-y-1.5">
                        <p className="leading-relaxed">{desc}</p>
                        {impact && <p className="text-[11px] text-slate-400">Efeito: {impact}</p>}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Confirmation Modal for Startup / Privacy */}
      {confirmAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
          <div className="w-full max-w-md bg-[#0f121b] border border-purple-500/40 rounded-xl p-6 shadow-2xl space-y-4">
            <h3 className="font-bold text-base text-white">Confirmar Alteração: {confirmAction.title}</h3>
            <p className="text-xs text-slate-300 leading-relaxed">{confirmAction.detail}</p>
            <div className="flex justify-end gap-3">
              <button onClick={() => setConfirmAction(null)} className="px-4 py-2 rounded-lg bg-slate-800 text-slate-300 text-xs font-semibold cursor-pointer">
                Cancelar
              </button>
              <button onClick={() => void handleConfirmMutation()} className="px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold cursor-pointer">
                Confirmar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

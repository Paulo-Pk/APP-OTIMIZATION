import React, { useState } from 'react';
import {
  Zap,
  RotateCcw,
  Check,
  BookmarkCheck,
  History,
} from 'lucide-react';
import {
  SystemTweak,
  OptimizationLevel,
  TweakCategory,
} from '../../types';
import { useI18n } from '../../i18n';

interface BaselineProfileSnapshot {
  capturedAt: string;
  appliedTweakIds: string[];
  totalInspected: number;
}

interface BoostCenterViewProps {
  tweaks: SystemTweak[];
  onToggleTweak: (id: string) => void;
  onApplyAllLevel: (level: OptimizationLevel) => void;
  onRestoreAll: () => void;
  onOpenBoostModal: (level: OptimizationLevel) => void;
  baselineProfile?: BaselineProfileSnapshot | null;
  onCaptureBaseline?: () => void;
  onRestoreBaseline?: () => void;
}

const plainTweakText: Record<string, { title: string; explanation: string }> = {
  'perf-mmcss': { title: 'Ajustar prioridades de tarefas multimídia', explanation: 'Muda como o Windows distribui o tempo do processador. O resultado varia conforme o jogo.' },
  'perf-game-dvr': { title: 'Desligar gravação automática do Xbox', explanation: 'Evita captura de vídeo em segundo plano. Clipes automáticos da Barra de Jogos deixam de funcionar.' },
  'perf-hpet': { title: 'Ajustar a resposta do processador', explanation: 'Ajusta a regra de agendamento de tarefas do Windows para respostas mais diretas.' },
  'perf-tcp-nagle': { title: 'Ajustar tráfego de rede multimídia', explanation: 'Altera o controle interno de tráfego multimídia do Windows (não reduz ping por si só).' },
  'start-fast-boot': { title: 'Desligar a inicialização rápida', explanation: 'Garante inicialização completa do kernel ao ligar o PC (pode aumentar alguns segundos no boot).' },
  'start-edge-preload': { title: 'Evitar pré-carregamento do Edge', explanation: 'Impede o navegador de manter processos carregados em segundo plano quando não está aberto.' },
  'bg-telemetry': { title: 'Reduzir dados de diagnóstico', explanation: 'Reduz o envio de dados de diagnóstico do Windows quando a edição permite.' },
  'bg-cortana-news': { title: 'Ocultar notícias da barra de tarefas', explanation: 'Remove o painel de notícias e interesses da barra de tarefas.' },
  'power-ultimate-plan': { title: 'Reduzir economia de energia em segundo plano', explanation: 'Prioriza resposta imediata; pode aumentar consumo de bateria e temperatura em notebooks.' },
  'power-pcie-link': { title: 'Ajustar prioridade de tarefas de jogos', explanation: 'Aumenta a prioridade atribuída pelo Windows a tarefas marcadas como jogos.' },
  'serv-sysmain': { title: 'Mudar o SysMain para manual', explanation: 'Desativa o pré-carregamento automático de apps em disco. Útil para testar em sistemas com pouca RAM.' },
  'serv-spooler': { title: 'Mudar serviço de impressão para manual', explanation: 'Mantém o Spooler parado até que você precise imprimir.' },
  'mem-standby-clean': { title: 'Manter cache padrão do Windows', explanation: 'Mantém o gerenciamento padrão de memória do sistema sem esvaziamento agressivo.' },
  'mem-lock-executive': { title: 'Manter partes do Windows na RAM', explanation: 'Evita paginação do núcleo do sistema; só aplique se tiver 16 GB ou mais de RAM.' },
  'game-hags': { title: 'Agendamento de GPU por hardware (HAGS)', explanation: 'Transfere a fila de quadros para a GPU. O efeito varia por placa de vídeo, driver e jogo.' },
  'game-fso-override': { title: 'Ajustar compatibilidade de tela cheia', explanation: 'Modifica o comportamento de otimizações de tela cheia do Windows. Reverta se notar piscadas.' },
  'sys-delivery-p2p': { title: 'Impedir compartilhamento de atualizações P2P', explanation: 'Evita que seu PC envie atualizações do Windows para outros computadores pela rede.' },
  'sys-transparency': { title: 'Desligar transparências do Windows', explanation: 'Desativa efeitos translúcidos da interface para economizar recursos gráficos.' },
  'perf-fso-flags': { title: 'Ajustar sinalizadores de tela cheia', explanation: 'Opção de compatibilidade de tela cheia; útil para jogos antigos com problemas de exibição.' },
  'storage-ntfs-lastaccess': { title: 'Reduzir registro de último acesso NTFS', explanation: 'Reduz escritas extras em disco ao ler arquivos no sistema de arquivos NTFS.' },
  'net-tcp-autotuning': { title: 'Manter retransmissão padrão de rede', explanation: 'Mantém parâmetros seguros de retransmissão TCP no Windows.' },
  'priv-advertising-id': { title: 'Desativar identificador de anúncios', explanation: 'Desliga o ID de publicidade usado para personalizar anúncios em aplicativos do Windows.' },
  'maint-startup-delay': { title: 'Reduzir atraso na abertura de programas', explanation: 'Diminui a pausa artificial aplicada pelo Windows ao abrir programas após o login.' },
};

const profileLabelsPt: Record<OptimizationLevel, string> = {
  conservative: 'Conservador',
  balanced: 'Equilibrado',
  advanced: 'Avançado',
};

export const BoostCenterView: React.FC<BoostCenterViewProps> = ({
  tweaks,
  onToggleTweak,
  onRestoreAll,
  onOpenBoostModal,
  baselineProfile,
  onCaptureBaseline,
  onRestoreBaseline,
}) => {
  const { t } = useI18n();
  const [selectedLevel, setSelectedLevel] = useState<OptimizationLevel>('balanced');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const categoryLabels: Record<TweakCategory, string> = {
    performance: t.boostCenter.catPerformance,
    startup: t.boostCenter.catStartup,
    background: t.boostCenter.catBackground,
    power: t.boostCenter.catPower,
    services: t.boostCenter.catServices,
    memory: t.boostCenter.catMemory,
    gaming: t.boostCenter.catGaming,
    system: t.boostCenter.catSystem,
  };

  const filteredTweaks = tweaks.filter((item) => {
    const matchesLevel =
      selectedLevel === 'advanced'
        ? true
        : selectedLevel === 'balanced'
        ? item.level === 'conservative' || item.level === 'balanced'
        : item.level === 'conservative';

    const matchesCategory =
      selectedCategory === 'all' || item.category === selectedCategory;

    const plainTitle = plainTweakText[item.id]?.title || item.name;
    const plainDesc = plainTweakText[item.id]?.explanation || item.description;
    const q = searchQuery.trim().toLowerCase();
    const matchesSearch =
      q === '' ||
      plainTitle.toLowerCase().includes(q) ||
      plainDesc.toLowerCase().includes(q) ||
      item.name.toLowerCase().includes(q);

    return matchesLevel && matchesCategory && matchesSearch;
  });

  const activeCount = tweaks.filter((tw) => tw.isApplied).length;

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Header Banner */}
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 p-5 rounded-xl bg-gradient-to-r from-[#121522] via-[#161a29] to-[#0f111a] border border-purple-900/30">
        <div>
          <div className="flex items-center gap-2 text-xs uppercase tracking-wider text-purple-400 font-bold">
            <Zap className="w-4 h-4" /> {t.boostCenter.subtitle}
          </div>
          <h1 className="text-xl font-black text-white mt-0.5">{t.boostCenter.title}</h1>
          <p className="text-xs text-slate-400 mt-1 max-w-xl leading-relaxed">
            Escolha um perfil pronto ou ajuste item por item. Todas as alterações podem ser revertidas para o seu Perfil Atual.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            onClick={onRestoreAll}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#141724] hover:bg-[#1b2033] border border-slate-700 text-slate-300 hover:text-white text-xs font-semibold transition-colors cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5 text-slate-400" />
            <span>{t.boostCenter.restoreAll}</span>
          </button>

          <button
            onClick={() => onOpenBoostModal(selectedLevel)}
            className="flex items-center gap-2 px-4 py-2 rounded-lg bg-gradient-to-r from-purple-600 to-violet-600 hover:from-purple-500 hover:to-violet-500 text-white font-bold text-xs uppercase tracking-wider shadow-lg shadow-purple-600/30 transition-all cursor-pointer border border-purple-400/40"
          >
            <Zap className="w-4 h-4 fill-current" />
            <span>Aplicar {profileLabelsPt[selectedLevel]}</span>
          </button>
        </div>
      </div>

      {/* Baseline "Perfil Atual" Safety Card */}
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-3 p-4 rounded-xl bg-[#0e1320] border border-cyan-500/30">
        <div className="flex items-start gap-3">
          <div className="p-2 rounded-lg bg-cyan-500/10 border border-cyan-500/20 text-cyan-400 shrink-0 mt-0.5">
            <BookmarkCheck className="w-4 h-4" />
          </div>
          <div className="space-y-0.5">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs font-bold text-white">Perfil Atual (Suas Configurações Originais)</span>
              {baselineProfile ? (
                <span className="text-[10px] font-mono text-cyan-300 bg-cyan-500/10 px-2 py-0.5 rounded border border-cyan-500/25">
                  Salvo em {baselineProfile.capturedAt}
                </span>
              ) : (
                <span className="text-[10px] font-mono text-slate-400 bg-slate-800/80 px-2 py-0.5 rounded">
                  Aguardando leitura do sistema
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-400 leading-relaxed">
              {baselineProfile
                ? `Registrado com ${baselineProfile.appliedTweakIds.length} ajuste(s) ativo(s) antes das mudanças. Atualmente há ${activeCount} ativo(s).`
                : 'Salve a configuração atual do seu Windows antes de testar os perfis Conservador, Equilibrado ou Avançado.'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onCaptureBaseline && (
            <button
              type="button"
              onClick={onCaptureBaseline}
              className="px-3 py-1.5 rounded-lg bg-[#151b2c] hover:bg-[#1c243a] border border-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <BookmarkCheck className="w-3.5 h-3.5 text-cyan-400" />
              <span>Salvar Estado Atual</span>
            </button>
          )}
          {onRestoreBaseline && (
            <button
              type="button"
              onClick={onRestoreBaseline}
              disabled={!baselineProfile}
              className="px-3 py-1.5 rounded-lg bg-cyan-600/20 hover:bg-cyan-600/35 disabled:opacity-40 disabled:cursor-not-allowed border border-cyan-400/40 text-cyan-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <History className="w-3.5 h-3.5" />
              <span>Voltar ao Perfil Atual</span>
            </button>
          )}
        </div>
      </div>

      {/* Profile Selector & Filter Bar */}
      <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-3 p-3.5 rounded-xl bg-[#0f121b] border border-slate-800">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-slate-400 font-semibold mr-1">{t.boostCenter.profileLabel}</span>
          {(['conservative', 'balanced', 'advanced'] as OptimizationLevel[]).map((lvl) => {
            const isActive = selectedLevel === lvl;
            return (
              <button
                key={lvl}
                onClick={() => setSelectedLevel(lvl)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  isActive
                    ? 'bg-purple-600 text-white shadow-md shadow-purple-600/30 border border-purple-400/40'
                    : 'bg-[#151926] text-slate-400 hover:text-slate-200 hover:bg-[#1a2030] border border-slate-800'
                }`}
              >
                {profileLabelsPt[lvl]}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2.5 w-full lg:w-auto">
          <input
            type="text"
            placeholder={t.common.searchPlaceholder}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full sm:w-48 bg-[#0a0c13] border border-slate-800 rounded-lg px-3 py-1.5 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-purple-500"
          />

          <select
            value={selectedCategory}
            onChange={(e) => setSelectedCategory(e.target.value)}
            className="bg-[#0a0c13] border border-slate-800 rounded-lg px-3 py-1.5 text-xs text-slate-300 focus:outline-none focus:border-purple-500 cursor-pointer"
          >
            <option value="all">{t.boostCenter.allCategories}</option>
            {Object.entries(categoryLabels).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Tweaks Cards Grid (Clean — single concise explanation, zero duplication) */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {filteredTweaks.map((tweak) => {
          const isRiskHigh = tweak.risk === 'Alto';
          const isRiskMed = tweak.risk === 'Médio';
          const displayTitle = plainTweakText[tweak.id]?.title || tweak.name;
          const displaySummary = plainTweakText[tweak.id]?.explanation || tweak.description;

          return (
            <div
              key={tweak.id}
              className={`p-4 rounded-xl transition-all border ${
                tweak.isApplied
                  ? 'bg-[#111522] border-purple-600/40 shadow-sm shadow-purple-900/10'
                  : 'bg-[#0e111a] border-slate-800/80 hover:border-slate-700'
              } flex flex-col justify-between space-y-3`}
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold text-purple-400/90 uppercase tracking-wide">
                    {categoryLabels[tweak.category]}
                  </span>
                  <div className="flex items-center gap-2">
                    <span
                      className={`text-[10px] font-bold px-2 py-0.5 rounded ${
                        isRiskHigh
                          ? 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
                          : isRiskMed
                          ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                          : 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                      }`}
                    >
                      {isRiskHigh ? t.common.riskHigh : isRiskMed ? t.common.riskMedium : t.common.riskLow}
                    </span>

                    {tweak.isApplied && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-purple-500/20 text-purple-300 border border-purple-500/40 flex items-center gap-1">
                        <Check className="w-3 h-3" /> {t.common.applied}
                      </span>
                    )}
                  </div>
                </div>

                <h3 className="text-sm font-bold text-white leading-snug">{displayTitle}</h3>

                <p className="text-xs text-slate-400 leading-relaxed">{displaySummary}</p>

                <div className="flex items-center justify-between text-[11px] text-slate-400 pt-1">
                  <span>
                    Windows: <strong className="text-slate-200">{tweak.registryState || 'Não verificado'}</strong>
                  </span>
                </div>

                {tweak.registryDiagnostic && (
                  <p className="text-[10px] text-amber-300/90">{tweak.registryDiagnostic}</p>
                )}

                <details className="text-[10px] text-slate-500">
                  <summary className="cursor-pointer hover:text-purple-300">Ver detalhes técnicos</summary>
                  <div className="grid grid-cols-2 gap-2 text-[11px] font-mono pt-2">
                    <div className="p-2 rounded bg-[#090b11] border border-slate-900">
                      <span className="text-slate-500 block text-[9px] uppercase font-sans">
                        {t.boostCenter.currentConfig}
                      </span>
                      <span className="text-slate-400 truncate block" title={tweak.currentValue}>
                        {tweak.currentValue}
                      </span>
                    </div>
                    <div className="p-2 rounded bg-[#090b11] border border-purple-950/40">
                      <span className="text-purple-400 block text-[9px] uppercase font-sans">
                        {t.boostCenter.recommendedConfig}
                      </span>
                      <span className="text-purple-300 truncate block" title={tweak.recommendedValue}>
                        {tweak.recommendedValue}
                      </span>
                    </div>
                  </div>
                </details>
              </div>

              <div className="pt-2 border-t border-slate-800/60 flex items-center justify-between gap-2">
                <span className="text-[10px] text-slate-500 font-mono">
                  {tweak.reversible ? t.common.reversible : 'Manual'}
                </span>

                <div className="flex items-center gap-2">
                  {tweak.isApplied ? (
                    <button
                      onClick={() => onToggleTweak(tweak.id)}
                      disabled={tweak.canRestore !== true}
                      title={
                        tweak.canRestore
                          ? 'Restaurar estado original'
                          : 'Sem histórico pendente para restaurar'
                      }
                      className="px-3 py-1.5 rounded-lg bg-[#161a29] disabled:opacity-40 disabled:cursor-not-allowed hover:bg-[#1f243a] border border-slate-700 text-slate-300 text-xs font-semibold transition-colors cursor-pointer flex items-center gap-1.5"
                    >
                      <RotateCcw className="w-3.5 h-3.5 text-slate-400" />
                      <span>{t.common.restore}</span>
                    </button>
                  ) : (
                    <button
                      onClick={() => onToggleTweak(tweak.id)}
                      disabled={tweak.canApply !== true}
                      title={
                        tweak.canApply
                          ? 'Aplicar ajuste no Windows'
                          : 'Aguardando leitura confirmada do Registro pelo agente'
                      }
                      className="px-3.5 py-1.5 rounded-lg bg-gradient-to-r disabled:opacity-40 disabled:cursor-not-allowed from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white text-xs font-bold transition-all cursor-pointer border border-purple-400/40 shadow-sm flex items-center gap-1.5"
                    >
                      <Zap className="w-3.5 h-3.5 fill-current" />
                      <span>{t.common.apply}</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

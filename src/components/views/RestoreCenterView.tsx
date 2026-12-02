import React, { useState, useCallback, useEffect } from 'react';
import {
  History,
  RotateCcw,
  Shield,
  Plus,
  AlertTriangle,
  CheckCircle2,
  X,
  CalendarClock,
  Pause,
  Play,
  Trash2,
  RefreshCw,
  FileText,
} from 'lucide-react';
import { RestoreItem } from '../../types';
import { useI18n } from '../../i18n';
import { nativeBridge } from '../../services/nativeBridge';

interface RestoreCenterViewProps {
  restoreItems: RestoreItem[];
  onRollbackItem: (id: string) => void;
  onRestoreAllPoints: () => void;
  onCreateSnapshot: () => void;
}

type RestoreSubTab = 'registry' | 'history' | 'scheduler';

const read = (obj: any, key: string) => obj?.[key] ?? obj?.[key.charAt(0).toUpperCase() + key.slice(1)];

export const RestoreCenterView: React.FC<RestoreCenterViewProps> = ({
  restoreItems,
  onRollbackItem,
  onRestoreAllPoints,
  onCreateSnapshot,
}) => {
  const { t } = useI18n();
  const [activeSubTab, setActiveSubTab] = useState<RestoreSubTab>('registry');
  const [confirmTarget, setConfirmTarget] = useState<{
    mode: 'single' | 'all';
    item?: RestoreItem;
  } | null>(null);

  // Unified Action History state
  const [unifiedHistory, setUnifiedHistory] = useState<any[]>([]);
  const [moduleFilter, setModuleFilter] = useState<string>('all');
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);

  // Maintenance Task Scheduler state
  const [scheduledTasks, setScheduledTasks] = useState<any[]>([]);
  const [isLoadingTasks, setIsLoadingTasks] = useState(false);
  const [taskName, setTaskName] = useState('Limpeza Semanal Segura');
  const [taskType, setTaskType] = useState('SafeTempCacheCleanup');
  const [frequency, setFrequency] = useState('Weekly');
  const [timeOfDay, setTimeOfDay] = useState('03:00');
  const [onlyWhenIdle, setOnlyWhenIdle] = useState(true);
  const [onlyOnAcPower, setOnlyOnAcPower] = useState(true);
  const [editingTaskId, setEditingTaskId] = useState<string | undefined>(undefined);
  const [confirmSaveTask, setConfirmSaveTask] = useState(false);
  const [confirmDeleteTaskId, setConfirmDeleteTaskId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadUnifiedHistory = useCallback(async () => {
    if (!nativeBridge.getStatus().isConnected) return;
    setIsLoadingHistory(true);
    const res = await nativeBridge.getUnifiedHistory();
    setIsLoadingHistory(false);
    if (res?.history) setUnifiedHistory(res.history);
  }, []);

  const loadScheduledTasks = useCallback(async () => {
    if (!nativeBridge.getStatus().isConnected) return;
    setIsLoadingTasks(true);
    const res = await nativeBridge.listScheduledTasks();
    setIsLoadingTasks(false);
    if (res?.tasks) setScheduledTasks(res.tasks);
  }, []);

  useEffect(() => {
    if (activeSubTab === 'history') void loadUnifiedHistory();
    if (activeSubTab === 'scheduler') void loadScheduledTasks();
  }, [activeSubTab, loadUnifiedHistory, loadScheduledTasks]);

  const handleConfirmExecution = () => {
    if (!confirmTarget) return;
    if (confirmTarget.mode === 'all') {
      onRestoreAllPoints();
    } else if (confirmTarget.item) {
      onRollbackItem(confirmTarget.item.id);
    }
    setConfirmTarget(null);
  };

  const handleUndoUnifiedAction = async (entry: any) => {
    const kind = String(read(entry, 'undoReferenceType') || '').toLowerCase();
    const id = String(read(entry, 'undoReferenceId') || '');
    if (kind === 'startup' && id) {
      const res = await nativeBridge.setStartupItemState(id, 'restore', true);
      setFeedback(res.ok ? 'Item de inicialização restaurado com sucesso.' : (res.error || 'Falha ao restaurar item de inicialização.'));
    } else if (kind === 'privacy' && id) {
      const res = await nativeBridge.mutatePrivacySetting(id, 'restore', true);
      setFeedback(res.ok ? 'Configuração de privacidade restaurada com sucesso.' : (res.error || 'Falha ao restaurar configuração de privacidade.'));
    } else if (kind === 'gamemode') {
      const res = await nativeBridge.deactivateGameMode();
      setFeedback(res.ok ? 'Modo Jogo encerrado e plano de energia restaurado.' : (res.error || 'Falha ao encerrar Modo Jogo.'));
    }
    await loadUnifiedHistory();
  };

  const handleSaveTaskConfirmed = async () => {
    setConfirmSaveTask(false);
    const res = await nativeBridge.saveScheduledTask({
      taskId: editingTaskId,
      name: taskName.trim() || 'Manutenção Programada',
      taskType,
      frequency,
      timeOfDay,
      onlyWhenIdle,
      onlyOnAcPower,
      userConfirmed: true,
    });
    setFeedback(res.ok ? (read(res.data, 'message') || 'Agendamento salvo com sucesso.') : (res.error || 'Falha ao salvar agendamento.'));
    if (res.ok) {
      setEditingTaskId(undefined);
      await loadScheduledTasks();
    }
  };

  const handleTogglePauseTask = async (taskId: string, currentlyPaused: boolean) => {
    const res = await nativeBridge.pauseScheduledTask(taskId, !currentlyPaused);
    setFeedback(res.ok ? (read(res.data, 'message') || 'Status da tarefa atualizado.') : (res.error || 'Falha ao atualizar tarefa.'));
    await loadScheduledTasks();
  };

  const handleDeleteTaskConfirmed = async () => {
    if (!confirmDeleteTaskId) return;
    const id = confirmDeleteTaskId;
    setConfirmDeleteTaskId(null);
    const res = await nativeBridge.deleteScheduledTask(id);
    setFeedback(res.ok ? (read(res.data, 'message') || 'Agendamento cancelado e removido.') : (res.error || 'Falha ao remover tarefa.'));
    await loadScheduledTasks();
  };

  const filteredHistory = unifiedHistory.filter((entry) => {
    if (moduleFilter === 'all') return true;
    return String(read(entry, 'module') || '').toLowerCase() === moduleFilter.toLowerCase();
  });

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Top Banner */}
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 p-5 rounded-xl bg-gradient-to-r from-[#121522] via-[#161a29] to-[#0f111a] border border-purple-900/30">
        <div>
          <div className="flex items-center gap-2 text-xs uppercase tracking-wider text-purple-400 font-bold">
            <History className="w-4 h-4" /> {t.restoreCenter.subtitle}
          </div>
          <h1 className="text-xl font-black text-white mt-0.5">{t.restoreCenter.title}</h1>
          <p className="text-xs text-slate-400 mt-1 max-w-xl leading-relaxed">
            {t.restoreCenter.description}
          </p>
        </div>

        {activeSubTab === 'registry' && (
          <div className="flex items-center gap-3">
            <button
              onClick={onCreateSnapshot}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#141724] hover:bg-[#1b2033] border border-slate-700 text-slate-300 hover:text-white text-xs font-semibold transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4 text-purple-400" />
              <span>{t.restoreCenter.createSnapshot}</span>
            </button>

            <button
              onClick={() => setConfirmTarget({ mode: 'all' })}
              disabled={restoreItems.length === 0}
              className="flex items-center gap-2 px-4 py-2 rounded-lg bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white font-bold text-xs uppercase tracking-wider shadow-lg shadow-purple-600/30 transition-all cursor-pointer border border-purple-400/40 disabled:opacity-50"
            >
              <RotateCcw className="w-4 h-4" />
              <span>{t.restoreCenter.undoAll}</span>
            </button>
          </div>
        )}
      </div>

      {/* Sub-tabs Bar */}
      <div className="flex flex-wrap items-center gap-2 p-3 rounded-xl bg-[#0f121b] border border-slate-800">
        {[
          { id: 'registry' as const, label: 'Restauração & Registro', icon: RotateCcw },
          { id: 'history' as const, label: 'Histórico Geral de Ações', icon: FileText },
          { id: 'scheduler' as const, label: 'Agendador de Tarefas', icon: CalendarClock },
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

      {feedback && (
        <div className="p-3.5 rounded-xl bg-[#141829] border border-purple-500/40 text-xs text-purple-200 flex justify-between">
          <span>{feedback}</span>
          <button onClick={() => setFeedback(null)} className="text-slate-400 hover:text-white cursor-pointer ml-3">Fechar</button>
        </div>
      )}

      {/* TAB 1: EXISTING REGISTRY RESTORE (100% preserved) */}
      {activeSubTab === 'registry' && (
        <>
          <div className="p-4 rounded-xl bg-[#11131c] border border-slate-800 flex items-start gap-3 text-xs text-slate-400 leading-relaxed">
            <Shield className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div>
              <span className="font-bold text-slate-200">Escopo do Backup de Registro: </span>
              Este módulo gerencia o backup assinado (SHA-256 canônico) exclusivamente dos ajustes de Registro suportados pelo aplicativo, preservando tipos originais (DWORD, QWORD, STRING, EXPAND_SZ, MULTI_SZ, BINARY) e excluindo valores originalmente inexistentes. Não substitui um Ponto de Restauração de volume completo do Windows.
            </div>
          </div>

          <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-4">
            <div className="flex items-center justify-between pb-2 border-b border-slate-800 text-xs">
              <span className="font-bold text-white uppercase tracking-wider">{t.restoreCenter.auditLogTitle}</span>
              <span className="text-slate-400 font-mono tabular-nums">{restoreItems.length} {t.restoreCenter.entriesRecorded}</span>
            </div>

            {restoreItems.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-500">{t.restoreCenter.noModifications}</div>
            ) : (
              <div className="divide-y divide-slate-800/80">
                {restoreItems.map((item) => (
                  <div key={item.id} className="py-3.5 flex flex-col md:flex-row items-start md:items-center justify-between gap-4 text-xs font-mono">
                    <div className="space-y-1 max-w-xl font-sans">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-white text-sm">{item.actionName}</span>
                        <span className="text-slate-500">·</span>
                        <span className="text-purple-400 text-xs font-mono">{item.component}</span>
                        {item.valueKind && (
                          <>
                            <span className="text-slate-500">·</span>
                            <span className="text-cyan-400 text-[11px] font-mono">{item.valueKind}</span>
                          </>
                        )}
                      </div>
                      <div className="text-slate-500 text-[11px] font-mono">
                        {t.common.date}: {item.timestamp} · {t.restoreCenter.userModified}
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3 text-right">
                      <div>
                        <span className="text-[9px] text-slate-500 uppercase block font-sans">{t.restoreCenter.previousValue}</span>
                        <span className="text-slate-400 text-xs truncate max-w-xs block" title={item.previousValue}>{item.previousValue}</span>
                      </div>
                      <div>
                        <span className="text-[9px] text-purple-400 uppercase block font-sans">{t.restoreCenter.appliedValue}</span>
                        <span className="text-purple-300 text-xs truncate max-w-xs block font-bold" title={item.newValue}>{item.newValue}</span>
                      </div>
                    </div>

                    <button
                      onClick={() => setConfirmTarget({ mode: 'single', item })}
                      disabled={item.reversible === false}
                      title={item.reversible === false ? 'Este backup está incompleto e não pode ser restaurado pela interface.' : 'Restaurar item'}
                      className="px-3 py-1.5 rounded-lg bg-[#141829] hover:bg-[#1c223a] border border-slate-700 text-slate-300 hover:text-white text-xs font-semibold transition-colors cursor-pointer shrink-0 flex items-center gap-1.5 font-sans disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <RotateCcw className="w-3.5 h-3.5 text-slate-400" />
                      <span>{t.restoreCenter.rollbackButton}</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}

      {/* TAB 2: UNIFIED ACTION HISTORY */}
      {activeSubTab === 'history' && (
        <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800 text-xs">
            <div>
              <span className="font-bold text-white uppercase tracking-wider block">Histórico Unificado de Alterações do PC Control Ultimate</span>
              <span className="text-slate-400">Registra data, horário, módulo, resultado, motivo e permite desfazer ações reversíveis.</span>
            </div>
            <div className="flex items-center gap-2">
              <select
                value={moduleFilter}
                onChange={(e) => setModuleFilter(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg bg-[#0a0c13] border border-slate-800 text-slate-200 text-xs"
              >
                <option value="all">Todos os módulos</option>
                <option value="Cleaner">Limpeza</option>
                <option value="Startup">Inicialização</option>
                <option value="Privacy">Privacidade</option>
                <option value="GameMode">Modo Jogo</option>
                <option value="Software">Programas</option>
                <option value="Scheduler">Agendador</option>
              </select>
              <button onClick={() => void loadUnifiedHistory()} disabled={isLoadingHistory} className="px-3 py-1.5 rounded-lg bg-[#171b2a] border border-slate-700 text-slate-200 flex items-center gap-1 cursor-pointer">
                <RefreshCw className={`w-3.5 h-3.5 ${isLoadingHistory ? 'animate-spin' : ''}`} />
                <span>Atualizar</span>
              </button>
            </div>
          </div>

          {filteredHistory.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400 bg-[#0a0c13] rounded-lg border border-slate-800">
              Nenhum registro encontrado no histórico unificado (ou agente Windows desconectado).
            </div>
          ) : (
            <div className="divide-y divide-slate-800/80 max-h-[540px] overflow-y-auto">
              {filteredHistory.map((entry, idx) => {
                const moduleName = String(read(entry, 'module') || '');
                const action = String(read(entry, 'action') || '');
                const outcome = String(read(entry, 'resultStatus') || read(entry, 'outcome') || '');
                const reason = String(read(entry, 'reasonOrDetails') || read(entry, 'reason') || '');
                const timestamp = String(read(entry, 'timestampUtc') || '').replace('T', ' ').slice(0, 19);
                const canUndo = Boolean(read(entry, 'canUndo')) && Boolean(read(entry, 'undoReferenceType'));
                return (
                  <div key={String(read(entry, 'entryId') || idx)} className="py-3 flex flex-col md:flex-row items-start md:items-center justify-between gap-3 text-xs">
                    <div className="space-y-1 max-w-2xl">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-purple-500/15 text-purple-300 border border-purple-500/30">{moduleName}</span>
                        <span className="font-bold text-white">{action}</span>
                        <span className="font-mono text-[10px] text-emerald-400">{outcome}</span>
                      </div>
                      <div className="text-[11px] text-slate-400">{reason}</div>
                      <div className="text-[10px] font-mono text-slate-500">{timestamp} UTC</div>
                    </div>

                    {canUndo && (
                      <button
                        onClick={() => void handleUndoUnifiedAction(entry)}
                        className="px-3 py-1.5 rounded-lg bg-[#141829] hover:bg-[#1c223a] border border-slate-700 text-slate-200 text-xs flex items-center gap-1 cursor-pointer shrink-0"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Desfazer</span>
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: MAINTENANCE TASK SCHEDULER */}
      {activeSubTab === 'scheduler' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Create / Edit Task Form */}
          <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-4">
            <div className="border-b border-slate-800 pb-2">
              <h3 className="text-xs font-bold text-white uppercase tracking-wider">
                {editingTaskId ? 'Editar Tarefa Agendada' : 'Agendar Manutenção Segura'}
              </h3>
              <p className="text-[11px] text-slate-400 mt-1">
                Somente manutenções seguras podem ser agendadas. Exclusões arriscadas ou pastas pessoais nunca são permitidas em modo automático.
              </p>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="text-slate-400 block mb-1">Nome da tarefa</label>
                <input
                  value={taskName}
                  onChange={(e) => setTaskName(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#0a0c13] border border-slate-800 text-white outline-none focus:border-purple-500"
                />
              </div>

              <div>
                <label className="text-slate-400 block mb-1">Tipo de manutenção segura</label>
                <select
                  value={taskType}
                  onChange={(e) => setTaskType(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#0a0c13] border border-slate-800 text-white outline-none focus:border-purple-500"
                >
                  <option value="SafeTempCacheCleanup">Limpeza segura de temporários do usuário</option>
                  <option value="BrowserCacheCleanup">Limpeza segura de caches de navegadores</option>
                  <option value="DiskSpaceSnapshot">Snapshot de histórico de espaço em disco</option>
                  <option value="SystemDoctorAudit">Auditoria preventiva de saúde do sistema</option>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-slate-400 block mb-1">Frequência</label>
                  <select
                    value={frequency}
                    onChange={(e) => setFrequency(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#0a0c13] border border-slate-800 text-white"
                  >
                    <option value="Daily">Diária</option>
                    <option value="Weekly">Semanal</option>
                    <option value="Monthly">Mensal</option>
                  </select>
                </div>
                <div>
                  <label className="text-slate-400 block mb-1">Horário (HH:mm)</label>
                  <input
                    type="time"
                    value={timeOfDay}
                    onChange={(e) => setTimeOfDay(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#0a0c13] border border-slate-800 text-white font-mono"
                  />
                </div>
              </div>

              <div className="space-y-2 pt-1">
                <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                  <input type="checkbox" checked={onlyWhenIdle} onChange={(e) => setOnlyWhenIdle(e.target.checked)} />
                  <span>Executar preferencialmente quando o computador estiver ocioso</span>
                </label>
                <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                  <input type="checkbox" checked={onlyOnAcPower} onChange={(e) => setOnlyOnAcPower(e.target.checked)} />
                  <span>Executar apenas quando conectado à alimentação elétrica (AC)</span>
                </label>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                {editingTaskId && (
                  <button
                    onClick={() => setEditingTaskId(undefined)}
                    className="px-3 py-2 rounded-lg bg-slate-800 text-slate-300 font-semibold cursor-pointer"
                  >
                    Cancelar edição
                  </button>
                )}
                <button
                  onClick={() => setConfirmSaveTask(true)}
                  className="px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white font-bold cursor-pointer"
                >
                  {editingTaskId ? 'Salvar Alterações' : 'Criar Agendamento'}
                </button>
              </div>
            </div>
          </div>

          {/* Existing Scheduled Tasks */}
          <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-2 text-xs">
              <span className="font-bold text-white uppercase tracking-wider">Tarefas Agendadas</span>
              <button onClick={() => void loadScheduledTasks()} disabled={isLoadingTasks} className="px-2.5 py-1 rounded bg-[#171b2a] border border-slate-700 text-slate-200 cursor-pointer">
                {isLoadingTasks ? 'Carregando...' : 'Atualizar'}
              </button>
            </div>

            {scheduledTasks.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-400 bg-[#0a0c13] rounded-lg border border-slate-800">
                Nenhuma tarefa de manutenção agendada ainda.
              </div>
            ) : (
              <div className="space-y-2.5">
                {scheduledTasks.map((task) => {
                  const id = String(read(task, 'taskId') || '');
                  const name = String(read(task, 'name') || '');
                  const type = String(read(task, 'taskType') || '');
                  const freq = String(read(task, 'frequency') || '');
                  const time = String(read(task, 'timeOfDay') || '');
                  const paused = Boolean(read(task, 'isPaused'));
                  const regWin = Boolean(read(task, 'registeredInWindowsTaskScheduler'));
                  const statusMsg = String(read(task, 'lastRunResult') || (regWin ? 'Sincronizada no Agendador de Tarefas do Windows' : 'Salva localmente (aguardando Windows/permissão)'));
                  return (
                    <div key={id} className="p-3 rounded-lg bg-[#0a0c13] border border-slate-800 space-y-2 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-white">{name}</span>
                        <span className={`font-mono text-[10px] px-2 py-0.5 rounded border ${paused ? 'bg-amber-500/15 text-amber-300 border-amber-500/30' : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'}`}>
                          {paused ? 'Pausada' : 'Ativa'}
                        </span>
                      </div>
                      <div className="text-[11px] font-mono text-slate-400">
                        {type} · {freq} às {time}
                      </div>
                      <div className="text-[11px] text-slate-500">{statusMsg}</div>
                      <div className="flex items-center gap-2 pt-1">
                        <button
                          onClick={() => void handleTogglePauseTask(id, paused)}
                          className="px-2.5 py-1 rounded bg-[#181c2d] hover:bg-[#222942] border border-slate-700 text-slate-200 text-[11px] flex items-center gap-1 cursor-pointer"
                        >
                          {paused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
                          <span>{paused ? 'Retomar' : 'Pausar'}</span>
                        </button>
                        <button
                          onClick={() => {
                            setEditingTaskId(id);
                            setTaskName(name);
                            setTaskType(type);
                            setFrequency(freq);
                            setTimeOfDay(time);
                            setOnlyWhenIdle(Boolean(read(task, 'onlyWhenIdle')));
                            setOnlyOnAcPower(Boolean(read(task, 'onlyOnAcPower')));
                          }}
                          className="px-2.5 py-1 rounded bg-[#181c2d] hover:bg-[#222942] border border-slate-700 text-slate-200 text-[11px] cursor-pointer"
                        >
                          Editar
                        </button>
                        <button
                          onClick={() => setConfirmDeleteTaskId(id)}
                          className="px-2.5 py-1 rounded bg-[#181c2d] hover:bg-rose-600/80 border border-slate-700 text-rose-300 hover:text-white text-[11px] flex items-center gap-1 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Cancelar</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Existing Scope & Confirmation Modal before Restoration */}
      {confirmTarget && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-xl bg-[#0f121b] border border-purple-500/50 p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2 text-amber-400 font-bold text-sm">
                <AlertTriangle className="w-5 h-5" />
                <span>Confirmação e Escopo da Restauração</span>
              </div>
              <button onClick={() => setConfirmTarget(null)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2 text-xs text-slate-300 leading-relaxed font-mono bg-[#0a0c13] p-3.5 rounded-lg border border-slate-800">
              {confirmTarget.mode === 'all' ? (
                <>
                  <div>• Operação: Reversão individual verificada de todos os ajustes ativos</div>
                  <div>• Total de registros no escopo: {restoreItems.length}</div>
                  <div>• Validação: Whitelist de subchaves + Releitura pós-escrita</div>
                  <div>• Regra de segurança: Ajustes que falharem serão preservados na lista</div>
                </>
              ) : (
                <>
                  <div>• Item: {confirmTarget.item?.actionName}</div>
                  <div>• Componente: {confirmTarget.item?.component}</div>
                  <div>• Estado Anterior: {confirmTarget.item?.previousValue}</div>
                  {confirmTarget.item?.valueKind && <div>• Tipo Original: {confirmTarget.item.valueKind}</div>}
                  {confirmTarget.item?.wasInitiallyAbsent && <div className="text-amber-300">• Ação: Excluir valor (não existia antes da otimização)</div>}
                  {confirmTarget.item?.checksumSha256 && <div className="text-emerald-400">• Verificação SHA-256: {confirmTarget.item.checksumSha256.substring(0, 24)}...</div>}
                </>
              )}
            </div>

            <div className="flex justify-end gap-3 pt-2">
              <button onClick={() => setConfirmTarget(null)} className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold cursor-pointer">
                {t.common.cancel}
              </button>
              <button onClick={handleConfirmExecution} className="px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold cursor-pointer flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4" />
                <span>Confirmar e Restaurar</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Save Scheduled Task */}
      {confirmSaveTask && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
          <div className="w-full max-w-md bg-[#0f121b] border border-purple-500/40 rounded-xl p-6 shadow-2xl space-y-4">
            <h3 className="font-bold text-base text-white">Confirmar Agendamento Seguro</h3>
            <p className="text-xs text-slate-300 leading-relaxed">
              Deseja registrar a tarefa "{taskName}" ({frequency} às {timeOfDay})? Apenas operações seguras e autorizadas são executadas pelo agendador.
            </p>
            <div className="flex justify-end gap-3">
              <button onClick={() => setConfirmSaveTask(false)} className="px-4 py-2 rounded-lg bg-slate-800 text-slate-300 text-xs font-semibold cursor-pointer">Cancelar</button>
              <button onClick={() => void handleSaveTaskConfirmed()} className="px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold cursor-pointer">Confirmar</button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Delete Scheduled Task */}
      {confirmDeleteTaskId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
          <div className="w-full max-w-md bg-[#0f121b] border border-purple-500/40 rounded-xl p-6 shadow-2xl space-y-4">
            <h3 className="font-bold text-base text-white">Cancelar Agendamento</h3>
            <p className="text-xs text-slate-300">Deseja cancelar e remover esta tarefa agendada do PC Control Ultimate e do Agendador do Windows?</p>
            <div className="flex justify-end gap-3">
              <button onClick={() => setConfirmDeleteTaskId(null)} className="px-4 py-2 rounded-lg bg-slate-800 text-slate-300 text-xs font-semibold cursor-pointer">Voltar</button>
              <button onClick={() => void handleDeleteTaskConfirmed()} className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold cursor-pointer">Remover Tarefa</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

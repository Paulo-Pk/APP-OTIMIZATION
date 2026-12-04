import React, { useState, useEffect, useCallback } from 'react';
import {
  Trash2,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  ShieldCheck,
  AlertCircle,
  X,
  HardDrive,
  FolderSearch,
  Copy,
  FileText,
  Eye,
  Plus,
  RefreshCw,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { useI18n } from '../../i18n';
import { nativeBridge } from '../../services/nativeBridge';

type CleanerSubTab = 'system' | 'extended' | 'disk' | 'duplicates' | 'exclusions';

const read = (obj: any, key: string) => obj?.[key] ?? obj?.[key.charAt(0).toUpperCase() + key.slice(1)];

const formatBytes = (bytes: number) => {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  const kb = bytes / 1024;
  if (kb >= 1) return `${kb.toFixed(0)} KB`;
  return `${Math.round(bytes)} B`;
};

export const DebloatView: React.FC = () => {
  const { t } = useI18n();
  const [activeSubTab, setActiveSubTab] = useState<CleanerSubTab>('system');

  // --- Tab 1: Existing System Cleanup (preserved intact) ---
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set(['cache-dx-shaders', 'temp-user', 'temp-prefetch']));
  const [scan, setScan] = useState<{ d3dCacheBytes: number; tempWindowsBytes: number; tempUserBytes: number; softwareDistributionBytes: number; prefetchBytes: number; deliveryOptimizationBytes: number; werQueueBytes: number; werArchiveBytes: number } | null>(null);
  const [isScanning, setIsScanning] = useState(false);

  const [isCleaning, setIsCleaning] = useState<boolean>(false);
  const [cleanedBytes, setCleanedBytes] = useState<number | null>(null);
  const [cleanWasPartial, setCleanWasPartial] = useState(false);
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isConfirmModalOpen, setIsConfirmModalOpen] = useState<boolean>(false);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // --- Tab 2: Extended Browsers / Apps / Games + File Preview ---
  const [extendedCategories, setExtendedCategories] = useState<any[]>([]);
  const [isLoadingExtended, setIsLoadingExtended] = useState(false);
  const [previewCategory, setPreviewCategory] = useState<{ key: string; name: string } | null>(null);
  const [previewFiles, setPreviewFiles] = useState<any[]>([]);
  const [selectedPreviewPaths, setSelectedPreviewPaths] = useState<Set<string>>(new Set());
  const [isLoadingPreview, setIsLoadingPreview] = useState(false);
  const [confirmExtendedTarget, setConfirmExtendedTarget] = useState<{ mode: 'category' | 'files'; categoryKey?: string; categoryName?: string; files?: string[] } | null>(null);

  // --- Tab 3: Disk Analysis ---
  const [volumes, setVolumes] = useState<any[]>([]);
  const [diskHistory, setDiskHistory] = useState<any[]>([]);
  const [selectedRootPath, setSelectedRootPath] = useState<string>('');
  const [largeThresholdMb, setLargeThresholdMb] = useState<number>(100);
  const [diskReport, setDiskReport] = useState<any | null>(null);
  const [isAnalyzingDisk, setIsAnalyzingDisk] = useState(false);

  // --- Tab 4: Duplicates & Large / Empty ---
  const [duplicateMinMb, setDuplicateMinMb] = useState<number>(1);
  const [duplicateGroups, setDuplicateGroups] = useState<any[]>([]);
  const [isFindingDuplicates, setIsFindingDuplicates] = useState(false);
  const [selectedDuplicatePaths, setSelectedDuplicatePaths] = useState<Set<string>>(new Set());
  const [selectedEmptyFolders, setSelectedEmptyFolders] = useState<Set<string>>(new Set());
  const [confirmEmptyDelete, setConfirmEmptyDelete] = useState(false);

  // --- Tab 5: Exclusions & Cleanup Receipts ---
  const [exclusions, setExclusions] = useState<string[]>([]);
  const [newExclusionPattern, setNewExclusionPattern] = useState('');
  const [receipts, setReceipts] = useState<any[]>([]);
  const [isLoadingExclusions, setIsLoadingExclusions] = useState(false);

  const scanNow = useCallback(async () => {
    setIsScanning(true);
    try {
      const result = await nativeBridge.scanRealDebloatDirectories();
      setScan(result ? {
        d3dCacheBytes: Number(result.d3dCacheBytes) || 0,
        tempWindowsBytes: Number(result.tempWindowsBytes) || 0,
        tempUserBytes: Number(result.tempUserBytes) || 0,
        softwareDistributionBytes: Number(result.softwareDistributionBytes) || 0,
        prefetchBytes: Number(result.prefetchBytes) || 0,
        deliveryOptimizationBytes: Number(result.deliveryOptimizationBytes) || 0,
        werQueueBytes: Number(result.werQueueBytes) || 0,
        werArchiveBytes: Number(result.werArchiveBytes) || 0,
      } : null);
      if (!result) setNoticeMessage('Conecte o agente Windows para medir o espaço real que pode ser liberado.');
    } catch {
      setScan(null);
      setErrorMessage('Não foi possível verificar as pastas de limpeza.');
    } finally { setIsScanning(false); }
  }, []);

  const loadExtended = useCallback(async () => {
    if (!nativeBridge.getStatus().isConnected) {
      setNoticeMessage('Conecte o agente Windows para analisar caches de navegadores, aplicativos e jogos.');
      return;
    }
    setIsLoadingExtended(true);
    setErrorMessage(null);
    const res = await nativeBridge.scanExtendedCleanerCategories();
    setIsLoadingExtended(false);
    if (res?.categories) {
      setExtendedCategories(res.categories);
    } else {
      setErrorMessage('Não foi possível consultar as categorias estendidas de limpeza no agente Windows.');
    }
  }, []);

  const loadDiskOverview = useCallback(async () => {
    if (!nativeBridge.getStatus().isConnected) {
      setNoticeMessage('Conecte o agente Windows para listar discos e histórico de armazenamento.');
      return;
    }
    const res = await nativeBridge.getDiskOverview();
    if (res) {
      const vols = Array.isArray(res.volumes) ? res.volumes : [];
      setVolumes(vols);
      setDiskHistory(Array.isArray(res.history) ? res.history : []);
      if (!selectedRootPath && vols.length > 0) {
        const firstRoot = String(read(vols[0], 'name') || read(vols[0], 'rootPath') || '');
        if (firstRoot) setSelectedRootPath(firstRoot);
      }
    }
  }, [selectedRootPath]);

  const loadExclusionsAndReceipts = useCallback(async () => {
    if (!nativeBridge.getStatus().isConnected) {
      setNoticeMessage('Conecte o agente Windows para consultar exclusões e recibos salvos.');
      return;
    }
    setIsLoadingExclusions(true);
    const [exRes, recRes] = await Promise.all([
      nativeBridge.getCleanerExclusions(),
      nativeBridge.getCleanupReceipts(),
    ]);
    setIsLoadingExclusions(false);
    if (exRes?.exclusions) setExclusions(exRes.exclusions);
    if (recRes?.receipts) setReceipts(recRes.receipts);
  }, []);

  useEffect(() => { void scanNow(); }, [scanNow]);

  useEffect(() => {
    if (activeSubTab === 'extended' && extendedCategories.length === 0) void loadExtended();
    if (activeSubTab === 'disk' && volumes.length === 0) void loadDiskOverview();
    if (activeSubTab === 'exclusions') void loadExclusionsAndReceipts();
  }, [activeSubTab, extendedCategories.length, volumes.length, loadExtended, loadDiskOverview, loadExclusionsAndReceipts]);

  const categories = [
    { id: 'cache-dx-shaders', name: t.debloat.dxShaderTitle, description: t.debloat.dxShaderDesc, estimatedBytes: scan?.d3dCacheBytes || 0, isSafe: true },
    { id: 'temp-user', name: t.debloat.tempUserTitle, description: 'Arquivos temporários criados por aplicativos na sua conta. Arquivos em uso serão ignorados.', estimatedBytes: scan?.tempUserBytes || 0, isSafe: true },
    { id: 'temp-windows', name: t.debloat.tempWindowsTitle, description: 'Arquivos temporários do Windows. Itens bloqueados pelo sistema serão preservados.', estimatedBytes: scan?.tempWindowsBytes || 0, isSafe: true },
    { id: 'temp-prefetch', name: 'Cache Prefetch do Windows', description: 'Arquivos auxiliares que o Windows recria. A limpeza pode deixar a primeira abertura de programas mais lenta temporariamente.', estimatedBytes: scan?.prefetchBytes || 0, isSafe: true },
    { id: 'update-cache', name: t.debloat.updateCacheTitle, description: t.debloat.updateCacheDesc, estimatedBytes: scan?.softwareDistributionBytes || 0, isSafe: true },
    { id: 'cache-delivery-optimization', name: 'Cache de otimização de entrega', description: 'Arquivos temporários usados pelo Windows para distribuir atualizações. O que estiver em uso será preservado.', estimatedBytes: scan?.deliveryOptimizationBytes || 0, isSafe: true },
    { id: 'wer-report-queue', name: 'Relatórios de erro pendentes', description: 'Relatórios de falhas do Windows ainda não enviados. Apagar remove apenas os relatórios locais, não corrige a causa da falha.', estimatedBytes: scan?.werQueueBytes || 0, isSafe: true },
    { id: 'wer-report-archive', name: 'Relatórios antigos de erro', description: 'Relatórios antigos já arquivados pelo Windows. Podem ser apagados para liberar espaço, mas deixam de estar disponíveis para diagnóstico.', estimatedBytes: scan?.werArchiveBytes || 0, isSafe: true },
  ];

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectedBytes = categories
    .filter((c) => selectedIds.has(c.id))
    .reduce((acc, c) => acc + c.estimatedBytes, 0);

  const handleStartCleanRequest = () => {
    const isConnected = nativeBridge.getStatus().isConnected;
    if (!isConnected) {
      setNoticeMessage(t.debloat.agentRequiredNotice);
      return;
    }
    setNoticeMessage(null);
    setErrorMessage(null);
    setIsConfirmModalOpen(true);
  };

  const handleExecuteClean = async () => {
    setIsConfirmModalOpen(false);
    setIsCleaning(true);
    setErrorMessage(null);
    setNoticeMessage(null);
    setCleanedBytes(null);
    setCleanWasPartial(false);

    let totalFreed = 0;
    let deletedFiles = 0;
    let skippedLocked = 0;
    let skippedSymlinks = 0;
    let hasPartialResult = false;
    const failures: string[] = [];

    for (const id of Array.from(selectedIds)) {
      const categoryName = categories.find((category) => category.id === id)?.name || id;
      try {
        const result = await nativeBridge.purgeRealDebloatDirectory(id);
        totalFreed += result.freedBytes;
        deletedFiles += result.deletedFilesCount;
        skippedLocked += result.skippedLockedCount;
        skippedSymlinks += result.skippedSymlinksCount;

        if (!result.success || result.partialSuccess || result.errors.length > 0 ||
            result.skippedLockedCount > 0 || result.skippedSymlinksCount > 0) {
          hasPartialResult = true;
        }

        if (result.errors.length > 0) {
          failures.push(...result.errors.slice(0, 3).map((error) => `${categoryName}: ${error}`));
        } else if (!result.success) {
          failures.push(`${categoryName}: operação não concluída (${result.status || 'falha sem detalhes'}).`);
        }
      } catch (err) {
        hasPartialResult = true;
        failures.push(`${categoryName}: ${err instanceof Error ? err.message : 'falha de comunicação com o agente'}.`);
      }
    }

    setCleanedBytes(totalFreed);
    setCleanWasPartial(hasPartialResult);
    setNoticeMessage(
      hasPartialResult
        ? `Limpeza parcial: ${deletedFiles} arquivo(s) removido(s); ${formatBytes(totalFreed)} liberados; ${skippedLocked} arquivo(s) em uso preservado(s); ${skippedSymlinks} link(s) simbólico(s) preservado(s).`
        : null
    );
    if (failures.length > 0) {
      setErrorMessage(failures.slice(0, 5).join(' | '));
    }

    try {
      await scanNow();
    } finally {
      setIsCleaning(false);
    }
  };

  const handleOpenPreview = async (categoryKey: string, categoryName: string) => {
    setPreviewCategory({ key: categoryKey, name: categoryName });
    setPreviewFiles([]);
    setSelectedPreviewPaths(new Set());
    setIsLoadingPreview(true);
    const res = await nativeBridge.previewCleanerCategory(categoryKey, 150);
    setIsLoadingPreview(false);
    if (res?.files) {
      setPreviewFiles(res.files);
      const safeDefaults = new Set<string>();
      for (const f of res.files) {
        const excluded = Boolean(read(f, 'isExcluded'));
        const fullPath = String(read(f, 'fullPath') || '');
        if (!excluded && fullPath) safeDefaults.add(fullPath);
      }
      setSelectedPreviewPaths(safeDefaults);
    } else {
      setErrorMessage('Não foi possível carregar a pré-visualização dos arquivos desta categoria.');
    }
  };

  const handleExecuteExtendedConfirm = async () => {
    if (!confirmExtendedTarget) return;
    const target = confirmExtendedTarget;
    setConfirmExtendedTarget(null);
    setIsCleaning(true);
    setErrorMessage(null);
    setNoticeMessage(null);

    try {
      const res = target.mode === 'category' && target.categoryKey
        ? await nativeBridge.purgeExtendedCleanerCategory(target.categoryKey, true)
        : await nativeBridge.deleteSelectedCleanerFiles(target.files || [], true);

      const receipt = read(res.data, 'receipt');
      if (res.ok && receipt) {
        const freed = Number(read(receipt, 'freedBytes') || 0);
        const delCount = Number(read(receipt, 'deletedFilesCount') || 0);
        const skipLocked = Number(read(receipt, 'skippedLockedCount') || 0);
        const skipExcl = Number(read(receipt, 'skippedExcludedCount') || 0);
        setCleanedBytes(freed);
        setCleanWasPartial(skipLocked > 0 || skipExcl > 0);
        setNoticeMessage(`Recibo registrado: ${delCount} arquivo(s) removido(s), ${formatBytes(freed)} liberados, ${skipLocked} bloqueado(s) e ${skipExcl} protegido(s)/excluído(s).`);
        setPreviewCategory(null);
        await Promise.all([loadExtended(), scanNow()]);
        if (activeSubTab === 'duplicates') {
          setSelectedDuplicatePaths(new Set());
        }
      } else {
        setErrorMessage(res.error || 'A limpeza não pôde ser concluída.');
      }
    } finally {
      setIsCleaning(false);
    }
  };

  const handleAnalyzeDisk = async () => {
    if (!nativeBridge.getStatus().isConnected) {
      setNoticeMessage('Conecte o agente Windows para executar análise real de espaço em disco.');
      return;
    }
    setIsAnalyzingDisk(true);
    setErrorMessage(null);
    const res = await nativeBridge.analyzeDiskSpace(selectedRootPath || undefined, largeThresholdMb);
    setIsAnalyzingDisk(false);
    if (res?.report) {
      setDiskReport(res.report);
      setSelectedEmptyFolders(new Set());
    } else {
      setErrorMessage('Falha ao analisar o diretório selecionado. Verifique se o caminho existe e se o agente está conectado.');
    }
  };

  const handleFindDuplicates = async () => {
    if (!nativeBridge.getStatus().isConnected) {
      setNoticeMessage('Conecte o agente Windows para buscar arquivos duplicados por hash SHA-256.');
      return;
    }
    setIsFindingDuplicates(true);
    setErrorMessage(null);
    const res = await nativeBridge.findDuplicateFiles(selectedRootPath || undefined, duplicateMinMb);
    setIsFindingDuplicates(false);
    if (res?.groups) {
      setDuplicateGroups(res.groups);
      setSelectedDuplicatePaths(new Set());
      if (res.groups.length === 0) {
        setNoticeMessage('Nenhum arquivo duplicado idêntico (SHA-256 verificado) foi encontrado no escopo analisado.');
      }
    } else {
      setErrorMessage('Não foi possível executar a busca de duplicados.');
    }
  };

  const handleDeleteSelectedEmptyFolders = async () => {
    setConfirmEmptyDelete(false);
    const folders = Array.from(selectedEmptyFolders);
    if (folders.length === 0) return;
    const res = await nativeBridge.deleteEmptyFolders(folders, true);
    if (res.ok && res.data) {
      const deletedCount = Number(read(res.data, 'deletedCount') || 0);
      setNoticeMessage(`${deletedCount} pasta(s) vazia(s) removida(s) com segurança.`);
      setSelectedEmptyFolders(new Set());
      await handleAnalyzeDisk();
    } else {
      setErrorMessage(res.error || 'Não foi possível remover as pastas vazias selecionadas.');
    }
  };

  const handleAddExclusion = async () => {
    const trimmed = newExclusionPattern.trim();
    if (!trimmed) return;
    const res = await nativeBridge.updateCleanerExclusion('add', trimmed);
    if (res.ok && res.data?.exclusions) {
      setExclusions(res.data.exclusions);
      setNewExclusionPattern('');
      setNoticeMessage(`Regra de proteção adicionada: ${trimmed}`);
    } else {
      setErrorMessage(res.error || 'Não foi possível adicionar a regra de exclusão.');
    }
  };

  const handleRemoveExclusion = async (pattern: string) => {
    const res = await nativeBridge.updateCleanerExclusion('remove', pattern);
    if (res.ok && res.data?.exclusions) {
      setExclusions(res.data.exclusions);
    } else {
      setErrorMessage(res.error || 'Não foi possível remover a regra de exclusão.');
    }
  };

  const subTabs: Array<{ id: CleanerSubTab; label: string; icon: React.ElementType }> = [
    { id: 'system', label: 'Limpeza do Sistema', icon: Trash2 },
    { id: 'extended', label: 'Navegadores & Apps', icon: FolderSearch },
    { id: 'disk', label: 'Análise de Disco', icon: HardDrive },
    { id: 'duplicates', label: 'Duplicados & Grandes', icon: Copy },
    { id: 'exclusions', label: 'Exclusões & Recibos', icon: FileText },
  ];

  const categoryBreakdown: any[] = Array.isArray(read(diskReport, 'categories'))
    ? read(diskReport, 'categories')
    : Array.isArray(read(diskReport, 'categoryBreakdown'))
    ? read(diskReport, 'categoryBreakdown')
    : [];
  const topFolders: any[] = Array.isArray(read(diskReport, 'topFolders')) ? read(diskReport, 'topFolders') : [];
  const largeFiles: any[] = Array.isArray(read(diskReport, 'largeFiles')) ? read(diskReport, 'largeFiles') : [];
  const emptyFolders: any[] = Array.isArray(read(diskReport, 'emptyFolders')) ? read(diskReport, 'emptyFolders') : [];

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Top Banner */}
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 p-5 rounded-xl bg-[#0f121b] border border-slate-800">
        <div>
          <div className="flex items-center gap-2 text-[11px] uppercase tracking-wider text-purple-400 font-semibold">
            <Trash2 className="w-3.5 h-3.5" /> {t.debloat.subtitle}
          </div>
          <h1 className="text-xl font-bold text-white mt-0.5">{t.debloat.title}</h1>
          <p className="text-xs text-slate-400 mt-1 max-w-xl leading-relaxed">
            Remova arquivos temporários e caches acumulados com leitura real em disco.
          </p>
        </div>

        {activeSubTab === 'system' && (
          <div className="flex items-center gap-4">
            <div className="text-right hidden sm:block">
              <span className="text-slate-500 block text-[10px] uppercase tracking-wider">{t.debloat.estimatedSpaceLabel}</span>
              <span className="text-lg font-bold font-mono tabular-nums text-purple-300">{formatBytes(selectedBytes)}</span>
            </div>

            <button
              onClick={handleStartCleanRequest}
              disabled={isCleaning || isScanning || !scan || selectedBytes === 0}
              className="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-purple-600 hover:bg-purple-500 text-white font-semibold text-xs transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{isCleaning ? t.debloat.cleaningProgress : t.debloat.cleanButton}</span>
            </button>
          </div>
        )}
      </div>

      {/* Single Top Safety Notice (replaces per-item repetition) */}
      <div className="flex items-center gap-2.5 px-4 py-2.5 rounded-lg bg-emerald-500/5 border border-emerald-500/20 text-xs text-emerald-300/90">
        <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
        <span>
          Proteção ativa: arquivos essenciais do sistema, documentos pessoais, senhas, cookies e pastas pessoais de jogos nunca são tocados.
        </span>
      </div>

      {/* Sub-tabs Bar */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-800 pb-2">
        {subTabs.map((tab) => {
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

      {/* Disconnected / Info Notice */}
      {noticeMessage && (
        <div className="p-4 rounded-xl bg-[#24171a] border border-rose-500/50 flex items-center justify-between text-xs animate-scale-in">
          <div className="flex items-center gap-2.5 text-rose-300">
            <AlertCircle className="w-5 h-5 text-rose-400 shrink-0" />
            <span>{noticeMessage}</span>
          </div>
          <button
            onClick={() => setNoticeMessage(null)}
            className="text-slate-400 hover:text-white font-bold text-xs cursor-pointer ml-3"
          >
            {t.common.close}
          </button>
        </div>
      )}

      {/* Error Message */}
      {errorMessage && (
        <div className="p-4 rounded-xl bg-[#261316] border border-rose-500/60 flex items-center justify-between text-xs animate-scale-in">
          <div className="flex items-center gap-2.5 text-rose-300">
            <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0" />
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

      {/* Verified Clean Result */}
      {cleanedBytes !== null && (
        <div className={`p-4 rounded-xl bg-[#0f1626] border ${cleanWasPartial ? 'border-amber-500/50' : 'border-emerald-500/50'} flex items-center justify-between text-xs animate-scale-in`}>
          <div className="flex items-center gap-2">
            {cleanWasPartial
              ? <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
              : <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />}
            <div className={cleanWasPartial ? 'text-amber-200' : 'text-emerald-200'}>
              <span className="font-bold">{t.debloat.actualFreedLabel}: </span>
              <span className={`font-mono font-bold ${cleanWasPartial ? 'text-amber-300' : 'text-emerald-400'}`}>{formatBytes(cleanedBytes)}</span>
              {cleanWasPartial ? (
                <span className="ml-2">— resultado parcial; confira os detalhes acima</span>
              ) : cleanedBytes === 0 ? (
                <span className="text-slate-400 ml-2">({t.debloat.zeroBytesCleaned})</span>
              ) : (
                <span className="ml-2">— {t.debloat.cleanSuccess}</span>
              )}
            </div>
          </div>
          <button
            onClick={() => setCleanedBytes(null)}
            className="text-slate-400 hover:text-white font-bold text-xs cursor-pointer"
          >
            {t.common.close}
          </button>
        </div>
      )}

      {/* TAB 1: SYSTEM CLEANUP */}
      {activeSubTab === 'system' && (
        <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800 text-xs">
            <div className="flex items-center gap-3">
              <span className="font-semibold text-white">
                {t.debloat.itemsTitle}
              </span>
              <span className="text-slate-400 font-mono tabular-nums">
                {isScanning
                  ? 'Verificando...'
                  : scan
                  ? `Total disponível: ${formatBytes(categories.reduce((acc, c) => acc + c.estimatedBytes, 0))}`
                  : 'Agente desconectado'}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  setSelectedIds(
                    selectedIds.size === categories.length
                      ? new Set()
                      : new Set(categories.map((c) => c.id))
                  )
                }
                className="px-2.5 py-1.5 rounded-md text-slate-400 hover:text-white text-[11px] cursor-pointer transition-colors"
              >
                {selectedIds.size === categories.length ? 'Desmarcar tudo' : 'Selecionar tudo'}
              </button>
              <button
                onClick={() => void scanNow()}
                disabled={isScanning || isCleaning}
                className="px-3 py-1.5 rounded-md bg-[#161a27] hover:bg-[#1e2436] border border-slate-800 text-slate-200 disabled:opacity-50 cursor-pointer flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3 h-3 ${isScanning ? 'animate-spin' : ''}`} />
                <span>{isScanning ? 'Verificando...' : 'Reescanear'}</span>
              </button>
            </div>
          </div>

          <div className="divide-y divide-slate-800/70">
            {categories.map((c) => {
              const isSelected = selectedIds.has(c.id);
              const isExpanded = expandedIds.has(c.id);
              return (
                <div key={c.id} className="py-3 transition-colors">
                  <div
                    onClick={() => toggleSelect(c.id)}
                    className="flex items-center justify-between gap-4 cursor-pointer group hover:bg-[#131724] px-2.5 py-1.5 rounded-lg"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onClick={(event) => event.stopPropagation()}
                        onChange={() => toggleSelect(c.id)}
                        className="w-4 h-4 rounded text-purple-600 focus:ring-0 bg-[#0a0c13] border-slate-700 cursor-pointer shrink-0"
                      />
                      <span className="font-medium text-slate-100 text-xs group-hover:text-purple-300 transition-colors truncate">
                        {c.name}
                      </span>
                    </div>

                    <div className="flex items-center gap-2.5 shrink-0">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleExpand(c.id);
                        }}
                        className="px-2 py-1 rounded-md text-slate-400 hover:text-slate-200 hover:bg-[#1a1f30] text-[11px] flex items-center gap-1 cursor-pointer transition-colors"
                      >
                        <span>Detalhes</span>
                        {isExpanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleOpenPreview(c.id, c.name);
                        }}
                        className="px-2.5 py-1 rounded-md bg-[#161a27] hover:bg-[#1e2436] border border-slate-800 text-slate-300 text-[11px] flex items-center gap-1 cursor-pointer"
                        title="Pré-visualizar arquivos antes de excluir"
                      >
                        <Eye className="w-3 h-3" />
                        <span>Ver arquivos</span>
                      </button>
                      <div className="font-mono font-semibold tabular-nums text-slate-200 text-xs w-20 text-right">
                        {scan ? formatBytes(c.estimatedBytes) : '—'}
                      </div>
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="mt-1.5 ml-9 mr-2.5 px-3 py-2.5 rounded-lg bg-[#0b0e16] border border-slate-800/80 text-xs text-slate-400 leading-relaxed">
                      {c.description}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* TAB 2: EXTENDED CLEANER (Browsers, Apps, Games, Shader Caches, Crash Dumps) */}
      {activeSubTab === 'extended' && (
        <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800 text-xs">
            <span className="font-semibold text-white">
              Caches de Navegadores, Aplicativos e Jogos
            </span>
            <button
              onClick={() => void loadExtended()}
              disabled={isLoadingExtended}
              className="px-3 py-1.5 rounded-md bg-[#161a27] hover:bg-[#1e2436] border border-slate-800 text-slate-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoadingExtended ? 'animate-spin' : ''}`} />
              <span>{isLoadingExtended ? 'Analisando...' : 'Atualizar leitura'}</span>
            </button>
          </div>

          {extendedCategories.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400 bg-[#0a0c13] rounded-lg border border-slate-800">
              {isLoadingExtended ? 'Consultando caches reais no agente Windows...' : 'Conecte o agente Windows e clique em "Atualizar leitura".'}
            </div>
          ) : (
            <div className="divide-y divide-slate-800/70">
              {extendedCategories.map((cat) => {
                const key = String(read(cat, 'categoryKey') || '');
                const name = String(read(cat, 'namePt') || read(cat, 'displayName') || key);
                const group = String(read(cat, 'groupName') || read(cat, 'group') || '');
                const desc = String(read(cat, 'descriptionPt') || read(cat, 'description') || '');
                const bytes = Number(read(cat, 'estimatedBytes') || 0);
                const filesCount = Number(read(cat, 'candidateFilesCount') ?? read(cat, 'fileCount') ?? 0);
                const exists = Boolean(read(cat, 'isAvailableOnSystem') ?? read(cat, 'existsOnSystem'));
                const isExpanded = expandedIds.has(`ext-${key}`);

                return (
                  <div key={key} className="py-3">
                    <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-3 px-2.5 py-1 hover:bg-[#131724] rounded-lg">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-medium text-slate-100 text-xs">{name}</span>
                          {group && <span className="text-[11px] text-slate-500">· {group}</span>}
                          {!exists && <span className="text-[11px] text-slate-500">(ausente)</span>}
                        </div>
                      </div>

                      <div className="flex items-center gap-2.5 shrink-0">
                        {desc && (
                          <button
                            type="button"
                            onClick={() => toggleExpand(`ext-${key}`)}
                            className="px-2 py-1 rounded-md text-slate-400 hover:text-slate-200 hover:bg-[#1a1f30] text-[11px] flex items-center gap-1 cursor-pointer"
                          >
                            <span>Detalhes</span>
                            {isExpanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                          </button>
                        )}
                        <div className="text-right font-mono tabular-nums text-xs w-24">
                          <div className="font-semibold text-slate-200">{formatBytes(bytes)}</div>
                          <div className="text-[10px] text-slate-500">{filesCount} arq.</div>
                        </div>
                        <button
                          type="button"
                          disabled={!exists || filesCount === 0}
                          onClick={() => void handleOpenPreview(key, name)}
                          className="px-2.5 py-1.5 rounded-md bg-[#161a27] hover:bg-[#1e2436] border border-slate-800 text-slate-300 text-[11px] flex items-center gap-1 disabled:opacity-40 cursor-pointer"
                        >
                          <Eye className="w-3 h-3" />
                          <span>Ver</span>
                        </button>
                        <button
                          type="button"
                          disabled={!exists || filesCount === 0 || isCleaning}
                          onClick={() => setConfirmExtendedTarget({ mode: 'category', categoryKey: key, categoryName: name })}
                          className="px-3 py-1.5 rounded-md bg-purple-600 hover:bg-purple-500 text-white text-xs font-medium disabled:opacity-40 cursor-pointer"
                        >
                          Limpar
                        </button>
                      </div>
                    </div>

                    {isExpanded && desc && (
                      <div className="mt-1.5 mx-2.5 px-3 py-2.5 rounded-lg bg-[#0b0e16] border border-slate-800/80 text-xs text-slate-400 leading-relaxed">
                        {desc}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: DISK SPACE ANALYSIS */}
      {activeSubTab === 'disk' && (
        <div className="space-y-4">
          <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800 text-xs">
              <span className="font-bold text-white uppercase tracking-wider">Unidades Detectadas & Histórico de Espaço</span>
              <button onClick={() => void loadDiskOverview()} className="px-3 py-1.5 rounded-md bg-[#171b2a] border border-slate-700 text-slate-200 cursor-pointer">
                Atualizar discos
              </button>
            </div>

            {volumes.length === 0 ? (
              <div className="p-5 text-center text-xs text-slate-400 bg-[#0a0c13] rounded-lg border border-slate-800">
                Conecte o agente Windows para visualizar a capacidade total, usada e livre de todas as unidades.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {volumes.map((vol) => {
                  const root = String(read(vol, 'name') || read(vol, 'rootPath') || '');
                  const label = String(read(vol, 'volumeLabel') || 'Disco Local');
                  const totalGb = Number(read(vol, 'totalGb') || 0);
                  const usedGb = Number(read(vol, 'usedGb') || 0);
                  const freeGb = Number(read(vol, 'freeGb') || 0);
                  const pct = Number(read(vol, 'usagePercent') ?? read(vol, 'usedPercent') ?? 0);
                  return (
                    <div
                      key={root}
                      onClick={() => setSelectedRootPath(root)}
                      className={`p-3.5 rounded-lg bg-[#0a0c13] border cursor-pointer space-y-2 transition-colors ${
                        selectedRootPath === root ? 'border-purple-500/60' : 'border-slate-800 hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-bold text-white">{root} ({label})</span>
                        <span className="font-mono text-purple-300">{pct.toFixed(1)}%</span>
                      </div>
                      <div className="w-full bg-slate-800 h-2 rounded-full overflow-hidden">
                        <div className={`h-full ${pct > 85 ? 'bg-rose-500' : 'bg-purple-500'}`} style={{ width: `${Math.min(100, pct)}%` }} />
                      </div>
                      <div className="flex justify-between text-[11px] font-mono text-slate-400">
                        <span>Usado: {usedGb.toFixed(1)} GB</span>
                        <span>Livre: {freeGb.toFixed(1)} / {totalGb.toFixed(1)} GB</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-800/80 text-xs">
              <input
                value={selectedRootPath}
                onChange={(e) => setSelectedRootPath(e.target.value)}
                placeholder="Caminho para analisar (ex: C:\Users\SeuUsuario\Downloads)"
                className="flex-1 min-w-[220px] px-3 py-2 rounded-lg bg-[#0a0c13] border border-slate-800 text-slate-200 font-mono text-xs outline-none focus:border-purple-500"
              />
              <label className="flex items-center gap-1.5 text-slate-400">
                <span>Arquivo grande (MB):</span>
                <input
                  type="number"
                  min={10}
                  max={10240}
                  value={largeThresholdMb}
                  onChange={(e) => setLargeThresholdMb(Math.max(10, Number(e.target.value) || 100))}
                  className="w-20 px-2 py-1.5 rounded-lg bg-[#0a0c13] border border-slate-800 text-slate-200 font-mono"
                />
              </label>
              <button
                onClick={() => void handleAnalyzeDisk()}
                disabled={isAnalyzingDisk}
                className="px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white font-semibold cursor-pointer disabled:opacity-50"
              >
                {isAnalyzingDisk ? 'Analisando...' : 'Analisar Espaço'}
              </button>
            </div>
          </div>

          {diskReport && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Category Breakdown */}
              <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-3">
                <div className="flex items-center justify-between border-b border-slate-800 pb-2 text-xs">
                  <span className="font-bold text-white uppercase">Ocupação por Categoria</span>
                  <span className="font-mono text-slate-400">{formatBytes(Number(read(diskReport, 'totalScannedBytes') || 0))}</span>
                </div>
                <div className="space-y-2">
                  {categoryBreakdown.map((item, idx) => (
                    <div key={idx} className="p-2.5 rounded-lg bg-[#0a0c13] border border-slate-800/70 flex items-center justify-between text-xs">
                      <div>
                        <div className="font-semibold text-white">{String(read(item, 'category') || '')}</div>
                        <div className="text-[11px] text-slate-500 font-mono">{Number(read(item, 'fileCount') || 0)} arquivo(s)</div>
                      </div>
                      <span className="font-mono font-bold text-purple-300">{formatBytes(Number(read(item, 'totalBytes') || 0))}</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Top Folders */}
              <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-3">
                <div className="flex items-center justify-between border-b border-slate-800 pb-2 text-xs">
                  <span className="font-bold text-white uppercase">Maiores Pastas Encontradas</span>
                  <span className="font-mono text-slate-400">{topFolders.length} pastas</span>
                </div>
                <div className="space-y-2 max-h-80 overflow-y-auto">
                  {topFolders.map((folder, idx) => (
                    <div key={idx} className="p-2.5 rounded-lg bg-[#0a0c13] border border-slate-800/70 flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <div className="font-semibold text-white truncate">{String(read(folder, 'folderName') || read(folder, 'name') || '')}</div>
                        <div className="text-[10px] font-mono text-slate-500 truncate">{String(read(folder, 'folderPath') || read(folder, 'fullPath') || '')}</div>
                      </div>
                      <span className="font-mono font-bold text-cyan-300 shrink-0">{formatBytes(Number(read(folder, 'totalBytes') || 0))}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {diskHistory.length > 0 && (
            <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-3">
              <span className="text-xs font-bold text-white uppercase tracking-wider block">Histórico de Utilização de Armazenamento</span>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-xs font-mono">
                {diskHistory.slice(0, 9).map((h, idx) => (
                  <div key={idx} className="p-2.5 rounded-lg bg-[#0a0c13] border border-slate-800 flex justify-between">
                    <span className="text-slate-400">{String(read(h, 'driveName') || '')} · {String(read(h, 'recordedAtUtc') || read(h, 'timestampUtc') || '').slice(0, 10)}</span>
                    <span className="text-purple-300">{Number(read(h, 'usedGb') || 0).toFixed(1)} GB</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 4: DUPLICATES, LARGE FILES & EMPTY FOLDERS */}
      {activeSubTab === 'duplicates' && (
        <div className="space-y-4">
          {/* Duplicates Finder */}
          <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-2 border-b border-slate-800 text-xs">
              <div>
                <span className="font-bold text-white uppercase tracking-wider block">Localizador Seguro de Arquivos Duplicados (SHA-256)</span>
                <span className="text-slate-400">Compara tamanho exato + hash parcial + hash SHA-256 completo. Nenhuma cópia é excluída sem sua seleção explícita.</span>
              </div>
              <div className="flex items-center gap-2">
                <input
                  value={selectedRootPath}
                  onChange={(e) => setSelectedRootPath(e.target.value)}
                  placeholder="Pasta alvo (padrão: pasta do usuário)"
                  className="px-3 py-1.5 rounded-lg bg-[#0a0c13] border border-slate-800 text-slate-200 font-mono text-xs w-56 outline-none"
                />
                <input
                  type="number"
                  min={1}
                  max={4096}
                  value={duplicateMinMb}
                  onChange={(e) => setDuplicateMinMb(Math.max(1, Number(e.target.value) || 1))}
                  className="w-16 px-2 py-1.5 rounded-lg bg-[#0a0c13] border border-slate-800 text-slate-200 font-mono text-xs"
                  title="Tamanho mínimo em MB"
                />
                <button
                  onClick={() => void handleFindDuplicates()}
                  disabled={isFindingDuplicates}
                  className="px-3 py-1.5 rounded-lg bg-purple-600 hover:bg-purple-500 text-white font-semibold cursor-pointer disabled:opacity-50"
                >
                  {isFindingDuplicates ? 'Calculando hashes...' : 'Buscar Duplicados'}
                </button>
              </div>
            </div>

            {duplicateGroups.length > 0 && (
              <div className="space-y-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-400">{duplicateGroups.length} grupo(s) idêntico(s) encontrado(s)</span>
                  <button
                    disabled={selectedDuplicatePaths.size === 0 || isCleaning}
                    onClick={() => setConfirmExtendedTarget({ mode: 'files', files: Array.from(selectedDuplicatePaths), categoryName: 'Arquivos Duplicados Selecionados' })}
                    className="px-3 py-1.5 rounded-lg bg-rose-600/80 hover:bg-rose-500 text-white font-semibold disabled:opacity-40 cursor-pointer"
                  >
                    Excluir {selectedDuplicatePaths.size} cópia(s) selecionada(s)
                  </button>
                </div>
                {duplicateGroups.map((g, idx) => {
                  const rawFiles: any[] = Array.isArray(read(g, 'files')) ? read(g, 'files') : [];
                  const files: string[] = rawFiles.map((item) => typeof item === 'string' ? item : String(read(item, 'fullPath') || '')).filter(Boolean);
                  const fileSize = Number(read(g, 'fileSizeBytes') || 0);
                  const hash = String(read(g, 'sha256Hash') || read(g, 'sha256') || '');
                  return (
                    <div key={idx} className="p-3 rounded-lg bg-[#0a0c13] border border-slate-800 space-y-2 text-xs">
                      <div className="flex justify-between font-mono text-[11px] text-slate-400">
                        <span>SHA-256: {hash.slice(0, 20)}...</span>
                        <span className="text-purple-300 font-bold">{formatBytes(fileSize)} × {files.length} cópias</span>
                      </div>
                      <div className="space-y-1">
                        {files.map((fp, fIdx) => (
                          <label key={fp} className="flex items-center gap-2 text-slate-300 font-mono text-[11px] cursor-pointer">
                            <input
                              type="checkbox"
                              checked={selectedDuplicatePaths.has(fp)}
                              onChange={() => setSelectedDuplicatePaths((prev) => {
                                const next = new Set(prev);
                                if (next.has(fp)) next.delete(fp);
                                else next.add(fp);
                                return next;
                              })}
                              className="rounded bg-[#0f121b] border-slate-700"
                            />
                            <span className="truncate">{fp}</span>
                            {fIdx === 0 && <span className="text-[10px] px-1.5 rounded bg-emerald-500/15 text-emerald-300">Original sugerido</span>}
                          </label>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Large Files & Empty Folders from Disk Analysis */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-3">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2 text-xs">
                <span className="font-bold text-white uppercase">Arquivos Grandes (&ge; {largeThresholdMb} MB)</span>
                <span className="font-mono text-slate-400">{largeFiles.length} item(ns)</span>
              </div>
              {largeFiles.length === 0 ? (
                <p className="text-xs text-slate-500">Execute "Analisar Espaço" na aba Análise de Disco para listar arquivos grandes.</p>
              ) : (
                <div className="space-y-2 max-h-72 overflow-y-auto text-xs">
                  {largeFiles.map((f, idx) => (
                    <div key={idx} className="p-2.5 rounded-lg bg-[#0a0c13] border border-slate-800 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-semibold text-white truncate">{String(read(f, 'fileName') || read(f, 'name') || '')}</div>
                        <div className="text-[10px] font-mono text-slate-500 truncate">{String(read(f, 'fullPath') || '')}</div>
                      </div>
                      <span className="font-mono text-amber-300 font-bold shrink-0">{formatBytes(Number(read(f, 'sizeBytes') || 0))}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-3">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2 text-xs">
                <span className="font-bold text-white uppercase">Pastas Vazias Detectadas</span>
                <button
                  disabled={selectedEmptyFolders.size === 0}
                  onClick={() => setConfirmEmptyDelete(true)}
                  className="px-2.5 py-1 rounded bg-purple-600 hover:bg-purple-500 text-white text-[11px] font-semibold disabled:opacity-40 cursor-pointer"
                >
                  Remover {selectedEmptyFolders.size} selecionada(s)
                </button>
              </div>
              {emptyFolders.length === 0 ? (
                <p className="text-xs text-slate-500">Execute "Analisar Espaço" para identificar pastas vazias seguras para limpeza.</p>
              ) : (
                <div className="space-y-1.5 max-h-72 overflow-y-auto text-xs">
                  {emptyFolders.map((ef) => {
                    const fp = String(read(ef, 'fullPath') || '');
                    return (
                      <label key={fp} className="p-2 rounded-lg bg-[#0a0c13] border border-slate-800 flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={selectedEmptyFolders.has(fp)}
                          onChange={() => setSelectedEmptyFolders((prev) => {
                            const next = new Set(prev);
                            if (next.has(fp)) next.delete(fp);
                            else next.add(fp);
                            return next;
                          })}
                        />
                        <span className="font-mono text-[11px] text-slate-300 truncate">{fp}</span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: EXCLUSIONS & CLEANUP RECEIPTS */}
      {activeSubTab === 'exclusions' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-4">
            <div className="border-b border-slate-800 pb-2">
              <h3 className="text-xs font-bold text-white uppercase tracking-wider">Lista de Exclusões e Pastas Protegidas</h3>
              <p className="text-[11px] text-slate-400 mt-1">
                Documentos pessoais, fotos, área de trabalho, saves de jogos e arquivos de sistema já são protegidos nativamente. Adicione padrões extras abaixo.
              </p>
            </div>

            <div className="flex gap-2">
              <input
                value={newExclusionPattern}
                onChange={(e) => setNewExclusionPattern(e.target.value)}
                placeholder="Ex: *.log, C:\MinhaPastaProtegida, projeto_importante"
                className="flex-1 px-3 py-2 rounded-lg bg-[#0a0c13] border border-slate-800 text-xs font-mono text-white outline-none focus:border-purple-500"
              />
              <button
                onClick={() => void handleAddExclusion()}
                className="px-3 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Proteger</span>
              </button>
            </div>

            {isLoadingExclusions ? (
              <p className="text-xs text-slate-500">Carregando exclusões...</p>
            ) : exclusions.length === 0 ? (
              <p className="text-xs text-slate-500">Nenhuma regra personalizada adicionada ainda (proteções nativas de pastas pessoais e saves permanecem ativas).</p>
            ) : (
              <div className="space-y-2">
                {exclusions.map((pattern) => (
                  <div key={pattern} className="p-2.5 rounded-lg bg-[#0a0c13] border border-slate-800 flex items-center justify-between text-xs font-mono">
                    <span className="text-slate-200 truncate">{pattern}</span>
                    <button
                      onClick={() => void handleRemoveExclusion(pattern)}
                      className="text-rose-400 hover:text-rose-300 text-[11px] cursor-pointer ml-2"
                    >
                      Remover
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-2 text-xs">
              <h3 className="font-bold text-white uppercase tracking-wider">Relatório / Recibos de Limpezas</h3>
              <span className="font-mono text-slate-400">{receipts.length} registro(s)</span>
            </div>

            {receipts.length === 0 ? (
              <p className="text-xs text-slate-500">Nenhum recibo de limpeza registrado ainda nesta instalação.</p>
            ) : (
              <div className="space-y-2.5 max-h-96 overflow-y-auto">
                {receipts.map((rec, idx) => (
                  <div key={idx} className="p-3 rounded-lg bg-[#0a0c13] border border-slate-800 space-y-1 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-white">{String(read(rec, 'scopeDescription') || read(rec, 'categoryName') || '')}</span>
                      <span className="font-mono text-emerald-400 font-bold">{formatBytes(Number(read(rec, 'freedBytes') || 0))}</span>
                    </div>
                    <div className="text-[11px] font-mono text-slate-400">
                      {String(read(rec, 'executedAtUtc') || read(rec, 'timestampUtc') || '').replace('T', ' ').slice(0, 19)} · Status: {String(read(rec, 'status') || '')}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      Removidos: {Number(read(rec, 'deletedFilesCount') || 0)} · Bloqueados: {Number(read(rec, 'skippedLockedCount') || 0)} · Protegidos: {Number(read(rec, 'skippedExcludedCount') || 0)}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* File Preview Modal with Individual Selective Deletion */}
      {previewCategory && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in">
          <div className="w-full max-w-2xl bg-[#0f121b] border border-purple-500/40 rounded-xl p-6 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
              <div>
                <h3 className="font-bold text-base text-white">Pré-visualização: {previewCategory.name}</h3>
                <p className="text-xs text-slate-400">Revise e marque apenas os arquivos que deseja excluir individualmente.</p>
              </div>
              <button onClick={() => setPreviewCategory(null)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            {isLoadingPreview ? (
              <div className="py-8 text-center text-xs text-slate-400">Listando arquivos reais no agente Windows...</div>
            ) : previewFiles.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-400">Nenhum arquivo elegível encontrado nesta categoria.</div>
            ) : (
              <div className="max-h-80 overflow-y-auto space-y-1.5">
                {previewFiles.map((f, idx) => {
                  const fp = String(read(f, 'fullPath') || '');
                  const size = Number(read(f, 'sizeBytes') || 0);
                  const excluded = Boolean(read(f, 'isExcluded'));
                  const reason = String(read(f, 'exclusionReason') || '');
                  return (
                    <label key={fp || idx} className={`p-2 rounded-lg bg-[#0a0c13] border border-slate-800 flex items-center justify-between gap-2 text-xs ${excluded ? 'opacity-60' : 'cursor-pointer'}`}>
                      <div className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          disabled={excluded}
                          checked={!excluded && selectedPreviewPaths.has(fp)}
                          onChange={() => setSelectedPreviewPaths((prev) => {
                            const next = new Set(prev);
                            if (next.has(fp)) next.delete(fp);
                            else next.add(fp);
                            return next;
                          })}
                        />
                        <div className="min-w-0">
                          <div className="font-mono text-[11px] text-slate-200 truncate">{fp}</div>
                          {excluded && <div className="text-[10px] text-emerald-400">Protegido: {reason}</div>}
                        </div>
                      </div>
                      <span className="font-mono text-[11px] text-slate-400 shrink-0">{formatBytes(size)}</span>
                    </label>
                  );
                })}
              </div>
            )}

            <div className="flex justify-between items-center pt-2 border-t border-slate-800">
              <span className="text-xs font-mono text-slate-400">{selectedPreviewPaths.size} selecionado(s)</span>
              <div className="flex gap-2">
                <button onClick={() => setPreviewCategory(null)} className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold cursor-pointer">
                  Fechar
                </button>
                <button
                  disabled={selectedPreviewPaths.size === 0 || isCleaning}
                  onClick={() => setConfirmExtendedTarget({ mode: 'files', files: Array.from(selectedPreviewPaths), categoryName: previewCategory.name })}
                  className="px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold disabled:opacity-40 cursor-pointer"
                >
                  Excluir Selecionados
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Modal for Extended / Selective File Deletion */}
      {confirmExtendedTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in">
          <div className="w-full max-w-md bg-[#0f121b] border border-purple-500/40 rounded-xl p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-purple-400">
                <ShieldCheck className="w-5 h-5" />
                <h3 className="font-bold text-base text-white">Confirmar Exclusão Segura</h3>
              </div>
              <button onClick={() => setConfirmExtendedTarget(null)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              {confirmExtendedTarget.mode === 'category'
                ? `Deseja limpar os arquivos de cache da categoria "${confirmExtendedTarget.categoryName}"?`
                : `Deseja excluir permanentemente ${confirmExtendedTarget.files?.length || 0} arquivo(s) selecionado(s) de "${confirmExtendedTarget.categoryName}"?`}
            </p>
            <div className="p-3 rounded-lg bg-emerald-950/30 border border-emerald-500/30 text-emerald-300 text-xs flex items-start gap-2">
              <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
              <span>Arquivos em uso, links simbólicos, saves de jogos, pastas pessoais e itens da sua lista de exclusão são preservados automaticamente.</span>
            </div>
            <div className="flex justify-end gap-3 pt-2">
              <button onClick={() => setConfirmExtendedTarget(null)} className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold cursor-pointer">
                Cancelar
              </button>
              <button onClick={() => void handleExecuteExtendedConfirm()} className="px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold cursor-pointer">
                Confirmar e Limpar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Modal for Empty Folders */}
      {confirmEmptyDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in">
          <div className="w-full max-w-md bg-[#0f121b] border border-purple-500/40 rounded-xl p-6 shadow-2xl space-y-4">
            <h3 className="font-bold text-base text-white">Remover Pastas Vazias</h3>
            <p className="text-xs text-slate-300">
              Confirma a remoção de {selectedEmptyFolders.size} pasta(s) vazia(s)? Apenas diretórios realmente vazios e fora de áreas críticas do Windows serão removidos.
            </p>
            <div className="flex justify-end gap-3">
              <button onClick={() => setConfirmEmptyDelete(false)} className="px-4 py-2 rounded-lg bg-slate-800 text-slate-300 text-xs font-semibold cursor-pointer">Cancelar</button>
              <button onClick={() => void handleDeleteSelectedEmptyFolders()} className="px-4 py-2 rounded-lg bg-purple-600 text-white text-xs font-bold cursor-pointer">Confirmar</button>
            </div>
          </div>
        </div>
      )}

      {/* Existing Explicit Confirmation Modal (System Cleanup) */}
      {isConfirmModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in">
          <div className="w-full max-w-md bg-[#0f121b] border border-purple-500/40 rounded-xl p-6 shadow-2xl space-y-4 animate-scale-in">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2 text-purple-400">
                <ShieldCheck className="w-5 h-5 text-purple-400" />
                <h3 className="font-bold text-base text-white">{t.debloat.confirmModalTitle}</h3>
              </div>
              <button
                onClick={() => setIsConfirmModalOpen(false)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-xs text-slate-300 leading-relaxed">
              {t.debloat.confirmModalSubtitle}
            </p>

            <div className="p-3 rounded-lg bg-[#141829] border border-slate-800 text-xs space-y-2">
              <span className="text-slate-400 block font-semibold">Pastas que serão verificadas e purgadas:</span>
              <ul className="list-disc list-inside text-slate-300 space-y-1 text-[11px] font-mono">
                {Array.from(selectedIds).map((id) => {
                  const cat = categories.find((c) => c.id === id);
                  return <li key={id}>{cat?.name || id}</li>;
                })}
              </ul>
            </div>

            <div className="p-3 rounded-lg bg-emerald-950/30 border border-emerald-500/30 text-emerald-300 text-xs flex items-start gap-2">
              <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{t.debloat.confirmModalPersonalDataSafe}</span>
            </div>

            <div className="flex justify-end items-center gap-3 pt-2">
              <button
                onClick={() => setIsConfirmModalOpen(false)}
                className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold cursor-pointer transition-colors"
              >
                {t.debloat.confirmModalCancel}
              </button>
              <button
                onClick={handleExecuteClean}
                className="px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold cursor-pointer transition-colors shadow-lg shadow-purple-600/30 border border-purple-400/40"
              >
                {t.debloat.confirmModalConfirm}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

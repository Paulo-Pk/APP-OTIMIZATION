import React, { useEffect, useState, useCallback, useRef } from 'react';
import {
  DownloadCloud,
  ExternalLink,
  Download,
  ShieldCheck,
  Package,
  RefreshCw,
  Trash2,
  ArrowUpCircle,
  HardDriveDownload,
  Cloud,
  Upload,
  FileCode2,
  Plus,
  CheckCircle2,
  BookmarkPlus,
  BookmarkCheck,
  Play,
} from 'lucide-react';
import {
  curatedSoftware,
  officialWingetCatalog,
  resolveWingetIdForProgram,
} from '../../data/softwareHub';
import { useI18n } from '../../i18n';
import { nativeBridge } from '../../services/nativeBridge';
import { useUserProfile, CloudAppBackupItem } from '../../contexts/UserProfileContext';

type SoftwareSubTab = 'installed' | 'catalog' | 'backup' | 'updates';

const BACKUP_STORAGE_KEY = 'pc_control_post_format_backup_v1';

const read = (obj: any, key: string) => obj?.[key] ?? obj?.[key.charAt(0).toUpperCase() + key.slice(1)];

const officialBrandIcons: Record<string, string> = {
  'sw-discord': 'https://cdn.simpleicons.org/discord/5865F2',
  'sw-steam': 'https://cdn.simpleicons.org/steam/FFFFFF',
  'sw-epic': 'https://cdn.simpleicons.org/epicgames/FFFFFF',
  'sw-gog': 'https://cdn.simpleicons.org/gogdotcom/FFFFFF',
  'sw-ea': 'https://cdn.simpleicons.org/ea/FFFFFF',
  'sw-ubisoft': 'https://cdn.simpleicons.org/ubisoft/FFFFFF',
  'sw-xbox': 'https://cdn.simpleicons.org/xbox/107C10',
  'sw-operagx': 'https://cdn.simpleicons.org/operagx/FA1E4E',
  'sw-spotify': 'https://cdn.simpleicons.org/spotify/1DB954',
  'sw-whatsapp': 'https://cdn.simpleicons.org/whatsapp/25D366',
  'sw-telegram': 'https://cdn.simpleicons.org/telegram/26A5E4',
  'sw-brave': 'https://cdn.simpleicons.org/brave/FB542B',
  'sw-vscode': 'https://cdn.simpleicons.org/visualstudiocode/007ACC',
  'sw-git': 'https://cdn.simpleicons.org/git/F05032',
  'sw-python': 'https://cdn.simpleicons.org/python/3776AB',
  'sw-bitwarden': 'https://cdn.simpleicons.org/bitwarden/175DDC',
  'sw-battlenet': 'https://cdn.simpleicons.org/battledotnet/00AEFF',
};

export const SoftwareHubView: React.FC = () => {
  const { t } = useI18n();
  const {
    profile,
    openProfileModal,
    cloudAppBackups,
    saveAppBackupToCloud,
    deleteAppBackupFromCloud,
  } = useUserProfile();

  const [agentConnected, setAgentConnected] = useState(nativeBridge.getStatus().isConnected);
  const [activeSubTab, setActiveSubTab] = useState<SoftwareSubTab>(
    nativeBridge.getStatus().isConnected ? 'installed' : 'catalog'
  );
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('Todos');
  const [installingAppId, setInstallingAppId] = useState<string | null>(null);
  const [installStatus, setInstallStatus] = useState<string | null>(null);

  // Installed Programs state
  const [installedPrograms, setInstalledPrograms] = useState<any[]>([]);
  const [isLoadingInstalled, setIsLoadingInstalled] = useState(false);

  // Post-format Backup List state
  const [backupApps, setBackupApps] = useState<CloudAppBackupItem[]>(() => {
    try {
      const saved = localStorage.getItem(BACKUP_STORAGE_KEY);
      const parsed = saved ? JSON.parse(saved) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  const [manualAppName, setManualAppName] = useState('');
  const [manualWingetId, setManualWingetId] = useState('');
  const [cloudBackupTitle, setCloudBackupTitle] = useState('Meu PC Principal');
  const [isSavingCloud, setIsSavingCloud] = useState(false);
  const [isBatchReinstalling, setIsBatchReinstalling] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{ current: number; total: number; currentName: string } | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  // WinGet Upgrades state
  const [upgradeReport, setUpgradeReport] = useState<any | null>(null);
  const [isCheckingUpgrades, setIsCheckingUpgrades] = useState(false);
  const [selectedUpgradeIds, setSelectedUpgradeIds] = useState<Set<string>>(new Set());
  const [isUpgrading, setIsUpgrading] = useState(false);

  // Unified inline confirmation modal
  const [confirmModal, setConfirmModal] = useState<{
    mode: 'install' | 'uninstall' | 'upgrade-single' | 'upgrade-batch' | 'reinstall-backup';
    title: string;
    detail: string;
    payload: any;
  } | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(BACKUP_STORAGE_KEY, JSON.stringify(backupApps));
    } catch {
      // ignore storage quota errors
    }
  }, [backupApps]);

  useEffect(() => nativeBridge.subscribe((status) => setAgentConnected(status.isConnected)), []);

  const loadInstalledPrograms = useCallback(async () => {
    if (!nativeBridge.getStatus().isConnected) return;
    setIsLoadingInstalled(true);
    const res = await nativeBridge.listInstalledPrograms();
    setIsLoadingInstalled(false);
    if (res?.programs) setInstalledPrograms(res.programs);
  }, []);

  const loadWingetUpgrades = useCallback(async () => {
    if (!nativeBridge.getStatus().isConnected) return;
    setIsCheckingUpgrades(true);
    const res = await nativeBridge.checkWingetUpgrades();
    setIsCheckingUpgrades(false);
    if (res?.report) {
      setUpgradeReport(res.report);
      setSelectedUpgradeIds(new Set());
    }
  }, []);

  useEffect(() => {
    if (agentConnected && installedPrograms.length === 0) {
      void loadInstalledPrograms();
    }
  }, [agentConnected, installedPrograms.length, loadInstalledPrograms]);

  useEffect(() => {
    if (activeSubTab === 'updates' && !upgradeReport && agentConnected) {
      void loadWingetUpgrades();
    }
  }, [activeSubTab, upgradeReport, agentConnected, loadWingetUpgrades]);

  const isInBackup = useCallback(
    (name: string, wingetId?: string | null) =>
      backupApps.some(
        (item) =>
          (wingetId && item.wingetId && item.wingetId.toLowerCase() === wingetId.toLowerCase()) ||
          item.name.toLowerCase() === name.toLowerCase()
      ),
    [backupApps]
  );

  const toggleBackupApp = (item: CloudAppBackupItem) => {
    setBackupApps((prev) => {
      const exists = prev.some(
        (existing) =>
          (item.wingetId && existing.wingetId && existing.wingetId.toLowerCase() === item.wingetId.toLowerCase()) ||
          existing.name.toLowerCase() === item.name.toLowerCase()
      );
      if (exists) {
        return prev.filter(
          (existing) =>
            !(
              (item.wingetId && existing.wingetId && existing.wingetId.toLowerCase() === item.wingetId.toLowerCase()) ||
              existing.name.toLowerCase() === item.name.toLowerCase()
            )
        );
      }
      return [item, ...prev];
    });
  };

  const handleCaptureCompatibleInstalled = () => {
    const added: CloudAppBackupItem[] = [];
    for (const prog of installedPrograms) {
      const name = String(read(prog, 'displayName') || '').trim();
      const publisher = String(read(prog, 'publisher') || '').trim();
      if (!name) continue;
      const match = resolveWingetIdForProgram(name, publisher);
      if (match.wingetId) {
        added.push({
          name,
          wingetId: match.wingetId,
          publisher: publisher || match.category,
        });
      }
    }

    if (added.length === 0) {
      setInstallStatus('Nenhum aplicativo instalado com ID WinGet conhecido foi encontrado ainda. Você também pode adicionar apps pela aba Sugestões ou manualmente.');
      return;
    }

    setBackupApps((prev) => {
      const merged = [...prev];
      let count = 0;
      for (const item of added) {
        const exists = merged.some(
          (e) =>
            (item.wingetId && e.wingetId && e.wingetId.toLowerCase() === item.wingetId.toLowerCase()) ||
            e.name.toLowerCase() === item.name.toLowerCase()
        );
        if (!exists) {
          merged.push(item);
          count++;
        }
      }
      setInstallStatus(`${count} aplicativo(s) compatível(is) capturado(s) para sua lista de Backup Pós-Formatação.`);
      return merged;
    });
  };

  const handleAddManualBackupApp = (e: React.FormEvent) => {
    e.preventDefault();
    const name = manualAppName.trim();
    const wingetId = manualWingetId.trim();
    if (!name) return;
    toggleBackupApp({
      name,
      wingetId: wingetId || '',
      publisher: 'Manual',
    });
    setManualAppName('');
    setManualWingetId('');
    setInstallStatus(`${name} adicionado à lista de Backup Pós-Formatação.`);
  };

  const handleDownloadOneClickBat = () => {
    const wingetItems = backupApps.filter((a) => a.wingetId && a.wingetId.trim().length > 0);
    if (wingetItems.length === 0) {
      setInstallStatus('Adicione ao menos um aplicativo com ID WinGet na lista antes de gerar o script .BAT.');
      return;
    }

    const lines = [
      '@echo off',
      'chcp 65001 >nul',
      'title PC Control Ultimate - Reinstalador 1-Clique Pos-Formatacao',
      'echo ================================================================',
      'echo   PC CONTROL ULTIMATE - REINSTALACAO RAPIDA POS-FORMATACAO',
      `echo   Total de aplicativos no pacote: ${wingetItems.length}`,
      'echo ================================================================',
      'echo.',
      'where winget >nul 2>&1',
      'if errorlevel 1 (',
      '  echo [ERRO] WinGet nao encontrado. Atualize o "Instalador de Aplicativo" na Microsoft Store.',
      '  pause',
      '  exit /b 1',
      ')',
      ...wingetItems.flatMap((app, idx) => [
        `echo [${idx + 1}/${wingetItems.length}] Instalando ${app.name.replace(/[&|<>^%"]/g, '')} (${app.wingetId})...`,
        `winget install --id "${app.wingetId}" --exact --accept-package-agreements --accept-source-agreements --silent`,
        'echo.',
      ]),
      'echo ================================================================',
      'echo   INSTALACAO CONCLUIDA! Pressione qualquer tecla para fechar.',
      'echo ================================================================',
      'pause',
    ];

    const blob = new Blob([lines.join('\r\n')], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'REINSTALAR_MEUS_APPS.bat';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setInstallStatus(`Script REINSTALAR_MEUS_APPS.bat baixado com ${wingetItems.length} aplicativo(s). Após formatar o PC, basta dar dois cliques no arquivo!`);
  };

  const handleExportBackupJson = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      app: 'PC Control Ultimate — Backup Pós-Formatação',
      apps: backupApps,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pc-control-meus-apps-${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setInstallStatus('Arquivo JSON de backup dos seus aplicativos exportado com sucesso.');
  };

  const handleImportBackupJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}'));
        const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.apps) ? parsed.apps : [];
        const sanitized: CloudAppBackupItem[] = list
          .filter((item: any) => item && typeof item.name === 'string' && item.name.trim())
          .map((item: any) => ({
            name: String(item.name).trim(),
            wingetId: item.wingetId ? String(item.wingetId).trim() : '',
            publisher: item.publisher ? String(item.publisher).trim() : (item.category ? String(item.category).trim() : 'Importado'),
          }));
        if (sanitized.length === 0) {
          setInstallStatus('O arquivo JSON selecionado não contém aplicativos válidos.');
          return;
        }
        setBackupApps(sanitized);
        setInstallStatus(`${sanitized.length} aplicativo(s) importado(s) para sua lista de reinstalação.`);
      } catch {
        setInstallStatus('Não foi possível ler o arquivo JSON selecionado.');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleSaveBackupToGoogleCloud = async () => {
    if (!profile.isGoogleAuthenticated) {
      openProfileModal();
      return;
    }
    if (backupApps.length === 0) {
      setInstallStatus('Adicione aplicativos à sua lista antes de salvar na nuvem Google.');
      return;
    }
    setIsSavingCloud(true);
    const res = await saveAppBackupToCloud(cloudBackupTitle, backupApps);
    setIsSavingCloud(false);
    setInstallStatus(
      res.success
        ? `Lista "${cloudBackupTitle}" salva na sua Conta Google (${backupApps.length} apps). Após formatar, basta entrar na conta e clicar em Carregar Lista.`
        : (res.error || 'Falha ao salvar backup na nuvem Google.')
    );
  };

  const handleConfirmExecute = async () => {
    if (!confirmModal) return;
    const target = confirmModal;
    setConfirmModal(null);

    if (target.mode === 'install') {
      const app = target.payload;
      const packageId = officialWingetCatalog[app.id];
      if (!packageId) return;
      setInstallingAppId(app.id);
      setInstallStatus(`Preparando a instalação de ${app.name}...`);
      try {
        const result = await nativeBridge.installVerifiedSoftware(packageId, true);
        if (!result) {
          setInstallStatus('Agente Windows desconectado. Use o botão de download oficial para instalar este aplicativo.');
        } else if (result.success) {
          setInstallStatus(`${app.name} foi instalado com sucesso pelo WinGet.`);
          void loadInstalledPrograms();
        } else {
          const detail = result.message || result.error || result.status || 'O WinGet não concluiu a instalação.';
          setInstallStatus(`Não foi possível instalar ${app.name}: ${detail}`);
        }
      } catch (error) {
        setInstallStatus(error instanceof Error ? error.message : `Falha ao instalar ${app.name}.`);
      } finally {
        setInstallingAppId(null);
      }
      return;
    }

    if (target.mode === 'uninstall') {
      setInstallStatus(`Iniciando desinstalador oficial de ${target.title}...`);
      const res = await nativeBridge.uninstallInstalledProgram(String(target.payload), true);
      setInstallStatus(res.ok ? (read(res.data, 'message') || `Desinstalador de ${target.title} iniciado.`) : (res.error || 'Falha ao iniciar desinstalador.'));
      return;
    }

    if (target.mode === 'reinstall-backup') {
      const items: CloudAppBackupItem[] = Array.isArray(target.payload) ? target.payload : [];
      setIsBatchReinstalling(true);
      let okCount = 0;
      const fails: string[] = [];

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (!item.wingetId) continue;
        setBatchProgress({ current: i + 1, total: items.length, currentName: item.name });
        const res = await nativeBridge.installVerifiedSoftware(item.wingetId, true);
        if (res?.success) okCount++;
        else fails.push(`${item.name}: ${res?.error || res?.message || 'falha'}`);
      }

      setBatchProgress(null);
      setIsBatchReinstalling(false);
      setInstallStatus(
        fails.length === 0
          ? `Reinstalação em lote concluída! ${okCount} aplicativo(s) instalado(s) com sucesso via WinGet.`
          : `Reinstalação finalizada: ${okCount} instalado(s), ${fails.length} com aviso (${fails.slice(0, 3).join(' | ')}).`
      );
      void loadInstalledPrograms();
      return;
    }

    if (target.mode === 'upgrade-single') {
      setIsUpgrading(true);
      setInstallStatus(`Atualizando ${target.title} via WinGet...`);
      const res = await nativeBridge.upgradeWingetPackage(String(target.payload), true);
      setIsUpgrading(false);
      setInstallStatus(res.ok ? (read(res.data, 'message') || `${target.title} atualizado com sucesso.`) : (res.error || 'Falha na atualização.'));
      await loadWingetUpgrades();
      return;
    }

    if (target.mode === 'upgrade-batch') {
      const ids: string[] = Array.isArray(target.payload) ? target.payload : [];
      setIsUpgrading(true);
      let okCount = 0;
      const fails: string[] = [];
      for (const pkgId of ids) {
        setInstallStatus(`Atualizando pacote ${pkgId} via WinGet...`);
        const res = await nativeBridge.upgradeWingetPackage(pkgId, true);
        if (res.ok) okCount++;
        else fails.push(`${pkgId}: ${res.error || 'falha'}`);
      }
      setIsUpgrading(false);
      setInstallStatus(fails.length === 0
        ? `Atualização em lote concluída: ${okCount} pacote(s) atualizado(s).`
        : `${okCount} pacote(s) atualizado(s); falhas: ${fails.slice(0, 3).join(' | ')}`);
      await loadWingetUpgrades();
    }
  };

  const categories = ['Todos', ...Array.from(new Set(curatedSoftware.map((a) => a.category)))];
  const filteredSoftware = curatedSoftware.filter((app) => {
    const matchesCat = selectedCategory === 'Todos' || app.category === selectedCategory;
    const matchesQuery = (app.name + ' ' + app.category + ' ' + app.description).toLowerCase().includes(search.toLowerCase());
    return matchesCat && matchesQuery;
  });

  const filteredInstalled = installedPrograms.filter((p) => {
    const q = search.toLowerCase();
    return String(read(p, 'displayName') || '').toLowerCase().includes(q) || String(read(p, 'publisher') || '').toLowerCase().includes(q);
  });

  const upgradeItems: any[] = Array.isArray(read(upgradeReport, 'upgrades')) ? read(upgradeReport, 'upgrades') : [];
  const wingetReadyBackupItems = backupApps.filter((a) => Boolean(a.wingetId));

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Top Banner */}
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 p-5 rounded-xl bg-gradient-to-r from-[#121522] via-[#161a29] to-[#0f111a] border border-purple-900/30">
        <div>
          <div className="flex items-center gap-2 text-xs uppercase tracking-wider text-purple-400 font-bold">
            <DownloadCloud className="w-4 h-4" /> {t.softwareHub.subtitle}
          </div>
          <h1 className="text-xl font-black text-white mt-0.5">{t.softwareHub.title}</h1>
          <p className="text-xs text-slate-400 mt-1 max-w-2xl leading-relaxed">
            Gerencie todos os programas instalados no Windows, descubra aplicativos essenciais recomendados e salve sua lista completa para reinstalar tudo com 1 clique após formatar o PC.
          </p>
        </div>

        <div className="flex items-center gap-2 text-xs text-purple-300 bg-[#141829] px-3.5 py-1.5 rounded-lg border border-purple-500/30 font-semibold shrink-0">
          <ShieldCheck className="w-4 h-4 text-purple-400" />
          <span>{t.softwareHub.verifiedNotice}</span>
        </div>
      </div>

      {/* Sub-tabs Bar */}
      <div className="flex flex-wrap items-center gap-2 p-3 rounded-xl bg-[#0f121b] border border-slate-800">
        {[
          { id: 'installed' as const, label: `Aplicativos Instalados (${installedPrograms.length})`, icon: Package },
          { id: 'catalog' as const, label: `Sugestões Recomendadas (${curatedSoftware.length})`, icon: DownloadCloud },
          { id: 'backup' as const, label: `Backup Pós-Formatação (${backupApps.length})`, icon: HardDriveDownload },
          { id: 'updates' as const, label: 'Atualizações (WinGet)', icon: ArrowUpCircle },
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

      {installStatus && (
        <div role="status" className="rounded-lg border border-purple-500/30 bg-purple-500/10 px-4 py-3 text-xs text-purple-100 flex justify-between items-center gap-3">
          <span>{installStatus}</span>
          <button onClick={() => setInstallStatus(null)} className="text-slate-400 hover:text-white cursor-pointer shrink-0">Fechar</button>
        </div>
      )}

      {batchProgress && (
        <div className="p-4 rounded-xl bg-[#141829] border border-purple-500/50 space-y-2 text-xs">
          <div className="flex items-center justify-between text-purple-200 font-semibold">
            <span>Reinstalando {batchProgress.currentName} ({batchProgress.current}/{batchProgress.total})...</span>
            <span className="font-mono">{Math.round((batchProgress.current / batchProgress.total) * 100)}%</span>
          </div>
          <div className="w-full h-2 rounded-full bg-slate-900 overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-purple-500 to-cyan-400 transition-all"
              style={{ width: `${(batchProgress.current / batchProgress.total) * 100}%` }}
            />
          </div>
        </div>
      )}

      {/* TAB 1: INSTALLED PROGRAMS */}
      {activeSubTab === 'installed' && (
        <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800 text-xs">
            <div>
              <span className="font-bold text-white uppercase tracking-wider block">
                Todos os Aplicativos Instalados no Windows ({installedPrograms.length})
              </span>
              <span className="text-slate-400">
                Inventário completo lido do Registro. Marque seus favoritos para salvar na lista de Backup Pós-Formatação.
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar programa ou fabricante..."
                className="px-3 py-1.5 rounded-lg bg-[#0a0c13] border border-slate-800 text-white text-xs outline-none focus:border-purple-500"
              />
              {installedPrograms.length > 0 && (
                <button
                  type="button"
                  onClick={handleCaptureCompatibleInstalled}
                  className="px-3 py-1.5 rounded-lg bg-purple-600/20 hover:bg-purple-600/35 border border-purple-500/40 text-purple-200 font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <HardDriveDownload className="w-3.5 h-3.5" />
                  <span>Salvar Compatíveis no Backup</span>
                </button>
              )}
              <button
                onClick={() => void loadInstalledPrograms()}
                disabled={isLoadingInstalled}
                className="px-3 py-1.5 rounded-lg bg-[#171b2a] border border-slate-700 text-slate-200 flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isLoadingInstalled ? 'animate-spin' : ''}`} />
                <span>Atualizar</span>
              </button>
            </div>
          </div>

          {filteredInstalled.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400 bg-[#0a0c13] rounded-lg border border-slate-800 space-y-2">
              <p>
                {agentConnected
                  ? (isLoadingInstalled ? 'Lendo aplicativos instalados no Windows...' : 'Nenhum aplicativo corresponde ao filtro informado.')
                  : 'Conecte o aplicativo Windows instalado para listar automaticamente todos os programas instalados na sua máquina.'}
              </p>
              {!agentConnected && (
                <button
                  type="button"
                  onClick={() => setActiveSubTab('catalog')}
                  className="px-3.5 py-1.5 rounded-lg bg-purple-600 hover:bg-purple-500 text-white font-semibold cursor-pointer"
                >
                  Explorar Sugestões Recomendadas
                </button>
              )}
            </div>
          ) : (
            <div className="divide-y divide-slate-800/80 max-h-[540px] overflow-y-auto pr-1">
              {filteredInstalled.map((prog) => {
                const id = String(read(prog, 'programId') || '');
                const name = String(read(prog, 'displayName') || '');
                const version = String(read(prog, 'displayVersion') || 'N/D');
                const publisher = String(read(prog, 'publisher') || 'Não informado');
                const sizeMb = Number(read(prog, 'estimatedSizeMb') || 0);
                const canUninstall = Boolean(read(prog, 'hasUninstallCommand') ?? read(prog, 'canUninstall'));
                const wingetMatch = resolveWingetIdForProgram(name, publisher);
                const savedInBackup = isInBackup(name, wingetMatch.wingetId);

                return (
                  <div key={id} className="py-3 flex flex-col md:flex-row items-start md:items-center justify-between gap-3 text-xs">
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold text-white text-sm">{name}</span>
                        {wingetMatch.wingetId && (
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                            WinGet: {wingetMatch.wingetId}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-400 font-mono">
                        Versão: {version} · Fabricante: {publisher}{sizeMb > 0 ? ` · ~${sizeMb.toFixed(1)} MB` : ''}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          toggleBackupApp({
                            name,
                            wingetId: wingetMatch.wingetId || '',
                            publisher: publisher || wingetMatch.category,
                          })
                        }
                        className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors ${
                          savedInBackup
                            ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                            : 'bg-[#141827] hover:bg-[#1d2338] border-slate-700 text-slate-300'
                        }`}
                      >
                        {savedInBackup ? <BookmarkCheck className="w-3.5 h-3.5" /> : <BookmarkPlus className="w-3.5 h-3.5" />}
                        <span>{savedInBackup ? 'No Backup' : 'Salvar no Backup'}</span>
                      </button>

                      <button
                        disabled={!canUninstall}
                        onClick={() => setConfirmModal({
                          mode: 'uninstall',
                          title: name,
                          detail: `O desinstalador oficial registrado pelo Windows para "${name}" será aberto. Você poderá confirmar ou cancelar na janela do instalador.`,
                          payload: id,
                        })}
                        className="px-3 py-1.5 rounded-lg bg-[#181c2d] hover:bg-rose-600/80 border border-slate-700 text-slate-200 text-xs flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Desinstalar</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: CURATED RECOMMENDED SOFTWARE */}
      {activeSubTab === 'catalog' && (
        <>
          <div className="space-y-3 p-3.5 rounded-xl bg-[#0f121b] border border-slate-800">
            <div className="flex items-center gap-3">
              <DownloadCloud className="w-4 h-4 text-purple-400 shrink-0" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar aplicativo recomendado ou categoria..."
                className="w-full bg-transparent text-sm text-white outline-none placeholder:text-slate-500"
              />
              <span className="text-[11px] text-slate-500 whitespace-nowrap">{filteredSoftware.length} aplicativos</span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-slate-800/80">
              {categories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSelectedCategory(cat)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer transition-colors ${
                    selectedCategory === cat
                      ? 'bg-purple-600 text-white border border-purple-400/40'
                      : 'bg-[#151926] text-slate-400 hover:text-white border border-slate-800'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {filteredSoftware.map((app) => {
              const wingetId = officialWingetCatalog[app.id] || null;
              const savedInBackup = isInBackup(app.name, wingetId);
              return (
                <div
                  key={app.id}
                  className="p-3.5 rounded-xl bg-[#0f121b] border border-slate-800 hover:border-purple-500/40 transition-all flex flex-col justify-between space-y-2.5"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-bold text-purple-400 uppercase tracking-wider">{app.category}</span>
                      <button
                        type="button"
                        onClick={() =>
                          toggleBackupApp({
                            name: app.name,
                            wingetId: wingetId || '',
                            publisher: app.category,
                          })
                        }
                        className={`px-2 py-0.5 rounded text-[10px] font-semibold flex items-center gap-1 cursor-pointer border ${
                          savedInBackup
                            ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                            : 'bg-[#141827] hover:bg-[#1c2238] border-slate-700 text-slate-300'
                        }`}
                      >
                        {savedInBackup ? <BookmarkCheck className="w-3 h-3" /> : <BookmarkPlus className="w-3 h-3" />}
                        <span>{savedInBackup ? 'No Backup' : '+ Backup'}</span>
                      </button>
                    </div>

                    <div className="flex items-center gap-3">
                      <img
                        src={officialBrandIcons[app.id] || ('https://www.google.com/s2/favicons?domain=' + new URL(app.officialSite).hostname + '&sz=64')}
                        alt={'Ícone do ' + app.name}
                        className="w-9 h-9 rounded-lg bg-[#171C2A] border border-slate-700/70 p-1.5 object-contain"
                        loading="lazy"
                      />
                      <div className="min-w-0">
                        <h3 className="font-bold text-sm text-white truncate">{app.name}</h3>
                        {wingetId && <div className="text-[10px] font-mono text-slate-500 truncate">{wingetId}</div>}
                      </div>
                    </div>

                    <p className="text-xs text-slate-400 leading-relaxed line-clamp-2">{app.description}</p>
                  </div>

                  <div className="flex items-center justify-between pt-2 border-t border-slate-800/60">
                    <a href={app.officialSite} target="_blank" rel="noopener noreferrer" className="text-xs text-slate-400 hover:text-white flex items-center gap-1 transition-colors">
                      <span>{t.softwareHub.officialSite}</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>

                    {wingetId && agentConnected ? (
                      <button
                        type="button"
                        onClick={() => setConfirmModal({
                          mode: 'install',
                          title: app.name,
                          detail: `Deseja instalar ${app.name} (${wingetId}) pelo catálogo oficial do Windows Package Manager (WinGet)?`,
                          payload: app,
                        })}
                        disabled={installingAppId !== null}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer transition-all border border-purple-400/30"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>{installingAppId === app.id ? 'Instalando...' : 'Instalar'}</span>
                      </button>
                    ) : (
                      <a href={app.installerUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white text-xs font-semibold cursor-pointer transition-all border border-purple-400/30">
                        <Download className="w-3.5 h-3.5" />
                        <span>{t.softwareHub.officialDownload}</span>
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* TAB 3: POST-FORMAT BACKUP & 1-CLICK REINSTALL */}
      {activeSubTab === 'backup' && (
        <div className="space-y-4">
          {/* Action Toolbar */}
          <div className="p-5 rounded-xl bg-[#0f121b] border border-purple-500/30 space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-800 pb-3">
              <div>
                <h2 className="text-sm font-bold text-white uppercase tracking-wider flex items-center gap-2">
                  <HardDriveDownload className="w-4 h-4 text-purple-400" />
                  <span>Lista de Backup Pós-Formatação ({backupApps.length} apps)</span>
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Salve todos os programas que você usa em arquivo JSON, em script 1-clique WinGet (.BAT) e na sua Conta Google para reinstalar tudo em minutos após formatar o PC.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {installedPrograms.length > 0 && (
                  <button
                    type="button"
                    onClick={handleCaptureCompatibleInstalled}
                    className="px-3 py-2 rounded-lg bg-[#171b2a] hover:bg-[#20263b] border border-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Package className="w-3.5 h-3.5 text-purple-400" />
                    <span>Capturar Instalados</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleDownloadOneClickBat}
                  disabled={wingetReadyBackupItems.length === 0}
                  className="px-3.5 py-2 rounded-lg bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-40 shadow-md shadow-purple-600/20"
                >
                  <FileCode2 className="w-3.5 h-3.5" />
                  <span>Baixar Script 1-Clique (.BAT)</span>
                </button>

                <button
                  type="button"
                  onClick={handleExportBackupJson}
                  disabled={backupApps.length === 0}
                  className="px-3 py-2 rounded-lg bg-[#171b2a] hover:bg-[#20263b] border border-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                >
                  <Download className="w-3.5 h-3.5 text-cyan-400" />
                  <span>Exportar JSON</span>
                </button>

                <button
                  type="button"
                  onClick={() => importInputRef.current?.click()}
                  className="px-3 py-2 rounded-lg bg-[#171b2a] hover:bg-[#20263b] border border-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Importar JSON</span>
                </button>
                <input
                  ref={importInputRef}
                  type="file"
                  accept=".json,application/json"
                  onChange={handleImportBackupJson}
                  className="hidden"
                />

                {agentConnected && wingetReadyBackupItems.length > 0 && (
                  <button
                    type="button"
                    disabled={isBatchReinstalling}
                    onClick={() =>
                      setConfirmModal({
                        mode: 'reinstall-backup',
                        title: `Reinstalar ${wingetReadyBackupItems.length} aplicativo(s)`,
                        detail: `O WinGet instalará sequencialmente os ${wingetReadyBackupItems.length} aplicativos da sua lista com ID WinGet válido. Deseja iniciar agora?`,
                        payload: wingetReadyBackupItems,
                      })
                    }
                    className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    <span>Reinstalar Tudo Agora ({wingetReadyBackupItems.length})</span>
                  </button>
                )}
              </div>
            </div>

            {/* Add Manual WinGet App Form */}
            <form onSubmit={handleAddManualBackupApp} className="grid grid-cols-1 md:grid-cols-[1fr_1fr_auto] gap-2 text-xs">
              <input
                type="text"
                value={manualAppName}
                onChange={(e) => setManualAppName(e.target.value)}
                placeholder="Nome do app (ex: Discord, OBS Studio, Spotify...)"
                className="px-3 py-2 rounded-lg bg-[#0a0c13] border border-slate-800 text-white outline-none focus:border-purple-500"
              />
              <input
                type="text"
                value={manualWingetId}
                onChange={(e) => setManualWingetId(e.target.value)}
                placeholder="ID WinGet (ex: Discord.Discord — opcional)"
                className="px-3 py-2 rounded-lg bg-[#0a0c13] border border-slate-800 text-white font-mono outline-none focus:border-purple-500"
              />
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-[#1a2033] hover:bg-[#232b45] border border-purple-500/40 text-purple-200 font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Adicionar</span>
              </button>
            </form>

            {/* Working List */}
            {backupApps.length === 0 ? (
              <div className="p-6 rounded-lg bg-[#0a0c13] border border-slate-800 text-center text-xs text-slate-400 space-y-2">
                <p>Sua lista de Backup Pós-Formatação ainda está vazia.</p>
                <p className="text-[11px] text-slate-500">
                  Marque aplicativos nas abas <strong className="text-slate-300">Aplicativos Instalados</strong> ou <strong className="text-slate-300">Sugestões Recomendadas</strong>, ou clique em <strong className="text-purple-300">Capturar Instalados</strong>.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-800/80 max-h-72 overflow-y-auto pr-1">
                {backupApps.map((app, idx) => (
                  <div key={`${app.name}-${idx}`} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <div className="font-bold text-white truncate">{app.name}</div>
                      <div className="text-[11px] font-mono text-slate-400">
                        {app.wingetId ? (
                          <span className="text-emerald-400">WinGet: {app.wingetId}</span>
                        ) : (
                          <span className="text-amber-300">Sem ID WinGet (apenas registro no backup JSON/Nuvem)</span>
                        )}
                        {app.publisher ? ` · ${app.publisher}` : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => toggleBackupApp(app)}
                      className="p-1.5 rounded-lg bg-[#171b2a] hover:bg-rose-600/80 border border-slate-700 text-slate-300 hover:text-white cursor-pointer shrink-0"
                      title="Remover da lista de backup"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Google Cloud Backup Card */}
          <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <Cloud className="w-4 h-4 text-cyan-400" />
                  <span>Sincronização na Nuvem Google</span>
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Guarde sua lista de programas vinculada à sua Conta Google. Depois de formatar o PC, faça login e restaure tudo em 1 clique.
                </p>
              </div>

              {!profile.isGoogleAuthenticated ? (
                <button
                  type="button"
                  onClick={openProfileModal}
                  className="px-4 py-2 rounded-lg bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white text-xs font-bold cursor-pointer shrink-0"
                >
                  Entrar com Conta Google
                </button>
              ) : (
                <div className="flex items-center gap-2 text-xs text-emerald-300 font-semibold">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  <span>Conectado: {profile.email || profile.displayName}</span>
                </div>
              )}
            </div>

            {profile.isGoogleAuthenticated && (
              <>
                <div className="flex flex-col sm:flex-row gap-2 text-xs">
                  <input
                    type="text"
                    value={cloudBackupTitle}
                    onChange={(e) => setCloudBackupTitle(e.target.value)}
                    placeholder="Nome do perfil de backup (ex: PC Gamer Casa)"
                    className="flex-1 px-3 py-2 rounded-lg bg-[#0a0c13] border border-slate-800 text-white outline-none focus:border-purple-500"
                  />
                  <button
                    type="button"
                    disabled={isSavingCloud || backupApps.length === 0}
                    onClick={() => void handleSaveBackupToGoogleCloud()}
                    className="px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white font-bold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40"
                  >
                    <Cloud className="w-3.5 h-3.5" />
                    <span>{isSavingCloud ? 'Salvando...' : 'Salvar Lista na Nuvem Google'}</span>
                  </button>
                </div>

                {cloudAppBackups.length === 0 ? (
                  <p className="text-xs text-slate-500">Nenhum backup salvo na sua Conta Google ainda.</p>
                ) : (
                  <div className="space-y-2">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                      Backups Salvos na sua Conta Google ({cloudAppBackups.length})
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {cloudAppBackups.map((backup) => (
                        <div key={backup.id} className="p-3.5 rounded-lg bg-[#0a0c13] border border-slate-800 flex items-center justify-between gap-3 text-xs">
                          <div className="min-w-0">
                            <div className="font-bold text-white truncate">{backup.name}</div>
                            <div className="text-[11px] text-slate-400 font-mono">
                              {backup.appCount} app(s){backup.updatedAt ? ` · ${new Date(backup.updatedAt).toLocaleDateString('pt-BR')}` : ''}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                setBackupApps(backup.apps);
                                setInstallStatus(`Backup "${backup.name}" (${backup.appCount} apps) carregado da nuvem Google!`);
                              }}
                              className="px-2.5 py-1.5 rounded bg-purple-600/20 hover:bg-purple-600/40 border border-purple-500/40 text-purple-200 font-semibold cursor-pointer"
                            >
                              Carregar Lista
                            </button>
                            <button
                              type="button"
                              onClick={() => void deleteAppBackupFromCloud(backup.id)}
                              className="p-1.5 rounded bg-[#171b2a] hover:bg-rose-600/80 border border-slate-700 text-slate-300 hover:text-white cursor-pointer"
                              title="Excluir backup da nuvem"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: WINGET UPDATES */}
      {activeSubTab === 'updates' && (
        <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-2 border-b border-slate-800 text-xs">
            <div>
              <span className="font-bold text-white uppercase tracking-wider block">Atualizações Disponíveis via Windows Package Manager (WinGet)</span>
              <span className="text-slate-400">Somente pacotes confirmados pelo catálogo oficial do WinGet. Atualizações individuais ou em lote sempre exigem confirmação.</span>
            </div>
            <div className="flex items-center gap-2">
              {selectedUpgradeIds.size > 0 && (
                <button
                  disabled={isUpgrading}
                  onClick={() => setConfirmModal({
                    mode: 'upgrade-batch',
                    title: `${selectedUpgradeIds.size} pacote(s)`,
                    detail: `Confirmar atualização em lote de ${selectedUpgradeIds.size} aplicativo(s) selecionado(s) via WinGet?`,
                    payload: Array.from(selectedUpgradeIds),
                  })}
                  className="px-3 py-1.5 rounded-lg bg-purple-600 hover:bg-purple-500 text-white font-semibold cursor-pointer disabled:opacity-50"
                >
                  Atualizar {selectedUpgradeIds.size} selecionado(s)
                </button>
              )}
              <button
                onClick={() => void loadWingetUpgrades()}
                disabled={isCheckingUpgrades || isUpgrading}
                className="px-3 py-1.5 rounded-lg bg-[#171b2a] border border-slate-700 text-slate-200 flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isCheckingUpgrades ? 'animate-spin' : ''}`} />
                <span>{isCheckingUpgrades ? 'Verificando WinGet...' : 'Verificar Atualizações'}</span>
              </button>
            </div>
          </div>

          {!upgradeReport ? (
            <div className="p-6 text-center text-xs text-slate-400 bg-[#0a0c13] rounded-lg border border-slate-800">
              Conecte o agente Windows e clique em "Verificar Atualizações" para consultar o WinGet real.
            </div>
          ) : !read(upgradeReport, 'wingetAvailable') ? (
            <div className="p-4 rounded-lg bg-[#0a0c13] border border-amber-500/30 text-xs text-amber-200">
              {String(read(upgradeReport, 'statusMessage') || 'WinGet não disponível nesta máquina.')}
            </div>
          ) : upgradeItems.length === 0 ? (
            <div className="p-4 rounded-lg bg-[#0a0c13] border border-emerald-500/30 text-xs text-emerald-300">
              {String(read(upgradeReport, 'statusMessage') || 'Nenhuma atualização pendente informada pelo WinGet.')}
            </div>
          ) : (
            <div className="divide-y divide-slate-800/80">
              {upgradeItems.map((u) => {
                const pkgId = String(read(u, 'packageId') || '');
                const name = String(read(u, 'name') || pkgId);
                const installed = String(read(u, 'installedVersion') || '');
                const available = String(read(u, 'availableVersion') || '');
                return (
                  <div key={pkgId} className="py-3 flex flex-col md:flex-row items-start md:items-center justify-between gap-3 text-xs">
                    <label className="flex items-start gap-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={selectedUpgradeIds.has(pkgId)}
                        onChange={() => setSelectedUpgradeIds((prev) => {
                          const next = new Set(prev);
                          if (next.has(pkgId)) next.delete(pkgId);
                          else next.add(pkgId);
                          return next;
                        })}
                        className="mt-1"
                      />
                      <div>
                        <div className="font-bold text-white text-sm">{name}</div>
                        <div className="text-[11px] font-mono text-slate-400">
                          {pkgId} · Instalado: {installed} &rarr; <span className="text-emerald-400 font-bold">{available}</span>
                        </div>
                      </div>
                    </label>
                    <button
                      disabled={isUpgrading}
                      onClick={() => setConfirmModal({
                        mode: 'upgrade-single',
                        title: name,
                        detail: `Atualizar "${name}" (${pkgId}) de ${installed} para ${available} via WinGet?`,
                        payload: pkgId,
                      })}
                      className="px-3 py-1.5 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-40 shrink-0"
                    >
                      Atualizar
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Confirmation Modal */}
      {confirmModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
          <div className="w-full max-w-md bg-[#0f121b] border border-purple-500/40 rounded-xl p-6 shadow-2xl space-y-4">
            <h3 className="font-bold text-base text-white">Confirmar Ação: {confirmModal.title}</h3>
            <p className="text-xs text-slate-300 leading-relaxed">{confirmModal.detail}</p>
            <div className="flex justify-end gap-3">
              <button onClick={() => setConfirmModal(null)} className="px-4 py-2 rounded-lg bg-slate-800 text-slate-300 text-xs font-semibold cursor-pointer">Cancelar</button>
              <button onClick={() => void handleConfirmExecute()} className="px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold cursor-pointer">Confirmar</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

import React, { useEffect, useState } from 'react';
import {
  X,
  Download,
  HardDriveDownload,
  Usb,
  CheckCircle2,
  ShieldCheck,
  FolderArchive,
  Sparkles,
  AlertCircle,
  ExternalLink,
  GitBranch,
  FileCode2,
} from 'lucide-react';
import {
  downloadBlob,
  downloadWindowsPackage,
  exportCompleteSolutionZip,
  fetchWindowsPackageManifest,
  PackageManifestInfo,
  WindowsPackageVariant,
} from '../../services/solutionExporter';

interface DownloadAppModalProps {
  isOpen: boolean;
  onClose: () => void;
  onNotify?: (notice: { type: 'error' | 'success' | 'warning'; title?: string; message: string }) => void;
}

function formatSizeMb(bytes?: number): string | null {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return null;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatReleaseDate(iso?: string): string | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const DownloadAppModal: React.FC<DownloadAppModalProps> = ({
  isOpen,
  onClose,
  onNotify,
}) => {
  const [activeVariant, setActiveVariant] = useState<WindowsPackageVariant | 'workspace' | null>(null);
  const [progress, setProgress] = useState<number>(0);
  const [installerManifest, setInstallerManifest] = useState<PackageManifestInfo | null>(null);
  const [portableManifest, setPortableManifest] = useState<PackageManifestInfo | null>(null);
  const [statusMessage, setStatusMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    Promise.all([
      fetchWindowsPackageManifest('installer'),
      fetchWindowsPackageManifest('portable'),
    ]).then(([inst, port]) => {
      if (cancelled) return;
      setInstallerManifest(inst);
      setPortableManifest(port);
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const installerReady = Boolean(
    installerManifest?.available &&
      (installerManifest.source === 'github_release' || installerManifest.source === 'local_server')
  );
  const portableReady = Boolean(
    portableManifest?.available &&
      (portableManifest.source === 'github_release' || portableManifest.source === 'local_server')
  );
  const releasesUrl =
    installerManifest?.githubReleasesUrl ||
    'https://github.com/Paulo-Pk/APP-OTIMIZATION/releases';
  const latestReleaseDate = formatReleaseDate(
    installerManifest?.publishedAt || portableManifest?.publishedAt
  );

  const handleDownload = async (variant: WindowsPackageVariant) => {
    if (activeVariant !== null) return;
    setActiveVariant(variant);
    setProgress(0);
    setStatusMessage(null);

    try {
      const result = await downloadWindowsPackage(variant, (percent) => {
        setProgress(percent);
      });

      setStatusMessage({ type: 'success', text: result.message });
      onNotify?.({
        type: 'success',
        title:
          variant === 'portable'
            ? 'Versão Portátil pronta para uso'
            : 'Instalador Windows (.EXE) pronto',
        message: result.message,
      });
    } catch (err: any) {
      const errorText = err?.message || 'Não foi possível concluir o download do pacote.';
      setStatusMessage({ type: 'error', text: errorText });
      onNotify?.({
        type: 'error',
        title: 'Erro no download',
        message: errorText,
      });
    } finally {
      setActiveVariant(null);
    }
  };

  const handleDownloadLiveWorkspace = async () => {
    if (activeVariant !== null) return;
    setActiveVariant('workspace');
    setProgress(25);
    setStatusMessage(null);

    try {
      const blob = await exportCompleteSolutionZip('portable');
      setProgress(100);
      const filename = 'PCControlUltimate-v2.5.0-Completo-Workspace-Atualizado.zip';
      downloadBlob(blob, filename);
      const msg =
        'Pacote completo desta sessão (com todas as correções atuais de C# .NET 10, interface React já compilada em dist/ e scripts 1-clique) baixado diretamente do workspace!';
      setStatusMessage({ type: 'success', text: msg });
      onNotify?.({
        type: 'success',
        title: 'Pacote atualizado desta sessão baixado',
        message: msg,
      });
    } catch (err: any) {
      const errorText =
        err?.message || 'Não foi possível gerar o pacote atualizado do workspace.';
      setStatusMessage({ type: 'error', text: errorText });
      onNotify?.({
        type: 'error',
        title: 'Erro ao empacotar workspace',
        message: errorText,
      });
    } finally {
      setActiveVariant(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4 animate-fade-in">
      <div className="w-full max-w-2xl rounded-2xl bg-[#0d1018] border border-purple-500/30 shadow-2xl shadow-purple-950/50 overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 bg-gradient-to-r from-[#131726] via-[#171b2d] to-[#111421] border-b border-purple-900/30">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-gradient-to-br from-purple-600 to-violet-700 flex items-center justify-center border border-purple-400/40 shadow-md shadow-purple-600/30">
              <Download className="w-4 h-4 text-white" />
            </div>
            <div>
              <h2 className="text-base font-black text-white tracking-wide">
                Baixar PC Control Ultimate v2.5.0
              </h2>
              <p className="text-xs text-slate-400">
                Escolha entre o pacote atualizado desta sessão ou os binários compilados no GitHub Releases
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800/80 transition-colors cursor-pointer"
            aria-label="Fechar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Live Session Workspace Sync Banner */}
        <div className="mx-6 mt-5 rounded-xl bg-gradient-to-r from-purple-950/60 via-[#151829] to-indigo-950/50 border border-purple-500/40 p-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <GitBranch className="w-4 h-4 text-purple-300 shrink-0" />
                <span className="text-xs font-black text-white uppercase tracking-wider">
                  Atualizações desta sessão (Workspace → GitHub)
                </span>
              </div>
              <p className="text-[11px] text-slate-300 leading-relaxed">
                O AI Studio não faz <code className="text-purple-200 font-mono">git push</code> automático para o seu GitHub. Para enviar os commits atuais para <span className="text-white font-semibold">Paulo-Pk/APP-OTIMIZATION</span> (e disparar o GitHub Actions), clique no <span className="text-purple-200 font-semibold">ícone do GitHub na barra superior do AI Studio</span> — ou baixe o pacote completo já atualizado agora mesmo:
              </p>
            </div>
            <button
              onClick={handleDownloadLiveWorkspace}
              disabled={activeVariant !== null}
              className="shrink-0 inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-lg bg-purple-600 hover:bg-purple-500 disabled:opacity-60 text-white text-xs font-bold shadow-md shadow-purple-700/30 transition-all cursor-pointer border border-purple-300/40"
            >
              <FileCode2 className={`w-4 h-4 ${activeVariant === 'workspace' ? 'animate-bounce' : ''}`} />
              <span>
                {activeVariant === 'workspace'
                  ? 'Empacotando...'
                  : 'Baixar Pacote Atualizado Agora (.ZIP)'}
              </span>
            </button>
          </div>
        </div>

        {/* Two Edition Cards */}
        <div className="p-6 grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Standard Windows Setup .EXE Card */}
          <div className="flex flex-col justify-between rounded-xl bg-[#121624] border border-purple-500/35 p-5 hover:border-purple-400/60 transition-colors">
            <div>
              <div className="flex items-center justify-between gap-2 mb-3">
                <div className="w-10 h-10 rounded-lg bg-purple-600/20 border border-purple-500/40 flex items-center justify-center">
                  <HardDriveDownload className="w-5 h-5 text-purple-300" />
                </div>
                <span
                  className={`text-[10px] font-bold uppercase tracking-wider px-2.5 py-1 rounded border ${
                    installerReady
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                      : 'bg-purple-500/15 text-purple-300 border-purple-500/30'
                  }`}
                >
                  {installerReady
                    ? `Release (.EXE${formatSizeMb(installerManifest?.totalBytes) ? ` · ${formatSizeMb(installerManifest?.totalBytes)}` : ''})`
                    : 'Recomendado'}
                </span>
              </div>

              <h3 className="text-sm font-black text-white">
                Instalador Padrão Windows (.EXE)
              </h3>
              <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">
                Assistente clássico em Português (<span className="text-slate-200 font-medium">Avançar → Instalar</span> via Inno Setup 6), igual aos programas tradicionais do Windows.
              </p>

              <ul className="mt-4 space-y-2 text-xs text-slate-300">
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                  <span>Cria atalho na Área de Trabalho e Menu Iniciar</span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                  <span>Desinstalador oficial no Painel de Controle</span>
                </li>
                <li className="flex items-start gap-2">
                  <ShieldCheck className="w-3.5 h-3.5 text-purple-400 shrink-0 mt-0.5" />
                  <span>Pede permissão de Admin para liberar todos os sensores</span>
                </li>
              </ul>
            </div>

            <button
              onClick={() => handleDownload('installer')}
              disabled={activeVariant !== null}
              className="mt-5 w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-gradient-to-r from-purple-600 to-violet-600 hover:from-purple-500 hover:to-violet-500 disabled:opacity-60 text-white text-xs font-bold uppercase tracking-wider shadow-lg shadow-purple-700/30 transition-all cursor-pointer border border-purple-400/40"
            >
              <Download className={`w-4 h-4 ${activeVariant === 'installer' ? 'animate-bounce' : ''}`} />
              <span>
                {activeVariant === 'installer'
                  ? `Baixando ${progress}%...`
                  : installerReady
                  ? 'Baixar Setup (.EXE do Release)'
                  : 'Baixar Instalador (.EXE)'}
              </span>
            </button>
          </div>

          {/* True Portable Edition Card */}
          <div className="flex flex-col justify-between rounded-xl bg-[#121624] border border-emerald-500/30 p-5 hover:border-emerald-400/60 transition-colors">
            <div>
              <div className="flex items-center justify-between gap-2 mb-3">
                <div className="w-10 h-10 rounded-lg bg-emerald-600/20 border border-emerald-500/40 flex items-center justify-center">
                  <Usb className="w-5 h-5 text-emerald-300" />
                </div>
                <span className="text-[10px] font-bold uppercase tracking-wider px-2.5 py-1 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                  {portableReady
                    ? `Release (.ZIP${formatSizeMb(portableManifest?.totalBytes) ? ` · ${formatSizeMb(portableManifest?.totalBytes)}` : ''})`
                    : 'Sem Instalação'}
                </span>
              </div>

              <h3 className="text-sm font-black text-white">
                Versão Portátil (.ZIP)
              </h3>
              <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">
                Extraia e abra direto (<span className="text-slate-200 font-medium">inclusive de pendrive</span>), sem instalar no Windows e sem gravar nada em <code className="text-slate-300 font-mono text-[11px]">%LOCALAPPDATA%</code>.
              </p>

              <ul className="mt-4 space-y-2 text-xs text-slate-300">
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                  <span>Ativado por marcador <code className="text-emerald-300 font-mono text-[11px]">portable.mode</code></span>
                </li>
                <li className="flex items-start gap-2">
                  <FolderArchive className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                  <span>Salva SQLite, logs, backups e WebView2 em <code className="text-slate-200 font-mono text-[11px]">PortableData\</code></span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                  <span>Para remover, basta apagar a pasta</span>
                </li>
              </ul>
            </div>

            <button
              onClick={() => handleDownload('portable')}
              disabled={activeVariant !== null}
              className="mt-5 w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 disabled:opacity-60 text-white text-xs font-bold uppercase tracking-wider shadow-lg shadow-emerald-700/25 transition-all cursor-pointer border border-emerald-400/40"
            >
              <Download className={`w-4 h-4 ${activeVariant === 'portable' ? 'animate-bounce' : ''}`} />
              <span>
                {activeVariant === 'portable'
                  ? `Baixando ${progress}%...`
                  : portableReady
                  ? 'Baixar Portátil (.ZIP do Release)'
                  : 'Baixar Versão Portátil'}
              </span>
            </button>
          </div>
        </div>

        {/* Status feedback */}
        {statusMessage && (
          <div className="px-6 pb-4">
            <div
              className={`p-3 rounded-lg border text-xs flex items-start gap-2.5 ${
                statusMessage.type === 'success'
                  ? 'bg-emerald-950/60 border-emerald-500/40 text-emerald-200'
                  : 'bg-rose-950/60 border-rose-500/40 text-rose-200'
              }`}
            >
              {statusMessage.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              )}
              <span className="leading-relaxed">{statusMessage.text}</span>
            </div>
          </div>
        )}

        {/* Transparent note + direct GitHub Releases link */}
        <div className="px-6 py-3.5 bg-[#0a0c13] border-t border-slate-800/90 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-[11px] text-slate-400 leading-relaxed">
          <div className="flex items-start gap-2.5">
            <Sparkles className="w-4 h-4 text-purple-400 shrink-0 mt-0.5" />
            <div>
              {installerReady || portableReady ? (
                <>
                  <span className="text-emerald-300 font-semibold">
                    Último Release no GitHub{latestReleaseDate ? ` (${latestReleaseDate})` : ''}:
                  </span>{' '}
                  Para que o GitHub Actions recompile o <span className="font-mono text-slate-200">.EXE</span> e o <span className="font-mono text-slate-200">.ZIP</span> com as correções desta sessão, sincronize pelo ícone do GitHub no topo do AI Studio ou use o botão <span className="text-purple-300 font-semibold">Baixar Pacote Atualizado Agora</span>.
                </>
              ) : (
                <>
                  <span className="text-slate-200 font-semibold">Compilação automática no GitHub Releases:</span>{' '}
                  Assim que sincronizar este projeto no GitHub, os arquivos prontos (<span className="font-mono text-slate-200">PCControlUltimate_Setup_x64_v2.5.exe</span> e <span className="font-mono text-slate-200">Portable .zip</span>) passam a baixar direto sem <span className="font-mono text-slate-200">.bat</span>.
                </>
              )}
            </div>
          </div>
          <a
            href={releasesUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#161a27] hover:bg-[#1e2436] border border-purple-500/35 text-purple-300 hover:text-purple-100 font-semibold transition-colors"
          >
            <span>GitHub Releases</span>
            <ExternalLink className="w-3 h-3" />
          </a>
        </div>
      </div>
    </div>
  );
};


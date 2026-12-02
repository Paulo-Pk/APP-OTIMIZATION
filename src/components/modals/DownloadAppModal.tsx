import React, { useState } from 'react';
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
} from 'lucide-react';
import {
  downloadWindowsPackage,
  WindowsPackageVariant,
} from '../../services/solutionExporter';

interface DownloadAppModalProps {
  isOpen: boolean;
  onClose: () => void;
  onNotify?: (notice: { type: 'error' | 'success' | 'warning'; title?: string; message: string }) => void;
}

export const DownloadAppModal: React.FC<DownloadAppModalProps> = ({
  isOpen,
  onClose,
  onNotify,
}) => {
  const [activeVariant, setActiveVariant] = useState<WindowsPackageVariant | null>(null);
  const [progress, setProgress] = useState<number>(0);
  const [statusMessage, setStatusMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  if (!isOpen) return null;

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
                Escolha entre o Instalador Padrão do Windows (.EXE) ou a Versão Portátil sem instalação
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

        {/* Two Edition Cards */}
        <div className="p-6 grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Standard Windows Setup .EXE Card */}
          <div className="flex flex-col justify-between rounded-xl bg-[#121624] border border-purple-500/35 p-5 hover:border-purple-400/60 transition-colors">
            <div>
              <div className="flex items-center justify-between gap-2 mb-3">
                <div className="w-10 h-10 rounded-lg bg-purple-600/20 border border-purple-500/40 flex items-center justify-center">
                  <HardDriveDownload className="w-5 h-5 text-purple-300" />
                </div>
                <span className="text-[10px] font-bold uppercase tracking-wider px-2.5 py-1 rounded bg-purple-500/15 text-purple-300 border border-purple-500/30">
                  Recomendado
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
                  Sem Instalação
                </span>
              </div>

              <h3 className="text-sm font-black text-white">
                Versão Portátil (.ZIP)
              </h3>
              <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">
                Extraia e abra direto (<span className="text-slate-200 font-medium">inclusive de pendrive</span>), sem instalar no Windows e sem criar chaves no Registro.
              </p>

              <ul className="mt-4 space-y-2 text-xs text-slate-300">
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                  <span>Ativado por marcador <code className="text-emerald-300 font-mono text-[11px]">portable.mode</code></span>
                </li>
                <li className="flex items-start gap-2">
                  <FolderArchive className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                  <span>Salva SQLite, logs e WebView2 em <code className="text-slate-200 font-mono text-[11px]">PortableData\</code></span>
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

        {/* Transparent note about GitHub Actions auto-builds vs local 1-click builder */}
        <div className="px-6 py-3.5 bg-[#0a0c13] border-t border-slate-800/90 flex items-start gap-2.5 text-[11px] text-slate-400 leading-relaxed">
          <Sparkles className="w-4 h-4 text-purple-400 shrink-0 mt-0.5" />
          <div>
            <span className="text-slate-200 font-semibold">Build automático no GitHub + 1 clique local:</span>{' '}
            Ao sincronizar com o repositório GitHub (<span className="font-mono text-purple-300">Paulo-Pk/APP-OTIMIZATION</span>), o workflow Windows gera automaticamente os arquivos prontos{' '}
            <span className="font-mono text-slate-200">PCControlUltimate_Setup_x64_v2.5.exe</span> e{' '}
            <span className="font-mono text-slate-200">PCControlUltimate-Portable-win-x64-v2.5.zip</span>.
            Baixando por esta prévia web, o pacote inclui os geradores de 1 clique (<span className="font-mono text-slate-200">INSTALAR_PC_CONTROL_ULTIMATE.bat</span> e <span className="font-mono text-slate-200">CRIAR_VERSAO_PORTATIL.bat</span>).
          </div>
        </div>
      </div>
    </div>
  );
};

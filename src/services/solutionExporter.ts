import JSZip from 'jszip';
import { dotnetSolutionFiles } from '../data/solutionFiles';

export type WindowsPackageVariant = 'installer' | 'portable';

const ALLOWED_GITHUB_DOWNLOAD_PREFIX =
  'https://github.com/Paulo-Pk/APP-OTIMIZATION/releases/download/';

export interface PackageManifestInfo {
  available: boolean;
  source?: 'local_server' | 'github_release' | 'builder_fallback';
  kind?: 'exe' | 'zip';
  mime?: string;
  filename?: string;
  totalBytes?: number;
  chunkSizeBytes?: number;
  totalChunks?: number;
  releaseTag?: string;
  publishedAt?: string;
  directDownloadUrl?: string;
  githubReleasesUrl?: string;
  githubActionsUrl?: string;
  message?: string;
  error?: string;
}

export async function fetchWindowsPackageManifest(
  variant: WindowsPackageVariant
): Promise<PackageManifestInfo | null> {
  try {
    const manifestRes = await fetch(
      `/api/app-package/manifest?variant=${encodeURIComponent(variant)}`,
      { cache: 'no-store' }
    );
    const contentType = manifestRes.headers.get('content-type') || '';
    if (manifestRes.ok && contentType.includes('application/json')) {
      return await manifestRes.json();
    }
  } catch {
    // ignore network failure
  }
  return null;
}

export async function exportCompleteSolutionZip(
  mode: WindowsPackageVariant = 'installer'
): Promise<Blob> {
  try {
    const res = await fetch(`/api/solution/download-bundle?mode=${encodeURIComponent(mode)}`, {
      cache: 'no-store',
    });
    const contentType = res.headers.get('content-type') || '';
    if (res.ok && contentType.includes('application/zip')) {
      return await res.blob();
    }
  } catch {
    // fallback to embedded JSZip snapshot below if backend route is unavailable
  }

  const zip = new JSZip();

  const rootReadme = `# PC CONTROL ULTIMATE v2.5.0
## Solução Visual Studio .NET 10 LTS x64 (Instalador .EXE + Versão Portátil)

Este pacote contém o código-fonte e a estrutura da solução para o software **PC CONTROL ULTIMATE** (feito por Paulo_PK).
`;

  zip.file('README.md', rootReadme);

  for (const file of dotnetSolutionFiles) {
    zip.file(file.path, file.content);
  }

  return await zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 9 },
  });
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function triggerSafeDirectDownload(url: string, filename: string) {
  if (!url.startsWith(ALLOWED_GITHUB_DOWNLOAD_PREFIX)) {
    throw new Error('URL de download externo fora da origem oficial permitida.');
  }
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener noreferrer';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

export interface CompiledDownloadResult {
  mode: 'compiled_binary' | 'github_release' | 'builder_bundle';
  variant: WindowsPackageVariant;
  filename: string;
  message: string;
}

export async function downloadWindowsPackage(
  variant: WindowsPackageVariant,
  onProgress?: (percent: number, loadedBytes: number, totalBytes: number) => void
): Promise<CompiledDownloadResult> {
  const manifest = await fetchWindowsPackageManifest(variant);

  // 1. Direct official GitHub Release binary (real compiled .EXE Setup or Portable .ZIP — zero .bat!)
  if (
    manifest?.available &&
    manifest.source === 'github_release' &&
    manifest.directDownloadUrl &&
    manifest.directDownloadUrl.startsWith(ALLOWED_GITHUB_DOWNLOAD_PREFIX)
  ) {
    const filename =
      manifest.filename ||
      (variant === 'portable'
        ? 'PCControlUltimate-Portable-win-x64-v2.5.zip'
        : 'PCControlUltimate_Setup_x64_v2.5.exe');
    onProgress?.(100, manifest.totalBytes || 100, manifest.totalBytes || 100);
    triggerSafeDirectDownload(manifest.directDownloadUrl, filename);
    return {
      mode: 'github_release',
      variant,
      filename,
      message:
        variant === 'portable'
          ? `Versão Portátil pronta (${filename}) iniciada diretamente pelo GitHub Releases! Extraia e abra PCControlUltimate.App.exe sem instalar.`
          : `Instalador padrão Windows (${filename}) iniciado diretamente pelo GitHub Releases! Basta executar e seguir o assistente Avançar → Instalar.`,
    };
  }

  // 2. Fallback to complete 1-click Windows builder bundle when no precompiled binary exists yet
  if (!manifest || !manifest.available || !manifest.totalChunks || !manifest.totalBytes) {
    onProgress?.(35, 35, 100);
    const bundleBlob = await exportCompleteSolutionZip(variant);
    onProgress?.(100, 100, 100);

    const filename =
      variant === 'portable'
        ? 'PCControlUltimate-Portatil-Builder-Windows.zip'
        : 'PCControlUltimate-Instalador-EXE-Builder-Windows.zip';

    downloadBlob(bundleBlob, filename);

    return {
      mode: 'builder_bundle',
      variant,
      filename,
      message:
        variant === 'portable'
          ? `Pacote Portátil baixado (${filename})! Extraia o ZIP no Windows e dê duplo clique em CRIAR_VERSAO_PORTATIL.bat para gerar a pasta pronta sem instalação (com portable.mode) e abrir o app.`
          : `Pacote Instalador baixado (${filename})! Extraia o ZIP no Windows e dê duplo clique em INSTALAR_PC_CONTROL_ULTIMATE.bat para gerar e abrir o assistente Setup .EXE (Inno Setup).`,
    };
  }

  // 3. Local server-assets chunked binary transfer
  const chunks: ArrayBuffer[] = [];
  let loadedBytes = 0;

  for (let i = 0; i < manifest.totalChunks; i++) {
    const chunkRes = await fetch(
      `/api/app-package/chunk/${i}?variant=${encodeURIComponent(variant)}`,
      { cache: 'no-store' }
    );
    if (!chunkRes.ok) {
      throw new Error(
        `Falha ao baixar parte ${i + 1} de ${manifest.totalChunks} (HTTP ${chunkRes.status}).`
      );
    }
    const chunkType = chunkRes.headers.get('content-type') || '';
    if (chunkType.includes('text/html')) {
      throw new Error('Download interceptado por página HTML inesperada.');
    }

    const buf = await chunkRes.arrayBuffer();
    if (i === 0) {
      const header = new Uint8Array(buf.slice(0, 4));
      if (manifest.kind === 'exe') {
        if (header[0] !== 0x4d || header[1] !== 0x5a) {
          throw new Error('Cabeçalho PE (.exe) inválido detectado durante o download.');
        }
      } else {
        if (header[0] !== 0x50 || header[1] !== 0x4b || header[2] !== 0x03 || header[3] !== 0x04) {
          throw new Error('Cabeçalho ZIP inválido detectado durante o download.');
        }
      }
    }

    chunks.push(buf);
    loadedBytes += buf.byteLength;
    const percent = Math.min(100, Math.round((loadedBytes / manifest.totalBytes) * 100));
    onProgress?.(percent, loadedBytes, manifest.totalBytes);
  }

  if (loadedBytes !== manifest.totalBytes) {
    throw new Error(
      `Tamanho incompleto: recebido ${loadedBytes} bytes de ${manifest.totalBytes} bytes.`
    );
  }

  const fallbackFilename =
    variant === 'portable'
      ? 'PCControlUltimate-Portable-win-x64-v2.5.zip'
      : 'PCControlUltimate_Setup_x64_v2.5.exe';
  const filename = manifest.filename || fallbackFilename;
  const blob = new Blob(chunks, {
    type:
      manifest.mime ||
      (manifest.kind === 'exe' ? 'application/octet-stream' : 'application/zip'),
  });
  downloadBlob(blob, filename);

  return {
    mode: 'compiled_binary',
    variant,
    filename,
    message:
      variant === 'portable'
        ? `Versão Portátil compilada (${filename}) baixada! Extraia e abra PCControlUltimate.App.exe sem precisar instalar.`
        : `Instalador padrão Windows (${filename}) baixado! Execute para iniciar o assistente de instalação.`,
  };
}

export async function downloadCompiledWindowsApp(
  onProgress?: (percent: number, loadedBytes: number, totalBytes: number) => void
): Promise<CompiledDownloadResult> {
  return downloadWindowsPackage('installer', onProgress);
}

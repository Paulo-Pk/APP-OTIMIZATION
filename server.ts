import express, { Request, Response } from 'express';
import { createServer as createViteServer } from 'vite';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;

  app.use(express.json({ limit: '64kb' }));

  const geminiApiKey = process.env.GEMINI_API_KEY;
  let ai: GoogleGenAI | null = null;
  if (geminiApiKey) {
    ai = new GoogleGenAI({
      apiKey: geminiApiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }

  // Chunked download endpoints for compiled Windows x64 packages (Installer .EXE or Portable .ZIP)
  const CHUNK_SIZE_BYTES = 4 * 1024 * 1024; // 4 MiB per chunk

  const resolvePrebuiltAsset = async (variant: 'installer' | 'portable') => {
    const fs = await import('fs/promises');
    const candidates =
      variant === 'portable'
        ? [
            {
              file: 'PCControlUltimate-Portable-win-x64-v2.5.zip',
              mime: 'application/zip',
              kind: 'zip' as const,
            },
          ]
        : [
            {
              file: 'PCControlUltimate_Setup_x64_v2.5.exe',
              mime: 'application/vnd.microsoft.portable-executable',
              kind: 'exe' as const,
            },
            {
              file: 'PCControlUltimate-win-x64-Pronto.zip',
              mime: 'application/zip',
              kind: 'zip' as const,
            },
          ];

    for (const candidate of candidates) {
      const fullPath = path.resolve(__dirname, 'server-assets', candidate.file);
      try {
        const stat = await fs.stat(fullPath);
        if (stat.isFile() && stat.size > 0) {
          return {
            fullPath,
            filename: candidate.file,
            mime: candidate.mime,
            kind: candidate.kind,
            size: stat.size,
          };
        }
      } catch {
        // try next candidate
      }
    }
    return null;
  };

  const GITHUB_REPO = 'Paulo-Pk/APP-OTIMIZATION';
  const GITHUB_RELEASES_URL = `https://github.com/${GITHUB_REPO}/releases`;
  const GITHUB_ACTIONS_URL = `https://github.com/${GITHUB_REPO}/actions`;
  const ALLOWED_RELEASE_DOWNLOAD_PREFIX = `https://github.com/${GITHUB_REPO}/releases/download/`;

  interface GitHubReleaseAssetInfo {
    filename: string;
    size: number;
    downloadUrl: string;
    kind: 'exe' | 'zip';
    releaseTag: string;
  }

  let githubReleaseCache: {
    fetchedAt: number;
    installer: GitHubReleaseAssetInfo | null;
    portable: GitHubReleaseAssetInfo | null;
  } | null = null;

  const resolveGitHubReleaseAsset = async (
    variant: 'installer' | 'portable'
  ): Promise<GitHubReleaseAssetInfo | null> => {
    const CACHE_TTL_MS = 5 * 60 * 1000;
    if (githubReleaseCache && Date.now() - githubReleaseCache.fetchedAt < CACHE_TTL_MS) {
      return variant === 'portable' ? githubReleaseCache.portable : githubReleaseCache.installer;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2500);
    try {
      const response = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
        signal: controller.signal,
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'PCControlUltimate-Web',
        },
      });
      clearTimeout(timeout);

      if (!response.ok) {
        githubReleaseCache = { fetchedAt: Date.now(), installer: null, portable: null };
        return null;
      }

      const data: any = await response.json();
      const assets: any[] = Array.isArray(data?.assets) ? data.assets : [];
      const releaseTag = typeof data?.tag_name === 'string' ? data.tag_name : 'v2.5.0';

      const pickSafeAsset = (
        matcher: (name: string) => boolean,
        kind: 'exe' | 'zip'
      ): GitHubReleaseAssetInfo | null => {
        const match = assets.find((a) => {
          const name = typeof a?.name === 'string' ? a.name : '';
          const url = typeof a?.browser_download_url === 'string' ? a.browser_download_url : '';
          return (
            matcher(name.toLowerCase()) &&
            url.startsWith(ALLOWED_RELEASE_DOWNLOAD_PREFIX) &&
            typeof a?.size === 'number' &&
            a.size > 0
          );
        });
        if (!match) return null;
        return {
          filename: String(match.name),
          size: Number(match.size),
          downloadUrl: String(match.browser_download_url),
          kind,
          releaseTag,
        };
      };

      const installer = pickSafeAsset(
        (name) => name.includes('setup') && name.endsWith('.exe'),
        'exe'
      );
      const portable = pickSafeAsset(
        (name) => name.includes('portable') && name.endsWith('.zip'),
        'zip'
      );

      githubReleaseCache = { fetchedAt: Date.now(), installer, portable };
      return variant === 'portable' ? portable : installer;
    } catch {
      clearTimeout(timeout);
      githubReleaseCache = { fetchedAt: Date.now(), installer: null, portable: null };
      return null;
    }
  };

  app.get('/api/app-package/manifest', async (req: Request, res: Response) => {
    const variant: 'installer' | 'portable' =
      String(req.query.variant || '').toLowerCase() === 'portable' ? 'portable' : 'installer';

    const asset = await resolvePrebuiltAsset(variant);
    res.setHeader('Cache-Control', 'no-store');

    if (asset) {
      const totalChunks = Math.ceil(asset.size / CHUNK_SIZE_BYTES);
      return res.json({
        available: true,
        source: 'local_server',
        variant,
        kind: asset.kind,
        mime: asset.mime,
        filename: asset.filename,
        totalBytes: asset.size,
        chunkSizeBytes: CHUNK_SIZE_BYTES,
        totalChunks,
        githubReleasesUrl: GITHUB_RELEASES_URL,
        githubActionsUrl: GITHUB_ACTIONS_URL,
      });
    }

    const ghAsset = await resolveGitHubReleaseAsset(variant);
    if (ghAsset) {
      return res.json({
        available: true,
        source: 'github_release',
        variant,
        kind: ghAsset.kind,
        filename: ghAsset.filename,
        totalBytes: ghAsset.size,
        releaseTag: ghAsset.releaseTag,
        directDownloadUrl: ghAsset.downloadUrl,
        githubReleasesUrl: GITHUB_RELEASES_URL,
        githubActionsUrl: GITHUB_ACTIONS_URL,
      });
    }

    return res.status(200).json({
      available: false,
      source: 'builder_fallback',
      variant,
      reason: 'NOT_BUNDLED_IN_REPO',
      githubReleasesUrl: GITHUB_RELEASES_URL,
      githubActionsUrl: GITHUB_ACTIONS_URL,
      message:
        variant === 'portable'
          ? 'O binário portátil compilado é gerado no Windows (via GitHub Actions ou CRIAR_VERSAO_PORTATIL.bat). Baixe o pacote gerador portátil para criar a pasta sem instalação em 1 clique.'
          : 'O instalador .EXE compilado é gerado no Windows (via GitHub Actions ou INSTALAR_PC_CONTROL_ULTIMATE.bat com Inno Setup). Baixe o pacote completo para gerar e abrir o assistente Setup .EXE em 1 clique.',
    });
  });

  app.get('/api/app-package/chunk/:index', async (req: Request, res: Response) => {
    try {
      const chunkIndex = Number.parseInt(req.params.index, 10);
      if (!Number.isInteger(chunkIndex) || chunkIndex < 0) {
        return res.status(400).json({ error: 'Índice de chunk inválido.' });
      }
      const variant: 'installer' | 'portable' =
        String(req.query.variant || '').toLowerCase() === 'portable' ? 'portable' : 'installer';

      const asset = await resolvePrebuiltAsset(variant);
      if (!asset) {
        return res.status(404).json({ error: 'Pacote binário não encontrado no servidor.' });
      }

      const fs = await import('fs/promises');
      const start = chunkIndex * CHUNK_SIZE_BYTES;
      if (start >= asset.size) {
        return res.status(416).json({ error: 'Chunk fora do intervalo do arquivo.' });
      }
      const length = Math.min(CHUNK_SIZE_BYTES, asset.size - start);
      const buffer = Buffer.allocUnsafe(length);
      const handle = await fs.open(asset.fullPath, 'r');
      try {
        await handle.read(buffer, 0, length, start);
      } finally {
        await handle.close();
      }
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Length', String(length));
      res.setHeader('Cache-Control', 'no-store');
      return res.send(buffer);
    } catch {
      return res.status(500).json({ error: 'Falha ao ler chunk do pacote compilado.' });
    }
  });

  // Dynamic complete Windows installable/portable builder bundle (real C# .NET 10 solution + built dist UI + Inno Setup + 1-click scripts)
  app.get('/api/solution/download-bundle', async (req: Request, res: Response) => {
    try {
      const mode: 'installer' | 'portable' =
        String(req.query.mode || '').toLowerCase() === 'portable' ? 'portable' : 'installer';

      const fs = await import('fs/promises');
      const JSZipModule = await import('jszip');
      const JSZip = JSZipModule.default;
      const zip = new JSZip();

      const excludedDirs = new Set(['bin', 'obj', '.vs', '.git', 'node_modules', 'publish', 'server-assets']);

      const addFileIfExists = async (relPath: string) => {
        const absPath = path.resolve(__dirname, relPath);
        try {
          const stat = await fs.stat(absPath);
          if (stat.isFile()) {
            const content = await fs.readFile(absPath);
            zip.file(relPath.replace(/\\/g, '/'), content);
          }
        } catch {
          // skip optional file if missing
        }
      };

      const addDirectoryRecursive = async (relDir: string) => {
        const absDir = path.resolve(__dirname, relDir);
        let entries;
        try {
          entries = await fs.readdir(absDir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          if (excludedDirs.has(entry.name)) continue;
          const childRel = path.join(relDir, entry.name);
          if (entry.isDirectory()) {
            await addDirectoryRecursive(childRel);
          } else if (entry.isFile()) {
            const content = await fs.readFile(path.resolve(__dirname, childRel));
            zip.file(childRel.replace(/\\/g, '/'), content);
          }
        }
      };

      // Root files (1-click Windows Setup EXE builder, 1-click Portable builder, guide, solution file, project configs)
      await addFileIfExists('INSTALAR_PC_CONTROL_ULTIMATE.bat');
      await addFileIfExists('CRIAR_VERSAO_PORTATIL.bat');
      await addFileIfExists('LEIA_ME_INSTALACAO.txt');
      await addFileIfExists('PCControlUltimate.sln');
      await addFileIfExists('README.md');
      await addFileIfExists('package.json');
      await addFileIfExists('tsconfig.json');
      await addFileIfExists('vite.config.ts');
      await addFileIfExists('index.html');
      await addFileIfExists('server.ts');
      await addFileIfExists('firebase-applet-config.json');
      await addFileIfExists('firestore.rules');
      await addFileIfExists('metadata.json');

      // GitHub Actions CI/CD workflow, scripts & Inno Setup installer
      await addDirectoryRecursive('.github');
      await addDirectoryRecursive('scripts');
      await addDirectoryRecursive('installer');

      // Complete src/ directory (all C# .NET 10 projects under src/PCControlUltimate.* AND React/TS frontend sources)
      await addDirectoryRecursive('src');

      // Automated xUnit tests
      await addDirectoryRecursive('tests');

      // Prebuilt React UI dist/ so dotnet publish embeds wwwroot/ without requiring Node.js on Windows
      await addDirectoryRecursive('dist');

      const zipBuffer = await zip.generateAsync({
        type: 'nodebuffer',
        compression: 'DEFLATE',
        compressionOptions: { level: 6 },
      });

      const downloadName =
        mode === 'portable'
          ? 'PCControlUltimate-v2.5.0-Portatil-Workspace-Atualizado.zip'
          : 'PCControlUltimate-v2.5.0-Completo-Workspace-Atualizado.zip';

      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
      res.setHeader('Content-Length', String(zipBuffer.length));
      res.setHeader('Cache-Control', 'no-store');
      return res.send(zipBuffer);
    } catch (err) {
      console.error('[PC CONTROL ULTIMATE] Failed to build solution bundle ZIP:', err);
      return res.status(500).json({ error: 'Falha ao gerar o pacote de instalação Windows.' });
    }
  });

  // Local server IPC latency check (explicitly distinguished from external internet ping)
  app.get('/api/network/ping', (_req: Request, res: Response) => {
    res.json({
      timestamp: Date.now(),
      measurementType: 'LOCAL_HTTP_LOOPBACK',
      status: 'ok',
    });
  });

  // Real external TCP connection handshake latency, jitter, and packet loss measurement
  app.get('/api/network/measure-targets', async (_req: Request, res: Response) => {
    const net = await import('net');

    interface TargetConfig {
      id: string;
      server: string;
      location: string;
      host: string;
      port: number;
    }

    const defaultTargets: TargetConfig[] = [
      { id: 'sp', server: 'Serviço Steam (endereço de referência)', location: 'Endpoint público · Brasil', host: 'steampowered.com', port: 443 },
      { id: 'santiago', server: 'Serviço Riot Games (endereço de referência)', location: 'Endpoint público · Chile', host: 'riotgames.com', port: 443 },
      { id: 'miami', server: 'Serviço Epic Games (endereço de referência)', location: 'Endpoint público · EUA', host: 'epicgames.com', port: 443 },
      { id: 'frankfurt', server: 'Cloudflare (endereço de referência)', location: 'Endpoint público · Global', host: 'cloudflare.com', port: 443 },
      { id: 'cf-dns', server: 'Cloudflare Edge Anycast (TCP 443)', location: 'Anycast Global', host: '1.1.1.1', port: 443 },
      { id: 'google-dns', server: 'Google Public Edge (TCP 443)', location: 'Anycast Global', host: '8.8.8.8', port: 443 },
    ];

    const gameReferenceTargets: Record<string, TargetConfig> = {
      cs2: { id: 'game-cs2', server: 'Counter-Strike 2 · referência Steam', location: 'Endpoint público Steam', host: 'steampowered.com', port: 443 },
      valorant: { id: 'game-valorant', server: 'VALORANT · referência Riot Games', location: 'Endpoint público Riot', host: 'riotgames.com', port: 443 },
      fortnite: { id: 'game-fortnite', server: 'Fortnite · referência Epic Games', location: 'Endpoint público Epic', host: 'epicgames.com', port: 443 },
      apex: { id: 'game-apex', server: 'Apex Legends · referência EA', location: 'Endpoint público EA', host: 'ea.com', port: 443 },
      lol: { id: 'game-lol', server: 'League of Legends · referência Riot', location: 'Endpoint público Riot', host: 'leagueoflegends.com', port: 443 },
      r6: { id: 'game-r6', server: 'Rainbow Six Siege · referência Ubisoft', location: 'Endpoint público Ubisoft', host: 'ubisoft.com', port: 443 },
      rocketleague: { id: 'game-rocketleague', server: 'Rocket League · referência oficial', location: 'Endpoint público Rocket League', host: 'rocketleague.com', port: 443 },
      steam: { id: 'platform-steam', server: 'Steam · referência oficial', location: 'Endpoint público Steam', host: 'steampowered.com', port: 443 },
      riot: { id: 'platform-riot', server: 'Riot Games · referência oficial', location: 'Endpoint público Riot', host: 'riotgames.com', port: 443 },
      epic: { id: 'platform-epic', server: 'Epic Games · referência oficial', location: 'Endpoint público Epic', host: 'epicgames.com', port: 443 },
      ea: { id: 'platform-ea', server: 'EA app · referência oficial', location: 'Endpoint público EA', host: 'ea.com', port: 443 },
      ubisoft: { id: 'platform-ubisoft', server: 'Ubisoft Connect · referência oficial', location: 'Endpoint público Ubisoft', host: 'ubisoft.com', port: 443 },
      battlenet: { id: 'platform-battlenet', server: 'Battle.net · referência oficial', location: 'Endpoint público Blizzard', host: 'battle.net', port: 443 },
      xbox: { id: 'platform-xbox', server: 'Xbox / Microsoft Store · referência oficial', location: 'Endpoint público Xbox Live', host: 'xboxlive.com', port: 443 },
      rockstar: { id: 'platform-rockstar', server: 'Rockstar Games · referência oficial', location: 'Endpoint público Rockstar', host: 'rockstargames.com', port: 443 },
      gog: { id: 'platform-gog', server: 'GOG Galaxy · referência oficial', location: 'Endpoint público GOG', host: 'gog.com', port: 443 },
      cloudflare: { id: 'platform-cloudflare', server: 'Cloudflare Edge · referência geral', location: 'Endpoint público Anycast', host: '1.1.1.1', port: 443 },
    };
    const selectedRawEntries = String(_req.query.games || '').split(',').map((id) => id.trim()).filter(Boolean);
    const targets: TargetConfig[] = [];
    const ignoredGameIds: string[] = [];

    if (selectedRawEntries.length === 0) {
      targets.push(...defaultTargets);
    } else {
      const seen = new Set<string>();
      for (const rawEntry of selectedRawEntries) {
        const pipeIdx = rawEntry.indexOf('|');
        const key = (pipeIdx >= 0 ? rawEntry.slice(0, pipeIdx) : rawEntry).trim().toLowerCase();
        const customLabel = (pipeIdx >= 0 ? rawEntry.slice(pipeIdx + 1) : '').trim().slice(0, 80);
        const base = gameReferenceTargets[key];
        if (!base) {
          ignoredGameIds.push(rawEntry);
          continue;
        }
        const uniqueId = customLabel ? `${base.id}:${customLabel}` : base.id;
        if (seen.has(uniqueId)) continue;
        seen.add(uniqueId);
        targets.push(
          customLabel
            ? { ...base, id: uniqueId, server: `${customLabel} (${base.location})` }
            : base
        );
        if (targets.length >= 16) break;
      }
    }

    if (targets.length === 0) {
      return res.status(400).json({
        error: 'Nenhum identificador de jogo válido foi informado para o diagnóstico.',
        ignoredGameIds,
        results: [],
      });
    }

    const measureHost = async (target: TargetConfig): Promise<{
      id: string;
      server: string;
      location: string;
      host: string;
      protocol: string;
      pingMs: number | null;
      jitterMs: number | null;
      tcpFailurePercent: number;
      tcpHandshakeState: 'Connected' | 'Timeout' | 'ConnectionRefused' | 'FilteredPort';
      samples: number[];
      isSuccess: boolean;
    }> => {
      const samples: number[] = [];
      let failedCount = 0;
      let lastErrorState: 'Connected' | 'Timeout' | 'ConnectionRefused' | 'FilteredPort' = 'Connected';
      const totalProbes = 3;

      for (let i = 0; i < totalProbes; i++) {
        const sample = await new Promise<number | null>((probeResolve) => {
          const start = performance.now();
          const socket = new net.Socket();
          socket.setTimeout(1800);

          socket.connect(target.port, target.host, () => {
            const elapsed = performance.now() - start;
            socket.destroy();
            probeResolve(elapsed);
          });

          socket.on('error', (err: any) => {
            lastErrorState = err?.code === 'ECONNREFUSED' ? 'ConnectionRefused' : 'FilteredPort';
            socket.destroy();
            probeResolve(null);
          });

          socket.on('timeout', () => {
            lastErrorState = 'Timeout';
            socket.destroy();
            probeResolve(null);
          });
        });

        if (sample !== null) {
          samples.push(sample);
        } else {
          failedCount++;
        }
        await new Promise((r) => setTimeout(r, 40));
      }

      if (samples.length === 0) {
        // Report failed TCP handshakes separately; this is not ICMP or UDP packet loss.
        return {
          id: target.id,
          server: target.server,
          location: target.location,
          host: target.host,
          protocol: `TCP:${target.port} Handshake`,
          pingMs: null,
          jitterMs: null,
          tcpFailurePercent: Math.round((failedCount / totalProbes) * 100),
          tcpHandshakeState: lastErrorState,
          samples: [],
          isSuccess: false,
        };
      }

      const avg = samples.reduce((a, b) => a + b, 0) / samples.length;
      const variance = samples.reduce((a, b) => a + Math.pow(b - avg, 2), 0) / samples.length;
      const jitter = Math.sqrt(variance);
      const lossPercent = Math.round((failedCount / totalProbes) * 100);

      return {
        id: target.id,
        server: target.server,
        location: target.location,
        host: target.host,
        protocol: `TCP:${target.port} Handshake`,
        pingMs: Math.round(avg),
        jitterMs: parseFloat(jitter.toFixed(1)),
        tcpFailurePercent: lossPercent,
        tcpHandshakeState: 'Connected',
        samples: samples.map((s) => Math.round(s)),
        isSuccess: true,
      };
    };

    try {
      const results = await Promise.all(targets.map(measureHost));
      const connectedCount = results.filter((r) => r.isSuccess).length;
      res.json({
        measurementMethod: 'TCP_HANDSHAKE_RTT_SEPARATED_FROM_ICMP',
        tcpReachabilityPercent: Math.round((connectedCount / targets.length) * 100),
        structuredDiagnostic: {
          whatWasTested: `Handshake TCP multi-amostra em ${targets.length} endpoint(s) de referência: ${targets.map((target) => target.server).join(', ')}.`,
          whatFailed: connectedCount === targets.length ? 'Nenhuma falha (0 anomalias)' : `${targets.length - connectedCount} alvo(s) com porta filtrada/timeout`,
          evidenceFound: `${connectedCount}/${targets.length} endpoints TCP:443 aceitaram conexão; falhas representam handshakes TCP não concluídos, não perda de pacotes ICMP/UDP.`,
          probableCause: connectedCount > 0 ? 'Há conectividade com pelo menos um endpoint de referência; falhas individuais podem indicar filtro, timeout ou indisponibilidade do serviço.' : 'Nenhum endpoint de referência aceitou conexão TCP neste ambiente; isso não identifica sozinho a causa.',
          recommendedSolution: 'Use estes dados apenas como referência de conectividade TCP; eles não medem perda ICMP nem latência UDP do jogo.',
          verificationSteps: 'Compare o RTT e o Jitter no Network Lab e no Game Network Accelerator.',
        },
        ignoredGameIds,
        results,
      });
    } catch {
      res.status(500).json({ error: 'Erro ao executar medições TCP reais.' });
    }
  });

  // Real DNS Resolution benchmark endpoint (UDP Port 53)
  app.get('/api/network/dns-benchmark', async (_req: Request, res: Response) => {
    const dns = await import('dns').then((m) => m.promises);
    const results: {
      provider: string;
      dnsIp: string;
      resolveTimeMs: number | null;
      status: string;
      isSuccess: boolean;
    }[] = [];

    const tests = [
      { provider: 'Cloudflare Gaming DNS', dnsIp: '1.1.1.1', host: 'steampowered.com' },
      { provider: 'Google Public DNS', dnsIp: '8.8.8.8', host: 'riotgames.com' },
      { provider: 'Quad9 Security DNS', dnsIp: '9.9.9.9', host: 'epicgames.com' },
    ];

    for (const test of tests) {
      const start = performance.now();
      try {
        const resolver = new dns.Resolver();
        resolver.setServers([test.dnsIp]);
        await resolver.resolve4(test.host);
        const elapsed = performance.now() - start;
        results.push({
          provider: test.provider,
          dnsIp: test.dnsIp,
          resolveTimeMs: Math.max(1, Math.round(elapsed)),
          status: 'Resolvido com Sucesso (UDP 53)',
          isSuccess: true,
        });
      } catch {
        results.push({
          provider: test.provider,
          dnsIp: test.dnsIp,
          resolveTimeMs: null,
          status: 'Não disponível / Bloqueado',
          isSuccess: false,
        });
      }
    }

    res.json({ results });
  });

  // Real External Download Throughput Test against trusted Cloudflare Speed CDN
  // Never presents localhost buffer transfer as internet speed!
  app.get('/api/network/external-throughput', async (_req: Request, res: Response) => {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);

      const response = await fetch('https://speed.cloudflare.com/__down?bytes=4000000', {
        signal: controller.signal,
        headers: { 'Cache-Control': 'no-cache' },
      });

      if (!response.ok) {
        clearTimeout(timeout);
        return res.json({
          available: false,
          downloadMbps: null,
          source: 'speed.cloudflare.com',
          error: `HTTP ${response.status}`,
        });
      }

      // Measure transfer body duration after headers arrive so DNS/TLS handshake doesn't skew Mbps
      const start = performance.now();
      const arrayBuf = await response.arrayBuffer();
      const elapsedSeconds = (performance.now() - start) / 1000;
      clearTimeout(timeout);

      if (elapsedSeconds <= 0 || arrayBuf.byteLength === 0) {
        return res.json({
          available: false,
          downloadMbps: null,
          source: 'speed.cloudflare.com',
        });
      }

      const bits = arrayBuf.byteLength * 8;
      const mbps = parseFloat((bits / (elapsedSeconds * 1_000_000)).toFixed(1));

      return res.json({
        available: true,
        downloadMbps: mbps,
        bytesTransferred: arrayBuf.byteLength,
        durationMs: Math.round(elapsedSeconds * 1000),
        source: 'https://speed.cloudflare.com/__down',
      });
    } catch (err: any) {
      return res.json({
        available: false,
        downloadMbps: null,
        source: 'speed.cloudflare.com',
        error: err?.message || 'Origem externa inacessível neste ambiente',
      });
    }
  });

  // Display hardware refresh rate query (Native agent required for Win32 EnumDisplaySettingsW)
  app.get('/api/display/info', (_req: Request, res: Response) => {
    res.json({
      available: false,
      nativeRefreshRateHz: null,
      monitorName: 'Não detectado',
      resolution: 'Não detectado',
      message: 'Não detectado (requer Agente Windows com EnumDisplaySettingsW Win32)',
    });
  });

  // Intelligent PC Assistant endpoint
  app.post('/api/ai/diagnose', async (req: Request, res: Response) => {
    try {
      const { hardwareData, userQuestion, diagnosticLogs, userProfile } = req.body;

      const safeProfile =
        userProfile && typeof userProfile === 'object'
          ? {
              displayName: String(userProfile.displayName || '').slice(0, 120),
              usageFocus: String(userProfile.usageFocus || '').slice(0, 120),
              favoriteGames: String(userProfile.favoriteGames || '').slice(0, 500),
              hardwareNotes: String(userProfile.hardwareNotes || '').slice(0, 600),
              assistantCustomInstructions: String(
                userProfile.assistantCustomInstructions || ''
              ).slice(0, 1000),
              isGoogleAuthenticated: Boolean(userProfile.isGoogleAuthenticated),
            }
          : null;

      if (!geminiApiKey || !ai) {
        const cpuDesc = hardwareData?.cpu?.name || 'Não disponível (Agente desconectado)';
        const gpuDesc = hardwareData?.gpu?.name || 'Não disponível (Agente desconectado)';
        const profileHeader = safeProfile?.displayName
          ? `• Perfil Ativo: ${safeProfile.displayName}${
              safeProfile.isGoogleAuthenticated ? ' (Conta Google Sincronizada)' : ''
            } — Foco: ${safeProfile.usageFocus || 'Jogos Competitivos'}\n`
          : '';
        return res.status(200).json({
          success: true,
          isOffline: true,
          response: `[MODO OFFLINE LOCAL - Sem chave de API Gemini configurada]
Diagnóstico Técnico Baseado no Estado Real do PC Control Ultimate:
${profileHeader}• CPU detectada: ${cpuDesc}
• GPU detectada: ${gpuDesc}
${
  safeProfile?.favoriteGames
    ? `• Jogos/Apps Prioritários do Perfil: ${safeProfile.favoriteGames}\n`
    : ''
}• Nota de Segurança: O PC Control Ultimate nunca simula leituras de sensores nem retorna falso sucesso quando o Agente Windows não está autenticado.
• Recomendações Técnicas:
  1. Crie um Backup dos Ajustes Suportados na aba Restore Center antes de aplicar mudanças.
  2. Utilize o catálogo autorizado de Registro no Windows Tweaks para otimizar MMCSS e Game DVR com verificação pós-escrita.`,
        });
      }

      const systemPrompt = `Você é o PC CONTROL ULTIMATE INTELLIGENT ASSISTANT, especialista em engenharia de sistemas Windows 10/11, telemetria real LibreHardwareMonitor e análise de frametime Intel PresentMon.
Regras:
1. Responda no idioma solicitado pelo usuário com rigor técnico.
2. Nunca invente leituras de temperatura, clock ou FPS caso os sensores estejam marcados como indisponíveis (0 ou vazios).
3. Nunca recomende desativar Windows Defender, Firewall ou atualizações críticas de segurança.
4. Se o usuário estiver autenticado com seu Perfil Pessoal / Conta Google, personalize o diagnóstico tratando-o pelo nome e priorizando o objetivo de uso, jogos favoritos, notas de setup e instruções personalizadas do perfil.`;

      const profileContextBlock = safeProfile
        ? `PERFIL PESSOAL DO USUÁRIO (${
            safeProfile.isGoogleAuthenticated ? 'Conta Google Autenticada' : 'Perfil Local'
          }):
- Nome: ${safeProfile.displayName || 'Usuário'}
- Objetivo Principal do PC: ${safeProfile.usageFocus || 'Não especificado'}
- Jogos/Aplicativos Prioritários: ${safeProfile.favoriteGames || 'Não especificado'}
- Notas de Hardware/Setup: ${safeProfile.hardwareNotes || 'Não especificado'}
- Instruções Personalizadas ao Assistente: ${
            safeProfile.assistantCustomInstructions || 'Padrão'
          }

`
        : '';

      const prompt = `${profileContextBlock}TELEMETRIA ATUAL DO SISTEMA:
${JSON.stringify(hardwareData, null, 2)}

DIAGNÓSTICOS E LOGS:
${JSON.stringify(diagnosticLogs || [], null, 2)}

PERGUNTA DO USUÁRIO:
${userQuestion || 'Analise o estado atual do sistema e recomende ações seguras.'}`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          systemInstruction: systemPrompt,
        },
      });

      return res.json({
        success: true,
        isOffline: false,
        response: response.text || 'Nenhuma resposta gerada.',
      });
    } catch {
      return res.status(200).json({
        success: true,
        isOffline: true,
        response:
          'Serviço de IA indisponível no momento. Verifique a conexão com o Agente Windows para diagnósticos locais.',
      });
    }
  });

  if (process.env.NODE_ENV === 'production') {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
  } else {
    const isAiStudioPreview =
      process.env.DISABLE_HMR === 'true' ||
      Boolean(process.env.K_SERVICE) ||
      Boolean(process.env.APP_URL?.includes('.run.app')) ||
      Boolean(process.env.GOOGLE_RUNTIME);

    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: !isAiStudioPreview,
        watch: isAiStudioPreview ? null : {},
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[PC CONTROL ULTIMATE] Server running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('[PC CONTROL ULTIMATE] Fatal server start error:', err);
});

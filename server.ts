import express, { Request, Response } from 'express';
import { createServer as createViteServer } from 'vite';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;

  app.use(express.json({ limit: '512kb' }));

  // Allow the installed Windows desktop app (https://app.pccontrol.local or loopback) to reach cloud endpoints
  app.use((req: Request, res: Response, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Client-Token');
    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }
    next();
  });

  // Cloud relay for Desktop Google OAuth sessions (bypasses browser Private Network Access blocks on 127.0.0.1)
  interface CloudDesktopAuthSession {
    state: string;
    idToken: string | null;
    accessToken: string | null;
    email: string | null;
    displayName: string | null;
    photoURL: string | null;
    createdAt: number;
  }
  const desktopAuthRelayMap = new Map<string, CloudDesktopAuthSession>();
  const DESKTOP_AUTH_TTL_MS = 10 * 60 * 1000;

  const pruneDesktopAuthRelay = () => {
    const now = Date.now();
    for (const [k, v] of desktopAuthRelayMap.entries()) {
      if (now - v.createdAt > DESKTOP_AUTH_TTL_MS) {
        desktopAuthRelayMap.delete(k);
      }
    }
  };

  app.post('/api/auth/desktop-session/complete', (req: Request, res: Response) => {
    pruneDesktopAuthRelay();
    const { state, idToken, accessToken, email, displayName, photoURL } = req.body || {};
    const safeState = String(state || '').trim();
    if (!safeState || (!idToken && !accessToken)) {
      return res.status(400).json({ success: false, error: 'INVALID_PAYLOAD' });
    }
    desktopAuthRelayMap.set(safeState, {
      state: safeState,
      idToken: idToken ? String(idToken) : null,
      accessToken: accessToken ? String(accessToken) : null,
      email: email ? String(email) : null,
      displayName: displayName ? String(displayName) : null,
      photoURL: photoURL ? String(photoURL) : null,
      createdAt: Date.now(),
    });
    return res.json({ success: true });
  });

  app.get('/api/auth/desktop-session/poll', (req: Request, res: Response) => {
    pruneDesktopAuthRelay();
    const safeState = String(req.query.state || '').trim();
    if (!safeState) {
      return res.status(400).json({ status: 'expired' });
    }
    const found = desktopAuthRelayMap.get(safeState);
    if (!found) {
      return res.json({ status: 'pending' });
    }
    return res.json({
      status: 'completed',
      idToken: found.idToken,
      accessToken: found.accessToken,
      email: found.email,
      displayName: found.displayName,
      photoURL: found.photoURL,
    });
  });

  // Official Game Cover Resolver (handles 2024-2026 hashed Steam CDN assets + curated titles)
  const gameCoverCache = new Map<string, string>();
  const CURATED_GAME_COVERS: Record<string, string> = {
    valorant: 'https://images.contentstack.io/v3/assets/bltb6530b271fddd0b1/blt3f072336e3f3ade4/63096d7be4a8c30e088e7720/Valorant_2022_E5A2_PlayVALORANT_ContentStackThumbnail_1200x628_MB01.png',
    'league of legends': 'https://cmsassets.rgpub.io/sanity/images/dsfx7636/news/ffe8f50201af51a0956875d2aeeb9e662eb0b228-1920x1080.jpg',
    fortnite: 'https://cdn2.unrealengine.com/social-image-chapter4-s3-3840x2160-d35912cc25ad.jpg',
    minecraft: 'https://www.minecraft.net/content/dam/games/minecraft/key-art/Games_Subnav_Minecraft-300x465.jpg',
    'genshin impact': 'https://fastcdn.hoyoverse.com/content-v2/hk4e/123510/e169918b73e3c6b4d2b4ff09a9c28b92_4313764552597828416.jpg',
    'Counter-Strike 2': 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/730/header.jpg',
    'counter-strike 2': 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/730/header.jpg',
    'dota 2': 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/570/header.jpg',
    'apex legends': 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/1172470/header.jpg',
    'overwatch 2': 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/2357570/header.jpg',
    'cyberpunk 2077': 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/1091500/header.jpg',
    'grand theft auto v': 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/271590/header.jpg',
    'elden ring': 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/1245620/header.jpg',
    'red dead redemption 2': 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/1174180/header.jpg',
    'baldur\'s gate 3': 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/1086940/header.jpg',
    'helldivers 2': 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/553850/header.jpg',
    'black myth: wukong': 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/2358720/header.jpg',
    'call of duty': 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/1938090/header.jpg',
    'ea sports fc 25': 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/2669320/header.jpg',
    'ea sports fc 24': 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/2195250/header.jpg',
    'PUBG: BATTLEGROUNDS': 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/578080/header.jpg',
    'pubg: battlegrounds': 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/578080/header.jpg',
    'tom clancy\'s rainbow six siege': 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/359550/header.jpg',
    'diablo iv': 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/2344520/header.jpg',
    rust: 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/252490/header.jpg',
    'forza horizon 5': 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/1551360/header.jpg',
  };

  app.get('/api/games/cover', async (req: Request, res: Response) => {
    const rawTitle = String(req.query.title || '').trim();
    const rawAppId = String(req.query.appId || '').trim();
    if (!rawTitle && !rawAppId) {
      return res.json({ success: false, coverImageUrl: '' });
    }

    const cleanTitle = rawTitle
      .replace(/[™®©]/g, ' ')
      .replace(/\s*\((?:64-bit|32-bit|x64|x86|dx11|dx12|vulkan)\)\s*/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    const cacheKey = `${cleanTitle.toLowerCase()}|${rawAppId}`;
    const cached = gameCoverCache.get(cacheKey);
    if (cached) {
      return res.json({ success: true, coverImageUrl: cached });
    }

    const lowerTitle = cleanTitle.toLowerCase();
    for (const [key, url] of Object.entries(CURATED_GAME_COVERS)) {
      if (lowerTitle === key || lowerTitle.includes(key)) {
        gameCoverCache.set(cacheKey, url);
        return res.json({ success: true, coverImageUrl: url });
      }
    }

    const searchTerm = cleanTitle || rawAppId;
    if (searchTerm) {
      try {
        const searchUrl = `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(
          searchTerm
        )}&l=english&cc=US`;
        const resp = await fetch(searchUrl, {
          headers: { 'User-Agent': 'PCControlUltimate/2.5' },
        });
        if (resp.ok) {
          const data: any = await resp.json();
          const items = Array.isArray(data?.items) ? data.items : [];
          if (items.length > 0) {
            const matched =
              (rawAppId && items.find((it: any) => String(it.id) === rawAppId)) || items[0];
            const tinyImage = String(matched?.tiny_image || '');
            const foundId = String(matched?.id || rawAppId || '');
            let resolvedUrl = '';
            if (tinyImage) {
              resolvedUrl = tinyImage
                .replace(/capsule_231x87\.jpg/i, 'header.jpg')
                .replace(/capsule_sm_120\.jpg/i, 'header.jpg');
            } else if (/^\d+$/.test(foundId)) {
              resolvedUrl = `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${foundId}/header.jpg`;
            }
            if (resolvedUrl) {
              gameCoverCache.set(cacheKey, resolvedUrl);
              return res.json({ success: true, coverImageUrl: resolvedUrl });
            }
          }
        }
      } catch {
        // fallback below
      }
    }

    if (/^\d+$/.test(rawAppId)) {
      const fallbackUrl = `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${rawAppId}/header.jpg`;
      gameCoverCache.set(cacheKey, fallbackUrl);
      return res.json({ success: true, coverImageUrl: fallbackUrl });
    }

    return res.json({ success: false, coverImageUrl: '' });
  });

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

  // Real DNS Resolution benchmark endpoint (UDP Port 53 — multi-sample median across public & system DNS)
  app.get('/api/network/dns-benchmark', async (_req: Request, res: Response) => {
    const dns = await import('dns').then((m) => m.promises);

    interface DnsCandidate {
      id: string;
      provider: string;
      dnsIp: string;
      secondaryIp: string;
      isSystemDefault?: boolean;
      description: string;
    }

    const candidates: DnsCandidate[] = [
      {
        id: 'cloudflare',
        provider: 'Cloudflare',
        dnsIp: '1.1.1.1',
        secondaryIp: '1.0.0.1',
        description: 'Anycast global de baixa latência (foco em velocidade)',
      },
      {
        id: 'google',
        provider: 'Google Public DNS',
        dnsIp: '8.8.8.8',
        secondaryIp: '8.8.4.4',
        description: 'Rede global altamente estável e redundante',
      },
      {
        id: 'quad9',
        provider: 'Quad9 Security',
        dnsIp: '9.9.9.9',
        secondaryIp: '149.112.112.112',
        description: 'Roteamento Anycast com proteção contra domínios maliciosos',
      },
      {
        id: 'opendns',
        provider: 'Cisco OpenDNS',
        dnsIp: '208.67.222.222',
        secondaryIp: '208.67.220.220',
        description: 'Estabilidade corporativa com boa cobertura na América Latina',
      },
      {
        id: 'adguard',
        provider: 'AdGuard DNS',
        dnsIp: '94.140.14.14',
        secondaryIp: '94.140.15.15',
        description: 'Resolução limpa com bloqueio de rastreadores',
      },
      {
        id: 'system',
        provider: 'DNS Atual / Operadora',
        dnsIp: 'DHCP',
        secondaryIp: '',
        isSystemDefault: true,
        description: 'Configuração padrão atual do ambiente de rede',
      },
    ];

    const probeHosts = ['steampowered.com', 'riotgames.com', 'epicgames.com'];

    const testCandidate = async (candidate: DnsCandidate) => {
      const times: number[] = [];
      for (const host of probeHosts) {
        const start = performance.now();
        try {
          if (candidate.isSystemDefault) {
            await dns.resolve4(host);
          } else {
            const resolver = new dns.Resolver({ timeout: 2200, tries: 1 });
            resolver.setServers([candidate.dnsIp]);
            await resolver.resolve4(host);
          }
          times.push(Math.max(1, Math.round(performance.now() - start)));
        } catch {
          // probe failed
        }
      }

      if (times.length === 0) {
        return {
          id: candidate.id,
          provider: candidate.provider,
          dnsIp: candidate.dnsIp,
          secondaryIp: candidate.secondaryIp,
          description: candidate.description,
          resolveTimeMs: null,
          minMs: null,
          maxMs: null,
          successRatePercent: 0,
          status: 'Indisponível / Bloqueado',
          isSuccess: false,
          isSystemDefault: Boolean(candidate.isSystemDefault),
        };
      }

      times.sort((a, b) => a - b);
      const medianMs = times[Math.floor(times.length / 2)];
      return {
        id: candidate.id,
        provider: candidate.provider,
        dnsIp: candidate.dnsIp,
        secondaryIp: candidate.secondaryIp,
        description: candidate.description,
        resolveTimeMs: medianMs,
        minMs: times[0],
        maxMs: times[times.length - 1],
        successRatePercent: Math.round((times.length / probeHosts.length) * 100),
        status: `Resolvido (${times.length}/${probeHosts.length} domínios de jogos)`,
        isSuccess: true,
        isSystemDefault: Boolean(candidate.isSystemDefault),
      };
    };

    const results = await Promise.all(candidates.map(testCandidate));
    results.sort((a, b) => {
      if (a.resolveTimeMs === null && b.resolveTimeMs === null) return 0;
      if (a.resolveTimeMs === null) return 1;
      if (b.resolveTimeMs === null) return -1;
      return a.resolveTimeMs - b.resolveTimeMs;
    });

    const fastestPublic = results.find((r) => r.isSuccess && !r.isSystemDefault) || null;
    res.json({
      results,
      recommended: fastestPublic,
      testedDomains: probeHosts,
    });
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

  // Intelligent PC Assistant endpoint (Gemini multi-turn conversational engine)
  app.post('/api/ai/diagnose', async (req: Request, res: Response) => {
    try {
      const { hardwareData, userQuestion, userProfile, chatHistory } = req.body || {};
      const questionText = String(userQuestion || '').trim();

      if (!questionText) {
        return res.status(400).json({
          success: false,
          isOffline: false,
          response: 'Envie uma pergunta ou mensagem para iniciar a conversa.',
        });
      }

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
            }
          : null;

      if (!geminiApiKey || !ai) {
        return res.status(503).json({
          success: false,
          isOffline: true,
          response:
            'O serviço de IA na nuvem não está configurado no servidor no momento. Tente novamente em instantes.',
        });
      }

      const cpuName = hardwareData?.cpu?.name ? String(hardwareData.cpu.name).slice(0, 80) : '';
      const cpuLoad =
        typeof hardwareData?.cpu?.load === 'number' ? `${hardwareData.cpu.load.toFixed(0)}%` : 'N/D';
      const cpuTemp =
        hardwareData?.cpu?.temperatureAvailable && Number(hardwareData?.cpu?.temperature) > 0
          ? `${Number(hardwareData.cpu.temperature).toFixed(1)} °C`
          : 'indisponível';
      const gpuName = hardwareData?.gpu?.name ? String(hardwareData.gpu.name).slice(0, 80) : '';
      const gpuTemp =
        hardwareData?.gpu?.temperatureAvailable && Number(hardwareData?.gpu?.temperature) > 0
          ? `${Number(hardwareData.gpu.temperature).toFixed(1)} °C`
          : 'indisponível';
      const ramSummary =
        Number(hardwareData?.ram?.totalGB) > 0
          ? `${Number(hardwareData.ram.usedGB).toFixed(1)}/${Number(hardwareData.ram.totalGB).toFixed(1)} GB (${Number(hardwareData.ram.percentage).toFixed(0)}%)`
          : 'indisponível';
      const pawnIoNote =
        hardwareData?.cpu?.pawnIoDriverInstalled === false
          ? 'Driver térmico PawnIO ausente'
          : hardwareData?.cpu?.pawnIoDriverInstalled === true
          ? 'Driver PawnIO instalado'
          : 'status PawnIO desconhecido';

      const backgroundTelemetryLine = `CPU=${cpuName || 'N/D'} (uso ${cpuLoad}, temp ${cpuTemp}, ${pawnIoNote}) | GPU=${gpuName || 'N/D'} (temp ${gpuTemp}) | RAM=${ramSummary}`;

      const profileLine = safeProfile
        ? `Perfil do usuário (use apenas se relevante): nome="${safeProfile.displayName || 'não informado'}", foco="${safeProfile.usageFocus || 'geral'}", jogos="${safeProfile.favoriteGames || 'não informados'}", hardware="${safeProfile.hardwareNotes || 'não informado'}", preferências="${safeProfile.assistantCustomInstructions || 'nenhuma'}".`
        : '';

      const systemInstruction = [
        'Você é o Assistente de IA do PC Control Ultimate.',
        'REGRAS ESTRITAS DE RESPOSTA:',
        '1. Seja direto ao ponto, natural e responda EXCLUSIVAMENTE ao que o usuário perguntou, no mesmo idioma dele.',
        '2. NÃO despeje dados de telemetria (CPU, GPU, RAM, temperaturas), listas de abas do aplicativo ou recomendações não solicitadas.',
        '3. Se o usuário apenas cumprimentar (ex.: "olá", "oi", "bom dia", "tudo bem"), responda de forma curta e humana em 1 frase e pergunte como ajudar — sem citar números do PC.',
        '4. Só mencione temperaturas, uso de CPU/GPU/RAM ou o driver PawnIO se o usuário perguntar explicitamente sobre desempenho, hardware, sensores, temperatura ou diagnóstico do PC.',
        '5. Nunca invente valores de sensores indisponíveis e nunca recomende desativar Windows Defender, Firewall ou atualizações críticas de segurança.',
        '6. Você pode responder dúvidas técnicas, de jogos, Windows, hardware ou perguntas gerais de forma clara e objetiva.',
        profileLine,
        `Contexto silencioso dos sensores (NÃO citar a menos que o usuário pergunte sobre o PC): ${backgroundTelemetryLine}`,
      ]
        .filter(Boolean)
        .join('\n');

      // Build clean alternating multi-turn contents array (skip errors/empty turns)
      const contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];
      if (Array.isArray(chatHistory)) {
        const recent = chatHistory.slice(-14);
        for (const item of recent) {
          if (item?.isError) continue;
          const text = String(item?.text || '').trim().slice(0, 3000);
          if (!text) continue;
          if (
            text.startsWith('Não foi possível obter resposta') ||
            text.startsWith('Serviço de IA temporariamente indisponível')
          ) {
            continue;
          }
          const role: 'user' | 'model' = item?.role === 'user' ? 'user' : 'model';
          // Gemini requires the conversation to begin with a user turn
          if (contents.length === 0 && role === 'model') continue;
          const prev = contents[contents.length - 1];
          if (prev && prev.role === role) {
            prev.parts[0].text += `\n${text}`;
          } else {
            contents.push({ role, parts: [{ text }] });
          }
        }
      }

      // Append current user turn (avoid duplicating if client already included it at the tail)
      const lastTurn = contents[contents.length - 1];
      if (!lastTurn || lastTurn.role !== 'user' || lastTurn.parts[0].text.trim() !== questionText) {
        if (lastTurn && lastTurn.role === 'user') {
          lastTurn.parts[0].text = `${lastTurn.parts[0].text}\n${questionText}`;
        } else {
          contents.push({ role: 'user', parts: [{ text: questionText }] });
        }
      }

      const callGemini = async (payloadContents: typeof contents) => {
        return ai!.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: payloadContents,
          config: {
            systemInstruction,
            thinkingConfig: {
              thinkingLevel: ThinkingLevel.LOW,
            },
          },
        });
      };

      let response;
      try {
        response = await callGemini(contents);
      } catch (firstErr: any) {
        console.warn('[PC CONTROL ULTIMATE] /api/ai/diagnose first attempt failed, retrying:', firstErr?.message || firstErr);
        await new Promise((r) => setTimeout(r, 650));
        // On retry, trim history to last 4 turns in case earlier history triggered an issue
        const trimmedContents =
          contents.length > 5
            ? contents.slice(-5).filter((c, i) => !(i === 0 && c.role === 'model'))
            : contents;
        const safeRetryContents =
          trimmedContents.length > 0 && trimmedContents[trimmedContents.length - 1].role === 'user'
            ? trimmedContents
            : [{ role: 'user' as const, parts: [{ text: questionText }] }];
        response = await callGemini(safeRetryContents);
      }

      const responseText = (response.text || '').trim();
      if (!responseText) {
        return res.status(502).json({
          success: false,
          isOffline: false,
          response: 'A IA retornou uma resposta vazia. Tente reformular sua pergunta.',
        });
      }

      return res.json({
        success: true,
        isOffline: false,
        response: responseText,
      });
    } catch (err: any) {
      console.error('[PC CONTROL ULTIMATE] /api/ai/diagnose error:', err?.message || err);
      return res.status(502).json({
        success: false,
        isOffline: false,
        response:
          'Não foi possível obter resposta da IA na nuvem agora. Verifique sua conexão e tente novamente em alguns segundos.',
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

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace PCControlUltimate.Windows.Services;

public record ExtendedCleanerCategory(
    string CategoryKey,
    string GroupName,
    string NamePt,
    string DescriptionPt,
    IReadOnlyList<string> TargetPaths,
    bool RequiresAdminUac,
    bool IsSafeByDefault
);

public record CleanupCandidateFile(
    string FullPath,
    string FileName,
    string CategoryKey,
    long SizeBytes,
    DateTime LastModifiedUtc,
    bool IsExcluded,
    string? ExclusionReason = null
);

public record ExtendedCleanerScanSummary(
    string CategoryKey,
    string GroupName,
    string NamePt,
    string DescriptionPt,
    long EstimatedBytes,
    int CandidateFilesCount,
    int ExcludedFilesCount,
    int SkippedSymlinksCount,
    bool IsAvailableOnSystem,
    IReadOnlyList<string> ResolvedPaths
);

public record CleanupReceipt(
    string ReceiptId,
    DateTime ExecutedAtUtc,
    string ScopeDescription,
    IReadOnlyList<string> CategoriesOrTargets,
    long FreedBytes,
    int DeletedFilesCount,
    int SkippedLockedCount,
    int SkippedExcludedCount,
    int SkippedSymlinksCount,
    string Status,
    IReadOnlyList<string> RemovedSamples,
    IReadOnlyList<string> IgnoredSamples,
    IReadOnlyList<string> Errors
);

public record DiskVolumeOverview(
    string Name,
    string VolumeLabel,
    string DriveFormat,
    double TotalGb,
    double UsedGb,
    double FreeGb,
    double UsagePercent,
    bool IsSystemDrive
);

public record DiskCategoryBreakdown(
    string Category,
    long TotalBytes,
    int FileCount,
    double Percentage
);

public record DiskFolderUsageEntry(
    string FolderPath,
    string FolderName,
    long TotalBytes,
    int FileCount
);

public record LargeFileEntry(
    string FullPath,
    string FileName,
    string Extension,
    long SizeBytes,
    DateTime LastModifiedUtc,
    bool IsProtectedPath
);

public record EmptyFolderEntry(
    string FullPath,
    string FolderName,
    DateTime LastModifiedUtc,
    bool CanDeleteSafely
);

public record DuplicateFileItem(
    string FullPath,
    string FileName,
    DateTime LastModifiedUtc,
    bool IsProtectedPath
);

public record DuplicateFileGroup(
    string Sha256Hash,
    long FileSizeBytes,
    long WastedBytes,
    IReadOnlyList<DuplicateFileItem> Files
);

public record DiskSpaceAnalysisReport(
    string RootPath,
    DateTime ScannedAtUtc,
    long TotalScannedBytes,
    int TotalFilesScanned,
    int SkippedDirectoriesCount,
    IReadOnlyList<DiskCategoryBreakdown> Categories,
    IReadOnlyList<DiskFolderUsageEntry> TopFolders,
    IReadOnlyList<LargeFileEntry> LargeFiles,
    IReadOnlyList<EmptyFolderEntry> EmptyFolders,
    IReadOnlyList<string> Warnings
);

public record DiskUsageHistoryPoint(
    DateTime RecordedAtUtc,
    string DriveName,
    double TotalGb,
    double UsedGb,
    double FreeGb,
    double UsagePercent
);

/// <summary>
/// Kudu-inspired Smart Cleaner & Disk Analyzer (Blocks A & G):
/// - Scans browser, application, launcher/game caches, logs, and crash dumps without touching personal files, cookies, passwords, or game saves.
/// - Supports file-by-file preview, selective deletion, persistent user exclusion rules, and detailed cleanup receipts.
/// - Provides disk space breakdown by category, top heavy folders, large files, empty folders, two-phase SHA-256 duplicate finder, and storage usage history.
/// </summary>
public static class SmartCleanerAndDiskAnalyzerService
{
    private static readonly object StoreLock = new();
    private static readonly JsonSerializerOptions JsonOptions = new() { WriteIndented = true };

    private static string DefaultDataDirectory => PCControlUltimate.Core.AppDataDirectoryResolver.GetAppDataRoot();

    public static string ExclusionsFilePath => Path.Combine(DefaultDataDirectory, "cleaner_exclusions.json");
    public static string ReceiptsFilePath => Path.Combine(DefaultDataDirectory, "cleanup_receipts.json");
    public static string DiskHistoryFilePath => Path.Combine(DefaultDataDirectory, "disk_usage_history.json");

    private static readonly string[] ProtectedSaveSegments =
    {
        "saved games",
        "my games",
        "savegames",
        "saves",
        "userdata",
        "profiles",
        "bookmarks",
        "login data",
        "cookies"
    };

    public static IReadOnlyList<ExtendedCleanerCategory> GetExtendedCleanerCategories()
    {
        string localApp = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        string programFilesX86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
        string programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        string windowsDir = Environment.GetFolderPath(Environment.SpecialFolder.Windows);

        var list = new List<ExtendedCleanerCategory>
        {
            new(
                "browser-chrome-cache",
                "Navegadores",
                "Cache do Google Chrome",
                "Remove apenas arquivos de cache de páginas e mídia (Cache / Code Cache / GPUCache). Favoritos, senhas e cookies não são tocados.",
                BuildChromiumCachePaths(Path.Combine(localApp, "Google", "Chrome", "User Data")),
                false,
                true
            ),
            new(
                "browser-edge-cache",
                "Navegadores",
                "Cache do Microsoft Edge",
                "Remove apenas arquivos temporários de cache do Edge. Histórico, cookies e sessões permanecem intactos.",
                BuildChromiumCachePaths(Path.Combine(localApp, "Microsoft", "Edge", "User Data")),
                false,
                true
            ),
            new(
                "browser-brave-cache",
                "Navegadores",
                "Cache do Brave Browser",
                "Limpa somente pastas de cache do Brave, preservando perfis, extensões e credenciais.",
                BuildChromiumCachePaths(Path.Combine(localApp, "BraveSoftware", "Brave-Browser", "User Data")),
                false,
                true
            ),
            new(
                "browser-opera-cache",
                "Navegadores",
                "Cache do Opera / Opera GX",
                "Remove caches de navegação do Opera e Opera GX sem alterar favoritos ou contas.",
                new[]
                {
                    Path.Combine(localApp, "Opera Software", "Opera GX Stable", "Cache"),
                    Path.Combine(localApp, "Opera Software", "Opera GX Stable", "System Cache"),
                    Path.Combine(localApp, "Opera Software", "Opera Stable", "Cache"),
                },
                false,
                true
            ),
            new(
                "browser-firefox-cache",
                "Navegadores",
                "Cache do Mozilla Firefox",
                "Remove exclusivamente subpastas cache2\\entries dos perfis do Firefox, sem afetar favoritos ou senhas.",
                DiscoverFirefoxCachePaths(Path.Combine(localApp, "Mozilla", "Firefox", "Profiles")),
                false,
                true
            ),
            new(
                "app-discord-cache",
                "Aplicativos",
                "Cache do Discord",
                "Limpa imagens e arquivos em cache do cliente Discord (Cache / Code Cache / GPUCache).",
                new[]
                {
                    Path.Combine(appData, "discord", "Cache", "Cache_Data"),
                    Path.Combine(appData, "discord", "Code Cache"),
                    Path.Combine(appData, "discord", "GPUCache"),
                },
                false,
                true
            ),
            new(
                "app-vscode-cache",
                "Aplicativos",
                "Cache do Visual Studio Code",
                "Remove caches temporários e CachedData do VS Code sem tocar em extensões ou configurações.",
                new[]
                {
                    Path.Combine(appData, "Code", "Cache", "Cache_Data"),
                    Path.Combine(appData, "Code", "CachedData"),
                    Path.Combine(appData, "Code", "GPUCache"),
                },
                false,
                true
            ),
            new(
                "game-steam-cache",
                "Jogos & Launchers",
                "Cache Web & HTML do Steam",
                "Limpa cache do navegador interno do Steam (htmlcache / httpcache). Jogos instalados e saves não são alterados.",
                new[]
                {
                    Path.Combine(localApp, "Steam", "htmlcache", "Cache"),
                    Path.Combine(localApp, "Steam", "htmlcache", "Code Cache"),
                    Path.Combine(programFilesX86, "Steam", "appcache", "httpcache"),
                },
                false,
                true
            ),
            new(
                "game-epic-cache",
                "Jogos & Launchers",
                "Cache Web da Epic Games",
                "Remove webcache temporário do Epic Games Launcher sem afetar bibliotecas ou saves.",
                new[]
                {
                    Path.Combine(localApp, "EpicGamesLauncher", "Saved", "webcache"),
                    Path.Combine(localApp, "EpicGamesLauncher", "Saved", "webcache_4430"),
                    Path.Combine(localApp, "EpicGamesLauncher", "Saved", "Logs"),
                },
                false,
                true
            ),
            new(
                "game-launchers-other",
                "Jogos & Launchers",
                "Caches da Ubisoft Connect & EA App",
                "Remove caches de interface e logs temporários da Ubisoft Connect e EA App.",
                new[]
                {
                    Path.Combine(localApp, "Ubisoft Game Launcher", "cache"),
                    Path.Combine(localApp, "Electronic Arts", "EA Desktop", "cache"),
                    Path.Combine(programFiles, "Ubisoft", "Ubisoft Game Launcher", "cache"),
                },
                false,
                true
            ),
            new(
                "gpu-vendor-shader-cache",
                "Jogos & Launchers",
                "Caches de Shaders NVIDIA & AMD",
                "Remove caches compilados DXCache/GLCache de GPU. Jogos recompilarão shaders na próxima abertura.",
                new[]
                {
                    Path.Combine(localApp, "NVIDIA", "DXCache"),
                    Path.Combine(localApp, "NVIDIA", "GLCache"),
                    Path.Combine(localApp, "AMD", "DxCache"),
                    Path.Combine(localApp, "AMD", "GLCache"),
                },
                false,
                true
            ),
            new(
                "logs-crash-dumps",
                "Logs & Falhas",
                "Relatórios de Crash & Dumps Locais",
                "Identifica despejos de memória (.dmp) em CrashDumps do usuário e logs temporários antigos.",
                new[]
                {
                    Path.Combine(localApp, "CrashDumps"),
                    Path.Combine(windowsDir, "Logs", "CBS"),
                },
                false,
                true
            ),
        };

        return list;
    }

    private static IReadOnlyList<string> BuildChromiumCachePaths(string userDataRoot)
    {
        var paths = new List<string>
        {
            Path.Combine(userDataRoot, "Default", "Cache", "Cache_Data"),
            Path.Combine(userDataRoot, "Default", "Code Cache"),
            Path.Combine(userDataRoot, "Default", "GPUCache"),
        };

        try
        {
            if (Directory.Exists(userDataRoot))
            {
                foreach (var profileDir in Directory.EnumerateDirectories(userDataRoot, "Profile *"))
                {
                    paths.Add(Path.Combine(profileDir, "Cache", "Cache_Data"));
                    paths.Add(Path.Combine(profileDir, "Code Cache"));
                }
            }
        }
        catch { }

        return paths;
    }

    private static IReadOnlyList<string> DiscoverFirefoxCachePaths(string profilesRoot)
    {
        var paths = new List<string>();
        try
        {
            if (Directory.Exists(profilesRoot))
            {
                foreach (var profileDir in Directory.EnumerateDirectories(profilesRoot))
                {
                    string cacheEntries = Path.Combine(profileDir, "cache2", "entries");
                    if (Directory.Exists(cacheEntries))
                    {
                        paths.Add(cacheEntries);
                    }
                }
            }
        }
        catch { }
        return paths;
    }

    public static IReadOnlyList<string> GetExclusions(string? customFilePath = null)
    {
        string path = customFilePath ?? ExclusionsFilePath;
        lock (StoreLock)
        {
            try
            {
                if (!File.Exists(path)) return Array.Empty<string>();
                var items = JsonSerializer.Deserialize<List<string>>(File.ReadAllText(path));
                return items?.Where(s => !string.IsNullOrWhiteSpace(s))
                    .Select(s => s.Trim())
                    .Distinct(StringComparer.OrdinalIgnoreCase)
                    .ToList() ?? new List<string>();
            }
            catch
            {
                return Array.Empty<string>();
            }
        }
    }

    public static (bool Success, IReadOnlyList<string> Exclusions, string? Error) AddExclusion(
        string patternOrPath,
        string? customFilePath = null)
    {
        if (string.IsNullOrWhiteSpace(patternOrPath))
            return (false, GetExclusions(customFilePath), "Informe um caminho ou padrão válido para exclusão.");

        string trimmed = patternOrPath.Trim();
        if (trimmed.Length > 260)
            return (false, GetExclusions(customFilePath), "Regra de exclusão excede 260 caracteres.");

        string path = customFilePath ?? ExclusionsFilePath;
        lock (StoreLock)
        {
            var current = GetExclusions(path).ToList();
            if (!current.Contains(trimmed, StringComparer.OrdinalIgnoreCase))
            {
                current.Add(trimmed);
                PersistJson(path, current);
            }
            return (true, current, null);
        }
    }

    public static (bool Success, IReadOnlyList<string> Exclusions) RemoveExclusion(
        string patternOrPath,
        string? customFilePath = null)
    {
        string path = customFilePath ?? ExclusionsFilePath;
        lock (StoreLock)
        {
            var current = GetExclusions(path)
                .Where(item => !string.Equals(item, patternOrPath?.Trim(), StringComparison.OrdinalIgnoreCase))
                .ToList();
            PersistJson(path, current);
            return (true, current);
        }
    }

    public static bool IsExcludedByRules(string fullPath, IReadOnlyList<string> rules)
    {
        if (string.IsNullOrWhiteSpace(fullPath)) return true;

        string normalized = fullPath.Replace('\\', '/');
        foreach (var protectedSegment in ProtectedSaveSegments)
        {
            if (normalized.Contains($"/{protectedSegment}/", StringComparison.OrdinalIgnoreCase))
                return true;
        }

        foreach (var rule in rules)
        {
            if (string.IsNullOrWhiteSpace(rule)) continue;
            string r = rule.Trim().Replace('\\', '/');
            if (r.StartsWith("*.", StringComparison.Ordinal))
            {
                string ext = r.Substring(1);
                if (normalized.EndsWith(ext, StringComparison.OrdinalIgnoreCase))
                    return true;
            }
            else if (normalized.Equals(r, StringComparison.OrdinalIgnoreCase) ||
                     normalized.StartsWith(r.TrimEnd('/') + "/", StringComparison.OrdinalIgnoreCase) ||
                     normalized.Contains(r, StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
        }

        return false;
    }

    public static IReadOnlyList<ExtendedCleanerScanSummary> ScanAllExtendedCategories(
        string? exclusionsFilePath = null,
        CancellationToken cancellationToken = default)
    {
        var exclusions = GetExclusions(exclusionsFilePath);
        var results = new List<ExtendedCleanerScanSummary>();

        foreach (var cat in GetExtendedCleanerCategories())
        {
            cancellationToken.ThrowIfCancellationRequested();
            long totalBytes = 0;
            int candidateCount = 0;
            int excludedCount = 0;
            int symlinksCount = 0;
            var existingPaths = new List<string>();

            foreach (var dirPath in cat.TargetPaths)
            {
                if (string.IsNullOrWhiteSpace(dirPath) || !Directory.Exists(dirPath)) continue;
                if (!DiskCleanerEngine.IsPathSafe(dirPath)) continue;

                existingPaths.Add(dirPath);
                ScanDirectoryMetrics(dirPath, exclusions, ref totalBytes, ref candidateCount, ref excludedCount, ref symlinksCount, cancellationToken);
            }

            results.Add(new ExtendedCleanerScanSummary(
                cat.CategoryKey,
                cat.GroupName,
                cat.NamePt,
                cat.DescriptionPt,
                totalBytes,
                candidateCount,
                excludedCount,
                symlinksCount,
                existingPaths.Count > 0,
                existingPaths
            ));
        }

        return results;
    }

    public static IReadOnlyList<CleanupCandidateFile> PreviewCategoryFiles(
        string categoryKey,
        int maxItems = 150,
        string? exclusionsFilePath = null,
        IReadOnlyList<string>? overridePathsForTesting = null)
    {
        var exclusions = GetExclusions(exclusionsFilePath);
        IReadOnlyList<string> targetPaths;

        if (overridePathsForTesting != null)
        {
            targetPaths = overridePathsForTesting;
        }
        else
        {
            string? corePath = DiskCleanerEngine.GetCategoryPath(categoryKey);
            if (!string.IsNullOrWhiteSpace(corePath))
            {
                targetPaths = new[] { corePath };
            }
            else
            {
                var ext = GetExtendedCleanerCategories()
                    .FirstOrDefault(c => string.Equals(c.CategoryKey, categoryKey, StringComparison.OrdinalIgnoreCase));
                targetPaths = ext?.TargetPaths ?? Array.Empty<string>();
            }
        }

        var files = new List<CleanupCandidateFile>();
        int limit = Math.Clamp(maxItems, 1, 500);

        foreach (var root in targetPaths)
        {
            if (string.IsNullOrWhiteSpace(root) || !Directory.Exists(root)) continue;
            if (!DiskCleanerEngine.IsPathSafe(root)) continue;
            CollectPreviewFiles(root, categoryKey, exclusions, files, limit);
            if (files.Count >= limit) break;
        }

        return files.OrderByDescending(f => f.SizeBytes).Take(limit).ToList();
    }

    public static CleanupReceipt DeleteSelectedFiles(
        IEnumerable<string> filePaths,
        bool userConfirmed,
        string scopeDescription = "Exclusão seletiva confirmada pelo usuário",
        string? exclusionsFilePath = null,
        string? receiptsFilePath = null,
        IReadOnlyList<string>? allowedBaseRootsForTesting = null)
    {
        var paths = (filePaths ?? Array.Empty<string>())
            .Where(p => !string.IsNullOrWhiteSpace(p))
            .Select(p => p.Trim())
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();

        if (!userConfirmed)
        {
            return new CleanupReceipt(
                Guid.NewGuid().ToString("N")[..12],
                DateTime.UtcNow,
                scopeDescription,
                paths.Take(10).ToList(),
                0, 0, 0, 0, 0,
                "Blocked",
                Array.Empty<string>(),
                Array.Empty<string>(),
                new[] { "Confirmação explícita do usuário é obrigatória antes de excluir arquivos." }
            );
        }

        var exclusions = GetExclusions(exclusionsFilePath);
        var allowedRoots = allowedBaseRootsForTesting ?? BuildAllAuthorizedCleanerRoots();

        long freedBytes = 0;
        int deletedCount = 0;
        int skippedLocked = 0;
        int skippedExcluded = 0;
        int skippedSymlinks = 0;
        var removedSamples = new List<string>();
        var ignoredSamples = new List<string>();
        var errors = new List<string>();

        foreach (var rawPath in paths)
        {
            if (rawPath.Contains(".."))
            {
                skippedExcluded++;
                errors.Add($"Caminho rejeitado por travessia: {rawPath}");
                continue;
            }

            string fullPath;
            try
            {
                fullPath = Path.GetFullPath(rawPath);
            }
            catch (Exception ex)
            {
                errors.Add($"Caminho inválido '{rawPath}': {ex.Message}");
                continue;
            }

            if (!DiskCleanerEngine.IsPathSafe(fullPath))
            {
                skippedExcluded++;
                errors.Add($"Caminho protegido bloqueado: {fullPath}");
                continue;
            }

            bool insideAuthorizedRoot = allowedRoots.Any(root => IsStrictlyInsideDirectory(fullPath, root));
            if (!insideAuthorizedRoot)
            {
                skippedExcluded++;
                errors.Add($"Arquivo fora das áreas autorizadas de limpeza: {fullPath}");
                continue;
            }

            if (IsExcludedByRules(fullPath, exclusions))
            {
                skippedExcluded++;
                if (ignoredSamples.Count < 40) ignoredSamples.Add($"[EXCLUSÃO] {fullPath}");
                continue;
            }

            if (!File.Exists(fullPath))
            {
                continue;
            }

            var fileInfo = new FileInfo(fullPath);
            if (DiskCleanerEngine.IsReparsePointOrSymlink(fileInfo))
            {
                skippedSymlinks++;
                if (ignoredSamples.Count < 40) ignoredSamples.Add($"[LINK PRESERVADO] {fullPath}");
                continue;
            }

            try
            {
                long size = fileInfo.Length;
                fileInfo.Delete();
                freedBytes += size;
                deletedCount++;
                if (removedSamples.Count < 40) removedSamples.Add(fullPath);
            }
            catch (IOException)
            {
                skippedLocked++;
                if (ignoredSamples.Count < 40) ignoredSamples.Add($"[EM USO] {fullPath}");
            }
            catch (UnauthorizedAccessException)
            {
                skippedLocked++;
                if (ignoredSamples.Count < 40) ignoredSamples.Add($"[PERMISSÃO] {fullPath}");
            }
            catch (Exception ex)
            {
                errors.Add($"Erro ao remover '{Path.GetFileName(fullPath)}': {ex.Message}");
            }
        }

        string status = errors.Count > 0 && deletedCount == 0
            ? "Failed"
            : (skippedLocked > 0 || skippedExcluded > 0 || skippedSymlinks > 0 || errors.Count > 0)
                ? (deletedCount > 0 ? "Partial" : "NothingToClean")
                : (deletedCount > 0 ? "Completed" : "NothingToClean");

        var receipt = new CleanupReceipt(
            Guid.NewGuid().ToString("N")[..12],
            DateTime.UtcNow,
            scopeDescription,
            paths.Take(20).ToList(),
            freedBytes,
            deletedCount,
            skippedLocked,
            skippedExcluded,
            skippedSymlinks,
            status,
            removedSamples,
            ignoredSamples,
            errors
        );

        RecordReceipt(receipt, receiptsFilePath);
        return receipt;
    }

    public static CleanupReceipt PurgeExtendedCategory(
        string categoryKey,
        bool userConfirmed,
        string? exclusionsFilePath = null,
        string? receiptsFilePath = null)
    {
        var category = GetExtendedCleanerCategories()
            .FirstOrDefault(c => string.Equals(c.CategoryKey, categoryKey, StringComparison.OrdinalIgnoreCase));

        if (category == null)
        {
            return new CleanupReceipt(
                Guid.NewGuid().ToString("N")[..12],
                DateTime.UtcNow,
                $"Categoria desconhecida: {categoryKey}",
                new[] { categoryKey },
                0, 0, 0, 0, 0,
                "Failed",
                Array.Empty<string>(),
                Array.Empty<string>(),
                new[] { $"Categoria '{categoryKey}' não pertence ao catálogo autorizado." }
            );
        }

        if (!userConfirmed)
        {
            return new CleanupReceipt(
                Guid.NewGuid().ToString("N")[..12],
                DateTime.UtcNow,
                category.NamePt,
                new[] { categoryKey },
                0, 0, 0, 0, 0,
                "Blocked",
                Array.Empty<string>(),
                Array.Empty<string>(),
                new[] { "Confirmação explícita obrigatória antes de limpar esta categoria." }
            );
        }

        var exclusions = GetExclusions(exclusionsFilePath);
        long freedBytes = 0;
        int deletedCount = 0;
        int skippedLocked = 0;
        int skippedExcluded = 0;
        int skippedSymlinks = 0;
        var removedSamples = new List<string>();
        var ignoredSamples = new List<string>();
        var errors = new List<string>();

        foreach (var rawRoot in category.TargetPaths)
        {
            if (string.IsNullOrWhiteSpace(rawRoot) || !Directory.Exists(rawRoot)) continue;
            if (!DiskCleanerEngine.IsPathSafe(rawRoot))
            {
                skippedExcluded++;
                continue;
            }

            var rootInfo = new DirectoryInfo(rawRoot);
            if (DiskCleanerEngine.IsReparsePointOrSymlink(rootInfo))
            {
                skippedSymlinks++;
                continue;
            }

            PurgeExtendedDirectoryRecursiveSafe(
                rootInfo,
                Path.GetFullPath(rawRoot),
                isRoot: true,
                exclusions,
                ref freedBytes,
                ref deletedCount,
                ref skippedLocked,
                ref skippedExcluded,
                ref skippedSymlinks,
                removedSamples,
                ignoredSamples,
                errors
            );
        }

        string status = errors.Count > 0 && deletedCount == 0
            ? "Failed"
            : (skippedLocked > 0 || skippedExcluded > 0 || skippedSymlinks > 0 || errors.Count > 0)
                ? (deletedCount > 0 ? "Partial" : "NothingToClean")
                : (deletedCount > 0 ? "Completed" : "NothingToClean");

        var receipt = new CleanupReceipt(
            Guid.NewGuid().ToString("N")[..12],
            DateTime.UtcNow,
            category.NamePt,
            new[] { categoryKey },
            freedBytes,
            deletedCount,
            skippedLocked,
            skippedExcluded,
            skippedSymlinks,
            status,
            removedSamples,
            ignoredSamples,
            errors
        );

        RecordReceipt(receipt, receiptsFilePath);
        return receipt;
    }

    private static void PurgeExtendedDirectoryRecursiveSafe(
        DirectoryInfo currentDir,
        string canonicalRoot,
        bool isRoot,
        IReadOnlyList<string> exclusions,
        ref long freedBytes,
        ref int deletedCount,
        ref int skippedLocked,
        ref int skippedExcluded,
        ref int skippedSymlinks,
        List<string> removedSamples,
        List<string> ignoredSamples,
        List<string> errors)
    {
        try
        {
            if (DiskCleanerEngine.IsReparsePointOrSymlink(currentDir))
            {
                skippedSymlinks++;
                return;
            }

            if (!isRoot && !IsStrictlyInsideDirectory(currentDir.FullName, canonicalRoot))
            {
                skippedExcluded++;
                return;
            }

            foreach (var file in currentDir.EnumerateFiles())
            {
                try
                {
                    if (DiskCleanerEngine.IsReparsePointOrSymlink(file))
                    {
                        skippedSymlinks++;
                        continue;
                    }
                    if (!DiskCleanerEngine.IsPathSafe(file.FullName) || IsExcludedByRules(file.FullName, exclusions))
                    {
                        skippedExcluded++;
                        if (ignoredSamples.Count < 40) ignoredSamples.Add($"[EXCLUSÃO] {file.FullName}");
                        continue;
                    }

                    long size = file.Length;
                    string fullName = file.FullName;
                    file.Delete();
                    freedBytes += size;
                    deletedCount++;
                    if (removedSamples.Count < 40) removedSamples.Add(fullName);
                }
                catch (IOException)
                {
                    skippedLocked++;
                    if (ignoredSamples.Count < 40) ignoredSamples.Add($"[EM USO] {file.FullName}");
                }
                catch (UnauthorizedAccessException)
                {
                    skippedLocked++;
                    if (ignoredSamples.Count < 40) ignoredSamples.Add($"[PERMISSÃO] {file.FullName}");
                }
                catch (Exception ex)
                {
                    if (errors.Count < 50) errors.Add($"Erro ao remover '{file.Name}': {ex.Message}");
                }
            }

            foreach (var subDir in currentDir.EnumerateDirectories())
            {
                try
                {
                    if (DiskCleanerEngine.IsReparsePointOrSymlink(subDir))
                    {
                        skippedSymlinks++;
                        continue;
                    }
                    if (!DiskCleanerEngine.IsPathSafe(subDir.FullName) || IsExcludedByRules(subDir.FullName, exclusions))
                    {
                        skippedExcluded++;
                        continue;
                    }

                    PurgeExtendedDirectoryRecursiveSafe(
                        subDir,
                        canonicalRoot,
                        isRoot: false,
                        exclusions,
                        ref freedBytes,
                        ref deletedCount,
                        ref skippedLocked,
                        ref skippedExcluded,
                        ref skippedSymlinks,
                        removedSamples,
                        ignoredSamples,
                        errors
                    );

                    if (!subDir.EnumerateFileSystemInfos().Any())
                    {
                        subDir.Delete(false);
                    }
                }
                catch
                {
                    skippedLocked++;
                }
            }
        }
        catch
        {
            skippedLocked++;
        }
    }

    public static void RecordReceipt(CleanupReceipt receipt, string? customFilePath = null)
    {
        string path = customFilePath ?? ReceiptsFilePath;
        lock (StoreLock)
        {
            var list = GetCleanupHistory(path).ToList();
            list.Insert(0, receipt);
            if (list.Count > 200) list = list.Take(200).ToList();
            PersistJson(path, list);
        }
    }

    public static IReadOnlyList<CleanupReceipt> GetCleanupHistory(string? customFilePath = null)
    {
        string path = customFilePath ?? ReceiptsFilePath;
        lock (StoreLock)
        {
            try
            {
                if (!File.Exists(path)) return Array.Empty<CleanupReceipt>();
                return JsonSerializer.Deserialize<List<CleanupReceipt>>(File.ReadAllText(path)) ?? new List<CleanupReceipt>();
            }
            catch
            {
                return Array.Empty<CleanupReceipt>();
            }
        }
    }

    public static IReadOnlyList<DiskVolumeOverview> AnalyzeStorageOverview(
        bool recordHistory = true,
        string? historyFilePath = null)
    {
        var volumes = new List<DiskVolumeOverview>();
        string? sysDrive = Environment.GetEnvironmentVariable("SystemDrive");

        try
        {
            foreach (var drive in DriveInfo.GetDrives())
            {
                if (!drive.IsReady || drive.DriveType != DriveType.Fixed || drive.TotalSize <= 0)
                    continue;

                double totalGb = Math.Round(drive.TotalSize / (1024.0 * 1024.0 * 1024.0), 2);
                double freeGb = Math.Round(drive.AvailableFreeSpace / (1024.0 * 1024.0 * 1024.0), 2);
                double usedGb = Math.Round(Math.Max(0, totalGb - freeGb), 2);
                double pct = totalGb > 0 ? Math.Round((usedGb / totalGb) * 100.0, 1) : 0;
                bool isSys = !string.IsNullOrWhiteSpace(sysDrive)
                    ? drive.Name.StartsWith(sysDrive, StringComparison.OrdinalIgnoreCase)
                    : drive.Name.Equals("/", StringComparison.Ordinal) || drive.Name.StartsWith("C:", StringComparison.OrdinalIgnoreCase);

                volumes.Add(new DiskVolumeOverview(
                    drive.Name,
                    string.IsNullOrWhiteSpace(drive.VolumeLabel) ? "Disco Local" : drive.VolumeLabel,
                    drive.DriveFormat,
                    totalGb,
                    usedGb,
                    freeGb,
                    pct,
                    isSys
                ));
            }
        }
        catch { }

        if (recordHistory && volumes.Count > 0)
        {
            RecordDiskUsageHistory(volumes, historyFilePath);
        }

        return volumes;
    }

    public static void RecordDiskUsageHistory(IEnumerable<DiskVolumeOverview> volumes, string? customFilePath = null)
    {
        string path = customFilePath ?? DiskHistoryFilePath;
        lock (StoreLock)
        {
            var history = GetDiskUsageHistory(path).ToList();
            var now = DateTime.UtcNow;
            foreach (var vol in volumes)
            {
                history.Insert(0, new DiskUsageHistoryPoint(now, vol.Name, vol.TotalGb, vol.UsedGb, vol.FreeGb, vol.UsagePercent));
            }
            if (history.Count > 180) history = history.Take(180).ToList();
            PersistJson(path, history);
        }
    }

    public static IReadOnlyList<DiskUsageHistoryPoint> GetDiskUsageHistory(string? customFilePath = null)
    {
        string path = customFilePath ?? DiskHistoryFilePath;
        lock (StoreLock)
        {
            try
            {
                if (!File.Exists(path)) return Array.Empty<DiskUsageHistoryPoint>();
                return JsonSerializer.Deserialize<List<DiskUsageHistoryPoint>>(File.ReadAllText(path)) ?? new List<DiskUsageHistoryPoint>();
            }
            catch
            {
                return Array.Empty<DiskUsageHistoryPoint>();
            }
        }
    }

    public static DiskSpaceAnalysisReport AnalyzeDirectorySpace(
        string rootPath,
        int maxDepth = 4,
        long largeFileThresholdBytes = 100L * 1024 * 1024,
        int maxFilesToScan = 25000,
        CancellationToken cancellationToken = default)
    {
        var warnings = new List<string>();
        if (string.IsNullOrWhiteSpace(rootPath) || rootPath.Contains("..") || !Directory.Exists(rootPath))
        {
            return new DiskSpaceAnalysisReport(
                rootPath ?? string.Empty,
                DateTime.UtcNow,
                0, 0, 0,
                Array.Empty<DiskCategoryBreakdown>(),
                Array.Empty<DiskFolderUsageEntry>(),
                Array.Empty<LargeFileEntry>(),
                Array.Empty<EmptyFolderEntry>(),
                new[] { "O diretório selecionado não existe ou não pôde ser acessado." }
            );
        }

        string normalizedRoot = Path.GetFullPath(rootPath);
        var categoryTotals = new Dictionary<string, (long Bytes, int Count)>(StringComparer.OrdinalIgnoreCase);
        var folderTotals = new Dictionary<string, (long Bytes, int Count)>(StringComparer.OrdinalIgnoreCase);
        var largeFiles = new List<LargeFileEntry>();
        var emptyFolders = new List<EmptyFolderEntry>();

        long totalScannedBytes = 0;
        int totalFilesScanned = 0;
        int skippedDirs = 0;

        var queue = new Queue<(string Dir, int Depth)>();
        queue.Enqueue((normalizedRoot, 0));

        while (queue.Count > 0 && totalFilesScanned < maxFilesToScan)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var (currentDir, depth) = queue.Dequeue();

            var dirInfo = new DirectoryInfo(currentDir);
            if (DiskCleanerEngine.IsReparsePointOrSymlink(dirInfo))
            {
                skippedDirs++;
                continue;
            }

            FileInfo[] dirFiles;
            DirectoryInfo[] subDirs;
            try
            {
                dirFiles = dirInfo.GetFiles();
                subDirs = dirInfo.GetDirectories();
            }
            catch
            {
                skippedDirs++;
                continue;
            }

            if (depth > 0 && dirFiles.Length == 0 && subDirs.Length == 0 && emptyFolders.Count < 100)
            {
                emptyFolders.Add(new EmptyFolderEntry(
                    currentDir,
                    dirInfo.Name,
                    dirInfo.LastWriteTimeUtc,
                    DiskCleanerEngine.IsPathSafe(currentDir)
                ));
            }

            long currentDirBytes = 0;
            foreach (var file in dirFiles)
            {
                if (totalFilesScanned >= maxFilesToScan) break;
                if (DiskCleanerEngine.IsReparsePointOrSymlink(file)) continue;

                long len;
                try { len = file.Length; }
                catch { continue; }

                totalFilesScanned++;
                totalScannedBytes += len;
                currentDirBytes += len;

                string cat = ClassifyFileCategory(file.Extension);
                var prev = categoryTotals.TryGetValue(cat, out var existing) ? existing : (0L, 0);
                categoryTotals[cat] = (prev.Item1 + len, prev.Item2 + 1);

                if (len >= largeFileThresholdBytes)
                {
                    largeFiles.Add(new LargeFileEntry(
                        file.FullName,
                        file.Name,
                        file.Extension.ToLowerInvariant(),
                        len,
                        file.LastWriteTimeUtc,
                        !DiskCleanerEngine.IsPathSafe(file.FullName)
                    ));
                }
            }

            if (currentDirBytes > 0)
            {
                folderTotals[currentDir] = (currentDirBytes, dirFiles.Length);
            }

            if (depth < maxDepth)
            {
                foreach (var sub in subDirs)
                {
                    queue.Enqueue((sub.FullName, depth + 1));
                }
            }
        }

        if (totalFilesScanned >= maxFilesToScan)
        {
            warnings.Add($"Limite de varredura rápida atingido ({maxFilesToScan:N0} arquivos) para manter a interface responsiva.");
        }

        var categoryBreakdown = categoryTotals
            .Select(kv => new DiskCategoryBreakdown(
                kv.Key,
                kv.Value.Bytes,
                kv.Value.Count,
                totalScannedBytes > 0 ? Math.Round((kv.Value.Bytes / (double)totalScannedBytes) * 100.0, 1) : 0
            ))
            .OrderByDescending(c => c.TotalBytes)
            .ToList();

        var topFolders = folderTotals
            .Select(kv => new DiskFolderUsageEntry(
                kv.Key,
                Path.GetFileName(kv.Key.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)) is { Length: > 0 } name ? name : kv.Key,
                kv.Value.Bytes,
                kv.Value.Count
            ))
            .OrderByDescending(f => f.TotalBytes)
            .Take(15)
            .ToList();

        return new DiskSpaceAnalysisReport(
            normalizedRoot,
            DateTime.UtcNow,
            totalScannedBytes,
            totalFilesScanned,
            skippedDirs,
            categoryBreakdown,
            topFolders,
            largeFiles.OrderByDescending(f => f.SizeBytes).Take(100).ToList(),
            emptyFolders.Take(100).ToList(),
            warnings
        );
    }

    /// <summary>
    /// Safe two-phase duplicate finder:
    /// 1) Group files by exact byte size (>= minSizeBytes).
    /// 2) Group size collisions by 64 KB prefix SHA-256.
    /// 3) Confirm exact content match with full-file SHA-256 (zero false positives).
    /// </summary>
    public static IReadOnlyList<DuplicateFileGroup> FindDuplicateFiles(
        string rootPath,
        long minSizeBytes = 1024 * 1024,
        int maxFilesToScan = 12000,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(rootPath) || rootPath.Contains("..") || !Directory.Exists(rootPath))
            return Array.Empty<DuplicateFileGroup>();

        string normalizedRoot = Path.GetFullPath(rootPath);
        var bySize = new Dictionary<long, List<FileInfo>>();
        int scanned = 0;

        var queue = new Queue<string>();
        queue.Enqueue(normalizedRoot);

        while (queue.Count > 0 && scanned < maxFilesToScan)
        {
            cancellationToken.ThrowIfCancellationRequested();
            string dir = queue.Dequeue();
            var dirInfo = new DirectoryInfo(dir);
            if (DiskCleanerEngine.IsReparsePointOrSymlink(dirInfo)) continue;

            try
            {
                foreach (var file in dirInfo.GetFiles())
                {
                    if (scanned >= maxFilesToScan) break;
                    if (DiskCleanerEngine.IsReparsePointOrSymlink(file)) continue;

                    long size;
                    try { size = file.Length; }
                    catch { continue; }

                    scanned++;
                    if (size < minSizeBytes) continue;

                    if (!bySize.TryGetValue(size, out var bucket))
                    {
                        bucket = new List<FileInfo>();
                        bySize[size] = bucket;
                    }
                    bucket.Add(file);
                }

                foreach (var sub in dirInfo.GetDirectories())
                {
                    queue.Enqueue(sub.FullName);
                }
            }
            catch { }
        }

        var duplicateGroups = new List<DuplicateFileGroup>();

        foreach (var (size, sameSizeFiles) in bySize)
        {
            if (sameSizeFiles.Count < 2) continue;
            cancellationToken.ThrowIfCancellationRequested();

            // Phase 1: fast 64 KB prefix hash
            var byPartialHash = new Dictionary<string, List<FileInfo>>(StringComparer.Ordinal);
            foreach (var file in sameSizeFiles)
            {
                string? partial = TryComputePartialSha256(file.FullName, 64 * 1024);
                if (partial == null) continue;
                if (!byPartialHash.TryGetValue(partial, out var pBucket))
                {
                    pBucket = new List<FileInfo>();
                    byPartialHash[partial] = pBucket;
                }
                pBucket.Add(file);
            }

            // Phase 2: full SHA-256 verification
            foreach (var partialGroup in byPartialHash.Values)
            {
                if (partialGroup.Count < 2) continue;

                var byFullHash = new Dictionary<string, List<FileInfo>>(StringComparer.Ordinal);
                foreach (var file in partialGroup)
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    string? full = TryComputeFullSha256(file.FullName);
                    if (full == null) continue;
                    if (!byFullHash.TryGetValue(full, out var fBucket))
                    {
                        fBucket = new List<FileInfo>();
                        byFullHash[full] = fBucket;
                    }
                    fBucket.Add(file);
                }

                foreach (var (hash, exactMatches) in byFullHash)
                {
                    if (exactMatches.Count < 2) continue;

                    duplicateGroups.Add(new DuplicateFileGroup(
                        hash,
                        size,
                        size * (exactMatches.Count - 1),
                        exactMatches
                            .OrderBy(f => f.LastWriteTimeUtc)
                            .Select(f => new DuplicateFileItem(
                                f.FullName,
                                f.Name,
                                f.LastWriteTimeUtc,
                                !DiskCleanerEngine.IsPathSafe(f.FullName)
                            ))
                            .ToList()
                    ));
                }
            }
        }

        return duplicateGroups
            .OrderByDescending(g => g.WastedBytes)
            .Take(100)
            .ToList();
    }

    public static (bool Success, int DeletedCount, IReadOnlyList<string> Errors) DeleteEmptyFolders(
        IEnumerable<string> folderPaths,
        bool userConfirmed,
        IReadOnlyList<string>? allowedRootsForTesting = null)
    {
        if (!userConfirmed)
            return (false, 0, new[] { "Confirmação explícita obrigatória antes de remover pastas vazias." });

        int deleted = 0;
        var errors = new List<string>();

        foreach (var raw in (folderPaths ?? Array.Empty<string>()).Distinct(StringComparer.OrdinalIgnoreCase))
        {
            if (string.IsNullOrWhiteSpace(raw) || raw.Contains("..")) continue;
            string full = Path.GetFullPath(raw);
            if (!DiskCleanerEngine.IsPathSafe(full))
            {
                errors.Add($"Pasta protegida ignorada: {full}");
                continue;
            }
            if (allowedRootsForTesting != null && !allowedRootsForTesting.Any(r => IsStrictlyInsideDirectory(full, r)))
            {
                errors.Add($"Pasta fora da raiz permitida: {full}");
                continue;
            }

            if (!Directory.Exists(full)) continue;
            var dirInfo = new DirectoryInfo(full);
            if (DiskCleanerEngine.IsReparsePointOrSymlink(dirInfo)) continue;

            try
            {
                if (!Directory.EnumerateFileSystemEntries(full).Any())
                {
                    Directory.Delete(full, recursive: false);
                    deleted++;
                }
            }
            catch (Exception ex)
            {
                errors.Add($"Falha ao remover '{full}': {ex.Message}");
            }
        }

        return (deleted > 0 || errors.Count == 0, deleted, errors);
    }

    private static string ClassifyFileCategory(string extension)
    {
        return extension.ToLowerInvariant() switch
        {
            ".mp4" or ".mkv" or ".avi" or ".mov" or ".wmv" or ".webm" or ".flv" => "Vídeos",
            ".jpg" or ".jpeg" or ".png" or ".gif" or ".webp" or ".bmp" or ".svg" or ".heic" or ".psd" => "Imagens",
            ".mp3" or ".wav" or ".flac" or ".aac" or ".ogg" or ".m4a" => "Áudio",
            ".pdf" or ".doc" or ".docx" or ".xls" or ".xlsx" or ".ppt" or ".pptx" or ".txt" or ".md" or ".csv" => "Documentos",
            ".zip" or ".rar" or ".7z" or ".tar" or ".gz" or ".iso" => "Compactados & ISOs",
            ".exe" or ".msi" or ".msix" or ".cab" or ".dll" => "Executáveis & Instaladores",
            ".tmp" or ".log" or ".dmp" or ".bak" or ".cache" or ".old" => "Temporários, Logs & Cache",
            _ => "Outros"
        };
    }

    private static IReadOnlyList<string> BuildAllAuthorizedCleanerRoots()
    {
        var roots = new List<string>();
        foreach (var core in DiskCleanerEngine.GetAuthorizedCategories())
        {
            if (!string.Equals(core.CategoryKey, "update-cache", StringComparison.OrdinalIgnoreCase) &&
                !string.IsNullOrWhiteSpace(core.TargetPath))
            {
                roots.Add(core.TargetPath);
            }
        }
        foreach (var ext in GetExtendedCleanerCategories())
        {
            roots.AddRange(ext.TargetPaths.Where(p => !string.IsNullOrWhiteSpace(p)));
        }
        return roots.Distinct(StringComparer.OrdinalIgnoreCase).ToList();
    }

    private static bool IsStrictlyInsideDirectory(string filePath, string baseDir)
    {
        try
        {
            string normalizedBase = Path.GetFullPath(baseDir)
                .TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
            string normalizedFile = Path.GetFullPath(filePath);
            return normalizedFile.StartsWith(normalizedBase, StringComparison.OrdinalIgnoreCase);
        }
        catch
        {
            return false;
        }
    }

    private static void ScanDirectoryMetrics(
        string directory,
        IReadOnlyList<string> exclusions,
        ref long totalBytes,
        ref int candidateCount,
        ref int excludedCount,
        ref int symlinksCount,
        CancellationToken cancellationToken)
    {
        var dirInfo = new DirectoryInfo(directory);
        if (DiskCleanerEngine.IsReparsePointOrSymlink(dirInfo))
        {
            symlinksCount++;
            return;
        }

        try
        {
            foreach (var file in dirInfo.EnumerateFiles())
            {
                cancellationToken.ThrowIfCancellationRequested();
                if (DiskCleanerEngine.IsReparsePointOrSymlink(file))
                {
                    symlinksCount++;
                    continue;
                }
                if (IsExcludedByRules(file.FullName, exclusions))
                {
                    excludedCount++;
                    continue;
                }
                try
                {
                    totalBytes += file.Length;
                    candidateCount++;
                }
                catch { }
            }

            foreach (var sub in dirInfo.EnumerateDirectories())
            {
                cancellationToken.ThrowIfCancellationRequested();
                ScanDirectoryMetrics(sub.FullName, exclusions, ref totalBytes, ref candidateCount, ref excludedCount, ref symlinksCount, cancellationToken);
            }
        }
        catch { }
    }

    private static void CollectPreviewFiles(
        string directory,
        string categoryKey,
        IReadOnlyList<string> exclusions,
        List<CleanupCandidateFile> output,
        int limit)
    {
        if (output.Count >= limit) return;
        var dirInfo = new DirectoryInfo(directory);
        if (DiskCleanerEngine.IsReparsePointOrSymlink(dirInfo)) return;

        try
        {
            foreach (var file in dirInfo.EnumerateFiles())
            {
                if (output.Count >= limit) return;
                if (DiskCleanerEngine.IsReparsePointOrSymlink(file)) continue;

                bool excluded = IsExcludedByRules(file.FullName, exclusions);
                long size = 0;
                try { size = file.Length; } catch { }

                output.Add(new CleanupCandidateFile(
                    file.FullName,
                    file.Name,
                    categoryKey,
                    size,
                    file.LastWriteTimeUtc,
                    excluded,
                    excluded ? "Protegido pela lista de exclusões ou regra de segurança" : null
                ));
            }

            foreach (var sub in dirInfo.EnumerateDirectories())
            {
                if (output.Count >= limit) return;
                CollectPreviewFiles(sub.FullName, categoryKey, exclusions, output, limit);
            }
        }
        catch { }
    }

    private static string? TryComputePartialSha256(string filePath, int bytesToRead)
    {
        try
        {
            using var fs = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
            byte[] buffer = new byte[Math.Min(bytesToRead, (int)Math.Min(fs.Length, bytesToRead))];
            int read = fs.Read(buffer, 0, buffer.Length);
            using var sha = SHA256.Create();
            byte[] hash = sha.ComputeHash(buffer, 0, read);
            return Convert.ToHexString(hash);
        }
        catch
        {
            return null;
        }
    }

    private static string? TryComputeFullSha256(string filePath)
    {
        try
        {
            using var fs = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
            using var sha = SHA256.Create();
            byte[] hash = sha.ComputeHash(fs);
            return Convert.ToHexString(hash);
        }
        catch
        {
            return null;
        }
    }

    private static void PersistJson<T>(string filePath, T payload)
    {
        string? dir = Path.GetDirectoryName(filePath);
        if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
        File.WriteAllText(filePath, JsonSerializer.Serialize(payload, JsonOptions));
    }
}

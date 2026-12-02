using System;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using PCControlUltimate.Gaming.Network;
using PCControlUltimate.Windows.Services;
using Xunit;

namespace PCControlUltimate.Tests;

public class KuduModulesIntegrationTests : IDisposable
{
    private readonly string _tempRoot;

    public KuduModulesIntegrationTests()
    {
        _tempRoot = Path.Combine(Path.GetTempPath(), $"pccontrol_kudu_tests_{Guid.NewGuid():N}");
        Directory.CreateDirectory(_tempRoot);
    }

    public void Dispose()
    {
        try
        {
            if (Directory.Exists(_tempRoot))
                Directory.Delete(_tempRoot, recursive: true);
        }
        catch
        {
            // Ignore cleanup lock in temp folder
        }
    }

    // ===== BLOCK A: Smart Cleaner, Exclusions, Protected Paths & Receipts =====

    [Fact]
    public void BlockA_ExtendedCategories_ContainBrowsersAppsGamesAndCrashDumps()
    {
        var categories = SmartCleanerAndDiskAnalyzerService.GetExtendedCleanerCategories();
        Assert.NotEmpty(categories);
        Assert.Contains(categories, c => c.CategoryKey == "browser-chrome-cache");
        Assert.Contains(categories, c => c.CategoryKey == "browser-edge-cache");
        Assert.Contains(categories, c => c.CategoryKey == "browser-firefox-cache");
        Assert.Contains(categories, c => c.CategoryKey == "app-discord-cache");
        Assert.Contains(categories, c => c.CategoryKey == "game-steam-cache");
        Assert.Contains(categories, c => c.CategoryKey == "logs-crash-dumps");
    }

    [Fact]
    public void BlockA_ExclusionRules_AddMatchAndRemove_PersistCleanly()
    {
        var exclusionFile = Path.Combine(_tempRoot, "exclusions.json");
        var added = SmartCleanerAndDiskAnalyzerService.AddExclusion("*.keep", exclusionFile);
        Assert.True(added.Success);
        Assert.Contains("*.keep", added.Exclusions);

        var loaded = SmartCleanerAndDiskAnalyzerService.GetExclusions(exclusionFile);
        Assert.True(SmartCleanerAndDiskAnalyzerService.IsExcludedByRules(Path.Combine(_tempRoot, "important.keep"), loaded));
        Assert.False(SmartCleanerAndDiskAnalyzerService.IsExcludedByRules(Path.Combine(_tempRoot, "temp.tmp"), loaded));

        var removed = SmartCleanerAndDiskAnalyzerService.RemoveExclusion("*.keep", exclusionFile);
        Assert.True(removed.Success);
        Assert.DoesNotContain("*.keep", removed.Exclusions);
    }

    [Fact]
    public void BlockA_DeleteSelectedFiles_BlocksWithoutConfirmationAndProtectsGameSaves()
    {
        var saveFolder = Path.Combine(_tempRoot, "Saved Games", "MyGame");
        Directory.CreateDirectory(saveFolder);
        var saveFile = Path.Combine(saveFolder, "slot1.sav");
        File.WriteAllText(saveFile, "player-progress");

        // Unconfirmed request must be blocked
        var unconfirmed = SmartCleanerAndDiskAnalyzerService.DeleteSelectedFiles(
            new[] { saveFile },
            userConfirmed: false,
            exclusionsFilePath: Path.Combine(_tempRoot, "ex.json"),
            receiptsFilePath: Path.Combine(_tempRoot, "rc.json"),
            allowedBaseRootsForTesting: new[] { _tempRoot });
        Assert.Equal("Blocked", unconfirmed.Status);
        Assert.True(File.Exists(saveFile));

        // Even with confirmation, game save paths must be strictly protected
        var confirmedOnSave = SmartCleanerAndDiskAnalyzerService.DeleteSelectedFiles(
            new[] { saveFile },
            userConfirmed: true,
            exclusionsFilePath: Path.Combine(_tempRoot, "ex.json"),
            receiptsFilePath: Path.Combine(_tempRoot, "rc.json"),
            allowedBaseRootsForTesting: new[] { _tempRoot });
        Assert.True(File.Exists(saveFile));
        Assert.Equal(0, confirmedOnSave.DeletedFilesCount);
        Assert.True(confirmedOnSave.SkippedExcludedCount >= 1);
    }

    [Fact]
    public void BlockA_CleanupReceipts_PersistAndRetrieveMostRecentFirst()
    {
        var receiptFile = Path.Combine(_tempRoot, "receipts.json");
        var r1 = new CleanupReceipt(
            Guid.NewGuid().ToString("N"),
            DateTime.UtcNow.AddMinutes(-5),
            "Temporários do Usuário",
            new[] { "temp-user" },
            1024,
            2,
            0,
            0,
            0,
            "Completed",
            Array.Empty<string>(),
            Array.Empty<string>(),
            Array.Empty<string>());
        var r2 = r1 with
        {
            ReceiptId = Guid.NewGuid().ToString("N"),
            ExecutedAtUtc = DateTime.UtcNow,
            ScopeDescription = "Cache Chrome",
            FreedBytes = 4096
        };

        SmartCleanerAndDiskAnalyzerService.RecordReceipt(r1, receiptFile);
        SmartCleanerAndDiskAnalyzerService.RecordReceipt(r2, receiptFile);

        var history = SmartCleanerAndDiskAnalyzerService.GetCleanupHistory(receiptFile);
        Assert.Equal(2, history.Count);
        Assert.Equal("Cache Chrome", history[0].ScopeDescription);
        Assert.Equal(4096, history[0].FreedBytes);
    }

    // ===== BLOCK G: Disk Space Analysis, Empty Folders & Safe Two-Phase SHA-256 Duplicates =====

    [Fact]
    public void BlockG_AnalyzeDirectorySpace_DetectsCategoriesTopFoldersLargeFilesAndEmptyFolders()
    {
        var analysisRoot = Path.Combine(_tempRoot, "disk_sample");
        var mediaDir = Path.Combine(analysisRoot, "Videos");
        var emptyDir = Path.Combine(analysisRoot, "UnusedEmptyFolder");
        Directory.CreateDirectory(mediaDir);
        Directory.CreateDirectory(emptyDir);

        var largeFile = Path.Combine(mediaDir, "clip.mp4");
        File.WriteAllBytes(largeFile, new byte[2 * 1024 * 1024]); // 2 MB

        var report = SmartCleanerAndDiskAnalyzerService.AnalyzeDirectorySpace(
            analysisRoot,
            largeFileThresholdBytes: 1024L * 1024L);

        Assert.Equal(analysisRoot, report.RootPath);
        Assert.True(report.TotalScannedBytes >= 2 * 1024 * 1024);
        Assert.Contains(report.Categories, c => c.Category.Contains("Vídeo", StringComparison.OrdinalIgnoreCase));
        Assert.Contains(report.TopFolders, f => f.FolderName == "Videos");
        Assert.Contains(report.LargeFiles, f => f.FileName == "clip.mp4");
        Assert.Contains(report.EmptyFolders, e => e.FullPath == emptyDir);

        // Safe empty folder deletion requires confirmation
        var blocked = SmartCleanerAndDiskAnalyzerService.DeleteEmptyFolders(new[] { emptyDir }, userConfirmed: false);
        Assert.False(blocked.Success);
        Assert.True(Directory.Exists(emptyDir));

        var deleted = SmartCleanerAndDiskAnalyzerService.DeleteEmptyFolders(new[] { emptyDir }, userConfirmed: true);
        Assert.True(deleted.Success);
        Assert.Equal(1, deleted.DeletedCount);
        Assert.False(Directory.Exists(emptyDir));
    }

    [Fact]
    public void BlockG_FindDuplicateFiles_FindsTrueSha256MatchesAndIgnoresSameSizeDifferentContent()
    {
        var dupRoot = Path.Combine(_tempRoot, "dups");
        Directory.CreateDirectory(dupRoot);

        // Create two identical 1.2 MB files
        var payloadA = new byte[1200 * 1024];
        new Random(42).NextBytes(payloadA);
        var file1 = Path.Combine(dupRoot, "copy1.bin");
        var file2 = Path.Combine(dupRoot, "copy2.bin");
        File.WriteAllBytes(file1, payloadA);
        File.WriteAllBytes(file2, payloadA);

        // Create a same-size file with a single differing byte near the end (must NOT match!)
        var payloadB = (byte[])payloadA.Clone();
        payloadB[^1] ^= 0xFF;
        var fileDiff = Path.Combine(dupRoot, "different_tail.bin");
        File.WriteAllBytes(fileDiff, payloadB);

        var groups = SmartCleanerAndDiskAnalyzerService.FindDuplicateFiles(dupRoot, minSizeBytes: 1024 * 1024);

        Assert.Single(groups);
        var paths = groups[0].Files.Select(f => f.FullPath).ToList();
        Assert.Equal(2, paths.Count);
        Assert.Contains(file1, paths);
        Assert.Contains(file2, paths);
        Assert.DoesNotContain(fileDiff, paths);
    }

    // ===== BLOCK B: Real-Time Process Safety & SMART Honest Fallback =====

    [Theory]
    [InlineData("csrss", 100, true)]
    [InlineData("lsass", 500, true)]
    [InlineData("MsMpEng", 1200, true)]
    [InlineData("vgtray", 2300, true)]
    [InlineData("EasyAntiCheat", 2400, true)]
    [InlineData("System", 4, true)]
    [InlineData("notepad", 9999, false)]
    public void BlockB_IsProtectedSystemProcess_ProtectsWindowsSecurityAndAntiCheat(string name, int pid, bool expectedProtected)
    {
        Assert.Equal(expectedProtected, ProcessAndSmartMonitorService.IsProtectedSystemProcess(name, pid));
    }

    [Fact]
    public void BlockB_TerminateProcess_BlocksUnconfirmedAndProtectedProcesses()
    {
        var unconfirmed = ProcessAndSmartMonitorService.TerminateNonEssentialProcess(99999, "notepad", userConfirmed: false);
        Assert.False(unconfirmed.Success);

        var protectedResult = ProcessAndSmartMonitorService.TerminateNonEssentialProcess(4, "System", userConfirmed: true);
        Assert.False(protectedResult.Success);
        Assert.Contains("essenciais", protectedResult.Message, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void BlockB_QueryDiskSmartHealth_ReturnsHonestReportWithoutCrash()
    {
        var disks = ProcessAndSmartMonitorService.QueryDiskSmartHealth();
        Assert.NotEmpty(disks);
    }

    // ===== BLOCK C: Startup Manager =====

    [Fact]
    public void BlockC_StartupGuardAndBackups_ProtectSystemItemsAndPersistRestoreData()
    {
        Assert.True(StartupManagerService.IsProtectedStartupItem("SecurityHealth", @"C:\Windows\system32\SecurityHealthSystray.exe"));
        Assert.True(StartupManagerService.IsProtectedStartupItem("WindowsDefender", @"C:\Program Files\Windows Defender\MSASCuiL.exe"));
        Assert.False(StartupManagerService.IsProtectedStartupItem("Spotify", @"C:\Users\User\AppData\Roaming\Spotify\Spotify.exe"));

        var (impact, basis) = StartupManagerService.EstimateStartupImpact("Steam", @"C:\Program Files (x86)\Steam\steam.exe", null);
        Assert.Contains("Alto", impact, StringComparison.OrdinalIgnoreCase);
        Assert.False(string.IsNullOrWhiteSpace(basis));

        var backupFile = Path.Combine(_tempRoot, "startup_backups.json");
        var rec = new StartupBackupRecord(
            "hkcu-run:testapp",
            "TestApp",
            "HKCU\\Run",
            @"HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\Run",
            "TestApp",
            @"C:\Apps\TestApp.exe",
            DateTime.UtcNow.ToString("O"));
        StartupManagerService.SaveBackupRecord(rec, backupFile);
        Assert.Single(StartupManagerService.LoadBackups(backupFile));

        StartupManagerService.RemoveBackupRecord("hkcu-run:testapp", backupFile);
        Assert.Empty(StartupManagerService.LoadBackups(backupFile));

        var unconfirmed = StartupManagerService.DisableStartupItem("hkcu-run:testapp", userConfirmed: false, backupFile);
        Assert.False(unconfirmed.Success);
    }

    // ===== BLOCK D: Anti-DLC Filter & Reversible Game Mode =====

    [Theory]
    [InlineData("Counter-Strike 2", true)]
    [InlineData("Cyberpunk 2077", true)]
    [InlineData("Cyberpunk 2077: Phantom Liberty DLC", false)]
    [InlineData("Steamworks Common Redistributables", false)]
    [InlineData("Proton Experimental", false)]
    [InlineData("Valheim Dedicated Server", false)]
    [InlineData("Skyrim Creation Kit", false)]
    [InlineData("Game Official Soundtrack", false)]
    [InlineData("High Resolution Texture Pack", false)]
    public void BlockD_IsMainGameTitle_FiltersDlcsRedistributablesAndTools(string title, bool expectedMainGame)
    {
        Assert.Equal(expectedMainGame, GameNetworkAcceleratorService.IsMainGameTitle(title));
    }

    [Fact]
    public void BlockD_GameModeSession_RequiresConfirmationAndRevertsCleanly()
    {
        var sessionFile = Path.Combine(_tempRoot, "gamemode_session.json");

        var blocked = GameModeSessionService.ActivateGameMode(
            "Counter-Strike 2",
            switchToHighPerformancePowerPlan: false,
            userConfirmed: false,
            customSessionFilePath: sessionFile);
        Assert.False(blocked.Success);

        var activated = GameModeSessionService.ActivateGameMode(
            "Counter-Strike 2",
            switchToHighPerformancePowerPlan: false,
            userConfirmed: true,
            customSessionFilePath: sessionFile);
        Assert.True(activated.Success);
        Assert.True(activated.Session.IsActive);
        Assert.Equal("Counter-Strike 2", activated.Session.TargetGameTitle);
        Assert.Contains("FPS", activated.Session.HonestNoticePt, StringComparison.OrdinalIgnoreCase);

        var current = GameModeSessionService.GetCurrentSession(sessionFile);
        Assert.True(current.IsActive);

        var deactivated = GameModeSessionService.DeactivateAndRestoreGameMode(sessionFile);
        Assert.True(deactivated.Success);
        Assert.False(deactivated.Session.IsActive);
    }

    // ===== BLOCK E: Privacy Backups & Defender/Firewall Auditor =====

    [Fact]
    public void BlockE_PrivacySettingsAndBroadDefenderExclusionDetection()
    {
        var backupFile = Path.Combine(_tempRoot, "privacy_backups.json");
        var settings = PrivacyAndSecurityAuditService.InspectPrivacySettings(backupFile);
        Assert.True(settings.Count >= 7);
        Assert.All(settings, s => Assert.False(string.IsNullOrWhiteSpace(s.ImpactNoticePt)));

        Assert.True(PrivacyAndSecurityAuditService.IsOverlyBroadDefenderExclusion(@"C:\"));
        Assert.True(PrivacyAndSecurityAuditService.IsOverlyBroadDefenderExclusion("*"));
        Assert.True(PrivacyAndSecurityAuditService.IsOverlyBroadDefenderExclusion(@"C:\Users"));
        Assert.False(PrivacyAndSecurityAuditService.IsOverlyBroadDefenderExclusion(@"C:\Dev\MyProject\bin"));

        var unconfirmed = PrivacyAndSecurityAuditService.ApplyPrivacySetting("privacy-advertising-id", userConfirmed: false, backupFile);
        Assert.False(unconfirmed.Success);
    }

    // ===== BLOCK F: Software Manager & WinGet Parser =====

    [Theory]
    [InlineData("Valve.Steam", true)]
    [InlineData("Discord.Discord", true)]
    [InlineData("VideoLAN.VLC", true)]
    [InlineData("Valve.Steam && calc.exe", false)]
    [InlineData("bad;id", false)]
    [InlineData("", false)]
    public void BlockF_IsSafeWingetPackageId_BlocksCommandInjection(string packageId, bool expectedValid)
    {
        Assert.Equal(expectedValid, InstalledSoftwareAndUpdatesService.IsSafeWingetPackageId(packageId));
    }

    [Fact]
    public void BlockF_ParseWingetUpgradeOutput_ExtractsOutdatedPackagesAccurately()
    {
        var sampleOutput = string.Join(Environment.NewLine, new[]
        {
            "Name                    Id                     Version    Available  Source",
            "---------------------------------------------------------------------------",
            "Discord                 Discord.Discord        1.0.9030   1.0.9162   winget",
            "VLC media player        VideoLAN.VLC           3.0.20     3.0.21     winget",
            "2 upgrades available."
        });

        var parsed = InstalledSoftwareAndUpdatesService.ParseWingetUpgradeOutput(sampleOutput);
        Assert.Equal(2, parsed.Count);
        Assert.Equal("Discord.Discord", parsed[0].PackageId);
        Assert.Equal("1.0.9030", parsed[0].InstalledVersion);
        Assert.Equal("1.0.9162", parsed[0].AvailableVersion);
        Assert.Equal("VideoLAN.VLC", parsed[1].PackageId);
    }

    [Fact]
    public void BlockF_ParseUninstallCommand_SplitsQuotedExecutableAndArgs()
    {
        var (exe, args) = InstalledSoftwareAndUpdatesService.ParseUninstallCommand("\"C:\\Program Files\\MyApp\\uninst.exe\" /S");
        Assert.Equal(@"C:\Program Files\MyApp\uninst.exe", exe);
        Assert.Equal("/S", args);
    }

    [Fact]
    public async Task BlockF_UpgradeWingetPackage_RequiresConfirmationAndSafeId()
    {
        var unconfirmed = await InstalledSoftwareAndUpdatesService.UpgradeWingetPackageAsync("Valve.Steam", userConfirmed: false);
        Assert.False(unconfirmed.Success);

        var injected = await InstalledSoftwareAndUpdatesService.UpgradeWingetPackageAsync("Valve.Steam & calc", userConfirmed: true);
        Assert.False(injected.Success);
    }

    // ===== BLOCKS H & I: Unified History & Safe Maintenance Task Scheduler =====

    [Fact]
    public void BlockHI_UnifiedHistoryAndScheduler_CreatePauseDeleteAndBlockUnsafeTasks()
    {
        var historyFile = Path.Combine(_tempRoot, "unified_history.json");
        var schedulesFile = Path.Combine(_tempRoot, "schedules.json");

        UnifiedHistoryAndSchedulerService.RecordHistoryEntry(
            "Startup",
            "Desativar Spotify",
            "Success",
            "Backup salvo com segurança.",
            canUndo: true,
            undoReferenceType: "startup",
            undoReferenceId: "hkcu-run:spotify",
            customFilePath: historyFile);

        var history = UnifiedHistoryAndSchedulerService.GetUnifiedHistory(historyFile);
        Assert.Single(history);
        Assert.True(history[0].CanUndo);
        Assert.Equal("startup", history[0].UndoReferenceType);
        Assert.Equal("hkcu-run:spotify", history[0].UndoReferenceId);

        // Dangerous or unknown task types must be rejected
        Assert.False(UnifiedHistoryAndSchedulerService.IsSafeTaskType("update-cache"));
        Assert.False(UnifiedHistoryAndSchedulerService.IsSafeTaskType("delete-everything"));
        Assert.True(UnifiedHistoryAndSchedulerService.IsSafeTaskType("SafeTempCacheCleanup"));

        var rejectedUnsafe = UnifiedHistoryAndSchedulerService.CreateOrUpdateSchedule(
            null,
            "Unsafe",
            "delete-personal-files",
            "Weekly",
            "03:00",
            onlyWhenIdle: true,
            onlyOnAcPower: true,
            userConfirmed: true,
            customFilePath: schedulesFile);
        Assert.False(rejectedUnsafe.Success);

        var rejectedUnconfirmed = UnifiedHistoryAndSchedulerService.CreateOrUpdateSchedule(
            null,
            "Sem confirmação",
            "SafeTempCacheCleanup",
            "Weekly",
            "03:00",
            onlyWhenIdle: true,
            onlyOnAcPower: true,
            userConfirmed: false,
            customFilePath: schedulesFile);
        Assert.False(rejectedUnconfirmed.Success);

        // Valid safe task creation, pause, resume, delete lifecycle
        var created = UnifiedHistoryAndSchedulerService.CreateOrUpdateSchedule(
            null,
            "Limpeza Semanal",
            "SafeTempCacheCleanup",
            "Weekly",
            "03:30",
            onlyWhenIdle: true,
            onlyOnAcPower: true,
            userConfirmed: true,
            customFilePath: schedulesFile);
        Assert.True(created.Success);
        Assert.NotNull(created.Task);
        var taskId = created.Task!.TaskId;

        var paused = UnifiedHistoryAndSchedulerService.SetTaskPaused(taskId, paused: true, customFilePath: schedulesFile);
        Assert.True(paused.Success);
        Assert.True(paused.Task!.IsPaused);

        var deleted = UnifiedHistoryAndSchedulerService.DeleteScheduledTask(taskId, customFilePath: schedulesFile);
        Assert.True(deleted.Success);
        Assert.Empty(UnifiedHistoryAndSchedulerService.GetScheduledTasks(schedulesFile));
    }
}

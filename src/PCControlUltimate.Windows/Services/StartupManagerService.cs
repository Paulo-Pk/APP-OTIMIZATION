using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text.Json;
using Microsoft.Win32;

namespace PCControlUltimate.Windows.Services;

public record StartupProgramEntry(
    string ItemId,
    string Name,
    string Command,
    string ExecutablePath,
    string Publisher,
    string SourceLocation,
    string RegistryHiveOrFolder,
    string ValueOrFileName,
    bool IsEnabled,
    string ImpactEstimate,
    string ImpactBasis,
    bool IsProtectedSystemItem
);

public record StartupBackupRecord(
    string ItemId,
    string Name,
    string SourceLocation,
    string RegistryHiveOrFolder,
    string ValueOrFileName,
    string OriginalCommand,
    string DisabledAtUtc
);

public record StartupOperationResult(
    bool Success,
    string ItemId,
    string Action,
    string Message,
    bool BackupCreated = false
);

/// <summary>
/// Kudu-inspired Startup Manager (Block C):
/// - Discovers Windows startup entries across HKCU/HKLM Run & RunOnce and Startup folders.
/// - Protects critical Windows security/shell startup items from accidental disablement.
/// - Creates persistent backups before disabling any item so changes can always be restored cleanly.
/// </summary>
public static class StartupManagerService
{
    private static readonly object StoreLock = new();
    private static readonly JsonSerializerOptions JsonOptions = new() { WriteIndented = true };

    public static string BackupFilePath => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "PCControlUltimate",
        "startup_backups.json"
    );

    private static readonly string[] ProtectedStartupTokens =
    {
        "securityhealth",
        "windowsdefender",
        "msmpeng",
        "ctfmon",
        "explorer.exe",
        "realtek",
        "rtkaud",
        "igfx",
        "nvbackend",
        "pccontrolultimate"
    };

    private static readonly string[] KnownHighImpactTokens =
    {
        "steam",
        "epicgameslauncher",
        "discord",
        "teams",
        "onedrive",
        "chrome",
        "msedge",
        "opera",
        "spotify",
        "adobe",
        "creative cloud",
        "battle.net",
        "ea desktop",
        "ubisoft"
    };

    public static bool IsProtectedStartupItem(string name, string command)
    {
        string combined = $"{name} {command}".ToLowerInvariant();
        return ProtectedStartupTokens.Any(token => combined.Contains(token, StringComparison.Ordinal));
    }

    public static (string Impact, string Basis) EstimateStartupImpact(string name, string command, string? exePath)
    {
        string combined = $"{name} {command}".ToLowerInvariant();
        if (KnownHighImpactTokens.Any(token => combined.Contains(token, StringComparison.Ordinal)))
        {
            return ("Alto", "Estimativa local: cliente/navegador/launcher conhecido por carregar serviços em segundo plano.");
        }

        if (!string.IsNullOrWhiteSpace(exePath) && File.Exists(exePath))
        {
            try
            {
                long sizeMb = new FileInfo(exePath).Length / (1024 * 1024);
                if (sizeMb >= 40) return ("Alto", $"Estimativa local: binário principal grande ({sizeMb} MB).");
                if (sizeMb >= 8) return ("Médio", $"Estimativa local: binário de porte médio ({sizeMb} MB).");
                return ("Baixo", $"Estimativa local: binário leve ({Math.Max(1, sizeMb)} MB).");
            }
            catch { }
        }

        return ("Desconhecido", "Sem métricas de tempo de boot do Windows disponíveis para este item.");
    }

    public static IReadOnlyList<StartupProgramEntry> DiscoverStartupItems(string? customBackupFilePath = null)
    {
        var items = new List<StartupProgramEntry>();

        if (OperatingSystem.IsWindows())
        {
            ReadRegistryRunKey(Registry.CurrentUser, @"Software\Microsoft\Windows\CurrentVersion\Run", "HKCU\\Run", items);
            ReadRegistryRunKey(Registry.CurrentUser, @"Software\Microsoft\Windows\CurrentVersion\RunOnce", "HKCU\\RunOnce", items);
            ReadRegistryRunKey(Registry.LocalMachine, @"Software\Microsoft\Windows\CurrentVersion\Run", "HKLM\\Run", items);
            ReadRegistryRunKey(Registry.LocalMachine, @"Software\Microsoft\Windows\CurrentVersion\RunOnce", "HKLM\\RunOnce", items);

            ReadStartupFolder(Environment.GetFolderPath(Environment.SpecialFolder.Startup), "Pasta Inicializar (Usuário)", items);
            ReadStartupFolder(Environment.GetFolderPath(Environment.SpecialFolder.CommonStartup), "Pasta Inicializar (Todos os Usuários)", items);
        }

        // Merge disabled items from our backup store so the user can re-enable them at any time.
        foreach (var backup in LoadBackups(customBackupFilePath))
        {
            if (items.Any(i => string.Equals(i.ItemId, backup.ItemId, StringComparison.OrdinalIgnoreCase)))
                continue;

            string exe = ExtractExecutablePath(backup.OriginalCommand);
            var (impact, basis) = EstimateStartupImpact(backup.Name, backup.OriginalCommand, exe);
            items.Add(new StartupProgramEntry(
                backup.ItemId,
                backup.Name,
                backup.OriginalCommand,
                exe,
                TryReadPublisher(exe),
                backup.SourceLocation,
                backup.RegistryHiveOrFolder,
                backup.ValueOrFileName,
                IsEnabled: false,
                impact,
                basis,
                IsProtectedStartupItem(backup.Name, backup.OriginalCommand)
            ));
        }

        return items
            .OrderByDescending(i => i.IsEnabled)
            .ThenBy(i => i.Name, StringComparer.OrdinalIgnoreCase)
            .ToList();
    }

    public static StartupOperationResult DisableStartupItem(
        string itemId,
        bool userConfirmed,
        string? customBackupFilePath = null)
    {
        if (!userConfirmed)
            return new StartupOperationResult(false, itemId, "Disable", "Confirmação explícita obrigatória antes de desativar item de inicialização.");

        var item = DiscoverStartupItems(customBackupFilePath)
            .FirstOrDefault(i => string.Equals(i.ItemId, itemId, StringComparison.OrdinalIgnoreCase));

        if (item == null)
            return new StartupOperationResult(false, itemId, "Disable", "Item de inicialização não encontrado.");

        if (item.IsProtectedSystemItem)
            return new StartupOperationResult(false, itemId, "Disable", "Bloqueado: item protegido do sistema/segurança do Windows.");

        if (!item.IsEnabled)
            return new StartupOperationResult(true, itemId, "Disable", "Este item já está desativado e possui backup para restauração.");

        var backup = new StartupBackupRecord(
            item.ItemId,
            item.Name,
            item.SourceLocation,
            item.RegistryHiveOrFolder,
            item.ValueOrFileName,
            item.Command,
            DateTime.UtcNow.ToString("O")
        );

        if (!OperatingSystem.IsWindows())
        {
            SaveBackupRecord(backup, customBackupFilePath);
            return new StartupOperationResult(false, itemId, "Disable",
                "Modificação de chaves de inicialização requer execução nativa no Windows.");
        }

        try
        {
            // Persist backup BEFORE modifying Windows state
            SaveBackupRecord(backup, customBackupFilePath);

            if (item.SourceLocation.StartsWith("HKCU\\", StringComparison.OrdinalIgnoreCase) ||
                item.SourceLocation.StartsWith("HKLM\\", StringComparison.OrdinalIgnoreCase))
            {
                RegistryKey root = item.SourceLocation.StartsWith("HKLM\\", StringComparison.OrdinalIgnoreCase)
                    ? Registry.LocalMachine
                    : Registry.CurrentUser;
                using var key = root.OpenSubKey(item.RegistryHiveOrFolder, writable: true);
                if (key == null)
                    return new StartupOperationResult(false, itemId, "Disable", "Sem permissão para abrir a chave de inicialização (execute como Administrador para itens HKLM).");

                key.DeleteValue(item.ValueOrFileName, throwOnMissingValue: false);
            }
            else if (File.Exists(item.Command))
            {
                string disabledPath = item.Command + ".pccontrol-disabled";
                File.Move(item.Command, disabledPath, overwrite: true);
            }

            return new StartupOperationResult(true, itemId, "Disable",
                $"'{item.Name}' desativado na inicialização. Backup salvo para restauração.", BackupCreated: true);
        }
        catch (UnauthorizedAccessException)
        {
            return new StartupOperationResult(false, itemId, "Disable",
                "Permissão negada: execute o PC Control Ultimate como Administrador para alterar itens de inicialização do sistema (HKLM).");
        }
        catch (Exception ex)
        {
            return new StartupOperationResult(false, itemId, "Disable", $"Falha ao desativar item: {ex.Message}");
        }
    }

    public static StartupOperationResult RestoreStartupItem(
        string itemId,
        bool userConfirmed,
        string? customBackupFilePath = null)
    {
        if (!userConfirmed)
            return new StartupOperationResult(false, itemId, "Restore", "Confirmação explícita obrigatória antes de restaurar item de inicialização.");

        var backups = LoadBackups(customBackupFilePath);
        var backup = backups.FirstOrDefault(b => string.Equals(b.ItemId, itemId, StringComparison.OrdinalIgnoreCase));
        if (backup == null)
            return new StartupOperationResult(false, itemId, "Restore", "Nenhum backup encontrado para este item de inicialização.");

        if (!OperatingSystem.IsWindows())
            return new StartupOperationResult(false, itemId, "Restore", "Restauração de inicialização requer execução nativa no Windows.");

        try
        {
            if (backup.SourceLocation.StartsWith("HKCU\\", StringComparison.OrdinalIgnoreCase) ||
                backup.SourceLocation.StartsWith("HKLM\\", StringComparison.OrdinalIgnoreCase))
            {
                RegistryKey root = backup.SourceLocation.StartsWith("HKLM\\", StringComparison.OrdinalIgnoreCase)
                    ? Registry.LocalMachine
                    : Registry.CurrentUser;
                using var key = root.CreateSubKey(backup.RegistryHiveOrFolder, writable: true);
                if (key == null)
                    return new StartupOperationResult(false, itemId, "Restore", "Sem permissão para restaurar chave de inicialização.");

                key.SetValue(backup.ValueOrFileName, backup.OriginalCommand, RegistryValueKind.String);
            }
            else
            {
                string disabledPath = backup.OriginalCommand + ".pccontrol-disabled";
                if (File.Exists(disabledPath))
                {
                    File.Move(disabledPath, backup.OriginalCommand, overwrite: true);
                }
            }

            RemoveBackupRecord(itemId, customBackupFilePath);
            return new StartupOperationResult(true, itemId, "Restore", $"'{backup.Name}' restaurado na inicialização do Windows.");
        }
        catch (UnauthorizedAccessException)
        {
            return new StartupOperationResult(false, itemId, "Restore", "Permissão negada: execute como Administrador para restaurar este item HKLM.");
        }
        catch (Exception ex)
        {
            return new StartupOperationResult(false, itemId, "Restore", $"Falha ao restaurar item: {ex.Message}");
        }
    }

    public static IReadOnlyList<StartupBackupRecord> LoadBackups(string? customBackupFilePath = null)
    {
        string path = customBackupFilePath ?? BackupFilePath;
        lock (StoreLock)
        {
            try
            {
                if (!File.Exists(path)) return Array.Empty<StartupBackupRecord>();
                return JsonSerializer.Deserialize<List<StartupBackupRecord>>(File.ReadAllText(path)) ?? new List<StartupBackupRecord>();
            }
            catch
            {
                return Array.Empty<StartupBackupRecord>();
            }
        }
    }

    internal static void SaveBackupRecord(StartupBackupRecord record, string? customBackupFilePath = null)
    {
        string path = customBackupFilePath ?? BackupFilePath;
        lock (StoreLock)
        {
            var list = LoadBackups(path)
                .Where(b => !string.Equals(b.ItemId, record.ItemId, StringComparison.OrdinalIgnoreCase))
                .ToList();
            list.Add(record);
            string? dir = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            File.WriteAllText(path, JsonSerializer.Serialize(list, JsonOptions));
        }
    }

    internal static void RemoveBackupRecord(string itemId, string? customBackupFilePath = null)
    {
        string path = customBackupFilePath ?? BackupFilePath;
        lock (StoreLock)
        {
            var list = LoadBackups(path)
                .Where(b => !string.Equals(b.ItemId, itemId, StringComparison.OrdinalIgnoreCase))
                .ToList();
            string? dir = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            File.WriteAllText(path, JsonSerializer.Serialize(list, JsonOptions));
        }
    }

    private static void ReadRegistryRunKey(RegistryKey root, string subKeyPath, string sourceLabel, List<StartupProgramEntry> output)
    {
        if (!OperatingSystem.IsWindows()) return;
        try
        {
            using var key = root.OpenSubKey(subKeyPath, writable: false);
            if (key == null) return;

            foreach (var valueName in key.GetValueNames())
            {
                if (string.IsNullOrWhiteSpace(valueName)) continue;
                string command = key.GetValue(valueName)?.ToString() ?? string.Empty;
                if (string.IsNullOrWhiteSpace(command)) continue;

                string exePath = ExtractExecutablePath(command);
                var (impact, basis) = EstimateStartupImpact(valueName, command, exePath);
                string itemId = $"{sourceLabel}:{valueName}".ToLowerInvariant();

                output.Add(new StartupProgramEntry(
                    itemId,
                    valueName,
                    command,
                    exePath,
                    TryReadPublisher(exePath),
                    sourceLabel,
                    subKeyPath,
                    valueName,
                    IsEnabled: true,
                    impact,
                    basis,
                    IsProtectedStartupItem(valueName, command)
                ));
            }
        }
        catch { }
    }

    private static void ReadStartupFolder(string folderPath, string sourceLabel, List<StartupProgramEntry> output)
    {
        if (string.IsNullOrWhiteSpace(folderPath) || !Directory.Exists(folderPath)) return;
        try
        {
            foreach (var file in Directory.EnumerateFiles(folderPath))
            {
                if (file.EndsWith(".pccontrol-disabled", StringComparison.OrdinalIgnoreCase) ||
                    file.EndsWith("desktop.ini", StringComparison.OrdinalIgnoreCase))
                    continue;

                string fileName = Path.GetFileName(file);
                string displayName = Path.GetFileNameWithoutExtension(file);
                var (impact, basis) = EstimateStartupImpact(displayName, file, file);
                string itemId = $"folder:{sourceLabel}:{fileName}".ToLowerInvariant();

                output.Add(new StartupProgramEntry(
                    itemId,
                    displayName,
                    file,
                    file,
                    TryReadPublisher(file),
                    sourceLabel,
                    folderPath,
                    fileName,
                    IsEnabled: true,
                    impact,
                    basis,
                    IsProtectedStartupItem(displayName, file)
                ));
            }
        }
        catch { }
    }

    internal static string ExtractExecutablePath(string command)
    {
        if (string.IsNullOrWhiteSpace(command)) return string.Empty;
        string trimmed = command.Trim();
        if (trimmed.StartsWith('"'))
        {
            int endQuote = trimmed.IndexOf('"', 1);
            if (endQuote > 1) return trimmed.Substring(1, endQuote - 1);
        }

        int exeIdx = trimmed.IndexOf(".exe", StringComparison.OrdinalIgnoreCase);
        if (exeIdx > 0)
            return trimmed.Substring(0, exeIdx + 4);

        return trimmed.Split(' ')[0];
    }

    private static string TryReadPublisher(string exePath)
    {
        try
        {
            if (!string.IsNullOrWhiteSpace(exePath) && File.Exists(exePath))
            {
                var info = FileVersionInfo.GetVersionInfo(exePath);
                if (!string.IsNullOrWhiteSpace(info.CompanyName))
                    return info.CompanyName.Trim();
            }
        }
        catch { }
        return "Fabricante não informado";
    }
}

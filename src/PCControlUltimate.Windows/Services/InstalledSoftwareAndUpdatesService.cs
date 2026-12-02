using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32;

namespace PCControlUltimate.Windows.Services;

public record InstalledProgramEntry(
    string ProgramId,
    string DisplayName,
    string Publisher,
    string DisplayVersion,
    string InstallDate,
    double EstimatedSizeMb,
    string Scope,
    bool HasUninstallCommand
);

public record WingetUpgradeCandidate(
    string Name,
    string PackageId,
    string InstalledVersion,
    string AvailableVersion,
    string Source
);

public record WingetUpgradeCheckReport(
    bool WingetAvailable,
    DateTime CheckedAtUtc,
    IReadOnlyList<WingetUpgradeCandidate> Upgrades,
    string StatusMessage
);

public record ProgramActionResult(
    bool Success,
    string TargetId,
    string Action,
    int ExitCode,
    string Message
);

/// <summary>
/// Kudu-inspired Installed Software & Updates Manager (Block F):
/// - Inventories installed Windows programs from HKLM/HKCU Uninstall registry keys (32-bit and 64-bit).
/// - Supports confirmed uninstallation strictly from locally verified Registry entries (never arbitrary client command strings).
/// - Queries outdated applications via official Windows Package Manager (winget upgrade) and supports single/batch upgrades with confirmation.
/// </summary>
public static class InstalledSoftwareAndUpdatesService
{
    private static readonly Regex SafePackageIdRegex = new(
        @"^[A-Za-z0-9\.\-_+]{2,120}$",
        RegexOptions.Compiled | RegexOptions.CultureInvariant
    );

    public static bool IsSafeWingetPackageId(string? packageId)
    {
        if (string.IsNullOrWhiteSpace(packageId)) return false;
        string trimmed = packageId.Trim();
        return SafePackageIdRegex.IsMatch(trimmed) && !trimmed.Contains("..");
    }

    public static IReadOnlyList<InstalledProgramEntry> DiscoverInstalledPrograms()
    {
        if (!OperatingSystem.IsWindows())
            return Array.Empty<InstalledProgramEntry>();

        var entries = new List<InstalledProgramEntry>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        ReadUninstallHive(Registry.LocalMachine, @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall", "Sistema (64-bit)", entries, seen);
        ReadUninstallHive(Registry.LocalMachine, @"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall", "Sistema (32-bit)", entries, seen);
        ReadUninstallHive(Registry.CurrentUser, @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall", "Usuário Atual", entries, seen);

        return entries
            .OrderBy(e => e.DisplayName, StringComparer.OrdinalIgnoreCase)
            .ToList();
    }

    private static void ReadUninstallHive(
        RegistryKey root,
        string subKeyPath,
        string scope,
        List<InstalledProgramEntry> output,
        HashSet<string> seen)
    {
        if (!OperatingSystem.IsWindows()) return;
        try
        {
            using var uninstallKey = root.OpenSubKey(subKeyPath, writable: false);
            if (uninstallKey == null) return;

            foreach (var subName in uninstallKey.GetSubKeyNames())
            {
                try
                {
                    using var appKey = uninstallKey.OpenSubKey(subName, writable: false);
                    if (appKey == null) continue;

                    string? displayName = appKey.GetValue("DisplayName")?.ToString()?.Trim();
                    if (string.IsNullOrWhiteSpace(displayName)) continue;

                    if (appKey.GetValue("SystemComponent") is int sc && sc == 1) continue;
                    if (!string.IsNullOrWhiteSpace(appKey.GetValue("ParentKeyName")?.ToString())) continue;

                    string version = appKey.GetValue("DisplayVersion")?.ToString()?.Trim() ?? "N/D";
                    string publisher = appKey.GetValue("Publisher")?.ToString()?.Trim() ?? "Não informado";
                    string installDate = appKey.GetValue("InstallDate")?.ToString()?.Trim() ?? "N/D";
                    double sizeMb = 0;
                    if (appKey.GetValue("EstimatedSize") is int kb && kb > 0)
                    {
                        sizeMb = Math.Round(kb / 1024.0, 1);
                    }

                    string? uninstallStr = appKey.GetValue("QuietUninstallString")?.ToString()
                        ?? appKey.GetValue("UninstallString")?.ToString();

                    string dedupKey = $"{displayName}|{version}";
                    if (!seen.Add(dedupKey)) continue;

                    string prefix = root == Registry.LocalMachine ? "HKLM" : "HKCU";
                    string programId = $"{prefix}|{subKeyPath}|{subName}";

                    output.Add(new InstalledProgramEntry(
                        programId,
                        displayName,
                        publisher,
                        version,
                        FormatInstallDate(installDate),
                        sizeMb,
                        scope,
                        !string.IsNullOrWhiteSpace(uninstallStr)
                    ));
                }
                catch { }
            }
        }
        catch { }
    }

    public static async Task<WingetUpgradeCheckReport> CheckWingetUpgradesAsync(CancellationToken cancellationToken = default)
    {
        if (!OperatingSystem.IsWindows())
        {
            return new WingetUpgradeCheckReport(
                WingetAvailable: false,
                CheckedAtUtc: DateTime.UtcNow,
                Upgrades: Array.Empty<WingetUpgradeCandidate>(),
                StatusMessage: "Verificação de atualizações via WinGet requer execução nativa no Windows 10/11."
            );
        }

        try
        {
            var (exitCode, output) = await RunWingetWithArgumentsAsync(
                new[] { "upgrade", "--accept-source-agreements", "--disable-interactivity" },
                cancellationToken
            );

            if (exitCode != 0 && string.IsNullOrWhiteSpace(output))
            {
                return new WingetUpgradeCheckReport(
                    false,
                    DateTime.UtcNow,
                    Array.Empty<WingetUpgradeCandidate>(),
                    "WinGet não está instalado ou não respondeu neste computador."
                );
            }

            var upgrades = ParseWingetUpgradeOutput(output);
            return new WingetUpgradeCheckReport(
                true,
                DateTime.UtcNow,
                upgrades,
                upgrades.Count > 0
                    ? $"{upgrades.Count} aplicativo(s) com atualização disponível no catálogo oficial WinGet."
                    : "Nenhuma atualização pendente reportada pelo WinGet neste momento."
            );
        }
        catch (Exception ex)
        {
            return new WingetUpgradeCheckReport(
                false,
                DateTime.UtcNow,
                Array.Empty<WingetUpgradeCandidate>(),
                $"WinGet indisponível neste sistema: {ex.Message}"
            );
        }
    }

    public static IReadOnlyList<WingetUpgradeCandidate> ParseWingetUpgradeOutput(string rawOutput)
    {
        var results = new List<WingetUpgradeCandidate>();
        if (string.IsNullOrWhiteSpace(rawOutput)) return results;

        var lines = rawOutput.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries);
        bool afterDivider = false;

        foreach (var rawLine in lines)
        {
            string line = rawLine.Trim();
            if (line.StartsWith("---", StringComparison.Ordinal))
            {
                afterDivider = true;
                continue;
            }
            if (!afterDivider || string.IsNullOrWhiteSpace(line)) continue;
            if (line.Contains("upgrades available", StringComparison.OrdinalIgnoreCase) ||
                line.Contains("atualizações disponíveis", StringComparison.OrdinalIgnoreCase))
                continue;

            var cols = Regex.Split(line, @"\s{2,}")
                .Where(c => !string.IsNullOrWhiteSpace(c))
                .ToArray();

            if (cols.Length < 4) continue;

            string name = cols[0].Trim();
            string id = cols[1].Trim();
            string installedVer = cols[2].Trim();
            string availableVer = cols[3].Trim();
            string source = cols.Length >= 5 ? cols[4].Trim() : "winget";

            if (!IsSafeWingetPackageId(id)) continue;
            if (!WingetSoftwareCenterService.IsTrustedSourceOrigin(source)) continue;

            results.Add(new WingetUpgradeCandidate(name, id, installedVer, availableVer, source));
        }

        return results;
    }

    public static async Task<ProgramActionResult> UpgradeWingetPackageAsync(
        string packageId,
        bool userConfirmed,
        CancellationToken cancellationToken = default)
    {
        if (!userConfirmed)
            return new ProgramActionResult(false, packageId, "Upgrade", -1, "Confirmação explícita obrigatória antes de atualizar o pacote.");

        if (!IsSafeWingetPackageId(packageId))
            return new ProgramActionResult(false, packageId ?? string.Empty, "Upgrade", -1, "Identificador de pacote inválido ou rejeitado pela política de segurança.");

        if (!OperatingSystem.IsWindows())
            return new ProgramActionResult(false, packageId, "Upgrade", -1, "Atualização via WinGet requer execução nativa no Windows.");

        var (exitCode, output) = await RunWingetWithArgumentsAsync(
            new[]
            {
                "upgrade",
                "--id", packageId.Trim(),
                "--exact",
                "--accept-package-agreements",
                "--accept-source-agreements",
                "--disable-interactivity"
            },
            cancellationToken
        );

        return new ProgramActionResult(
            exitCode == 0,
            packageId.Trim(),
            "Upgrade",
            exitCode,
            exitCode == 0 ? $"Pacote '{packageId.Trim()}' atualizado com sucesso via WinGet." : $"WinGet retornou código {exitCode}: {output}"
        );
    }

    public static async Task<ProgramActionResult> UninstallProgramByRegistryIdAsync(
        string programId,
        bool userConfirmed,
        CancellationToken cancellationToken = default)
    {
        if (!userConfirmed)
            return new ProgramActionResult(false, programId, "Uninstall", -1, "Confirmação explícita obrigatória antes de desinstalar.");

        string safeProgramId = programId ?? string.Empty;
        if (!OperatingSystem.IsWindows())
            return new ProgramActionResult(false, safeProgramId, "Uninstall", -1, "Desinstalação assistida requer execução nativa no Windows.");

        // Resolve strictly from the local Windows Uninstall registry hive — never execute client-supplied strings.
        var parts = safeProgramId.Split('|');
        if (parts.Length != 3 || (parts[0] != "HKLM" && parts[0] != "HKCU"))
            return new ProgramActionResult(false, safeProgramId, "Uninstall", -1, "Identificador de programa instalado inválido.");

        string expectedSubKey = parts[1];
        if (!string.Equals(expectedSubKey, @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall", StringComparison.OrdinalIgnoreCase) &&
            !string.Equals(expectedSubKey, @"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall", StringComparison.OrdinalIgnoreCase))
        {
            return new ProgramActionResult(false, safeProgramId, "Uninstall", -1, "Chave de desinstalação fora da área permitida.");
        }

        RegistryKey root = parts[0] == "HKLM" ? Registry.LocalMachine : Registry.CurrentUser;
        try
        {
            using var appKey = root.OpenSubKey(expectedSubKey + "\\" + parts[2], writable: false);
            string? displayName = appKey?.GetValue("DisplayName")?.ToString();
            string? uninstallString = appKey?.GetValue("UninstallString")?.ToString()?.Trim();
            if (string.IsNullOrWhiteSpace(uninstallString))
            {
                return new ProgramActionResult(false, safeProgramId, "Uninstall", -1, "Este programa não informou um desinstalador padrão no Registro.");
            }

            var (exePath, args) = ParseUninstallCommand(uninstallString);
            if (string.IsNullOrWhiteSpace(exePath))
                return new ProgramActionResult(false, safeProgramId, "Uninstall", -1, "Comando de desinstalação não pôde ser interpretado com segurança.");

            var psi = new ProcessStartInfo
            {
                FileName = exePath,
                Arguments = args,
                UseShellExecute = false,
                CreateNoWindow = false
            };

            using var proc = Process.Start(psi);
            if (proc == null)
                return new ProgramActionResult(false, safeProgramId, "Uninstall", -1, "Não foi possível iniciar o desinstalador oficial.");

            await proc.WaitForExitAsync(cancellationToken).WaitAsync(TimeSpan.FromMinutes(3), cancellationToken);
            return new ProgramActionResult(
                proc.ExitCode == 0,
                safeProgramId,
                "Uninstall",
                proc.ExitCode,
                proc.ExitCode == 0
                    ? $"Desinstalador de '{displayName ?? parts[2]}' concluído."
                    : $"Desinstalador encerrou com código {proc.ExitCode}."
            );
        }
        catch (Exception ex)
        {
            return new ProgramActionResult(false, safeProgramId, "Uninstall", -1, $"Falha ao iniciar desinstalador: {ex.Message}");
        }
    }

    internal static (string Executable, string Arguments) ParseUninstallCommand(string rawCommand)
    {
        if (string.IsNullOrWhiteSpace(rawCommand)) return (string.Empty, string.Empty);
        string trimmed = rawCommand.Trim();
        if (trimmed.StartsWith('"'))
        {
            int endQuote = trimmed.IndexOf('"', 1);
            if (endQuote > 1)
            {
                return (trimmed.Substring(1, endQuote - 1), trimmed[(endQuote + 1)..].Trim());
            }
        }

        int exeIdx = trimmed.IndexOf(".exe", StringComparison.OrdinalIgnoreCase);
        if (exeIdx > 0)
        {
            return (trimmed.Substring(0, exeIdx + 4), trimmed[(exeIdx + 4)..].Trim());
        }

        int spaceIdx = trimmed.IndexOf(' ');
        return spaceIdx > 0
            ? (trimmed[..spaceIdx], trimmed[(spaceIdx + 1)..].Trim())
            : (trimmed, string.Empty);
    }

    private static string FormatInstallDate(string raw)
    {
        if (raw.Length == 8 && int.TryParse(raw[..4], out int y) && int.TryParse(raw[4..6], out int m) && int.TryParse(raw[6..8], out int d))
        {
            return $"{d:D2}/{m:D2}/{y:D4}";
        }
        return raw;
    }

    private static async Task<(int ExitCode, string Output)> RunWingetWithArgumentsAsync(
        IEnumerable<string> arguments,
        CancellationToken cancellationToken)
    {
        var psi = new ProcessStartInfo
        {
            FileName = "winget",
            CreateNoWindow = true,
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8
        };
        foreach (var arg in arguments)
        {
            psi.ArgumentList.Add(arg);
        }

        using var process = Process.Start(psi);
        if (process == null)
            return (-1, "Não foi possível iniciar winget.exe.");

        var stdoutTask = process.StandardOutput.ReadToEndAsync(cancellationToken);
        var stderrTask = process.StandardError.ReadToEndAsync(cancellationToken);
        await process.WaitForExitAsync(cancellationToken);
        string stdout = await stdoutTask;
        string stderr = await stderrTask;
        return (process.ExitCode, string.IsNullOrWhiteSpace(stderr) ? stdout : $"{stdout}\n{stderr}".Trim());
    }
}

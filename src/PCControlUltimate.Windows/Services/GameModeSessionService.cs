using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace PCControlUltimate.Windows.Services;

public record BackgroundProcessCandidate(
    int ProcessId,
    string ProcessName,
    string Category,
    double MemoryMb,
    string ReasonPt,
    bool IsSafeToClose
);

public record GameModeSessionSnapshot(
    bool IsActive,
    string SessionId,
    string TargetGameTitle,
    DateTime StartedAtUtc,
    string? PreviousPowerSchemeGuid,
    string? AppliedPowerSchemeGuid,
    IReadOnlyList<string> AppliedActions,
    IReadOnlyList<string> SkippedOrUnavailableActions,
    string HonestNoticePt
);

public record GameModeOperationResult(
    bool Success,
    GameModeSessionSnapshot Session,
    string Message
);

/// <summary>
/// Kudu-inspired Reversible Game Mode (Block D):
/// - Identifies non-essential background apps (never Windows core, drivers, audio, or anti-cheat).
/// - Saves a full session snapshot (e.g., previous Windows power plan GUID) before applying compatible adjustments.
/// - Restores the previous power plan cleanly when the user exits Game Mode.
/// - Never promises FPS gains without real PresentMon measurement.
/// </summary>
public static class GameModeSessionService
{
    private static readonly object SessionLock = new();
    private static readonly JsonSerializerOptions JsonOptions = new() { WriteIndented = true };
    private const string HighPerformancePowerGuid = "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c";

    private static readonly Regex PowerGuidRegex = new(
        @"([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})",
        RegexOptions.Compiled
    );

    public static string SessionFilePath => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "PCControlUltimate",
        "gamemode_session.json"
    );

    private static readonly Dictionary<string, (string Category, string Reason)> KnownNonEssentialBackgroundApps =
        new(StringComparer.OrdinalIgnoreCase)
        {
            ["chrome"] = ("Navegador", "Navegador em segundo plano pode consumir RAM e CPU."),
            ["msedge"] = ("Navegador", "Navegador em segundo plano pode consumir RAM e CPU."),
            ["firefox"] = ("Navegador", "Navegador em segundo plano pode consumir RAM e CPU."),
            ["opera"] = ("Navegador", "Navegador em segundo plano pode consumir RAM e CPU."),
            ["brave"] = ("Navegador", "Navegador em segundo plano pode consumir RAM e CPU."),
            ["spotify"] = ("Mídia", "Player de mídia em segundo plano."),
            ["onedrive"] = ("Sincronização", "Sincronização de nuvem pode gerar acesso a disco e rede durante partidas."),
            ["dropbox"] = ("Sincronização", "Sincronização de nuvem em segundo plano."),
            ["teams"] = ("Comunicação", "Cliente de comunicação corporativa em segundo plano."),
            ["ms-teams"] = ("Comunicação", "Cliente de comunicação corporativa em segundo plano."),
            ["slack"] = ("Comunicação", "Aplicativo de mensagens em segundo plano."),
            ["adobeupdate"] = ("Atualizador", "Atualizador em segundo plano."),
            ["ccxprocess"] = ("Utilitário", "Serviço de suíte criativa em segundo plano."),
            ["epicwebhelper"] = ("Launcher", "Processo auxiliar web do launcher."),
        };

    public static IReadOnlyList<BackgroundProcessCandidate> IdentifyNonEssentialBackgroundProcesses()
    {
        var candidates = new List<BackgroundProcessCandidate>();
        try
        {
            foreach (var proc in Process.GetProcesses())
            {
                try
                {
                    if (ProcessAndSmartMonitorService.IsProtectedSystemProcess(proc.ProcessName, proc.Id))
                        continue;

                    if (KnownNonEssentialBackgroundApps.TryGetValue(proc.ProcessName, out var info))
                    {
                        double memMb = Math.Round(proc.WorkingSet64 / (1024.0 * 1024.0), 1);
                        candidates.Add(new BackgroundProcessCandidate(
                            proc.Id,
                            proc.ProcessName,
                            info.Category,
                            memMb,
                            info.Reason,
                            IsSafeToClose: true
                        ));
                    }
                }
                catch { }
                finally
                {
                    proc.Dispose();
                }
            }
        }
        catch { }

        return candidates
            .OrderByDescending(c => c.MemoryMb)
            .Take(30)
            .ToList();
    }

    public static GameModeSessionSnapshot GetCurrentSession(string? customSessionFilePath = null)
    {
        string path = customSessionFilePath ?? SessionFilePath;
        lock (SessionLock)
        {
            try
            {
                if (File.Exists(path))
                {
                    var snap = JsonSerializer.Deserialize<GameModeSessionSnapshot>(File.ReadAllText(path));
                    if (snap != null) return snap;
                }
            }
            catch { }

            return new GameModeSessionSnapshot(
                IsActive: false,
                SessionId: string.Empty,
                TargetGameTitle: string.Empty,
                StartedAtUtc: DateTime.MinValue,
                PreviousPowerSchemeGuid: null,
                AppliedPowerSchemeGuid: null,
                AppliedActions: Array.Empty<string>(),
                SkippedOrUnavailableActions: Array.Empty<string>(),
                HonestNoticePt: "Modo de Jogo inativo. Nenhuma alteração temporária aplicada no momento."
            );
        }
    }

    public static GameModeOperationResult ActivateGameMode(
        string? targetGameTitle,
        bool switchToHighPerformancePowerPlan,
        bool userConfirmed,
        string? customSessionFilePath = null)
    {
        string path = customSessionFilePath ?? SessionFilePath;
        if (!userConfirmed)
        {
            return new GameModeOperationResult(
                false,
                GetCurrentSession(path),
                "Confirmação explícita obrigatória antes de ativar o Modo de Jogo reversível."
            );
        }

        string gameName = string.IsNullOrWhiteSpace(targetGameTitle) ? "Sessão de Jogo Geral" : targetGameTitle.Trim();
        var applied = new List<string>();
        var skipped = new List<string>();
        string? prevGuid = null;
        string? appliedGuid = null;

        if (switchToHighPerformancePowerPlan)
        {
            if (OperatingSystem.IsWindows())
            {
                prevGuid = QueryActivePowerSchemeGuid();
                if (!string.IsNullOrWhiteSpace(prevGuid))
                {
                    if (TrySetActivePowerScheme(HighPerformancePowerGuid))
                    {
                        appliedGuid = HighPerformancePowerGuid;
                        applied.Add($"Plano de energia alternado para Alto Desempenho (plano anterior {prevGuid} salvo para restauração).");
                    }
                    else
                    {
                        skipped.Add("Plano Alto Desempenho não disponível neste Windows (ex.: notebook com Modern Standby). O plano atual foi mantido.");
                    }
                }
                else
                {
                    skipped.Add("Não foi possível ler o plano de energia atual via powercfg.");
                }
            }
            else
            {
                skipped.Add("Troca de plano de energia via powercfg requer execução nativa no Windows.");
            }
        }
        else
        {
            applied.Add("Sessão de Modo de Jogo registrada em modo conservador (plano de energia mantido).");
        }

        var snapshot = new GameModeSessionSnapshot(
            IsActive: true,
            SessionId: Guid.NewGuid().ToString("N")[..10],
            TargetGameTitle: gameName,
            StartedAtUtc: DateTime.UtcNow,
            PreviousPowerSchemeGuid: prevGuid,
            AppliedPowerSchemeGuid: appliedGuid,
            AppliedActions: applied,
            SkippedOrUnavailableActions: skipped,
            HonestNoticePt: "Apenas ajustes compatíveis e reversíveis foram aplicados. O impacto real em FPS depende do jogo e do hardware — valide no módulo FPS & Performance."
        );

        SaveSession(snapshot, path);
        return new GameModeOperationResult(true, snapshot, $"Modo de Jogo ativado para '{gameName}'.");
    }

    public static GameModeOperationResult DeactivateAndRestoreGameMode(string? customSessionFilePath = null)
    {
        string path = customSessionFilePath ?? SessionFilePath;
        var current = GetCurrentSession(path);
        if (!current.IsActive)
        {
            return new GameModeOperationResult(true, current, "Modo de Jogo já estava desativado.");
        }

        var restoreNotes = new List<string>();
        if (!string.IsNullOrWhiteSpace(current.PreviousPowerSchemeGuid) &&
            !string.IsNullOrWhiteSpace(current.AppliedPowerSchemeGuid) &&
            OperatingSystem.IsWindows())
        {
            bool restored = TrySetActivePowerScheme(current.PreviousPowerSchemeGuid);
            restoreNotes.Add(restored
                ? $"Plano de energia anterior ({current.PreviousPowerSchemeGuid}) restaurado."
                : $"Aviso: não foi possível restaurar automaticamente o plano {current.PreviousPowerSchemeGuid}.");
        }

        var cleared = new GameModeSessionSnapshot(
            IsActive: false,
            SessionId: string.Empty,
            TargetGameTitle: string.Empty,
            StartedAtUtc: DateTime.MinValue,
            PreviousPowerSchemeGuid: null,
            AppliedPowerSchemeGuid: null,
            AppliedActions: Array.Empty<string>(),
            SkippedOrUnavailableActions: restoreNotes,
            HonestNoticePt: "Modo de Jogo encerrado e configurações anteriores restauradas."
        );

        SaveSession(cleared, path);
        string msg = restoreNotes.Count > 0
            ? $"Modo de Jogo encerrado. {string.Join(" ", restoreNotes)}"
            : "Modo de Jogo encerrado com segurança.";

        return new GameModeOperationResult(true, cleared, msg);
    }

    private static string? QueryActivePowerSchemeGuid()
    {
        try
        {
            var psi = new ProcessStartInfo
            {
                FileName = "powercfg",
                CreateNoWindow = true,
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };
            psi.ArgumentList.Add("/getactivescheme");
            using var p = Process.Start(psi);
            if (p == null) return null;
            string output = p.StandardOutput.ReadToEnd();
            p.WaitForExit(3000);
            var match = PowerGuidRegex.Match(output);
            return match.Success ? match.Groups[1].Value : null;
        }
        catch
        {
            return null;
        }
    }

    private static bool TrySetActivePowerScheme(string guid)
    {
        if (!PowerGuidRegex.IsMatch(guid)) return false;
        try
        {
            var psi = new ProcessStartInfo
            {
                FileName = "powercfg",
                CreateNoWindow = true,
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };
            psi.ArgumentList.Add("/setactive");
            psi.ArgumentList.Add(guid);
            using var p = Process.Start(psi);
            if (p == null) return false;
            p.WaitForExit(3000);
            return p.ExitCode == 0;
        }
        catch
        {
            return false;
        }
    }

    private static void SaveSession(GameModeSessionSnapshot snap, string path)
    {
        lock (SessionLock)
        {
            string? dir = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            File.WriteAllText(path, JsonSerializer.Serialize(snap, JsonOptions));
        }
    }
}

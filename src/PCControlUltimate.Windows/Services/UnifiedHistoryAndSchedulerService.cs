using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace PCControlUltimate.Windows.Services;

public record UnifiedAuditHistoryEntry(
    string EntryId,
    DateTime TimestampUtc,
    string Module,
    string Action,
    string ResultStatus,
    string ReasonOrDetails,
    bool CanUndo,
    string? UndoReferenceType = null,
    string? UndoReferenceId = null
);

public record MaintenanceScheduleTask(
    string TaskId,
    string Name,
    string TaskType,
    string Frequency,
    string TimeOfDay,
    bool OnlyWhenIdle,
    bool OnlyOnAcPower,
    bool IsEnabled,
    bool IsPaused,
    DateTime CreatedAtUtc,
    DateTime? LastRunUtc = null,
    string? LastRunResult = null,
    bool RegisteredInWindowsTaskScheduler = false
);

public record ScheduleOperationResult(
    bool Success,
    MaintenanceScheduleTask? Task,
    string Message
);

/// <summary>
/// Kudu-inspired Unified Change History & Maintenance Scheduler (Blocks H & I):
/// - Records all user-initiated actions (Cleaner, Startup, Privacy, GameMode, Tweaks, Software, Scheduler) with timestamp, result, and undo references.
/// - Manages safe scheduled maintenance tasks with schedule/idle/AC-power conditions and pause/edit/cancel support.
/// - Strictly blocks dangerous or unconfirmed cleanup tasks from unattended scheduling.
/// </summary>
public static class UnifiedHistoryAndSchedulerService
{
    private static readonly object StoreLock = new();
    private static readonly JsonSerializerOptions JsonOptions = new() { WriteIndented = true };

    private static readonly HashSet<string> AllowedSafeTaskTypes = new(StringComparer.OrdinalIgnoreCase)
    {
        "SafeTempCacheCleanup",
        "BrowserCacheCleanup",
        "SystemDoctorAudit",
        "DiskSpaceSnapshot"
    };

    private static readonly HashSet<string> AllowedFrequencies = new(StringComparer.OrdinalIgnoreCase)
    {
        "Daily",
        "Weekly",
        "Monthly"
    };

    private static readonly Regex TimeOfDayRegex = new(@"^([01]\d|2[0-3]):[0-5]\d$", RegexOptions.Compiled);

    private static string DefaultDataDir => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "PCControlUltimate"
    );

    public static string UnifiedHistoryFilePath => Path.Combine(DefaultDataDir, "unified_history.json");
    public static string SchedulesFilePath => Path.Combine(DefaultDataDir, "maintenance_schedules.json");

    public static UnifiedAuditHistoryEntry RecordHistoryEntry(
        string module,
        string action,
        string resultStatus,
        string reasonOrDetails,
        bool canUndo = false,
        string? undoReferenceType = null,
        string? undoReferenceId = null,
        string? customFilePath = null)
    {
        var entry = new UnifiedAuditHistoryEntry(
            Guid.NewGuid().ToString("N")[..12],
            DateTime.UtcNow,
            module,
            action,
            resultStatus,
            reasonOrDetails,
            canUndo,
            undoReferenceType,
            undoReferenceId
        );

        string path = customFilePath ?? UnifiedHistoryFilePath;
        lock (StoreLock)
        {
            var list = GetUnifiedHistory(path).ToList();
            list.Insert(0, entry);
            if (list.Count > 500) list = list.Take(500).ToList();
            PersistJson(path, list);
        }

        return entry;
    }

    public static IReadOnlyList<UnifiedAuditHistoryEntry> GetUnifiedHistory(string? customFilePath = null)
    {
        string path = customFilePath ?? UnifiedHistoryFilePath;
        lock (StoreLock)
        {
            try
            {
                if (!File.Exists(path)) return Array.Empty<UnifiedAuditHistoryEntry>();
                return JsonSerializer.Deserialize<List<UnifiedAuditHistoryEntry>>(File.ReadAllText(path)) ?? new List<UnifiedAuditHistoryEntry>();
            }
            catch
            {
                return Array.Empty<UnifiedAuditHistoryEntry>();
            }
        }
    }

    public static bool IsSafeTaskType(string? taskType) =>
        !string.IsNullOrWhiteSpace(taskType) && AllowedSafeTaskTypes.Contains(taskType.Trim());

    public static IReadOnlyList<MaintenanceScheduleTask> GetScheduledTasks(string? customFilePath = null)
    {
        string path = customFilePath ?? SchedulesFilePath;
        lock (StoreLock)
        {
            try
            {
                if (!File.Exists(path)) return Array.Empty<MaintenanceScheduleTask>();
                return JsonSerializer.Deserialize<List<MaintenanceScheduleTask>>(File.ReadAllText(path)) ?? new List<MaintenanceScheduleTask>();
            }
            catch
            {
                return Array.Empty<MaintenanceScheduleTask>();
            }
        }
    }

    public static ScheduleOperationResult CreateOrUpdateSchedule(
        string? existingTaskId,
        string name,
        string taskType,
        string frequency,
        string timeOfDay,
        bool onlyWhenIdle,
        bool onlyOnAcPower,
        bool userConfirmed,
        string? customFilePath = null)
    {
        if (!userConfirmed)
            return new ScheduleOperationResult(false, null, "Confirmação explícita obrigatória para agendar tarefas de manutenção.");

        if (string.IsNullOrWhiteSpace(name) || name.Trim().Length > 80)
            return new ScheduleOperationResult(false, null, "Informe um nome válido para a tarefa (1 a 80 caracteres).");

        if (!IsSafeTaskType(taskType))
            return new ScheduleOperationResult(false, null,
                $"Tipo de tarefa '{taskType}' bloqueado. Limpezas perigosas (Windows Update, arquivos pessoais ou duplicados) não podem ser agendadas automaticamente.");

        if (string.IsNullOrWhiteSpace(frequency) || !AllowedFrequencies.Contains(frequency.Trim()))
            return new ScheduleOperationResult(false, null, "Frequência inválida. Use Daily, Weekly ou Monthly.");

        if (string.IsNullOrWhiteSpace(timeOfDay) || !TimeOfDayRegex.IsMatch(timeOfDay.Trim()))
            return new ScheduleOperationResult(false, null, "Horário inválido. Use o formato 24h HH:mm (ex.: 03:00).");

        string taskId = string.IsNullOrWhiteSpace(existingTaskId)
            ? $"task-{Guid.NewGuid().ToString("N")[..8]}"
            : existingTaskId.Trim();

        bool registeredInOs = false;
        if (OperatingSystem.IsWindows())
        {
            registeredInOs = TryRegisterWindowsScheduledTask(taskId, taskType.Trim(), frequency.Trim(), timeOfDay.Trim(), onlyWhenIdle, onlyOnAcPower);
        }

        string path = customFilePath ?? SchedulesFilePath;
        lock (StoreLock)
        {
            var list = GetScheduledTasks(path).ToList();
            var existing = list.FirstOrDefault(t => string.Equals(t.TaskId, taskId, StringComparison.OrdinalIgnoreCase));

            var task = new MaintenanceScheduleTask(
                taskId,
                name.Trim(),
                taskType.Trim(),
                frequency.Trim(),
                timeOfDay.Trim(),
                onlyWhenIdle,
                onlyOnAcPower,
                IsEnabled: existing?.IsEnabled ?? true,
                IsPaused: existing?.IsPaused ?? false,
                CreatedAtUtc: existing?.CreatedAtUtc ?? DateTime.UtcNow,
                LastRunUtc: existing?.LastRunUtc,
                LastRunResult: existing?.LastRunResult,
                RegisteredInWindowsTaskScheduler: registeredInOs
            );

            list.RemoveAll(t => string.Equals(t.TaskId, taskId, StringComparison.OrdinalIgnoreCase));
            list.Insert(0, task);
            PersistJson(path, list);

            string osNote = OperatingSystem.IsWindows()
                ? (registeredInOs ? " Registrada no Agendador de Tarefas do Windows." : " Salva localmente (registro no Agendador do Windows exigiu permissão adicional).")
                : " Salva na configuração local (sincronização com o Agendador do Windows ocorre em execução nativa no Windows).";

            return new ScheduleOperationResult(true, task, $"Tarefa '{task.Name}' salva com sucesso.{osNote}");
        }
    }

    public static ScheduleOperationResult SetTaskPaused(string taskId, bool paused, string? customFilePath = null)
    {
        string path = customFilePath ?? SchedulesFilePath;
        lock (StoreLock)
        {
            var list = GetScheduledTasks(path).ToList();
            int idx = list.FindIndex(t => string.Equals(t.TaskId, taskId, StringComparison.OrdinalIgnoreCase));
            if (idx < 0)
                return new ScheduleOperationResult(false, null, "Tarefa agendada não encontrada.");

            var updated = list[idx] with { IsPaused = paused, IsEnabled = !paused };
            list[idx] = updated;
            PersistJson(path, list);

            if (OperatingSystem.IsWindows() && updated.RegisteredInWindowsTaskScheduler)
            {
                TryToggleWindowsScheduledTask(updated.TaskId, enable: !paused);
            }

            return new ScheduleOperationResult(true, updated, paused ? $"Tarefa '{updated.Name}' pausada." : $"Tarefa '{updated.Name}' reativada.");
        }
    }

    public static ScheduleOperationResult DeleteScheduledTask(string taskId, string? customFilePath = null)
    {
        string path = customFilePath ?? SchedulesFilePath;
        lock (StoreLock)
        {
            var list = GetScheduledTasks(path).ToList();
            var target = list.FirstOrDefault(t => string.Equals(t.TaskId, taskId, StringComparison.OrdinalIgnoreCase));
            if (target == null)
                return new ScheduleOperationResult(false, null, "Tarefa agendada não encontrada.");

            list.RemoveAll(t => string.Equals(t.TaskId, taskId, StringComparison.OrdinalIgnoreCase));
            PersistJson(path, list);

            if (OperatingSystem.IsWindows() && target.RegisteredInWindowsTaskScheduler)
            {
                TryDeleteWindowsScheduledTask(target.TaskId);
            }

            return new ScheduleOperationResult(true, target, $"Tarefa '{target.Name}' cancelada e removida.");
        }
    }

    private static bool TryRegisterWindowsScheduledTask(
        string taskId,
        string taskType,
        string frequency,
        string timeOfDay,
        bool onlyWhenIdle,
        bool onlyOnAcPower)
    {
        if (!Regex.IsMatch(taskId, @"^[A-Za-z0-9\-_]{3,40}$")) return false;
        try
        {
            string schFrequency = frequency.ToUpperInvariant() switch
            {
                "WEEKLY" => "WEEKLY",
                "MONTHLY" => "MONTHLY",
                _ => "DAILY"
            };

            string exePath = Process.GetCurrentProcess().MainModule?.FileName ?? "PCControlUltimate.App.exe";
            string taskPath = $@"\PCControlUltimate\{taskId}";

            var psi = new ProcessStartInfo
            {
                FileName = "schtasks.exe",
                CreateNoWindow = true,
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };
            psi.ArgumentList.Add("/Create");
            psi.ArgumentList.Add("/F");
            psi.ArgumentList.Add("/TN");
            psi.ArgumentList.Add(taskPath);
            psi.ArgumentList.Add("/SC");
            psi.ArgumentList.Add(schFrequency);
            psi.ArgumentList.Add("/ST");
            psi.ArgumentList.Add(timeOfDay);
            psi.ArgumentList.Add("/TR");
            psi.ArgumentList.Add($"\"{exePath}\" --scheduled-task {taskType}");

            using var proc = Process.Start(psi);
            if (proc == null) return false;
            proc.WaitForExit(5000);
            return proc.ExitCode == 0;
        }
        catch
        {
            return false;
        }
    }

    private static void TryToggleWindowsScheduledTask(string taskId, bool enable)
    {
        if (!Regex.IsMatch(taskId, @"^[A-Za-z0-9\-_]{3,40}$")) return;
        try
        {
            var psi = new ProcessStartInfo
            {
                FileName = "schtasks.exe",
                CreateNoWindow = true,
                UseShellExecute = false
            };
            psi.ArgumentList.Add("/Change");
            psi.ArgumentList.Add("/TN");
            psi.ArgumentList.Add($@"\PCControlUltimate\{taskId}");
            psi.ArgumentList.Add(enable ? "/ENABLE" : "/DISABLE");
            using var proc = Process.Start(psi);
            proc?.WaitForExit(4000);
        }
        catch { }
    }

    private static void TryDeleteWindowsScheduledTask(string taskId)
    {
        if (!Regex.IsMatch(taskId, @"^[A-Za-z0-9\-_]{3,40}$")) return;
        try
        {
            var psi = new ProcessStartInfo
            {
                FileName = "schtasks.exe",
                CreateNoWindow = true,
                UseShellExecute = false
            };
            psi.ArgumentList.Add("/Delete");
            psi.ArgumentList.Add("/F");
            psi.ArgumentList.Add("/TN");
            psi.ArgumentList.Add($@"\PCControlUltimate\{taskId}");
            using var proc = Process.Start(psi);
            proc?.WaitForExit(4000);
        }
        catch { }
    }

    private static void PersistJson<T>(string filePath, T payload)
    {
        string? dir = Path.GetDirectoryName(filePath);
        if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
        File.WriteAllText(filePath, JsonSerializer.Serialize(payload, JsonOptions));
    }
}

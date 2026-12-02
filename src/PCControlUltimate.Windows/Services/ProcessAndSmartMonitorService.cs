using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Management;
using System.Threading;
using System.Threading.Tasks;

namespace PCControlUltimate.Windows.Services;

public record ProcessResourceSnapshot(
    int ProcessId,
    string ProcessName,
    string MainWindowTitle,
    double CpuUsagePercent,
    double MemoryMb,
    int ThreadCount,
    bool IsProtectedSystemProcess,
    bool IsHighResourceConsumer,
    string ResourceAlertReason,
    string? ExecutablePath
);

public record DiskSmartHealthReport(
    string DeviceId,
    string Model,
    string InterfaceType,
    string MediaType,
    double SizeGb,
    bool SmartSupported,
    bool? PredictFailure,
    string HealthStatus,
    string DiagnosticDetail
);

public record ProcessTerminationResult(
    bool Success,
    int ProcessId,
    string ProcessName,
    string Message
);

/// <summary>
/// Kudu-inspired Advanced Process & SMART Storage Monitor (Block B):
/// - Tracks real per-process CPU %, RAM working set, thread count, and flags high-resource consumers.
/// - Protects critical Windows kernel/system/anti-cheat processes from termination.
/// - Queries native WMI SMART failure prediction and physical drive metadata without inventing health percentages.
/// </summary>
public static class ProcessAndSmartMonitorService
{
    private static readonly ConcurrentDictionary<int, (TimeSpan TotalCpu, DateTime SampledAtUtc)> PreviousCpuSamples = new();

    private static readonly HashSet<string> ProtectedSystemProcesses = new(StringComparer.OrdinalIgnoreCase)
    {
        "system",
        "idle",
        "registry",
        "smss",
        "csrss",
        "wininit",
        "winlogon",
        "services",
        "lsass",
        "svchost",
        "dwm",
        "explorer",
        "fontdrvhost",
        "memory compression",
        "msmpeng",
        "nissrv",
        "securityhealthservice",
        "securityhealthsystray",
        "sihost",
        "taskhostw",
        "ctfmon",
        "audiodg",
        "spoolsv",
        "wudfhost",
        "vgc",
        "vgtray",
        "easyanticheat",
        "easyanticheat_eos",
        "beservice",
        "pccontrolultimate",
        "pccontrolultimate.app",
        "pccontrolultimate.agent"
    };

    public static bool IsProtectedSystemProcess(string? processName, int processId)
    {
        if (processId <= 4) return true;
        if (string.IsNullOrWhiteSpace(processName)) return true;
        string clean = processName.Trim();
        if (clean.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
            clean = clean[..^4];
        return ProtectedSystemProcesses.Contains(clean);
    }

    public static Task<IReadOnlyList<ProcessResourceSnapshot>> CaptureTopProcessesAsync(
        int limit = 35,
        CancellationToken cancellationToken = default)
    {
        return Task.Run<IReadOnlyList<ProcessResourceSnapshot>>(() =>
        {
            var results = new List<ProcessResourceSnapshot>();
            var activePids = new HashSet<int>();
            var now = DateTime.UtcNow;
            int coreCount = Math.Max(1, Environment.ProcessorCount);

            Process[] processes;
            try
            {
                processes = Process.GetProcesses();
            }
            catch
            {
                return Array.Empty<ProcessResourceSnapshot>();
            }

            foreach (var proc in processes)
            {
                try
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    int pid = proc.Id;
                    activePids.Add(pid);

                    string name = proc.ProcessName;
                    double memMb = Math.Round(proc.WorkingSet64 / (1024.0 * 1024.0), 1);
                    int threads = 0;
                    try { threads = proc.Threads.Count; } catch { }

                    double cpuPct = 0;
                    try
                    {
                        TimeSpan currentCpu = proc.TotalProcessorTime;
                        if (PreviousCpuSamples.TryGetValue(pid, out var prev))
                        {
                            double elapsedMs = (now - prev.SampledAtUtc).TotalMilliseconds;
                            if (elapsedMs >= 150)
                            {
                                double cpuDeltaMs = (currentCpu - prev.TotalCpu).TotalMilliseconds;
                                cpuPct = Math.Clamp(Math.Round((cpuDeltaMs / (elapsedMs * coreCount)) * 100.0, 1), 0, 100);
                            }
                        }
                        PreviousCpuSamples[pid] = (currentCpu, now);
                    }
                    catch
                    {
                        // Protected/system processes may deny TotalProcessorTime without elevation.
                    }

                    string windowTitle = string.Empty;
                    try { windowTitle = proc.MainWindowTitle ?? string.Empty; } catch { }

                    string? exePath = null;
                    try { exePath = proc.MainModule?.FileName; } catch { }

                    bool isProtected = IsProtectedSystemProcess(name, pid);
                    bool highCpu = cpuPct >= 20.0;
                    bool highMem = memMb >= 750.0;
                    string reason = (highCpu, highMem) switch
                    {
                        (true, true) => "Alto consumo simultâneo de CPU e RAM",
                        (true, false) => "Alto uso de CPU",
                        (false, true) => "Alto uso de memória RAM",
                        _ => "Normal"
                    };

                    results.Add(new ProcessResourceSnapshot(
                        pid,
                        name,
                        windowTitle,
                        cpuPct,
                        memMb,
                        threads,
                        isProtected,
                        highCpu || highMem,
                        reason,
                        exePath
                    ));
                }
                catch { }
                finally
                {
                    proc.Dispose();
                }
            }

            // Prune exited PIDs from cache
            foreach (var pid in PreviousCpuSamples.Keys)
            {
                if (!activePids.Contains(pid))
                    PreviousCpuSamples.TryRemove(pid, out _);
            }

            return results
                .OrderByDescending(p => p.CpuUsagePercent)
                .ThenByDescending(p => p.MemoryMb)
                .Take(Math.Clamp(limit, 5, 100))
                .ToList();
        }, cancellationToken);
    }

    public static ProcessTerminationResult TerminateNonEssentialProcess(
        int processId,
        string expectedProcessName,
        bool userConfirmed)
    {
        if (!userConfirmed)
            return new ProcessTerminationResult(false, processId, expectedProcessName, "Confirmação explícita obrigatória antes de encerrar um processo.");

        if (IsProtectedSystemProcess(expectedProcessName, processId))
            return new ProcessTerminationResult(false, processId, expectedProcessName, "Bloqueado: processos essenciais do Windows, segurança e anti-cheat não podem ser encerrados.");

        try
        {
            using var proc = Process.GetProcessById(processId);
            if (!string.Equals(proc.ProcessName, expectedProcessName?.Trim(), StringComparison.OrdinalIgnoreCase))
            {
                return new ProcessTerminationResult(false, processId, expectedProcessName ?? string.Empty,
                    $"PID {processId} não corresponde mais ao processo '{expectedProcessName}'. Operação cancelada por segurança.");
            }

            if (IsProtectedSystemProcess(proc.ProcessName, proc.Id))
            {
                return new ProcessTerminationResult(false, processId, proc.ProcessName,
                    "Bloqueado: processo protegido do sistema.");
            }

            proc.Kill(entireProcessTree: false);
            return new ProcessTerminationResult(true, processId, proc.ProcessName,
                $"Processo '{proc.ProcessName}' (PID {processId}) encerrado com sucesso.");
        }
        catch (ArgumentException)
        {
            return new ProcessTerminationResult(false, processId, expectedProcessName ?? string.Empty, "O processo já foi encerrado.");
        }
        catch (Exception ex)
        {
            return new ProcessTerminationResult(false, processId, expectedProcessName ?? string.Empty, $"Não foi possível encerrar o processo: {ex.Message}");
        }
    }

    public static IReadOnlyList<DiskSmartHealthReport> QueryDiskSmartHealth()
    {
        if (!OperatingSystem.IsWindows())
        {
            return new[]
            {
                new DiskSmartHealthReport(
                    "N/A",
                    "Ambiente não-Windows",
                    "N/D",
                    "N/D",
                    0,
                    SmartSupported: false,
                    PredictFailure: null,
                    HealthStatus: "Indisponível",
                    DiagnosticDetail: "Leitura SMART física via WMI (MSStorageDriver_FailurePredictStatus) requer execução nativa no Windows."
                )
            };
        }

        var reports = new List<DiskSmartHealthReport>();
        var smartByInstance = new Dictionary<string, (bool PredictFailure, string Reason)>(StringComparer.OrdinalIgnoreCase);

        try
        {
            using var smartSearcher = new ManagementObjectSearcher(@"root\WMI", "SELECT InstanceName, PredictFailure, Reason FROM MSStorageDriver_FailurePredictStatus");
            foreach (ManagementObject obj in smartSearcher.Get())
            {
                string instance = obj["InstanceName"]?.ToString() ?? string.Empty;
                bool predict = obj["PredictFailure"] is bool b && b;
                string reason = obj["Reason"]?.ToString() ?? "0";
                if (!string.IsNullOrWhiteSpace(instance))
                {
                    smartByInstance[instance] = (predict, reason);
                }
            }
        }
        catch
        {
            // Some NVMe/RAID controllers or non-elevated sessions block root\WMI SMART classes.
        }

        try
        {
            using var driveSearcher = new ManagementObjectSearcher("SELECT DeviceID, PNPDeviceID, Model, InterfaceType, MediaType, Size, Status FROM Win32_DiskDrive");
            foreach (ManagementObject drive in driveSearcher.Get())
            {
                string deviceId = drive["DeviceID"]?.ToString() ?? "Disk";
                string pnpId = drive["PNPDeviceID"]?.ToString() ?? string.Empty;
                string model = drive["Model"]?.ToString()?.Trim() ?? "Unidade de Armazenamento";
                string iface = drive["InterfaceType"]?.ToString() ?? "Desconhecida";
                string media = drive["MediaType"]?.ToString() ?? "Fixo";
                double sizeGb = 0;
                if (drive["Size"] != null && ulong.TryParse(drive["Size"].ToString(), out ulong bytes))
                {
                    sizeGb = Math.Round(bytes / (1024.0 * 1024.0 * 1024.0), 1);
                }
                string wmiStatus = drive["Status"]?.ToString() ?? "Desconhecido";

                var smartMatch = smartByInstance.FirstOrDefault(kv =>
                    !string.IsNullOrWhiteSpace(pnpId) &&
                    kv.Key.Contains(pnpId, StringComparison.OrdinalIgnoreCase));

                bool hasSmart = !string.IsNullOrWhiteSpace(smartMatch.Key);
                bool? predictFail = hasSmart ? smartMatch.Value.PredictFailure : null;
                string health = hasSmart
                    ? (predictFail == true ? "Alerta Crítico SMART" : "Saudável (SMART OK)")
                    : (string.Equals(wmiStatus, "OK", StringComparison.OrdinalIgnoreCase)
                        ? "OK (WMI — SMART não exposto pelo controlador)"
                        : wmiStatus);

                string detail = hasSmart
                    ? (predictFail == true
                        ? $"Controlador reportou risco iminente de falha (Reason={smartMatch.Value.Reason}). Faça backup imediato."
                        : "Atributo MSStorageDriver_FailurePredictStatus = False (sem previsão de falha).")
                    : "Controlador/permissão não expôs atributos SMART via root\\WMI; status obtido apenas via Win32_DiskDrive.";

                reports.Add(new DiskSmartHealthReport(
                    deviceId, model, iface, media, sizeGb, hasSmart, predictFail, health, detail
                ));
            }
        }
        catch (Exception ex)
        {
            reports.Add(new DiskSmartHealthReport(
                "WMI",
                "Consulta de discos indisponível",
                "N/D",
                "N/D",
                0,
                false,
                null,
                "Erro de leitura",
                $"Não foi possível consultar Win32_DiskDrive: {ex.Message}"
            ));
        }

        return reports;
    }
}

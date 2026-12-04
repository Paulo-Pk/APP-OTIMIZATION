using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Management;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32;
using LibreHardwareMonitor.Hardware;
using PCControlUltimate.Core.Interfaces;
using PCControlUltimate.Core.Models;

namespace PCControlUltimate.Hardware;

public class LibreHardwareMonitorWrapper : IHardwareMonitorService
{
    private object? _computer;
    private Timer? _pollingTimer;
    private readonly SemaphoreSlim _captureLock = new(1, 1);
    private readonly object _pollingLock = new();
    private volatile bool _disposed;

    private bool _staticWmiProbed;
    private string? _cachedWmiCpuName;
    private int? _cachedPhysicalCores;
    private int? _cachedLogicalProcessors;
    private string? _cachedRamGeneration;
    private int? _cachedRamSpeedMt;
    private DateTime _lastWmiGpuProbeUtc = DateTime.MinValue;
    private IReadOnlyList<GpuAdapterTelemetryPoint> _cachedWmiGpuAdapters = Array.Empty<GpuAdapterTelemetryPoint>();
    private DateTime _lastWmiCpuClockProbeUtc = DateTime.MinValue;
    private float? _cachedWmiCpuClockMhz;
    private DateTime _lastWmiCpuTempProbeUtc = DateTime.MinValue;
    private float? _cachedWmiCpuTempC;
    private DateTime _lastWmiCpuLoadProbeUtc = DateTime.MinValue;
    private float? _cachedWmiCpuLoadPct;

    public bool IsAvailable { get; private set; }
    public SensorReadingStatus CurrentStatus { get; private set; } = SensorReadingStatus.ReadingUnavailable;
    public string? LastCommunicationError { get; private set; }
    public event EventHandler<HardwareSnapshot>? TelemetryUpdated;

    public LibreHardwareMonitorWrapper()
    {
    }

    [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
    private Computer EnsureComputer()
    {
        if (_computer is Computer existing)
            return existing;

        var created = new Computer
        {
            IsCpuEnabled = true,
            IsGpuEnabled = true,
            IsMemoryEnabled = true,
            IsMotherboardEnabled = true,
            IsControllerEnabled = true,
            IsStorageEnabled = true,
            IsNetworkEnabled = false
        };
        _computer = created;
        return created;
    }

    public static bool IsSystemDrive(string? driveName, string? systemDrive)
    {
        if (string.IsNullOrWhiteSpace(driveName) || string.IsNullOrWhiteSpace(systemDrive))
            return false;

        return string.Equals(
            driveName.Trim().TrimEnd('\\'),
            systemDrive.Trim().TrimEnd('\\'),
            StringComparison.OrdinalIgnoreCase);
    }

    public Task InitializeAsync(CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();
        _captureLock.Wait(cancellationToken);
        try
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (_disposed) throw new ObjectDisposedException(nameof(LibreHardwareMonitorWrapper));
            if (!OperatingSystem.IsWindows())
            {
                IsAvailable = false;
                CurrentStatus = SensorReadingStatus.SensorNotSupported;
                LastCommunicationError = "Leitura física via LibreHardwareMonitor requer sistema operacional Windows nativo.";
                return Task.CompletedTask;
            }

            try
            {
                EnsureComputer().Open();
                IsAvailable = true;
                CurrentStatus = SensorReadingStatus.Available;
                LastCommunicationError = null;
            }
            catch (Exception ex)
            {
                IsAvailable = false;
                CurrentStatus = SensorReadingStatus.CommunicationFailure;
                LastCommunicationError = $"Falha ao inicializar sensores de hardware (verifique elevação UAC): {ex.Message}";
            }
            return Task.CompletedTask;
        }
        finally
        {
            _captureLock.Release();
        }
    }

    public static bool IsPawnIoInstalled()
    {
        if (!OperatingSystem.IsWindows()) return false;
        try
        {
            using var serviceKey = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\PawnIO");
            if (serviceKey != null) return true;
        }
        catch { }

        try
        {
            string programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string sysDir = Environment.SystemDirectory;
            if (File.Exists(Path.Combine(programFiles, "PawnIO", "PawnIO.sys")) ||
                File.Exists(Path.Combine(programFiles, "PawnIO", "PawnIOLib.dll")) ||
                File.Exists(Path.Combine(sysDir, "drivers", "PawnIO.sys")))
            {
                return true;
            }
        }
        catch { }

        return false;
    }

    public async Task<bool> ReopenSensorsAsync(CancellationToken cancellationToken = default)
    {
        await _captureLock.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            if (_disposed || !OperatingSystem.IsWindows()) return false;
            try
            {
                if (_computer is Computer existing)
                {
                    existing.Close();
                }
            }
            catch { }

            _computer = null;
            _cachedWmiCpuTempC = null;
            _lastWmiCpuTempProbeUtc = DateTime.MinValue;

            try
            {
                EnsureComputer().Open();
                IsAvailable = true;
                CurrentStatus = SensorReadingStatus.Available;
                LastCommunicationError = null;
                return true;
            }
            catch (Exception ex)
            {
                IsAvailable = false;
                CurrentStatus = SensorReadingStatus.CommunicationFailure;
                LastCommunicationError = $"Falha ao reinicializar sensores após instalar driver térmico: {ex.Message}";
                return false;
            }
        }
        finally
        {
            _captureLock.Release();
        }
    }

    public async Task<HardwareSnapshot> CaptureSnapshotAsync()
    {
        await _captureLock.WaitAsync().ConfigureAwait(false);
        try
        {
            return await CaptureSnapshotCoreAsync().ConfigureAwait(false);
        }
        finally
        {
            _captureLock.Release();
        }
    }

    private Task<HardwareSnapshot> CaptureSnapshotCoreAsync()
    {
        if (_disposed)
        {
            return Task.FromResult(new HardwareSnapshot(
                DateTime.UtcNow,
                null, null, null, null, null, null, null, null,
                Array.Empty<SensorDataPoint>(),
                MonitorStatus: SensorReadingStatus.CommunicationFailure,
                DiagnosticMessage: "Serviço de monitoramento encerrado (Disposed)."
            ));
        }

        if (!IsAvailable)
        {
            return Task.FromResult(new HardwareSnapshot(
                DateTime.UtcNow,
                null, null, null, null, null, null, null, null,
                Array.Empty<SensorDataPoint>(),
                MonitorStatus: CurrentStatus,
                DiagnosticMessage: LastCommunicationError ?? "Sensores de hardware indisponíveis."
            ));
        }

        // Clear transient read errors before each fresh sample so a recovered sensor
        // does not leave the entire monitor permanently marked as failed.
        CurrentStatus = SensorReadingStatus.Available;
        LastCommunicationError = null;

        string? cpuModel = null;
        float? cpuTemp = null;
        int cpuTempPriority = 0;
        float? cpuLoad = null;
        float? cpuClock = null;
        float? cpuClockFallback = null;
        float? cpuPower = null;

        string? gpuModel = null;
        float? gpuTemp = null;
        float? gpuHotspot = null;
        float? gpuLoad = null;
        float? gpuClock = null;
        float? gpuPower = null;
        float? gpuFanRpm = null;
        float? gpuVramUsed = null;
        float? gpuVramTotal = null;

        float? ramUsed = null;
        float? ramAvailable = null;
        float? ramTotal = null;
        string? motherboardModel = null;

        var sensorList = new List<SensorDataPoint>();
        var storageDrives = new List<StorageTelemetryPoint>();
        var gpuAdapters = new List<GpuAdapterTelemetryPoint>();

        try
        {
            // Order hardware so discrete GPUs are listed before integrated GPUs without favoring any specific vendor/model
            var orderedHardware = new List<IHardware>();
            foreach (var rootHardware in EnsureComputer().Hardware)
                AddHardwareTree(rootHardware, orderedHardware);
            orderedHardware.Sort((a, b) => GetHardwarePriorityScore(b).CompareTo(GetHardwarePriorityScore(a)));

            foreach (var hardware in orderedHardware)
            {
                try
                {
                    hardware.Update();
                }
                catch (Exception hwEx)
                {
                    sensorList.Add(new SensorDataPoint(
                        $"{hardware.Identifier}/comm-error",
                        $"{hardware.Name} (Erro de leitura)",
                        hardware.HardwareType.ToString(),
                        "Diagnostic",
                        null,
                        string.Empty,
                        false,
                        SensorReadingStatus.CommunicationFailure
                    ));
                    CurrentStatus = SensorReadingStatus.CommunicationFailure;
                    LastCommunicationError = $"Falha ao atualizar '{hardware.Name}': {hwEx.Message}";
                    continue;
                }

                bool isGpuHardware = hardware.HardwareType is HardwareType.GpuNvidia or HardwareType.GpuAmd or HardwareType.GpuIntel;
                bool isPrimaryGpuCandidate = false;

                if (hardware.HardwareType == HardwareType.Cpu && string.IsNullOrWhiteSpace(cpuModel))
                {
                    cpuModel = hardware.Name;
                }
                else if (hardware.HardwareType == HardwareType.Motherboard && string.IsNullOrWhiteSpace(motherboardModel))
                {
                    motherboardModel = hardware.Name;
                }
                else if (isGpuHardware && string.IsNullOrWhiteSpace(gpuModel))
                {
                    gpuModel = hardware.Name;
                    isPrimaryGpuCandidate = true;
                }

                float? driveTemp = null;
                float? adapterCoreTemp = null;
                float? adapterFallbackCoreTemp = null;
                float? adapterHotspot = null;
                float? adapterLoad = null;
                float? adapterClock = null;
                float? adapterPower = null;
                float? adapterFanRpm = null;
                float? adapterVramUsed = null;
                float? adapterVramTotal = null;
                float? adapterDedicatedVramUsed = null;
                float? adapterDedicatedVramTotal = null;

                foreach (var sensor in hardware.Sensors)
                {
                    bool hasValidReading = sensor.Value.HasValue &&
                        !float.IsNaN(sensor.Value.Value) &&
                        !float.IsInfinity(sensor.Value.Value) &&
                        (sensor.SensorType != SensorType.Temperature || (sensor.Value.Value > 0f && sensor.Value.Value <= 130f));
                    var status = hasValidReading
                        ? SensorReadingStatus.Available
                        : SensorReadingStatus.ReadingUnavailable;

                    var point = new SensorDataPoint(
                        sensor.Identifier.ToString(),
                        sensor.Name,
                        hardware.HardwareType.ToString(),
                        sensor.SensorType.ToString(),
                        hasValidReading ? sensor.Value : null,
                        sensor.SensorType switch
                        {
                            SensorType.Temperature => "°C",
                            SensorType.Load => "%",
                            SensorType.Clock => "MHz",
                            SensorType.Voltage => "V",
                            SensorType.Power => "W",
                            SensorType.Fan => "RPM",
                            _ => string.Empty
                        },
                        hasValidReading,
                        status
                    );
                    sensorList.Add(point);

                    if (!hasValidReading) continue;

                    if (hardware.HardwareType == HardwareType.Cpu)
                    {
                        if (sensor.SensorType == SensorType.Temperature && sensor.Value is > 0)
                        {
                            int candidatePriority = GetCpuTemperatureSensorPriority(sensor.Name);
                            if (IsBetterCpuTemperatureReading(
                                cpuTemp,
                                cpuTempPriority,
                                sensor.Value.Value,
                                candidatePriority))
                            {
                                cpuTemp = sensor.Value;
                                cpuTempPriority = candidatePriority;
                            }
                        }
                        if (sensor.SensorType == SensorType.Load && sensor.Name.Contains("Total", StringComparison.OrdinalIgnoreCase))
                            cpuLoad ??= sensor.Value;
                        if (sensor.SensorType == SensorType.Clock && sensor.Value is > 0)
                        {
                            // Ignore zero-MHz readings from sleeping cores and bus-clock sensors (e.g. 100 MHz Bus Speed),
                            // reporting the fastest currently active core instead of freezing on the first core sensor.
                            if (!sensor.Name.Contains("Bus", StringComparison.OrdinalIgnoreCase))
                            {
                                cpuClockFallback = Math.Max(cpuClockFallback ?? 0, sensor.Value.Value);
                            }
                            if (sensor.Name.Contains("Core", StringComparison.OrdinalIgnoreCase))
                                cpuClock = Math.Max(cpuClock ?? 0, sensor.Value.Value);
                        }
                        if (sensor.SensorType == SensorType.Power &&
                            (sensor.Name.Contains("Package", StringComparison.OrdinalIgnoreCase) ||
                             sensor.Name.Contains("Cores", StringComparison.OrdinalIgnoreCase)))
                        {
                            cpuPower ??= sensor.Value;
                        }
                    }
                    else if (hardware.HardwareType is HardwareType.Motherboard or HardwareType.SuperIO or HardwareType.EmbeddedController or HardwareType.Cooler)
                    {
                        // When Windows 11 HVCI / Memory Integrity or standard user mode blocks direct CPU MSR temperature sensors,
                        // many boards and notebooks expose the CPU socket/package/PECI/TMPIN/EC sensor on Motherboard/SuperIO/EC nodes.
                        if (sensor.SensorType == SensorType.Temperature && sensor.Value is >= 10f and <= 115f &&
                            !sensor.Name.Contains("GPU", StringComparison.OrdinalIgnoreCase) &&
                            !sensor.Name.Contains("VRM", StringComparison.OrdinalIgnoreCase) &&
                            !sensor.Name.Contains("Chipset", StringComparison.OrdinalIgnoreCase) &&
                            !sensor.Name.Contains("PCH", StringComparison.OrdinalIgnoreCase))
                        {
                            int motherboardCpuTempPriority =
                                (sensor.Name.Contains("CPU", StringComparison.OrdinalIgnoreCase) ||
                                 sensor.Name.Contains("Tctl", StringComparison.OrdinalIgnoreCase) ||
                                 sensor.Name.Contains("Tdie", StringComparison.OrdinalIgnoreCase) ||
                                 sensor.Name.Contains("PECI", StringComparison.OrdinalIgnoreCase) ||
                                 sensor.Name.Contains("Package", StringComparison.OrdinalIgnoreCase) ||
                                 sensor.Name.Contains("Socket", StringComparison.OrdinalIgnoreCase))
                                    ? 15
                                    : (sensor.Name.StartsWith("TMPIN", StringComparison.OrdinalIgnoreCase) ||
                                       sensor.Name.Contains("Temperature #1", StringComparison.OrdinalIgnoreCase) ||
                                       sensor.Name.Contains("System", StringComparison.OrdinalIgnoreCase))
                                        ? 6
                                        : 3;
                            if (cpuTemp is null || motherboardCpuTempPriority > cpuTempPriority)
                            {
                                cpuTemp = sensor.Value;
                                cpuTempPriority = motherboardCpuTempPriority;
                            }
                        }
                    }
                    else if (isGpuHardware)
                    {
                        if (sensor.SensorType == SensorType.Temperature && sensor.Value is > 0)
                        {
                            if (IsGpuHotspotTemperatureSensor(sensor.Name))
                            {
                                adapterHotspot ??= sensor.Value;
                            }
                            else if ((sensor.Name.Contains("Core", StringComparison.OrdinalIgnoreCase) ||
                                      sensor.Name.Contains("Edge", StringComparison.OrdinalIgnoreCase) ||
                                      sensor.Name.Contains("GPU Temp", StringComparison.OrdinalIgnoreCase) ||
                                      sensor.Name.Equals("GPU", StringComparison.OrdinalIgnoreCase) ||
                                      sensor.Name.Equals("GPU Temperature", StringComparison.OrdinalIgnoreCase)) &&
                                     !sensor.Name.Contains("Memory", StringComparison.OrdinalIgnoreCase) &&
                                     !sensor.Name.Contains("SoC", StringComparison.OrdinalIgnoreCase))
                            {
                                adapterCoreTemp ??= sensor.Value;
                            }
                            else if (!sensor.Name.Contains("Memory", StringComparison.OrdinalIgnoreCase) &&
                                     !sensor.Name.Contains("VRAM", StringComparison.OrdinalIgnoreCase) &&
                                     !sensor.Name.Contains("SoC", StringComparison.OrdinalIgnoreCase))
                            {
                                // Keep any other valid non-memory, non-hotspot GPU temperature sensor
                                // as a fallback only when the driver does not label the core/edge sensor explicitly.
                                adapterFallbackCoreTemp ??= sensor.Value;
                            }
                        }
                        if (sensor.SensorType == SensorType.Load && sensor.Name.Contains("Core", StringComparison.OrdinalIgnoreCase))
                            adapterLoad ??= sensor.Value;
                        if (sensor.SensorType == SensorType.Clock && sensor.Name.Contains("Core", StringComparison.OrdinalIgnoreCase))
                            adapterClock ??= sensor.Value;
                        if (sensor.SensorType == SensorType.Power)
                            adapterPower ??= sensor.Value;
                        if (sensor.SensorType == SensorType.Fan)
                            adapterFanRpm ??= sensor.Value;
                        // Only the GPU's dedicated-memory sensors represent VRAM.
                        // "D3D Shared Memory" is backed by system RAM and must never be
                        // merged into the dedicated VRAM figures.
                        if (sensor.SensorType == SensorType.SmallData &&
                            sensor.Name.Equals("GPU Memory Used", StringComparison.OrdinalIgnoreCase))
                            adapterVramUsed ??= sensor.Value;
                        if (sensor.SensorType == SensorType.SmallData &&
                            sensor.Name.Equals("GPU Memory Total", StringComparison.OrdinalIgnoreCase))
                            adapterVramTotal ??= sensor.Value;

                        // Some drivers expose dedicated VRAM only through the D3D counters.
                        // Keep these as a fallback, but intentionally ignore D3D Shared Memory.
                        if (sensor.SensorType == SensorType.SmallData &&
                            sensor.Name.Equals("D3D Dedicated Memory Used", StringComparison.OrdinalIgnoreCase))
                            adapterDedicatedVramUsed ??= sensor.Value;
                        if (sensor.SensorType == SensorType.SmallData &&
                            sensor.Name.Equals("D3D Dedicated Memory Total", StringComparison.OrdinalIgnoreCase))
                            adapterDedicatedVramTotal ??= sensor.Value;

                        if (isPrimaryGpuCandidate)
                        {
                            gpuTemp ??= adapterCoreTemp;
                            gpuHotspot ??= adapterHotspot;
                            gpuLoad ??= adapterLoad;
                            gpuClock ??= adapterClock;
                            gpuPower ??= adapterPower;
                            gpuFanRpm ??= adapterFanRpm;
                            gpuVramUsed ??= adapterVramUsed;
                            gpuVramTotal ??= adapterVramTotal;
                        }
                    }
                    else if (hardware.HardwareType == HardwareType.Memory &&
                             hardware.Identifier.ToString().Equals("/ram", StringComparison.OrdinalIgnoreCase) &&
                             !hardware.Name.Contains("Virtual", StringComparison.OrdinalIgnoreCase))
                    {
                        // LibreHardwareMonitor also reports "Virtual Memory" as HardwareType.Memory
                        // (with a /vram identifier). That is the page file, not physical RAM or GPU VRAM.
                        // The physical RAM node (/ram) may be named "Total Memory" or "Generic Memory" depending on SMBIOS.
                        if (sensor.SensorType == SensorType.Data && sensor.Name.Equals("Memory Used", StringComparison.OrdinalIgnoreCase))
                            ramUsed ??= sensor.Value;
                        if (sensor.SensorType == SensorType.Data && sensor.Name.Equals("Memory Available", StringComparison.OrdinalIgnoreCase))
                            ramAvailable ??= sensor.Value;
                    }
                    else if (hardware.HardwareType == HardwareType.Storage)
                    {
                        if (sensor.SensorType == SensorType.Temperature && sensor.Value is > 0)
                            driveTemp ??= sensor.Value;
                    }
                }

                if (isGpuHardware)
                {
                    adapterCoreTemp ??= adapterFallbackCoreTemp;
                    adapterVramUsed ??= adapterDedicatedVramUsed;
                    adapterVramTotal ??= adapterDedicatedVramTotal;

                    if (isPrimaryGpuCandidate)
                    {
                        gpuTemp ??= adapterCoreTemp;
                    }

                    gpuAdapters.Add(new GpuAdapterTelemetryPoint(
                        Model: hardware.Name,
                        HardwareType: hardware.HardwareType.ToString(),
                        CoreTempC: adapterCoreTemp,
                        HotspotTempC: adapterHotspot,
                        LoadPercent: adapterLoad,
                        CoreClockMhz: adapterClock,
                        PowerWatts: adapterPower,
                        FanRpm: adapterFanRpm,
                        VramUsedMb: adapterVramUsed,
                        VramTotalMb: adapterVramTotal,
                        DriverVersion: null,
                        PnpDeviceId: hardware.Identifier.ToString(),
                        SensorIdentifier: hardware.Identifier.ToString()
                    ));
                }

                if (hardware.HardwareType == HardwareType.Storage)
                {
                    storageDrives.Add(new StorageTelemetryPoint(
                        Model: hardware.Name,
                        CapacityGb: null,
                        FreeSpaceGb: null,
                        TemperatureC: driveTemp
                    ));
                }
            }
        }
        catch (Exception ex)
        {
            CurrentStatus = SensorReadingStatus.CommunicationFailure;
            LastCommunicationError = $"Erro de comunicação ao ler sensores: {ex.Message}";
        }

        // Enrich with cached Windows WMI / Registry / Win32 counters when running on Windows
        if (OperatingSystem.IsWindows())
        {
            EnsureStaticHardwareMetadataProbed();

            if (string.IsNullOrWhiteSpace(cpuModel) && !string.IsNullOrWhiteSpace(_cachedWmiCpuName))
            {
                cpuModel = _cachedWmiCpuName;
            }

            // Merge complementary WMI & Registry GPU adapters (which provide 64-bit qwMemorySize VRAM Total, DriverVersion, and PNPDeviceID)
            if ((DateTime.UtcNow - _lastWmiGpuProbeUtc).TotalSeconds >= 30)
            {
                _cachedWmiGpuAdapters = UniversalHardwareEngine.QueryWmiAndRegistryGpuAdapters();
                _lastWmiGpuProbeUtc = DateTime.UtcNow;
            }

            if (_cachedWmiGpuAdapters.Count > 0)
            {
                var mergedAdapters = UniversalHardwareEngine.MergeGpuAdapters(gpuAdapters, _cachedWmiGpuAdapters);
                var physicalMerged = mergedAdapters
                    .Where(a =>
                    {
                        var kind = UniversalHardwareEngine.ClassifyGpuAdapterKind(a.Model, a.PnpDeviceId, null, a.HardwareType);
                        return kind is GpuAdapterKind.PhysicalDiscrete or GpuAdapterKind.PhysicalIntegrated;
                    })
                    .OrderByDescending(a =>
                        UniversalHardwareEngine.ClassifyGpuAdapterKind(a.Model, a.PnpDeviceId, null, a.HardwareType) == GpuAdapterKind.PhysicalDiscrete)
                    .ThenByDescending(a => a.CoreTempC.HasValue || a.LoadPercent.HasValue)
                    .ThenByDescending(a => a.VramTotalMb ?? 0f)
                    .ToList();

                if (physicalMerged.Count > 0)
                {
                    gpuAdapters = physicalMerged;
                    var primaryPhysical = physicalMerged[0];
                    gpuModel ??= primaryPhysical.Model;
                    if (string.Equals(primaryPhysical.Model, gpuModel, StringComparison.OrdinalIgnoreCase) || gpuTemp is null)
                    {
                        gpuModel = primaryPhysical.Model;
                        gpuTemp ??= primaryPhysical.CoreTempC;
                        gpuHotspot ??= primaryPhysical.HotspotTempC;
                        gpuLoad ??= primaryPhysical.LoadPercent;
                        gpuClock ??= primaryPhysical.CoreClockMhz;
                        gpuPower ??= primaryPhysical.PowerWatts;
                        gpuFanRpm ??= primaryPhysical.FanRpm;
                        gpuVramUsed ??= primaryPhysical.VramUsedMb;
                        gpuVramTotal ??= primaryPhysical.VramTotalMb;
                    }
                }
            }
        }

        // Explicitly record SensorNotSupported if GPU is present but Hotspot sensor is not exposed by the hardware
        if (!string.IsNullOrWhiteSpace(gpuModel) && !gpuHotspot.HasValue)
        {
            sensorList.Add(new SensorDataPoint(
                "/gpu/hotspot-unsupported",
                "GPU Hot Spot",
                "Gpu",
                "Temperature",
                null,
                "°C",
                false,
                SensorReadingStatus.SensorNotSupported
            ));
        }

        // Also append logical fixed volumes: physical drive sensors do not expose mount-point capacity.
        float? primaryPhysicalDriveTemp = storageDrives.FirstOrDefault(d => d.TemperatureC.HasValue)?.TemperatureC;
        try
        {
            foreach (var drive in DriveInfo.GetDrives())
            {
                if (drive.IsReady && drive.DriveType == DriveType.Fixed)
                {
                    float totalGb = (float)Math.Round(drive.TotalSize / (1024.0 * 1024.0 * 1024.0), 1);
                    float freeGb = (float)Math.Round(drive.AvailableFreeSpace / (1024.0 * 1024.0 * 1024.0), 1);
                    string label = string.IsNullOrWhiteSpace(drive.VolumeLabel) ? "Sem rótulo" : drive.VolumeLabel;
                    bool isSys = IsSystemDrive(drive.Name, Environment.GetEnvironmentVariable("SystemDrive"));
                    storageDrives.Add(new StorageTelemetryPoint(
                        Model: $"Volume {drive.Name.TrimEnd('\\')} — {label}",
                        CapacityGb: totalGb,
                        FreeSpaceGb: freeGb,
                        TemperatureC: isSys ? primaryPhysicalDriveTemp : null,
                        IsSystemDisk: isSys
                    ));
                }
            }
        }
        catch { }

        if (ramUsed.HasValue && ramAvailable.HasValue)
            ramTotal = ramUsed.Value + ramAvailable.Value;

        if (OperatingSystem.IsWindows() && (!ramUsed.HasValue || !ramTotal.HasValue))
        {
            var (winTotalGb, winUsedGb) = TryReadWin32PhysicalMemoryGb();
            ramTotal ??= winTotalGb;
            ramUsed ??= winUsedGb;
        }

        // Keep the legacy top-level GPU VRAM fields consistent with the selected
        // primary adapter, including when only the D3D dedicated-memory fallback exists.
        var primaryGpuTelemetry = gpuAdapters.FirstOrDefault(adapter =>
            string.Equals(adapter.Model, gpuModel, StringComparison.OrdinalIgnoreCase))
            ?? gpuAdapters.FirstOrDefault();
        gpuVramUsed ??= primaryGpuTelemetry?.VramUsedMb;
        gpuVramTotal ??= primaryGpuTelemetry?.VramTotalMb;

        cpuClock ??= cpuClockFallback;
        if (OperatingSystem.IsWindows())
        {
            if (!cpuClock.HasValue)
            {
                cpuClock = TryGetWmiCpuCurrentClockMhz();
            }

            if (!cpuTemp.HasValue || cpuTemp.Value <= 0f)
            {
                cpuTemp = TryGetWmiCpuTemperatureC();
                if (cpuTemp.HasValue && cpuTemp.Value > 0f)
                {
                    sensorList.Add(new SensorDataPoint(
                        "/wmi/cpu/temperature",
                        "CPU Thermal Zone (ACPI/WMI)",
                        "Cpu",
                        "Temperature",
                        cpuTemp,
                        "°C",
                        true,
                        SensorReadingStatus.Available
                    ));
                }
            }

            // Notebook / APU SoC On-Die Fallback:
            // On Windows 11 notebooks with HVCI / Memory Integrity or standard user privileges, MSR Ring-0 access is blocked
            // and many OEM BIOSes hide ACPI ThermalZone counters. However, the integrated GPU (Intel UHD/Iris/Arc or AMD Radeon iGPU)
            // sits on the exact same processor silicon die as the CPU cores and exposes its temperature in User-Mode via D3DKMT.
            if (!cpuTemp.HasValue || cpuTemp.Value <= 0f)
            {
                var apuOnDieAdapter = gpuAdapters.FirstOrDefault(a =>
                    (a.CoreTempC is > 10f and <= 115f || a.HotspotTempC is > 10f and <= 115f) &&
                    IsIntegratedGpuName(a.Model));

                float? onDieTemp = apuOnDieAdapter?.CoreTempC ?? apuOnDieAdapter?.HotspotTempC;
                if (onDieTemp is > 10f and <= 115f)
                {
                    cpuTemp = (float)Math.Round(onDieTemp.Value, 1);
                    sensorList.Add(new SensorDataPoint(
                        "/apu/cpu/temperature",
                        "CPU Package / APU Die (D3D SoC Sensor)",
                        "Cpu",
                        "Temperature",
                        cpuTemp,
                        "°C",
                        true,
                        SensorReadingStatus.Available
                    ));
                }
            }

            if (cpuTemp.HasValue && cpuTemp.Value <= 0f)
            {
                cpuTemp = null;
            }

            if (!cpuLoad.HasValue)
            {
                cpuLoad = TryGetWmiCpuLoadPercent();
            }
        }

        var snapshot = new HardwareSnapshot(
            DateTime.UtcNow,
            cpuTemp,
            cpuLoad,
            gpuTemp,
            gpuHotspot,
            gpuVramUsed,
            gpuVramTotal,
            ramUsed,
            ramTotal,
            sensorList,
            cpuModel,
            cpuClock,
            cpuPower,
            gpuModel,
            gpuLoad,
            gpuClock,
            gpuPower,
            gpuFanRpm,
            storageDrives,
            CurrentStatus,
            LastCommunicationError,
            gpuAdapters,
            _cachedPhysicalCores,
            _cachedLogicalProcessors,
            _cachedRamGeneration,
            _cachedRamSpeedMt,
            motherboardModel,
            PawnIoDriverInstalled: OperatingSystem.IsWindows() ? IsPawnIoInstalled() : null
        );

        return Task.FromResult(snapshot);
    }

    private void EnsureStaticHardwareMetadataProbed()
    {
        if (_staticWmiProbed || !OperatingSystem.IsWindows()) return;
        _staticWmiProbed = true;

        try
        {
            var (cpuName, physCores, logCores) = UniversalHardwareEngine.QueryWmiCpuDetails();
            _cachedWmiCpuName = cpuName;
            _cachedPhysicalCores = physCores;
            _cachedLogicalProcessors = logCores ?? Math.Max(1, Environment.ProcessorCount);
        }
        catch
        {
            _cachedLogicalProcessors = Math.Max(1, Environment.ProcessorCount);
        }

        try
        {
            var (memGen, memSpeed) = UniversalHardwareEngine.QueryWmiMemoryDetails();
            _cachedRamGeneration = memGen;
            _cachedRamSpeedMt = memSpeed;
        }
        catch { }
    }

    private float? TryGetWmiCpuCurrentClockMhz()
    {
        if (!OperatingSystem.IsWindows()) return null;
        if ((DateTime.UtcNow - _lastWmiCpuClockProbeUtc).TotalSeconds < 3)
            return _cachedWmiCpuClockMhz;

        _lastWmiCpuClockProbeUtc = DateTime.UtcNow;
        try
        {
            using var searcher = new ManagementObjectSearcher("SELECT CurrentClockSpeed FROM Win32_Processor");
            using var collection = searcher.Get();
            float maxClock = 0f;
            foreach (ManagementBaseObject obj in collection)
            {
                if (obj["CurrentClockSpeed"] != null &&
                    float.TryParse(obj["CurrentClockSpeed"].ToString(), out float clk) &&
                    clk > maxClock)
                {
                    maxClock = clk;
                }
            }
            _cachedWmiCpuClockMhz = maxClock > 0 ? maxClock : null;
        }
        catch { }

        return _cachedWmiCpuClockMhz;
    }

    private float? TryGetWmiCpuTemperatureC()
    {
        if (!OperatingSystem.IsWindows()) return null;
        if ((DateTime.UtcNow - _lastWmiCpuTempProbeUtc).TotalSeconds < 2)
            return _cachedWmiCpuTempC;

        _lastWmiCpuTempProbeUtc = DateTime.UtcNow;
        float? bestTempC = null;

        void ConsiderCelsius(float? candidateCelsius)
        {
            if (candidateCelsius.HasValue &&
                candidateCelsius.Value is >= 15f and <= 115f &&
                (!bestTempC.HasValue || candidateCelsius.Value > bestTempC.Value))
            {
                bestTempC = (float)Math.Round(candidateCelsius.Value, 1);
            }
        }

        // Fallback 1 (Zero-Admin): Windows Formatted Thermal Zone Information (checks BOTH HighPrecisionTemperature and Temperature)
        try
        {
            using var searcher = new ManagementObjectSearcher(
                @"root\CIMV2",
                "SELECT Name, HighPrecisionTemperature, Temperature FROM Win32_PerfFormattedData_Counters_ThermalZoneInformation");
            using var collection = searcher.Get();
            foreach (ManagementBaseObject obj in collection)
            {
                if (obj["HighPrecisionTemperature"] != null &&
                    float.TryParse(obj["HighPrecisionTemperature"].ToString(), out float hpRaw))
                {
                    ConsiderCelsius(NormalizeThermalZoneValueToCelsius(hpRaw));
                }
                if (obj["Temperature"] != null &&
                    float.TryParse(obj["Temperature"].ToString(), out float tempRaw))
                {
                    ConsiderCelsius(NormalizeThermalZoneValueToCelsius(tempRaw));
                }
            }
        }
        catch { }

        // Fallback 2 (Zero-Admin): Raw Thermal Zone Counters when Formatted counter is unavailable
        if (!bestTempC.HasValue)
        {
            try
            {
                using var searcher = new ManagementObjectSearcher(
                    @"root\CIMV2",
                    "SELECT HighPrecisionTemperature, Temperature FROM Win32_PerfRawData_Counters_ThermalZoneInformation");
                using var collection = searcher.Get();
                foreach (ManagementBaseObject obj in collection)
                {
                    if (obj["HighPrecisionTemperature"] != null &&
                        float.TryParse(obj["HighPrecisionTemperature"].ToString(), out float hpRaw))
                    {
                        ConsiderCelsius(NormalizeThermalZoneValueToCelsius(hpRaw));
                    }
                    if (obj["Temperature"] != null &&
                        float.TryParse(obj["Temperature"].ToString(), out float tempRaw))
                    {
                        ConsiderCelsius(NormalizeThermalZoneValueToCelsius(tempRaw));
                    }
                }
            }
            catch { }
        }

        // Fallback 3 (Zero-Admin): Win32 PDH Native Thermal Zone Performance Counters (works even when WMI ThermalZone provider is empty)
        if (!bestTempC.HasValue)
        {
            ConsiderCelsius(TryReadPdhThermalZoneTemperatureC());
        }

        // Fallback 4 (Admin / WMI ACPI): ACPI Thermal Zone via root\WMI (tenths of Kelvin)
        if (!bestTempC.HasValue)
        {
            try
            {
                using var searcher = new ManagementObjectSearcher(@"root\WMI", "SELECT CurrentTemperature FROM MSAcpi_ThermalZoneTemperature");
                using var collection = searcher.Get();
                foreach (ManagementBaseObject obj in collection)
                {
                    if (obj["CurrentTemperature"] != null &&
                        float.TryParse(obj["CurrentTemperature"].ToString(), out float rawTenthsKelvin))
                    {
                        ConsiderCelsius(NormalizeThermalZoneValueToCelsius(rawTenthsKelvin));
                    }
                }
            }
            catch { }
        }

        // Fallback 5 (Zero-Admin): SMBIOS/WMI Win32_TemperatureProbe (tenths of °C or direct °C)
        if (!bestTempC.HasValue)
        {
            try
            {
                using var searcher = new ManagementObjectSearcher(@"root\CIMV2", "SELECT CurrentReading FROM Win32_TemperatureProbe WHERE CurrentReading IS NOT NULL");
                using var collection = searcher.Get();
                foreach (ManagementBaseObject obj in collection)
                {
                    if (obj["CurrentReading"] != null &&
                        float.TryParse(obj["CurrentReading"].ToString(), out float probeVal))
                    {
                        if (probeVal is >= 150f and <= 1150f)
                            ConsiderCelsius(probeVal / 10f);
                        else
                            ConsiderCelsius(NormalizeThermalZoneValueToCelsius(probeVal));
                    }
                }
            }
            catch { }
        }

        // Fallback 6: External WMI Hardware Monitor namespaces (root\LibreHardwareMonitor, root\OpenHardwareMonitor) if active
        if (!bestTempC.HasValue)
        {
            foreach (string ns in new[] { @"root\LibreHardwareMonitor", @"root\OpenHardwareMonitor" })
            {
                try
                {
                    using var searcher = new ManagementObjectSearcher(
                        ns,
                        "SELECT Name, Value, Identifier FROM Sensor WHERE SensorType = 'Temperature'");
                    using var collection = searcher.Get();
                    foreach (ManagementBaseObject obj in collection)
                    {
                        string sName = obj["Name"]?.ToString() ?? string.Empty;
                        string sId = obj["Identifier"]?.ToString() ?? string.Empty;
                        if ((sId.Contains("cpu", StringComparison.OrdinalIgnoreCase) ||
                             sName.Contains("CPU", StringComparison.OrdinalIgnoreCase) ||
                             sName.Contains("Tctl", StringComparison.OrdinalIgnoreCase) ||
                             sName.Contains("Tdie", StringComparison.OrdinalIgnoreCase) ||
                             sName.Contains("Package", StringComparison.OrdinalIgnoreCase) ||
                             sName.Contains("Core", StringComparison.OrdinalIgnoreCase)) &&
                            !sId.Contains("gpu", StringComparison.OrdinalIgnoreCase) &&
                            obj["Value"] != null &&
                            float.TryParse(obj["Value"].ToString(), out float extVal) &&
                            extVal is >= 15f and <= 115f)
                        {
                            ConsiderCelsius(extVal);
                        }
                    }
                    if (bestTempC.HasValue) break;
                }
                catch { }
            }
        }

        _cachedWmiCpuTempC = bestTempC;
        return _cachedWmiCpuTempC;
    }

    /// <summary>
    /// Converts an ACPI / WMI / PDH thermal zone raw numeric reading into degrees Celsius.
    /// Supports tenths of Kelvin (e.g. 3252 -> 52.0°C), integer Kelvin (e.g. 325 -> 51.9°C), and direct Celsius (15..115°C).
    /// Rejects 0, negative, or out-of-range sentinel readings.
    /// </summary>
    internal static float? NormalizeThermalZoneValueToCelsius(float rawValue)
    {
        if (float.IsNaN(rawValue) || float.IsInfinity(rawValue) || rawValue <= 0f)
            return null;

        // Tenths of Kelvin (273.15K + 15°C = 2881.5 .. 273.15K + 115°C = 3881.5)
        if (rawValue is >= 2880f and <= 3900f)
        {
            float c = (rawValue / 10f) - 273.15f;
            return c is >= 15f and <= 115f ? (float)Math.Round(c, 1) : null;
        }

        // Kelvin (273.15K + 15°C = 288.15 .. 273.15K + 115°C = 388.15)
        if (rawValue is >= 288f and <= 390f)
        {
            float c = rawValue - 273.15f;
            return c is >= 15f and <= 115f ? (float)Math.Round(c, 1) : null;
        }

        // Direct Celsius (some OEM WMI providers report °C directly)
        if (rawValue is >= 15f and <= 115f)
        {
            return (float)Math.Round(rawValue, 1);
        }

        return null;
    }

    [DllImport("pdh.dll", CharSet = CharSet.Unicode)]
    private static extern uint PdhOpenQueryW(IntPtr szDataSource, IntPtr dwUserData, out IntPtr phQuery);

    [DllImport("pdh.dll", CharSet = CharSet.Unicode)]
    private static extern uint PdhAddEnglishCounterW(IntPtr hQuery, string szFullCounterPath, IntPtr dwUserData, out IntPtr phCounter);

    [DllImport("pdh.dll")]
    private static extern uint PdhCollectQueryData(IntPtr hQuery);

    [DllImport("pdh.dll")]
    private static extern uint PdhCloseQuery(IntPtr hQuery);

    [DllImport("pdh.dll", CharSet = CharSet.Unicode)]
    private static extern uint PdhGetFormattedCounterArrayW(
        IntPtr hCounter,
        uint dwFormat,
        ref uint lpdwBufferSize,
        out uint lpdwItemCount,
        IntPtr ItemBuffer);

    [StructLayout(LayoutKind.Sequential)]
    private struct PDH_FMT_COUNTERVALUE_DOUBLE
    {
        public uint CStatus;
        public double doubleValue;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PDH_FMT_COUNTERVALUE_ITEM_W
    {
        public IntPtr szName;
        public PDH_FMT_COUNTERVALUE_DOUBLE FmtValue;
    }

    private static float? TryReadPdhThermalZoneTemperatureC()
    {
        if (!OperatingSystem.IsWindows()) return null;
        IntPtr hQuery = IntPtr.Zero;
        try
        {
            if (PdhOpenQueryW(IntPtr.Zero, IntPtr.Zero, out hQuery) != 0 || hQuery == IntPtr.Zero)
                return null;

            IntPtr hHpCounter = IntPtr.Zero;
            IntPtr hTempCounter = IntPtr.Zero;
            PdhAddEnglishCounterW(hQuery, @"\Thermal Zone Information(*)\High Precision Temperature", IntPtr.Zero, out hHpCounter);
            PdhAddEnglishCounterW(hQuery, @"\Thermal Zone Information(*)\Temperature", IntPtr.Zero, out hTempCounter);

            if (hHpCounter == IntPtr.Zero && hTempCounter == IntPtr.Zero)
                return null;

            if (PdhCollectQueryData(hQuery) != 0)
                return null;

            float? bestC = null;
            foreach (IntPtr counter in new[] { hHpCounter, hTempCounter })
            {
                if (counter == IntPtr.Zero) continue;
                uint bufferSize = 0;
                uint itemCount = 0;
                const uint PDH_FMT_DOUBLE = 0x00000200;
                uint status = PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE, ref bufferSize, out itemCount, IntPtr.Zero);
                if (bufferSize == 0 || bufferSize > 65536) continue;

                IntPtr buffer = Marshal.AllocHGlobal((int)bufferSize);
                try
                {
                    if (PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE, ref bufferSize, out itemCount, buffer) == 0 && itemCount > 0)
                    {
                        int itemSize = Marshal.SizeOf<PDH_FMT_COUNTERVALUE_ITEM_W>();
                        for (int i = 0; i < itemCount; i++)
                        {
                            var item = Marshal.PtrToStructure<PDH_FMT_COUNTERVALUE_ITEM_W>(IntPtr.Add(buffer, i * itemSize));
                            if (item.FmtValue.CStatus == 0)
                            {
                                float? c = NormalizeThermalZoneValueToCelsius((float)item.FmtValue.doubleValue);
                                if (c.HasValue && (!bestC.HasValue || c.Value > bestC.Value))
                                {
                                    bestC = c.Value;
                                }
                            }
                        }
                    }
                }
                finally
                {
                    Marshal.FreeHGlobal(buffer);
                }
            }

            return bestC;
        }
        catch
        {
            return null;
        }
        finally
        {
            if (hQuery != IntPtr.Zero)
            {
                try { PdhCloseQuery(hQuery); } catch { }
            }
        }
    }

    private float? TryGetWmiCpuLoadPercent()
    {
        if (!OperatingSystem.IsWindows()) return null;
        if ((DateTime.UtcNow - _lastWmiCpuLoadProbeUtc).TotalSeconds < 2)
            return _cachedWmiCpuLoadPct;

        _lastWmiCpuLoadProbeUtc = DateTime.UtcNow;
        try
        {
            using var searcher = new ManagementObjectSearcher("SELECT LoadPercentage FROM Win32_Processor");
            using var collection = searcher.Get();
            float sum = 0f;
            int count = 0;
            foreach (ManagementBaseObject obj in collection)
            {
                if (obj["LoadPercentage"] != null &&
                    float.TryParse(obj["LoadPercentage"].ToString(), out float load) &&
                    load is >= 0f and <= 100f)
                {
                    sum += load;
                    count++;
                }
            }
            _cachedWmiCpuLoadPct = count > 0 ? (float)Math.Round(sum / count, 1) : null;
        }
        catch { }

        return _cachedWmiCpuLoadPct;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
    private struct MEMORYSTATUSEX
    {
        public uint dwLength;
        public uint dwMemoryLoad;
        public ulong ullTotalPhys;
        public ulong ullAvailPhys;
        public ulong ullTotalPageFile;
        public ulong ullAvailPageFile;
        public ulong ullTotalVirtual;
        public ulong ullAvailVirtual;
        public ulong ullAvailExtendedVirtual;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GlobalMemoryStatusEx(ref MEMORYSTATUSEX lpBuffer);

    private static (float? TotalGb, float? UsedGb) TryReadWin32PhysicalMemoryGb()
    {
        if (!OperatingSystem.IsWindows()) return (null, null);
        try
        {
            var mem = new MEMORYSTATUSEX { dwLength = (uint)Marshal.SizeOf<MEMORYSTATUSEX>() };
            if (GlobalMemoryStatusEx(ref mem) && mem.ullTotalPhys > 0)
            {
                double totalGb = mem.ullTotalPhys / (1024.0 * 1024.0 * 1024.0);
                double availGb = mem.ullAvailPhys / (1024.0 * 1024.0 * 1024.0);
                double usedGb = Math.Max(0.0, totalGb - availGb);
                return ((float)Math.Round(totalGb, 1), (float)Math.Round(usedGb, 1));
            }
        }
        catch { }
        return (null, null);
    }

    public void StartPolling(TimeSpan interval)
    {
        if (interval <= TimeSpan.Zero)
            throw new ArgumentOutOfRangeException(nameof(interval), "O intervalo de telemetria deve ser maior que zero.");

        lock (_pollingLock)
        {
            if (_disposed) return;

            _pollingTimer?.Dispose();
            _pollingTimer = new Timer(async _ =>
            {
                if (_disposed) return;
                try
                {
                    var snap = await CaptureSnapshotAsync().ConfigureAwait(false);
                    if (!_disposed)
                        TelemetryUpdated?.Invoke(this, snap);
                }
                catch (ObjectDisposedException)
                {
                    // Shutdown may race with a scheduled timer callback.
                }
                catch (Exception ex)
                {
                    if (!_disposed)
                    {
                        LastCommunicationError = $"Falha inesperada no ciclo de telemetria: {ex.Message}";
                        CurrentStatus = SensorReadingStatus.CommunicationFailure;
                    }
                }
            }, null, TimeSpan.Zero, interval);
        }
    }

    public void StopPolling()
    {
        lock (_pollingLock)
        {
            _pollingTimer?.Change(Timeout.Infinite, 0);
        }
    }

    public static bool IsIntegratedGpuName(string? name)
    {
        if (string.IsNullOrWhiteSpace(name)) return false;

        // Discrete Intel Arc GPUs must not be classified as integrated
        if (name.Contains("Arc", StringComparison.OrdinalIgnoreCase) ||
            name.Contains("Iris Xe MAX", StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        return name.Contains("Radeon(TM) Graphics", StringComparison.OrdinalIgnoreCase) ||
               name.Equals("AMD Radeon Graphics", StringComparison.OrdinalIgnoreCase) ||
               name.Equals("AMD Radeon(TM) Graphics", StringComparison.OrdinalIgnoreCase) ||
               name.Contains("Radeon 780M", StringComparison.OrdinalIgnoreCase) ||
               name.Contains("Radeon 760M", StringComparison.OrdinalIgnoreCase) ||
               name.Contains("Radeon 740M", StringComparison.OrdinalIgnoreCase) ||
               name.Contains("Radeon 680M", StringComparison.OrdinalIgnoreCase) ||
               name.Contains("Radeon 660M", StringComparison.OrdinalIgnoreCase) ||
               name.Contains("Radeon 890M", StringComparison.OrdinalIgnoreCase) ||
               name.Contains("Radeon 880M", StringComparison.OrdinalIgnoreCase) ||
               name.Contains("Radeon 610M", StringComparison.OrdinalIgnoreCase) ||
               name.Contains("Radeon Vega", StringComparison.OrdinalIgnoreCase) ||
               name.Contains("UHD Graphics", StringComparison.OrdinalIgnoreCase) ||
               name.Contains("HD Graphics", StringComparison.OrdinalIgnoreCase) ||
               name.Contains("Intel(R) UHD", StringComparison.OrdinalIgnoreCase) ||
               name.Contains("Intel(R) Iris", StringComparison.OrdinalIgnoreCase) ||
               name.Contains("Iris(R) Xe", StringComparison.OrdinalIgnoreCase) ||
               name.Contains("Iris Xe", StringComparison.OrdinalIgnoreCase) ||
               name.Contains("Iris Plus", StringComparison.OrdinalIgnoreCase) ||
               name.Contains("Iris Pro", StringComparison.OrdinalIgnoreCase) ||
               name.Contains("Intel(R) HD Graphics", StringComparison.OrdinalIgnoreCase) ||
               name.Contains("Intel(R) Graphics", StringComparison.OrdinalIgnoreCase) ||
               name.Equals("Intel Graphics", StringComparison.OrdinalIgnoreCase) ||
               name.Contains("Adreno", StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>
    /// Selects the most representative real CPU temperature sensor without assuming one vendor's naming convention.
    /// AMD Ryzen sensors such as Core (Tctl/Tdie), CCDx (Tdie), and CCDs Max (Tdie) are explicitly recognized.
    /// Any other valid temperature sensor exposed by the CPU is retained as a last-resort real reading.
    /// </summary>
    public static int GetCpuTemperatureSensorPriority(string? sensorName)
    {
        if (string.IsNullOrWhiteSpace(sensorName)) return 0;

        if (sensorName.Contains("Tctl/Tdie", StringComparison.OrdinalIgnoreCase)) return 100;
        if (sensorName.Contains("CCDs Max", StringComparison.OrdinalIgnoreCase)) return 98;
        if (sensorName.Contains("Tdie", StringComparison.OrdinalIgnoreCase)) return 95;
        if (sensorName.Contains("Tctl", StringComparison.OrdinalIgnoreCase)) return 90;
        if (sensorName.Contains("Die", StringComparison.OrdinalIgnoreCase)) return 88;
        if (sensorName.Contains("Package", StringComparison.OrdinalIgnoreCase)) return 85;
        if (sensorName.Contains("CCD", StringComparison.OrdinalIgnoreCase) &&
            sensorName.Contains("Max", StringComparison.OrdinalIgnoreCase)) return 82;
        if (sensorName.Contains("CCD", StringComparison.OrdinalIgnoreCase)) return 78;
        if (sensorName.Contains("Core Max", StringComparison.OrdinalIgnoreCase)) return 74;
        if (sensorName.Contains("Core", StringComparison.OrdinalIgnoreCase)) return 68;
        if (sensorName.Contains("CPU", StringComparison.OrdinalIgnoreCase)) return 60;

        return 1;
    }

    internal static bool IsBetterCpuTemperatureReading(
        float? currentTemperature,
        int currentPriority,
        float candidateTemperature,
        int candidatePriority)
    {
        if (candidateTemperature <= 0 || float.IsNaN(candidateTemperature) || float.IsInfinity(candidateTemperature))
            return false;

        if (!currentTemperature.HasValue)
            return true;

        if (candidatePriority != currentPriority)
            return candidatePriority > currentPriority;

        // Multiple CPU sensors can share the same priority class (for example CCD1 (Tdie)
        // and CCD2 (Tdie), or Core #1..#N). Report the hottest active die/core in that class
        // instead of pinning to whichever sensor LibreHardwareMonitor enumerated first.
        return candidateTemperature > currentTemperature.Value;
    }

    internal static bool IsGpuHotspotTemperatureSensor(string? sensorName)
    {
        if (string.IsNullOrWhiteSpace(sensorName)) return false;

        if (sensorName.Contains("Memory", StringComparison.OrdinalIgnoreCase) ||
            sensorName.Contains("VRAM", StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        return sensorName.Contains("Hot Spot", StringComparison.OrdinalIgnoreCase) ||
               sensorName.Contains("Hotspot", StringComparison.OrdinalIgnoreCase) ||
               sensorName.Contains("Junction", StringComparison.OrdinalIgnoreCase) ||
               sensorName.Contains("TJunction", StringComparison.OrdinalIgnoreCase) ||
               sensorName.Contains("GPU Hotspot", StringComparison.OrdinalIgnoreCase);
    }

    private static void AddHardwareTree(IHardware hardware, List<IHardware> destination)
    {
        try
        {
            hardware.Update();
        }
        catch { }

        destination.Add(hardware);
        // Some CPU/GPU/SuperIO sensor groups are exposed as child hardware nodes by LHM.
        // Update the parent first and visit children explicitly so SuperIO/EC sensors are populated.
        foreach (var child in hardware.SubHardware)
            AddHardwareTree(child, destination);
    }

    private static int GetHardwarePriorityScore(IHardware hardware)
    {
        if (hardware.HardwareType is HardwareType.GpuNvidia or HardwareType.GpuAmd or HardwareType.GpuIntel)
        {
            if (IsIntegratedGpuName(hardware.Name))
            {
                return 10; // iGPU processed after discrete GPUs
            }

            return 95; // All discrete GPUs across AMD, NVIDIA, and Intel Arc have equal priority
        }

        return hardware.HardwareType switch
        {
            HardwareType.Cpu => 90,
            HardwareType.Memory => 70,
            HardwareType.Motherboard => 60,
            HardwareType.Storage => 50,
            _ => 20
        };
    }

    [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
    private void CloseComputerCore()
    {
        (_computer as Computer)?.Close();
    }

    public void Dispose()
    {
        lock (_pollingLock)
        {
            if (_disposed) return;
            _disposed = true;
            _pollingTimer?.Change(Timeout.Infinite, 0);
            _pollingTimer?.Dispose();
            _pollingTimer = null;
        }

        // Wait for an in-flight hardware read before closing LibreHardwareMonitor.
        _captureLock.Wait();
        try
        {
            if (IsAvailable && OperatingSystem.IsWindows())
            {
                CloseComputerCore();
            }
        }
        catch
        {
            // Disposal must remain best-effort even if a hardware driver fails to close.
        }
        finally
        {
            _captureLock.Release();
        }
        GC.SuppressFinalize(this);
    }
}
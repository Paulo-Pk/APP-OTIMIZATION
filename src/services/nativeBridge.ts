import {
  HardwareTelemetry,
  DriverInfo,
  RegistryTweakInspection,
  PeripheralInventory,
  DisplayMonitorEntry,
  PeripheralDeviceEntry,
} from '../types';

export interface NativeAgentStatus {
  isConnected: boolean;
  isAuthenticated: boolean;
  version: string | null;
  platform: string;
  isElevated: boolean;
  isPortable: boolean;
  agentUrl: string;
}

const LOCAL_AGENT_PORT = 52194;
const LOCAL_AGENT_URL = `http://127.0.0.1:${LOCAL_AGENT_PORT}`;

/**
 * Returns true when running inside the installed Windows desktop app (WPF + WebView2).
 * Keeps web-only download/source buttons hidden in the installed desktop executable
 * while leaving them accessible in the browser preview.
 */
export function isDesktopApp(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname.toLowerCase();
  const win = window as unknown as {
    __PCCONTROL_AGENT_TOKEN__?: string;
    chrome?: { webview?: unknown };
  };
  return (
    host === 'app.pccontrol.local' ||
    Boolean(win.__PCCONTROL_AGENT_TOKEN__) ||
    Boolean(win.chrome?.webview)
  );
}

export function isPortableMode(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as unknown as { __PCCONTROL_PORTABLE_MODE__?: boolean };
  return win.__PCCONTROL_PORTABLE_MODE__ === true;
}

class NativeBridgeService {
  private agentStatus: NativeAgentStatus = {
    isConnected: false,
    isAuthenticated: false,
    version: null,
    platform: 'Web / Sandbox (Agente Desconectado)',
    isElevated: false,
    isPortable: isPortableMode(),
    agentUrl: LOCAL_AGENT_URL,
  };

  private listeners: ((status: NativeAgentStatus) => void)[] = [];
  private sessionToken: string | null = null;
  private consecutiveFailures = 0;
  private checkInFlight: Promise<boolean> | null = null;

  constructor() {
    // Allow injection from desktop host WebView2 / WPF host if provided
    const injectedToken = (window as unknown as { __PCCONTROL_AGENT_TOKEN__?: string }).__PCCONTROL_AGENT_TOKEN__;
    if (injectedToken) {
      this.sessionToken = injectedToken;
    }
    this.checkConnection();
  }

  public setSessionToken(token: string) {
    this.sessionToken = token.trim();
    this.checkConnection();
  }

  public subscribe(listener: (status: NativeAgentStatus) => void) {
    this.listeners.push(listener);
    listener(this.agentStatus);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    };
  }

  private notify() {
    this.listeners.forEach((l) => l(this.agentStatus));
  }

  private updateStatus(nextStatus: NativeAgentStatus) {
    const previous = this.agentStatus;
    const changed =
      previous.isConnected !== nextStatus.isConnected ||
      previous.isAuthenticated !== nextStatus.isAuthenticated ||
      previous.version !== nextStatus.version ||
      previous.platform !== nextStatus.platform ||
      previous.isElevated !== nextStatus.isElevated ||
      previous.isPortable !== nextStatus.isPortable ||
      previous.agentUrl !== nextStatus.agentUrl;

    this.agentStatus = nextStatus;
    if (changed) this.notify();
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit = {},
    overrideTimeoutMs?: number
  ): Promise<Response> {
    const path = new URL(url).pathname;
    const timeoutMs =
      overrideTimeoutMs ??
      (path === '/api/software/install' || path === '/api/software/upgrade' || path === '/api/software/uninstall' ? 5 * 60 * 1000 :
      path === '/api/presentmon/capture' ? 135 * 1000 :
      path === '/api/hardware/install-pawnio' || path === '/api/debloat/purge' || path === '/api/cleaner/purge-extended' || path === '/api/cleaner/delete-selected' || path === '/api/disk/analyze' || path === '/api/disk/duplicates' ? 120 * 1000 :
      path === '/api/debloat/scan' || path === '/api/cleaner/extended-scan' || path === '/api/cleaner/preview' || path === '/api/software/upgrades' || path === '/api/snapshot/create' || path === '/api/snapshot/restore' || path === '/api/diagnostics/repair' ? 60 * 1000 :
      path === '/api/drivers' || path === '/api/drivers/check-updates' || path === '/api/games/discover' || path === '/api/software/installed' || path === '/api/security/posture' || path === '/api/disk/smart' || path === '/api/network/throughput' || path === '/api/network/game-targets' || path === '/api/network/diagnostics' ? 45 * 1000 :
      path === '/api/tweaks/inspect' || path === '/api/diagnostics/system-doctor' || path === '/api/processes/monitor' || path === '/api/startup/list' || path === '/api/privacy/inspect' || path === '/api/peripherals/devices' || path === '/api/ai/diagnose' ? 30 * 1000 :
      15 * 1000);

    // Keep the deadline active while the caller consumes the response body,
    // not just until the server sends response headers.
    return fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(timeoutMs) });
  }

  private getAuthHeaders(): Record<string, string> {
    const nonce =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID().replace(/-/g, '')
        : `${Date.now()}${Math.random().toString(16).slice(2, 14)}`;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-PCControl-Client': 'WPF-Native-v2.4',
      'X-PCControl-Timestamp': Math.floor(Date.now() / 1000).toString(),
      'X-PCControl-Nonce': nonce,
    };
    if (this.sessionToken) {
      headers['Authorization'] = `Bearer ${this.sessionToken}`;
    }
    return headers;
  }

  public async checkConnection(): Promise<boolean> {
    if (this.checkInFlight) {
      return this.checkInFlight;
    }

    const run = async (): Promise<boolean> => {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 4500);

      try {
        const res = await fetch(`${LOCAL_AGENT_URL}/api/status`, {
          headers: this.getAuthHeaders(),
          signal: controller.signal,
        });

        if (res.ok) {
          this.consecutiveFailures = 0;
          const data = await res.json();
          const isAuthenticated = data.isAuthenticated === true;

          // Never report a connected agent until its status endpoint confirms authentication.
          this.updateStatus({
            isConnected: isAuthenticated,
            isAuthenticated,
            version: data.version || '2.5.0',
            platform: data.os || 'Windows 10/11 x64',
            isElevated: data.isElevated === true,
            isPortable: data.isPortable === true || isPortableMode(),
            agentUrl: LOCAL_AGENT_URL,
          });
          return isAuthenticated;
        }

        // Transient rate-limit or busy status while already connected must NEVER drop the session.
        if ((res.status === 429 || res.status === 503) && this.agentStatus.isConnected) {
          return true;
        }
      } catch {
        // Agent momentarily busy or unreachable.
      } finally {
        clearTimeout(timeoutId);
      }

      // Apply hysteresis when already connected: require 3 consecutive failed probes
      // before flipping to disconnected so heavy WMI/game scans never flash disconnect banners.
      this.consecutiveFailures += 1;
      if (this.agentStatus.isConnected && this.consecutiveFailures < 3) {
        return true;
      }

      this.updateStatus({
        isConnected: false,
        isAuthenticated: false,
        version: null,
        platform: 'Web / Sandbox (Agente Desconectado)',
        isElevated: false,
        isPortable: isPortableMode(),
        agentUrl: LOCAL_AGENT_URL,
      });
      return false;
    };

    this.checkInFlight = run().finally(() => {
      this.checkInFlight = null;
    });
    return this.checkInFlight;
  }

  public getStatus(): NativeAgentStatus {
    return this.agentStatus;
  }

  public async fetchRealTelemetry(): Promise<HardwareTelemetry | null> {
    if (!this.agentStatus.isConnected) return null;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await this.fetchWithTimeout(`${LOCAL_AGENT_URL}/api/telemetry`, {
        headers: this.getAuthHeaders(),
        signal: controller.signal,
      });
      if (res.ok) {
        this.consecutiveFailures = 0;
        const data = await res.json();
        // HardwareSnapshot is serialized by System.Text.Json with PascalCase property names.
        // Normalize it explicitly before passing it to the React presentation model.
        const read = (object: any, key: string) => object?.[key] ?? object?.[key.charAt(0).toUpperCase() + key.slice(1)];
        const rawSensors = read(data, 'sensors');
        const sensors = (Array.isArray(rawSensors) ? rawSensors : []).map((sensor: any) => ({
          identifier: String(read(sensor, 'identifier') || ''),
          name: String(read(sensor, 'name') || ''),
          hardwareType: String(read(sensor, 'hardwareType') || read(sensor, 'hardwareCategory') || ''),
          sensorType: String(read(sensor, 'sensorType') || ''),
          value: read(sensor, 'value') ?? null,
          unit: String(read(sensor, 'unit') || ''),
          isAvailable: Boolean(read(sensor, 'isAvailable')),
          status: String(read(sensor, 'status') || ''),
        }));
        // System.Text.Json emits numeric sensor values as JSON numbers. Reject null,
        // strings and non-finite values instead of coercing them (Number(null) is 0),
        // so an unavailable sensor can never become a fabricated zero reading.
        const hasNumericReading = (sensor: any) =>
          sensor.isAvailable && typeof sensor.value === 'number' && Number.isFinite(sensor.value);
        const cpuSensors = sensors.filter((sensor: any) => sensor.hardwareType.toLowerCase() === 'cpu' && hasNumericReading(sensor));
        const gpuSensors = sensors.filter((sensor: any) => /^gpu/i.test(sensor.hardwareType) && hasNumericReading(sensor));
        const findSensor = (items: any[], type: string, pattern: RegExp) => items.find((sensor) => sensor.sensorType.toLowerCase() === type.toLowerCase() && pattern.test(sensor.name))?.value;
        const numeric = (value: any, fallback = 0) => value !== null && value !== undefined && Number.isFinite(Number(value)) ? Number(value) : fallback;
        const firstAvailableReading = (...values: any[]): number | null => {
          const value = values.find((candidate) => typeof candidate === 'number' && Number.isFinite(candidate));
          return value === undefined ? null : value;
        };
        const firstPositiveTemperature = (...values: any[]): number | null => {
          const value = values.find(
            (candidate) => typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0 && candidate <= 130
          );
          return value === undefined ? null : value;
        };
        // Preserve a legitimate zero from the first available telemetry source.
        const firstNumeric = (...values: any[]) => {
          const value = values.find((candidate) =>
            candidate !== null && candidate !== undefined && Number.isFinite(Number(candidate)));
          return value === undefined ? 0 : Number(value);
        };
        const gpuAdaptersRaw = read(data, 'gpuAdapters');
        const gpuAdapter = Array.isArray(gpuAdaptersRaw) ? gpuAdaptersRaw[0] : null;
        // Sensor snapshots contain readings for every installed GPU. When the primary
        // adapter exposes its hardware identifier, scope fallback readings to that
        // adapter so a secondary GPU cannot silently supply its temperature/fan data.
        const primaryGpuIdentifier = String(read(gpuAdapter, 'sensorIdentifier') || '').replace(/\\/g, '/').replace(/\/$/, '').toLowerCase();
        const primaryGpuSensors = primaryGpuIdentifier
          ? gpuSensors.filter((sensor: any) => {
              const sensorIdentifier = String(sensor.identifier || '').replace(/\\/g, '/').toLowerCase();
              return sensorIdentifier === primaryGpuIdentifier || sensorIdentifier.startsWith(primaryGpuIdentifier + '/');
            })
          : gpuSensors;
        const cpuClockCandidates = cpuSensors
          .filter((sensor: any) => sensor.sensorType.toLowerCase() === 'clock' && !/\bbus\b/i.test(String(sensor.name || '')))
          .map((sensor: any) => Number(sensor.value))
          .filter((value: number) => Number.isFinite(value));
        const cpuClockFallback = cpuClockCandidates.length ? Math.max(...cpuClockCandidates) : 0;
        // Build per-core readings only from sensors explicitly labeled with a core index.
        // A core is included only when an actual per-core Load reading exists; missing
        // temperature or clock sensors remain null instead of being displayed as zero.
        const cpuCoresById = new Map<number, { coreId: number; load: number | null; temp: number | null; frequencyGHz: number | null }>();
        for (const sensor of cpuSensors) {
          const coreMatch = sensor.name.match(/\bcore\s*#?\s*(\d+)\b/i);
          if (!coreMatch) continue;
          const coreId = Number(coreMatch[1]);
          if (!Number.isSafeInteger(coreId) || coreId < 0) continue;
          const sensorType = sensor.sensorType.toLowerCase();
          let core = cpuCoresById.get(coreId);
          if (!core) {
            core = { coreId, load: null, temp: null, frequencyGHz: null };
            cpuCoresById.set(coreId, core);
          }
          const value = Number(sensor.value);
          if (!Number.isFinite(value)) continue;
          if (sensorType === 'load') core.load = value;
          else if (sensorType === 'temperature' && value > 0 && value <= 130) core.temp = value;
          else if (sensorType === 'clock') core.frequencyGHz = value / 1000;
        }
        const cpuCoreList = Array.from(cpuCoresById.values())
          .filter((core): core is { coreId: number; load: number; temp: number | null; frequencyGHz: number | null } => core.load !== null)
          .sort((a, b) => a.coreId - b.coreId);
        const cpuClockMhz = numeric(read(data, 'cpuClockMhz'), cpuClockFallback);
        const motherboardSensors = sensors.filter((sensor: any) => /^(motherboard|superio|embeddedcontroller)$/i.test(sensor.hardwareType) && hasNumericReading(sensor));
        const cpuTempReading = firstPositiveTemperature(
          read(data, 'cpuPackageTemp'),
          findSensor(cpuSensors, 'Temperature', /tctl|tdie|package|cpu|core|thermal|apu/i),
          findSensor(motherboardSensors, 'Temperature', /cpu|tctl|tdie|package|socket|peci|tmpin0/i),
        );
        const gpuCoreTempReading = firstPositiveTemperature(read(data, 'gpuCoreTemp'), read(gpuAdapter, 'coreTempC'), findSensor(primaryGpuSensors, 'Temperature', /core|gpu(?!.*memory)/i));
        const gpuHotspotReading = firstPositiveTemperature(read(data, 'gpuHotspotTemp'), read(gpuAdapter, 'hotspotTempC'), findSensor(primaryGpuSensors, 'Temperature', /hot.?spot|junction/i));
        const gpuMemoryTempReading = firstPositiveTemperature(findSensor(primaryGpuSensors, 'Temperature', /memory|vram/i));
        // Motherboard sensor names vary by vendor; only map explicit labels and keep
        // unavailable readings distinct from a legitimate 0°C numeric value.
        const motherboardSystemTemp = firstPositiveTemperature(findSensor(motherboardSensors, 'Temperature', /^(system|motherboard|board)\b/i));
        const motherboardVrmTemp = firstPositiveTemperature(findSensor(motherboardSensors, 'Temperature', /\b(vrm|mos)\b/i));
        const motherboardChipsetTemp = firstPositiveTemperature(findSensor(motherboardSensors, 'Temperature', /chipset|pch/i));
        const motherboardCpuFan = firstAvailableReading(findSensor(motherboardSensors, 'Fan', /cpu.*fan|fan.*cpu/i));
        const motherboardPumpFan = firstAvailableReading(findSensor(motherboardSensors, 'Fan', /pump|aio|water/i));
        const motherboardCaseFans = motherboardSensors
          .filter((sensor: any) => sensor.sensorType.toLowerCase() === 'fan' && /case|cha.*fan|chassis|sys.*fan/i.test(sensor.name))
          .map((sensor: any) => Number(sensor.value))
          .filter((value: number) => Number.isFinite(value));
        const motherboard12v = firstAvailableReading(findSensor(motherboardSensors, 'Voltage', /(?:^|\s|\+)12(?:v|\b)/i));
        const motherboard5v = firstAvailableReading(findSensor(motherboardSensors, 'Voltage', /(?:^|\s|\+)5(?:v|\b)/i));
        const motherboard33v = firstAvailableReading(findSensor(motherboardSensors, 'Voltage', /(?:^|\s|\+)3[.,]3(?:v|\b)/i));
        const cpuTemp = cpuTempReading ?? 0;
        const gpuCoreTemp = gpuCoreTempReading ?? 0;
        const gpuHotspot = gpuHotspotReading ?? 0;
        const gpuMemoryTemp = gpuMemoryTempReading ?? 0;
        const gpuMemoryClock = numeric(findSensor(primaryGpuSensors, 'Clock', /memory/i));
        // Some adapters expose dedicated VRAM only as SmallData sensors rather
        // than through the aggregate snapshot fields. Resolve those fallbacks
        // against the primary adapter only; never mix in a secondary GPU.
        const gpuVramUsed = firstNumeric(
          read(data, 'gpuVramUsedMb'),
          read(gpuAdapter, 'vramUsedMb'),
          findSensor(primaryGpuSensors, 'SmallData', /^(GPU Memory Used|D3D Dedicated Memory Used)$/i),
        );
        const gpuVramTotal = firstNumeric(
          read(data, 'gpuVramTotalMb'),
          read(gpuAdapter, 'vramTotalMb'),
          findSensor(primaryGpuSensors, 'SmallData', /^(GPU Memory Total|D3D Dedicated Memory Total)$/i),
        );
        const gpuFanRpm = numeric(read(data, 'gpuFanRpm'), numeric(read(gpuAdapter, 'fanRpm'), numeric(findSensor(primaryGpuSensors, 'Fan', /fan/i))));
        const ramTotal = numeric(read(data, 'ramTotalGb'));
        const ramUsed = numeric(read(data, 'ramUsedGb'));
        const rawStorage = read(data, 'storageDrives');
        const storage = Array.isArray(rawStorage) ? rawStorage : [];
        const vendorText = String(read(gpuAdapter, 'hardwareType') || '').toLowerCase();
        const gpuVendor = vendorText.includes('nvidia') ? 'NVIDIA' : vendorText.includes('amd') ? 'AMD' : vendorText.includes('intel') ? 'Intel' : 'Outro';
        const cpuVoltageReading = firstAvailableReading(
          findSensor(cpuSensors, 'Voltage', /core|vcore|svi2|vid|cpu/i),
          findSensor(motherboardSensors, 'Voltage', /vcore|cpu\s*core/i),
        );
        const cpuPhysicalCores = numeric(read(data, 'cpuPhysicalCores'));
        const cpuLogicalProcessors = numeric(read(data, 'cpuLogicalProcessors'));
        const ramSpeedMt = numeric(read(data, 'ramSpeedMt'));
        const ramGeneration = String(read(data, 'ramGeneration') || 'Não informado');
        const motherboardModel = String(read(data, 'motherboardModelName') || 'Não informado');
        return {
          isSimulatedMode: false,
          overallScore: 0,
          fpsCaptureActive: false,
          lastUpdated: Date.now(),
          cpu: {
            name: String(read(data, 'cpuModelName') || ''), socket: 'Não informado', temperature: cpuTemp, temperatureAvailable: cpuTempReading !== null,
            pawnIoDriverInstalled:
              read(data, 'pawnIoDriverInstalled') === undefined || read(data, 'pawnIoDriverInstalled') === null
                ? null
                : Boolean(read(data, 'pawnIoDriverInstalled')),
            load: numeric(read(data, 'cpuTotalLoad')), frequencyGHz: cpuClockMhz / 1000,
            cores: cpuPhysicalCores, threads: cpuLogicalProcessors, powerWatts: numeric(read(data, 'cpuPowerWatts')), voltageV: cpuVoltageReading ?? 0, coreList: cpuCoreList,
          },
          gpu: {
            name: String(read(data, 'gpuModelName') || read(gpuAdapter, 'model') || ''), vendor: gpuVendor,
            temperature: gpuCoreTemp, temperatureAvailable: gpuCoreTempReading !== null, hotspot: gpuHotspot, hotspotAvailable: gpuHotspotReading !== null, memoryTemp: gpuMemoryTemp, memoryTempAvailable: gpuMemoryTempReading !== null,
            clockMHz: numeric(read(data, 'gpuClockMhz'), numeric(read(gpuAdapter, 'coreClockMhz'))),
            memoryClockMHz: gpuMemoryClock, utilization: numeric(read(data, 'gpuLoadPercent'), numeric(read(gpuAdapter, 'loadPercent'))),
            vramUsedMB: gpuVramUsed,
            vramTotalMB: gpuVramTotal,
            powerWatts: numeric(read(data, 'gpuPowerWatts'), numeric(read(gpuAdapter, 'powerWatts'))),
            fansRPM: gpuFanRpm, fanSpeedPercent: numeric(findSensor(primaryGpuSensors, 'Load', /fan/i)),
            thermalLimitReported: 0, isThrottling: false, pcieLane: 'Não informado',
          },
          ram: {
            totalGB: ramTotal, usedGB: ramUsed, availableGB: Math.max(0, ramTotal - ramUsed),
            percentage: ramTotal > 0 ? (ramUsed / ramTotal) * 100 : 0,
            speedMT: ramSpeedMt, channels: 'Não informado', type: ramGeneration,
          },
          disks: storage.map((drive: any, index: number) => {
            const model = String(read(drive, 'model') || 'Unidade ' + (index + 1));
            return {
              id: String(index), model,
              interface: /nvme/i.test(model) ? 'NVMe' : /ssd/i.test(model) ? 'SATA SSD' : /hdd|hard disk/i.test(model) ? 'HDD' : 'Outro',
              temperature: numeric(read(drive, 'temperatureC')), capacityGB: numeric(read(drive, 'capacityGb')),
              freeSpaceGB: numeric(read(drive, 'freeSpaceGb')), healthPercent: 0, readSpeedMBs: 0, writeSpeedMBs: 0, smartStatus: 'N/D',
              isSystemDisk: Boolean(read(drive, 'isSystemDisk')),
            };
          }),
          motherboard: {
            model: motherboardModel, chipset: 'Não informado', biosVersion: 'Não informado',
            temperatures: { system: motherboardSystemTemp ?? 0, vrm: motherboardVrmTemp ?? 0, chipset: motherboardChipsetTemp ?? 0, systemAvailable: motherboardSystemTemp !== null, vrmAvailable: motherboardVrmTemp !== null, chipsetAvailable: motherboardChipsetTemp !== null },
            voltages: { v12: motherboard12v ?? 0, v5: motherboard5v ?? 0, v33: motherboard33v ?? 0 },
            fans: { cpuFanRPM: motherboardCpuFan ?? 0, pumpRPM: motherboardPumpFan ?? 0, caseFansRPM: motherboardCaseFans },
          },
          sensors,
        } as HardwareTelemetry;
      }
    } catch (e) {
      console.warn('Failed to fetch real telemetry from native agent:', e);
    } finally {
      clearTimeout(timeoutId);
    }
    return null;
  }

  public async inspectRegistryTweaks(): Promise<{
    success: boolean;
    inspections: RegistryTweakInspection[];
    error?: string;
  }> {
    if (!this.agentStatus.isConnected) {
      return { success: false, inspections: [], error: 'AGENT_DISCONNECTED' };
    }

    try {
      const res = await this.fetchWithTimeout(`${LOCAL_AGENT_URL}/api/tweaks/inspect`, {
        headers: this.getAuthHeaders(),
      });
      const data = await res.json();
      if (!res.ok || data.success !== true || !Array.isArray(data.inspections)) {
        return {
          success: false,
          inspections: [],
          error: data.error || data.message || `HTTP ${res.status}`,
        };
      }
      return { success: true, inspections: data.inspections as RegistryTweakInspection[] };
    } catch (err: any) {
      return {
        success: false,
        inspections: [],
        error: err?.message || 'Falha ao consultar o Registro pelo agente Windows',
      };
    }
  }

  public async applyRegistryTweak(
    tweakId: string,
    _keyPath: string,
    _valueName: string,
    targetValue: string | number,
    valueKind: string = 'DWord'
  ): Promise<{
    success: boolean;
    operationId?: string;
    previousValue: string;
    verifiedValue: string;
    valueKind?: string;
    wasInitiallyAbsent?: boolean;
    keyCreatedByApp?: boolean;
    error?: string;
  }> {
    if (!this.agentStatus.isConnected) {
      return {
        success: false,
        previousValue: '',
        verifiedValue: '',
        error: 'AGENT_DISCONNECTED',
      };
    }

    try {
      // Security Policy: Send exclusively tweakId and targetValue; backend determines path, valueName, and valueKind from closed catalog
      const res = await this.fetchWithTimeout(`${LOCAL_AGENT_URL}/api/tweaks/apply`, {
        method: 'POST',
        headers: this.getAuthHeaders(),
        body: JSON.stringify({
          tweakId,
          targetValue: String(targetValue),
        }),
      });
      const data = await res.json();
      return {
        success: res.ok && data.success === true,
        operationId: data.operationId,
        previousValue: data.previousValue ?? '',
        verifiedValue: data.verifiedValue ?? '',
        valueKind: data.valueKind ?? valueKind,
        wasInitiallyAbsent: !!data.wasInitiallyAbsent,
        keyCreatedByApp: !!data.keyCreatedByApp,
        error: data.error || data.message,
      };
    } catch (err: any) {
      return {
        success: false,
        previousValue: '',
        verifiedValue: '',
        error: err.message || 'Falha na comunicação com o agente Windows',
      };
    }
  }

  public async restoreRegistryTweak(
    tweakId: string,
    operationId?: string,
    snapshotId?: string
  ): Promise<{ success: boolean; verified: boolean; error?: string }> {
    if (!this.agentStatus.isConnected) {
      return {
        success: false,
        verified: false,
        error: 'AGENT_DISCONNECTED',
      };
    }

    try {
      // Security Policy (Etapa 2): Never send originalValue, valueKind, wasInitiallyAbsent, or keyCreatedByApp from frontend.
      // Backend restores exclusively from its DPAPI+HMAC state ledger or a verified snapshot.
      const res = await this.fetchWithTimeout(`${LOCAL_AGENT_URL}/api/tweaks/restore`, {
        method: 'POST',
        headers: this.getAuthHeaders(),
        body: JSON.stringify({
          tweakId,
          operationId,
          snapshotId,
        }),
      });
      const data = await res.json();
      return {
        success: res.ok && data.success === true && data.verified === true,
        verified: res.ok && data.verified === true,
        error: data.error || data.message,
      };
    } catch (err: any) {
      return {
        success: false,
        verified: false,
        error: err.message || 'Falha na restauração com o agente Windows',
      };
    }
  }

  public async discoverInstalledGames(force = false): Promise<Array<{
    title: string;
    launcher: string;
    installLocation: string;
    appId: string;
    executablePath: string | null;
    isInstalled: boolean;
    coverImageUrl?: string | null;
  }> | null> {
    if (!this.agentStatus.isConnected) return null;
    try {
      const url = force
        ? `${LOCAL_AGENT_URL}/api/games/discover?force=1`
        : `${LOCAL_AGENT_URL}/api/games/discover`;
      const res = await this.fetchWithTimeout(url, { headers: this.getAuthHeaders() });
      if (!res.ok) return null;
      const data = await res.json();
      const rawGames = Array.isArray(data?.games) ? data.games : Array.isArray(data?.Games) ? data.Games : [];
      return rawGames.map((item: any) => ({
        title: String(item?.title ?? item?.Title ?? '').trim(),
        launcher: String(item?.launcher ?? item?.Launcher ?? 'Manual').trim(),
        installLocation: String(item?.installLocation ?? item?.InstallLocation ?? '').trim(),
        appId: String(item?.appId ?? item?.AppId ?? '').trim(),
        executablePath: item?.executablePath ?? item?.ExecutablePath ?? null,
        isInstalled: Boolean(item?.isInstalled ?? item?.IsInstalled ?? true),
        coverImageUrl: item?.coverImageUrl ?? item?.CoverImageUrl ?? null,
      })).filter((g: any) => g.title.length > 0 && g.installLocation.length > 0);
    } catch (err) {
      console.warn("Failed to discover installed games:", err);
      return null;
    }
  }

  public async listRunningProcesses(): Promise<Array<{ processId: number; processName: string; mainWindowTitle: string }> | null> {
    if (!this.agentStatus.isConnected) return null;
    try {
      const res = await this.fetchWithTimeout(`${LOCAL_AGENT_URL}/api/presentmon/processes`, { headers: this.getAuthHeaders() });
      if (!res.ok) return null;
      const data = await res.json();
      const rawProcesses = Array.isArray(data?.processes) ? data.processes : Array.isArray(data?.Processes) ? data.Processes : [];
      return rawProcesses
        .map((p: any) => ({
          processId: Number(p?.processId ?? p?.ProcessId ?? 0),
          processName: String(p?.processName ?? p?.ProcessName ?? '').trim(),
          mainWindowTitle: String(p?.mainWindowTitle ?? p?.MainWindowTitle ?? '').trim(),
        }))
        .filter((p: { processId: number; processName: string }) => p.processId > 4 && p.processName.length > 0);
    } catch (err) {
      console.warn('Failed to list running processes from native agent:', err);
      return null;
    }
  }

  public async runPresentMonCapture(
    processName: string,
    durationSeconds: number
  ): Promise<{
    avgFps: number;
    minFps?: number;
    onePercentLow: number;
    frametimeAvgMs: number;
    frametimeStDevMs: number;
    capturedFrames: number;
    error?: string;
  } | null> {
    if (!this.agentStatus.isConnected) return null;

    try {
      const res = await this.fetchWithTimeout(`${LOCAL_AGENT_URL}/api/presentmon/capture`, {
        method: 'POST',
        headers: this.getAuthHeaders(),
        body: JSON.stringify({ processName, durationSeconds }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) return data;
      return {
        avgFps: 0,
        onePercentLow: 0,
        frametimeAvgMs: 0,
        frametimeStDevMs: 0,
        capturedFrames: 0,
        error: typeof data?.error === 'string' ? data.error : `Agente respondeu HTTP ${res.status} durante a captura PresentMon.`,
      };
    } catch (err) {
      console.warn('PresentMon capture native error:', err);
      return {
        avgFps: 0,
        onePercentLow: 0,
        frametimeAvgMs: 0,
        frametimeStDevMs: 0,
        capturedFrames: 0,
        error: err instanceof Error ? err.message : 'Falha de comunicação com o agente durante a captura PresentMon.',
      };
    }
  }

  public async installVerifiedSoftware(
    packageId: string,
    userConfirmed: boolean
  ): Promise<{ success: boolean; status?: string; message?: string; error?: string; exitCode?: number } | null> {
    if (!this.agentStatus.isConnected) return null;
    if (!packageId.trim() || !userConfirmed) {
      return { success: false, error: 'EXPLICIT_INSTALL_CONFIRMATION_REQUIRED' };
    }

    try {
      const res = await this.fetchWithTimeout(`${LOCAL_AGENT_URL}/api/software/install`, {
        method: 'POST',
        headers: this.getAuthHeaders(),
        body: JSON.stringify({ packageId: packageId.trim(), userConfirmed: true }),
      });
      const data = await res.json().catch(() => ({}));
      return {
        success: res.ok && !!data.success,
        status: data.status ?? data.Status,
        message: data.message ?? data.Message,
        error: data.error ?? data.Error,
        exitCode: data.exitCode ?? data.ExitCode,
      };
    } catch (err) {
      console.warn('Verified Winget installation failed:', err);
      return { success: false, error: 'AGENT_COMMUNICATION_FAILED' };
    }
  }

  public async scanRealDebloatDirectories(): Promise<{
    d3dCacheBytes: number;
    tempWindowsBytes: number;
    tempUserBytes: number;
    softwareDistributionBytes: number;
    prefetchBytes: number;
    deliveryOptimizationBytes: number;
    werQueueBytes: number;
    werArchiveBytes: number;
  } | null> {
    if (!this.agentStatus.isConnected) return null;

    try {
      const res = await this.fetchWithTimeout(`${LOCAL_AGENT_URL}/api/debloat/scan`, {
        headers: this.getAuthHeaders(),
      });
      if (res.ok) return await res.json();
    } catch {
      // unavailable
    }
    return null;
  }

  public async purgeRealDebloatDirectory(
    categoryKey: string,
    confirmUpdateCache: boolean = true
  ): Promise<{ success: boolean; partialSuccess: boolean; freedBytes: number; deletedFilesCount: number; skippedLockedCount: number; skippedSymlinksCount: number; errors: string[]; status: string }> {
    if (!this.agentStatus.isConnected) return { success: false, partialSuccess: false, freedBytes: 0, deletedFilesCount: 0, skippedLockedCount: 0, skippedSymlinksCount: 0, errors: ['Agente Windows desconectado.'], status: 'Unavailable' };
    try {
      const res = await this.fetchWithTimeout(`${LOCAL_AGENT_URL}/api/debloat/purge`, {
        method: 'POST', headers: this.getAuthHeaders(),
        body: JSON.stringify({ categoryKey, confirmUpdateCache }),
      });
      if (res.ok) {
        const data = await res.json();
        return { success: !!data.success, partialSuccess: !!data.partialSuccess, freedBytes: Number(data.freedBytes) || 0, deletedFilesCount: Number(data.deletedFilesCount) || 0, skippedLockedCount: Number(data.skippedLockedCount) || 0, skippedSymlinksCount: Number(data.skippedSymlinksCount) || 0, errors: Array.isArray(data.errors) ? data.errors : [], status: String(data.status || 'Unknown') };
      }
      return { success: false, partialSuccess: false, freedBytes: 0, deletedFilesCount: 0, skippedLockedCount: 0, skippedSymlinksCount: 0, errors: [`Agente respondeu HTTP ${res.status}.`], status: 'Failed' };
    } catch (err: any) {
      return { success: false, partialSuccess: false, freedBytes: 0, deletedFilesCount: 0, skippedLockedCount: 0, skippedSymlinksCount: 0, errors: [err?.message || 'Falha de comunicação com o agente.'], status: 'Failed' };
    }
  }

  public async measureGameReferenceTargets(gameIds: string[]): Promise<{
    measurementMethod?: string;
    tcpReachabilityPercent?: number;
    structuredDiagnostic?: Record<string, string>;
    results: Array<{
      id: string; server: string; location: string; host: string; protocol: string;
      pingMs: number | null; jitterMs: number | null; tcpFailurePercent: number;
      tcpHandshakeState: string; samples: number[]; isSuccess: boolean;
    }>;
  } | null> {
    if (!this.agentStatus.isConnected || gameIds.length === 0) return null;
    try {
      const query = encodeURIComponent(gameIds.join(','));
      const res = await this.fetchWithTimeout(`${LOCAL_AGENT_URL}/api/network/game-targets?games=${query}`, {
        headers: this.getAuthHeaders(),
      });
      const data = await res.json();
      if (!res.ok) return null;
      const read = (object: any, key: string) => object?.[key] ?? object?.[key.charAt(0).toUpperCase() + key.slice(1)];
      const rawResults = read(data, 'results');
      const rawDiagnostic = read(data, 'structuredDiagnostic');
      const diagnostic = rawDiagnostic ? {
        whatWasTested: String(read(rawDiagnostic, 'whatWasTested') || ''),
        whatFailed: String(read(rawDiagnostic, 'whatFailed') || ''),
        evidenceFound: String(read(rawDiagnostic, 'evidenceFound') || ''),
        probableCause: String(read(rawDiagnostic, 'probableCause') || ''),
        recommendedSolution: String(read(rawDiagnostic, 'recommendedSolution') || ''),
        verificationSteps: String(read(rawDiagnostic, 'verificationSteps') || ''),
      } : undefined;
      return {
        measurementMethod: String(read(data, 'measurementMethod') || ''),
        tcpReachabilityPercent: Number(read(data, 'tcpReachabilityPercent') || 0),
        structuredDiagnostic: diagnostic,
        results: (Array.isArray(rawResults) ? rawResults : []).map((item: any) => ({
          id: String(read(item, 'id') || ''),
          server: String(read(item, 'server') || ''),
          location: String(read(item, 'location') || ''),
          host: String(read(item, 'host') || ''),
          protocol: String(read(item, 'protocol') || 'TCP'),
          pingMs: read(item, 'pingMs') == null ? null : Number(read(item, 'pingMs')),
          jitterMs: read(item, 'jitterMs') == null ? null : Number(read(item, 'jitterMs')),
          tcpFailurePercent: Number(read(item, 'tcpFailurePercent') || 0),
          tcpHandshakeState: String(read(item, 'tcpHandshakeState') || 'Não informado'),
          samples: Array.isArray(read(item, 'samples')) ? read(item, 'samples').map(Number) : [],
          isSuccess: Boolean(read(item, 'isSuccess')),
        })),
      };
    } catch {
      return null;
    }
  }

  public async benchmarkDnsAndAdapters(): Promise<{
    source: 'windows_agent' | 'cloud_preview';
    adapters: Array<{
      id: string;
      name: string;
      description: string;
      adapterType: string;
      speedMbps: number;
      currentDnsServers: string[];
      gatewayIp: string;
      gatewayPingMs: number | null;
      isPrimary: boolean;
    }>;
    results: Array<{
      id: string;
      provider: string;
      dnsIp: string;
      secondaryIp: string;
      description: string;
      resolveTimeMs: number | null;
      minMs: number | null;
      maxMs: number | null;
      successRatePercent: number;
      status: string;
      isSuccess: boolean;
      isSystemDefault: boolean;
    }>;
    recommended: {
      id: string;
      provider: string;
      dnsIp: string;
      secondaryIp: string;
      resolveTimeMs: number | null;
    } | null;
    tcpStatus: {
      isApplied: boolean;
      networkThrottlingDisabled: boolean;
      tcpNoDelayActive: boolean;
      activeInterfaceName: string;
      qosZeroReserveActive: boolean;
      mmcssGamingPriorityActive: boolean;
      wifiScanSuppressionActive: boolean;
    } | null;
    testedDomains: string[];
  } | null> {
    const read = (obj: any, key: string) => obj?.[key] ?? obj?.[key.charAt(0).toUpperCase() + key.slice(1)];

    const normalizePayload = (data: any, source: 'windows_agent' | 'cloud_preview') => {
      const rawAdapters = read(data, 'adapters');
      const rawResults = read(data, 'results');
      const rawRec = read(data, 'recommended');
      const rawTcp = read(data, 'tcpStatus');
      const rawDomains = read(data, 'testedDomains');

      return {
        source,
        adapters: (Array.isArray(rawAdapters) ? rawAdapters : []).map((a: any) => ({
          id: String(read(a, 'id') || ''),
          name: String(read(a, 'name') || ''),
          description: String(read(a, 'description') || ''),
          adapterType: String(read(a, 'adapterType') || 'Rede'),
          speedMbps: Number(read(a, 'speedMbps') || 0),
          currentDnsServers: Array.isArray(read(a, 'currentDnsServers'))
            ? read(a, 'currentDnsServers').map(String)
            : [],
          gatewayIp: String(read(a, 'gatewayIp') || ''),
          gatewayPingMs: read(a, 'gatewayPingMs') == null ? null : Number(read(a, 'gatewayPingMs')),
          isPrimary: Boolean(read(a, 'isPrimary')),
        })),
        results: (Array.isArray(rawResults) ? rawResults : []).map((r: any) => ({
          id: String(read(r, 'id') || ''),
          provider: String(read(r, 'provider') || ''),
          dnsIp: String(read(r, 'dnsIp') || ''),
          secondaryIp: String(read(r, 'secondaryIp') || ''),
          description: String(read(r, 'description') || ''),
          resolveTimeMs: read(r, 'resolveTimeMs') == null ? null : Number(read(r, 'resolveTimeMs')),
          minMs: read(r, 'minMs') == null ? null : Number(read(r, 'minMs')),
          maxMs: read(r, 'maxMs') == null ? null : Number(read(r, 'maxMs')),
          successRatePercent: Number(read(r, 'successRatePercent') || 0),
          status: String(read(r, 'status') || ''),
          isSuccess: Boolean(read(r, 'isSuccess')),
          isSystemDefault: Boolean(read(r, 'isSystemDefault')),
        })),
        recommended: rawRec
          ? {
              id: String(read(rawRec, 'id') || ''),
              provider: String(read(rawRec, 'provider') || ''),
              dnsIp: String(read(rawRec, 'dnsIp') || ''),
              secondaryIp: String(read(rawRec, 'secondaryIp') || ''),
              resolveTimeMs: read(rawRec, 'resolveTimeMs') == null ? null : Number(read(rawRec, 'resolveTimeMs')),
            }
          : null,
        tcpStatus: rawTcp
          ? {
              isApplied: Boolean(read(rawTcp, 'isApplied')),
              networkThrottlingDisabled: Boolean(read(rawTcp, 'networkThrottlingDisabled')),
              tcpNoDelayActive: Boolean(read(rawTcp, 'tcpNoDelayActive')),
              activeInterfaceName: String(read(rawTcp, 'activeInterfaceName') || ''),
              qosZeroReserveActive: Boolean(read(rawTcp, 'qosZeroReserveActive')),
              mmcssGamingPriorityActive: Boolean(read(rawTcp, 'mmcssGamingPriorityActive')),
              wifiScanSuppressionActive: Boolean(read(rawTcp, 'wifiScanSuppressionActive')),
            }
          : null,
        testedDomains: Array.isArray(rawDomains) ? rawDomains.map(String) : [],
      };
    };

    if (this.agentStatus.isConnected) {
      try {
        const res = await this.fetchWithTimeout(`${LOCAL_AGENT_URL}/api/network/dns-benchmark`, {
          headers: this.getAuthHeaders(),
        });
        if (res.ok) {
          const data = await res.json();
          return normalizePayload(data, 'windows_agent');
        }
      } catch {
        // fallback below
      }
    }

    try {
      const res = await fetch('/api/network/dns-benchmark');
      if (res.ok) {
        const data = await res.json();
        return normalizePayload(data, 'cloud_preview');
      }
    } catch {
      // unavailable
    }
    return null;
  }

  public async applyWindowsDns(params: {
    interfaceName?: string;
    primaryDns?: string;
    secondaryDns?: string;
    mode: 'static' | 'dhcp';
  }): Promise<{ success: boolean; message: string; requiresAdmin?: boolean }> {
    if (!this.agentStatus.isConnected) {
      return {
        success: false,
        message: 'Execute o aplicativo Windows (PC Control Ultimate) para aplicar alterações de DNS na sua placa de rede.',
      };
    }
    try {
      const res = await this.fetchWithTimeout(`${LOCAL_AGENT_URL}/api/network/apply-dns`, {
        method: 'POST',
        headers: this.getAuthHeaders(),
        body: JSON.stringify(params),
      });
      const data = await res.json().catch(() => ({}));
      return {
        success: res.ok && Boolean(data.success ?? data.Success),
        message: String(data.message ?? data.Message ?? (res.ok ? 'DNS atualizado.' : `Erro HTTP ${res.status}`)),
        requiresAdmin: Boolean(data.requiresAdmin ?? data.RequiresAdmin),
      };
    } catch (err: any) {
      return { success: false, message: err?.message || 'Falha de comunicação com o agente Windows.' };
    }
  }

  public async applyGamingTcpOptimization(
    enable: boolean
  ): Promise<{ success: boolean; message: string; requiresAdmin?: boolean }> {
    if (!this.agentStatus.isConnected) {
      return {
        success: false,
        message: 'Execute o aplicativo Windows (PC Control Ultimate) para aplicar ou restaurar ajustes TCP/IP.',
      };
    }
    try {
      const res = await this.fetchWithTimeout(`${LOCAL_AGENT_URL}/api/network/apply-tcp-gaming`, {
        method: 'POST',
        headers: this.getAuthHeaders(),
        body: JSON.stringify({ enable }),
      });
      const data = await res.json().catch(() => ({}));
      return {
        success: res.ok && Boolean(data.success ?? data.Success),
        message: String(data.message ?? data.Message ?? (res.ok ? 'Perfil TCP atualizado.' : `Erro HTTP ${res.status}`)),
        requiresAdmin: Boolean(data.requiresAdmin ?? data.RequiresAdmin),
      };
    } catch (err: any) {
      return { success: false, message: err?.message || 'Falha de comunicação com o agente Windows.' };
    }
  }

  public async applyNetworkLatencyTweak(
    tweakKey: 'qos-zero-reserve' | 'mmcss-gaming-priority' | 'wifi-anti-lag' | 'flush-network-stack',
    enable: boolean
  ): Promise<{ success: boolean; message: string; requiresAdmin?: boolean }> {
    if (!this.agentStatus.isConnected) {
      return {
        success: false,
        message: 'Execute o aplicativo Windows (PC Control Ultimate) para aplicar este ajuste de tempo de resposta.',
      };
    }
    try {
      const res = await this.fetchWithTimeout(`${LOCAL_AGENT_URL}/api/network/apply-latency-tweak`, {
        method: 'POST',
        headers: this.getAuthHeaders(),
        body: JSON.stringify({ tweakKey, enable }),
      });
      const data = await res.json().catch(() => ({}));
      return {
        success: res.ok && Boolean(data.success ?? data.Success),
        message: String(data.message ?? data.Message ?? (res.ok ? 'Ajuste de resposta aplicado.' : `Erro HTTP ${res.status}`)),
        requiresAdmin: Boolean(data.requiresAdmin ?? data.RequiresAdmin),
      };
    } catch (err: any) {
      return { success: false, message: err?.message || 'Falha de comunicação com o agente Windows.' };
    }
  }

  public async runRealNetworkDiagnostics(): Promise<any | null> {
    if (!this.agentStatus.isConnected) return null;

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await this.fetchWithTimeout(`${LOCAL_AGENT_URL}/api/network/diagnostics`, {
          headers: this.getAuthHeaders(),
        });
        if (res.ok) return await res.json();
      } catch {
        // retry once on transient timeout/reset
      }
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 350));
      }
    }
    return null;
  }

  public async measureExternalThroughput(): Promise<{ available: boolean; downloadMbps: number | null; error?: string } | null> {
    if (!this.agentStatus.isConnected) return null;
    try {
      const res = await this.fetchWithTimeout(`${LOCAL_AGENT_URL}/api/network/throughput`, {
        headers: this.getAuthHeaders(),
      });
      const data = await res.json();
      if (!res.ok) return { available: false, downloadMbps: null, error: data?.error || `HTTP ${res.status}` };
      return {
        available: Boolean(data.available ?? data.Available),
        downloadMbps: data.downloadMbps ?? data.DownloadMbps ?? null,
        error: data.errorReason ?? data.ErrorReason ?? undefined,
      };
    } catch (error) {
      return { available: false, downloadMbps: null, error: error instanceof Error ? error.message : 'Falha de comunicação com o agente.' };
    }
  }

  public async queryInstalledDrivers(): Promise<{ drivers: DriverInfo[]; scanError?: string } | null> {
    if (!this.agentStatus.isConnected) return null;
    try {
      const res = await this.fetchWithTimeout(`${LOCAL_AGENT_URL}/api/drivers`, {
        headers: this.getAuthHeaders(),
      });
      if (res.ok) {
        const data = await res.json();
        const rawDrivers = Array.isArray(data.drivers) ? data.drivers : [];
        const drivers: DriverInfo[] = rawDrivers.map((driver: any) => {
          const rawSig = String(driver.status ?? driver.Status ?? 'Assinatura não informada');
          const isSigned = /assinado|signed|verificado|ok/i.test(rawSig) && !/não assinado|unsigned/i.test(rawSig);
          return {
            device: String(driver.device ?? driver.Device ?? 'Dispositivo sem nome'),
            category: String(driver.category ?? driver.Category ?? 'Outros') as DriverInfo['category'],
            installedVersion: String(driver.installedVersion ?? driver.InstalledVersion ?? 'N/D'),
            releaseDate: String(driver.releaseDate ?? driver.ReleaseDate ?? 'N/D'),
            vendor: String(driver.vendor ?? driver.Vendor ?? 'Fabricante não informado'),
            status: isSigned ? 'Verificado via WMI' : 'Inventariado via WMI',
            signatureStatus: rawSig,
            officialUrl: String(driver.officialUrl ?? driver.OfficialUrl ?? 'https://support.microsoft.com/windows'),
            deviceInstanceId: String(driver.deviceInstanceId ?? driver.DeviceInstanceId ?? ''),
          };
        });
        return { drivers, scanError: data.scanError ?? data.ScanError ?? undefined };
      }
    } catch {
      // unavailable
    }
    return null;
  }

  public async checkOfficialDriverUpdates(): Promise<{
    available: boolean;
    source: string;
    checkedAtUtc: string;
    errorMessage?: string | null;
    updates: Array<{
      title: string;
      driverClass: string;
      driverModel: string;
      driverManufacturer: string;
      driverVersion: string;
      driverReleaseDate: string;
      isMandatory: boolean;
      supportUrl: string;
    }>;
  } | null> {
    if (!this.agentStatus.isConnected) return null;
    try {
      const res = await this.fetchWithTimeout(`${LOCAL_AGENT_URL}/api/drivers/check-updates`, {
        headers: this.getAuthHeaders(),
      });
      if (!res.ok) return null;
      const data = await res.json();
      const rawList = Array.isArray(data?.availableUpdates)
        ? data.availableUpdates
        : Array.isArray(data?.AvailableUpdates)
          ? data.AvailableUpdates
          : [];
      return {
        available: Boolean(data?.available ?? data?.Available),
        source: String(data?.source ?? data?.Source ?? 'Windows Update (WHQL Oficial)'),
        checkedAtUtc: String(data?.checkedAtUtc ?? data?.CheckedAtUtc ?? new Date().toISOString()),
        errorMessage: data?.errorMessage ?? data?.ErrorMessage ?? null,
        updates: rawList.map((u: any) => ({
          title: String(u?.title ?? u?.Title ?? ''),
          driverClass: String(u?.driverClass ?? u?.DriverClass ?? 'Outros'),
          driverModel: String(u?.driverModel ?? u?.DriverModel ?? ''),
          driverManufacturer: String(u?.driverManufacturer ?? u?.DriverManufacturer ?? ''),
          driverVersion: String(u?.driverVersion ?? u?.DriverVersion ?? 'Nova versão'),
          driverReleaseDate: String(u?.driverReleaseDate ?? u?.DriverReleaseDate ?? 'N/D'),
          isMandatory: Boolean(u?.isMandatory ?? u?.IsMandatory),
          supportUrl: String(u?.supportUrl ?? u?.SupportUrl ?? 'https://support.microsoft.com/windows'),
        })),
      };
    } catch {
      return null;
    }
  }

  public async createRegistrySnapshot(): Promise<{
    success: boolean;
    snapshotId?: string;
    filePath?: string;
    fileSizeBytes?: number;
    checksumSha256?: string;
    capturedKeysCount?: number;
    isComplete?: boolean;
    readFailuresCount?: number;
    unreadableItems?: Array<{ tweakId?: string; keyPath?: string; valueName?: string; reason?: string }>;
    error?: string;
  }> {
    if (!this.agentStatus.isConnected) {
      return {
        success: false,
        error: 'AGENT_DISCONNECTED',
      };
    }

    try {
      const res = await this.fetchWithTimeout(`${LOCAL_AGENT_URL}/api/snapshot/create`, {
        method: 'POST',
        headers: this.getAuthHeaders(),
        body: JSON.stringify({}),
      });
      const data = await res.json();
      return {
        success: res.ok && data.success === true,
        snapshotId: data.snapshotId,
        filePath: data.filePath,
        fileSizeBytes: data.fileSizeBytes,
        checksumSha256: data.checksumSha256,
        capturedKeysCount: data.capturedKeysCount,
        isComplete: data.isComplete ?? data.IsComplete ?? undefined,
        readFailuresCount: data.readFailuresCount ?? data.ReadFailuresCount ?? undefined,
        unreadableItems: Array.isArray(data.unreadableItems ?? data.UnreadableItems)
          ? (data.unreadableItems ?? data.UnreadableItems)
          : undefined,
        error: data.error,
      };
    } catch (err: any) {
      return {
        success: false,
        error: err.message || 'Falha na comunicação com o agente Windows para criar backup.',
      };
    }
  }

  public async restoreRegistrySnapshot(filePathOrId: string): Promise<{
    success: boolean;
    partialSuccess?: boolean;
    restoredKeysCount?: number;
    failedKeysCount?: number;
    error?: string;
  }> {
    if (!this.agentStatus.isConnected) {
      return {
        success: false,
        error: 'AGENT_DISCONNECTED',
      };
    }

    try {
      const res = await this.fetchWithTimeout(`${LOCAL_AGENT_URL}/api/snapshot/restore`, {
        method: 'POST',
        headers: this.getAuthHeaders(),
        body: JSON.stringify({ filePath: filePathOrId }),
      });
      const data = await res.json();
      return {
        success: res.ok && data.success === true,
        partialSuccess: !!data.partialSuccess,
        restoredKeysCount: data.restoredKeysCount,
        failedKeysCount: data.failedKeysCount,
        error: data.error,
      };
    } catch (err: any) {
      return {
        success: false,
        error: err.message || 'Falha ao restaurar backup pelo agente Windows.',
      };
    }
  }

  public async verifySnapshotIntegrity(filePathOrId: string): Promise<{
    success: boolean;
    isValid: boolean;
    checksum?: string;
    error?: string;
  }> {
    if (!this.agentStatus.isConnected) {
      return {
        success: false,
        isValid: false,
        error: 'AGENT_DISCONNECTED',
      };
    }

    try {
      const res = await this.fetchWithTimeout(
        `${LOCAL_AGENT_URL}/api/snapshot/verify?path=${encodeURIComponent(filePathOrId)}`,
        { headers: this.getAuthHeaders() }
      );
      const data = await res.json();
      return {
        success: res.ok && data.success === true,
        isValid: res.ok && data.isValid === true,
        checksum: data.checksum,
        error: data.error,
      };
    } catch (err: any) {
      return {
        success: false,
        isValid: false,
        error: err.message,
      };
    }
  }

  public async fetchDisplayInfo(): Promise<{
    available: boolean;
    nativeRefreshRateHz: number | null;
    monitorName?: string;
    resolution?: string;
    width?: number;
    height?: number;
    bitsPerPel?: number;
    manufacturer?: string;
    adapterName?: string;
    monitors?: DisplayMonitorEntry[];
  }> {
    if (!this.agentStatus.isConnected) {
      return {
        available: false,
        nativeRefreshRateHz: null,
      };
    }

    try {
      const res = await this.fetchWithTimeout(`${LOCAL_AGENT_URL}/api/display/info`, {
        headers: this.getAuthHeaders(),
      });
      if (res.ok) {
        const data = await res.json();
        const rawMonitors = Array.isArray(data?.monitors) ? data.monitors : Array.isArray(data?.Monitors) ? data.Monitors : [];
        const monitors: DisplayMonitorEntry[] = rawMonitors.map((m: any) => {
          const w = Number(m?.width ?? m?.Width ?? 0);
          const h = Number(m?.height ?? m?.Height ?? 0);
          return {
            deviceName: String(m?.deviceName ?? m?.DeviceName ?? ''),
            monitorModel: String(m?.monitorModel ?? m?.MonitorModel ?? 'Monitor'),
            adapterName: String(m?.adapterName ?? m?.AdapterName ?? ''),
            manufacturer: String(m?.manufacturer ?? m?.Manufacturer ?? ''),
            width: w,
            height: h,
            refreshRateHz: Number(m?.refreshRateHz ?? m?.RefreshRateHz ?? 0),
            bitsPerPel: Number(m?.bitsPerPel ?? m?.BitsPerPel ?? 32),
            isPrimary: Boolean(m?.isPrimary ?? m?.IsPrimary),
            resolution: String(m?.resolution ?? m?.Resolution ?? (w > 0 && h > 0 ? `${w}x${h}` : '')),
          };
        });
        return {
          available: Boolean(data?.available ?? data?.Available),
          nativeRefreshRateHz: Number(data?.nativeRefreshRateHz ?? data?.NativeRefreshRateHz ?? 0) || null,
          monitorName: data?.monitorName ?? data?.MonitorName ?? undefined,
          resolution: data?.resolution ?? data?.Resolution ?? undefined,
          width: Number(data?.width ?? data?.Width ?? 0) || undefined,
          height: Number(data?.height ?? data?.Height ?? 0) || undefined,
          bitsPerPel: Number(data?.bitsPerPel ?? data?.BitsPerPel ?? 0) || undefined,
          manufacturer: data?.manufacturer ?? data?.Manufacturer ?? undefined,
          adapterName: data?.adapterName ?? data?.AdapterName ?? undefined,
          monitors,
        };
      }
    } catch {
      // not available
    }

    return {
      available: false,
      nativeRefreshRateHz: null,
    };
  }

  public async fetchConnectedPeripherals(): Promise<PeripheralInventory | null> {
    if (!this.agentStatus.isConnected) return null;
    try {
      const res = await this.fetchWithTimeout(`${LOCAL_AGENT_URL}/api/peripherals/devices`, {
        headers: this.getAuthHeaders(),
      });
      if (!res.ok) return null;
      const data = await res.json();
      const mapDevices = (raw: any) =>
        (Array.isArray(raw) ? raw : []).map((d: any) => ({
          name: String(d?.name ?? d?.Name ?? 'Dispositivo'),
          manufacturer: String(d?.manufacturer ?? d?.Manufacturer ?? 'Não informado'),
          connectionType: String(d?.connectionType ?? d?.ConnectionType ?? 'USB / Integrado'),
          status: String(d?.status ?? d?.Status ?? 'OK'),
          details: String(d?.details ?? d?.Details ?? ''),
          deviceId: String(d?.deviceId ?? d?.DeviceId ?? ''),
        }));
      const rawMonitors = data?.monitors ?? data?.Monitors ?? [];
      const monitors: DisplayMonitorEntry[] = (Array.isArray(rawMonitors) ? rawMonitors : []).map((m: any) => {
        const w = Number(m?.width ?? m?.Width ?? 0);
        const h = Number(m?.height ?? m?.Height ?? 0);
        return {
          deviceName: String(m?.deviceName ?? m?.DeviceName ?? ''),
          monitorModel: String(m?.monitorModel ?? m?.MonitorModel ?? 'Monitor'),
          adapterName: String(m?.adapterName ?? m?.AdapterName ?? ''),
          manufacturer: String(m?.manufacturer ?? m?.Manufacturer ?? ''),
          width: w,
          height: h,
          refreshRateHz: Number(m?.refreshRateHz ?? m?.RefreshRateHz ?? 0),
          bitsPerPel: Number(m?.bitsPerPel ?? m?.BitsPerPel ?? 32),
          isPrimary: Boolean(m?.isPrimary ?? m?.IsPrimary),
          resolution: String(m?.resolution ?? m?.Resolution ?? (w > 0 && h > 0 ? `${w}x${h}` : '')),
        };
      });
      const rawSw = data?.companionSoftware ?? data?.CompanionSoftware ?? [];
      const companionSoftware = (Array.isArray(rawSw) ? rawSw : []).map((s: any) => ({
        name: String(s?.name ?? s?.Name ?? ''),
        brand: String(s?.brand ?? s?.Brand ?? ''),
        isRunning: Boolean(s?.isRunning ?? s?.IsRunning),
      }));
      const rawKbLayout = data?.keyboardLayout ?? data?.KeyboardLayout;
      const keyboardLayout = rawKbLayout
        ? {
            layoutStandard: (String(rawKbLayout.layoutStandard ?? rawKbLayout.LayoutStandard ?? 'ABNT2') === 'ANSI'
              ? 'ANSI'
              : 'ABNT2') as 'ABNT2' | 'ANSI',
            suggestedSize: (['100%', 'TKL', '75%', '60%'].includes(
              String(rawKbLayout.suggestedSize ?? rawKbLayout.SuggestedSize ?? '100%')
            )
              ? String(rawKbLayout.suggestedSize ?? rawKbLayout.SuggestedSize)
              : '100%') as '100%' | 'TKL' | '75%' | '60%',
            hasNumpadLikely: Boolean(rawKbLayout.hasNumpadLikely ?? rawKbLayout.HasNumpadLikely ?? true),
            languageLabel: String(rawKbLayout.languageLabel ?? rawKbLayout.LanguageLabel ?? 'Português Brasil (ABNT2)'),
            functionKeysCount: Number(rawKbLayout.functionKeysCount ?? rawKbLayout.FunctionKeysCount ?? 12),
          }
        : undefined;

      return {
        available: Boolean(data?.available ?? data?.Available ?? true),
        keyboards: mapDevices(data?.keyboards ?? data?.Keyboards),
        mice: mapDevices(data?.mice ?? data?.Mice),
        monitors,
        companionSoftware,
        keyboardLayout,
      };
    } catch {
      return null;
    }
  }

  public async askLocalAssistant(payload: {
    userQuestion: string;
    hardwareData?: unknown;
    diagnosticLogs?: unknown;
    userProfile?: unknown;
  }): Promise<{ success: boolean; isOffline: boolean; mode?: string; response: string; error?: string } | null> {
    if (!this.agentStatus.isConnected) return null;
    try {
      const res = await this.fetchWithTimeout(`${LOCAL_AGENT_URL}/api/ai/diagnose`, {
        method: 'POST',
        headers: this.getAuthHeaders(),
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        return {
          success: true,
          isOffline: Boolean(data.isOffline),
          mode: data.mode || 'local_agent',
          response: String(data.response || ''),
        };
      }
      return {
        success: false,
        isOffline: true,
        response: '',
        error: data?.error || data?.message || `HTTP ${res.status}`,
      };
    } catch (err: any) {
      return {
        success: false,
        isOffline: true,
        response: '',
        error: err?.message || 'Falha ao consultar o assistente local.',
      };
    }
  }

  public async runSystemDoctorAudit(): Promise<{
    success: boolean;
    healthScore?: number;
    executiveSummary?: string;
    isRunningAsAdministrator?: boolean;
    findings: Array<{
      category: string;
      title: string;
      severity: string;
      evidence: string;
      probableCause: string;
      recommendedAction: string;
      requiresAdminForRepair: boolean;
      repairCommandId?: string | null;
    }>;
    recommendations: Array<{
      recommendationId: string;
      title: string;
      problemIdentified: string;
      evidenceCollected: string;
      expectedImpact: string;
      riskLevel: string;
      recommendedAction: string;
      targetModule: string;
    }>;
    detectedProfile?: string;
    profileJustification?: string;
    error?: string;
  }> {
    if (!this.agentStatus.isConnected) {
      return { success: false, findings: [], recommendations: [], error: 'AGENT_DISCONNECTED' };
    }

    try {
      const res = await this.fetchWithTimeout(
        `${LOCAL_AGENT_URL}/api/diagnostics/system-doctor`,
        { headers: this.getAuthHeaders() }
      );
      const data = await res.json();
      if (!res.ok || data.success !== true) {
        return {
          success: false,
          findings: [],
          recommendations: [],
          error: data.error || data.message || `HTTP ${res.status}`,
        };
      }
      const read = (obj: any, key: string) => obj?.[key] ?? obj?.[key.charAt(0).toUpperCase() + key.slice(1)];
      const report = read(data, 'report') || {};
      const rawFindings = read(report, 'findings');
      const rawRecs = read(data, 'recommendations');
      const severityNames = ['Informativo', 'Baixo', 'Moderado', 'Alto', 'Critico'];
      const findings = (Array.isArray(rawFindings) ? rawFindings : []).map((f: any) => {
        const rawSev = read(f, 'severity');
        const sevStr = typeof rawSev === 'number' ? (severityNames[rawSev] || 'Informativo') : String(rawSev || 'Informativo');
        return {
          category: String(read(f, 'category') || 'Sistema'),
          title: String(read(f, 'title') || ''),
          severity: sevStr,
          evidence: String(read(f, 'evidence') || ''),
          probableCause: String(read(f, 'probableCause') || ''),
          recommendedAction: String(read(f, 'recommendedAction') || ''),
          requiresAdminForRepair: Boolean(read(f, 'requiresAdminForRepair')),
          repairCommandId: read(f, 'repairCommandId') ?? null,
        };
      });
      const recommendations = (Array.isArray(rawRecs) ? rawRecs : []).map((r: any) => ({
        recommendationId: String(read(r, 'recommendationId') || ''),
        title: String(read(r, 'title') || ''),
        problemIdentified: String(read(r, 'problemIdentified') || ''),
        evidenceCollected: String(read(r, 'evidenceCollected') || ''),
        expectedImpact: String(read(r, 'expectedImpact') || ''),
        riskLevel: String(read(r, 'riskLevel') || 'Seguro'),
        recommendedAction: String(read(r, 'recommendedAction') || ''),
        targetModule: String(read(r, 'targetModule') || ''),
      }));
      return {
        success: true,
        healthScore: Number(read(report, 'healthScore') ?? 0),
        executiveSummary: String(read(report, 'executiveSummary') || ''),
        isRunningAsAdministrator: Boolean(read(report, 'isRunningAsAdministrator')),
        findings,
        recommendations,
        detectedProfile: read(data, 'detectedProfile') ? String(read(data, 'detectedProfile')) : undefined,
        profileJustification: read(data, 'profileJustification') ? String(read(data, 'profileJustification')) : undefined,
      };
    } catch (err: any) {
      return {
        success: false,
        findings: [],
        recommendations: [],
        error: err?.message || 'Falha ao executar auditoria System Doctor no agente Windows.',
      };
    }
  }

  public async executeSystemRepair(
    repairCommandId: string,
    userConfirmed: boolean
  ): Promise<{
    success: boolean;
    commandExecuted?: string;
    requiresAdminElevation?: boolean;
    exitCode?: number;
    outputLog?: string;
    error?: string;
  }> {
    if (!this.agentStatus.isConnected) {
      return { success: false, error: 'AGENT_DISCONNECTED' };
    }

    try {
      const res = await this.fetchWithTimeout(
        `${LOCAL_AGENT_URL}/api/diagnostics/repair`,
        {
          method: 'POST',
          headers: this.getAuthHeaders(),
          body: JSON.stringify({ repairCommandId, userConfirmed }),
        }
      );
      const data = await res.json();
      return {
        success: res.ok && data.success === true,
        commandExecuted: data.commandExecuted,
        requiresAdminElevation: Boolean(data.requiresAdminElevation),
        exitCode: data.exitCode,
        outputLog: data.outputLog,
        error: data.error || (!data.success ? data.outputLog : undefined),
      };
    } catch (err: any) {
      return {
        success: false,
        error: err?.message || 'Falha ao executar ferramenta de reparo no agente Windows.',
      };
    }
  }

  public async startDesktopGoogleAuth(authBaseUrl?: string): Promise<{
    success: boolean;
    state?: string;
    launchUrl?: string;
    browserLaunched?: boolean;
    error?: string;
  }> {
    if (!this.agentStatus.isConnected) {
      const reconnected = await this.checkConnection();
      if (!reconnected) {
        return { success: false, error: 'AGENT_DISCONNECTED' };
      }
    }
    const preferredBaseUrl =
      authBaseUrl || 'https://ais-dev-rhttoc5nxfhhjlswhbk4ld-678459138200.us-east1.run.app';
    try {
      const res = await this.fetchWithTimeout(`${LOCAL_AGENT_URL}/api/auth/google/start`, {
        method: 'POST',
        headers: this.getAuthHeaders(),
        body: JSON.stringify({ authBaseUrl: preferredBaseUrl }),
      });
      const data = await res.json().catch(() => ({}));
      return {
        success: res.ok && data.success === true,
        state: data.state,
        launchUrl: data.launchUrl,
        browserLaunched: Boolean(data.browserLaunched),
        error: data.error || data.message,
      };
    } catch (err: any) {
      return {
        success: false,
        error: err?.message || 'Falha ao iniciar o login Google pelo navegador padrão.',
      };
    }
  }

  public async pollDesktopGoogleAuth(state: string): Promise<{
    status: 'pending' | 'completed' | 'expired';
    idToken?: string | null;
    accessToken?: string | null;
    email?: string | null;
    displayName?: string | null;
    photoURL?: string | null;
  }> {
    if (!state) {
      return { status: 'expired' };
    }
    try {
      const res = await this.fetchWithTimeout(
        `${LOCAL_AGENT_URL}/api/auth/google/poll?state=${encodeURIComponent(state)}`,
        { headers: this.getAuthHeaders() }
      );
      if (!res.ok) {
        if (res.status === 429 || res.status >= 500) {
          return { status: 'pending' };
        }
        return { status: 'expired' };
      }
      const data = await res.json();
      return {
        status: data.status === 'completed' ? 'completed' : data.status === 'pending' ? 'pending' : 'expired',
        idToken: data.idToken ?? null,
        accessToken: data.accessToken ?? null,
        email: data.email ?? null,
        displayName: data.displayName ?? null,
        photoURL: data.photoURL ?? null,
      };
    } catch {
      return { status: 'pending' };
    }
  }

  // ===== Kudu-Inspired Integrated Capabilities (Blocks A-I) =====

  private async getJson<T>(pathWithQuery: string): Promise<T | null> {
    if (!this.agentStatus.isConnected) return null;
    try {
      const res = await this.fetchWithTimeout(`${LOCAL_AGENT_URL}${pathWithQuery}`, {
        headers: this.getAuthHeaders(),
      });
      if (!res.ok) return null;
      return (await res.json()) as T;
    } catch {
      return null;
    }
  }

  private async postJson<T>(path: string, payload: Record<string, unknown>): Promise<{ ok: boolean; data: T | null; error?: string }> {
    if (!this.agentStatus.isConnected) {
      return { ok: false, data: null, error: 'Agente Windows desconectado.' };
    }
    try {
      const res = await this.fetchWithTimeout(`${LOCAL_AGENT_URL}${path}`, {
        method: 'POST',
        headers: this.getAuthHeaders(),
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => null);
      return {
        ok: res.ok && (data?.success !== false && data?.Success !== false),
        data: data as T | null,
        error: data?.message || data?.Message || data?.error || (!res.ok ? `HTTP ${res.status}` : undefined),
      };
    } catch (err: any) {
      return { ok: false, data: null, error: err?.message || 'Falha de comunicação com o agente Windows.' };
    }
  }

  public async scanExtendedCleanerCategories() {
    return this.getJson<{ success: boolean; categories: any[] }>('/api/cleaner/extended-scan');
  }

  public async previewCleanerCategory(categoryKey: string, limit = 150) {
    return this.getJson<{ success: boolean; categoryKey: string; files: any[] }>(
      `/api/cleaner/preview?category=${encodeURIComponent(categoryKey)}&limit=${limit}`
    );
  }

  public async purgeExtendedCleanerCategory(categoryKey: string, userConfirmed: boolean) {
    return this.postJson<{ success: boolean; receipt: any }>('/api/cleaner/purge-extended', { categoryKey, userConfirmed });
  }

  public async deleteSelectedCleanerFiles(filePaths: string[], userConfirmed: boolean) {
    return this.postJson<{ success: boolean; receipt: any }>('/api/cleaner/delete-selected', { filePaths, userConfirmed });
  }

  public async getCleanerExclusions() {
    return this.getJson<{ success: boolean; exclusions: string[] }>('/api/cleaner/exclusions');
  }

  public async updateCleanerExclusion(action: 'add' | 'remove', pattern: string) {
    return this.postJson<{ success: boolean; exclusions: string[]; error?: string }>('/api/cleaner/exclusions', { action, pattern });
  }

  public async getCleanupReceipts() {
    return this.getJson<{ success: boolean; receipts: any[] }>('/api/cleaner/receipts');
  }

  public async getDiskOverview() {
    return this.getJson<{ success: boolean; volumes: any[]; history: any[] }>('/api/disk/overview');
  }

  public async analyzeDiskSpace(rootPath?: string, largeMb = 100) {
    const query = rootPath ? `?path=${encodeURIComponent(rootPath)}&largeMb=${largeMb}` : `?largeMb=${largeMb}`;
    return this.getJson<{ success: boolean; report: any }>(`/api/disk/analyze${query}`);
  }

  public async findDuplicateFiles(rootPath?: string, minMb = 1) {
    const query = rootPath ? `?path=${encodeURIComponent(rootPath)}&minMb=${minMb}` : `?minMb=${minMb}`;
    return this.getJson<{ success: boolean; rootPath: string; groups: any[] }>(`/api/disk/duplicates${query}`);
  }

  public async deleteEmptyFolders(folderPaths: string[], userConfirmed: boolean) {
    return this.postJson<{ success: boolean; deletedCount: number; errors: string[] }>('/api/disk/delete-empty-folders', { folderPaths, userConfirmed });
  }

  public async queryDiskSmartHealth() {
    return this.getJson<{ success: boolean; disks: any[] }>('/api/disk/smart');
  }

  public async fetchTopProcesses(limit = 35) {
    return this.getJson<{ success: boolean; processes: any[]; sampledAtUtc: string }>(`/api/processes/monitor?limit=${limit}`);
  }

  public async terminateProcess(processId: number, processName: string, userConfirmed: boolean) {
    return this.postJson<{ success: boolean; message: string }>('/api/processes/terminate', { processId, processName, userConfirmed });
  }

  public async listStartupItems() {
    return this.getJson<{ success: boolean; items: any[] }>('/api/startup/list');
  }

  public async setStartupItemState(itemId: string, action: 'disable' | 'restore', userConfirmed: boolean) {
    return this.postJson<{ success: boolean; message: string }>(`/api/startup/${action}`, { itemId, userConfirmed });
  }

  public async inspectPrivacySettings() {
    return this.getJson<{ success: boolean; settings: any[] }>('/api/privacy/inspect');
  }

  public async mutatePrivacySetting(settingId: string, action: 'apply' | 'restore', userConfirmed: boolean) {
    return this.postJson<{ success: boolean; message: string }>(`/api/privacy/${action}`, { settingId, userConfirmed });
  }

  public async auditSecurityPosture() {
    return this.getJson<{ success: boolean; report: any }>('/api/security/posture');
  }

  public async getGameModeStatus() {
    return this.getJson<{ success: boolean; session: any; backgroundCandidates: any[] }>('/api/gamemode/status');
  }

  public async activateGameMode(gameTitle: string, switchPowerPlan: boolean, userConfirmed: boolean) {
    return this.postJson<{ success: boolean; session: any; message: string }>('/api/gamemode/activate', { gameTitle, switchPowerPlan, userConfirmed });
  }

  public async deactivateGameMode() {
    return this.postJson<{ success: boolean; session: any; message: string }>('/api/gamemode/deactivate', {});
  }

  public async listInstalledPrograms() {
    return this.getJson<{ success: boolean; programs: any[] }>('/api/software/installed');
  }

  public async checkWingetUpgrades() {
    return this.getJson<{ success: boolean; report: any }>('/api/software/upgrades');
  }

  public async upgradeWingetPackage(packageId: string, userConfirmed: boolean) {
    return this.postJson<{ success: boolean; message: string }>('/api/software/upgrade', { packageId, userConfirmed });
  }

  public async uninstallInstalledProgram(programId: string, userConfirmed: boolean) {
    return this.postJson<{ success: boolean; message: string }>('/api/software/uninstall', { programId, userConfirmed });
  }

  public async getUnifiedHistory() {
    return this.getJson<{ success: boolean; history: any[]; cleanupReceipts: any[] }>('/api/history/unified');
  }

  public async listScheduledTasks() {
    return this.getJson<{ success: boolean; tasks: any[] }>('/api/scheduler/tasks');
  }

  public async saveScheduledTask(task: {
    taskId?: string;
    name: string;
    taskType: string;
    frequency: string;
    timeOfDay: string;
    onlyWhenIdle: boolean;
    onlyOnAcPower: boolean;
    userConfirmed: boolean;
  }) {
    return this.postJson<{ success: boolean; task: any; message: string }>('/api/scheduler/save', task);
  }

  public async pauseScheduledTask(taskId: string, paused: boolean) {
    return this.postJson<{ success: boolean; task: any; message: string }>('/api/scheduler/pause', { taskId, paused });
  }

  public async deleteScheduledTask(taskId: string) {
    return this.postJson<{ success: boolean; message: string }>('/api/scheduler/delete', { taskId });
  }

  public async resolveGameCover(title: string, appId?: string): Promise<string> {
    const safeTitle = (title || '').trim();
    const safeAppId = (appId || '').trim();
    if (!safeTitle && !safeAppId) return '';

    const qs = `title=${encodeURIComponent(safeTitle)}${safeAppId ? `&appId=${encodeURIComponent(safeAppId)}` : ''}`;

    // 1. Try local Windows agent first if connected (reads local Steam librarycache or Steam storesearch)
    if (this.agentStatus.isConnected) {
      try {
        const localRes = await this.getJson<{ success: boolean; coverImageUrl?: string }>(
          `/api/games/cover?${qs}`
        );
        if (localRes?.success && localRes.coverImageUrl) {
          return localRes.coverImageUrl;
        }
      } catch {
        // fallback to cloud cover resolver
      }
    }

    // 2. Fallback to same-origin or cloud cover resolver
    const isVirtualDesktopHost =
      typeof window !== 'undefined' &&
      window.location.hostname.toLowerCase() === 'app.pccontrol.local';
    const cloudBase = 'https://ais-dev-rhttoc5nxfhhjlswhbk4ld-678459138200.us-east1.run.app';
    const candidateUrls = isVirtualDesktopHost
      ? [`${cloudBase}/api/games/cover?${qs}`]
      : [`/api/games/cover?${qs}`, `${cloudBase}/api/games/cover?${qs}`];

    for (const url of candidateUrls) {
      try {
        const res = await fetch(url);
        if (res.ok) {
          const data = await res.json();
          if (data?.success && data.coverImageUrl) {
            return String(data.coverImageUrl);
          }
        }
      } catch {
        // try next
      }
    }

    return '';
  }

  public async installThermalDriverPawnIo(): Promise<{
    success: boolean;
    pawnIoInstalled?: boolean;
    sensorsReopened?: boolean;
    cpuTemperatureAfter?: number | null;
    message?: string;
    error?: string;
  }> {
    if (!this.agentStatus.isConnected) {
      return { success: false, error: 'Agente Windows desconectado.' };
    }
    try {
      const res = await this.fetchWithTimeout(
        `${LOCAL_AGENT_URL}/api/hardware/install-pawnio`,
        {
          method: 'POST',
          headers: this.getAuthHeaders(),
          body: JSON.stringify({ userConfirmed: true }),
        },
        60000
      );
      const data = await res.json().catch(() => ({}));
      return {
        success: res.ok && Boolean(data.success),
        pawnIoInstalled: Boolean(data.pawnIoInstalled),
        sensorsReopened: Boolean(data.sensorsReopened),
        cpuTemperatureAfter: data.cpuTemperatureAfter ?? null,
        message: data.message,
        error: data.error || (!res.ok ? data.message || `HTTP ${res.status}` : undefined),
      };
    } catch (err: any) {
      return {
        success: false,
        error: err?.message || 'Falha ao comunicar com o Agente Windows para instalar o PawnIO.',
      };
    }
  }
}

export const nativeBridge = new NativeBridgeService();

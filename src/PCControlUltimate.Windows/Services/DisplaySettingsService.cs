using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Management;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32;

namespace PCControlUltimate.Windows.Services;

public record DisplayMonitorInfo(
    string DeviceName,
    string MonitorModel,
    string AdapterName,
    bool IsPrimary,
    int Width,
    int Height,
    int? RefreshRateHz,
    int BitsPerPel = 32,
    string Manufacturer = ""
);

public record PeripheralDeviceInfo(
    string Name,
    string Manufacturer,
    string Category,
    string ConnectionType,
    string Details,
    string DeviceId
);

public static class DisplaySettingsService
{
    private const int ENUM_CURRENT_SETTINGS = -1;
    private const int DISPLAY_DEVICE_ATTACHED_TO_DESKTOP = 0x00000001;
    private const int DISPLAY_DEVICE_PRIMARY_DEVICE = 0x00000004;

    private static readonly Dictionary<string, string> EdidVendorNames = new(StringComparer.OrdinalIgnoreCase)
    {
        ["GSM"] = "LG",
        ["LGD"] = "LG Display",
        ["SAM"] = "Samsung",
        ["SDC"] = "Samsung Display",
        ["DEL"] = "Dell",
        ["AOC"] = "AOC",
        ["ACR"] = "Acer",
        ["AUS"] = "ASUS",
        ["ACI"] = "ASUS",
        ["BNQ"] = "BenQ",
        ["MSI"] = "MSI",
        ["LEN"] = "Lenovo",
        ["HPN"] = "HP",
        ["HWP"] = "HP",
        ["BOE"] = "BOE",
        ["AUO"] = "AU Optronics",
        ["CMN"] = "Innolux",
        ["CMO"] = "Chi Mei",
        ["SHP"] = "Sharp",
        ["GBT"] = "Gigabyte",
        ["VSC"] = "ViewSonic",
        ["PHL"] = "Philips",
        ["NEC"] = "NEC",
        ["ENC"] = "EIZO",
        ["SNY"] = "Sony",
        ["APP"] = "Apple",
        ["IVM"] = "Iiyama",
        ["KTC"] = "KTC",
        ["HKC"] = "HKC",
        ["CSO"] = "CSOT",
        ["NCP"] = "Nissei"
    };

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct DISPLAY_DEVICEW
    {
        public int cb;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)]
        public string DeviceName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)]
        public string DeviceString;
        public int StateFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)]
        public string DeviceID;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)]
        public string DeviceKey;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct DEVMODEW
    {
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)]
        public string dmDeviceName;
        public short dmSpecVersion;
        public short dmDriverVersion;
        public short dmSize;
        public short dmDriverExtra;
        public int dmFields;

        public int dmPositionX;
        public int dmPositionY;
        public int dmDisplayOrientation;
        public int dmDisplayFixedOutput;

        public short dmColor;
        public short dmDuplex;
        public short dmYResolution;
        public short dmTTOption;
        public short dmCollate;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)]
        public string dmFormName;
        public short dmLogPixels;
        public int dmBitsPerPel;
        public int dmPelsWidth;
        public int dmPelsHeight;
        public int dmDisplayFlags;
        public int dmDisplayFrequency;
        public int dmICMMethod;
        public int dmICMIntent;
        public int dmMediaType;
        public int dmDitherType;
        public int dmReserved1;
        public int dmReserved2;
        public int dmPanningWidth;
        public int dmPanningHeight;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern bool EnumDisplaySettingsW(string? lpszDeviceName, int iModeNum, ref DEVMODEW lpDevMode);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern bool EnumDisplayDevicesW(string? lpDevice, uint iDevNum, ref DISPLAY_DEVICEW lpDisplayDevice, uint dwFlags);

    private sealed record EdidMonitorRecord(string InstanceName, string ManufacturerCode, string ManufacturerName, string FriendlyName, string ProductCode);

    private static List<EdidMonitorRecord> QueryWmiMonitorEdid()
    {
        var list = new List<EdidMonitorRecord>();
        if (!RuntimeInformation.IsOSPlatform(OSPlatform.Windows)) return list;

        try
        {
            using var searcher = new ManagementObjectSearcher(@"root\WMI", "SELECT InstanceName, ManufacturerName, UserFriendlyName, ProductCodeID FROM WmiMonitorID WHERE Active = True");
            using var collection = searcher.Get();
            foreach (ManagementBaseObject obj in collection)
            {
                string instance = obj["InstanceName"]?.ToString() ?? string.Empty;
                string mfgCode = DecodeUInt16Ascii(obj["ManufacturerName"]);
                string friendly = DecodeUInt16Ascii(obj["UserFriendlyName"]);
                string productCode = DecodeUInt16Ascii(obj["ProductCodeID"]);
                string mfgName = !string.IsNullOrWhiteSpace(mfgCode) && EdidVendorNames.TryGetValue(mfgCode, out var mapped)
                    ? mapped
                    : mfgCode;

                if (string.IsNullOrWhiteSpace(friendly) && !string.IsNullOrWhiteSpace(mfgName))
                {
                    friendly = string.IsNullOrWhiteSpace(productCode)
                        ? $"Painel {mfgName}"
                        : $"{mfgName} {productCode}";
                }
                else if (!string.IsNullOrWhiteSpace(friendly) &&
                         !string.IsNullOrWhiteSpace(mfgName) &&
                         !friendly.Contains(mfgName, StringComparison.OrdinalIgnoreCase))
                {
                    friendly = $"{mfgName} {friendly}";
                }

                list.Add(new EdidMonitorRecord(instance, mfgCode, mfgName, friendly.Trim(), productCode));
            }
        }
        catch { /* WmiMonitorID is optional on some VMs or locked policies */ }

        return list;
    }

    private static string DecodeUInt16Ascii(object? raw)
    {
        if (raw is not ushort[] arr) return string.Empty;
        var sb = new StringBuilder(arr.Length);
        foreach (ushort ch in arr)
        {
            if (ch == 0) break;
            if (ch >= 32 && ch <= 126) sb.Append((char)ch);
        }
        return sb.ToString().Trim();
    }

    private static List<DisplayMonitorInfo> EnumerateMonitorsInternal()
    {
        var monitors = new List<DisplayMonitorInfo>();
        if (!RuntimeInformation.IsOSPlatform(OSPlatform.Windows)) return monitors;

        var edidMonitors = QueryWmiMonitorEdid();
        var usedEdidIndices = new HashSet<int>();
        uint devIndex = 0;

        while (true)
        {
            var adapter = new DISPLAY_DEVICEW { cb = Marshal.SizeOf(typeof(DISPLAY_DEVICEW)) };
            if (!EnumDisplayDevicesW(null, devIndex, ref adapter, 0))
                break;

            devIndex++;
            if ((adapter.StateFlags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP) == 0)
                continue;

            bool isPrimary = (adapter.StateFlags & DISPLAY_DEVICE_PRIMARY_DEVICE) != 0;

            var monitorDevice = new DISPLAY_DEVICEW { cb = Marshal.SizeOf(typeof(DISPLAY_DEVICEW)) };
            string realMonitorName = "Monitor Conectado";
            string monitorHardwareId = string.Empty;
            string manufacturer = string.Empty;

            if (EnumDisplayDevicesW(adapter.DeviceName, 0, ref monitorDevice, 0))
            {
                monitorHardwareId = monitorDevice.DeviceID ?? string.Empty;
                if (!string.IsNullOrWhiteSpace(monitorDevice.DeviceString))
                {
                    realMonitorName = monitorDevice.DeviceString.Trim();
                }
            }

            // Enrich generic Windows names ("Generic PnP Monitor" / "Monitor Genérico PnP") with real EDID model
            int matchedEdidIdx = -1;
            for (int i = 0; i < edidMonitors.Count; i++)
            {
                if (usedEdidIndices.Contains(i)) continue;
                var edid = edidMonitors[i];
                if (!string.IsNullOrWhiteSpace(edid.ManufacturerCode) &&
                    monitorHardwareId.Contains(edid.ManufacturerCode, StringComparison.OrdinalIgnoreCase))
                {
                    matchedEdidIdx = i;
                    break;
                }
            }
            if (matchedEdidIdx < 0)
            {
                for (int i = 0; i < edidMonitors.Count; i++)
                {
                    if (!usedEdidIndices.Contains(i))
                    {
                        matchedEdidIdx = i;
                        break;
                    }
                }
            }

            if (matchedEdidIdx >= 0)
            {
                usedEdidIndices.Add(matchedEdidIdx);
                var edid = edidMonitors[matchedEdidIdx];
                manufacturer = edid.ManufacturerName;
                if (!string.IsNullOrWhiteSpace(edid.FriendlyName))
                {
                    realMonitorName = edid.FriendlyName;
                }
            }

            var devMode = new DEVMODEW { dmSize = (short)Marshal.SizeOf(typeof(DEVMODEW)) };
            if (EnumDisplaySettingsW(adapter.DeviceName, ENUM_CURRENT_SETTINGS, ref devMode))
            {
                int width = devMode.dmPelsWidth;
                int height = devMode.dmPelsHeight;
                int rawHz = devMode.dmDisplayFrequency;
                int bits = devMode.dmBitsPerPel > 0 ? devMode.dmBitsPerPel : 32;
                int? validHz = rawHz > 1 ? rawHz : null;

                if (width > 0 && height > 0)
                {
                    monitors.Add(new DisplayMonitorInfo(
                        DeviceName: adapter.DeviceName,
                        MonitorModel: realMonitorName,
                        AdapterName: adapter.DeviceString?.Trim() ?? "Adaptador de Vídeo",
                        IsPrimary: isPrimary,
                        Width: width,
                        Height: height,
                        RefreshRateHz: validHz,
                        BitsPerPel: bits,
                        Manufacturer: manufacturer
                    ));
                }
            }
        }

        return monitors;
    }

    public static object GetPrimaryDisplayInfo()
    {
        try
        {
            var monitors = EnumerateMonitorsInternal();
            if (monitors.Count > 0)
            {
                var primary = monitors.Find(m => m.IsPrimary) ?? monitors[0];
                return new
                {
                    available = true,
                    nativeRefreshRateHz = primary.RefreshRateHz,
                    monitorName = primary.MonitorModel,
                    manufacturer = primary.Manufacturer,
                    adapterName = primary.AdapterName,
                    width = primary.Width,
                    height = primary.Height,
                    bitsPerPel = primary.BitsPerPel,
                    resolution = $"{primary.Width} x {primary.Height}",
                    monitorsCount = monitors.Count,
                    monitors
                };
            }
        }
        catch { }

        return new
        {
            available = false,
            nativeRefreshRateHz = (int?)null,
            monitorName = "Não detectado",
            manufacturer = "",
            adapterName = "",
            width = 0,
            height = 0,
            bitsPerPel = 0,
            resolution = "Não detectado",
            monitorsCount = 0,
            monitors = Array.Empty<DisplayMonitorInfo>()
        };
    }

    [DllImport("user32.dll")]
    private static extern IntPtr GetKeyboardLayout(uint idThread);

    [DllImport("user32.dll")]
    private static extern int GetKeyboardType(int nTypeFlag);

    private static readonly Regex VidPidRegex = new(@"VID_([0-9A-F]{4})&PID_([0-9A-F]{4})", RegexOptions.IgnoreCase | RegexOptions.Compiled);

    private static readonly Dictionary<string, (string Brand, string Model, string Kind)> KnownUsbPeripherals = new(StringComparer.OrdinalIgnoreCase)
    {
        // Logitech Mice & Keyboards
        ["046D:C094"] = ("Logitech", "Logitech G PRO X SUPERLIGHT", "Mouse"),
        ["046D:C099"] = ("Logitech", "Logitech G PRO X SUPERLIGHT 2", "Mouse"),
        ["046D:C08B"] = ("Logitech", "Logitech G502 HERO", "Mouse"),
        ["046D:C092"] = ("Logitech", "Logitech G203 LIGHTSYNC", "Mouse"),
        ["046D:C084"] = ("Logitech", "Logitech G203 Prodigy", "Mouse"),
        ["046D:C083"] = ("Logitech", "Logitech G403 Prodigy", "Mouse"),
        ["046D:C08F"] = ("Logitech", "Logitech G403 HERO", "Mouse"),
        ["046D:C539"] = ("Logitech", "Logitech LIGHTSPEED Wireless Receiver", "Mouse"),
        ["046D:C547"] = ("Logitech", "Logitech LIGHTSPEED PRO Receiver", "Mouse"),
        ["046D:C52B"] = ("Logitech", "Logitech Unifying Receiver", "Both"),
        ["046D:C548"] = ("Logitech", "Logitech Logi Bolt Receiver", "Both"),
        ["046D:C339"] = ("Logitech", "Logitech G PRO Mechanical Keyboard (TKL)", "Keyboard"),
        ["046D:C33F"] = ("Logitech", "Logitech G815 / G915 Mechanical Keyboard", "Keyboard"),
        ["046D:C33C"] = ("Logitech", "Logitech G513 / G512 Mechanical Keyboard", "Keyboard"),
        ["046D:C336"] = ("Logitech", "Logitech G213 Prodigy Keyboard", "Keyboard"),
        ["046D:C342"] = ("Logitech", "Logitech G413 SE Mechanical Keyboard", "Keyboard"),
        // Razer Mice & Keyboards
        ["1532:0084"] = ("Razer", "Razer DeathAdder V2", "Mouse"),
        ["1532:0098"] = ("Razer", "Razer DeathAdder Essential", "Mouse"),
        ["1532:00B6"] = ("Razer", "Razer DeathAdder V3", "Mouse"),
        ["1532:00B2"] = ("Razer", "Razer DeathAdder V3 Pro", "Mouse"),
        ["1532:008A"] = ("Razer", "Razer Viper Mini", "Mouse"),
        ["1532:00A5"] = ("Razer", "Razer Viper V2 Pro", "Mouse"),
        ["1532:00C0"] = ("Razer", "Razer Viper V3 Pro", "Mouse"),
        ["1532:0099"] = ("Razer", "Razer Basilisk V3", "Mouse"),
        ["1532:0257"] = ("Razer", "Razer Huntsman Mini (60%)", "Keyboard"),
        ["1532:0243"] = ("Razer", "Razer Huntsman Tournament Edition (TKL)", "Keyboard"),
        ["1532:026C"] = ("Razer", "Razer Huntsman V2", "Keyboard"),
        ["1532:024E"] = ("Razer", "Razer BlackWidow V3", "Keyboard"),
        ["1532:0258"] = ("Razer", "Razer BlackWidow V3 Tenkeyless (TKL)", "Keyboard"),
        ["1532:0287"] = ("Razer", "Razer BlackWidow V4", "Keyboard"),
        // HyperX
        ["0951:16E5"] = ("HyperX", "HyperX Alloy Origins", "Keyboard"),
        ["0951:16E6"] = ("HyperX", "HyperX Alloy Origins Core (TKL)", "Keyboard"),
        ["03F0:038F"] = ("HyperX", "HyperX Alloy Origins 60 (60%)", "Keyboard"),
        ["0951:16D7"] = ("HyperX", "HyperX Pulsefire Surge", "Mouse"),
        ["0951:1727"] = ("HyperX", "HyperX Pulsefire Haste", "Mouse"),
        ["03F0:0F8F"] = ("HyperX", "HyperX Pulsefire Haste 2", "Mouse"),
        // Corsair
        ["1B1C:1B4F"] = ("Corsair", "Corsair K68 / K70 RGB MK.2", "Keyboard"),
        ["1B1C:1B8B"] = ("Corsair", "Corsair K65 RGB MINI (60%)", "Keyboard"),
        ["1B1C:1B5E"] = ("Corsair", "Corsair Harpoon RGB PRO", "Mouse"),
        ["1B1C:1B93"] = ("Corsair", "Corsair Katar PRO", "Mouse"),
        // SteelSeries
        ["1038:1612"] = ("SteelSeries", "SteelSeries Apex Pro", "Keyboard"),
        ["1038:1614"] = ("SteelSeries", "SteelSeries Apex Pro TKL", "Keyboard"),
        ["1038:1830"] = ("SteelSeries", "SteelSeries Rival 3", "Mouse"),
        ["1038:1836"] = ("SteelSeries", "SteelSeries Aerox 3", "Mouse"),
        // Redragon / Popular BR Gaming
        ["258A:0016"] = ("Redragon", "Redragon Kumara K552 (TKL)", "Keyboard"),
        ["258A:002A"] = ("Redragon", "Redragon Fizz K617 (60%)", "Keyboard"),
        ["258A:0049"] = ("Redragon", "Redragon Draconic K530 (60%)", "Keyboard"),
        ["04D9:FC30"] = ("Redragon", "Redragon Cobra M711", "Mouse"),
        ["04D9:FC4D"] = ("Redragon", "Redragon Storm M808", "Mouse"),
        ["3554:F58E"] = ("Attack Shark", "Attack Shark X3 Wireless", "Mouse"),
        ["3554:F58A"] = ("Attack Shark", "Attack Shark R1 Wireless", "Mouse"),
        ["258A:010C"] = ("Aula", "AULA F75 Mechanical (75%)", "Keyboard"),
        ["31E3:1310"] = ("Wooting", "Wooting 60HE (60%)", "Keyboard"),
    };

    public record CompanionSoftwareEntry(string Name, string Brand, bool IsRunning);

    public static object GetConnectedPeripherals()
    {
        var keyboards = new List<PeripheralDeviceInfo>();
        var mice = new List<PeripheralDeviceInfo>();
        var monitors = EnumerateMonitorsInternal();
        var companionSoftware = DetectPeripheralCompanionSoftware();

        if (!RuntimeInformation.IsOSPlatform(OSPlatform.Windows))
        {
            return new
            {
                available = false,
                keyboards,
                mice,
                monitors,
                companionSoftware,
                keyboardLayout = new
                {
                    layoutStandard = "ABNT2",
                    suggestedSize = "100%",
                    hasNumpadLikely = true,
                    languageLabel = "Português (ABNT2)"
                }
            };
        }

        // Build lookup map of USB parent device FriendlyName / DeviceDesc indexed by "VID:PID"
        var usbParentNames = BuildUsbVidPidRegistryLookup();

        // 1. Keyboards via Win32_Keyboard + USB parent VID/PID enrichment
        try
        {
            var seenKbIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            using var kbSearcher = new ManagementObjectSearcher("SELECT Name, Description, DeviceID, Layout, NumberOfFunctionKeys FROM Win32_Keyboard");
            foreach (ManagementBaseObject obj in kbSearcher.Get())
            {
                string id = obj["DeviceID"]?.ToString() ?? string.Empty;
                if (!string.IsNullOrWhiteSpace(id) && !seenKbIds.Add(id)) continue;

                string desc = obj["Description"]?.ToString()?.Trim() ?? string.Empty;
                string rawName = obj["Name"]?.ToString()?.Trim() ?? desc;
                if (string.IsNullOrWhiteSpace(rawName)) rawName = "Teclado HID";

                var (resolvedName, resolvedBrand, vidPidTag) = ResolveBetterPeripheralIdentity(rawName, id, "Keyboard", usbParentNames, companionSoftware);

                string conn = InferConnectionType(id);
                string fnKeys = obj["NumberOfFunctionKeys"]?.ToString() ?? "";
                var detailParts = new List<string> { conn };
                if (!string.IsNullOrWhiteSpace(fnKeys) && fnKeys != "0") detailParts.Add($"{fnKeys} teclas F");
                if (!string.IsNullOrWhiteSpace(vidPidTag)) detailParts.Add(vidPidTag);

                keyboards.Add(new PeripheralDeviceInfo(
                    Name: resolvedName,
                    Manufacturer: resolvedBrand,
                    Category: "Teclado",
                    ConnectionType: conn,
                    Details: string.Join(" · ", detailParts),
                    DeviceId: id
                ));
            }
        }
        catch { }

        // Enrich with descriptive USB/HID/Bluetooth PnP Keyboard names
        try
        {
            using var pnpKb = new ManagementObjectSearcher("SELECT Name, Manufacturer, PNPDeviceID FROM Win32_PnPEntity WHERE Status = 'OK' AND (PNPClass = 'Keyboard' OR Name LIKE '%Keyboard%' OR Name LIKE '%Teclado%')");
            foreach (ManagementBaseObject obj in pnpKb.Get())
            {
                string rawName = obj["Name"]?.ToString()?.Trim() ?? string.Empty;
                string mfg = obj["Manufacturer"]?.ToString()?.Trim() ?? string.Empty;
                string id = obj["PNPDeviceID"]?.ToString() ?? string.Empty;
                if (string.IsNullOrWhiteSpace(rawName)) continue;

                var (resolvedName, resolvedBrand, vidPidTag) = ResolveBetterPeripheralIdentity(rawName, id, "Keyboard", usbParentNames, companionSoftware);
                if (IsGenericHidNoise(resolvedName)) continue;

                bool exists = keyboards.Any(k => string.Equals(k.Name, resolvedName, StringComparison.OrdinalIgnoreCase) || (!string.IsNullOrWhiteSpace(id) && string.Equals(k.DeviceId, id, StringComparison.OrdinalIgnoreCase)));
                if (exists) continue;

                string brand = !IsGenericVendor(resolvedBrand) ? resolvedBrand : (!IsGenericVendor(mfg) ? mfg : InferBrandFromText($"{resolvedName} {id}"));
                string conn = InferConnectionType(id);
                string details = string.IsNullOrWhiteSpace(vidPidTag) ? conn : $"{conn} · {vidPidTag}";
                keyboards.Insert(0, new PeripheralDeviceInfo(resolvedName, brand, "Teclado", conn, details, id));
            }
        }
        catch { }

        // 2. Mice / Pointing Devices via Win32_PointingDevice + USB parent VID/PID enrichment
        try
        {
            var seenMouseIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            using var mSearcher = new ManagementObjectSearcher("SELECT Name, Description, Manufacturer, DeviceID, NumberOfButtons, HardwareType FROM Win32_PointingDevice");
            foreach (ManagementBaseObject obj in mSearcher.Get())
            {
                string id = obj["DeviceID"]?.ToString() ?? string.Empty;
                if (!string.IsNullOrWhiteSpace(id) && !seenMouseIds.Add(id)) continue;

                string rawName = obj["Name"]?.ToString()?.Trim() ?? obj["Description"]?.ToString()?.Trim() ?? "Mouse HID";
                string mfg = obj["Manufacturer"]?.ToString()?.Trim() ?? string.Empty;
                string buttons = obj["NumberOfButtons"]?.ToString() ?? "";

                var (resolvedName, resolvedBrand, vidPidTag) = ResolveBetterPeripheralIdentity(rawName, id, "Mouse", usbParentNames, companionSoftware);
                string brand = !IsGenericVendor(resolvedBrand) ? resolvedBrand : (!IsGenericVendor(mfg) ? mfg : InferBrandFromText($"{resolvedName} {id}"));

                string conn = InferConnectionType(id);
                var detailParts = new List<string> { conn };
                if (!string.IsNullOrWhiteSpace(buttons) && buttons != "0") detailParts.Add($"{buttons} botões");
                if (!string.IsNullOrWhiteSpace(vidPidTag)) detailParts.Add(vidPidTag);

                mice.Add(new PeripheralDeviceInfo(resolvedName, brand, "Mouse", conn, string.Join(" · ", detailParts), id));
            }
        }
        catch { }

        try
        {
            using var pnpMouse = new ManagementObjectSearcher("SELECT Name, Manufacturer, PNPDeviceID FROM Win32_PnPEntity WHERE Status = 'OK' AND (PNPClass = 'Mouse' OR Name LIKE '%Mouse%' OR Name LIKE '%Touchpad%')");
            foreach (ManagementBaseObject obj in pnpMouse.Get())
            {
                string rawName = obj["Name"]?.ToString()?.Trim() ?? string.Empty;
                string mfg = obj["Manufacturer"]?.ToString()?.Trim() ?? string.Empty;
                string id = obj["PNPDeviceID"]?.ToString() ?? string.Empty;
                if (string.IsNullOrWhiteSpace(rawName)) continue;

                var (resolvedName, resolvedBrand, vidPidTag) = ResolveBetterPeripheralIdentity(rawName, id, "Mouse", usbParentNames, companionSoftware);
                if (IsGenericHidNoise(resolvedName)) continue;

                bool exists = mice.Any(m => string.Equals(m.Name, resolvedName, StringComparison.OrdinalIgnoreCase) || (!string.IsNullOrWhiteSpace(id) && string.Equals(m.DeviceId, id, StringComparison.OrdinalIgnoreCase)));
                if (exists) continue;

                string brand = !IsGenericVendor(resolvedBrand) ? resolvedBrand : (!IsGenericVendor(mfg) ? mfg : InferBrandFromText($"{resolvedName} {id}"));
                string conn = InferConnectionType(id);
                string details = string.IsNullOrWhiteSpace(vidPidTag) ? conn : $"{conn} · {vidPidTag}";
                mice.Insert(0, new PeripheralDeviceInfo(resolvedName, brand, "Mouse", conn, details, id));
            }
        }
        catch { }

        // Deduplicate by resolved Name & prioritize specific named devices over generic HID rows
        keyboards = keyboards
            .GroupBy(k => k.Name, StringComparer.OrdinalIgnoreCase)
            .Select(g => g.OrderByDescending(x => x.Details.Length).First())
            .OrderByDescending(k => !IsGenericHidNoise(k.Name))
            .ThenBy(k => k.Name, StringComparer.OrdinalIgnoreCase)
            .Take(6)
            .ToList();

        mice = mice
            .GroupBy(m => m.Name, StringComparer.OrdinalIgnoreCase)
            .Select(g => g.OrderByDescending(x => x.Details.Length).First())
            .OrderByDescending(m => !IsGenericHidNoise(m.Name))
            .ThenBy(m => m.Name, StringComparer.OrdinalIgnoreCase)
            .Take(6)
            .ToList();

        // Detect active Windows keyboard layout (ABNT2 vs ANSI) and infer form factor
        var keyboardLayout = DetectKeyboardLayoutAndFormFactor(keyboards);

        return new
        {
            available = keyboards.Count > 0 || mice.Count > 0 || monitors.Count > 0,
            keyboards,
            mice,
            monitors,
            companionSoftware,
            keyboardLayout
        };
    }

    private static Dictionary<string, string> BuildUsbVidPidRegistryLookup()
    {
        var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (!OperatingSystem.IsWindows()) return map;

        try
        {
            using var usbRoot = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Enum\USB", false);
            if (usbRoot == null) return map;

            foreach (string subName in usbRoot.GetSubKeyNames())
            {
                var match = VidPidRegex.Match(subName);
                if (!match.Success) continue;
                string key = $"{match.Groups[1].Value.ToUpperInvariant()}:{match.Groups[2].Value.ToUpperInvariant()}";

                using var devKey = usbRoot.OpenSubKey(subName, false);
                if (devKey == null) continue;

                foreach (string instanceName in devKey.GetSubKeyNames())
                {
                    using var instKey = devKey.OpenSubKey(instanceName, false);
                    if (instKey == null) continue;

                    string? friendly = instKey.GetValue("FriendlyName")?.ToString()?.Trim();
                    string? desc = CleanRegistryDeviceDesc(instKey.GetValue("DeviceDesc")?.ToString());
                    string candidate = !string.IsNullOrWhiteSpace(friendly) ? friendly : (desc ?? "");

                    if (!string.IsNullOrWhiteSpace(candidate) && !IsGenericUsbCompositeNoise(candidate))
                    {
                        if (!map.TryGetValue(key, out var existing) || candidate.Length > existing.Length)
                        {
                            map[key] = candidate;
                        }
                    }
                }
            }
        }
        catch { }

        return map;
    }

    private static string? CleanRegistryDeviceDesc(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;
        int semi = raw.LastIndexOf(';');
        string cleaned = semi >= 0 && semi + 1 < raw.Length ? raw[(semi + 1)..] : raw;
        return cleaned.Trim();
    }

    private static bool IsGenericUsbCompositeNoise(string name)
    {
        return name.Contains("USB Composite Device", StringComparison.OrdinalIgnoreCase) ||
               name.Contains("Dispositivo de Entrada USB", StringComparison.OrdinalIgnoreCase) ||
               name.Contains("USB Input Device", StringComparison.OrdinalIgnoreCase) ||
               name.Contains("Generic USB Hub", StringComparison.OrdinalIgnoreCase) ||
               name.Contains("Dispositivo Composto USB", StringComparison.OrdinalIgnoreCase) ||
               IsGenericHidNoise(name);
    }

    private static (string Name, string Brand, string VidPidTag) ResolveBetterPeripheralIdentity(
        string rawName,
        string deviceId,
        string kind,
        Dictionary<string, string> usbParentNames,
        List<CompanionSoftwareEntry> companionSoftware)
    {
        string vidPidTag = "";
        string? knownModel = null;
        string? knownBrand = null;

        var match = VidPidRegex.Match(deviceId ?? "");
        if (match.Success)
        {
            string vid = match.Groups[1].Value.ToUpperInvariant();
            string pid = match.Groups[2].Value.ToUpperInvariant();
            string key = $"{vid}:{pid}";
            vidPidTag = $"USB {vid}:{pid}";

            if (KnownUsbPeripherals.TryGetValue(key, out var known) &&
                (known.Kind.Equals(kind, StringComparison.OrdinalIgnoreCase) || known.Kind.Equals("Both", StringComparison.OrdinalIgnoreCase)))
            {
                knownModel = known.Model;
                knownBrand = known.Brand;
            }
            else if (usbParentNames.TryGetValue(key, out var parentName) && !string.IsNullOrWhiteSpace(parentName))
            {
                knownModel = parentName;
                knownBrand = InferBrandFromText($"{parentName} VID_{vid}");
            }
        }

        string brand = !string.IsNullOrWhiteSpace(knownBrand) ? knownBrand : InferBrandFromText($"{rawName} {deviceId}");
        string name = !string.IsNullOrWhiteSpace(knownModel)
            ? knownModel
            : (!IsGenericHidNoise(rawName) ? rawName : rawName);

        // If Windows still only reported generic HID, enrich with brand from VID or installed companion software
        if (IsGenericHidNoise(name))
        {
            if (!IsGenericVendor(brand) && !brand.Equals("Dispositivo HID", StringComparison.OrdinalIgnoreCase) && !brand.Equals("Padrão Windows", StringComparison.OrdinalIgnoreCase))
            {
                name = kind == "Keyboard" ? $"Teclado {brand} (HID)" : $"Mouse {brand} (HID)";
            }
            else if (companionSoftware.Count > 0)
            {
                var sw = companionSoftware.FirstOrDefault(s => s.IsRunning) ?? companionSoftware[0];
                brand = sw.Brand;
                name = kind == "Keyboard"
                    ? $"Teclado {sw.Brand} (detectado via {sw.Name})"
                    : $"Mouse {sw.Brand} (detectado via {sw.Name})";
            }
        }

        return (name, brand, vidPidTag);
    }

    private static List<CompanionSoftwareEntry> DetectPeripheralCompanionSoftware()
    {
        var found = new List<CompanionSoftwareEntry>();
        if (!OperatingSystem.IsWindows()) return found;

        var catalog = new (string Name, string Brand, string[] ProcessNames, string[] FolderHints)[]
        {
            ("Logitech G HUB", "Logitech", new[] { "lghub", "lghub_agent" }, new[] { @"Program Files\LGHUB" }),
            ("Logitech Options+", "Logitech", new[] { "logioptionsplus_agent", "logioptionsplus" }, new[] { @"Program Files\LogiOptionsPlus" }),
            ("Razer Synapse", "Razer", new[] { "Razer Synapse 3", "RazerAppEngine", "RazerCentralService" }, new[] { @"Program Files (x86)\Razer\Synapse3", @"Program Files\Razer\RazerAppEngine" }),
            ("Corsair iCUE", "Corsair", new[] { "iCUE" }, new[] { @"Program Files\Corsair\Corsair iCUE5 Software", @"Program Files\Corsair\CORSAIR iCUE 4 Software" }),
            ("HyperX NGENUITY", "HyperX", new[] { "NGENUITY2Helper", "NGENUITY2" }, new[] { @"Program Files\HyperX" }),
            ("SteelSeries GG", "SteelSeries", new[] { "SteelSeriesGG", "SteelSeriesEngine3" }, new[] { @"Program Files\SteelSeries\GG" }),
            ("Redragon Software", "Redragon", new[] { "Redragon", "GamingMouse", "GamingKeyboard" }, new[] { @"Program Files (x86)\Redragon", @"Program Files\Redragon" }),
            ("Glorious Core", "Glorious", new[] { "Glorious Core", "GloriousCore" }, new[] { @"Program Files\Glorious Core" }),
            ("ASUS Armoury Crate", "ASUS", new[] { "ArmouryCrate", "ArmouryCrate.UserSessionHelper" }, new[] { @"Program Files\ASUS\ARMOURY CRATE" }),
            ("Wootility", "Wooting", new[] { "Wootility" }, new[] { @"Program Files\Wootility" }),
            ("Akko / MonsGeek Cloud Driver", "Akko", new[] { "Akko Cloud Driver", "MonsGeek" }, new[] { @"Program Files (x86)\Akko Cloud Driver" }),
            ("Attack Shark / AULA Driver", "Attack Shark / AULA", new[] { "AttackShark", "AULA", "F75" }, new[] { @"Program Files (x86)\AULA", @"Program Files (x86)\ATTACK SHARK" }),
        };

        var runningProcesses = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        try
        {
            foreach (var p in Process.GetProcesses())
            {
                try { runningProcesses.Add(p.ProcessName); } catch { }
            }
        }
        catch { }

        var installedDisplayNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        try
        {
            string[] uninstallRoots =
            {
                @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
                @"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"
            };
            foreach (var hive in new[] { Registry.LocalMachine, Registry.CurrentUser })
            {
                foreach (var root in uninstallRoots)
                {
                    using var key = hive.OpenSubKey(root, false);
                    if (key == null) continue;
                    foreach (var sub in key.GetSubKeyNames())
                    {
                        using var appKey = key.OpenSubKey(sub, false);
                        string? dn = appKey?.GetValue("DisplayName")?.ToString();
                        if (!string.IsNullOrWhiteSpace(dn)) installedDisplayNames.Add(dn);
                    }
                }
            }
        }
        catch { }

        string sysDrive = Environment.GetEnvironmentVariable("SystemDrive") ?? "C:";
        foreach (var entry in catalog)
        {
            bool isRunning = entry.ProcessNames.Any(pn => runningProcesses.Contains(pn));
            bool folderExists = entry.FolderHints.Any(fh => Directory.Exists(Path.Combine(sysDrive + "\\", fh)));
            bool inUninstall = installedDisplayNames.Any(dn =>
                dn.Contains(entry.Name, StringComparison.OrdinalIgnoreCase) ||
                (entry.Brand.Length >= 5 && dn.Contains(entry.Brand, StringComparison.OrdinalIgnoreCase) &&
                 (dn.Contains("Hub", StringComparison.OrdinalIgnoreCase) ||
                  dn.Contains("Synapse", StringComparison.OrdinalIgnoreCase) ||
                  dn.Contains("iCUE", StringComparison.OrdinalIgnoreCase) ||
                  dn.Contains("NGENUITY", StringComparison.OrdinalIgnoreCase) ||
                  dn.Contains("Software", StringComparison.OrdinalIgnoreCase) ||
                  dn.Contains("Driver", StringComparison.OrdinalIgnoreCase) ||
                  dn.Contains("Gaming", StringComparison.OrdinalIgnoreCase))));

            if (isRunning || folderExists || inUninstall)
            {
                found.Add(new CompanionSoftwareEntry(entry.Name, entry.Brand, isRunning));
            }
        }

        return found;
    }

    private static object DetectKeyboardLayoutAndFormFactor(List<PeripheralDeviceInfo> keyboards)
    {
        string layoutStandard = "ABNT2";
        string languageLabel = "Português Brasil (ABNT2)";
        try
        {
            IntPtr hkl = GetKeyboardLayout(0);
            int langId = (int)((long)hkl & 0xFFFF);
            if (langId == 0x0416)
            {
                layoutStandard = "ABNT2";
                languageLabel = "Português Brasil (ABNT2)";
            }
            else if (langId == 0x0409)
            {
                layoutStandard = "ANSI";
                languageLabel = "Inglês Internacional (ANSI US)";
            }
            else
            {
                var culture = System.Globalization.CultureInfo.CurrentUICulture;
                if (culture.Name.StartsWith("pt", StringComparison.OrdinalIgnoreCase))
                {
                    layoutStandard = "ABNT2";
                    languageLabel = "Português Brasil (ABNT2)";
                }
                else
                {
                    layoutStandard = "ANSI";
                    languageLabel = $"{culture.DisplayName} (ANSI)";
                }
            }
        }
        catch { }

        string combinedNames = string.Join(" ", keyboards.Select(k => k.Name)).ToUpperInvariant();
        string suggestedSize = "100%";
        bool hasNumpadLikely = true;

        if (combinedNames.Contains("60%") || combinedNames.Contains("MINI") || combinedNames.Contains("K617") || combinedNames.Contains("K530") || combinedNames.Contains("60HE"))
        {
            suggestedSize = "60%";
            hasNumpadLikely = false;
        }
        else if (combinedNames.Contains("75%") || combinedNames.Contains("F75") || combinedNames.Contains("K75"))
        {
            suggestedSize = "75%";
            hasNumpadLikely = false;
        }
        else if (combinedNames.Contains("TKL") || combinedNames.Contains("TENKEYLESS") || combinedNames.Contains("K552") || combinedNames.Contains("KUMARA") || combinedNames.Contains("ORIGINS CORE"))
        {
            suggestedSize = "TKL";
            hasNumpadLikely = false;
        }

        int fnKeysCount = 12;
        try
        {
            int reported = GetKeyboardType(2);
            if (reported > 0 && reported <= 24) fnKeysCount = reported;
        }
        catch { }

        return new
        {
            layoutStandard,
            suggestedSize,
            hasNumpadLikely,
            languageLabel,
            functionKeysCount = fnKeysCount
        };
    }

    private static bool IsGenericHidNoise(string name)
    {
        return name.Equals("HID Keyboard Device", StringComparison.OrdinalIgnoreCase) ||
               name.Equals("Dispositivo de Teclado HID", StringComparison.OrdinalIgnoreCase) ||
               name.Equals("HID-compliant mouse", StringComparison.OrdinalIgnoreCase) ||
               name.Equals("Mouse compatível com HID", StringComparison.OrdinalIgnoreCase) ||
               name.Contains("Standard PS/2", StringComparison.OrdinalIgnoreCase) ||
               name.Contains("Teclado Padrão PS/2", StringComparison.OrdinalIgnoreCase);
    }

    private static bool IsGenericVendor(string vendor)
    {
        if (string.IsNullOrWhiteSpace(vendor)) return true;
        return vendor.Contains("Microsoft", StringComparison.OrdinalIgnoreCase) ||
               vendor.Contains("Standard", StringComparison.OrdinalIgnoreCase) ||
               vendor.Contains("Padrão", StringComparison.OrdinalIgnoreCase) ||
               vendor.Contains("Generic", StringComparison.OrdinalIgnoreCase);
    }

    private static string InferConnectionType(string deviceId)
    {
        if (string.IsNullOrWhiteSpace(deviceId)) return "HID";
        string upper = deviceId.ToUpperInvariant();
        if (upper.Contains("BTHENUM") || upper.Contains("BTHLE")) return "Bluetooth";
        if (upper.Contains("USB") || upper.Contains("VID_")) return "USB";
        if (upper.Contains("ACPI") || upper.Contains("PS2") || upper.Contains("I8042")) return "Integrado / PS/2";
        if (upper.Contains("I2C") || upper.Contains("ELAN") || upper.Contains("SYN")) return "I2C / Touchpad";
        return "HID";
    }

    private static string InferBrandFromText(string text)
    {
        if (string.IsNullOrWhiteSpace(text)) return "Padrão Windows";
        string upper = text.ToUpperInvariant();
        if (upper.Contains("VID_046D") || upper.Contains("LOGITECH")) return "Logitech";
        if (upper.Contains("VID_1532") || upper.Contains("RAZER")) return "Razer";
        if (upper.Contains("VID_1B1C") || upper.Contains("CORSAIR")) return "Corsair";
        if (upper.Contains("VID_0951") || upper.Contains("VID_03F0") || upper.Contains("HYPERX")) return "HyperX";
        if (upper.Contains("VID_1038") || upper.Contains("STEELSERIES")) return "SteelSeries";
        if (upper.Contains("VID_258A") || upper.Contains("REDRAGON")) return "Redragon";
        if (upper.Contains("VID_3554") || upper.Contains("ATTACK SHARK")) return "Attack Shark";
        if (upper.Contains("VID_31E3") || upper.Contains("WOOTING")) return "Wooting";
        if (upper.Contains("VID_04F3") || upper.Contains("ELAN")) return "ELAN";
        if (upper.Contains("VID_06CB") || upper.Contains("SYNAPTICS")) return "Synaptics";
        if (upper.Contains("VID_045E") || upper.Contains("MICROSOFT")) return "Microsoft";
        if (upper.Contains("VID_413C") || upper.Contains("DELL")) return "Dell";
        if (upper.Contains("VID_17EF") || upper.Contains("LENOVO")) return "Lenovo";
        if (upper.Contains("VID_0B05") || upper.Contains("ASUS")) return "ASUS";
        if (upper.Contains("VID_1044") || upper.Contains("GIGABYTE")) return "Gigabyte";
        if (upper.Contains("VID_0C45") || upper.Contains("MICRODIA")) return "USB Gaming HID";
        if (upper.Contains("VID_320F") || upper.Contains("AKKO")) return "Akko";
        if (upper.Contains("VID_3434") || upper.Contains("KEYCHRON")) return "Keychron";
        if (upper.Contains("VID_24AE") || upper.Contains("RAPOO")) return "Rapoo";
        if (upper.Contains("VID_04D9") || upper.Contains("HOLTEK")) return "Redragon / Gaming HID";
        if (upper.Contains("ACPI")) return "Integrado (Notebook)";
        return "Dispositivo HID";
    }
}
using System;
using System.Collections.Generic;
using System.Linq;
using System.Management;
using System.Runtime.InteropServices;
using System.Text;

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

    public static object GetConnectedPeripherals()
    {
        var keyboards = new List<PeripheralDeviceInfo>();
        var mice = new List<PeripheralDeviceInfo>();
        var monitors = EnumerateMonitorsInternal();

        if (!RuntimeInformation.IsOSPlatform(OSPlatform.Windows))
        {
            return new
            {
                available = false,
                keyboards,
                mice,
                monitors
            };
        }

        // 1. Keyboards via Win32_Keyboard + HID/PnP enrichment (works without Administrator privileges)
        try
        {
            var seenKbIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            using var kbSearcher = new ManagementObjectSearcher("SELECT Name, Description, DeviceID, Layout, NumberOfFunctionKeys FROM Win32_Keyboard");
            foreach (ManagementBaseObject obj in kbSearcher.Get())
            {
                string id = obj["DeviceID"]?.ToString() ?? string.Empty;
                if (!string.IsNullOrWhiteSpace(id) && !seenKbIds.Add(id)) continue;

                string desc = obj["Description"]?.ToString()?.Trim() ?? string.Empty;
                string name = obj["Name"]?.ToString()?.Trim() ?? desc;
                if (string.IsNullOrWhiteSpace(name)) name = "Teclado HID";

                string conn = InferConnectionType(id);
                string fnKeys = obj["NumberOfFunctionKeys"]?.ToString() ?? "";
                string details = !string.IsNullOrWhiteSpace(fnKeys) ? $"{conn} · {fnKeys} teclas de função" : conn;

                keyboards.Add(new PeripheralDeviceInfo(
                    Name: name,
                    Manufacturer: InferBrandFromText($"{name} {desc} {id}"),
                    Category: "Teclado",
                    ConnectionType: conn,
                    Details: details,
                    DeviceId: id
                ));
            }
        }
        catch { }

        // Enrich with descriptive USB/Bluetooth PnP Keyboard names (often carries brand like Razer/Logitech/Redragon/HyperX)
        try
        {
            using var pnpKb = new ManagementObjectSearcher("SELECT Name, Manufacturer, PNPDeviceID FROM Win32_PnPEntity WHERE Status = 'OK' AND (PNPClass = 'Keyboard' OR Name LIKE '%Keyboard%' OR Name LIKE '%Teclado%')");
            foreach (ManagementBaseObject obj in pnpKb.Get())
            {
                string name = obj["Name"]?.ToString()?.Trim() ?? string.Empty;
                string mfg = obj["Manufacturer"]?.ToString()?.Trim() ?? string.Empty;
                string id = obj["PNPDeviceID"]?.ToString() ?? string.Empty;
                if (string.IsNullOrWhiteSpace(name) || IsGenericHidNoise(name)) continue;

                bool exists = keyboards.Any(k => string.Equals(k.Name, name, StringComparison.OrdinalIgnoreCase) || (!string.IsNullOrWhiteSpace(id) && string.Equals(k.DeviceId, id, StringComparison.OrdinalIgnoreCase)));
                if (exists) continue;

                string brand = !IsGenericVendor(mfg) ? mfg : InferBrandFromText($"{name} {id}");
                string conn = InferConnectionType(id);
                keyboards.Insert(0, new PeripheralDeviceInfo(name, brand, "Teclado", conn, conn, id));
            }
        }
        catch { }

        // 2. Mice / Pointing Devices via Win32_PointingDevice + PnP Mouse enrichment
        try
        {
            var seenMouseIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            using var mSearcher = new ManagementObjectSearcher("SELECT Name, Description, Manufacturer, DeviceID, NumberOfButtons, HardwareType FROM Win32_PointingDevice");
            foreach (ManagementBaseObject obj in mSearcher.Get())
            {
                string id = obj["DeviceID"]?.ToString() ?? string.Empty;
                if (!string.IsNullOrWhiteSpace(id) && !seenMouseIds.Add(id)) continue;

                string name = obj["Name"]?.ToString()?.Trim() ?? obj["Description"]?.ToString()?.Trim() ?? "Mouse HID";
                string mfg = obj["Manufacturer"]?.ToString()?.Trim() ?? string.Empty;
                string buttons = obj["NumberOfButtons"]?.ToString() ?? "";
                string conn = InferConnectionType(id);
                string details = !string.IsNullOrWhiteSpace(buttons) && buttons != "0"
                    ? $"{conn} · {buttons} botões"
                    : conn;

                string brand = !IsGenericVendor(mfg) ? mfg : InferBrandFromText($"{name} {id}");
                mice.Add(new PeripheralDeviceInfo(name, brand, "Mouse", conn, details, id));
            }
        }
        catch { }

        try
        {
            using var pnpMouse = new ManagementObjectSearcher("SELECT Name, Manufacturer, PNPDeviceID FROM Win32_PnPEntity WHERE Status = 'OK' AND (PNPClass = 'Mouse' OR Name LIKE '%Mouse%' OR Name LIKE '%Touchpad%')");
            foreach (ManagementBaseObject obj in pnpMouse.Get())
            {
                string name = obj["Name"]?.ToString()?.Trim() ?? string.Empty;
                string mfg = obj["Manufacturer"]?.ToString()?.Trim() ?? string.Empty;
                string id = obj["PNPDeviceID"]?.ToString() ?? string.Empty;
                if (string.IsNullOrWhiteSpace(name) || IsGenericHidNoise(name)) continue;

                bool exists = mice.Any(m => string.Equals(m.Name, name, StringComparison.OrdinalIgnoreCase) || (!string.IsNullOrWhiteSpace(id) && string.Equals(m.DeviceId, id, StringComparison.OrdinalIgnoreCase)));
                if (exists) continue;

                string brand = !IsGenericVendor(mfg) ? mfg : InferBrandFromText($"{name} {id}");
                string conn = InferConnectionType(id);
                mice.Insert(0, new PeripheralDeviceInfo(name, brand, "Mouse", conn, conn, id));
            }
        }
        catch { }

        // Prioritize branded/specific devices ahead of generic Windows HID entries
        keyboards = keyboards
            .OrderByDescending(k => !IsGenericHidNoise(k.Name))
            .ThenBy(k => k.Name, StringComparer.OrdinalIgnoreCase)
            .Take(6)
            .ToList();

        mice = mice
            .OrderByDescending(m => !IsGenericHidNoise(m.Name))
            .ThenBy(m => m.Name, StringComparer.OrdinalIgnoreCase)
            .Take(6)
            .ToList();

        return new
        {
            available = keyboards.Count > 0 || mice.Count > 0 || monitors.Count > 0,
            keyboards,
            mice,
            monitors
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
        if (upper.Contains("VID_04D9") || upper.Contains("HOLTEK")) return "Holtek / Gaming HID";
        if (upper.Contains("ACPI")) return "Integrado (Notebook)";
        return "Dispositivo HID";
    }
}
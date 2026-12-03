using System;
using System.Collections.Generic;
using System.Linq;
using System.Management;
using System.Runtime.InteropServices;

namespace PCControlUltimate.Windows.Services;

public record InstalledDriverEntry(
    string Device,
    string Category,
    string InstalledVersion,
    string ReleaseDate,
    string Vendor,
    string Status,
    string OfficialUrl,
    string VerificationScopeNotice = "Inventário somente-leitura via WMI. A presença do dispositivo não significa que o driver seja o mais recente.",
    string DeviceInstanceId = ""
);

public static class DriverScannerService
{
    public const string ModulePolicyNotice =
        "Inventário somente-leitura dos dispositivos Plug and Play e dos drivers reportados pelo Windows. " +
        "Não baixa nem instala drivers automaticamente e não declara que uma versão é a mais recente.";

    public static string? LastError { get; private set; }
    public static string? LastScanError => LastError;
    public static string? LastQueryError => LastError;

    public static IReadOnlyList<InstalledDriverEntry> QuerySignedDrivers()
    {
        LastError = null;
        var results = new List<InstalledDriverEntry>();

        if (!RuntimeInformation.IsOSPlatform(OSPlatform.Windows))
        {
            LastError = "A consulta de dispositivos e drivers requer Windows.";
            return results;
        }

        string? signedQueryError = null;

        // Win32_PnPSignedDriver is the authoritative source for driver package metadata.
        // Some Windows installations expose few/no rows here, so the PnP inventory below
        // is used as a safe read-only fallback instead of displaying an empty table.
        try
        {
            using var signedSearcher = new ManagementObjectSearcher(
                "SELECT DeviceName, DriverVersion, DriverDate, Manufacturer, DeviceClass, IsSigned, DeviceID FROM Win32_PnPSignedDriver WHERE DeviceName IS NOT NULL"
            );

            var seenSignedDeviceIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var seenSignedNamesWithoutId = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (ManagementObject obj in signedSearcher.Get())
            {
                string? deviceId = obj["DeviceID"]?.ToString();
                string deviceName = obj["DeviceName"]?.ToString() ?? "Dispositivo sem nome";
                if (!string.IsNullOrWhiteSpace(deviceId))
                {
                    if (!seenSignedDeviceIds.Add(deviceId)) continue;
                }
                else if (!seenSignedNamesWithoutId.Add(deviceName))
                {
                    continue;
                }

                results.Add(CreateEntry(
                    deviceName,
                    obj["DeviceClass"]?.ToString() ?? string.Empty,
                    obj["DriverVersion"]?.ToString(),
                    obj["DriverDate"]?.ToString(),
                    obj["Manufacturer"]?.ToString(),
                    obj["IsSigned"] is bool signed ? signed : null,
                    null,
                    deviceId
                ));
            }
        }
        catch (Exception ex)
        {
            signedQueryError = $"Consulta de pacotes assinados indisponível ({ex.GetType().Name}: {ex.Message}).";
        }

        // Merge the Plug and Play inventory even when signed-driver metadata exists.
        // Win32_PnPSignedDriver can omit devices; the PnP list adds those devices while
        // preserving package version/date/signature for entries already found above.
        int pnpOnlyEntriesAdded = 0;
        var seenDeviceIds = new HashSet<string>(
            results.Select(entry => entry.DeviceInstanceId)
                .Where(id => !string.IsNullOrWhiteSpace(id)),
            StringComparer.OrdinalIgnoreCase);
        var seenDeviceNamesWithoutId = new HashSet<string>(
            results.Where(entry => string.IsNullOrWhiteSpace(entry.DeviceInstanceId))
                .Select(entry => entry.Device),
            StringComparer.OrdinalIgnoreCase);

        try
        {
            using var pnpSearcher = new ManagementObjectSearcher(
                "SELECT Name, Manufacturer, PNPClass, PNPDeviceID, Status, ConfigManagerErrorCode FROM Win32_PnPEntity WHERE PNPDeviceID IS NOT NULL"
            );

            var seenPnpDeviceIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (ManagementObject obj in pnpSearcher.Get())
            {
                string? deviceId = obj["PNPDeviceID"]?.ToString();
                if (!string.IsNullOrWhiteSpace(deviceId) && !seenPnpDeviceIds.Add(deviceId))
                    continue;

                string name = obj["Name"]?.ToString() ?? "Dispositivo sem nome";
                if (!string.IsNullOrWhiteSpace(deviceId))
                {
                    // Device instance IDs identify hardware instances; equal display names
                    // must not cause distinct adapters or peripherals to disappear.
                    if (!seenDeviceIds.Add(deviceId)) continue;
                }
                else if (!seenDeviceNamesWithoutId.Add(name))
                {
                    continue;
                }

                string deviceClass = obj["PNPClass"]?.ToString() ?? string.Empty;
                string manufacturer = obj["Manufacturer"]?.ToString() ?? "Fabricante não informado";

                bool? isSigned = null;
                int? problemCode = obj["ConfigManagerErrorCode"] == null
                    ? null
                    : Convert.ToInt32(obj["ConfigManagerErrorCode"]);

                string deviceStatus = problemCode switch
                {
                    0 => "Dispositivo funcionando (Windows)",
                    null => obj["Status"]?.ToString() ?? "Estado não informado",
                    _ => $"Código de problema do Windows: {problemCode.Value}"
                };

                results.Add(CreateEntry(
                    name,
                    deviceClass,
                    null,
                    null,
                    manufacturer,
                    isSigned,
                    deviceStatus,
                    deviceId
                ));
                pnpOnlyEntriesAdded++;
            }
        }
        catch (Exception ex)
        {
            LastError = results.Count > 0
                ? $"Inventário complementar Plug and Play indisponível ({ex.GetType().Name}: {ex.Message}); foram mantidos os metadados de drivers assinados já encontrados."
                : $"Não foi possível consultar os dispositivos Plug and Play via WMI ({ex.GetType().Name}: {ex.Message})." +
                  (signedQueryError == null ? string.Empty : $" {signedQueryError}");
            return SortResults(results);
        }

        if (results.Count == 0)
        {
            LastError = "O Windows não retornou dispositivos Plug and Play nesta consulta." +
                        (signedQueryError == null ? string.Empty : $" {signedQueryError}");
            return results;
        }

        if (pnpOnlyEntriesAdded > 0 || signedQueryError != null)
        {
            LastError = $"Inventário combinado: {pnpOnlyEntriesAdded} dispositivo(s) Plug and Play sem metadados completos de pacote; campos não informados permanecem como N/D." +
                        (signedQueryError == null ? string.Empty : $" {signedQueryError}");
        }

        return SortResults(results);
    }

    private static IReadOnlyList<InstalledDriverEntry> SortResults(IEnumerable<InstalledDriverEntry> entries) =>
        entries
            .GroupBy(d => string.IsNullOrWhiteSpace(d.DeviceInstanceId)
                ? $"name:{d.Device}"
                : $"id:{d.DeviceInstanceId}", StringComparer.OrdinalIgnoreCase)
            .Select(g => g.First())
            .OrderBy(d => d.Category, StringComparer.CurrentCultureIgnoreCase)
            .ThenBy(d => d.Device, StringComparer.CurrentCultureIgnoreCase)
            .ToList();

    private static InstalledDriverEntry CreateEntry(
        string deviceName,
        string deviceClass,
        string? version,
        string? rawDate,
        string? manufacturer,
        bool? isSigned,
        string? deviceStatus,
        string? deviceInstanceId = null)
    {
        string formattedDate = "N/D";
        if (!string.IsNullOrWhiteSpace(rawDate) && rawDate.Length >= 8 &&
            DateTime.TryParseExact(rawDate[..8], "yyyyMMdd",
                System.Globalization.CultureInfo.InvariantCulture,
                System.Globalization.DateTimeStyles.None, out var date))
        {
            formattedDate = date.ToString("yyyy-MM-dd");
        }

        string vendor = string.IsNullOrWhiteSpace(manufacturer)
            ? "Fabricante não informado"
            : manufacturer.Trim();

        string signature = isSigned switch
        {
            true => "Assinado digitalmente (Windows)",
            false => "Windows informa que não possui assinatura digital",
            _ => "Assinatura não informada"
        };

        string status = string.IsNullOrWhiteSpace(deviceStatus)
            ? signature
            : $"{deviceStatus} · {signature}";

        return new InstalledDriverEntry(
            Device: deviceName,
            Category: MapCategory(deviceClass, deviceName),
            InstalledVersion: string.IsNullOrWhiteSpace(version) ? "N/D" : version,
            ReleaseDate: formattedDate,
            Vendor: vendor,
            Status: status,
            OfficialUrl: ResolveVendorSupportUrl(deviceName, vendor),
            DeviceInstanceId: deviceInstanceId ?? string.Empty
        );
    }

    private static string MapCategory(string deviceClass, string deviceName)
    {
        string key = deviceClass.ToUpperInvariant();
        string combined = $"{key} {deviceName}".ToUpperInvariant();

        if (combined.Contains("DISPLAY") || combined.Contains("VIDEO") || combined.Contains("RADEON") ||
            combined.Contains("GEFORCE") || combined.Contains("NVIDIA")) return "GPU";
        if (key == "NET" || combined.Contains("NETWORK") || combined.Contains("ETHERNET") ||
            combined.Contains("WIRELESS") || combined.Contains("WI-FI")) return "Rede";
        if (key is "MEDIA" or "AUDIOENDPOINT" || combined.Contains("AUDIO") || combined.Contains("REALTEK")) return "Áudio";
        if (key is "SCSIADAPTER" or "HDC" or "DISKDRIVE" || combined.Contains("NVME") || combined.Contains("STORAGE")) return "Armazenamento";
        if (key == "SYSTEM" || combined.Contains("CHIPSET") || combined.Contains("SMBUS")) return "Chipset";
        if (key is "KEYBOARD" or "MOUSE" or "HIDCLASS" || combined.Contains("KEYBOARD") || combined.Contains("MOUSE")) return "Periféricos";
        if (key == "BLUETOOTH" || combined.Contains("BLUETOOTH")) return "Bluetooth";
        if (key == "MONITOR" || combined.Contains("MONITOR")) return "Monitor";
        if (key == "USB" || combined.Contains("USB")) return "USB";
        if (key == "PROCESSOR" || combined.Contains("PROCESSOR")) return "Processador";
        return string.IsNullOrWhiteSpace(deviceClass) ? "Outros" : deviceClass;
    }

    private static string ResolveVendorSupportUrl(string deviceName, string vendor)
    {
        string combined = $"{deviceName} {vendor}".ToUpperInvariant();
        if (combined.Contains("NVIDIA")) return "https://www.nvidia.com/pt-br/drivers/";
        if (combined.Contains("AMD") || combined.Contains("RADEON")) return "https://www.amd.com/pt/support/download/drivers.html";
        if (combined.Contains("INTEL")) return "https://www.intel.com.br/content/www/br/pt/download-center/home.html";
        if (combined.Contains("REALTEK")) return "https://www.realtek.com/Download/Index?cate_id=194";
        if (combined.Contains("QUALCOMM") || combined.Contains("ATHEROS")) return "https://www.catalog.update.microsoft.com/";
        if (combined.Contains("MEDIATEK")) return "https://www.catalog.update.microsoft.com/";
        if (combined.Contains("LOGITECH")) return "https://support.logi.com/hc/pt-br";
        if (combined.Contains("RAZER")) return "https://www.razer.com/synapse-4";
        if (combined.Contains("CORSAIR")) return "https://www.corsair.com/br/pt/s/downloads";
        if (combined.Contains("DELL")) return "https://www.dell.com/support/home/pt-br";
        if (combined.Contains("LENOVO")) return "https://pcsupport.lenovo.com/br/pt";
        if (combined.Contains("ASUS")) return "https://www.asus.com/br/support/download-center/";
        if (combined.Contains("ACER")) return "https://www.acer.com/br-pt/support/drivers-and-manuals";
        if (combined.Contains("HP") || combined.Contains("HEWLETT")) return "https://support.hp.com/br-pt/drivers";
        if (combined.Contains("MSI")) return "https://br.msi.com/support/download/";
        if (combined.Contains("GIGABYTE")) return "https://www.gigabyte.com/br/Support";
        if (combined.Contains("SAMSUNG")) return "https://semiconductor.samsung.com/consumer-storage/support/tools/";
        return "https://support.microsoft.com/pt-br/windows/atualizar-drivers-manualmente-no-windows-ec62f46c-ff14-c91d-9ad9-c091cfc2e820";
    }

    public record OfficialDriverUpdateCandidate(
        string Title,
        string DriverModel,
        string DriverManufacturer,
        string DriverClass,
        string DriverVerDate,
        string LatestVersion,
        string Source,
        string SupportUrl
    );

    public record DriverUpdateCheckReport(
        bool Success,
        string Source,
        string CheckedAtUtc,
        IReadOnlyList<OfficialDriverUpdateCandidate> AvailableUpdates,
        string? Note
    );

    /// <summary>
    /// Queries Windows Update Agent (read-only COM API, works without Administrator rights) for
    /// official WHQL driver updates published by hardware manufacturers for this exact machine.
    /// Never downloads, installs, or fabricates version numbers.
    /// </summary>
    public static DriverUpdateCheckReport CheckOfficialDriverUpdates()
    {
        string checkedAt = DateTime.UtcNow.ToString("O");
        if (!RuntimeInformation.IsOSPlatform(OSPlatform.Windows))
        {
            return new DriverUpdateCheckReport(false, "Indisponível", checkedAt, Array.Empty<OfficialDriverUpdateCandidate>(),
                "A consulta de atualizações oficiais de drivers requer Windows.");
        }

        try
        {
            Type? sessionType = Type.GetTypeFromProgID("Microsoft.Update.Session");
            if (sessionType == null)
            {
                return new DriverUpdateCheckReport(false, "Windows Update Agent", checkedAt, Array.Empty<OfficialDriverUpdateCandidate>(),
                    "Windows Update Agent indisponível neste sistema. Use os links oficiais dos fabricantes abaixo.");
            }

            dynamic session = Activator.CreateInstance(sessionType)!;
            dynamic searcher = session.CreateUpdateSearcher();
            searcher.Online = true;
            dynamic searchResult = searcher.Search("IsInstalled=0 and Type='Driver' and IsHidden=0");

            var updates = new List<OfficialDriverUpdateCandidate>();
            int count = (int)searchResult.Updates.Count;
            for (int i = 0; i < count; i++)
            {
                dynamic upd = searchResult.Updates.Item(i);
                string title = Convert.ToString(upd.Title) ?? "Driver Oficial";
                string model = string.Empty;
                string mfg = string.Empty;
                string drvClass = string.Empty;
                string verDate = "N/D";
                string latestVersion = string.Empty;

                try { model = Convert.ToString(upd.DriverModel) ?? string.Empty; } catch { }
                try { mfg = Convert.ToString(upd.DriverManufacturer) ?? string.Empty; } catch { }
                try { drvClass = Convert.ToString(upd.DriverClass) ?? string.Empty; } catch { }
                try
                {
                    DateTime dt = Convert.ToDateTime(upd.DriverVerDate);
                    if (dt.Year >= 2000) verDate = dt.ToString("yyyy-MM-dd");
                }
                catch { }

                // Extract version pattern from official driver title when present (e.g. "32.0.15.6636" or "10.0.22621.1")
                var verMatch = System.Text.RegularExpressions.Regex.Match(title, @"\b\d+\.\d+\.\d+(?:\.\d+)?\b");
                if (verMatch.Success)
                {
                    latestVersion = verMatch.Value;
                }
                else if (verDate != "N/D")
                {
                    latestVersion = $"Pacote {verDate}";
                }
                else
                {
                    latestVersion = "Disponível no Windows Update";
                }

                updates.Add(new OfficialDriverUpdateCandidate(
                    Title: title,
                    DriverModel: string.IsNullOrWhiteSpace(model) ? title : model,
                    DriverManufacturer: string.IsNullOrWhiteSpace(mfg) ? "Fabricante Oficial" : mfg,
                    DriverClass: drvClass,
                    DriverVerDate: verDate,
                    LatestVersion: latestVersion,
                    Source: "Catálogo Oficial Windows Update (WHQL)",
                    SupportUrl: ResolveVendorSupportUrl($"{model} {title}", mfg)
                ));
            }

            string note = updates.Count > 0
                ? $"{updates.Count} atualização(ões) oficial(is) de driver encontrada(s) no Catálogo Oficial do Windows Update."
                : "Nenhuma atualização pendente no Catálogo Oficial do Windows Update. Para versões beta/Game Ready recém-lançadas, verifique também o portal oficial da GPU.";

            return new DriverUpdateCheckReport(true, "Catálogo Oficial Windows Update (WHQL)", checkedAt, updates, note);
        }
        catch (Exception ex)
        {
            return new DriverUpdateCheckReport(
                false,
                "Windows Update Agent",
                checkedAt,
                Array.Empty<OfficialDriverUpdateCandidate>(),
                $"Não foi possível consultar o Catálogo Oficial agora ({ex.GetType().Name}). Você ainda pode verificar diretamente nos links oficiais dos fabricantes abaixo."
            );
        }
    }
}

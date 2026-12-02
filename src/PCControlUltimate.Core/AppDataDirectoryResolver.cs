using System;
using System.IO;

namespace PCControlUltimate.Core;

/// <summary>
/// Central application data root resolver shared across all PC Control Ultimate libraries.
/// In standard installed mode this resolves to %LOCALAPPDATA%\PCControlUltimate.
/// In Portable mode (when portable.mode exists next to the executable or --portable is passed),
/// AppRuntimePaths configures this resolver to point to <AppBaseDir>\PortableData so zero
/// application state, logs, backups, or DPAPI session tokens leak into %LOCALAPPDATA%.
/// </summary>
public static class AppDataDirectoryResolver
{
    public const string DataRootEnvironmentVariable = "PCCONTROL_DATA_ROOT";
    public const string PortableModeEnvironmentVariable = "PCCONTROL_PORTABLE_MODE";

    private static string? _overrideDataRoot;
    private static bool? _overrideIsPortable;

    public static bool IsPortable
    {
        get
        {
            if (_overrideIsPortable.HasValue) return _overrideIsPortable.Value;
            string? envVal = Environment.GetEnvironmentVariable(PortableModeEnvironmentVariable);
            return string.Equals(envVal, "1", StringComparison.OrdinalIgnoreCase) ||
                   string.Equals(envVal, "true", StringComparison.OrdinalIgnoreCase);
        }
    }

    public static void Configure(string dataRoot, bool isPortable)
    {
        if (!string.IsNullOrWhiteSpace(dataRoot))
        {
            _overrideDataRoot = dataRoot;
            try
            {
                Environment.SetEnvironmentVariable(DataRootEnvironmentVariable, dataRoot);
            }
            catch
            {
                // Non-fatal in restricted process contexts
            }
        }

        _overrideIsPortable = isPortable;
        try
        {
            Environment.SetEnvironmentVariable(PortableModeEnvironmentVariable, isPortable ? "1" : "0");
        }
        catch
        {
            // Non-fatal
        }
    }

    public static string GetAppDataRoot()
    {
        if (!string.IsNullOrWhiteSpace(_overrideDataRoot))
        {
            return _overrideDataRoot;
        }

        string? envRoot = Environment.GetEnvironmentVariable(DataRootEnvironmentVariable);
        if (!string.IsNullOrWhiteSpace(envRoot))
        {
            return envRoot;
        }

        return Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "PCControlUltimate"
        );
    }
}

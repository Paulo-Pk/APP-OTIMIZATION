using System;
using System.IO;
using System.Linq;

namespace PCControlUltimate.App.Services;

/// <summary>
/// Resolves application runtime paths for both standard installed mode (%LOCALAPPDATA%\PCControlUltimate)
/// and self-contained Portable mode (PortableData\ next to PCControlUltimate.App.exe).
/// Portable mode is enabled when a "portable.mode" marker file exists in AppContext.BaseDirectory
/// or when "--portable" is passed on the command line.
/// </summary>
public static class AppRuntimePaths
{
    public const string PortableMarkerFileName = "portable.mode";

    public static bool IsPortable { get; private set; }
    public static string DataRoot { get; private set; } = string.Empty;
    public static string LogsDirectory { get; private set; } = string.Empty;
    public static string DataDirectory { get; private set; } = string.Empty;
    public static string DatabasePath { get; private set; } = string.Empty;
    public static string WebView2UserDataDirectory { get; private set; } = string.Empty;

    public static void Initialize(string[]? args = null)
    {
        string baseDir = AppContext.BaseDirectory;
        bool hasPortableMarker = File.Exists(Path.Combine(baseDir, PortableMarkerFileName));
        bool hasPortableArg = (args ?? Array.Empty<string>())
            .Concat(Environment.GetCommandLineArgs())
            .Any(a => string.Equals(a, "--portable", StringComparison.OrdinalIgnoreCase));

        bool requestedPortable = hasPortableMarker || hasPortableArg;
        string defaultInstalledRoot = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "PCControlUltimate"
        );

        string resolvedRoot = defaultInstalledRoot;
        bool usingPortable = false;

        if (requestedPortable)
        {
            string candidatePortableRoot = Path.Combine(baseDir, "PortableData");
            if (TryEnsureWritableDirectory(candidatePortableRoot))
            {
                resolvedRoot = candidatePortableRoot;
                usingPortable = true;
            }
        }

        IsPortable = usingPortable;
        DataRoot = resolvedRoot;
        PCControlUltimate.Core.AppDataDirectoryResolver.Configure(DataRoot, IsPortable);
        LogsDirectory = Path.Combine(DataRoot, "Logs");
        DataDirectory = Path.Combine(DataRoot, "Data");
        DatabasePath = Path.Combine(DataDirectory, "pccontrol_ultimate.db");
        WebView2UserDataDirectory = Path.Combine(DataRoot, "WebView2");

        Directory.CreateDirectory(DataRoot);
        Directory.CreateDirectory(LogsDirectory);
        Directory.CreateDirectory(DataDirectory);
        Directory.CreateDirectory(WebView2UserDataDirectory);
    }

    private static bool TryEnsureWritableDirectory(string directoryPath)
    {
        try
        {
            Directory.CreateDirectory(directoryPath);
            string probeFile = Path.Combine(directoryPath, $".write_test_{Guid.NewGuid():N}.tmp");
            File.WriteAllText(probeFile, "ok");
            File.Delete(probeFile);
            return true;
        }
        catch
        {
            return false;
        }
    }
}

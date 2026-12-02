using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Management;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32;

namespace PCControlUltimate.Windows.Services;

public record PrivacySettingEntry(
    string SettingId,
    string NamePt,
    string Category,
    string ExplanationPt,
    string ImpactNoticePt,
    string RegistryPath,
    string ValueName,
    int PrivacyRecommendedValue,
    int WindowsDefaultValue,
    bool RequiresAdmin,
    string CurrentState,
    int? CurrentRawValue,
    bool HasBackupForRestore
);

public record PrivacyBackupItem(
    string SettingId,
    string RegistryPath,
    string ValueName,
    bool WasInitiallyAbsent,
    int? PreviousValue,
    string BackedUpAtUtc
);

public record PrivacyMutationResult(
    bool Success,
    string SettingId,
    string Action,
    string Message
);

public record FirewallProfileAudit(
    string ProfileName,
    bool? IsEnabled,
    string StatusText
);

public record SecurityPostureAuditReport(
    DateTime AuditedAtUtc,
    bool IsWindowsHost,
    bool IsElevated,
    bool DefenderAuditAvailable,
    bool? DefenderAntivirusEnabled,
    bool? DefenderRealTimeProtectionEnabled,
    string? DefenderSignatureVersion,
    string? DefenderSignatureLastUpdated,
    int DefenderExclusionPathsCount,
    IReadOnlyList<string> DefenderSuspiciousExclusions,
    IReadOnlyList<FirewallProfileAudit> FirewallProfiles,
    IReadOnlyList<string> SecurityObservations,
    string SummaryText
);

/// <summary>
/// Kudu-inspired Privacy & Security Auditor (Block E):
/// - Audits and toggles documented Windows privacy registry settings with automatic backup and restore.
/// - Audits Microsoft Defender posture (real-time protection, signatures, overly broad exclusions) and Windows Firewall profiles in read-only mode.
/// - Never flags files as malware without evidence and clearly separates permission limits from real findings.
/// </summary>
public static class PrivacyAndSecurityAuditService
{
    private static readonly object StoreLock = new();
    private static readonly JsonSerializerOptions JsonOptions = new() { WriteIndented = true };

    public static string PrivacyBackupFilePath => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "PCControlUltimate",
        "privacy_backups.json"
    );

    private sealed record PrivacyDefinition(
        string SettingId,
        string NamePt,
        string Category,
        string ExplanationPt,
        string ImpactNoticePt,
        bool IsLocalMachine,
        string SubKeyPath,
        string ValueName,
        int PrivacyRecommendedValue,
        int WindowsDefaultValue
    )
    {
        public string FullPath => (IsLocalMachine ? "HKEY_LOCAL_MACHINE\\" : "HKEY_CURRENT_USER\\") + SubKeyPath;
    }

    private static readonly IReadOnlyList<PrivacyDefinition> Catalog = new List<PrivacyDefinition>
    {
        new(
            "priv-advertising-id",
            "Desativar ID de Anúncios do Windows",
            "Publicidade & Rastreamento",
            "Impede que aplicativos usem o identificador exclusivo de anúncios da sua conta para personalizar publicidade.",
            "Não afeta o funcionamento de jogos ou programas.",
            false,
            @"Software\Microsoft\Windows\CurrentVersion\AdvertisingInfo",
            "Enabled",
            0, 1
        ),
        new(
            "priv-app-launch-tracking",
            "Desativar rastreamento de abertura de aplicativos",
            "Publicidade & Rastreamento",
            "Impede o Windows de registrar quais aplicativos você abre para montar listas e sugestões no Menu Iniciar.",
            "A lista 'Mais usados' do Menu Iniciar deixará de ser atualizada automaticamente.",
            false,
            @"Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced",
            "Start_TrackProgs",
            0, 1
        ),
        new(
            "priv-tailored-experiences",
            "Desativar experiências personalizadas por diagnóstico",
            "Diagnóstico & Telemetria",
            "Impede que a Microsoft use dados de diagnóstico para exibir dicas, recomendações e anúncios personalizados.",
            "Seguro e reversível; não bloqueia atualizações do Windows.",
            false,
            @"Software\Microsoft\Windows\CurrentVersion\Privacy",
            "TailoredExperiencesWithDiagnosticDataEnabled",
            0, 1
        ),
        new(
            "priv-start-suggestions",
            "Desativar sugestões e promoções no Menu Iniciar",
            "Interface & Conteúdo",
            "Oculta sugestões de aplicativos patrocinados e dicas promocionais no Menu Iniciar.",
            "Apenas reduz anúncios visuais na interface do Windows.",
            false,
            @"Software\Microsoft\Windows\CurrentVersion\ContentDeliveryManager",
            "SystemPaneSuggestionsEnabled",
            0, 1
        ),
        new(
            "priv-feedback-frequency",
            "Desativar solicitações frequentes de feedback",
            "Diagnóstico & Telemetria",
            "Configura o Windows para não solicitar questionários periódicos de avaliação.",
            "Reversível a qualquer momento.",
            false,
            @"Software\Microsoft\Siuf\Rules",
            "NumberOfSIUFInPeriod",
            0, 1
        ),
        new(
            "priv-activity-history",
            "Desativar envio do Histórico de Atividades",
            "Privacidade de Conta",
            "Impede o envio da linha do tempo de atividades de aplicativos e arquivos para a nuvem.",
            "Requer elevação de Administrador (HKLM).",
            true,
            @"SOFTWARE\Policies\Microsoft\Windows\System",
            "PublishUserActivities",
            0, 1
        ),
        new(
            "priv-diagnostic-telemetry",
            "Reduzir nível de telemetria de diagnóstico",
            "Diagnóstico & Telemetria",
            "Define AllowTelemetry para nível mínimo permitido pela edição do Windows (Segurança/Obrigatório).",
            "Requer elevação de Administrador (HKLM). Edições Home podem manter nível Básico.",
            true,
            @"SOFTWARE\Policies\Microsoft\Windows\DataCollection",
            "AllowTelemetry",
            0, 1
        ),
    };

    public static IReadOnlyList<PrivacySettingEntry> InspectPrivacySettings(string? customBackupFilePath = null)
    {
        var backups = LoadBackups(customBackupFilePath);
        var entries = new List<PrivacySettingEntry>();

        foreach (var def in Catalog)
        {
            int? currentVal = null;
            string state = "Indisponível (requer Windows)";

            if (OperatingSystem.IsWindows())
            {
                try
                {
                    RegistryKey root = def.IsLocalMachine ? Registry.LocalMachine : Registry.CurrentUser;
                    using var key = root.OpenSubKey(def.SubKeyPath, writable: false);
                    object? raw = key?.GetValue(def.ValueName);
                    if (raw is int i)
                    {
                        currentVal = i;
                        state = i == def.PrivacyRecommendedValue ? "Privacidade Protegida" : "Padrão do Windows";
                    }
                    else
                    {
                        state = "Padrão do Windows (não definido)";
                    }
                }
                catch
                {
                    state = "Leitura restrita (permissão)";
                }
            }

            entries.Add(new PrivacySettingEntry(
                def.SettingId,
                def.NamePt,
                def.Category,
                def.ExplanationPt,
                def.ImpactNoticePt,
                def.FullPath,
                def.ValueName,
                def.PrivacyRecommendedValue,
                def.WindowsDefaultValue,
                def.IsLocalMachine,
                state,
                currentVal,
                backups.Any(b => string.Equals(b.SettingId, def.SettingId, StringComparison.OrdinalIgnoreCase))
            ));
        }

        return entries;
    }

    public static PrivacyMutationResult ApplyPrivacySetting(
        string settingId,
        bool userConfirmed,
        string? customBackupFilePath = null)
    {
        if (!userConfirmed)
            return new PrivacyMutationResult(false, settingId, "Apply", "Confirmação explícita obrigatória antes de alterar configurações de privacidade.");

        var def = Catalog.FirstOrDefault(c => string.Equals(c.SettingId, settingId, StringComparison.OrdinalIgnoreCase));
        if (def == null)
            return new PrivacyMutationResult(false, settingId, "Apply", "Configuração de privacidade não pertence ao catálogo autorizado.");

        if (!OperatingSystem.IsWindows())
            return new PrivacyMutationResult(false, settingId, "Apply", "Alteração de configurações de privacidade requer execução nativa no Windows.");

        try
        {
            RegistryKey root = def.IsLocalMachine ? Registry.LocalMachine : Registry.CurrentUser;
            using var existingKey = root.OpenSubKey(def.SubKeyPath, writable: false);
            object? prevObj = existingKey?.GetValue(def.ValueName);
            bool wasAbsent = prevObj == null;
            int? prevInt = prevObj is int pi ? pi : null;

            // Backup prior state BEFORE writing
            SaveBackup(new PrivacyBackupItem(
                def.SettingId,
                def.FullPath,
                def.ValueName,
                wasAbsent,
                prevInt,
                DateTime.UtcNow.ToString("O")
            ), customBackupFilePath);

            using var writableKey = root.CreateSubKey(def.SubKeyPath, writable: true);
            if (writableKey == null)
                return new PrivacyMutationResult(false, settingId, "Apply", "Não foi possível abrir a chave do Registro para escrita.");

            writableKey.SetValue(def.ValueName, def.PrivacyRecommendedValue, RegistryValueKind.DWord);
            return new PrivacyMutationResult(true, settingId, "Apply", $"'{def.NamePt}' aplicado com backup salvo para restauração.");
        }
        catch (UnauthorizedAccessException)
        {
            return new PrivacyMutationResult(false, settingId, "Apply", "Permissão negada: execute o PC Control Ultimate como Administrador para alterar políticas HKLM.");
        }
        catch (Exception ex)
        {
            return new PrivacyMutationResult(false, settingId, "Apply", $"Falha ao aplicar configuração: {ex.Message}");
        }
    }

    public static PrivacyMutationResult RestorePrivacySetting(
        string settingId,
        bool userConfirmed,
        string? customBackupFilePath = null)
    {
        if (!userConfirmed)
            return new PrivacyMutationResult(false, settingId, "Restore", "Confirmação explícita obrigatória antes de restaurar privacidade.");

        var def = Catalog.FirstOrDefault(c => string.Equals(c.SettingId, settingId, StringComparison.OrdinalIgnoreCase));
        if (def == null)
            return new PrivacyMutationResult(false, settingId, "Restore", "Configuração de privacidade inválida.");

        var backup = LoadBackups(customBackupFilePath)
            .FirstOrDefault(b => string.Equals(b.SettingId, settingId, StringComparison.OrdinalIgnoreCase));
        if (backup == null)
            return new PrivacyMutationResult(false, settingId, "Restore", "Nenhum backup anterior encontrado para restaurar este item.");

        if (!OperatingSystem.IsWindows())
            return new PrivacyMutationResult(false, settingId, "Restore", "Restauração requer execução nativa no Windows.");

        try
        {
            RegistryKey root = def.IsLocalMachine ? Registry.LocalMachine : Registry.CurrentUser;
            using var writableKey = root.OpenSubKey(def.SubKeyPath, writable: true);
            if (writableKey != null)
            {
                if (backup.WasInitiallyAbsent)
                {
                    writableKey.DeleteValue(def.ValueName, throwOnMissingValue: false);
                }
                else
                {
                    writableKey.SetValue(def.ValueName, backup.PreviousValue ?? def.WindowsDefaultValue, RegistryValueKind.DWord);
                }
            }

            RemoveBackup(settingId, customBackupFilePath);
            return new PrivacyMutationResult(true, settingId, "Restore", $"'{def.NamePt}' restaurado ao estado anterior.");
        }
        catch (UnauthorizedAccessException)
        {
            return new PrivacyMutationResult(false, settingId, "Restore", "Permissão negada: execute como Administrador para restaurar políticas HKLM.");
        }
        catch (Exception ex)
        {
            return new PrivacyMutationResult(false, settingId, "Restore", $"Falha ao restaurar configuração: {ex.Message}");
        }
    }

    public static Task<SecurityPostureAuditReport> AuditSecurityPostureAsync(CancellationToken cancellationToken = default)
    {
        return Task.Run(() =>
        {
            bool isWin = OperatingSystem.IsWindows();
            bool isAdmin = UacElevationBridge.IsRunningAsAdministrator();
            var observations = new List<string>();
            var firewallProfiles = new List<FirewallProfileAudit>();
            var suspiciousExclusions = new List<string>();

            if (!isWin)
            {
                return new SecurityPostureAuditReport(
                    DateTime.UtcNow,
                    IsWindowsHost: false,
                    IsElevated: false,
                    DefenderAuditAvailable: false,
                    DefenderAntivirusEnabled: null,
                    DefenderRealTimeProtectionEnabled: null,
                    DefenderSignatureVersion: null,
                    DefenderSignatureLastUpdated: null,
                    DefenderExclusionPathsCount: 0,
                    DefenderSuspiciousExclusions: Array.Empty<string>(),
                    FirewallProfiles: Array.Empty<FirewallProfileAudit>(),
                    SecurityObservations: new[] { "Auditoria real de Microsoft Defender e Firewall do Windows requer execução nativa no Windows 10/11." },
                    SummaryText: "Indisponível fora do Windows."
                );
            }

            // 1. Audit Windows Firewall profiles from Registry (read-only)
            var fwProfilePaths = new (string Name, string SubKey)[]
            {
                ("Domínio", @"SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\DomainProfile"),
                ("Privado", @"SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\StandardProfile"),
                ("Público", @"SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\PublicProfile"),
            };

            foreach (var (profileName, subKey) in fwProfilePaths)
            {
                cancellationToken.ThrowIfCancellationRequested();
                try
                {
                    using var key = Registry.LocalMachine.OpenSubKey(subKey, writable: false);
                    object? enabledObj = key?.GetValue("EnableFirewall");
                    if (enabledObj is int en)
                    {
                        bool enabled = en != 0;
                        firewallProfiles.Add(new FirewallProfileAudit(profileName, enabled, enabled ? "Ativo" : "Desativado"));
                        if (!enabled)
                        {
                            observations.Add($"Atenção: o perfil '{profileName}' do Firewall do Windows está desativado.");
                        }
                    }
                    else
                    {
                        firewallProfiles.Add(new FirewallProfileAudit(profileName, null, "Não informado pelo Registro"));
                    }
                }
                catch
                {
                    firewallProfiles.Add(new FirewallProfileAudit(profileName, null, "Acesso restrito"));
                }
            }

            // 2. Audit Microsoft Defender via WMI (root\Microsoft\Windows\Defender)
            bool defenderAvailable = false;
            bool? avEnabled = null;
            bool? rtEnabled = null;
            string? sigVersion = null;
            string? sigUpdated = null;
            int exclusionCount = 0;

            try
            {
                using var searcher = new ManagementObjectSearcher(@"root\Microsoft\Windows\Defender", "SELECT AntivirusEnabled, RealTimeProtectionEnabled, AntivirusSignatureVersion, AntivirusSignatureLastUpdated FROM MSFT_MpComputerStatus");
                foreach (ManagementObject obj in searcher.Get())
                {
                    defenderAvailable = true;
                    avEnabled = obj["AntivirusEnabled"] as bool?;
                    rtEnabled = obj["RealTimeProtectionEnabled"] as bool?;
                    sigVersion = obj["AntivirusSignatureVersion"]?.ToString();
                    sigUpdated = obj["AntivirusSignatureLastUpdated"]?.ToString();
                    break;
                }

                if (rtEnabled == false)
                {
                    observations.Add("Atenção: a Proteção em Tempo Real do Microsoft Defender está desativada (verifique se outro antivírus confiável está gerenciando o sistema).");
                }
            }
            catch
            {
                observations.Add("Não foi possível consultar o status do Microsoft Defender via WMI (pode exigir elevação de Administrador ou outro antivírus ativo).");
            }

            try
            {
                using var prefSearcher = new ManagementObjectSearcher(@"root\Microsoft\Windows\Defender", "SELECT ExclusionPath FROM MSFT_MpPreference");
                foreach (ManagementObject obj in prefSearcher.Get())
                {
                    if (obj["ExclusionPath"] is string[] paths)
                    {
                        exclusionCount = paths.Length;
                        foreach (var exPath in paths)
                        {
                            if (IsOverlyBroadDefenderExclusion(exPath))
                            {
                                suspiciousExclusions.Add(exPath);
                            }
                        }
                    }
                    break;
                }

                if (suspiciousExclusions.Count > 0)
                {
                    observations.Add($"Revisão recomendada: detectada(s) {suspiciousExclusions.Count} exclusão(ões) muito abrangente(s) no Microsoft Defender ({string.Join(", ", suspiciousExclusions)}). Revise se foram criadas intencionalmente por você.");
                }
            }
            catch
            {
                // Reading Defender exclusions requires elevation on hardened Windows 11 builds.
            }

            if (observations.Count == 0)
            {
                observations.Add("Perfis do Firewall verificados e nenhum alerta evidente encontrado nas chaves acessíveis.");
            }

            string summary = defenderAvailable
                ? $"Defender: {(rtEnabled == true ? "Proteção em Tempo Real Ativa" : "Proteção em Tempo Real Inativa/Outro AV")} · Firewall: {firewallProfiles.Count(f => f.IsEnabled == true)}/{firewallProfiles.Count} perfis ativos."
                : $"Firewall: {firewallProfiles.Count(f => f.IsEnabled == true)}/{firewallProfiles.Count} perfis ativos · Microsoft Defender: consulta WMI restrita ou indisponível.";

            return new SecurityPostureAuditReport(
                DateTime.UtcNow,
                IsWindowsHost: true,
                IsElevated: isAdmin,
                DefenderAuditAvailable: defenderAvailable,
                DefenderAntivirusEnabled: avEnabled,
                DefenderRealTimeProtectionEnabled: rtEnabled,
                DefenderSignatureVersion: sigVersion,
                DefenderSignatureLastUpdated: sigUpdated,
                DefenderExclusionPathsCount: exclusionCount,
                DefenderSuspiciousExclusions: suspiciousExclusions,
                FirewallProfiles: firewallProfiles,
                SecurityObservations: observations,
                SummaryText: summary
            );
        }, cancellationToken);
    }

    public static bool IsOverlyBroadDefenderExclusion(string? exclusionPath)
    {
        if (string.IsNullOrWhiteSpace(exclusionPath)) return false;
        string normalized = exclusionPath.Trim().TrimEnd('\\', '/').ToLowerInvariant();
        return normalized.Length <= 2 && normalized.EndsWith(':') ||
               normalized is "c:\\users" or "c:\\windows" or "c:\\windows\\system32" or "c:\\programdata" or "*";
    }

    public static IReadOnlyList<PrivacyBackupItem> LoadBackups(string? customFilePath = null)
    {
        string path = customFilePath ?? PrivacyBackupFilePath;
        lock (StoreLock)
        {
            try
            {
                if (!File.Exists(path)) return Array.Empty<PrivacyBackupItem>();
                return JsonSerializer.Deserialize<List<PrivacyBackupItem>>(File.ReadAllText(path)) ?? new List<PrivacyBackupItem>();
            }
            catch
            {
                return Array.Empty<PrivacyBackupItem>();
            }
        }
    }

    internal static void SaveBackup(PrivacyBackupItem item, string? customFilePath = null)
    {
        string path = customFilePath ?? PrivacyBackupFilePath;
        lock (StoreLock)
        {
            var list = LoadBackups(path)
                .Where(b => !string.Equals(b.SettingId, item.SettingId, StringComparison.OrdinalIgnoreCase))
                .ToList();
            list.Add(item);
            string? dir = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            File.WriteAllText(path, JsonSerializer.Serialize(list, JsonOptions));
        }
    }

    internal static void RemoveBackup(string settingId, string? customFilePath = null)
    {
        string path = customFilePath ?? PrivacyBackupFilePath;
        lock (StoreLock)
        {
            var list = LoadBackups(path)
                .Where(b => !string.Equals(b.SettingId, settingId, StringComparison.OrdinalIgnoreCase))
                .ToList();
            string? dir = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            File.WriteAllText(path, JsonSerializer.Serialize(list, JsonOptions));
        }
    }
}

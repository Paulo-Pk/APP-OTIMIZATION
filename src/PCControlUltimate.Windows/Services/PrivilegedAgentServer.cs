using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using PCControlUltimate.Core.Interfaces;
using PCControlUltimate.Core.Models;
using PCControlUltimate.Diagnostics;
using PCControlUltimate.Gaming.PresentMon;
using PCControlUltimate.Gaming.Network;
using PCControlUltimate.Hardware;
using PCControlUltimate.Security;

namespace PCControlUltimate.Windows.Services;

public class PrivilegedAgentServer : IDisposable
{
    private sealed class RequestBodyTooLargeException : Exception
    {
        public RequestBodyTooLargeException() : base("Request body exceeds maximum allowed size of 64 KB.") { }
    }

    private HttpListener _listener;
    private bool _localhostPrefixBound;
    private readonly IHardwareMonitorService? _hardwareMonitor;
    private readonly NetworkDiagnosticsService _networkDiagnostics;
    private readonly WingetSoftwareCenterService _softwareCenter = new();
    private readonly SystemDoctorService _systemDoctor = new();
    private readonly RecommendationEngine _recommendationEngine = new();
    private readonly SemaphoreSlim _mutationLock = new(1, 1);
    // Bound concurrent handlers so loopback clients cannot create an unbounded
    // number of fire-and-forget request tasks.
    private readonly SemaphoreSlim _requestSlots = new(32, 32);
    private readonly ConcurrentQueue<DateTime> _requestTimestamps = new();
    private readonly ConcurrentDictionary<string, DateTimeOffset> _usedNonces = new(StringComparer.Ordinal);
    private sealed class DesktopGoogleAuthSession
    {
        public string State { get; init; } = string.Empty;
        public DateTimeOffset ExpiresAtUtc { get; init; }
        public bool Completed { get; set; }
        public string? IdToken { get; set; }
        public string? AccessToken { get; set; }
        public string? Email { get; set; }
        public string? DisplayName { get; set; }
        public string? PhotoUrl { get; set; }
    }

    private readonly ConcurrentQueue<string> _recentAuditEvents = new();
    private readonly ConcurrentDictionary<string, DesktopGoogleAuthSession> _googleAuthSessions = new(StringComparer.Ordinal);
    private readonly object _lifecycleLock = new();
    private readonly object _rateLimitLock = new();
    private readonly object _gameCacheLock = new();
    private IReadOnlyList<InstalledGameEntry>? _cachedDiscoveredGames;
    private DateTimeOffset _cachedDiscoveredGamesAtUtc = DateTimeOffset.MinValue;
    private LocalhostOAuthTcpBridge? _oauthTcpBridge;
    private CancellationTokenSource? _cts;
    private bool _disposed;
    private static readonly HttpClient _cloudAiHttpClient = new()
    {
        Timeout = TimeSpan.FromSeconds(45)
    };
    private const string CloudAiDiagnoseEndpoint = "https://ais-dev-rhttoc5nxfhhjlswhbk4ld-678459138200.us-east1.run.app/api/ai/diagnose";
    private const string CloudAiDiagnoseFallbackEndpoint = "https://ais-pre-rhttoc5nxfhhjlswhbk4ld-678459138200.us-east1.run.app/api/ai/diagnose";

    public const int DefaultPort = 52194;
    public const int MaxRequestBodyBytes = 512 * 1024; // 512 KB max payload
    public const int MaxRequestsPerMinute = 1200;
    public const string ExpectedLocalClientHeader = "WPF-Native-v2.4";

    public int Port { get; }
    public string SessionToken { get; }
    public TokenProtectionResult TokenProtectionStatus { get; }

    public static string ProtectedTokenFilePath => Path.Combine(
        PCControlUltimate.Core.AppDataDirectoryResolver.GetAppDataRoot(),
        "agent_session.dpapi"
    );

    public static string AuditLogFilePath => Path.Combine(
        PCControlUltimate.Core.AppDataDirectoryResolver.GetAppDataRoot(),
        "Logs",
        "agent_audit.log"
    );

    private static readonly string[] AllowedOrigins = new[]
    {
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "http://localhost:52194",
        "http://127.0.0.1:52194",
        "https://app.pccontrol.local",
        "https://ais-dev-rhttoc5nxfhhjlswhbk4ld-678459138200.us-east1.run.app",
        "https://ais-pre-rhttoc5nxfhhjlswhbk4ld-678459138200.us-east1.run.app",
        "https://canvas-dynamo-pg33w.firebaseapp.com",
        "https://canvas-dynamo-pg33w.web.app"
    };

    private const string DefaultDesktopAuthBridgeBaseUrl = "http://localhost:52194";

    private static readonly string[] AllowedOAuthCallbackOrigins = new[]
    {
        "https://ais-dev-rhttoc5nxfhhjlswhbk4ld-678459138200.us-east1.run.app",
        "https://ais-pre-rhttoc5nxfhhjlswhbk4ld-678459138200.us-east1.run.app",
        "https://ais-mob-rhttoc5nxfhhjlswhbk4ld-678459138200.us-east1.run.app",
        "https://canvas-dynamo-pg33w.firebaseapp.com",
        "https://canvas-dynamo-pg33w.web.app",
        "http://localhost:3000",
        "http://127.0.0.1:3000"
    };

    public PrivilegedAgentServer(int port = DefaultPort) : this(null, port, null)
    {
    }

    public PrivilegedAgentServer(
        IHardwareMonitorService? hardwareMonitor,
        int port = DefaultPort,
        NetworkDiagnosticsService? networkDiagnostics = null)
    {
        _hardwareMonitor = hardwareMonitor;
        _networkDiagnostics = networkDiagnostics ?? new NetworkDiagnosticsService();
        Port = port;
        _listener = new HttpListener();
        _listener.Prefixes.Add($"http://127.0.0.1:{Port}/");

        byte[] tokenBytes = new byte[32];
        RandomNumberGenerator.Fill(tokenBytes);
        SessionToken = Convert.ToHexString(tokenBytes).ToLowerInvariant();

        TokenProtectionStatus = IntegrityVerifier.SaveProtectedSessionTokenWithReport(ProtectedTokenFilePath, SessionToken);
        if (TokenProtectionStatus.Success && TokenProtectionStatus.DpapiProtected && TokenProtectionStatus.AclRestricted)
        {
            WriteAuditLog("SERVER_INIT", "Session token protected with Windows DPAPI (CurrentUser) and restricted NTFS ACL.");
        }
        else
        {
            WriteAuditLog("SERVER_INIT_WARNING",
                $"Session token protection incomplete (DPAPI={TokenProtectionStatus.DpapiProtected}, ACL={TokenProtectionStatus.AclRestricted}): {TokenProtectionStatus.ErrorMessage}");
        }
    }

    public IReadOnlyList<string> GetAuditEvents() => _recentAuditEvents.ToArray();

    public void Start()
    {
        lock (_lifecycleLock)
        {
            if (_disposed) throw new ObjectDisposedException(nameof(PrivilegedAgentServer));
            if (_listener.IsListening) return;

            var cts = new CancellationTokenSource();
            _listener.Prefixes.Clear();
            _listener.Prefixes.Add($"http://127.0.0.1:{Port}/");
            _listener.Prefixes.Add($"http://localhost:{Port}/");
            try
            {
                _listener.Start();
                _localhostPrefixBound = true;
            }
            catch (HttpListenerException)
            {
                try { _listener.Close(); } catch { }
                _listener = new HttpListener();
                _listener.Prefixes.Add($"http://127.0.0.1:{Port}/");
                _listener.Start();
                _localhostPrefixBound = false;
            }

            _cts = cts;
            WriteAuditLog(
                "SERVER_START",
                _localhostPrefixBound
                    ? $"Listening exclusively on http://127.0.0.1:{Port}/ and http://localhost:{Port}/"
                    : $"Listening exclusively on http://127.0.0.1:{Port}/"
            );
            _ = Task.Run(() => ListenLoopAsync(cts.Token));
        }
    }

    private async Task ListenLoopAsync(CancellationToken token)
    {
        while (!token.IsCancellationRequested && _listener.IsListening)
        {
            try
            {
                var context = await _listener.GetContextAsync();

                try
                {
                    // Stop accepting additional requests while all handler slots
                    // are occupied. This keeps queued work bounded by HttpListener
                    // instead of allocating an unbounded number of managed tasks.
                    await _requestSlots.WaitAsync(token);
                }
                catch (OperationCanceledException) when (token.IsCancellationRequested)
                {
                    try { context.Response.Abort(); } catch { }
                    break;
                }

                _ = Task.Run(async () =>
                {
                    try
                    {
                        await HandleRequestWithTimeoutAsync(context, token).ConfigureAwait(false);
                    }
                    catch (Exception ex)
                    {
                        // Observe unexpected handler failures and release the
                        // connection without leaking an unobserved task exception.
                        WriteAuditLog("REQUEST_HANDLER_FAILURE", ex.GetType().Name);
                        try { context.Response.Abort(); } catch { }
                    }
                    finally
                    {
                        _requestSlots.Release();
                    }
                }, CancellationToken.None);
            }
            catch (Exception)
            {
                if (token.IsCancellationRequested) break;
            }
        }
    }

    private async Task HandleRequestWithTimeoutAsync(HttpListenerContext context, CancellationToken serverToken)
    {
        using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(serverToken);

        // Long-running operations need endpoint-specific limits. PresentMon captures
        // can run for 120 seconds plus parser cleanup; winget installs can take several
        // minutes while downloading and configuring packages. Match nativeBridge timeouts
        // for cleaner scans/purges, driver/game scans, network tests, and diagnostics.
        string requestPath = (context.Request.Url?.AbsolutePath ?? string.Empty).ToLowerInvariant();
        TimeSpan requestTimeout = requestPath switch
        {
            "/api/presentmon/capture" => TimeSpan.FromSeconds(135),
            "/api/software/install" or "/api/software/upgrade" or "/api/software/uninstall" => TimeSpan.FromMinutes(5),
            "/api/debloat/purge" or "/api/cleaner/purge-extended" or "/api/cleaner/delete-selected" or "/api/disk/analyze" or "/api/disk/duplicates" => TimeSpan.FromSeconds(120),
            "/api/debloat/scan" or "/api/cleaner/extended-scan" or "/api/cleaner/preview" or "/api/software/upgrades" or "/api/snapshot/create" or "/api/snapshot/restore" or "/api/diagnostics/repair" or "/api/ai/diagnose" => TimeSpan.FromSeconds(60),
            "/api/drivers" or "/api/drivers/check-updates" or "/api/games/discover" or "/api/network/throughput" or "/api/network/diagnostics" or "/api/network/game-targets" or "/api/network/dns-benchmark" or "/api/network/apply-dns" or "/api/network/apply-tcp-gaming" or "/api/network/apply-latency-tweak" or "/api/software/installed" or "/api/security/posture" or "/api/disk/smart" => TimeSpan.FromSeconds(45),
            "/api/tweaks/inspect" or "/api/diagnostics/system-doctor" or "/api/processes/monitor" or "/api/startup/list" or "/api/privacy/inspect" or "/api/peripherals/devices" => TimeSpan.FromSeconds(30),
            _ => TimeSpan.FromSeconds(15)
        };

        timeoutCts.CancelAfter(requestTimeout);
        await HandleRequestAsync(context, timeoutCts.Token);
    }

    /// <summary>
    /// Validates Host header against loopback bindings on the active port.
    /// </summary>
    public bool ValidateHostHeader(string? hostHeader)
    {
        if (string.IsNullOrWhiteSpace(hostHeader)) return false;
        string trimmed = hostHeader.Trim();
        return string.Equals(trimmed, $"127.0.0.1:{Port}", StringComparison.OrdinalIgnoreCase) ||
               string.Equals(trimmed, $"localhost:{Port}", StringComparison.OrdinalIgnoreCase) ||
               string.Equals(trimmed, "127.0.0.1", StringComparison.OrdinalIgnoreCase) ||
               string.Equals(trimmed, "localhost", StringComparison.OrdinalIgnoreCase);
    }

    private static readonly string[] AllowedClientIdentifiers = new[]
    {
        ExpectedLocalClientHeader,
        "PCControl-WPF/2.1",
        "PCControl-WPF/2.5",
        "PCControl-WebBridge/2.1",
        "PCControl-WebBridge/2.5"
    };

    /// <summary>
    /// Enforces strict Origin validation for browser callers and anti-replay client proof for local WPF callers without Origin.
    /// </summary>
    public (bool IsValid, string? ErrorReason) ValidateOriginAndClientPolicy(
        string? originHeader,
        string? clientHeader,
        string? timestampHeader,
        string? nonceHeader)
    {
        bool ok = ValidateOriginAndClientPolicy(originHeader, clientHeader, timestampHeader, nonceHeader, out string? errorCode);
        return (ok, errorCode);
    }

    /// <summary>
    /// Enforces strict Origin validation for browser callers and anti-replay client proof for local WPF callers without Origin.
    /// Rejects requests with missing Origin unless valid X-PCControl-Client, X-PCControl-Timestamp, and X-PCControl-Nonce are supplied.
    /// </summary>
    public bool ValidateOriginAndClientPolicy(
        string? originHeader,
        string? clientHeader,
        string? timestampHeader,
        string? nonceHeader,
        out string? errorCode)
    {
        errorCode = null;
        PruneExpiredNonces();

        // Case A: Origin header is present (Browser / WebView caller)
        if (!string.IsNullOrWhiteSpace(originHeader))
        {
            bool isAllowedOrigin = AllowedOrigins.Any(o => string.Equals(o, originHeader.Trim(), StringComparison.OrdinalIgnoreCase));
            if (!isAllowedOrigin)
            {
                errorCode = "ORIGIN_FORBIDDEN";
                return false;
            }

            // If nonce is also provided by the browser client, validate anti-replay
            if (!string.IsNullOrWhiteSpace(nonceHeader))
            {
                if (!ValidateTimestampAndNonce(timestampHeader, nonceHeader, out errorCode))
                    return false;
            }
            return true;
        }

        // Case B: Origin header is absent — only permitted for legitimate local WPF client with explicit header + anti-replay nonce
        string trimmedClient = clientHeader?.Trim() ?? string.Empty;
        bool isAllowedClient = AllowedClientIdentifiers.Any(c => string.Equals(c, trimmedClient, StringComparison.Ordinal));
        if (!isAllowedClient)
        {
            errorCode = "MISSING_ORIGIN_OR_CLIENT_PROOF";
            return false;
        }

        if (!ValidateTimestampAndNonce(timestampHeader, nonceHeader, out errorCode))
        {
            return false;
        }

        return true;
    }

    /// <summary>
    /// Validates client identifier and cryptographic HMAC-SHA256 signature over HTTP method, path, timestamp, nonce, and body hash.
    /// </summary>
    public (bool IsValid, string? ErrorReason) ValidateRequestHmacSignature(
        string? clientHeader,
        string? signatureHeader,
        string httpMethod,
        string pathAndQuery,
        string? timestampHeader,
        string? nonceHeader,
        string? bodyContent)
    {
        string trimmedClient = clientHeader?.Trim() ?? string.Empty;
        if (!AllowedClientIdentifiers.Any(c => string.Equals(c, trimmedClient, StringComparison.Ordinal)))
        {
            return (false, "Identificador de cliente local inválido ou não autorizado.");
        }

        return ValidateRequestHmacSignature(
            httpMethod,
            pathAndQuery,
            timestampHeader,
            nonceHeader,
            bodyContent,
            signatureHeader
        );
    }

    /// <summary>
    /// Validates the cryptographic HMAC-SHA256 signature over HTTP method, path, timestamp, nonce, and body hash.
    /// </summary>
    public (bool IsValid, string? ErrorReason) ValidateRequestHmacSignature(
        string httpMethod,
        string pathAndQuery,
        string? timestampHeader,
        string? nonceHeader,
        string? bodyContent,
        string? signatureHeader)
    {
        if (string.IsNullOrWhiteSpace(timestampHeader) || string.IsNullOrWhiteSpace(nonceHeader))
        {
            return (false, "MISSING_TIMESTAMP_OR_NONCE_FOR_SIGNATURE: Cabeçalhos de timestamp ou nonce ausentes.");
        }

        if (string.IsNullOrWhiteSpace(signatureHeader))
        {
            return (false, "MISSING_HMAC_SIGNATURE: Assinatura HMAC-SHA256 ausente.");
        }

        bool valid = IntegrityVerifier.VerifyRequestHmacSha256(
            SessionToken,
            httpMethod,
            pathAndQuery,
            timestampHeader,
            nonceHeader,
            bodyContent ?? string.Empty,
            signatureHeader
        );

        return valid
            ? (true, null)
            : (false, "INVALID_HMAC_SIGNATURE_TAMPERED_PAYLOAD: Assinatura HMAC-SHA256 inválida ou payload adulterado.");
    }

    public bool ValidateTimestampAndNonce(string? timestampHeader, string? nonceHeader, out string? errorCode)
    {
        errorCode = null;
        if (string.IsNullOrWhiteSpace(timestampHeader) || string.IsNullOrWhiteSpace(nonceHeader))
        {
            errorCode = "MISSING_ANTI_REPLAY_HEADERS";
            return false;
        }

        string cleanNonce = nonceHeader.Trim();
        if (cleanNonce.Length < 8 || cleanNonce.Length > 128)
        {
            errorCode = "INVALID_NONCE_FORMAT";
            return false;
        }

        DateTimeOffset requestTime;
        if (long.TryParse(timestampHeader.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out long unixSeconds))
        {
            // FromUnixTimeSeconds throws for values outside DateTimeOffset's
            // supported range. Treat hostile/out-of-range headers as invalid
            // input instead of allowing an exception to escape validation.
            if (unixSeconds < DateTimeOffset.MinValue.ToUnixTimeSeconds() ||
                unixSeconds > DateTimeOffset.MaxValue.ToUnixTimeSeconds())
            {
                errorCode = "INVALID_TIMESTAMP_FORMAT";
                return false;
            }

            requestTime = DateTimeOffset.FromUnixTimeSeconds(unixSeconds);
        }
        else if (!DateTimeOffset.TryParse(timestampHeader.Trim(), CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out requestTime))
        {
            errorCode = "INVALID_TIMESTAMP_FORMAT";
            return false;
        }

        double skewSeconds = Math.Abs((DateTimeOffset.UtcNow - requestTime).TotalSeconds);
        if (skewSeconds > 120.0)
        {
            errorCode = "TIMESTAMP_OUT_OF_WINDOW";
            return false;
        }

        if (!_usedNonces.TryAdd(cleanNonce, DateTimeOffset.UtcNow))
        {
            errorCode = "REPLAY_DETECTED_NONCE_REUSED";
            return false;
        }

        return true;
    }

    private void PruneExpiredNonces()
    {
        var cutoff = DateTimeOffset.UtcNow.AddMinutes(-2);
        foreach (var kvp in _usedNonces)
        {
            if (kvp.Value < cutoff)
            {
                _usedNonces.TryRemove(kvp.Key, out _);
            }
        }
    }

    private async Task HandleRequestAsync(HttpListenerContext context, CancellationToken cancellationToken)
    {
        var req = context.Request;
        var res = context.Response;

        try
        {
            // 1. Strict Loopback Address Validation
            if (req.RemoteEndPoint == null || !IPAddress.IsLoopback(req.RemoteEndPoint.Address))
            {
                WriteAuditLog("SECURITY_REJECT", $"Non-loopback request blocked from {req.RemoteEndPoint?.Address}");
                await SendJsonAsync(res, new { error = "LOOPBACK_ONLY", message = "Access restricted to 127.0.0.1 loopback." }, 403);
                return;
            }

            // 2. Host Header Validation (Prevents DNS Rebinding attacks)
            string hostHeader = req.UserHostName ?? string.Empty;
            if (!ValidateHostHeader(hostHeader))
            {
                WriteAuditLog("SECURITY_REJECT", $"Invalid Host header blocked: {hostHeader}");
                await SendJsonAsync(res, new { error = "INVALID_HOST_HEADER", message = "Host header must match loopback interface." }, 403);
                return;
            }

            // 3. Strict Origin & Local Client Anti-Replay Policy (Never uses wildcard CORS)
            string? origin = req.Headers["Origin"];
            string? clientHeader = req.Headers["X-PCControl-Client"];
            string? timestampHeader = req.Headers["X-PCControl-Timestamp"];
            string? nonceHeader = req.Headers["X-PCControl-Nonce"];
            string? signatureHeader = req.Headers["X-PCControl-Signature"];

            var path = req.Url?.AbsolutePath.ToLowerInvariant() ?? "";

            if (!string.IsNullOrEmpty(origin))
            {
                bool isOAuthCallbackRoute = path == "/api/auth/google/complete";
                bool isOriginAllowed = AllowedOrigins.Any(o => string.Equals(o, origin, StringComparison.OrdinalIgnoreCase)) ||
                    (isOAuthCallbackRoute && IsAllowedOAuthCallbackOrigin(origin));
                if (!isOriginAllowed)
                {
                    WriteAuditLog("SECURITY_REJECT", $"Unauthorized Origin blocked: {origin}");
                    await SendJsonAsync(res, new { error = "ORIGIN_FORBIDDEN", message = "Origin is not authorized." }, 403);
                    return;
                }
                res.AddHeader("Access-Control-Allow-Origin", origin);
                res.AddHeader("Vary", "Origin");
            }

            res.AddHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
            res.AddHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-PCControl-Client, X-PCControl-Timestamp, X-PCControl-Nonce, X-PCControl-Signature");
            res.AddHeader("Access-Control-Allow-Private-Network", "true");

            if (req.HttpMethod == "OPTIONS")
            {
                res.StatusCode = 204;
                res.Close();
                return;
            }

            // 4. Rate Limiting (exempt lightweight heartbeat/telemetry endpoints so the UI never falsely disconnects)
            bool isHeartbeatOrTelemetry = req.HttpMethod == "GET" && (path == "/api/status" || path == "/api/telemetry" || path == "/api/auth/google/poll");
            if (!isHeartbeatOrTelemetry && !CheckRateLimit())
            {
                WriteAuditLog("RATE_LIMIT", "Too many requests per minute.");
                await SendJsonAsync(res, new { error = "RATE_LIMIT_EXCEEDED", message = "Request rate limit exceeded." }, 429);
                return;
            }

            // Self-hosted loopback static asset delivery for the desktop Google OAuth bridge
            if (req.HttpMethod == "GET" && !path.StartsWith("/api/", StringComparison.OrdinalIgnoreCase))
            {
                if (await TryServeDesktopAuthBridgeAssetAsync(req, res, path, cancellationToken))
                {
                    return;
                }
            }

            // RFC 8252 top-level navigation loopback callback (bypasses browser HTTPS->HTTP Private Network Access fetch blocks)
            if (path == "/api/auth/google/callback" && req.HttpMethod == "GET")
            {
                string state = (req.QueryString["state"] ?? "").Trim();
                string? idToken = req.QueryString["idToken"];
                string? accessToken = req.QueryString["accessToken"];
                string? email = req.QueryString["email"];
                string? displayName = req.QueryString["displayName"];
                string? photoUrl = req.QueryString["photoURL"];

                var (ok, statusCode, _) = CompleteGoogleAuthSession(state, idToken, accessToken, email, displayName, photoUrl);
                string html = ok
                    ? "<!doctype html><html lang='pt-BR'><head><meta charset='utf-8'/><title>PC Control Ultimate - Login Google</title></head><body style='background:#08090e;color:#f8fafc;font-family:Segoe UI,system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0'><div style='max-width:440px;padding:28px;border-radius:16px;background:#0f121b;border:1px solid rgba(168,85,247,0.4);text-align:center'><h2 style='color:#c084fc;margin:0 0 10px'>Login Google Concluído!</h2><p style='color:#cbd5e1;font-size:14px;line-height:1.5'>Sua Conta Google foi vinculada com sucesso ao <strong>PC Control Ultimate</strong>. Você já pode fechar esta guia e voltar para o aplicativo.</p></div></body></html>"
                    : "<!doctype html><html lang='pt-BR'><head><meta charset='utf-8'/><title>PC Control Ultimate - Sessão Expirada</title></head><body style='background:#08090e;color:#f8fafc;font-family:Segoe UI,system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0'><div style='max-width:440px;padding:28px;border-radius:16px;background:#0f121b;border:1px solid rgba(244,63,94,0.4);text-align:center'><h2 style='color:#fb7185;margin:0 0 10px'>Sessão de Login Expirada</h2><p style='color:#cbd5e1;font-size:14px;line-height:1.5'>Volte ao PC Control Ultimate e clique novamente em Entrar com Google.</p></div></body></html>";
                byte[] htmlBytes = Encoding.UTF8.GetBytes(html);
                res.StatusCode = statusCode;
                res.ContentType = "text/html; charset=utf-8";
                res.ContentLength64 = htmlBytes.Length;
                await res.OutputStream.WriteAsync(htmlBytes, cancellationToken);
                res.Close();
                return;
            }

            // One-time-state Google OAuth loopback completion endpoint
            if (path == "/api/auth/google/complete" && req.HttpMethod == "POST")
            {
                if (!string.IsNullOrWhiteSpace(origin) && !string.Equals(origin, "null", StringComparison.OrdinalIgnoreCase) && !IsAllowedOAuthCallbackOrigin(origin))
                {
                    await SendJsonAsync(res, new { success = false, error = "OAUTH_ORIGIN_FORBIDDEN" }, 403);
                    return;
                }

                string oauthBody = await ReadBoundedBodyAsync(req, cancellationToken);
                using var oauthDoc = JsonDocument.Parse(string.IsNullOrWhiteSpace(oauthBody) ? "{}" : oauthBody);
                string state = oauthDoc.RootElement.TryGetProperty("state", out var stateEl) ? (stateEl.GetString() ?? "").Trim() : "";
                string? idToken = oauthDoc.RootElement.TryGetProperty("idToken", out var idEl) ? idEl.GetString() : null;
                string? accessToken = oauthDoc.RootElement.TryGetProperty("accessToken", out var accEl) ? accEl.GetString() : null;
                string? email = oauthDoc.RootElement.TryGetProperty("email", out var emEl) ? emEl.GetString() : null;
                string? displayName = oauthDoc.RootElement.TryGetProperty("displayName", out var dnEl) ? dnEl.GetString() : null;
                string? photoUrl = oauthDoc.RootElement.TryGetProperty("photoURL", out var phEl) ? phEl.GetString() : null;

                var (_, statusCode, payload) = CompleteGoogleAuthSession(state, idToken, accessToken, email, displayName, photoUrl);
                await SendJsonAsync(res, payload, statusCode);
                return;
            }

            // Endpoint: GET /api/status (Reports real authentication and DPAPI/ACL state without exposing sensitive tokens)
            if (path == "/api/status" && req.HttpMethod == "GET")
            {
                bool isAuth = IsAuthenticated(req);
                var status = new
                {
                    version = "2.5.0",
                    os = Environment.OSVersion.ToString(),
                    isElevated = UacElevationBridge.IsRunningAsAdministrator(),
                    isPortable = PCControlUltimate.Core.AppDataDirectoryResolver.IsPortable,
                    isAuthenticated = isAuth,
                    authenticated = isAuth,
                    isTokenDpapiProtected = TokenProtectionStatus.DpapiProtected,
                    isTokenAclRestricted = TokenProtectionStatus.AclRestricted,
                    hmacSigningSupported = true,
                    tokenProtectionNotice = TokenProtectionStatus.ErrorMessage,
                    timestamp = DateTime.UtcNow
                };
                await SendJsonAsync(res, status);
                return;
            }

            // Security Rule: /api/auth/token NEVER exposes the token over HTTP
            if (path == "/api/auth/token")
            {
                WriteAuditLog("SECURITY_REJECT", "Blocked attempt to read /api/auth/token over HTTP.");
                await SendJsonAsync(res, new
                {
                    error = "DIRECT_TOKEN_EXPOSURE_DISABLED",
                    message = "Session token is protected via Windows DPAPI and never exposed over HTTP."
                }, 401);
                return;
            }

            // 5. All other endpoints require valid Bearer token authentication
            if (!IsAuthenticated(req))
            {
                WriteAuditLog("UNAUTHORIZED_ACCESS", $"Unauthenticated call blocked on {req.HttpMethod} {path}");
                await SendJsonAsync(res, new
                {
                    error = "UNAUTHORIZED_AGENT_ACCESS",
                    message = "Valid DPAPI-protected Bearer session token is required."
                }, 401);
                return;
            }

            // 6. Validate Origin / Local Client Anti-Replay Policy for all authenticated operations
            if (!ValidateOriginAndClientPolicy(origin, clientHeader, timestampHeader, nonceHeader, out string? policyErr))
            {
                WriteAuditLog("SECURITY_REJECT_POLICY", $"Blocked {req.HttpMethod} {path}: {policyErr}");
                await SendJsonAsync(res, new
                {
                    error = policyErr ?? "ORIGIN_OR_ANTI_REPLAY_FAILED",
                    message = "Request rejected by Origin / Local Client Anti-Replay security policy."
                }, 403);
                return;
            }

            // 7. Anti-CSRF & Payload Size Validation for POST requests
            if (req.HttpMethod == "POST")
            {
                string contentType = req.ContentType ?? string.Empty;
                if (!contentType.StartsWith("application/json", StringComparison.OrdinalIgnoreCase))
                {
                    await SendJsonAsync(res, new { error = "INVALID_CONTENT_TYPE", message = "Content-Type must be application/json." }, 415);
                    return;
                }

                if (req.ContentLength64 > MaxRequestBodyBytes)
                {
                    await SendJsonAsync(res, new { error = "PAYLOAD_TOO_LARGE", message = "Payload exceeds 64 KB limit." }, 413);
                    return;
                }
            }

            // Read-Only Authenticated Routes
            if (path == "/api/telemetry" && req.HttpMethod == "GET")
            {
                if (_hardwareMonitor == null)
                {
                    await SendJsonAsync(res, new { available = false, error = "HardwareMonitorService not initialized." });
                    return;
                }
                var snapshot = await _hardwareMonitor.CaptureSnapshotAsync();
                await SendJsonAsync(res, snapshot);
                return;
            }

            if (path == "/api/hardware/thermal-driver-status" && req.HttpMethod == "GET")
            {
                bool installed = LibreHardwareMonitorWrapper.IsPawnIoInstalled();
                bool isAdmin = UacElevationBridge.IsRunningAsAdministrator();
                await SendJsonAsync(res, new
                {
                    success = true,
                    pawnIoInstalled = installed,
                    isElevated = isAdmin,
                    message = installed
                        ? "Driver térmico PawnIO instalado."
                        : "Driver térmico PawnIO não detectado (necessário para temperatura de CPUs Intel e AMD no Windows 10/11)."
                });
                return;
            }

            if (path == "/api/display/info" && req.HttpMethod == "GET")
            {
                var disp = DisplaySettingsService.GetPrimaryDisplayInfo();
                await SendJsonAsync(res, disp);
                return;
            }

            if (path == "/api/peripherals/devices" && req.HttpMethod == "GET")
            {
                var peripherals = await Task.Run(() => DisplaySettingsService.GetConnectedPeripherals(), cancellationToken);
                await SendJsonAsync(res, peripherals);
                return;
            }

            if (path == "/api/drivers" && req.HttpMethod == "GET")
            {
                var drivers = DriverScannerService.QuerySignedDrivers();
                await SendJsonAsync(res, new
                {
                    policyNotice = DriverScannerService.ModulePolicyNotice,
                    scanError = DriverScannerService.LastError,
                    drivers
                });
                return;
            }

            if (path == "/api/drivers/check-updates" && req.HttpMethod == "GET")
            {
                var report = await Task.Run(() => DriverScannerService.CheckOfficialDriverUpdates(), cancellationToken);
                await SendJsonAsync(res, report);
                return;
            }

            if (path == "/api/network/game-targets" && req.HttpMethod == "GET")
            {
                // Only closed-catalog game IDs are accepted; arbitrary hostnames are never supplied by the client.
                string rawGameIds = req.QueryString["games"] ?? string.Empty;
                string[] gameIds = rawGameIds.Split(
                    ',',
                    StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries
                );
                var gameMeasurements = await _networkDiagnostics.MeasureGameReferenceTargetsAsync(gameIds, cancellationToken);
                await SendJsonAsync(res, gameMeasurements);
                return;
            }

            if (path == "/api/network/diagnostics" && req.HttpMethod == "GET")
            {
                var netDiag = await _networkDiagnostics.RunRealDiagnosticsAsync(cancellationToken);
                await SendJsonAsync(res, netDiag);
                return;
            }

            if (path == "/api/network/throughput" && req.HttpMethod == "GET")
            {
                var throughput = await _networkDiagnostics.MeasureExternalThroughputAsync(cancellationToken);
                await SendJsonAsync(res, throughput);
                return;
            }

            if (path == "/api/network/dns-benchmark" && req.HttpMethod == "GET")
            {
                var dnsReport = await _networkDiagnostics.BenchmarkDnsAndRoutesAsync(cancellationToken);
                await SendJsonAsync(res, dnsReport);
                return;
            }

            if (path == "/api/debloat/scan" && req.HttpMethod == "GET")
            {
                var d3d = DiskCleanerEngine.SimulateCategoryDryRun("cache-dx-shaders");
                var tempWin = DiskCleanerEngine.SimulateCategoryDryRun("temp-windows");
                var tempUser = DiskCleanerEngine.SimulateCategoryDryRun("temp-user");
                var softDist = DiskCleanerEngine.SimulateCategoryDryRun("update-cache");
                var prefetch = DiskCleanerEngine.SimulateCategoryDryRun("temp-prefetch");
                var deliveryOptimization = DiskCleanerEngine.SimulateCategoryDryRun("cache-delivery-optimization");
                var werQueue = DiskCleanerEngine.SimulateCategoryDryRun("wer-report-queue");
                var werArchive = DiskCleanerEngine.SimulateCategoryDryRun("wer-report-archive");

                await SendJsonAsync(res, new
                {
                    isEstimateOnly = true,
                    d3dCacheBytes = d3d.EstimatedBytes,
                    tempWindowsBytes = tempWin.EstimatedBytes,
                    tempUserBytes = tempUser.EstimatedBytes,
                    softwareDistributionBytes = softDist.EstimatedBytes,
                    prefetchBytes = prefetch.EstimatedBytes,
                    deliveryOptimizationBytes = deliveryOptimization.EstimatedBytes,
                    werQueueBytes = werQueue.EstimatedBytes,
                    werArchiveBytes = werArchive.EstimatedBytes,
                    categories = new[] { d3d, tempWin, tempUser, softDist, prefetch, deliveryOptimization, werQueue, werArchive }
                });
                return;
            }

            if (path == "/api/snapshot/list" && req.HttpMethod == "GET")
            {
                var backups = RegistrySnapshotEngine.ListBackups();
                await SendJsonAsync(res, new { backups });
                return;
            }

            if (path == "/api/snapshot/inspect" && req.HttpMethod == "GET")
            {
                string? targetPath = req.QueryString["path"] ?? req.QueryString["id"];
                if (string.IsNullOrWhiteSpace(targetPath))
                {
                    await SendJsonAsync(res, new { success = false, error = "Snapshot path or ID is required." }, 400);
                    return;
                }

                var manifest = RegistrySnapshotEngine.InspectBackup(targetPath);
                if (manifest == null)
                {
                    await SendJsonAsync(res, new { success = false, error = "Backup file not found or unreadable." }, 404);
                    return;
                }

                var (isValid, checksum, verifyErr) = RegistrySnapshotEngine.VerifyBackupIntegrity(targetPath);
                await SendJsonAsync(res, new
                {
                    success = true,
                    isValid,
                    checksum,
                    verificationError = verifyErr,
                    manifest
                });
                return;
            }

            if (path == "/api/snapshot/verify" && req.HttpMethod == "GET")
            {
                string? targetPath = req.QueryString["path"] ?? req.QueryString["id"];
                if (string.IsNullOrWhiteSpace(targetPath))
                {
                    await SendJsonAsync(res, new { success = false, isValid = false, error = "Path is required" }, 400);
                    return;
                }

                var (isValid, checksum, err) = RegistrySnapshotEngine.VerifyBackupIntegrity(targetPath);
                await SendJsonAsync(res, new { success = isValid, isValid, checksum, error = err }, isValid ? 200 : 422);
                return;
            }

            if (path == "/api/games/discover" && req.HttpMethod == "GET")
            {
                bool forceRefresh = string.Equals(req.QueryString["force"], "1", StringComparison.OrdinalIgnoreCase) ||
                                    string.Equals(req.QueryString["force"], "true", StringComparison.OrdinalIgnoreCase);

                IReadOnlyList<InstalledGameEntry>? cached = null;
                if (!forceRefresh)
                {
                    lock (_gameCacheLock)
                    {
                        if (_cachedDiscoveredGames != null &&
                            (DateTimeOffset.UtcNow - _cachedDiscoveredGamesAtUtc) < TimeSpan.FromSeconds(45))
                        {
                            cached = _cachedDiscoveredGames;
                        }
                    }
                }

                if (cached != null)
                {
                    await SendJsonAsync(res, new { games = cached, cached = true, scannedAtUtc = _cachedDiscoveredGamesAtUtc.ToString("O"), scope = "Supported launcher manifests and registered game catalogs; no full-disk scan." });
                    return;
                }

                var rawGames = await Task.Run(() => GameNetworkAcceleratorService.DiscoverInstalledGames(), cancellationToken);
                var enrichedGames = await GameNetworkAcceleratorService.EnrichGameCoversAsync(rawGames, cancellationToken);
                lock (_gameCacheLock)
                {
                    _cachedDiscoveredGames = enrichedGames;
                    _cachedDiscoveredGamesAtUtc = DateTimeOffset.UtcNow;
                }
                await SendJsonAsync(res, new { games = enrichedGames, cached = false, scannedAtUtc = DateTime.UtcNow.ToString("O"), scope = "Supported launcher manifests and registered game catalogs; no full-disk scan." });
                return;
            }

            if (path == "/api/games/cover" && req.HttpMethod == "GET")
            {
                string? titleQuery = req.QueryString["title"];
                string? appIdQuery = req.QueryString["appId"];
                string? coverUrl = await GameNetworkAcceleratorService.ResolveSingleGameCoverAsync(titleQuery, appIdQuery, cancellationToken);
                await SendJsonAsync(res, new
                {
                    success = !string.IsNullOrWhiteSpace(coverUrl),
                    coverImageUrl = coverUrl ?? string.Empty
                });
                return;
            }

            if (path == "/api/presentmon/processes" && req.HttpMethod == "GET")
            {
                var processes = PresentMonSessionParser.ListAvailableProcesses();
                var (installed, binPath, version) = PresentMonSessionParser.CheckPresentMonInstallation();
                await SendJsonAsync(res, new
                {
                    presentMonInstalled = installed,
                    presentMonPath = binPath,
                    presentMonVersion = version,
                    processes
                });
                return;
            }

            if (path == "/api/presentmon/history" && req.HttpMethod == "GET")
            {
                var history = PresentMonSessionParser.GetSessionHistory();
                await SendJsonAsync(res, new { sessions = history });
                return;
            }

            if (path == "/api/diagnostics/audit" && req.HttpMethod == "GET")
            {
                await SendJsonAsync(res, new
                {
                    agentAuditEvents = GetAuditEvents(),
                    registryAuditLogs = RegistryOptimizer.GetAuditLogs(),
                    stateLedgerEntries = RegistryStateLedger.GetAllEntries()
                });
                return;
            }

            if (path == "/api/diagnostics/system-doctor" && req.HttpMethod == "GET")
            {
                HardwareSnapshot snapshot;
                if (_hardwareMonitor != null)
                {
                    snapshot = await _hardwareMonitor.CaptureSnapshotAsync();
                }
                else
                {
                    snapshot = new HardwareSnapshot(
                        DateTime.UtcNow, null, null, null, null, null, null, null, null,
                        Array.Empty<SensorDataPoint>(),
                        MonitorStatus: SensorReadingStatus.ReadingUnavailable,
                        DiagnosticMessage: "HardwareMonitorService not initialized.");
                }

                var doctorReport = await _systemDoctor.RunComprehensiveAuditAsync(
                    snapshot,
                    isRunningAsAdminOverride: UacElevationBridge.IsRunningAsAdministrator(),
                    cancellationToken: cancellationToken);

                IReadOnlyList<EvidenceBasedRecommendation> recommendations = Array.Empty<EvidenceBasedRecommendation>();
                UniversalHardwareReport? universalReport = null;
                if (_hardwareMonitor != null)
                {
                    try
                    {
                        var universalEngine = new UniversalHardwareEngine(_hardwareMonitor);
                        universalReport = await universalEngine.BuildUniversalReportAsync(
                            existingSnapshot: snapshot,
                            isRunningAsAdminOverride: UacElevationBridge.IsRunningAsAdministrator(),
                            cancellationToken: cancellationToken);
                        recommendations = _recommendationEngine.GenerateRecommendations(
                            universalReport,
                            networkReport: null,
                            doctorReport: doctorReport);
                    }
                    catch { }
                }

                WindowsEnvironmentProfile? compatibilityProfile = null;
                if (OperatingSystem.IsWindows())
                {
                    try
                    {
                        var compatEngine = new WindowsCompatibilityEngine();
                        compatibilityProfile = compatEngine.DetectEnvironment();
                    }
                    catch { }
                }

                await SendJsonAsync(res, new
                {
                    success = true,
                    report = doctorReport,
                    recommendations,
                    detectedProfile = universalReport?.DetectedProfile.ToString(),
                    profileJustification = universalReport?.ProfileJustification,
                    compatibilityProfile
                });
                return;
            }

            // Read-only Registry inspection is authenticated but does not enter the mutation lock
            // or accept any client-supplied path/value. Only the closed backend catalog is inspected.
            if (path == "/api/tweaks/inspect" && req.HttpMethod == "GET")
            {
                var inspections = RegistryOptimizer.Catalog.Values
                    .OrderBy(def => def.TweakId, StringComparer.OrdinalIgnoreCase)
                    .Select(def =>
                    {
                        RegistryTweakInspectionResult inspection = RegistryOptimizer.InspectCatalogTweak(def.TweakId);
                        LedgerValidationResult restore = RegistryStateLedger.ResolveTrustedRestoreEntry(def.TweakId);
                        return new
                        {
                            tweakId = def.TweakId,
                            state = inspection.State,
                            isUndeterminable = inspection.IsUndeterminable,
                            currentValue = inspection.CurrentValue,
                            actualValueKind = inspection.ActualValueKind?.ToString(),
                            expectedValueKind = def.ValueKind.ToString(),
                            absenceKind = inspection.AbsenceKind,
                            diagnosticDetail = inspection.DiagnosticDetail,
                            recommendedValue = def.RecommendedValue,
                            canApply = string.Equals(inspection.State, "Inativo", StringComparison.OrdinalIgnoreCase)
                                && !inspection.IsUndeterminable,
                            canRestore = string.Equals(inspection.State, "Ativo", StringComparison.OrdinalIgnoreCase)
                                && restore.IsValid
                        };
                    })
                    .ToArray();

                await SendJsonAsync(res, new { success = true, count = inspections.Length, inspections });
                return;
            }

            // Kudu-Inspired Read-Only Routes (Blocks A-I)
            if (path == "/api/cleaner/extended-scan" && req.HttpMethod == "GET")
            {
                var categories = await Task.Run(() => SmartCleanerAndDiskAnalyzerService.ScanAllExtendedCategories(cancellationToken: cancellationToken), cancellationToken);
                await SendJsonAsync(res, new { success = true, categories });
                return;
            }

            if (path == "/api/cleaner/preview" && req.HttpMethod == "GET")
            {
                string categoryKey = req.QueryString["category"] ?? string.Empty;
                int maxItems = int.TryParse(req.QueryString["limit"], out int lim) ? lim : 150;
                var files = await Task.Run(() => SmartCleanerAndDiskAnalyzerService.PreviewCategoryFiles(categoryKey, maxItems), cancellationToken);
                await SendJsonAsync(res, new { success = true, categoryKey, files });
                return;
            }

            if (path == "/api/cleaner/exclusions" && req.HttpMethod == "GET")
            {
                await SendJsonAsync(res, new { success = true, exclusions = SmartCleanerAndDiskAnalyzerService.GetExclusions() });
                return;
            }

            if (path == "/api/cleaner/receipts" && req.HttpMethod == "GET")
            {
                await SendJsonAsync(res, new { success = true, receipts = SmartCleanerAndDiskAnalyzerService.GetCleanupHistory() });
                return;
            }

            if (path == "/api/disk/overview" && req.HttpMethod == "GET")
            {
                var volumes = SmartCleanerAndDiskAnalyzerService.AnalyzeStorageOverview(recordHistory: true);
                var history = SmartCleanerAndDiskAnalyzerService.GetDiskUsageHistory();
                await SendJsonAsync(res, new { success = true, volumes, history });
                return;
            }

            if (path == "/api/disk/analyze" && req.HttpMethod == "GET")
            {
                string rootPath = req.QueryString["path"] ?? Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
                long thresholdMb = long.TryParse(req.QueryString["largeMb"], out long mb) && mb > 0 ? mb : 100;
                var report = await Task.Run(() => SmartCleanerAndDiskAnalyzerService.AnalyzeDirectorySpace(
                    rootPath, maxDepth: 4, largeFileThresholdBytes: thresholdMb * 1024L * 1024L, cancellationToken: cancellationToken), cancellationToken);
                await SendJsonAsync(res, new { success = true, report });
                return;
            }

            if (path == "/api/disk/duplicates" && req.HttpMethod == "GET")
            {
                string rootPath = req.QueryString["path"] ?? Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
                long minMb = long.TryParse(req.QueryString["minMb"], out long mb) && mb > 0 ? mb : 1;
                var groups = await Task.Run(() => SmartCleanerAndDiskAnalyzerService.FindDuplicateFiles(
                    rootPath, minSizeBytes: minMb * 1024L * 1024L, cancellationToken: cancellationToken), cancellationToken);
                await SendJsonAsync(res, new { success = true, rootPath, groups });
                return;
            }

            if (path == "/api/disk/smart" && req.HttpMethod == "GET")
            {
                var disks = await Task.Run(() => ProcessAndSmartMonitorService.QueryDiskSmartHealth(), cancellationToken);
                await SendJsonAsync(res, new { success = true, disks });
                return;
            }

            if (path == "/api/processes/monitor" && req.HttpMethod == "GET")
            {
                int limit = int.TryParse(req.QueryString["limit"], out int lim) ? lim : 35;
                var processes = await ProcessAndSmartMonitorService.CaptureTopProcessesAsync(limit, cancellationToken);
                await SendJsonAsync(res, new { success = true, processes, sampledAtUtc = DateTime.UtcNow });
                return;
            }

            if (path == "/api/startup/list" && req.HttpMethod == "GET")
            {
                var items = await Task.Run(() => StartupManagerService.DiscoverStartupItems(), cancellationToken);
                await SendJsonAsync(res, new { success = true, items });
                return;
            }

            if (path == "/api/privacy/inspect" && req.HttpMethod == "GET")
            {
                var settings = await Task.Run(() => PrivacyAndSecurityAuditService.InspectPrivacySettings(), cancellationToken);
                await SendJsonAsync(res, new { success = true, settings });
                return;
            }

            if (path == "/api/security/posture" && req.HttpMethod == "GET")
            {
                var report = await PrivacyAndSecurityAuditService.AuditSecurityPostureAsync(cancellationToken);
                await SendJsonAsync(res, new { success = true, report });
                return;
            }

            if (path == "/api/gamemode/status" && req.HttpMethod == "GET")
            {
                var session = GameModeSessionService.GetCurrentSession();
                var candidates = await Task.Run(() => GameModeSessionService.IdentifyNonEssentialBackgroundProcesses(), cancellationToken);
                await SendJsonAsync(res, new { success = true, session, backgroundCandidates = candidates });
                return;
            }

            if (path == "/api/software/installed" && req.HttpMethod == "GET")
            {
                var programs = await Task.Run(() => InstalledSoftwareAndUpdatesService.DiscoverInstalledPrograms(), cancellationToken);
                await SendJsonAsync(res, new { success = true, programs });
                return;
            }

            if (path == "/api/software/upgrades" && req.HttpMethod == "GET")
            {
                var report = await InstalledSoftwareAndUpdatesService.CheckWingetUpgradesAsync(cancellationToken);
                await SendJsonAsync(res, new { success = true, report });
                return;
            }

            if (path == "/api/history/unified" && req.HttpMethod == "GET")
            {
                await SendJsonAsync(res, new
                {
                    success = true,
                    history = UnifiedHistoryAndSchedulerService.GetUnifiedHistory(),
                    cleanupReceipts = SmartCleanerAndDiskAnalyzerService.GetCleanupHistory()
                });
                return;
            }

            if (path == "/api/scheduler/tasks" && req.HttpMethod == "GET")
            {
                await SendJsonAsync(res, new { success = true, tasks = UnifiedHistoryAndSchedulerService.GetScheduledTasks() });
                return;
            }

            if (path == "/api/auth/google/poll" && req.HttpMethod == "GET")
            {
                PruneExpiredGoogleAuthSessions();
                string state = (req.QueryString["state"] ?? string.Empty).Trim();
                if (string.IsNullOrWhiteSpace(state) || !_googleAuthSessions.TryGetValue(state, out var session))
                {
                    await SendJsonAsync(res, new { status = "expired" });
                    return;
                }

                if (!session.Completed)
                {
                    await SendJsonAsync(res, new { status = "pending" });
                    return;
                }

                // Consume session immediately so credentials are delivered only once
                _googleAuthSessions.TryRemove(state, out _);
                await SendJsonAsync(res, new
                {
                    status = "completed",
                    idToken = session.IdToken,
                    accessToken = session.AccessToken,
                    email = session.Email,
                    displayName = session.DisplayName,
                    photoURL = session.PhotoUrl
                });
                return;
            }

            // Mutating Routes Protected by Mutual Exclusion Lock and Cryptographic HMAC-SHA256 Verification
            if (req.HttpMethod == "POST")
            {
                await _mutationLock.WaitAsync(cancellationToken);
                try
                {
                    var body = await ReadBoundedBodyAsync(req, cancellationToken);

                    // Etapa 8: Verify cryptographic HMAC-SHA256 request signature for native WPF calls (and whenever X-PCControl-Signature is supplied)
                    if (string.IsNullOrWhiteSpace(origin) || !string.IsNullOrWhiteSpace(signatureHeader))
                    {
                        string pathAndQuery = req.Url?.PathAndQuery ?? path;
                        var (sigValid, sigErr) = ValidateRequestHmacSignature(
                            req.HttpMethod,
                            pathAndQuery,
                            timestampHeader,
                            nonceHeader,
                            body,
                            signatureHeader
                        );
                        if (!sigValid)
                        {
                            WriteAuditLog("SECURITY_REJECT_HMAC", $"Blocked {req.HttpMethod} {pathAndQuery}: {sigErr}");
                            await SendJsonAsync(res, new
                            {
                                success = false,
                                error = sigErr ?? "INVALID_HMAC_SIGNATURE",
                                message = "Assinatura criptográfica HMAC-SHA256 da requisição ausente ou inválida."
                            }, 403);
                            return;
                        }
                    }

                    using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(body) ? "{}" : body);

                    if (path == "/api/auth/google/start")
                    {
                        PruneExpiredGoogleAuthSessions();
                        byte[] stateBytes = new byte[24];
                        RandomNumberGenerator.Fill(stateBytes);
                        string state = Convert.ToHexString(stateBytes).ToLowerInvariant();

                        string requestedBase = doc.RootElement.TryGetProperty("authBaseUrl", out var baseEl)
                            ? (baseEl.GetString() ?? "").Trim().TrimEnd('/')
                            : string.Empty;
                        string webRoot = Path.Combine(AppContext.BaseDirectory, "wwwroot");
                        bool hasLocalWebRoot = File.Exists(Path.Combine(webRoot, "index.html"));

                        string bridgeBaseUrl;
                        int callbackPort = Port;

                        if (!string.IsNullOrWhiteSpace(requestedBase) && IsAllowedOAuthCallbackOrigin(requestedBase))
                        {
                            bridgeBaseUrl = requestedBase;
                        }
                        else if (hasLocalWebRoot)
                        {
                            // Always prefer the zero-admin TcpListener bridge bound to http://localhost:<port>
                            // because Firebase Auth authorizes "localhost" natively and rejects "127.0.0.1".
                            try
                            {
                                lock (_lifecycleLock)
                                {
                                    _oauthTcpBridge ??= new LocalhostOAuthTcpBridge(webRoot, CompleteGoogleAuthSession, WriteAuditLog);
                                    callbackPort = _oauthTcpBridge.EnsureStarted();
                                }
                                bridgeBaseUrl = $"http://localhost:{callbackPort}";
                            }
                            catch (Exception ex)
                            {
                                WriteAuditLog("OAUTH_BRIDGE_FALLBACK", $"TcpListener bridge failed: {ex.Message}");
                                bridgeBaseUrl = _localhostPrefixBound ? $"http://localhost:{Port}" : DefaultDesktopAuthBridgeBaseUrl;
                            }
                        }
                        else
                        {
                            bridgeBaseUrl = DefaultDesktopAuthBridgeBaseUrl;
                        }

                        _googleAuthSessions[state] = new DesktopGoogleAuthSession
                        {
                            State = state,
                            ExpiresAtUtc = DateTimeOffset.UtcNow.AddMinutes(5),
                            Completed = false
                        };

                        string launchUrl = $"{bridgeBaseUrl}/?desktop_auth=1&state={Uri.EscapeDataString(state)}&port={callbackPort}";
                        bool browserLaunched = false;
                        try
                        {
                            Process.Start(new ProcessStartInfo(launchUrl) { UseShellExecute = true });
                            browserLaunched = true;
                        }
                        catch (Exception ex)
                        {
                            WriteAuditLog("GOOGLE_AUTH_LAUNCH_WARN", $"Could not auto-launch browser: {ex.Message}");
                        }

                        WriteAuditLog("GOOGLE_AUTH_STARTED", $"Created loopback Google OAuth session on {bridgeBaseUrl}.");
                        await SendJsonAsync(res, new
                        {
                            success = true,
                            state,
                            launchUrl,
                            browserLaunched
                        });
                        return;
                    }

                    if (path == "/api/software/install")
                    {
                        string packageId = doc.RootElement.TryGetProperty("packageId", out var packageIdEl)
                            ? (packageIdEl.GetString() ?? "").Trim()
                            : "";
                        bool userConfirmed = doc.RootElement.TryGetProperty("userConfirmed", out var confirmEl)
                            && confirmEl.ValueKind == JsonValueKind.True;

                        if (string.IsNullOrWhiteSpace(packageId) || !userConfirmed)
                        {
                            await SendJsonAsync(res, new
                            {
                                success = false,
                                error = "EXPLICIT_INSTALL_CONFIRMATION_REQUIRED",
                                message = "Selecione um aplicativo do catálogo oficial e confirme a instalação antes de continuar."
                            }, 400);
                            return;
                        }

                        var installResult = await _softwareCenter.InstallPackageAsync(
                            packageId,
                            userConfirmed: true,
                            source: "winget",
                            cancellationToken: cancellationToken);

                        WriteAuditLog("SOFTWARE_INSTALL",
                            $"Package={installResult.PackageId} Success={installResult.Success} ExitCode={installResult.ExitCode} Status={installResult.Status}");

                        await SendJsonAsync(res, new
                        {
                            success = installResult.Success,
                            packageId = installResult.PackageId,
                            status = installResult.Status,
                            exitCode = installResult.ExitCode,
                            message = installResult.OutputLog,
                            signatureState = installResult.SignatureState.ToString()
                        }, installResult.Success ? 200 : 400);
                        return;
                    }

                    // CRITICAL SECURITY FIX: /api/tweaks/apply ONLY accepts a cataloged tweakId!
                    if (path == "/api/tweaks/apply")
                    {
                        string tweakId = doc.RootElement.TryGetProperty("tweakId", out var tidEl) ? (tidEl.GetString() ?? "") : "";
                        string? reqVal = doc.RootElement.TryGetProperty("targetValue", out var tvEl) && tvEl.ValueKind != JsonValueKind.Null
                            ? tvEl.ToString()
                            : null;

                        if (string.IsNullOrWhiteSpace(tweakId) || !RegistryOptimizer.Catalog.ContainsKey(tweakId))
                        {
                            WriteAuditLog("SECURITY_BLOCK_BYPASS", $"Rejected tweak apply with uncataloged tweakId='{tweakId}'");
                            await SendJsonAsync(res, new
                            {
                                success = false,
                                error = "CATALOG_TWEAK_ID_REQUIRED",
                                message = "Alterações genéricas no Registro são proibidas. Informe exclusivamente um tweakId existente no catálogo fechado."
                            }, 400);
                            return;
                        }

                        var opResult = RegistryOptimizer.ApplyCatalogTweak(tweakId, reqVal);
                        WriteAuditLog("TWEAK_APPLY", $"Tweak={tweakId} OpId={opResult.OperationId} Success={opResult.Success} Verified={opResult.VerifiedValue} Error={opResult.ErrorMessage}");

                        await SendJsonAsync(res, new
                        {
                            success = opResult.Success,
                            operationId = opResult.OperationId,
                            tweakId = opResult.TweakId,
                            previousValue = opResult.PreviousValue ?? "",
                            verifiedValue = opResult.VerifiedValue ?? "",
                            valueKind = opResult.ValueKind,
                            wasInitiallyAbsent = opResult.WasInitiallyAbsent,
                            keyCreatedByApp = opResult.KeyCreatedByApp,
                            error = opResult.ErrorMessage
                        });
                        return;
                    }

                    // CRITICAL SECURITY FIX (Etapa 2): /api/tweaks/restore NEVER trusts client-supplied originalValue, valueKind, wasInitiallyAbsent, or keyCreatedByApp!
                    // Restoration uses EXCLUSIVELY the backend's DPAPI+HMAC RegistryStateLedger or a verified backend snapshot.
                    if (path == "/api/tweaks/restore")
                    {
                        string tweakId = doc.RootElement.TryGetProperty("tweakId", out var tidEl) ? (tidEl.GetString() ?? "") : "";
                        string? operationId = doc.RootElement.TryGetProperty("operationId", out var opEl) ? opEl.GetString() : null;
                        string? snapshotId = doc.RootElement.TryGetProperty("snapshotId", out var snEl)
                            ? snEl.GetString()
                            : (doc.RootElement.TryGetProperty("snapshotPath", out var spEl) ? spEl.GetString() : null);

                        if (string.IsNullOrWhiteSpace(tweakId) || !RegistryOptimizer.Catalog.ContainsKey(tweakId))
                        {
                            WriteAuditLog("SECURITY_BLOCK_RESTORE", $"Rejected tweak restore for uncataloged item tweakId='{tweakId}'");
                            await SendJsonAsync(res, new
                            {
                                success = false,
                                verified = false,
                                error = "Operação bloqueada: a restauração deve referenciar um tweakId válido do catálogo fechado."
                            }, 400);
                            return;
                        }

                        // Reject any attempt by the client to inject arbitrary originalValue / valueKind / wasInitiallyAbsent / keyCreatedByApp
                        bool clientSentUntrustedFields =
                            (doc.RootElement.TryGetProperty("originalValue", out var ovEl) && ovEl.ValueKind != JsonValueKind.Null) ||
                            (doc.RootElement.TryGetProperty("valueKind", out var vkEl) && vkEl.ValueKind != JsonValueKind.Null) ||
                            (doc.RootElement.TryGetProperty("wasInitiallyAbsent", out var waEl) && waEl.ValueKind != JsonValueKind.Null) ||
                            (doc.RootElement.TryGetProperty("keyCreatedByApp", out var kcEl) && kcEl.ValueKind != JsonValueKind.Null);

                        if (clientSentUntrustedFields)
                        {
                            WriteAuditLog("SECURITY_BLOCK_CLIENT_RESTORE_PAYLOAD",
                                $"Blocked client attempt to supply untrusted originalValue/valueKind/wasInitiallyAbsent for tweakId='{tweakId}'");
                            await SendJsonAsync(res, new
                            {
                                success = false,
                                verified = false,
                                error = "CLIENT_ORIGINAL_STATE_FORBIDDEN",
                                message = "Violação de segurança bloqueada: o backend não aceita originalValue, valueKind, wasInitiallyAbsent ou keyCreatedByApp enviados pelo cliente. A restauração utiliza exclusivamente o Ledger DPAPI/HMAC do backend ou um Snapshot verificado."
                            }, 400);
                            return;
                        }

                        var restoreRes = RegistryOptimizer.RestoreCatalogTweakFromTrustedSource(tweakId, operationId, snapshotId);
                        WriteAuditLog("TWEAK_RESTORE", $"Tweak={tweakId} OpId={restoreRes.OperationId ?? operationId} Success={restoreRes.Success} Verified={restoreRes.VerifiedValue}");

                        await SendJsonAsync(res, new
                        {
                            success = restoreRes.Success,
                            verified = restoreRes.Success,
                            operationId = restoreRes.OperationId ?? operationId,
                            tweakId = restoreRes.TweakId,
                            verifiedValue = restoreRes.VerifiedValue,
                            error = restoreRes.ErrorMessage
                        }, restoreRes.Success ? 200 : 400);
                        return;
                    }

                    if (path == "/api/snapshot/create")
                    {
                        string desc = doc.RootElement.TryGetProperty("description", out var dEl) && !string.IsNullOrWhiteSpace(dEl.GetString())
                            ? dEl.GetString()!
                            : "Backup dos Ajustes Suportados pelo Aplicativo";
                        var snapshotResult = RegistrySnapshotEngine.CreateBackup(desc);
                        bool snapshotSuccess = false;
                        try
                        {
                            using var snapshotJson = JsonDocument.Parse(JsonSerializer.Serialize(snapshotResult));
                            snapshotSuccess = snapshotJson.RootElement.TryGetProperty("success", out var successElement) &&
                                successElement.ValueKind == JsonValueKind.True;
                        }
                        catch (JsonException) { }

                        WriteAuditLog("SNAPSHOT_CREATE",
                            $"Registry backup creation completed. Success={snapshotSuccess}.");
                        await SendJsonAsync(res, snapshotResult, snapshotSuccess ? 200 : 500);
                        return;
                    }

                    if (path == "/api/snapshot/restore")
                    {
                        string filePath = doc.RootElement.TryGetProperty("filePath", out var fpEl)
                            ? (fpEl.GetString() ?? "")
                            : (doc.RootElement.TryGetProperty("snapshotId", out var idEl) ? (idEl.GetString() ?? "") : "");
                        bool confirmIncomplete = doc.RootElement.TryGetProperty("confirmIncompleteBackup", out var ciEl) && ciEl.GetBoolean();
                        string? singleTweakId = doc.RootElement.TryGetProperty("tweakId", out var stEl) ? stEl.GetString() : null;
                        bool rollbackOnFail = doc.RootElement.TryGetProperty("rollbackOnPartialFailure", out var rbEl) && rbEl.GetBoolean();

                        var report = RegistrySnapshotEngine.RestoreFromBackupWithReport(
                            filePath,
                            confirmIncomplete,
                            singleTweakId,
                            rollbackOnFail
                        );
                        WriteAuditLog("SNAPSHOT_RESTORE",
                            $"File={filePath} TweakFilter={singleTweakId ?? "ALL"} Success={report.Success} Restored={report.RestoredCount} Failed={report.FailedCount} RolledBack={report.RolledBack}");

                        await SendJsonAsync(res, new
                        {
                            success = report.Success,
                            partialSuccess = report.PartialSuccess,
                            rolledBack = report.RolledBack,
                            restoredKeysCount = report.RestoredCount,
                            failedKeysCount = report.FailedCount,
                            itemReports = report.ItemReports,
                            error = report.ErrorMessage
                        }, report.Success ? 200 : report.PartialSuccess ? 207 : 400);
                        return;
                    }

                    if (path == "/api/debloat/purge")
                    {
                        string categoryKey = doc.RootElement.TryGetProperty("categoryKey", out var ckEl) ? (ckEl.GetString() ?? "") : "";
                        bool confirmUpdate = doc.RootElement.TryGetProperty("confirmUpdateCache", out var cuEl) && cuEl.GetBoolean();
                        var purgeReport = DiskCleanerEngine.PurgeCategoryWithReport(categoryKey, confirmUpdate);

                        WriteAuditLog("DEBLOAT_PURGE", $"Category={categoryKey} FreedBytes={purgeReport.FreedBytes} DeletedFiles={purgeReport.DeletedFilesCount}");
                        SmartCleanerAndDiskAnalyzerService.RecordReceipt(new CleanupReceipt(
                            Guid.NewGuid().ToString("N")[..12],
                            DateTime.UtcNow,
                            $"Limpeza do sistema ({categoryKey})",
                            new[] { categoryKey },
                            purgeReport.FreedBytes,
                            purgeReport.DeletedFilesCount,
                            purgeReport.SkippedLockedCount,
                            0,
                            purgeReport.SkippedSymlinksCount,
                            purgeReport.Status,
                            purgeReport.AffectedItemsLog.Take(30).ToList(),
                            purgeReport.Warnings ?? Array.Empty<string>(),
                            purgeReport.Errors
                        ));
                        UnifiedHistoryAndSchedulerService.RecordHistoryEntry(
                            "Cleanup PC",
                            $"Limpeza de categoria '{categoryKey}'",
                            purgeReport.Status,
                            $"{purgeReport.DeletedFilesCount} arquivo(s) removido(s); {purgeReport.FreedBytes} bytes liberados; {purgeReport.SkippedLockedCount} em uso."
                        );

                        await SendJsonAsync(res, new
                        {
                            success = purgeReport.Success,
                            partialSuccess = purgeReport.PartialSuccess,
                            freedBytes = purgeReport.FreedBytes,
                            deletedFilesCount = purgeReport.DeletedFilesCount,
                            skippedLockedCount = purgeReport.SkippedLockedCount,
                            skippedSymlinksCount = purgeReport.SkippedSymlinksCount,
                            affectedItemsLog = purgeReport.AffectedItemsLog,
                            errors = purgeReport.Errors,
                            status = purgeReport.Status,
                            directoryExisted = purgeReport.DirectoryExisted,
                            warnings = purgeReport.Warnings
                        });
                        return;
                    }

                    if (path == "/api/presentmon/capture")
                    {
                        string processName = doc.RootElement.TryGetProperty("processName", out var pnEl) ? (pnEl.GetString() ?? "") : "";
                        int durationSeconds = doc.RootElement.TryGetProperty("durationSeconds", out var dsEl) ? dsEl.GetInt32() : 10;

                        var captureRes = await PresentMonSessionParser.CaptureProcessSessionAsync(processName, durationSeconds, cancellationToken);
                        if (!captureRes.Success || captureRes.Summary == null)
                        {
                            await SendJsonAsync(res, new
                            {
                                success = false,
                                exitCode = captureRes.ExitCode,
                                error = captureRes.ErrorMessage ?? "Captura PresentMon indisponível."
                            }, 400);
                            return;
                        }

                        await SendJsonAsync(res, new
                        {
                            success = true,
                            processName = captureRes.ProcessName,
                            presentMonVersion = captureRes.PresentMonVersion,
                            exitCode = captureRes.ExitCode,
                            avgFps = captureRes.Summary.AverageFps,
                            minFps = captureRes.Summary.MinFps,
                            onePercentLow = captureRes.Summary.OnePercentLowFps,
                            frametimeAvgMs = captureRes.Summary.AverageFrametimeMs,
                            frametimeStDevMs = captureRes.Summary.FrametimeStandardDeviationMs,
                            capturedFrames = captureRes.Summary.TotalFramesCount,
                            recentFrameTimesMs = captureRes.Summary.RecentFrameTimesMs,
                            csvFilePath = captureRes.CsvFilePath
                        });
                        return;
                    }

                    if (path == "/api/diagnostics/repair")
                    {
                        string repairCommandId = doc.RootElement.TryGetProperty("repairCommandId", out var rcEl)
                            ? (rcEl.GetString() ?? "").Trim()
                            : "";
                        bool userConfirmed = doc.RootElement.TryGetProperty("userConfirmed", out var ucEl)
                            && ucEl.ValueKind == JsonValueKind.True;

                        var repairRes = await _systemDoctor.ExecuteVerifiedRepairToolAsync(
                            repairCommandId,
                            userConfirmed,
                            cancellationToken);

                        WriteAuditLog("SYSTEM_REPAIR",
                            $"CommandId={repairRes.RepairCommandId} Success={repairRes.Success} ExitCode={repairRes.ExitCode}");

                        await SendJsonAsync(res, new
                        {
                            success = repairRes.Success,
                            repairCommandId = repairRes.RepairCommandId,
                            commandExecuted = repairRes.CommandExecuted,
                            requiresAdminElevation = repairRes.RequiresAdminElevation,
                            exitCode = repairRes.ExitCode,
                            outputLog = repairRes.OutputLog,
                            executedAtUtc = repairRes.ExecutedAtUtc
                        }, repairRes.Success ? 200 : 400);
                        return;
                    }

                    // Kudu-Inspired Authenticated Mutation Routes (Blocks A-I)
                    if (path == "/api/cleaner/purge-extended")
                    {
                        string categoryKey = doc.RootElement.TryGetProperty("categoryKey", out var ckEl) ? (ckEl.GetString() ?? "") : "";
                        bool confirmed = doc.RootElement.TryGetProperty("userConfirmed", out var ucEl) && ucEl.ValueKind == JsonValueKind.True;
                        var receipt = SmartCleanerAndDiskAnalyzerService.PurgeExtendedCategory(categoryKey, confirmed);
                        UnifiedHistoryAndSchedulerService.RecordHistoryEntry(
                            "Cleanup PC",
                            $"Limpeza estendida '{categoryKey}'",
                            receipt.Status,
                            $"{receipt.DeletedFilesCount} arquivo(s) removido(s); {receipt.FreedBytes} bytes liberados."
                        );
                        WriteAuditLog("CLEANER_EXTENDED_PURGE", $"Category={categoryKey} Status={receipt.Status} Freed={receipt.FreedBytes}");
                        await SendJsonAsync(res, new { success = receipt.Status is "Completed" or "Partial" or "NothingToClean", receipt }, receipt.Status == "Blocked" ? 400 : 200);
                        return;
                    }

                    if (path == "/api/cleaner/delete-selected")
                    {
                        bool confirmed = doc.RootElement.TryGetProperty("userConfirmed", out var ucEl) && ucEl.ValueKind == JsonValueKind.True;
                        var filePaths = doc.RootElement.TryGetProperty("filePaths", out var fpEl) && fpEl.ValueKind == JsonValueKind.Array
                            ? fpEl.EnumerateArray().Select(e => e.GetString() ?? "").Where(s => !string.IsNullOrWhiteSpace(s)).ToList()
                            : new List<string>();
                        var receipt = SmartCleanerAndDiskAnalyzerService.DeleteSelectedFiles(filePaths, confirmed);
                        UnifiedHistoryAndSchedulerService.RecordHistoryEntry(
                            "Cleanup PC",
                            "Exclusão individual de itens pré-visualizados",
                            receipt.Status,
                            $"{receipt.DeletedFilesCount} arquivo(s) removido(s); {receipt.FreedBytes} bytes liberados."
                        );
                        await SendJsonAsync(res, new { success = receipt.Status is "Completed" or "Partial" or "NothingToClean", receipt }, receipt.Status == "Blocked" ? 400 : 200);
                        return;
                    }

                    if (path == "/api/cleaner/exclusions")
                    {
                        string action = doc.RootElement.TryGetProperty("action", out var actEl) ? (actEl.GetString() ?? "add") : "add";
                        string pattern = doc.RootElement.TryGetProperty("pattern", out var patEl) ? (patEl.GetString() ?? "") : "";
                        if (string.Equals(action, "remove", StringComparison.OrdinalIgnoreCase))
                        {
                            var (_, list) = SmartCleanerAndDiskAnalyzerService.RemoveExclusion(pattern);
                            await SendJsonAsync(res, new { success = true, exclusions = list });
                        }
                        else
                        {
                            var (ok, list, err) = SmartCleanerAndDiskAnalyzerService.AddExclusion(pattern);
                            await SendJsonAsync(res, new { success = ok, exclusions = list, error = err }, ok ? 200 : 400);
                        }
                        return;
                    }

                    if (path == "/api/disk/delete-empty-folders")
                    {
                        bool confirmed = doc.RootElement.TryGetProperty("userConfirmed", out var ucEl) && ucEl.ValueKind == JsonValueKind.True;
                        var folders = doc.RootElement.TryGetProperty("folderPaths", out var fpEl) && fpEl.ValueKind == JsonValueKind.Array
                            ? fpEl.EnumerateArray().Select(e => e.GetString() ?? "").Where(s => !string.IsNullOrWhiteSpace(s)).ToList()
                            : new List<string>();
                        var (ok, deletedCount, errors) = SmartCleanerAndDiskAnalyzerService.DeleteEmptyFolders(folders, confirmed);
                        UnifiedHistoryAndSchedulerService.RecordHistoryEntry(
                            "Análise de Disco",
                            "Remoção de pastas vazias",
                            ok ? "Sucesso" : "Falha",
                            $"{deletedCount} pasta(s) vazia(s) removida(s)."
                        );
                        await SendJsonAsync(res, new { success = ok, deletedCount, errors }, ok ? 200 : 400);
                        return;
                    }

                    if (path == "/api/processes/terminate")
                    {
                        int pid = doc.RootElement.TryGetProperty("processId", out var pidEl) && pidEl.TryGetInt32(out int p) ? p : -1;
                        string name = doc.RootElement.TryGetProperty("processName", out var pnEl) ? (pnEl.GetString() ?? "") : "";
                        bool confirmed = doc.RootElement.TryGetProperty("userConfirmed", out var ucEl) && ucEl.ValueKind == JsonValueKind.True;
                        var term = ProcessAndSmartMonitorService.TerminateNonEssentialProcess(pid, name, confirmed);
                        UnifiedHistoryAndSchedulerService.RecordHistoryEntry(
                            "Monitor de Processos",
                            $"Encerrar processo '{name}' (PID {pid})",
                            term.Success ? "Sucesso" : "Bloqueado/Falha",
                            term.Message
                        );
                        await SendJsonAsync(res, term, term.Success ? 200 : 400);
                        return;
                    }

                    if (path == "/api/startup/disable" || path == "/api/startup/restore")
                    {
                        string itemId = doc.RootElement.TryGetProperty("itemId", out var idEl) ? (idEl.GetString() ?? "") : "";
                        bool confirmed = doc.RootElement.TryGetProperty("userConfirmed", out var ucEl) && ucEl.ValueKind == JsonValueKind.True;
                        var result = path == "/api/startup/disable"
                            ? StartupManagerService.DisableStartupItem(itemId, confirmed)
                            : StartupManagerService.RestoreStartupItem(itemId, confirmed);
                        UnifiedHistoryAndSchedulerService.RecordHistoryEntry(
                            "Inicialização",
                            $"{result.Action} '{itemId}'",
                            result.Success ? "Sucesso" : "Falha",
                            result.Message,
                            canUndo: path == "/api/startup/disable" && result.Success,
                            undoReferenceType: "startup",
                            undoReferenceId: itemId
                        );
                        await SendJsonAsync(res, result, result.Success ? 200 : 400);
                        return;
                    }

                    if (path == "/api/privacy/apply" || path == "/api/privacy/restore")
                    {
                        string settingId = doc.RootElement.TryGetProperty("settingId", out var sidEl) ? (sidEl.GetString() ?? "") : "";
                        bool confirmed = doc.RootElement.TryGetProperty("userConfirmed", out var ucEl) && ucEl.ValueKind == JsonValueKind.True;
                        var result = path == "/api/privacy/apply"
                            ? PrivacyAndSecurityAuditService.ApplyPrivacySetting(settingId, confirmed)
                            : PrivacyAndSecurityAuditService.RestorePrivacySetting(settingId, confirmed);
                        UnifiedHistoryAndSchedulerService.RecordHistoryEntry(
                            "Privacidade",
                            $"{result.Action} '{settingId}'",
                            result.Success ? "Sucesso" : "Falha",
                            result.Message,
                            canUndo: path == "/api/privacy/apply" && result.Success,
                            undoReferenceType: "privacy",
                            undoReferenceId: settingId
                        );
                        await SendJsonAsync(res, result, result.Success ? 200 : 400);
                        return;
                    }

                    if (path == "/api/gamemode/activate")
                    {
                        string gameTitle = doc.RootElement.TryGetProperty("gameTitle", out var gtEl) ? (gtEl.GetString() ?? "") : "";
                        bool highPerf = doc.RootElement.TryGetProperty("switchPowerPlan", out var hpEl) && hpEl.ValueKind == JsonValueKind.True;
                        bool confirmed = doc.RootElement.TryGetProperty("userConfirmed", out var ucEl) && ucEl.ValueKind == JsonValueKind.True;
                        var result = GameModeSessionService.ActivateGameMode(gameTitle, highPerf, confirmed);
                        UnifiedHistoryAndSchedulerService.RecordHistoryEntry(
                            "Modo de Jogo",
                            $"Ativar Modo de Jogo ({gameTitle})",
                            result.Success ? "Sucesso" : "Falha",
                            result.Message,
                            canUndo: result.Success,
                            undoReferenceType: "gamemode",
                            undoReferenceId: result.Session.SessionId
                        );
                        await SendJsonAsync(res, result, result.Success ? 200 : 400);
                        return;
                    }

                    if (path == "/api/gamemode/deactivate")
                    {
                        var result = GameModeSessionService.DeactivateAndRestoreGameMode();
                        UnifiedHistoryAndSchedulerService.RecordHistoryEntry(
                            "Modo de Jogo",
                            "Encerrar Modo de Jogo e restaurar estado anterior",
                            result.Success ? "Revertido" : "Falha",
                            result.Message
                        );
                        await SendJsonAsync(res, result, result.Success ? 200 : 400);
                        return;
                    }

                    if (path == "/api/software/upgrade")
                    {
                        string packageId = doc.RootElement.TryGetProperty("packageId", out var pidEl) ? (pidEl.GetString() ?? "") : "";
                        bool confirmed = doc.RootElement.TryGetProperty("userConfirmed", out var ucEl) && ucEl.ValueKind == JsonValueKind.True;
                        var result = await InstalledSoftwareAndUpdatesService.UpgradeWingetPackageAsync(packageId, confirmed, cancellationToken);
                        UnifiedHistoryAndSchedulerService.RecordHistoryEntry(
                            "Software Hub",
                            $"Atualizar pacote '{packageId}' via WinGet",
                            result.Success ? "Sucesso" : "Falha",
                            result.Message
                        );
                        await SendJsonAsync(res, result, result.Success ? 200 : 400);
                        return;
                    }

                    if (path == "/api/software/uninstall")
                    {
                        string programId = doc.RootElement.TryGetProperty("programId", out var pidEl) ? (pidEl.GetString() ?? "") : "";
                        bool confirmed = doc.RootElement.TryGetProperty("userConfirmed", out var ucEl) && ucEl.ValueKind == JsonValueKind.True;
                        var result = await InstalledSoftwareAndUpdatesService.UninstallProgramByRegistryIdAsync(programId, confirmed, cancellationToken);
                        UnifiedHistoryAndSchedulerService.RecordHistoryEntry(
                            "Software Hub",
                            $"Desinstalar programa '{programId}'",
                            result.Success ? "Sucesso" : "Falha",
                            result.Message
                        );
                        await SendJsonAsync(res, result, result.Success ? 200 : 400);
                        return;
                    }

                    if (path == "/api/scheduler/save")
                    {
                        string? taskId = doc.RootElement.TryGetProperty("taskId", out var tidEl) ? tidEl.GetString() : null;
                        string name = doc.RootElement.TryGetProperty("name", out var nmEl) ? (nmEl.GetString() ?? "") : "";
                        string taskType = doc.RootElement.TryGetProperty("taskType", out var ttEl) ? (ttEl.GetString() ?? "") : "";
                        string frequency = doc.RootElement.TryGetProperty("frequency", out var frEl) ? (frEl.GetString() ?? "Weekly") : "Weekly";
                        string timeOfDay = doc.RootElement.TryGetProperty("timeOfDay", out var toEl) ? (toEl.GetString() ?? "03:00") : "03:00";
                        bool onlyIdle = doc.RootElement.TryGetProperty("onlyWhenIdle", out var oiEl) && oiEl.ValueKind == JsonValueKind.True;
                        bool onlyAc = doc.RootElement.TryGetProperty("onlyOnAcPower", out var oaEl) && oaEl.ValueKind == JsonValueKind.True;
                        bool confirmed = doc.RootElement.TryGetProperty("userConfirmed", out var ucEl) && ucEl.ValueKind == JsonValueKind.True;
                        var result = UnifiedHistoryAndSchedulerService.CreateOrUpdateSchedule(taskId, name, taskType, frequency, timeOfDay, onlyIdle, onlyAc, confirmed);
                        UnifiedHistoryAndSchedulerService.RecordHistoryEntry(
                            "Agendador",
                            $"Salvar tarefa '{name}' ({taskType})",
                            result.Success ? "Sucesso" : "Bloqueado",
                            result.Message
                        );
                        await SendJsonAsync(res, result, result.Success ? 200 : 400);
                        return;
                    }

                    if (path == "/api/scheduler/pause")
                    {
                        string taskId = doc.RootElement.TryGetProperty("taskId", out var tidEl) ? (tidEl.GetString() ?? "") : "";
                        bool paused = doc.RootElement.TryGetProperty("paused", out var pEl) && pEl.ValueKind == JsonValueKind.True;
                        var result = UnifiedHistoryAndSchedulerService.SetTaskPaused(taskId, paused);
                        await SendJsonAsync(res, result, result.Success ? 200 : 400);
                        return;
                    }

                    if (path == "/api/scheduler/delete")
                    {
                        string taskId = doc.RootElement.TryGetProperty("taskId", out var tidEl) ? (tidEl.GetString() ?? "") : "";
                        var result = UnifiedHistoryAndSchedulerService.DeleteScheduledTask(taskId);
                        UnifiedHistoryAndSchedulerService.RecordHistoryEntry(
                            "Agendador",
                            $"Cancelar tarefa '{taskId}'",
                            result.Success ? "Sucesso" : "Falha",
                            result.Message
                        );
                        await SendJsonAsync(res, result, result.Success ? 200 : 400);
                        return;
                    }

                    if (path == "/api/hardware/install-pawnio")
                    {
                        bool confirmed = doc.RootElement.TryGetProperty("userConfirmed", out var confEl) &&
                                         confEl.ValueKind == JsonValueKind.True;
                        if (!confirmed)
                        {
                            await SendJsonAsync(res, new { success = false, error = "Confirmação explícita necessária para instalar o driver térmico PawnIO." }, 400);
                            return;
                        }

                        var (installOk, installMessage, installedNow) = await InstallPawnIoThermalDriverAsync(cancellationToken);
                        bool reopened = false;
                        float? cpuTempAfter = null;

                        if (installedNow && _hardwareMonitor is LibreHardwareMonitorWrapper lhmWrapper)
                        {
                            reopened = await lhmWrapper.ReopenSensorsAsync(cancellationToken);
                            try
                            {
                                await Task.Delay(500, cancellationToken);
                                var freshSnap = await lhmWrapper.CaptureSnapshotAsync();
                                cpuTempAfter = freshSnap.CpuPackageTemp;
                            }
                            catch { }
                        }

                        WriteAuditLog("PAWNIO_DRIVER_INSTALL", $"{(installOk ? "OK" : "FAIL")}: {installMessage}");
                        await SendJsonAsync(res, new
                        {
                            success = installOk,
                            pawnIoInstalled = installedNow,
                            sensorsReopened = reopened,
                            cpuTemperatureAfter = cpuTempAfter,
                            message = installMessage
                        }, installOk ? 200 : 500);
                        return;
                    }

                    if (path == "/api/network/apply-dns")
                    {
                        string iface = doc.RootElement.TryGetProperty("interfaceName", out var ifEl) ? (ifEl.GetString() ?? "") : "";
                        string primaryDns = doc.RootElement.TryGetProperty("primaryDns", out var pEl) ? (pEl.GetString() ?? "") : "";
                        string secondaryDns = doc.RootElement.TryGetProperty("secondaryDns", out var sEl) ? (sEl.GetString() ?? "") : "";
                        string mode = doc.RootElement.TryGetProperty("mode", out var mEl) ? (mEl.GetString() ?? "static") : "static";
                        var optResult = await _networkDiagnostics.ApplyWindowsDnsAsync(iface, primaryDns, secondaryDns, mode, cancellationToken);
                        WriteAuditLog("NETWORK_DNS", $"{(optResult.Success ? "OK" : "FAIL")} mode={mode} dns={primaryDns}/{secondaryDns}: {optResult.Message}");
                        await SendJsonAsync(res, optResult, optResult.Success ? 200 : (optResult.RequiresAdmin ? 403 : 400));
                        return;
                    }

                    if (path == "/api/network/apply-tcp-gaming")
                    {
                        bool enable = doc.RootElement.TryGetProperty("enable", out var enEl) && enEl.ValueKind == JsonValueKind.True;
                        var tcpResult = await _networkDiagnostics.ApplyGamingTcpProfileAsync(enable, cancellationToken);
                        WriteAuditLog("NETWORK_TCP_GAMING", $"{(tcpResult.Success ? "OK" : "FAIL")} enable={enable}: {tcpResult.Message}");
                        await SendJsonAsync(res, tcpResult, tcpResult.Success ? 200 : (tcpResult.RequiresAdmin ? 403 : 400));
                        return;
                    }

                    if (path == "/api/network/apply-latency-tweak")
                    {
                        string tweakKey = doc.RootElement.TryGetProperty("tweakKey", out var tkEl) ? (tkEl.GetString() ?? "") : "";
                        bool enable = doc.RootElement.TryGetProperty("enable", out var enEl) && enEl.ValueKind == JsonValueKind.True;
                        var latResult = await _networkDiagnostics.ApplyLatencyTweakAsync(tweakKey, enable, cancellationToken);
                        WriteAuditLog("NETWORK_LATENCY_TWEAK", $"{(latResult.Success ? "OK" : "FAIL")} key={tweakKey} enable={enable}: {latResult.Message}");
                        await SendJsonAsync(res, latResult, latResult.Success ? 200 : (latResult.RequiresAdmin ? 403 : 400));
                        return;
                    }

                    if (path == "/api/ai/diagnose")
                    {
                        string userQuestion = doc.RootElement.TryGetProperty("userQuestion", out var qEl)
                            ? (qEl.GetString() ?? "").Trim()
                            : "";
                        if (string.IsNullOrWhiteSpace(userQuestion))
                        {
                            await SendJsonAsync(res, new { success = false, error = "Informe uma pergunta para o diagnóstico." }, 400);
                            return;
                        }

                        string? profileName = null;
                        string? profileGames = null;
                        if (doc.RootElement.TryGetProperty("userProfile", out var profEl) && profEl.ValueKind == JsonValueKind.Object)
                        {
                            if (profEl.TryGetProperty("displayName", out var dnEl)) profileName = dnEl.GetString();
                            if (profEl.TryGetProperty("favoriteGames", out var fgEl)) profileGames = fgEl.GetString();
                        }

                        HardwareSnapshot? liveSnapshot = null;
                        if (_hardwareMonitor != null)
                        {
                            try { liveSnapshot = await _hardwareMonitor.CaptureSnapshotAsync(); } catch { }
                        }

                        // First attempt real Gemini AI cloud endpoint so the installed desktop app gets conversational AI responses
                        try
                        {
                            using var forwardContent = new StringContent(body, Encoding.UTF8, "application/json");
                            using var cloudRes = await _cloudAiHttpClient.PostAsync(CloudAiDiagnoseEndpoint, forwardContent, cancellationToken);
                            if (cloudRes.IsSuccessStatusCode)
                            {
                                string cloudJson = await cloudRes.Content.ReadAsStringAsync(cancellationToken);
                                using var cloudDoc = JsonDocument.Parse(cloudJson);
                                if (cloudDoc.RootElement.TryGetProperty("response", out var respEl) &&
                                    respEl.ValueKind == JsonValueKind.String)
                                {
                                    string cloudReply = (respEl.GetString() ?? "").Trim();
                                    bool cloudOffline = cloudDoc.RootElement.TryGetProperty("isOffline", out var offEl) &&
                                                        offEl.ValueKind == JsonValueKind.True;
                                    if (!string.IsNullOrWhiteSpace(cloudReply) && !cloudOffline)
                                    {
                                        await SendJsonAsync(res, new
                                        {
                                            success = true,
                                            isOffline = false,
                                            mode = "cloud_gemini",
                                            response = cloudReply
                                        });
                                        return;
                                    }
                                }
                            }
                        }
                        catch
                        {
                            // Fallback to concise local reply if offline
                        }

                        string localAnswer = BuildLocalDiagnosticAssistantResponse(
                            userQuestion,
                            liveSnapshot,
                            UacElevationBridge.IsRunningAsAdministrator(),
                            profileName,
                            profileGames
                        );

                        await SendJsonAsync(res, new
                        {
                            success = true,
                            isOffline = true,
                            mode = "local_agent",
                            response = localAnswer
                        });
                        return;
                    }
                }
                finally
                {
                    _mutationLock.Release();
                }
            }

            await SendJsonAsync(res, new { error = "ROUTE_NOT_FOUND" }, 404);
        }
        catch (RequestBodyTooLargeException)
        {
            await SendJsonAsync(res, new
            {
                error = "PAYLOAD_TOO_LARGE",
                message = "Payload exceeds 64 KB limit."
            }, 413);
        }
        catch (JsonException)
        {
            await SendJsonAsync(res, new { error = "MALFORMED_JSON_PAYLOAD" }, 400);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            // Request timeout or server shutdown is an expected cancellation path.
            // Do not misreport it as an internal server error or attempt to write
            // a response after the listener/request has already been aborted.
            try { res.Abort(); } catch { }
        }
        catch (Exception ex)
        {
            WriteAuditLog("SERVER_ERROR", ex.Message);
            await SendJsonAsync(res, new { error = "INTERNAL_AGENT_ERROR", message = ex.Message }, 500);
        }
    }

    private bool CheckRateLimit()
    {
        lock (_rateLimitLock)
        {
            var now = DateTime.UtcNow;
            while (_requestTimestamps.TryPeek(out var oldest) && (now - oldest).TotalSeconds > 60)
            {
                _requestTimestamps.TryDequeue(out _);
            }

            if (_requestTimestamps.Count >= MaxRequestsPerMinute)
                return false;

            _requestTimestamps.Enqueue(now);
            return true;
        }
    }

    private static async Task<string> ReadBoundedBodyAsync(HttpListenerRequest req, CancellationToken token)
    {
        using var ms = new MemoryStream();
        byte[] buffer = new byte[4096];
        int totalRead = 0;

        while (true)
        {
            int read = await req.InputStream.ReadAsync(buffer, 0, buffer.Length, token);
            if (read == 0) break;

            totalRead += read;
            if (totalRead > MaxRequestBodyBytes)
                throw new RequestBodyTooLargeException();

            ms.Write(buffer, 0, read);
        }

        return req.ContentEncoding.GetString(ms.ToArray());
    }

    public bool ValidateBearerToken(string? authHeaderOrToken)
    {
        if (string.IsNullOrWhiteSpace(authHeaderOrToken)) return false;

        string candidate = authHeaderOrToken.Trim();
        if (candidate.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase))
        {
            candidate = candidate.Substring(7).Trim();
        }

        if (string.IsNullOrWhiteSpace(candidate)) return false;

        byte[] candidateBytes = Encoding.UTF8.GetBytes(candidate);
        byte[] expectedBytes = Encoding.UTF8.GetBytes(SessionToken);

        if (candidateBytes.Length != expectedBytes.Length) return false;
        return CryptographicOperations.FixedTimeEquals(candidateBytes, expectedBytes);
    }

    private bool IsAuthenticated(HttpListenerRequest req)
    {
        string? authHeader = req.Headers["Authorization"];
        if (string.IsNullOrWhiteSpace(authHeader))
            return false;

        if (!authHeader.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase))
            return false;

        return ValidateBearerToken(authHeader);
    }

    private void WriteAuditLog(string action, string message)
    {
        string line = $"{DateTime.UtcNow:O} [{action}] {message}";
        _recentAuditEvents.Enqueue(line);
        while (_recentAuditEvents.Count > 200)
        {
            _recentAuditEvents.TryDequeue(out _);
        }

        try
        {
            string? dir = Path.GetDirectoryName(AuditLogFilePath);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            File.AppendAllText(AuditLogFilePath, line + Environment.NewLine, Encoding.UTF8);
        }
        catch { }
    }

    private bool IsAllowedOAuthCallbackOrigin(string? origin)
    {
        if (string.IsNullOrWhiteSpace(origin)) return false;
        if (Uri.TryCreate(origin, UriKind.Absolute, out var parsedUri) &&
            string.Equals(parsedUri.Scheme, Uri.UriSchemeHttp, StringComparison.OrdinalIgnoreCase) &&
            (string.Equals(parsedUri.Host, "localhost", StringComparison.OrdinalIgnoreCase) ||
             string.Equals(parsedUri.Host, "127.0.0.1", StringComparison.OrdinalIgnoreCase)))
        {
            return true;
        }
        return AllowedOAuthCallbackOrigins.Any(o => string.Equals(o, origin, StringComparison.OrdinalIgnoreCase));
    }

    private static async Task<bool> TryServeDesktopAuthBridgeAssetAsync(
        HttpListenerRequest req,
        HttpListenerResponse res,
        string normalizedPath,
        CancellationToken cancellationToken)
    {
        string webRoot = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "wwwroot"));
        if (!Directory.Exists(webRoot))
        {
            return false;
        }

        string? relativeAssetPath = null;
        if (normalizedPath == "/" || normalizedPath == "/index.html")
        {
            string? desktopAuthFlag = req.QueryString["desktop_auth"];
            if (!string.Equals(desktopAuthFlag, "1", StringComparison.Ordinal))
            {
                return false;
            }
            relativeAssetPath = "index.html";
        }
        else if (normalizedPath.StartsWith("/assets/", StringComparison.Ordinal) ||
                 normalizedPath == "/favicon.ico" ||
                 normalizedPath == "/manifest.json")
        {
            string rawPath = req.Url?.AbsolutePath ?? string.Empty;
            relativeAssetPath = rawPath.TrimStart('/');
        }
        else
        {
            return false;
        }

        if (string.IsNullOrWhiteSpace(relativeAssetPath) ||
            relativeAssetPath.Contains("..", StringComparison.Ordinal) ||
            relativeAssetPath.Contains('\\', StringComparison.Ordinal))
        {
            res.StatusCode = 400;
            res.Close();
            return true;
        }

        string candidatePath = Path.GetFullPath(Path.Combine(webRoot, relativeAssetPath));
        string webRootPrefix = webRoot.EndsWith(Path.DirectorySeparatorChar)
            ? webRoot
            : webRoot + Path.DirectorySeparatorChar;
        if (!candidatePath.StartsWith(webRootPrefix, StringComparison.OrdinalIgnoreCase) || !File.Exists(candidatePath))
        {
            res.StatusCode = 404;
            res.Close();
            return true;
        }

        string ext = Path.GetExtension(candidatePath).ToLowerInvariant();
        string? contentType = ext switch
        {
            ".html" => "text/html; charset=utf-8",
            ".js" or ".mjs" => "application/javascript; charset=utf-8",
            ".css" => "text/css; charset=utf-8",
            ".svg" => "image/svg+xml",
            ".png" => "image/png",
            ".ico" => "image/x-icon",
            ".jpg" or ".jpeg" => "image/jpeg",
            ".webp" => "image/webp",
            ".woff" => "font/woff",
            ".woff2" => "font/woff2",
            ".json" => "application/json; charset=utf-8",
            _ => null
        };

        if (contentType == null)
        {
            res.StatusCode = 403;
            res.Close();
            return true;
        }

        try
        {
            byte[] fileBytes = await File.ReadAllBytesAsync(candidatePath, cancellationToken);
            res.StatusCode = 200;
            res.ContentType = contentType;
            res.AddHeader("Cache-Control", ext == ".html" ? "no-store" : "private, max-age=300");
            res.ContentLength64 = fileBytes.Length;
            await res.OutputStream.WriteAsync(fileBytes, cancellationToken);
            res.Close();
        }
        catch { }

        return true;
    }

    private (bool Success, int StatusCode, object Payload) CompleteGoogleAuthSession(
        string state,
        string? idToken,
        string? accessToken,
        string? email,
        string? displayName,
        string? photoUrl)
    {
        PruneExpiredGoogleAuthSessions();
        if (string.IsNullOrWhiteSpace(state) ||
            !_googleAuthSessions.TryGetValue(state, out var session) ||
            session.ExpiresAtUtc < DateTimeOffset.UtcNow ||
            session.Completed)
        {
            return (false, 400, new { success = false, error = "INVALID_OR_EXPIRED_OAUTH_STATE" });
        }

        session.IdToken = idToken;
        session.AccessToken = accessToken;
        session.Email = email;
        session.DisplayName = displayName;
        session.PhotoUrl = photoUrl;
        session.Completed = true;

        WriteAuditLog("GOOGLE_AUTH_COMPLETED", $"Loopback Google OAuth handoff completed for {session.Email ?? "account"}.");
        return (true, 200, new { success = true, message = "Autenticação enviada com sucesso para o PC Control Ultimate." });
    }

    private static async Task<(bool Success, string Message, bool Installed)> InstallPawnIoThermalDriverAsync(
        CancellationToken cancellationToken)
    {
        if (!OperatingSystem.IsWindows())
        {
            return (false, "A instalação do driver PawnIO só é suportada no Windows.", false);
        }

        if (LibreHardwareMonitorWrapper.IsPawnIoInstalled())
        {
            return (true, "Driver térmico PawnIO já está instalado. Sensores reinicializados.", true);
        }

        // 1. Try Winget official package (namazso.PawnIO) first
        try
        {
            var psi = new ProcessStartInfo
            {
                FileName = "winget.exe",
                Arguments = "install -e --id namazso.PawnIO --silent --accept-package-agreements --accept-source-agreements",
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };
            using var proc = Process.Start(psi);
            if (proc != null)
            {
                using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                timeoutCts.CancelAfter(TimeSpan.FromSeconds(45));
                await proc.WaitForExitAsync(timeoutCts.Token);
                if (LibreHardwareMonitorWrapper.IsPawnIoInstalled())
                {
                    return (true, "Driver térmico PawnIO instalado com sucesso via Winget! Leituras de CPU (Intel/AMD) ativadas.", true);
                }
            }
        }
        catch
        {
            // Fallback to direct official signed installer download
        }

        // 2. Fallback: download official signed PawnIO_setup.exe from GitHub Releases (namazso/PawnIO.Setup)
        try
        {
            const string officialPawnIoUrl = "https://github.com/namazso/PawnIO.Setup/releases/latest/download/PawnIO_setup.exe";
            string tempSetupPath = Path.Combine(Path.GetTempPath(), "PawnIO_setup.exe");

            using var dlClient = new HttpClient { Timeout = TimeSpan.FromSeconds(30) };
            dlClient.DefaultRequestHeaders.UserAgent.ParseAdd("PCControlUltimate/2.5");
            byte[] exeBytes = await dlClient.GetByteArrayAsync(officialPawnIoUrl, cancellationToken);
            if (exeBytes.Length > 32 * 1024 && exeBytes[0] == (byte)'M' && exeBytes[1] == (byte)'Z')
            {
                await File.WriteAllBytesAsync(tempSetupPath, exeBytes, cancellationToken);

                bool isElevated = UacElevationBridge.IsRunningAsAdministrator();
                var setupPsi = new ProcessStartInfo
                {
                    FileName = tempSetupPath,
                    Arguments = "-install -silent",
                    UseShellExecute = !isElevated,
                    Verb = isElevated ? string.Empty : "runas",
                    CreateNoWindow = isElevated
                };
                using var setupProc = Process.Start(setupPsi);
                if (setupProc != null)
                {
                    using var setupCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                    setupCts.CancelAfter(TimeSpan.FromSeconds(45));
                    await setupProc.WaitForExitAsync(setupCts.Token);
                }

                try { File.Delete(tempSetupPath); } catch { }

                if (LibreHardwareMonitorWrapper.IsPawnIoInstalled())
                {
                    return (true, "Driver térmico PawnIO instalado com sucesso! Leituras de temperatura da CPU ativadas.", true);
                }
            }
        }
        catch (Exception ex)
        {
            return (false, $"Não foi possível instalar o driver PawnIO automaticamente ({ex.Message}). Tente executar o aplicativo como Administrador ou baixe em pawnio.eu.", false);
        }

        return (false, "O instalador do PawnIO foi executado, mas o serviço ainda não apareceu. Reinicie o PC ou instale manualmente via pawnio.eu.", LibreHardwareMonitorWrapper.IsPawnIoInstalled());
    }

    private static string BuildLocalDiagnosticAssistantResponse(
        string question,
        HardwareSnapshot? snap,
        bool isElevated,
        string? profileName,
        string? favoriteGames)
    {
        string q = question.Trim().ToLowerInvariant();
        string firstName = !string.IsNullOrWhiteSpace(profileName)
            ? profileName.Trim().Split(' ')[0]
            : "";

        string cleanedGreeting = new string(q.Where(c => char.IsLetterOrDigit(c) || char.IsWhiteSpace(c)).ToArray()).Trim();
        bool isGreetingOnly = cleanedGreeting is "ola" or "olá" or "oi" or "opa" or "eae" or "e ai" or "e aí" or
                              "bom dia" or "boa tarde" or "boa noite" or "hey" or "hello" or "hi" or
                              "tudo bem" or "ola tudo bem" or "oi tudo bem";

        if (isGreetingOnly)
        {
            return string.IsNullOrWhiteSpace(firstName)
                ? "Olá! Como posso te ajudar agora?"
                : $"Olá, {firstName}! Como posso te ajudar agora?";
        }

        if (q.Contains("temp") || q.Contains("quente") || q.Contains("calor") || q.Contains("thermal") || q.Contains("hotspot"))
        {
            string cpuStr = snap?.CpuPackageTemp.HasValue == true
                ? $"CPU a {snap.CpuPackageTemp.Value:F1} °C"
                : (snap?.PawnIoDriverInstalled == false
                    ? "CPU sem leitura (instale o driver térmico PawnIO no Painel Central)"
                    : "CPU sem sensor térmico reportado");
            string gpuStr = snap?.GpuCoreTemp.HasValue == true
                ? $"GPU a {snap.GpuCoreTemp.Value:F1} °C (Hotspot {(snap.GpuHotspotTemp ?? snap.GpuCoreTemp.Value):F1} °C)"
                : "GPU sem leitura";
            return $"Leitura atual: **{cpuStr}** e **{gpuStr}**. Se quiser, posso te ajudar a baixar essas temperaturas.";
        }

        return "Estou sem conexão com o servidor de IA na nuvem neste momento. Assim que a conexão voltar, conseguirei responder sua pergunta de forma completa.";
    }

    private void PruneExpiredGoogleAuthSessions()
    {
        DateTimeOffset now = DateTimeOffset.UtcNow;
        foreach (var kv in _googleAuthSessions)
        {
            if (kv.Value.ExpiresAtUtc < now)
            {
                _googleAuthSessions.TryRemove(kv.Key, out _);
            }
        }
    }

    private static async Task SendJsonAsync(HttpListenerResponse res, object data, int statusCode = 200)
    {
        try
        {
            res.ContentType = "application/json";
            res.StatusCode = statusCode;
            byte[] bytes = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(data));
            res.ContentLength64 = bytes.Length;
            await res.OutputStream.WriteAsync(bytes);
            res.Close();
        }
        catch { }
    }

    public void Stop()
    {
        lock (_lifecycleLock)
        {
            if (_disposed) return;
            try
            {
                _cts?.Cancel();
                if (_listener.IsListening)
                {
                    _listener.Stop();
                }
                _oauthTcpBridge?.Dispose();
                _oauthTcpBridge = null;
                WriteAuditLog("SERVER_STOP", "PrivilegedAgentServer stopped cleanly.");
            }
            catch { }
        }
    }

    public void Dispose()
    {
        lock (_lifecycleLock)
        {
            if (_disposed) return;
            try
            {
                _cts?.Cancel();
                if (_listener.IsListening) _listener.Stop();
                _oauthTcpBridge?.Dispose();
                _oauthTcpBridge = null;
            }
            catch { }

            _disposed = true;
            _listener.Close();
            WriteAuditLog("SERVER_DISPOSE", "PrivilegedAgentServer disposed.");
            // Request handlers may still be unwinding and releasing/waiting on these
            // shared synchronization primitives. Do not dispose them while requests
            // are in flight; the server and its managed primitives can be collected
            // together after the outstanding handlers complete.
        }
    }
}
using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace PCControlUltimate.Windows.Services;

/// <summary>
/// Lightweight, zero-admin loopback HTTP server built on raw TcpListener (bypasses HTTP.sys/URLACL).
/// Guarantees http://localhost:&lt;ephemeralPort&gt; always binds cleanly even under standard non-admin Windows accounts,
/// so Firebase Auth signInWithPopup always runs on the natively authorized "localhost" origin.
/// </summary>
internal sealed class LocalhostOAuthTcpBridge : IDisposable
{
    public const int MaxRequestBytes = 64 * 1024;

    private readonly string _webRoot;
    private readonly Func<string, string?, string?, string?, string?, string?, (bool Success, int StatusCode, object Payload)> _onCompleteCallback;
    private readonly Action<string, string>? _auditLog;

    private readonly object _lock = new();
    private TcpListener? _ipv4Listener;
    private TcpListener? _ipv6Listener;
    private CancellationTokenSource? _cts;
    private int _port;
    private bool _disposed;

    public int Port
    {
        get { lock (_lock) return _port; }
    }

    public bool IsRunning
    {
        get { lock (_lock) return !_disposed && _port > 0 && _ipv4Listener != null; }
    }

    public LocalhostOAuthTcpBridge(
        string webRoot,
        Func<string, string?, string?, string?, string?, string?, (bool Success, int StatusCode, object Payload)> onCompleteCallback,
        Action<string, string>? auditLog = null)
    {
        _webRoot = Path.GetFullPath(webRoot);
        _onCompleteCallback = onCompleteCallback;
        _auditLog = auditLog;
    }

    public int EnsureStarted()
    {
        lock (_lock)
        {
            if (_disposed) throw new ObjectDisposedException(nameof(LocalhostOAuthTcpBridge));
            if (_port > 0 && _ipv4Listener != null) return _port;

            var ipv4 = new TcpListener(IPAddress.Loopback, 0);
            ipv4.Start();
            int assignedPort = ((IPEndPoint)ipv4.LocalEndpoint).Port;

            TcpListener? ipv6 = null;
            try
            {
                if (Socket.OSSupportsIPv6)
                {
                    ipv6 = new TcpListener(IPAddress.IPv6Loopback, assignedPort);
                    ipv6.Start();
                }
            }
            catch
            {
                try { ipv6?.Stop(); } catch { }
                ipv6 = null;
            }

            var cts = new CancellationTokenSource();
            _ipv4Listener = ipv4;
            _ipv6Listener = ipv6;
            _port = assignedPort;
            _cts = cts;

            _auditLog?.Invoke("OAUTH_BRIDGE_START", $"Zero-admin localhost OAuth bridge bound on http://localhost:{assignedPort} (IPv6={(ipv6 != null)})");

            _ = Task.Run(() => AcceptLoopAsync(ipv4, cts.Token));
            if (ipv6 != null)
            {
                _ = Task.Run(() => AcceptLoopAsync(ipv6, cts.Token));
            }

            return assignedPort;
        }
    }

    private async Task AcceptLoopAsync(TcpListener listener, CancellationToken token)
    {
        while (!token.IsCancellationRequested)
        {
            TcpClient? client = null;
            try
            {
                client = await listener.AcceptTcpClientAsync(token).ConfigureAwait(false);
                _ = Task.Run(() => HandleClientAsync(client, token), CancellationToken.None);
            }
            catch (OperationCanceledException) when (token.IsCancellationRequested)
            {
                break;
            }
            catch (ObjectDisposedException)
            {
                break;
            }
            catch
            {
                try { client?.Dispose(); } catch { }
                if (token.IsCancellationRequested) break;
            }
        }
    }

    private async Task HandleClientAsync(TcpClient client, CancellationToken serverToken)
    {
        using (client)
        {
            try
            {
                if (client.Client.RemoteEndPoint is IPEndPoint remoteEp && !IPAddress.IsLoopback(remoteEp.Address))
                {
                    return;
                }

                client.ReceiveTimeout = 8000;
                client.SendTimeout = 8000;

                using var stream = client.GetStream();
                using var reqCts = CancellationTokenSource.CreateLinkedTokenSource(serverToken);
                reqCts.CancelAfter(TimeSpan.FromSeconds(10));

                var parsed = await ReadHttpRequestAsync(stream, reqCts.Token).ConfigureAwait(false);
                if (parsed == null) return;

                string method = parsed.Method;
                string rawTarget = parsed.Target;
                string path = rawTarget;
                string query = string.Empty;
                int qIdx = rawTarget.IndexOf('?');
                if (qIdx >= 0)
                {
                    path = rawTarget[..qIdx];
                    query = rawTarget[(qIdx + 1)..];
                }
                string normalizedPath = path.ToLowerInvariant();

                // Validate Host header against localhost / loopback on this bridge port
                string hostHeader = parsed.Headers.TryGetValue("host", out var h) ? h.Trim() : string.Empty;
                int activePort = Port;
                bool validHost =
                    string.Equals(hostHeader, $"localhost:{activePort}", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(hostHeader, $"127.0.0.1:{activePort}", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(hostHeader, $"[::1]:{activePort}", StringComparison.OrdinalIgnoreCase);

                if (!validHost)
                {
                    await WriteJsonResponseAsync(stream, 403, new { error = "INVALID_HOST_HEADER" }, null, reqCts.Token).ConfigureAwait(false);
                    return;
                }

                string? origin = parsed.Headers.TryGetValue("origin", out var origVal) ? origVal.Trim() : null;
                string? allowedCorsOrigin = null;
                if (!string.IsNullOrEmpty(origin) && IsAllowedCorsOrigin(origin, activePort))
                {
                    allowedCorsOrigin = origin;
                }

                if (method == "OPTIONS")
                {
                    await WriteResponseAsync(stream, 204, "text/plain", Array.Empty<byte>(), allowedCorsOrigin, "no-store", reqCts.Token).ConfigureAwait(false);
                    return;
                }

                if (method == "GET" && normalizedPath == "/api/auth/google/callback")
                {
                    string state = GetQueryParam(query, "state");
                    string? idToken = GetNullableQueryParam(query, "idToken");
                    string? accessToken = GetNullableQueryParam(query, "accessToken");
                    string? email = GetNullableQueryParam(query, "email");
                    string? displayName = GetNullableQueryParam(query, "displayName");
                    string? photoUrl = GetNullableQueryParam(query, "photoURL");

                    var (ok, statusCode, _) = _onCompleteCallback(state, idToken, accessToken, email, displayName, photoUrl);
                    string html = ok
                        ? "<!doctype html><html lang='pt-BR'><head><meta charset='utf-8'/><title>PC Control Ultimate - Login Google</title></head><body style='background:#08090e;color:#f8fafc;font-family:Segoe UI,system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0'><div style='max-width:440px;padding:28px;border-radius:16px;background:#0f121b;border:1px solid rgba(168,85,247,0.4);text-align:center'><h2 style='color:#c084fc;margin:0 0 10px'>Login Google Concluído!</h2><p style='color:#cbd5e1;font-size:14px;line-height:1.5'>Sua Conta Google foi vinculada com sucesso ao <strong>PC Control Ultimate</strong>. Você já pode fechar esta guia e voltar para o aplicativo.</p></div></body></html>"
                        : "<!doctype html><html lang='pt-BR'><head><meta charset='utf-8'/><title>PC Control Ultimate - Sessão Expirada</title></head><body style='background:#08090e;color:#f8fafc;font-family:Segoe UI,system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0'><div style='max-width:440px;padding:28px;border-radius:16px;background:#0f121b;border:1px solid rgba(244,63,94,0.4);text-align:center'><h2 style='color:#fb7185;margin:0 0 10px'>Sessão de Login Expirada</h2><p style='color:#cbd5e1;font-size:14px;line-height:1.5'>Volte ao PC Control Ultimate e clique novamente em Entrar com Google.</p></div></body></html>";
                    await WriteResponseAsync(stream, statusCode, "text/html; charset=utf-8", Encoding.UTF8.GetBytes(html), allowedCorsOrigin, "no-store", reqCts.Token).ConfigureAwait(false);
                    return;
                }

                if (method == "POST" && normalizedPath == "/api/auth/google/complete")
                {
                    if (!string.IsNullOrEmpty(origin) && !string.Equals(origin, "null", StringComparison.OrdinalIgnoreCase) && allowedCorsOrigin == null)
                    {
                        await WriteJsonResponseAsync(stream, 403, new { success = false, error = "OAUTH_ORIGIN_FORBIDDEN" }, null, reqCts.Token).ConfigureAwait(false);
                        return;
                    }

                    string bodyText = parsed.Body;
                    using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(bodyText) ? "{}" : bodyText);
                    JsonElement root = doc.RootElement;
                    string state = root.TryGetProperty("state", out var stEl) ? (stEl.GetString() ?? "").Trim() : "";
                    string? idToken = root.TryGetProperty("idToken", out var idEl) ? idEl.GetString() : null;
                    string? accessToken = root.TryGetProperty("accessToken", out var accEl) ? accEl.GetString() : null;
                    string? email = root.TryGetProperty("email", out var emEl) ? emEl.GetString() : null;
                    string? displayName = root.TryGetProperty("displayName", out var dnEl) ? dnEl.GetString() : null;
                    string? photoUrl = root.TryGetProperty("photoURL", out var phEl) ? phEl.GetString() : null;

                    var (_, statusCode, payload) = _onCompleteCallback(state, idToken, accessToken, email, displayName, photoUrl);
                    await WriteJsonResponseAsync(stream, statusCode, payload, allowedCorsOrigin, reqCts.Token).ConfigureAwait(false);
                    return;
                }

                if (method == "GET")
                {
                    await ServeStaticAssetAsync(stream, path, normalizedPath, query, reqCts.Token).ConfigureAwait(false);
                    return;
                }

                await WriteJsonResponseAsync(stream, 404, new { error = "NOT_FOUND" }, allowedCorsOrigin, reqCts.Token).ConfigureAwait(false);
            }
            catch
            {
                // Ignore client disconnects or malformed sockets cleanly
            }
        }
    }

    private async Task ServeStaticAssetAsync(
        NetworkStream stream,
        string rawPath,
        string normalizedPath,
        string query,
        CancellationToken ct)
    {
        if (!Directory.Exists(_webRoot))
        {
            await WriteJsonResponseAsync(stream, 404, new { error = "WEBROOT_MISSING" }, null, ct).ConfigureAwait(false);
            return;
        }

        string? relativePath;
        if (normalizedPath == "/" || normalizedPath == "/index.html")
        {
            bool hasDesktopAuthFlag = HasQueryFlag(query, "desktop_auth", "1");
            if (!hasDesktopAuthFlag)
            {
                await WriteJsonResponseAsync(stream, 404, new { error = "OAUTH_BRIDGE_ONLY" }, null, ct).ConfigureAwait(false);
                return;
            }
            relativePath = "index.html";
        }
        else if (normalizedPath.StartsWith("/assets/", StringComparison.Ordinal) ||
                 normalizedPath == "/favicon.ico" ||
                 normalizedPath == "/manifest.json")
        {
            relativePath = Uri.UnescapeDataString(rawPath).TrimStart('/');
        }
        else
        {
            await WriteJsonResponseAsync(stream, 404, new { error = "NOT_FOUND" }, null, ct).ConfigureAwait(false);
            return;
        }

        if (string.IsNullOrWhiteSpace(relativePath) ||
            relativePath.Contains("..", StringComparison.Ordinal) ||
            relativePath.Contains('\\', StringComparison.Ordinal))
        {
            await WriteJsonResponseAsync(stream, 400, new { error = "INVALID_PATH" }, null, ct).ConfigureAwait(false);
            return;
        }

        string fullCandidate = Path.GetFullPath(Path.Combine(_webRoot, relativePath));
        string rootPrefix = _webRoot.EndsWith(Path.DirectorySeparatorChar)
            ? _webRoot
            : _webRoot + Path.DirectorySeparatorChar;

        if (!fullCandidate.StartsWith(rootPrefix, StringComparison.OrdinalIgnoreCase) || !File.Exists(fullCandidate))
        {
            await WriteJsonResponseAsync(stream, 404, new { error = "ASSET_NOT_FOUND" }, null, ct).ConfigureAwait(false);
            return;
        }

        string ext = Path.GetExtension(fullCandidate).ToLowerInvariant();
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
            await WriteJsonResponseAsync(stream, 403, new { error = "UNSUPPORTED_MEDIA" }, null, ct).ConfigureAwait(false);
            return;
        }

        byte[] content = await File.ReadAllBytesAsync(fullCandidate, ct).ConfigureAwait(false);
        string cacheHeader = ext == ".html" ? "no-store" : "private, max-age=300";
        await WriteResponseAsync(stream, 200, contentType, content, null, cacheHeader, ct).ConfigureAwait(false);
    }

    private static bool HasQueryFlag(string query, string key, string expectedValue)
    {
        return string.Equals(GetQueryParam(query, key), expectedValue, StringComparison.Ordinal);
    }

    private static string GetQueryParam(string query, string key)
    {
        return GetNullableQueryParam(query, key) ?? string.Empty;
    }

    private static string? GetNullableQueryParam(string query, string key)
    {
        if (string.IsNullOrWhiteSpace(query)) return null;
        foreach (string pair in query.Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            int eq = pair.IndexOf('=');
            if (eq <= 0) continue;
            string k = Uri.UnescapeDataString(pair[..eq]);
            string v = Uri.UnescapeDataString(pair[(eq + 1)..]);
            if (string.Equals(k, key, StringComparison.OrdinalIgnoreCase))
            {
                return v;
            }
        }
        return null;
    }

    private static bool IsAllowedCorsOrigin(string origin, int activePort)
    {
        if (string.Equals(origin, $"http://localhost:{activePort}", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(origin, $"http://127.0.0.1:{activePort}", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(origin, "https://ais-dev-rhttoc5nxfhhjlswhbk4ld-678459138200.us-east1.run.app", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(origin, "https://ais-pre-rhttoc5nxfhhjlswhbk4ld-678459138200.us-east1.run.app", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(origin, "https://ais-mob-rhttoc5nxfhhjlswhbk4ld-678459138200.us-east1.run.app", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(origin, "https://canvas-dynamo-pg33w.firebaseapp.com", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(origin, "https://canvas-dynamo-pg33w.web.app", StringComparison.OrdinalIgnoreCase))
        {
            return true;
        }

        if (Uri.TryCreate(origin, UriKind.Absolute, out var uri) &&
            string.Equals(uri.Scheme, Uri.UriSchemeHttp, StringComparison.OrdinalIgnoreCase) &&
            (string.Equals(uri.Host, "localhost", StringComparison.OrdinalIgnoreCase) ||
             string.Equals(uri.Host, "127.0.0.1", StringComparison.OrdinalIgnoreCase)))
        {
            return true;
        }

        return false;
    }

    private sealed record ParsedHttpRequest(
        string Method,
        string Target,
        Dictionary<string, string> Headers,
        string Body
    );

    private static async Task<ParsedHttpRequest?> ReadHttpRequestAsync(NetworkStream stream, CancellationToken ct)
    {
        using var bufferMs = new MemoryStream();
        byte[] chunk = new byte[4096];
        int headerEndIndex = -1;

        while (headerEndIndex < 0)
        {
            int read = await stream.ReadAsync(chunk, 0, chunk.Length, ct).ConfigureAwait(false);
            if (read == 0) return null;
            bufferMs.Write(chunk, 0, read);
            if (bufferMs.Length > 16 * 1024) return null;

            byte[] current = bufferMs.ToArray();
            headerEndIndex = FindHeaderTerminator(current);
        }

        byte[] allInitial = bufferMs.ToArray();
        string headerBlock = Encoding.ASCII.GetString(allInitial, 0, headerEndIndex);
        string[] lines = headerBlock.Split("\r\n", StringSplitOptions.None);
        if (lines.Length == 0) return null;

        string[] requestLine = lines[0].Split(' ', StringSplitOptions.RemoveEmptyEntries);
        if (requestLine.Length < 2) return null;

        string method = requestLine[0].ToUpperInvariant();
        string target = requestLine[1];

        var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        for (int i = 1; i < lines.Length; i++)
        {
            int colon = lines[i].IndexOf(':');
            if (colon <= 0) continue;
            string name = lines[i][..colon].Trim();
            string value = lines[i][(colon + 1)..].Trim();
            headers[name] = value;
        }

        int bodyStart = headerEndIndex + 4;
        int contentLength = 0;
        if (headers.TryGetValue("content-length", out var clRaw) && int.TryParse(clRaw, out int parsedCl) && parsedCl > 0)
        {
            if (parsedCl > MaxRequestBytes) return null;
            contentLength = parsedCl;
        }

        string body = string.Empty;
        if (contentLength > 0)
        {
            using var bodyMs = new MemoryStream();
            int initialBodyBytes = Math.Min(contentLength, Math.Max(0, allInitial.Length - bodyStart));
            if (initialBodyBytes > 0)
            {
                bodyMs.Write(allInitial, bodyStart, initialBodyBytes);
            }

            while (bodyMs.Length < contentLength)
            {
                int remaining = contentLength - (int)bodyMs.Length;
                int read = await stream.ReadAsync(chunk, 0, Math.Min(chunk.Length, remaining), ct).ConfigureAwait(false);
                if (read == 0) break;
                bodyMs.Write(chunk, 0, read);
            }

            body = Encoding.UTF8.GetString(bodyMs.ToArray());
        }

        return new ParsedHttpRequest(method, target, headers, body);
    }

    private static int FindHeaderTerminator(byte[] data)
    {
        for (int i = 0; i <= data.Length - 4; i++)
        {
            if (data[i] == (byte)'\r' && data[i + 1] == (byte)'\n' &&
                data[i + 2] == (byte)'\r' && data[i + 3] == (byte)'\n')
            {
                return i;
            }
        }
        return -1;
    }

    private static Task WriteJsonResponseAsync(
        NetworkStream stream,
        int statusCode,
        object payload,
        string? corsOrigin,
        CancellationToken ct)
    {
        byte[] bytes = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(payload));
        return WriteResponseAsync(stream, statusCode, "application/json; charset=utf-8", bytes, corsOrigin, "no-store", ct);
    }

    private static async Task WriteResponseAsync(
        NetworkStream stream,
        int statusCode,
        string contentType,
        byte[] body,
        string? corsOrigin,
        string cacheControl,
        CancellationToken ct)
    {
        string reason = statusCode switch
        {
            200 => "OK",
            204 => "No Content",
            400 => "Bad Request",
            403 => "Forbidden",
            404 => "Not Found",
            _ => "Error"
        };

        var sb = new StringBuilder();
        sb.Append($"HTTP/1.1 {statusCode} {reason}\r\n");
        sb.Append($"Content-Type: {contentType}\r\n");
        sb.Append($"Content-Length: {body.Length}\r\n");
        sb.Append($"Cache-Control: {cacheControl}\r\n");
        if (!string.IsNullOrEmpty(corsOrigin))
        {
            sb.Append($"Access-Control-Allow-Origin: {corsOrigin}\r\n");
            sb.Append("Vary: Origin\r\n");
        }
        sb.Append("Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n");
        sb.Append("Access-Control-Allow-Headers: Content-Type\r\n");
        sb.Append("Access-Control-Allow-Private-Network: true\r\n");
        sb.Append("Connection: close\r\n\r\n");

        byte[] headerBytes = Encoding.ASCII.GetBytes(sb.ToString());
        await stream.WriteAsync(headerBytes, 0, headerBytes.Length, ct).ConfigureAwait(false);
        if (body.Length > 0)
        {
            await stream.WriteAsync(body, 0, body.Length, ct).ConfigureAwait(false);
        }
        await stream.FlushAsync(ct).ConfigureAwait(false);
    }

    public void Dispose()
    {
        lock (_lock)
        {
            if (_disposed) return;
            _disposed = true;
            try { _cts?.Cancel(); } catch { }
            try { _ipv4Listener?.Stop(); } catch { }
            try { _ipv6Listener?.Stop(); } catch { }
            _ipv4Listener = null;
            _ipv6Listener = null;
            _port = 0;
        }
    }
}

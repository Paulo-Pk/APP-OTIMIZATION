using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Threading;
using System.Threading.Tasks;
using PCControlUltimate.Core.Models;

namespace PCControlUltimate.Windows.Services;

/// <summary>
/// Network Intelligence & Diagnostics Service (§7):
/// Strictly differentiates:
/// 1) IcmpProbeStatus.Responded (0% loss proven by samples)
/// 2) IcmpProbeStatus.PartialLoss (partial loss proven by samples)
/// 3) IcmpProbeStatus.FilteredOrBlocked (no ICMP reply while host is reachable over TCP -> PacketLossPercent is null / "Não mensurável")
/// 4) IcmpProbeStatus.Inconclusive (insufficient evidence / < 2 probes or indeterminate state -> PacketLossPercent is null / "Inconclusivo")
/// 5) IcmpProbeStatus.Unreachable (destination unreachable proven by multi-sample ICMP + TCP failure -> PacketLossPercent is 100.0)
/// Keeps ICMP latency and TCP handshake time as distinct metrics, and implements real HTTPS external throughput measurement.
/// </summary>
public class NetworkDiagnosticsService
{
    public record VerifiedDiagnosticEndpoint(string Name, string IpAddress, int TcpPort, string DnsHostname);

    public record GameReferenceTarget(string Id, string Server, string Location, string Host, int Port);
    public record GameReferenceMeasurement(
        string Id, string Server, string Location, string Host, string Protocol,
        double? PingMs, double? JitterMs, int TcpFailurePercent,
        string TcpHandshakeState, IReadOnlyList<double> Samples, bool IsSuccess);
    public record GameReferenceMeasurementReport(
        string MeasurementMethod, int TcpReachabilityPercent,
        StructuredNetworkDiagnosticFinding? StructuredDiagnostic,
        IReadOnlyList<GameReferenceMeasurement> Results);

    private static readonly HttpClient SharedHttpClient = new()
    {
        Timeout = TimeSpan.FromSeconds(10)
    };

    private readonly ConcurrentQueue<string> _diagnosticHistory = new();

    public static IReadOnlyList<VerifiedDiagnosticEndpoint> DefaultVerifiedEndpoints { get; } =
    [
        new("Cloudflare Edge Anycast", "1.1.1.1", 443, "one.one.one.one"),
        new("Google Public Edge", "8.8.8.8", 443, "dns.google"),
        new("Quad9 Security Edge", "9.9.9.9", 443, "dns.quad9.net"),
        new("OpenDNS Cisco Umbrella", "208.67.222.222", 443, "resolver1.opendns.com")
    ];

    public IReadOnlyList<string> GetDiagnosticHistory() => _diagnosticHistory.Reverse().ToList();

    /// <summary>
    /// Evaluates a single target's ICMP and TCP outcomes independently.
    /// Never uses TCP handshake results to calculate ICMP packet loss.
    /// Does not classify absence of ICMP response as 100% loss unless there is sufficient multi-probe + TCP failure or explicit ICMP DestinationUnreachable evidence.
    /// </summary>
    public static NetworkTargetProbeResult EvaluateTargetProbeOutcome(
        string targetName,
        string hostOrIp,
        int tcpPort,
        int icmpSent,
        IReadOnlyList<double> icmpSamplesMs,
        TcpConnectionProbeState tcpState,
        double? tcpHandshakeMs,
        int explicitDestinationUnreachableCount = 0)
    {
        int sent = Math.Max(0, icmpSent);
        int received = icmpSamplesMs?.Count ?? 0;
        int lost = Math.Max(0, sent - received);
        bool isTcpConnected = tcpState == TcpConnectionProbeState.Connected;

        IcmpProbeStatus icmpStatus;
        double? icmpLossPct;
        double? icmpAvgMs = null;

        if (sent <= 0)
        {
            icmpStatus = IcmpProbeStatus.NotTested;
            icmpLossPct = null;
        }
        else if (received > 0 && icmpSamplesMs != null)
        {
            icmpAvgMs = Math.Round(icmpSamplesMs.Average(), 1);
            double loss = Math.Round((double)lost / sent * 100.0, 1);
            icmpLossPct = loss;
            icmpStatus = loss == 0.0 ? IcmpProbeStatus.Responded : IcmpProbeStatus.PartialLoss;
        }
        else if (isTcpConnected || tcpState == TcpConnectionProbeState.ConnectionRefused)
        {
            // Host responded at the TCP stack (SYN-ACK or RST), so the host is alive; absence of ICMP Echo Reply means ICMP is filtered/blocked
            icmpStatus = IcmpProbeStatus.FilteredOrBlocked;
            icmpLossPct = null;
        }
        else if (explicitDestinationUnreachableCount > 0 || tcpState == TcpConnectionProbeState.NetworkUnreachable)
        {
            // Explicit ICMP DestinationUnreachable reply or OS routing table NetworkUnreachable confirms destination unreachability
            icmpStatus = IcmpProbeStatus.Unreachable;
            icmpLossPct = 100.0;
        }
        else if (sent < 2 || tcpState == TcpConnectionProbeState.FilteredPort)
        {
            // Insufficient samples (< 2) or filtered port without definitive unreachability -> Inconclusive (never claim 100% packet loss without sufficient evidence)
            icmpStatus = IcmpProbeStatus.Inconclusive;
            icmpLossPct = null;
        }
        else
        {
            // Multiple ICMP probes failed (>= 2) AND TCP timed out / failed to reach destination
            icmpStatus = IcmpProbeStatus.Unreachable;
            icmpLossPct = 100.0;
        }

        string icmpText = icmpStatus switch
        {
            IcmpProbeStatus.Responded => $"{icmpAvgMs:F1} ms (Perda ICMP: 0.0%)",
            IcmpProbeStatus.PartialLoss => $"{icmpAvgMs:F1} ms (Perda ICMP: {icmpLossPct:F1}%)",
            IcmpProbeStatus.FilteredOrBlocked => "Não mensurável (ICMP Filtrado/Bloqueado)",
            IcmpProbeStatus.Inconclusive => "Inconclusivo (Evidência insuficiente)",
            IcmpProbeStatus.NotTested => "Não testado",
            _ => "Inacessível (100.0% perda ICMP)"
        };

        string tcpText = isTcpConnected && tcpHandshakeMs.HasValue
            ? $"Connected ({tcpHandshakeMs:F1} ms)"
            : tcpState.ToString();

        return new NetworkTargetProbeResult(
            TargetName: targetName,
            HostOrIp: hostOrIp,
            TcpPort: tcpPort,
            IcmpStatus: icmpStatus,
            IcmpLatencyMs: icmpAvgMs,
            IcmpPacketLossPercent: icmpLossPct,
            TcpHandshakeMs: tcpHandshakeMs,
            TcpState: tcpState,
            IsTcpConnected: isTcpConnected,
            StatusDescription: $"ICMP: {icmpText} | TCP:{tcpPort}: {tcpText}"
        );
    }

    public async Task<NetworkDiagnosticsReport> RunDiagnosticsAsync(
        string targetHost = "1.1.1.1",
        int sampleCount = 6,
        CancellationToken cancellationToken = default)
    {
        var icmpSamples = new List<double>();
        int icmpSent = Math.Max(3, sampleCount);
        int explicitUnreachable = 0;

        using var ping = new Ping();
        for (int i = 0; i < icmpSent; i++)
        {
            cancellationToken.ThrowIfCancellationRequested();
            try
            {
                var reply = await ping.SendPingAsync(targetHost, 1500);
                if (reply.Status == IPStatus.Success)
                {
                    icmpSamples.Add(reply.RoundtripTime);
                }
                else if (reply.Status is IPStatus.DestinationHostUnreachable
                         or IPStatus.DestinationNetworkUnreachable
                         or IPStatus.DestinationUnreachable)
                {
                    explicitUnreachable++;
                }
            }
            catch { }

            if (i < icmpSent - 1)
                await Task.Delay(50, cancellationToken);
        }

        var tcpResult = await ProbeTcpEndpointAsync(targetHost, 443, 1800, cancellationToken);
        var dnsResult = await MeasureDnsResolutionAsync("steampowered.com", cancellationToken);

        var targetProbe = EvaluateTargetProbeOutcome(
            $"Alvo {targetHost}",
            targetHost,
            443,
            icmpSent,
            icmpSamples,
            tcpResult.State,
            tcpResult.LatencyMs,
            explicitUnreachable
        );

        var report = BuildAggregateReportFromTargets(
            targetHost,
            new[] { targetProbe },
            dnsResult.LatencyMs,
            dnsResult.State
        );

        RecordHistoryEntry($"[{DateTime.UtcNow:HH:mm:ss} UTC] {report.DiagnosticSummary}");
        return report;
    }

    /// <summary>
    /// Multi-target real network diagnostic across verified TCP/HTTPS and ICMP endpoints.
    /// Keeps ICMP latency/loss, TCP handshake states/time, and DNS resolution strictly separated.
    /// </summary>
    public async Task<NetworkDiagnosticsReport> RunRealDiagnosticsAsync(CancellationToken cancellationToken = default)
    {
        // Probe independent endpoints and multiple DNS hosts concurrently.
        var targetTask = Task.WhenAll(
            DefaultVerifiedEndpoints.Select(endpoint => ProbeEndpointAsync(endpoint, cancellationToken))
        );
        var dnsHosts = new[] { "cloudflare.com", "google.com", "steampowered.com" };
        var dnsTasks = Task.WhenAll(
            dnsHosts.Select(async host =>
            {
                var probe = await MeasureDnsResolutionAsync(host, cancellationToken);
                return (Host: host, Probe: probe);
            })
        );

        await Task.WhenAll(targetTask, dnsTasks);
        cancellationToken.ThrowIfCancellationRequested();

        var targetResults = await targetTask;
        var dnsResults = await dnsTasks;

        var successfulDns = dnsResults.Where(d => d.Probe.LatencyMs.HasValue).ToList();
        double? avgDnsMs = successfulDns.Count > 0
            ? Math.Round(successfulDns.Average(d => d.Probe.LatencyMs!.Value), 1)
            : null;
        DnsResolutionState primaryDnsState = successfulDns.Count > 0
            ? (avgDnsMs < 2.0 ? DnsResolutionState.CacheHit : DnsResolutionState.Resolved)
            : dnsResults[0].Probe.State;

        var dnsCheckList = dnsResults
            .Select(d => new DnsQueryResult(
                Hostname: d.Host,
                Status: d.Probe.State.ToString(),
                ResolutionMs: d.Probe.LatencyMs.HasValue ? (long)Math.Round(d.Probe.LatencyMs.Value) : -1L
            ))
            .ToList();

        var report = BuildAggregateReportFromTargets(
            "Multi-Target (Cloudflare / Google / Quad9 / OpenDNS)",
            targetResults,
            avgDnsMs,
            primaryDnsState,
            dnsCheckList
        );

        RecordHistoryEntry($"[{DateTime.UtcNow:HH:mm:ss} UTC] {report.DiagnosticSummary}");
        return report;
    }

    private static async Task<NetworkTargetProbeResult> ProbeEndpointAsync(
        VerifiedDiagnosticEndpoint endpoint,
        CancellationToken cancellationToken)
    {
        const int icmpSent = 3;
        int explicitUnreachable = 0;
        var icmpSamples = new List<double>();

        using var endpointCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        endpointCts.CancelAfter(TimeSpan.FromSeconds(8));
        CancellationToken probeCt = endpointCts.Token;

        // Run two TCP handshake samples concurrently with three ICMP probes so cold-route
        // spikes are smoothed while staying well below the local agent timeout.
        var tcpTask = Task.Run(async () =>
        {
            var tcpSamples = new List<double>(2);
            TcpConnectionProbeState lastState = TcpConnectionProbeState.Timeout;

            for (int i = 0; i < 2; i++)
            {
                if (probeCt.IsCancellationRequested) break;
                var sample = await ProbeTcpEndpointAsync(endpoint.IpAddress, endpoint.TcpPort, 2000, probeCt);
                if (sample.State == TcpConnectionProbeState.Connected && sample.LatencyMs.HasValue)
                {
                    tcpSamples.Add(sample.LatencyMs.Value);
                }
                else
                {
                    lastState = sample.State;
                }
            }

            if (tcpSamples.Count > 0)
            {
                return ((double?)Math.Round(tcpSamples.Average(), 1), TcpConnectionProbeState.Connected);
            }
            return ((double?)null, lastState);
        }, probeCt);

        using (var ping = new Ping())
        {
            for (int i = 0; i < icmpSent; i++)
            {
                if (probeCt.IsCancellationRequested) break;
                try
                {
                    var reply = await ping.SendPingAsync(endpoint.IpAddress, 1400);
                    if (reply.Status == IPStatus.Success)
                    {
                        icmpSamples.Add(reply.RoundtripTime);
                    }
                    else if (reply.Status is IPStatus.DestinationHostUnreachable
                             or IPStatus.DestinationNetworkUnreachable
                             or IPStatus.DestinationUnreachable)
                    {
                        explicitUnreachable++;
                    }
                }
                catch (Exception) when (!cancellationToken.IsCancellationRequested) { }
            }
        }

        (double? LatencyMs, TcpConnectionProbeState State) tcpProbe;
        try
        {
            tcpProbe = await tcpTask;
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            tcpProbe = (null, TcpConnectionProbeState.Timeout);
        }

        return EvaluateTargetProbeOutcome(
            endpoint.Name,
            endpoint.IpAddress,
            endpoint.TcpPort,
            icmpSent,
            icmpSamples,
            tcpProbe.State,
            tcpProbe.LatencyMs,
            explicitUnreachable
        );
    }


    private static readonly IReadOnlyDictionary<string, GameReferenceTarget> GameReferenceTargets =
        new Dictionary<string, GameReferenceTarget>(StringComparer.OrdinalIgnoreCase)
        {
            ["cs2"] = new("game-cs2", "Counter-Strike 2 · referência Steam", "Endpoint público Steam", "steampowered.com", 443),
            ["valorant"] = new("game-valorant", "VALORANT · referência Riot Games", "Endpoint público Riot", "riotgames.com", 443),
            ["fortnite"] = new("game-fortnite", "Fortnite · referência Epic", "Endpoint público Epic", "epicgames.com", 443),
            ["apex"] = new("game-apex", "Apex Legends · referência EA", "Endpoint público EA", "ea.com", 443),
            ["lol"] = new("game-lol", "League of Legends · referência Riot", "Endpoint público Riot", "leagueoflegends.com", 443),
            ["r6"] = new("game-r6", "Rainbow Six Siege · referência Ubisoft", "Endpoint público Ubisoft", "ubisoft.com", 443),
            ["rocketleague"] = new("game-rocketleague", "Rocket League · referência oficial", "Endpoint público Rocket League", "rocketleague.com", 443),
            // Safe allowlisted publisher/platform endpoints for dynamically detected installed games
            ["steam"] = new("platform-steam", "Steam · referência oficial", "Endpoint público Steam", "steampowered.com", 443),
            ["riot"] = new("platform-riot", "Riot Games · referência oficial", "Endpoint público Riot", "riotgames.com", 443),
            ["epic"] = new("platform-epic", "Epic Games · referência oficial", "Endpoint público Epic", "epicgames.com", 443),
            ["ea"] = new("platform-ea", "EA app · referência oficial", "Endpoint público EA", "ea.com", 443),
            ["ubisoft"] = new("platform-ubisoft", "Ubisoft Connect · referência oficial", "Endpoint público Ubisoft", "ubisoft.com", 443),
            ["battlenet"] = new("platform-battlenet", "Battle.net · referência oficial", "Endpoint público Blizzard", "battle.net", 443),
            ["xbox"] = new("platform-xbox", "Xbox / Microsoft Store · referência oficial", "Endpoint público Xbox Live", "xboxlive.com", 443),
            ["rockstar"] = new("platform-rockstar", "Rockstar Games · referência oficial", "Endpoint público Rockstar", "rockstargames.com", 443),
            ["gog"] = new("platform-gog", "GOG Galaxy · referência oficial", "Endpoint público GOG", "gog.com", 443),
            ["cloudflare"] = new("platform-cloudflare", "Cloudflare Edge · referência geral", "Endpoint público Anycast", "1.1.1.1", 443)
        };

    public async Task<GameReferenceMeasurementReport> MeasureGameReferenceTargetsAsync(
        IEnumerable<string> selectedGameIds,
        CancellationToken cancellationToken = default)
    {
        var resolvedTargets = new List<GameReferenceTarget>();
        var seenKeys = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        foreach (string rawEntry in selectedGameIds ?? Array.Empty<string>())
        {
            if (string.IsNullOrWhiteSpace(rawEntry)) continue;
            string trimmed = rawEntry.Trim();
            int pipeIdx = trimmed.IndexOf('|');
            string key = pipeIdx >= 0 ? trimmed[..pipeIdx].Trim() : trimmed;
            string customLabel = pipeIdx >= 0 ? trimmed[(pipeIdx + 1)..].Trim() : string.Empty;

            if (!GameReferenceTargets.TryGetValue(key, out var baseTarget)) continue;

            string safeLabel = customLabel.Length > 80 ? customLabel[..80] : customLabel;
            string uniqueKey = string.IsNullOrWhiteSpace(safeLabel)
                ? baseTarget.Id
                : $"{baseTarget.Id}:{safeLabel}";
            if (!seenKeys.Add(uniqueKey)) continue;

            if (!string.IsNullOrWhiteSpace(safeLabel))
            {
                resolvedTargets.Add(baseTarget with
                {
                    Id = uniqueKey,
                    Server = $"{safeLabel} ({baseTarget.Location})"
                });
            }
            else
            {
                resolvedTargets.Add(baseTarget);
            }

            if (resolvedTargets.Count >= 16) break;
        }

        var targets = resolvedTargets.ToArray();

        if (targets.Length == 0)
        {
            var emptyDiagnostic = new StructuredNetworkDiagnosticFinding(
                WhatWasTested: "Nenhum jogo autorizado foi selecionado.",
                WhatFailed: "Nenhum endpoint foi consultado.",
                EvidenceFound: "A lista de IDs não contém jogos do catálogo fechado.",
                ProbableCause: "Seleção vazia ou ID não reconhecido.",
                RecommendedSolution: "Selecione um jogo disponível no catálogo.",
                VerificationSteps: "Execute novamente após selecionar ao menos um jogo."
            );
            return new GameReferenceMeasurementReport(
                "TCP_HANDSHAKE_RTT_SEPARATED_FROM_ICMP", 0, emptyDiagnostic,
                Array.Empty<GameReferenceMeasurement>());
        }

        var measurements = await Task.WhenAll(targets.Select(async target =>
        {
            const int totalProbes = 3;
            var samples = new List<double>();
            int failedCount = 0;
            TcpConnectionProbeState lastState = TcpConnectionProbeState.ConnectionFailure;

            for (int i = 0; i < totalProbes; i++)
            {
                cancellationToken.ThrowIfCancellationRequested();
                var probe = await ProbeTcpEndpointAsync(target.Host, target.Port, 1800, cancellationToken);
                if (probe.State == TcpConnectionProbeState.Connected && probe.LatencyMs.HasValue)
                    samples.Add(probe.LatencyMs.Value);
                else
                {
                    failedCount++;
                    lastState = probe.State;
                }

                if (i < totalProbes - 1)
                    await Task.Delay(40, cancellationToken);
            }

            double? average = samples.Count > 0 ? samples.Average() : null;
            double? jitter = null;
            if (samples.Count > 1 && average.HasValue)
            {
                double variance = samples.Sum(value => Math.Pow(value - average.Value, 2)) / samples.Count;
                jitter = Math.Round(Math.Sqrt(variance), 1);
            }

            return new GameReferenceMeasurement(
                Id: target.Id,
                Server: target.Server,
                Location: target.Location,
                Host: target.Host,
                Protocol: $"TCP:{target.Port} Handshake",
                PingMs: average.HasValue ? Math.Round(average.Value, 1) : null,
                JitterMs: jitter,
                TcpFailurePercent: (int)Math.Round((double)failedCount / totalProbes * 100.0),
                TcpHandshakeState: samples.Count > 0 ? "Connected" : lastState.ToString(),
                Samples: samples.Select(value => Math.Round(value, 1)).ToArray(),
                IsSuccess: samples.Count > 0
            );
        }));

        int connectedCount = measurements.Count(result => result.IsSuccess);
        int reachability = (int)Math.Round((double)connectedCount / measurements.Length * 100.0);
        var diagnostic = new StructuredNetworkDiagnosticFinding(
            WhatWasTested: "Handshakes TCP:443 em endpoints públicos de referência dos jogos selecionados.",
            WhatFailed: connectedCount == measurements.Length
                ? "Nenhuma falha de handshake TCP nas amostras."
                : $"{measurements.Length - connectedCount} endpoint(s) tiveram timeout, bloqueio ou recusa de conexão.",
            EvidenceFound: $"{connectedCount}/{measurements.Length} endpoints aceitaram ao menos um handshake TCP. Isso não representa perda ICMP/UDP.",
            ProbableCause: connectedCount > 0
                ? "Há conectividade com parte dos endpoints; falhas individuais podem ser filtro, timeout ou indisponibilidade do serviço."
                : "Nenhum endpoint selecionado aceitou conexão TCP; a medição não identifica sozinha a causa.",
            RecommendedSolution: "Use os tempos apenas como referência de conectividade TCP; eles não medem ping da partida.",
            VerificationSteps: "Compare os resultados em outra rede e consulte a telemetria dentro do próprio jogo."
        );

        return new GameReferenceMeasurementReport(
            "TCP_HANDSHAKE_RTT_SEPARATED_FROM_ICMP", reachability, diagnostic, measurements);
    }

    /// <summary>
    /// Executes a real external HTTPS download throughput measurement against Cloudflare Speed CDN.
    /// Never fabricates or simulates throughput values.
    /// </summary>
    public async Task<ExternalThroughputResult> MeasureExternalThroughputAsync(CancellationToken cancellationToken = default)
    {
        string[] candidateUrls =
        {
            "https://speed.cloudflare.com/__down?bytes=5000000",
            "https://speed.cloudflare.com/__down?bytes=2000000"
        };

        string lastUrl = candidateUrls[0];
        string lastError = "Origem externa inacessível neste ambiente.";

        foreach (string sourceUrl in candidateUrls)
        {
            lastUrl = sourceUrl;
            try
            {
                using var req = new HttpRequestMessage(HttpMethod.Get, sourceUrl);
                req.Headers.CacheControl = new System.Net.Http.Headers.CacheControlHeaderValue { NoCache = true };

                // Resolve DNS + TCP + TLS headers BEFORE starting the transfer stopwatch so handshake latency does not under-report Mbps.
                using var response = await SharedHttpClient.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, cancellationToken);
                if (!response.IsSuccessStatusCode)
                {
                    lastError = $"HTTP {(int)response.StatusCode} ({response.ReasonPhrase})";
                    continue;
                }

                await using var stream = await response.Content.ReadAsStreamAsync(cancellationToken);
                byte[] buffer = new byte[64 * 1024];
                long bytes = 0;

                var sw = Stopwatch.StartNew();
                while (true)
                {
                    int read = await stream.ReadAsync(buffer.AsMemory(0, buffer.Length), cancellationToken);
                    if (read <= 0) break;
                    bytes += read;
                }
                sw.Stop();

                long durationMs = Math.Max(1L, sw.ElapsedMilliseconds);
                double seconds = sw.Elapsed.TotalSeconds;

                if (bytes <= 0 || seconds <= 0)
                {
                    lastError = "Transferência vazia ou tempo inválido.";
                    continue;
                }

                double mbps = Math.Round((bytes * 8.0) / (seconds * 1_000_000.0), 1);
                RecordHistoryEntry($"[{DateTime.UtcNow:HH:mm:ss} UTC] Throughput externo medido: {mbps:F1} Mbps ({bytes / 1024} KB em {durationMs} ms)");

                return new ExternalThroughputResult(
                    Available: true,
                    DownloadMbps: mbps,
                    BytesTransferred: bytes,
                    DurationMs: durationMs,
                    SourceUrl: sourceUrl,
                    ErrorReason: null
                );
            }
            catch (Exception ex) when (!cancellationToken.IsCancellationRequested)
            {
                lastError = $"Origem externa inacessível neste ambiente: {ex.Message}";
            }
        }

        RecordHistoryEntry($"[{DateTime.UtcNow:HH:mm:ss} UTC] Throughput externo indisponível: {lastError}");
        return new ExternalThroughputResult(false, null, 0, 0, lastUrl, lastError);
    }

    public static NetworkDiagnosticsReport BuildAggregateReportFromTargets(
        string summaryLabel,
        IReadOnlyList<NetworkTargetProbeResult> targetResults,
        double? dnsLatencyMs,
        DnsResolutionState dnsState,
        IReadOnlyList<DnsQueryResult>? extraDnsChecks = null)
    {
        if (targetResults == null || targetResults.Count == 0)
        {
            return new NetworkDiagnosticsReport(
                TargetHost: summaryLabel,
                AverageLatencyMs: 0,
                JitterMs: 0,
                PacketLossPercent: null,
                IsStableForGaming: false,
                DiagnosticSummary: "Nenhum alvo testado (Inconclusivo).",
                DnsResolutionMs: dnsLatencyMs,
                TargetResults: Array.Empty<NetworkTargetProbeResult>(),
                StructuredFinding: null,
                TcpReachabilityPercent: 0.0,
                IcmpStatus: IcmpProbeStatus.Inconclusive,
                IcmpPacketLossPercent: null,
                TcpState: TcpConnectionProbeState.ConnectionFailure,
                DnsState: dnsState,
                AverageIcmpLatencyMs: null,
                AverageTcpHandshakeMs: null,
                EndpointDetails: Array.Empty<NetworkEndpointTestResult>(),
                DnsChecks: Array.Empty<DnsQueryResult>()
            );
        }

        int tcpConnectedCount = targetResults.Count(t => t.IsTcpConnected);
        double tcpReachabilityPct = Math.Round((double)tcpConnectedCount / targetResults.Count * 100.0, 1);

        var icmpMeasurableTargets = targetResults
            .Where(t => t.IcmpStatus is IcmpProbeStatus.Responded or IcmpProbeStatus.PartialLoss && t.IcmpPacketLossPercent.HasValue)
            .ToList();

        IcmpProbeStatus overallIcmpStatus;
        double? overallIcmpLossPercent;

        if (icmpMeasurableTargets.Count > 0)
        {
            double avgIcmpLoss = Math.Round(icmpMeasurableTargets.Average(t => t.IcmpPacketLossPercent!.Value), 1);
            overallIcmpLossPercent = avgIcmpLoss;
            overallIcmpStatus = avgIcmpLoss == 0.0 ? IcmpProbeStatus.Responded : IcmpProbeStatus.PartialLoss;
        }
        else if (targetResults.Any(t => t.IcmpStatus == IcmpProbeStatus.FilteredOrBlocked))
        {
            // ICMP is filtered/blocked while host is reachable over TCP: PacketLossPercent MUST remain null (never 0.0 or 100.0!)
            overallIcmpStatus = IcmpProbeStatus.FilteredOrBlocked;
            overallIcmpLossPercent = null;
        }
        else if (targetResults.All(t => t.IcmpStatus == IcmpProbeStatus.Unreachable))
        {
            overallIcmpStatus = IcmpProbeStatus.Unreachable;
            overallIcmpLossPercent = 100.0;
        }
        else
        {
            overallIcmpStatus = IcmpProbeStatus.Inconclusive;
            overallIcmpLossPercent = null;
        }

        // Keep ICMP latency and TCP handshake time strictly separated!
        var icmpLatencies = targetResults.Where(t => t.IcmpLatencyMs.HasValue).Select(t => t.IcmpLatencyMs!.Value).ToList();
        var tcpLatencies = targetResults.Where(t => t.TcpHandshakeMs.HasValue).Select(t => t.TcpHandshakeMs!.Value).ToList();

        double? avgIcmpLatencyMs = icmpLatencies.Count > 0 ? Math.Round(icmpLatencies.Average(), 1) : null;
        double? avgTcpHandshakeMs = tcpLatencies.Count > 0 ? Math.Round(tcpLatencies.Average(), 1) : null;

        double primaryDisplayLatency = avgIcmpLatencyMs ?? avgTcpHandshakeMs ?? 0.0;
        double jitter = icmpLatencies.Count > 1
            ? CalculateJitter(icmpLatencies)
            : CalculateJitter(tcpLatencies);

        var overallTcpState = tcpConnectedCount > 0
            ? TcpConnectionProbeState.Connected
            : targetResults[0].TcpState;

        bool isStable = (icmpLatencies.Count > 0 || tcpConnectedCount > 0) &&
                        primaryDisplayLatency < 85.0 &&
                        jitter < 15.0 &&
                        (!overallIcmpLossPercent.HasValue || overallIcmpLossPercent.Value < 2.0) &&
                        overallIcmpStatus != IcmpProbeStatus.Unreachable &&
                        dnsState is not (DnsResolutionState.DnsResolutionFailure or DnsResolutionState.ServerUnreachable);

        var finding = BuildStructuredFinding(
            summaryLabel,
            avgIcmpLatencyMs,
            avgTcpHandshakeMs,
            jitter,
            overallIcmpStatus,
            overallIcmpLossPercent,
            overallTcpState,
            tcpReachabilityPct,
            dnsState
        );

        var uiEndpoints = targetResults.Select(t => new NetworkEndpointTestResult(
            Name: $"{t.TargetName} ({t.HostOrIp})",
            IcmpRoundtripMs: t.IcmpLatencyMs.HasValue ? $"{t.IcmpLatencyMs.Value:F1}" : "N/M (Filtrado)",
            TcpConnectMs: t.TcpHandshakeMs.HasValue ? $"{t.TcpHandshakeMs.Value:F1}" : t.TcpState.ToString(),
            Note: t.StatusDescription
        )).ToList();

        var uiDns = extraDnsChecks != null && extraDnsChecks.Count > 0
            ? extraDnsChecks.ToList()
            : new List<DnsQueryResult>
            {
                new(
                    Hostname: "steampowered.com",
                    Status: dnsState.ToString(),
                    ResolutionMs: dnsLatencyMs.HasValue ? (long)Math.Round(dnsLatencyMs.Value) : -1L
                )
            };

        string icmpSummaryStr = overallIcmpLossPercent.HasValue
            ? $"Perda ICMP: {overallIcmpLossPercent.Value:F1}% ({overallIcmpStatus})"
            : overallIcmpStatus == IcmpProbeStatus.FilteredOrBlocked
                ? "Perda ICMP: Não mensurável (ICMP Filtrado)"
                : "Perda ICMP: Inconclusivo";

        string icmpRttStr = avgIcmpLatencyMs.HasValue ? $"{avgIcmpLatencyMs.Value:F1} ms" : "N/M";
        string tcpRttStr = avgTcpHandshakeMs.HasValue ? $"{avgTcpHandshakeMs.Value:F1} ms" : "N/M";

        string summary = $"{icmpSummaryStr} | Latência ICMP: {icmpRttStr} | Handshake TCP: {tcpRttStr} ({overallTcpState}, {tcpReachabilityPct:F0}%) | DNS: {dnsState} | Jitter: {jitter:F1} ms";

        return new NetworkDiagnosticsReport(
            TargetHost: summaryLabel,
            AverageLatencyMs: primaryDisplayLatency,
            JitterMs: jitter,
            PacketLossPercent: overallIcmpLossPercent,
            IsStableForGaming: isStable,
            DiagnosticSummary: summary,
            DnsResolutionMs: dnsLatencyMs,
            TargetResults: targetResults,
            StructuredFinding: finding,
            TcpReachabilityPercent: tcpReachabilityPct,
            IcmpStatus: overallIcmpStatus,
            IcmpPacketLossPercent: overallIcmpLossPercent,
            TcpState: overallTcpState,
            DnsState: dnsState,
            AverageIcmpLatencyMs: avgIcmpLatencyMs,
            AverageTcpHandshakeMs: avgTcpHandshakeMs,
            EndpointDetails: uiEndpoints,
            DnsChecks: uiDns
        );
    }

    public static async Task<(double? LatencyMs, TcpConnectionProbeState State)> ProbeTcpEndpointAsync(
        string host,
        int port,
        int timeoutMs,
        CancellationToken ct)
    {
        using var socket = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp);
        var sw = Stopwatch.StartNew();
        try
        {
            using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeoutCts.CancelAfter(timeoutMs);
            await socket.ConnectAsync(host, port, timeoutCts.Token);
            sw.Stop();
            return (Math.Round(sw.Elapsed.TotalMilliseconds, 1), TcpConnectionProbeState.Connected);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            return (null, TcpConnectionProbeState.Timeout);
        }
        catch (SocketException sockEx)
        {
            return sockEx.SocketErrorCode switch
            {
                SocketError.ConnectionRefused => (null, TcpConnectionProbeState.ConnectionRefused),
                SocketError.TimedOut => (null, TcpConnectionProbeState.Timeout),
                SocketError.NetworkUnreachable or SocketError.HostUnreachable =>
                    (null, TcpConnectionProbeState.NetworkUnreachable),
                SocketError.AccessDenied =>
                    (null, TcpConnectionProbeState.FilteredPort),
                _ => (null, TcpConnectionProbeState.ConnectionFailure)
            };
        }
        catch
        {
            return (null, TcpConnectionProbeState.ConnectionFailure);
        }
    }

    public static async Task<(double? LatencyMs, DnsResolutionState State)> MeasureDnsResolutionAsync(
        string hostname,
        CancellationToken ct)
    {
        var sw = Stopwatch.StartNew();
        try
        {
            using var dnsTimeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            dnsTimeoutCts.CancelAfter(TimeSpan.FromSeconds(3));
            var addresses = await Dns.GetHostAddressesAsync(hostname, dnsTimeoutCts.Token);
            sw.Stop();
            if (addresses == null || addresses.Length == 0)
            {
                return (null, DnsResolutionState.DnsResolutionFailure);
            }

            double ms = Math.Round(sw.Elapsed.TotalMilliseconds, 1);
            var state = ms < 2.0 ? DnsResolutionState.CacheHit : DnsResolutionState.Resolved;
            return (ms, state);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            return (null, DnsResolutionState.ServerUnreachable);
        }
        catch (SocketException sockEx) when (sockEx.SocketErrorCode is SocketError.NetworkUnreachable or SocketError.HostUnreachable or SocketError.TimedOut)
        {
            return (null, DnsResolutionState.ServerUnreachable);
        }
        catch
        {
            return (null, DnsResolutionState.DnsResolutionFailure);
        }
    }

    public static double CalculateJitter(IReadOnlyList<double> samples)
    {
        if (samples == null || samples.Count <= 1) return 0.0;
        double sumDiffs = 0;
        for (int i = 1; i < samples.Count; i++)
        {
            sumDiffs += Math.Abs(samples[i] - samples[i - 1]);
        }
        return Math.Round(sumDiffs / (samples.Count - 1), 1);
    }

    private void RecordHistoryEntry(string entry)
    {
        _diagnosticHistory.Enqueue(entry);
        while (_diagnosticHistory.Count > 50)
        {
            _diagnosticHistory.TryDequeue(out _);
        }
    }

    private static StructuredNetworkDiagnosticFinding BuildStructuredFinding(
        string testedScope,
        double? avgIcmpLatencyMs,
        double? avgTcpHandshakeMs,
        double jitterMs,
        IcmpProbeStatus icmpStatus,
        double? icmpLossPercent,
        TcpConnectionProbeState tcpState,
        double tcpReachabilityPct,
        DnsResolutionState dnsState)
    {
        if (dnsState is DnsResolutionState.DnsResolutionFailure or DnsResolutionState.ServerUnreachable)
        {
            return new StructuredNetworkDiagnosticFinding(
                WhatWasTested: testedScope,
                WhatFailed: $"Falha de resolução de nomes DNS ({dnsState})",
                EvidenceFound: $"Estado DNS: {dnsState} | Estado TCP: {tcpState} | Estado ICMP: {icmpStatus}",
                ProbableCause: "Servidor DNS configurado indisponível, bloqueio na porta UDP 53 ou queda de link.",
                RecommendedSolution: "Verifique a configuração de DNS do adaptador (ex.: 1.1.1.1 ou 8.8.8.8).",
                VerificationSteps: "Execute novamente o benchmark DNS no Network Lab."
            );
        }

        if (icmpStatus == IcmpProbeStatus.FilteredOrBlocked)
        {
            return new StructuredNetworkDiagnosticFinding(
                WhatWasTested: testedScope,
                WhatFailed: "ICMP Echo bloqueado/filtrado (Perda ICMP Não Mensurável); pilha TCP alcançável",
                EvidenceFound: $"Estado ICMP: {icmpStatus} (Perda ICMP: Não mensurável) | Estado TCP: {tcpState} ({tcpReachabilityPct:F0}%) | Handshake TCP: {(avgTcpHandshakeMs.HasValue ? $"{avgTcpHandshakeMs:F1} ms" : "N/M")}",
                ProbableCause: "Firewall local, roteador ou provedor bloqueando pacotes ICMP Echo Request sem impedir tráfego TCP.",
                RecommendedSolution: "Nenhuma intervenção obrigatória; o bloqueio ICMP torna a medição de perda ICMP inconclusiva, mantendo o TCP independente.",
                VerificationSteps: "Verifique regras de ICMP no firewall caso deseje telemetria via Ping."
            );
        }

        if (icmpStatus == IcmpProbeStatus.Inconclusive)
        {
            return new StructuredNetworkDiagnosticFinding(
                WhatWasTested: testedScope,
                WhatFailed: "Teste ICMP inconclusivo por evidência insuficiente",
                EvidenceFound: $"Estado ICMP: {icmpStatus} (Perda ICMP: Inconclusiva) | Estado TCP: {tcpState}",
                ProbableCause: "Quantidade de amostras insuficiente ou filtragem intermediária sem confirmação de queda total.",
                RecommendedSolution: "Execute novamente o diagnóstico com no mínimo 3 amostras por destino.",
                VerificationSteps: "Confirme estado Responded ou FilteredOrBlocked na próxima bateria."
            );
        }

        if (tcpState != TcpConnectionProbeState.Connected && icmpStatus == IcmpProbeStatus.Unreachable)
        {
            return new StructuredNetworkDiagnosticFinding(
                WhatWasTested: testedScope,
                WhatFailed: $"Inacessibilidade comprovada ICMP ({icmpStatus}) e falha TCP ({tcpState})",
                EvidenceFound: $"Estado ICMP: {icmpStatus} (100.0% perda) | Estado TCP: {tcpState} | Estado DNS: {dnsState}",
                ProbableCause: "Sem conectividade externa à internet ou bloqueio total de saída no gateway.",
                RecommendedSolution: "Verifique o cabo Ethernet/Wi-Fi e o gateway padrão.",
                VerificationSteps: "Reexecute o teste no Network Lab."
            );
        }

        if (icmpLossPercent.HasValue && icmpLossPercent.Value >= 2.0)
        {
            return new StructuredNetworkDiagnosticFinding(
                WhatWasTested: testedScope,
                WhatFailed: $"Perda parcial comprovada de pacotes ICMP ({icmpLossPercent.Value:F1}%)",
                EvidenceFound: $"Estado ICMP: {icmpStatus} ({icmpLossPercent.Value:F1}%) | Latência ICMP: {(avgIcmpLatencyMs.HasValue ? $"{avgIcmpLatencyMs:F1} ms" : "N/M")} | Handshake TCP: {(avgTcpHandshakeMs.HasValue ? $"{avgTcpHandshakeMs:F1} ms" : "N/M")} | Jitter: {jitterMs:F1} ms",
                ProbableCause: "Congestionamento na rede local, interferência Wi-Fi ou saturação no provedor.",
                RecommendedSolution: "Prefira cabo Ethernet e feche downloads em segundo plano.",
                VerificationSteps: "Execute nova bateria ICMP e confirme perda 0%."
            );
        }

        return new StructuredNetworkDiagnosticFinding(
            WhatWasTested: testedScope,
            WhatFailed: "Nenhuma falha detectada",
            EvidenceFound: $"Estado ICMP: {icmpStatus} (Perda: {icmpLossPercent ?? 0.0:F1}%) | Latência ICMP: {(avgIcmpLatencyMs.HasValue ? $"{avgIcmpLatencyMs:F1} ms" : "N/M")} | Handshake TCP: {(avgTcpHandshakeMs.HasValue ? $"{avgTcpHandshakeMs:F1} ms" : "N/M")} ({tcpState}) | DNS: {dnsState}",
            ProbableCause: "Rota direta saudável com respostas ICMP, TCP e DNS independentes verificadas.",
            RecommendedSolution: "Mantenha a rota direta atual.",
            VerificationSteps: "Monitoramento contínuo disponível no Network Lab."
        );
    }

    public record ActiveNetworkAdapterInfo(
        string Id,
        string Name,
        string Description,
        string AdapterType,
        double SpeedMbps,
        IReadOnlyList<string> CurrentDnsServers,
        string GatewayIp,
        double? GatewayPingMs,
        bool IsPrimary
    );

    public record DnsBenchmarkEntry(
        string Id,
        string Provider,
        string DnsIp,
        string SecondaryIp,
        string Description,
        double? ResolveTimeMs,
        double? MinMs,
        double? MaxMs,
        int SuccessRatePercent,
        string Status,
        bool IsSuccess,
        bool IsSystemDefault
    );

    public record GamingTcpStatus(
        bool IsApplied,
        bool NetworkThrottlingDisabled,
        bool TcpNoDelayActive,
        string ActiveInterfaceName,
        bool QosZeroReserveActive = false,
        bool MmcssGamingPriorityActive = false,
        bool WifiScanSuppressionActive = false
    );

    public record DnsAndRouteBenchmarkReport(
        IReadOnlyList<ActiveNetworkAdapterInfo> Adapters,
        IReadOnlyList<DnsBenchmarkEntry> Results,
        DnsBenchmarkEntry? Recommended,
        GamingTcpStatus TcpStatus,
        IReadOnlyList<string> TestedDomains
    );

    public record NetworkOptimizationResult(
        bool Success,
        string Message,
        bool RequiresAdmin = false
    );

    private static readonly HashSet<string> AllowedPublicDnsIps = new(StringComparer.OrdinalIgnoreCase)
    {
        "1.1.1.1", "1.0.0.1",
        "8.8.8.8", "8.8.4.4",
        "9.9.9.9", "149.112.112.112",
        "208.67.222.222", "208.67.220.220",
        "94.140.14.14", "94.140.15.15"
    };

    public async Task<DnsAndRouteBenchmarkReport> BenchmarkDnsAndRoutesAsync(CancellationToken ct = default)
    {
        var adapters = await InspectActiveAdaptersAsync(ct);
        var primaryAdapter = adapters.FirstOrDefault(a => a.IsPrimary) ?? adapters.FirstOrDefault();

        var candidates = new (string Id, string Provider, string Primary, string Secondary, string Desc, bool IsDefault)[]
        {
            ("cloudflare", "Cloudflare", "1.1.1.1", "1.0.0.1", "Anycast global de baixa latência (foco em velocidade)", false),
            ("google", "Google Public DNS", "8.8.8.8", "8.8.4.4", "Rede global estável com alta redundância", false),
            ("quad9", "Quad9 Security", "9.9.9.9", "149.112.112.112", "Anycast com proteção contra domínios maliciosos", false),
            ("opendns", "Cisco OpenDNS", "208.67.222.222", "208.67.220.220", "Boa estabilidade e cobertura na América Latina", false),
            ("adguard", "AdGuard DNS", "94.140.14.14", "94.140.15.15", "Resolução limpa com filtragem de rastreadores", false),
            ("system", "DNS Atual do Adaptador", primaryAdapter?.CurrentDnsServers.FirstOrDefault() ?? "DHCP", primaryAdapter?.CurrentDnsServers.Skip(1).FirstOrDefault() ?? "", "Configuração atualmente ativa na sua placa de rede", true),
        };

        var probeDomains = new[] { "steampowered.com", "riotgames.com", "epicgames.com" };

        var benchmarkTasks = candidates.Select(async c =>
        {
            var times = new List<double>();
            foreach (var domain in probeDomains)
            {
                ct.ThrowIfCancellationRequested();
                double? elapsed;
                if (c.IsDefault && (string.IsNullOrWhiteSpace(c.Primary) || c.Primary == "DHCP"))
                {
                    var sysProbe = await MeasureDnsResolutionAsync(domain, ct);
                    elapsed = sysProbe.LatencyMs;
                }
                else
                {
                    elapsed = await ProbeUdpDnsServerAsync(c.Primary, domain, 2000, ct);
                }

                if (elapsed.HasValue) times.Add(elapsed.Value);
            }

            if (times.Count == 0)
            {
                return new DnsBenchmarkEntry(
                    c.Id, c.Provider, c.Primary, c.Secondary, c.Desc,
                    null, null, null, 0, "Indisponível / Bloqueado", false, c.IsDefault);
            }

            times.Sort();
            double median = Math.Round(times[times.Count / 2], 1);
            int rate = (int)Math.Round(times.Count * 100.0 / probeDomains.Length);
            return new DnsBenchmarkEntry(
                c.Id, c.Provider, c.Primary, c.Secondary, c.Desc,
                median, Math.Round(times[0], 1), Math.Round(times[^1], 1),
                rate, $"Resolvido ({times.Count}/{probeDomains.Length} domínios de jogos)", true, c.IsDefault);
        });

        var results = (await Task.WhenAll(benchmarkTasks))
            .OrderBy(r => r.ResolveTimeMs.HasValue ? 0 : 1)
            .ThenBy(r => r.ResolveTimeMs ?? double.MaxValue)
            .ToList();

        var recommended = results.FirstOrDefault(r => r.IsSuccess && !r.IsSystemDefault);
        var tcpStatus = InspectGamingTcpStatus(primaryAdapter?.Id, primaryAdapter?.Name ?? "Adaptador Ativo");

        return new DnsAndRouteBenchmarkReport(adapters, results, recommended, tcpStatus, probeDomains);
    }

    private static async Task<IReadOnlyList<ActiveNetworkAdapterInfo>> InspectActiveAdaptersAsync(CancellationToken ct)
    {
        var list = new List<ActiveNetworkAdapterInfo>();
        try
        {
            var nics = NetworkInterface.GetAllNetworkInterfaces()
                .Where(n => n.OperationalStatus == OperationalStatus.Up
                            && n.NetworkInterfaceType != NetworkInterfaceType.Loopback
                            && n.NetworkInterfaceType != NetworkInterfaceType.Tunnel)
                .ToList();

            foreach (var nic in nics)
            {
                var ipProps = nic.GetIPProperties();
                var gateway = ipProps.GatewayAddresses
                    .Select(g => g.Address)
                    .FirstOrDefault(a => a.AddressFamily == AddressFamily.InterNetwork && !IPAddress.Any.Equals(a));

                if (gateway == null) continue;

                var dnsServers = ipProps.DnsAddresses
                    .Where(a => a.AddressFamily == AddressFamily.InterNetwork)
                    .Select(a => a.ToString())
                    .Distinct()
                    .ToList();

                double? gwPing = null;
                try
                {
                    using var ping = new Ping();
                    var reply = await ping.SendPingAsync(gateway, 800);
                    if (reply.Status == IPStatus.Success) gwPing = reply.RoundtripTime;
                }
                catch { }

                string adapterType = nic.NetworkInterfaceType switch
                {
                    NetworkInterfaceType.Wireless80211 => "Wi-Fi",
                    NetworkInterfaceType.Ethernet or NetworkInterfaceType.GigabitEthernet or NetworkInterfaceType.FastEthernetT => "Ethernet (Cabo)",
                    _ => nic.NetworkInterfaceType.ToString()
                };

                double speedMbps = nic.Speed > 0 ? Math.Round(nic.Speed / 1_000_000.0, 0) : 0;

                list.Add(new ActiveNetworkAdapterInfo(
                    Id: nic.Id,
                    Name: nic.Name,
                    Description: nic.Description,
                    AdapterType: adapterType,
                    SpeedMbps: speedMbps,
                    CurrentDnsServers: dnsServers,
                    GatewayIp: gateway.ToString(),
                    GatewayPingMs: gwPing,
                    IsPrimary: false
                ));
            }
        }
        catch { }

        // Prefer Ethernet with fastest link as primary if multiple active gateways exist
        var ordered = list
            .OrderByDescending(a => a.AdapterType.StartsWith("Ethernet", StringComparison.OrdinalIgnoreCase))
            .ThenByDescending(a => a.SpeedMbps)
            .ToList();

        if (ordered.Count > 0)
        {
            ordered[0] = ordered[0] with { IsPrimary = true };
        }
        return ordered;
    }

    private static async Task<double?> ProbeUdpDnsServerAsync(string dnsServerIp, string domain, int timeoutMs, CancellationToken ct)
    {
        if (!IPAddress.TryParse(dnsServerIp, out var serverAddr)) return null;
        try
        {
            byte[] query = BuildDnsQueryPacket(domain);
            using var udp = new UdpClient(serverAddr.AddressFamily);
            udp.Connect(new IPEndPoint(serverAddr, 53));

            var sw = Stopwatch.StartNew();
            await udp.SendAsync(query, query.Length);
            using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeoutCts.CancelAfter(timeoutMs);
            var result = await udp.ReceiveAsync(timeoutCts.Token);
            sw.Stop();

            if (result.Buffer.Length >= 12 && result.Buffer[0] == query[0] && result.Buffer[1] == query[1])
            {
                return Math.Max(0.5, Math.Round(sw.Elapsed.TotalMilliseconds, 1));
            }
            return null;
        }
        catch
        {
            return null;
        }
    }

    private static byte[] BuildDnsQueryPacket(string domain)
    {
        var packet = new List<byte>(64);
        ushort txId = (ushort)Random.Shared.Next(1, 65535);
        packet.Add((byte)(txId >> 8));
        packet.Add((byte)(txId & 0xFF));
        // Standard recursive query flags: 0x0100, QDCOUNT=1
        packet.AddRange(new byte[] { 0x01, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00 });
        foreach (var label in domain.Split('.', StringSplitOptions.RemoveEmptyEntries))
        {
            byte[] bytes = System.Text.Encoding.ASCII.GetBytes(label);
            packet.Add((byte)bytes.Length);
            packet.AddRange(bytes);
        }
        packet.Add(0x00); // root label
        packet.AddRange(new byte[] { 0x00, 0x01, 0x00, 0x01 }); // QTYPE=A, QCLASS=IN
        return packet.ToArray();
    }

    public static GamingTcpStatus InspectGamingTcpStatus(string? activeAdapterGuid, string activeInterfaceName)
    {
        if (!OperatingSystem.IsWindows())
            return new GamingTcpStatus(false, false, false, activeInterfaceName);

        bool throttlingDisabled = false;
        bool tcpNoDelay = false;
        bool qosZeroReserve = false;
        bool mmcssGamingPriority = false;
        bool wifiScanSuppression = false;
        try
        {
            using var mmKey = Microsoft.Win32.Registry.LocalMachine.OpenSubKey(
                @"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Multimedia\SystemProfile", false);
            if (mmKey?.GetValue("NetworkThrottlingIndex") is int nti && unchecked((uint)nti) == 0xFFFFFFFF)
            {
                throttlingDisabled = true;
            }

            using var gamesKey = Microsoft.Win32.Registry.LocalMachine.OpenSubKey(
                @"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Multimedia\SystemProfile\Tasks\Games", false);
            if (gamesKey != null)
            {
                int gpuPrio = Convert.ToInt32(gamesKey.GetValue("GPU Priority") ?? 0);
                int prio = Convert.ToInt32(gamesKey.GetValue("Priority") ?? 0);
                string sfio = Convert.ToString(gamesKey.GetValue("SFIO Priority") ?? "") ?? "";
                mmcssGamingPriority = gpuPrio == 8 && prio == 6 && string.Equals(sfio, "High", StringComparison.OrdinalIgnoreCase);
            }

            using var pschedKey = Microsoft.Win32.Registry.LocalMachine.OpenSubKey(
                @"SOFTWARE\Policies\Microsoft\Windows\Psched", false);
            if (pschedKey != null && pschedKey.GetValue("NonBestEffortLimit") is int nbel && nbel == 0)
            {
                qosZeroReserve = true;
            }

            using var wlanKey = Microsoft.Win32.Registry.LocalMachine.OpenSubKey(
                @"SYSTEM\CurrentControlSet\Services\Wlansvc\Parameters", false);
            if (wlanKey != null && Convert.ToInt32(wlanKey.GetValue("BackgroundScanDisabled") ?? 0) == 1)
            {
                wifiScanSuppression = true;
            }

            if (!string.IsNullOrWhiteSpace(activeAdapterGuid))
            {
                using var ifKey = Microsoft.Win32.Registry.LocalMachine.OpenSubKey(
                    $@"SYSTEM\CurrentControlSet\Services\Tcpip\Parameters\Interfaces\{activeAdapterGuid}", false);
                if (ifKey != null)
                {
                    int ack = Convert.ToInt32(ifKey.GetValue("TcpAckFrequency") ?? 0);
                    int noDelay = Convert.ToInt32(ifKey.GetValue("TCPNoDelay") ?? 0);
                    tcpNoDelay = ack == 1 && noDelay == 1;
                }
            }
        }
        catch { }

        return new GamingTcpStatus(
            IsApplied: throttlingDisabled && tcpNoDelay,
            NetworkThrottlingDisabled: throttlingDisabled,
            TcpNoDelayActive: tcpNoDelay,
            ActiveInterfaceName: activeInterfaceName,
            QosZeroReserveActive: qosZeroReserve,
            MmcssGamingPriorityActive: mmcssGamingPriority,
            WifiScanSuppressionActive: wifiScanSuppression
        );
    }

    public async Task<NetworkOptimizationResult> ApplyWindowsDnsAsync(
        string? interfaceName,
        string? primaryDns,
        string? secondaryDns,
        string mode,
        CancellationToken ct = default)
    {
        if (!OperatingSystem.IsWindows())
            return new NetworkOptimizationResult(false, "Alteração de DNS disponível apenas no Windows.");

        if (!UacElevationBridge.IsRunningAsAdministrator())
            return new NetworkOptimizationResult(false, "Execute o PC Control Ultimate como Administrador para alterar o DNS do adaptador.", RequiresAdmin: true);

        var adapters = await InspectActiveAdaptersAsync(ct);
        var targetAdapter = !string.IsNullOrWhiteSpace(interfaceName)
            ? adapters.FirstOrDefault(a => string.Equals(a.Name, interfaceName.Trim(), StringComparison.OrdinalIgnoreCase))
            : adapters.FirstOrDefault(a => a.IsPrimary) ?? adapters.FirstOrDefault();

        if (targetAdapter == null)
            return new NetworkOptimizationResult(false, "Nenhum adaptador de rede ativo com gateway IPv4 foi encontrado.");

        string safeName = targetAdapter.Name.Replace("\"", "");
        if (string.Equals(mode, "dhcp", StringComparison.OrdinalIgnoreCase))
        {
            var (ok, output) = await RunNetshOrIpconfigAsync("netsh", $"interface ipv4 set dnsservers name=\"{safeName}\" source=dhcp", ct);
            await RunNetshOrIpconfigAsync("ipconfig", "/flushdns", ct);
            return ok
                ? new NetworkOptimizationResult(true, $"DNS do adaptador \"{targetAdapter.Name}\" restaurado para automático (DHCP) e cache DNS limpo.")
                : new NetworkOptimizationResult(false, $"Falha ao restaurar DNS para DHCP: {output}");
        }

        string pDns = (primaryDns ?? "").Trim();
        string sDns = (secondaryDns ?? "").Trim();
        if (!AllowedPublicDnsIps.Contains(pDns) || (!string.IsNullOrEmpty(sDns) && !AllowedPublicDnsIps.Contains(sDns)))
            return new NetworkOptimizationResult(false, "Endereço DNS fora da lista de servidores verificados.");

        var (ok1, out1) = await RunNetshOrIpconfigAsync("netsh", $"interface ipv4 set dnsservers name=\"{safeName}\" static {pDns} primary validate=no", ct);
        if (!ok1)
            return new NetworkOptimizationResult(false, $"Não foi possível aplicar DNS primário {pDns}: {out1}");

        if (!string.IsNullOrEmpty(sDns))
        {
            await RunNetshOrIpconfigAsync("netsh", $"interface ipv4 add dnsservers name=\"{safeName}\" {sDns} index=2 validate=no", ct);
        }

        await RunNetshOrIpconfigAsync("ipconfig", "/flushdns", ct);
        return new NetworkOptimizationResult(
            true,
            $"DNS {pDns}{(string.IsNullOrEmpty(sDns) ? "" : $" / {sDns}")} aplicado no adaptador \"{targetAdapter.Name}\" e cache DNS limpo.");
    }

    public async Task<NetworkOptimizationResult> ApplyGamingTcpProfileAsync(bool enable, CancellationToken ct = default)
    {
        if (!OperatingSystem.IsWindows())
            return new NetworkOptimizationResult(false, "Ajustes TCP/IP nativos disponíveis apenas no Windows.");

        if (!UacElevationBridge.IsRunningAsAdministrator())
            return new NetworkOptimizationResult(false, "Execute o PC Control Ultimate como Administrador para aplicar ou restaurar os ajustes TCP.", RequiresAdmin: true);

        try
        {
            var adapters = await InspectActiveAdaptersAsync(ct);
            var primary = adapters.FirstOrDefault(a => a.IsPrimary) ?? adapters.FirstOrDefault();

            using (var mmKey = Microsoft.Win32.Registry.LocalMachine.CreateSubKey(
                @"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Multimedia\SystemProfile", true))
            {
                if (enable)
                {
                    mmKey.SetValue("NetworkThrottlingIndex", unchecked((int)0xFFFFFFFF), Microsoft.Win32.RegistryValueKind.DWord);
                    mmKey.SetValue("SystemResponsiveness", 0, Microsoft.Win32.RegistryValueKind.DWord);
                }
                else
                {
                    mmKey.SetValue("NetworkThrottlingIndex", 10, Microsoft.Win32.RegistryValueKind.DWord);
                    mmKey.SetValue("SystemResponsiveness", 20, Microsoft.Win32.RegistryValueKind.DWord);
                }
            }

            if (primary != null && !string.IsNullOrWhiteSpace(primary.Id))
            {
                using var ifKey = Microsoft.Win32.Registry.LocalMachine.OpenSubKey(
                    $@"SYSTEM\CurrentControlSet\Services\Tcpip\Parameters\Interfaces\{primary.Id}", true);
                if (ifKey != null)
                {
                    if (enable)
                    {
                        ifKey.SetValue("TcpAckFrequency", 1, Microsoft.Win32.RegistryValueKind.DWord);
                        ifKey.SetValue("TCPNoDelay", 1, Microsoft.Win32.RegistryValueKind.DWord);
                        ifKey.SetValue("TcpDelAckTicks", 0, Microsoft.Win32.RegistryValueKind.DWord);
                    }
                    else
                    {
                        ifKey.DeleteValue("TcpAckFrequency", false);
                        ifKey.DeleteValue("TCPNoDelay", false);
                        ifKey.DeleteValue("TcpDelAckTicks", false);
                    }
                }
            }

            if (!enable)
            {
                // When restoring standard TCP profile, also revert optional latency tweaks to factory defaults
                await ApplyLatencyTweakAsync("qos-zero-reserve", false, ct);
                await ApplyLatencyTweakAsync("mmcss-gaming-priority", false, ct);
                await ApplyLatencyTweakAsync("wifi-anti-lag", false, ct);
            }

            await RunNetshOrIpconfigAsync("ipconfig", "/flushdns", ct);

            return new NetworkOptimizationResult(
                true,
                enable
                    ? $"Perfil TCP para jogos ativado (NetworkThrottlingIndex desativado, TcpAckFrequency=1, TCPNoDelay=1 e TcpDelAckTicks=0 em \"{primary?.Name ?? "adaptador ativo"}\") + cache DNS limpo."
                    : "Configurações TCP/IP e ajustes de latência restaurados para o padrão original do Windows.");
        }
        catch (Exception ex)
        {
            return new NetworkOptimizationResult(false, $"Falha ao atualizar ajustes TCP do Windows: {ex.Message}");
        }
    }

    public async Task<NetworkOptimizationResult> ApplyLatencyTweakAsync(
        string tweakKey,
        bool enable,
        CancellationToken ct = default)
    {
        if (!OperatingSystem.IsWindows())
            return new NetworkOptimizationResult(false, "Otimização nativa disponível apenas no Windows.");

        if (!UacElevationBridge.IsRunningAsAdministrator())
            return new NetworkOptimizationResult(false, "Execute o PC Control Ultimate como Administrador para aplicar este ajuste de resposta.", RequiresAdmin: true);

        try
        {
            switch (tweakKey.Trim().ToLowerInvariant())
            {
                case "qos-zero-reserve":
                {
                    using var pschedKey = Microsoft.Win32.Registry.LocalMachine.CreateSubKey(
                        @"SOFTWARE\Policies\Microsoft\Windows\Psched", true);
                    if (enable)
                    {
                        pschedKey.SetValue("NonBestEffortLimit", 0, Microsoft.Win32.RegistryValueKind.DWord);
                        return new NetworkOptimizationResult(true, "Reserva de banda QoS zerada (NonBestEffortLimit=0): 100% da fila de pacotes liberada para o jogo.");
                    }
                    else
                    {
                        pschedKey.DeleteValue("NonBestEffortLimit", false);
                        return new NetworkOptimizationResult(true, "Reserva QoS restaurada para o padrão do Windows.");
                    }
                }

                case "mmcss-gaming-priority":
                {
                    using var gamesKey = Microsoft.Win32.Registry.LocalMachine.CreateSubKey(
                        @"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Multimedia\SystemProfile\Tasks\Games", true);
                    if (enable)
                    {
                        gamesKey.SetValue("GPU Priority", 8, Microsoft.Win32.RegistryValueKind.DWord);
                        gamesKey.SetValue("Priority", 6, Microsoft.Win32.RegistryValueKind.DWord);
                        gamesKey.SetValue("Scheduling Category", "High", Microsoft.Win32.RegistryValueKind.String);
                        gamesKey.SetValue("SFIO Priority", "High", Microsoft.Win32.RegistryValueKind.String);
                        return new NetworkOptimizationResult(true, "Agendador MMCSS de Jogos ativado (GPU Priority=8, CPU Priority=6, SFIO=High) para menor tempo de resposta de quadros e pacotes.");
                    }
                    else
                    {
                        gamesKey.SetValue("GPU Priority", 8, Microsoft.Win32.RegistryValueKind.DWord);
                        gamesKey.SetValue("Priority", 2, Microsoft.Win32.RegistryValueKind.DWord);
                        gamesKey.SetValue("Scheduling Category", "Medium", Microsoft.Win32.RegistryValueKind.String);
                        gamesKey.SetValue("SFIO Priority", "Normal", Microsoft.Win32.RegistryValueKind.String);
                        return new NetworkOptimizationResult(true, "Agendador MMCSS de Jogos restaurado para os valores padrão do Windows.");
                    }
                }

                case "wifi-anti-lag":
                {
                    var adapters = await InspectActiveAdaptersAsync(ct);
                    var wifiAdapter = adapters.FirstOrDefault(a => string.Equals(a.AdapterType, "Wi-Fi", StringComparison.OrdinalIgnoreCase));
                    using (var wlanKey = Microsoft.Win32.Registry.LocalMachine.CreateSubKey(
                        @"SYSTEM\CurrentControlSet\Services\Wlansvc\Parameters", true))
                    {
                        if (enable)
                        {
                            wlanKey.SetValue("BackgroundScanDisabled", 1, Microsoft.Win32.RegistryValueKind.DWord);
                        }
                        else
                        {
                            wlanKey.DeleteValue("BackgroundScanDisabled", false);
                        }
                    }

                    if (wifiAdapter != null)
                    {
                        string safeWifiName = wifiAdapter.Name.Replace("\"", "");
                        string autoconfVal = enable ? "no" : "yes";
                        await RunNetshOrIpconfigAsync("netsh", $"wlan set autoconfig enabled={autoconfVal} interface=\"{safeWifiName}\"", ct);
                    }

                    return new NetworkOptimizationResult(
                        true,
                        enable
                            ? "Anti-Lag Wi-Fi ativado: varredura de redes em segundo plano suspensa para evitar picos de ping a cada 60 segundos."
                            : "Varredura automática de redes Wi-Fi restaurada ao padrão (novas redes Wi-Fi voltam a aparecer normalmente).");
                }

                case "flush-network-stack":
                {
                    await RunNetshOrIpconfigAsync("ipconfig", "/flushdns", ct);
                    await RunNetshOrIpconfigAsync("arp", "-d *", ct);
                    await RunNetshOrIpconfigAsync("netsh", "int tcp set global autotuninglevel=normal", ct);
                    await RunNetshOrIpconfigAsync("netsh", "int tcp set global ecncapability=disabled", ct);
                    return new NetworkOptimizationResult(true, "Cache DNS limpo, tabela ARP renovada e janela de recepção TCP recalibrada (Auto-Tuning Normal / ECN Off).");
                }

                default:
                    return new NetworkOptimizationResult(false, "Ajuste de latência desconhecido.");
            }
        }
        catch (Exception ex)
        {
            return new NetworkOptimizationResult(false, $"Não foi possível aplicar o ajuste de resposta: {ex.Message}");
        }
    }

    private static async Task<(bool Success, string Output)> RunNetshOrIpconfigAsync(string fileName, string arguments, CancellationToken ct)
    {
        try
        {
            var psi = new ProcessStartInfo
            {
                FileName = fileName,
                Arguments = arguments,
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                CreateNoWindow = true
            };
            using var proc = Process.Start(psi);
            if (proc == null) return (false, "Falha ao iniciar processo.");
            string stdout = await proc.StandardOutput.ReadToEndAsync(ct);
            string stderr = await proc.StandardError.ReadToEndAsync(ct);
            await proc.WaitForExitAsync(ct);
            return (proc.ExitCode == 0, string.IsNullOrWhiteSpace(stderr) ? stdout.Trim() : stderr.Trim());
        }
        catch (Exception ex)
        {
            return (false, ex.Message);
        }
    }
}

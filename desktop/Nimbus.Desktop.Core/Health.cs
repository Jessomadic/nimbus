using System.Text.Json;

namespace Nimbus.Desktop.Core;

/// <summary>The fields GET /health returns for a direct-local request.</summary>
public sealed record HealthInfo(bool Ok, string? Version, int? Pid, string? StartedAt, string? SourceHash, bool? LumosConnected);

public static class HealthParser
{
    /// <summary>Parses a /health body. Returns null when it is not a JSON object with ok=true.</summary>
    public static HealthInfo? Parse(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return null;
        try
        {
            using var doc = JsonDocument.Parse(json);
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object) return null;
            if (!root.TryGetProperty("ok", out var ok) || ok.ValueKind != JsonValueKind.True) return null;
            return new HealthInfo(
                true,
                Str(root, "version"),
                root.TryGetProperty("pid", out var pid) && pid.ValueKind == JsonValueKind.Number && pid.TryGetInt32(out var p) ? p : null,
                Str(root, "startedAt"),
                Str(root, "sourceHash"),
                root.TryGetProperty("lumosConnected", out var l) && (l.ValueKind == JsonValueKind.True || l.ValueKind == JsonValueKind.False) ? l.GetBoolean() : null);
        }
        catch (JsonException) { return null; }
    }

    private static string? Str(JsonElement e, string name) =>
        e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
}

public interface IHealthProbe
{
    /// <summary>Returns the parsed health, or null if the server did not answer a healthy response.</summary>
    Task<HealthInfo?> ProbeAsync(CancellationToken ct);
}

public sealed class HttpHealthProbe : IHealthProbe
{
    private readonly HttpClient _http;
    private readonly Uri _url;
    public HttpHealthProbe(Uri baseAddress, HttpClient? http = null)
    {
        _url = new Uri(baseAddress, "/health");
        _http = http ?? new HttpClient { Timeout = TimeSpan.FromSeconds(3) };
    }
    public async Task<HealthInfo?> ProbeAsync(CancellationToken ct)
    {
        try
        {
            using var res = await _http.GetAsync(_url, ct).ConfigureAwait(false);
            if (!res.IsSuccessStatusCode) return null;
            return HealthParser.Parse(await res.Content.ReadAsStringAsync(ct).ConfigureAwait(false));
        }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException or OperationCanceledException)
        {
            ct.ThrowIfCancellationRequested();
            return null;
        }
    }
}

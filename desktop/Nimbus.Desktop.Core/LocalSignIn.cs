using System.Text;
using System.Text.Json;

namespace Nimbus.Desktop.Core;

/// <summary>
/// Same-user local sign-in through the server's existing mechanism: POST /api/admin/login-ticket with
/// the data\admin.token header returns a single-use, 60-second /local-login URL that sets a session cookie.
/// The server refuses this when an owner username or accounts are configured; in that case the normal login
/// page stays in the window.
/// </summary>
public static class LocalSignIn
{
    public sealed record Result(Uri? Url, string Reason);

    /// <summary>Accepts only a /local-login URL on the pinned origin.</summary>
    public static Uri? ParseTicketUrl(string? json, Uri origin)
    {
        if (string.IsNullOrWhiteSpace(json)) return null;
        try
        {
            using var doc = JsonDocument.Parse(json);
            if (doc.RootElement.ValueKind != JsonValueKind.Object || !doc.RootElement.TryGetProperty("url", out var u) || u.ValueKind != JsonValueKind.String) return null;
            if (!Uri.TryCreate(u.GetString(), UriKind.Absolute, out var url)) return null;
            return new OriginPolicy(origin).IsInternal(url.ToString()) && url.AbsolutePath == "/local-login" ? url : null;
        }
        catch (JsonException) { return null; }
    }

    public static async Task<Result> RequestAsync(Uri origin, ServerLayout layout, HttpClient http, CancellationToken ct)
    {
        string token;
        try { if (!File.Exists(layout.AdminToken)) return new Result(null, "data\admin.token not found"); token = File.ReadAllText(layout.AdminToken).Trim(); }
        catch (IOException e) { return new Result(null, "cannot read admin token: " + e.Message); }
        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Post, new Uri(origin, "/api/admin/login-ticket"))
            { Content = new StringContent("{}", Encoding.UTF8, "application/json") };
            req.Headers.Add("x-nimbus-admin", token);
            using var res = await http.SendAsync(req, ct).ConfigureAwait(false);
            var body = await res.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
            if (!res.IsSuccessStatusCode)
            {
                string? err = null;
                try { using var d = JsonDocument.Parse(body); err = d.RootElement.TryGetProperty("error", out var e) ? e.GetString() : null; } catch (JsonException) { }
                return new Result(null, $"server refused local sign-in (HTTP {(int)res.StatusCode}): {err ?? "no detail"}");
            }
            var url = ParseTicketUrl(body, origin);
            return url is null ? new Result(null, "unexpected login-ticket response") : new Result(url, "ok");
        }
        catch (HttpRequestException e) { return new Result(null, e.Message); }
    }
}

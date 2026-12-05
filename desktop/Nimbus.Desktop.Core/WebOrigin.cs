namespace Nimbus.Desktop.Core;

/// <summary>
/// Decides which origin the WebView loads. Passkeys are bound to the public HTTPS origin, so that is preferred;
/// the loopback address is only a fallback (health checks and the event stream always stay on loopback).
/// </summary>
public static class WebOrigin
{
    public const string EnvKey = "NIMBUS_PUBLIC_ORIGIN";
    public const string MissingBanner = "Set your Nimbus public address in Desktop settings to sign in with a passkey";

    public enum Source { Settings, EnvFile, LoopbackFallback }

    public sealed record Resolved(Uri Origin, Source From)
    {
        public bool IsFallback => From == Source.LoopbackFallback;
    }

    public static Uri Loopback(int port) => new($"http://127.0.0.1:{port}/");

    /// <summary>Settings value, then NIMBUS_PUBLIC_ORIGIN from the server's .env, then loopback.</summary>
    public static Resolved Resolve(string? settingsValue, string? serverRoot, int port)
    {
        if (TryNormalize(settingsValue, out var s)) return new Resolved(s, Source.Settings);
        if (serverRoot is not null && TryNormalize(ReadEnvOrigin(Path.Combine(serverRoot, ".env")), out var e)) return new Resolved(e, Source.EnvFile);
        return new Resolved(Loopback(port), Source.LoopbackFallback);
    }

    /// <summary>Accepts an absolute origin: https for any host, http only for loopback. Returns just scheme://host[:port]/.</summary>
    public static bool TryNormalize(string? value, out Uri origin)
    {
        origin = null!;
        if (string.IsNullOrWhiteSpace(value)) return false;
        if (!Uri.TryCreate(value.Trim(), UriKind.Absolute, out var u)) return false;
        if (!string.IsNullOrEmpty(u.UserInfo)) return false;
        var loopback = u.IsLoopback;
        if (u.Scheme != Uri.UriSchemeHttps && !(u.Scheme == Uri.UriSchemeHttp && loopback)) return false;
        origin = new Uri(u.GetLeftPart(UriPartial.Authority) + "/");
        return true;
    }

    /// <summary>Reads only NIMBUS_PUBLIC_ORIGIN from the .env file; no other key is read, returned or kept.</summary>
    public static string? ReadEnvOrigin(string envPath)
    {
        try
        {
            if (!File.Exists(envPath)) return null;
            foreach (var raw in File.ReadLines(envPath))
            {
                var v = ParseEnvLine(raw, EnvKey);
                if (v is not null) return v;
            }
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
        return null;
    }

    /// <summary>Returns the value if the line assigns <paramref name="key"/>; otherwise null without looking at the value.</summary>
    public static string? ParseEnvLine(string line, string key)
    {
        var t = line.TrimStart();
        if (t.StartsWith("export ", StringComparison.Ordinal)) t = t[7..].TrimStart();
        if (t.Length == 0 || t[0] == '#') return null;
        var eq = t.IndexOf('=');
        if (eq < 0 || !string.Equals(t[..eq].Trim(), key, StringComparison.Ordinal)) return null;
        var v = t[(eq + 1)..].Trim();
        if (v.Length >= 2 && (v[0] == '"' || v[0] == '\'') && v[^1] == v[0]) return v[1..^1];
        var hash = v.IndexOf(" #", StringComparison.Ordinal);
        return (hash >= 0 ? v[..hash] : v).Trim();
    }
}

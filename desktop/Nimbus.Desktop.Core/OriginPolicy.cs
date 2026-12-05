namespace Nimbus.Desktop.Core;

/// <summary>Pins WebView navigation to the Nimbus origin; everything else goes to the default browser.</summary>
public sealed class OriginPolicy
{
    private readonly Uri _origin;
    public OriginPolicy(Uri origin) { _origin = origin; }
    public Uri Origin => _origin;

    public bool IsInternal(string? url)
    {
        if (string.IsNullOrWhiteSpace(url)) return false;
        if (string.Equals(url, "about:blank", StringComparison.OrdinalIgnoreCase)) return true;
        if (!Uri.TryCreate(url, UriKind.Absolute, out var u)) return false;
        return string.Equals(u.Scheme, _origin.Scheme, StringComparison.OrdinalIgnoreCase)
            && string.Equals(u.Host, _origin.Host, StringComparison.OrdinalIgnoreCase)
            && u.Port == _origin.Port
            && string.IsNullOrEmpty(u.UserInfo);
    }

    /// <summary>True when the URL may be handed to the default browser (http/https only).</summary>
    public static bool IsSafeExternal(string? url) =>
        Uri.TryCreate(url, UriKind.Absolute, out var u) && (u.Scheme == Uri.UriSchemeHttp || u.Scheme == Uri.UriSchemeHttps);

    /// <summary>Builds the in-origin URL for a thread such as "bot:12"; null if the thread id is not valid.</summary>
    public Uri? ThreadUrl(string? thread)
    {
        if (thread is null || !System.Text.RegularExpressions.Regex.IsMatch(thread, @"^(bot|room):\d+$")) return null;
        return new Uri(_origin, "/#" + thread);
    }
}

using Microsoft.Windows.AppNotifications;
using Microsoft.Windows.AppNotifications.Builder;
using Nimbus.Desktop.Core;

namespace Nimbus.Desktop;

/// <summary>Raises Windows app notifications and routes clicks back to the window.</summary>
internal sealed class ToastService
{
    private readonly HashSet<string> _recent = new();
    private bool _registered;
    public Action<string?>? OpenThread { get; set; }
    public string RegistrationResult { get; private set; } = "not registered";

    public void Register()
    {
        try
        {
            AppNotificationManager.Default.NotificationInvoked += (_, e) =>
            {
                e.Arguments.TryGetValue("thread", out var thread);
                Diag.Log("Toast clicked, thread=" + (thread ?? "(none)"));
                OpenThread?.Invoke(string.IsNullOrEmpty(thread) ? null : thread);
            };
            AppNotificationManager.Default.Register();
            _registered = true;
            RegistrationResult = "AppNotificationManager.Register() succeeded; Setting=" + AppNotificationManager.Default.Setting;
        }
        catch (Exception e)
        {
            RegistrationResult = "AppNotificationManager.Register() failed: " + e.GetType().Name + " 0x" + e.HResult.ToString("X8") + " " + e.Message;
        }
        Diag.Log(RegistrationResult);
    }

    public void Unregister()
    {
        if (!_registered) return;
        try { AppNotificationManager.Default.Unregister(); } catch (Exception) { }
    }

    /// <summary>Shows a toast and returns a description of the outcome (for diagnostics).</summary>
    public string Show(ToastRequest t)
    {
        if (!_registered) return "not shown: " + RegistrationResult;
        if (!_recent.Add(t.Key)) return "suppressed duplicate " + t.Key;
        if (_recent.Count > 500) _recent.Clear();
        try
        {
            var body = t.Body.Length > 400 ? t.Body[..399] + "…" : t.Body;
            var b = new AppNotificationBuilder().AddText(t.Title).AddText(body).AddArgument("kind", t.Kind.ToString());
            if (t.Thread is not null) b.AddArgument("thread", t.Thread);
            var n = b.BuildNotification();
            AppNotificationManager.Default.Show(n);
            var r = $"Show() returned; notification.Id={n.Id}, Setting={AppNotificationManager.Default.Setting}";
            Diag.Log($"Toast [{t.Kind}] '{t.Title}' -> {r}");
            return r;
        }
        catch (Exception e)
        {
            var r = "Show() failed: " + e.GetType().Name + " 0x" + e.HResult.ToString("X8") + " " + e.Message;
            Diag.Log($"Toast [{t.Kind}] '{t.Title}' -> {r}");
            return r;
        }
    }
}

using System.Runtime.InteropServices;
using Microsoft.UI;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.Web.WebView2.Core;
using Nimbus.Desktop.Core;
using Windows.Graphics;
using WinRT.Interop;

namespace Nimbus.Desktop;

public sealed partial class MainWindow : Window
{
    private readonly AppWindow _app;
    private readonly IntPtr _hwnd;
    private bool _webReady, _webFailed, _closing, _saveQueued;
    private bool _shownOnce;
    private string? _pendingThread;
    private NimbusState _lastState = NimbusState.Unknown;
    private bool _active;

    public MainWindow()
    {
        InitializeComponent();
        _hwnd = WindowNative.GetWindowHandle(this);
        _app = AppWindow.GetFromWindowId(Win32Interop.GetWindowIdFromWindow(_hwnd));

        SystemBackdrop = new MicaBackdrop();
        ExtendsContentIntoTitleBar = true;
        SetTitleBar(DragRegion);
        _app.SetIcon(Path.Combine(AppContext.BaseDirectory, "Assets", "Nimbus.ico"));
        _app.TitleBar.PreferredHeightOption = TitleBarHeightOption.Standard;
        _app.TitleBar.ButtonBackgroundColor = Colors.Transparent;
        _app.TitleBar.ButtonInactiveBackgroundColor = Colors.Transparent;
        Root.Loaded += (_, _) => RightInset.Width = new GridLength(Math.Max(0, _app.TitleBar.RightInset / Root.XamlRoot.RasterizationScale));

        if (_app.Presenter is OverlappedPresenter p)
        {
            p.PreferredMinimumWidth = 720;
            p.PreferredMinimumHeight = 480;
        }
        _app.Closing += OnClosing;
        _app.Changed += OnAppChanged;
        Activated += (_, e) => _active = e.WindowActivationState != WindowActivationState.Deactivated;
        Settings.Owner = this;
        Settings.BackRequested += HideSettings;
    }

    internal bool IsForeground => _app.IsVisible && _active;

    // ---- geometry / lifetime ----

    internal void PrepareWindow(AppSettings s)
    {
        var area = DisplayArea.Primary.WorkArea;
        var w = Math.Clamp(s.Width ?? 1280, 720, Math.Max(720, area.Width));
        var h = Math.Clamp(s.Height ?? 840, 480, Math.Max(480, area.Height));
        var x = s.X ?? area.X + (area.Width - w) / 2;
        var y = s.Y ?? area.Y + (area.Height - h) / 2;
        // Keep a restored window on a connected display.
        var probe = DisplayArea.GetFromRect(new RectInt32(x, y, w, h), DisplayAreaFallback.None);
        if (probe is null) { x = area.X + (area.Width - w) / 2; y = area.Y + (area.Height - h) / 2; }
        _app.MoveAndResize(new RectInt32(x, y, w, h));
        if (s.Maximized && _app.Presenter is OverlappedPresenter op) op.Maximize();
        Title = "Nimbus";
        Diag.Log($"PrepareWindow: work={area.X},{area.Y},{area.Width}x{area.Height} requested={x},{y},{w}x{h} maximized={s.Maximized}");
    }

    private void OnAppChanged(AppWindow sender, AppWindowChangedEventArgs e)
    {
        if (!(e.DidSizeChange || e.DidPositionChange)) return;
        if (_saveQueued) return;
        _saveQueued = true;
        DispatcherQueue.TryEnqueue(async () =>
        {
            await Task.Delay(600);
            _saveQueued = false;
            SaveGeometry();
        });
    }

    private void SaveGeometry()
    {
        if (_closing || !_app.IsVisible) return;
        var s = App.Instance.Settings;
        if (_app.Presenter is OverlappedPresenter op)
        {
            s.Maximized = op.State == OverlappedPresenterState.Maximized;
            if (op.State == OverlappedPresenterState.Minimized) return;
            if (s.Maximized) { App.Instance.SaveSettings(); return; }
        }
        s.X = _app.Position.X; s.Y = _app.Position.Y; s.Width = _app.Size.Width; s.Height = _app.Size.Height;
        App.Instance.SaveSettings();
    }

    private void OnClosing(AppWindow sender, AppWindowClosingEventArgs args)
    {
        if (_closing) return;
        SaveGeometry();
        if (App.Instance.Settings.CloseToTray && !App.Instance.Exiting)
        {
            args.Cancel = true;
            HideToTray();
            if (!App.Instance.Settings.TrayHintShown)
            {
                App.Instance.Settings.TrayHintShown = true;
                App.Instance.SaveSettings();
                App.Instance.NotifyTrayHint();
            }
            return;
        }
        // Close-to-tray off: closing the window exits the app only; Nimbus keeps running.
        args.Cancel = true;
        App.Instance.ExitApp();
    }

    internal void HideToTray() => _app.Hide();

    internal void CloseForExit() { _closing = true; try { Close(); } catch (Exception) { } }

    internal async void ShowAndFocus()
    {
        if (_app.Presenter is OverlappedPresenter op && op.State == OverlappedPresenterState.Minimized) op.Restore();
        if (!_shownOnce) { _shownOnce = true; Activate(); } else { _app.Show(); Activate(); }
        NativeMethods.SetForegroundWindow(_hwnd);
        Diag.Log($"Shown: pos={_app.Position.X},{_app.Position.Y} size={_app.Size.Width}x{_app.Size.Height} state={(_app.Presenter as OverlappedPresenter)?.State}");
        await EnsureWebAsync();
        UpdateBodyForState();
    }

    // ---- status ----

    internal void ApplyStatus(NimbusStatus? s)
    {
        if (s is null)
        {
            StatusText.Text = "No server folder"; StatusDot.Fill = new SolidColorBrush(Colors.Gray);
            ShowProblem("Nimbus folder not found", "Could not find a folder containing server.js. Open Desktop settings and choose the Nimbus server folder.", false);
            return;
        }
        _lastState = s.State;
        StatusText.Text = s.Describe();
        StatusDot.Fill = new SolidColorBrush(s.State switch
        {
            NimbusState.Running => Colors.LimeGreen,
            NimbusState.Starting or NimbusState.Stopping or NimbusState.Unknown => Colors.Orange,
            NimbusState.Error => Colors.IndianRed,
            _ => Colors.Gray,
        });
        _currentStatus = s;
        UpdateBodyForState();
        Settings.Refresh();
    }

    private NimbusStatus? _currentStatus;

    private async void UpdateBodyForState()
    {
        var s = _currentStatus;
        if (s is null) return;
        if (Settings.Visibility == Visibility.Visible) { /* settings page stays on top; state is reflected there */ return; }
        switch (s.State)
        {
            case NimbusState.Running:
                BusyPanel.Visibility = Visibility.Collapsed; ProblemPanel.Visibility = Visibility.Collapsed;
                Web.Visibility = Visibility.Visible;
                if (_app.IsVisible || _webReady) await EnsureWebAsync();
                NavigateIfNeeded();
                break;
            case NimbusState.Stopped:
                ShowProblem("Nimbus is stopped", s.Detail ?? "The Nimbus server is not running.", true);
                break;
            case NimbusState.Error:
                ShowProblem("Nimbus is not responding", s.Detail ?? "Unknown error.", true);
                break;
            case NimbusState.Stopping:
                ShowBusy("Stopping Nimbus…", "Waiting for the server to shut down.");
                break;
            default:
                ShowBusy("Starting Nimbus…", "Waiting for the server to answer its health check.");
                break;
        }
    }

    private void ShowBusy(string title, string sub)
    {
        Web.Visibility = Visibility.Collapsed; ProblemPanel.Visibility = Visibility.Collapsed;
        BusyText.Text = title; BusySub.Text = sub; BusyPanel.Visibility = Visibility.Visible;
    }

    private void ShowProblem(string title, string detail, bool canStart)
    {
        if (Settings.Visibility == Visibility.Visible) return;
        Web.Visibility = Visibility.Collapsed; BusyPanel.Visibility = Visibility.Collapsed;
        ProblemTitle.Text = title; ProblemDetail.Text = detail;
        StartButton.Visibility = canStart ? Visibility.Visible : Visibility.Collapsed;
        StartButton.Content = _lastState == NimbusState.Stopped ? "Start Nimbus" : "Try again";
        ProblemPanel.Visibility = Visibility.Visible;
    }

    // ---- WebView2 ----

    private Task? _webInit;
    private Task EnsureWebAsync() => _webInit ??= InitWebAsync();

    private async Task InitWebAsync()
    {
        if (_webReady || _webFailed) return;
        try
        {
            var folder = Path.Combine(SettingsStore.DefaultDirectory, "WebView2");
            Directory.CreateDirectory(folder);
            var env = await CoreWebView2Environment.CreateWithOptionsAsync(null, folder, new CoreWebView2EnvironmentOptions());
            await Web.EnsureCoreWebView2Async(env);
            var core = Web.CoreWebView2;
#if DEBUG
            core.Settings.AreDefaultContextMenusEnabled = true;
            core.Settings.AreDevToolsEnabled = true;
#else
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
#endif
            core.Settings.IsStatusBarEnabled = false;
            core.NavigationStarting += OnNavigationStarting;
            core.NewWindowRequested += OnNewWindow;
            core.DownloadStarting += OnDownloadStarting;
            core.PermissionRequested += OnPermission;
            core.NavigationCompleted += (sender, e) =>
            {
                Diag.Log($"WebView navigation completed: success={e.IsSuccess} status={e.WebErrorStatus} url={core.Source}");
                if (!e.IsSuccess && e.WebErrorStatus != CoreWebView2WebErrorStatus.OperationCanceled) _needsReload = true;
            };
            _webReady = true;
            Diag.Log("WebView2 ready, runtime " + CoreWebView2Environment.GetAvailableBrowserVersionString());
        }
        catch (Exception e)
        {
            _webFailed = true;
            Diag.Log("WebView2 init failed: " + e);
            ShowProblem("The web view could not start", "WebView2 failed to initialise:\n" + e.Message + "\n\nInstall the Microsoft Edge WebView2 Runtime, or use Open in browser.", false);
        }
    }

    private bool _needsReload, _navigatedOnce;

    /// <summary>Called after the web origin setting or server folder changes: reload at the newly resolved origin.</summary>
    internal void OnWebOriginChanged()
    {
        _navigatedOnce = false; _pendingThread = null;
        Settings.Refresh();
        UpdateOriginBanner();
    }

    private void UpdateOriginBanner() => OriginBanner.IsOpen = App.Instance.Web.IsFallback;

    /// <summary>Deletes the web view's cookies for the web origin, so the next load shows the sign-in page.</summary>
    internal async Task<int> SignOutAsync()
    {
        if (!_webReady) return 0;
        var cm = Web.CoreWebView2.CookieManager;
        var cookies = await cm.GetCookiesAsync(App.Instance.WebUri.ToString());
        foreach (var c in cookies) cm.DeleteCookie(c);
        Diag.Log($"Signed out of the app: removed {cookies.Count} cookie(s) for {App.Instance.WebUri.Host}");
        _navigatedOnce = false;
        UpdateBodyForState();
        return cookies.Count;
    }

    private void NavigateIfNeeded()
    {
        if (!_webReady) return;
        var core = Web.CoreWebView2;
        if (_pendingThread is not null)
        {
            var url = App.Instance.Policy.ThreadUrl(_pendingThread);
            _pendingThread = null;
            if (url is not null) { _navigatedOnce = true; _needsReload = false; core.Navigate(url.ToString()); return; }
        }
        if (!_navigatedOnce || _needsReload)
        {
            _navigatedOnce = true; _needsReload = false;
            core.Navigate(App.Instance.WebUri.ToString());
            UpdateOriginBanner();
        }
    }

    internal void OpenThread(string thread)
    {
        _pendingThread = thread;
        if (_webReady && _navigatedOnce && Web.CoreWebView2.Source.StartsWith(App.Instance.WebUri.ToString().TrimEnd('/'), StringComparison.OrdinalIgnoreCase)
            && App.Instance.Policy.ThreadUrl(thread) is not null && !_needsReload)
        {
            // Same origin already loaded: change the hash; app.js opens the thread on hashchange.
            _pendingThread = null;
            _ = Web.CoreWebView2.ExecuteScriptAsync("location.hash=" + System.Text.Json.JsonSerializer.Serialize(thread));
            Web.Visibility = Visibility.Visible;
            return;
        }
        UpdateBodyForState();
    }

    private void OnNavigationStarting(CoreWebView2 sender, CoreWebView2NavigationStartingEventArgs e)
    {
        if (App.Instance.Policy.IsInternal(e.Uri)) return;
        e.Cancel = true;
        App.OpenExternal(e.Uri);
    }

    private void OnNewWindow(CoreWebView2 sender, CoreWebView2NewWindowRequestedEventArgs e)
    {
        e.Handled = true;
        if (App.Instance.Policy.IsInternal(e.Uri)) sender.Navigate(e.Uri);
        else App.OpenExternal(e.Uri);
    }

    private void OnDownloadStarting(CoreWebView2 sender, CoreWebView2DownloadStartingEventArgs e)
    {
        try
        {
            var dir = NativeMethods.DownloadsFolder();
            var name = Path.GetFileName(e.ResultFilePath);
            if (string.IsNullOrWhiteSpace(name)) name = "download";
            var target = Path.Combine(dir, name);
            var stem = Path.GetFileNameWithoutExtension(name); var ext = Path.GetExtension(name);
            for (var i = 1; File.Exists(target); i++) target = Path.Combine(dir, $"{stem} ({i}){ext}");
            e.ResultFilePath = target;
            Diag.Log("Download -> " + target);
        }
        catch (Exception ex) { Diag.Log("Download path: " + ex.Message); }
    }

    private void OnPermission(CoreWebView2 sender, CoreWebView2PermissionRequestedEventArgs e)
    {
        // Native toasts replace web Notifications, so the page's own notification prompt is declined.
        // Nothing else is intercepted: WebAuthn (Windows Hello, security keys, hybrid/phone) has no CoreWebView2 permission
        // kind, so the default handling lets navigator.credentials reach the platform authenticator.
        if (e.PermissionKind == CoreWebView2PermissionKind.Notifications) e.State = CoreWebView2PermissionState.Deny;
    }

    // ---- settings, buttons ----

    internal void ShowSettings()
    {
        Settings.Refresh();
        Settings.Visibility = Visibility.Visible;
        Web.Visibility = Visibility.Collapsed; BusyPanel.Visibility = Visibility.Collapsed; ProblemPanel.Visibility = Visibility.Collapsed;
    }

    private void HideSettings()
    {
        Settings.Visibility = Visibility.Collapsed;
        UpdateBodyForState();
    }

    internal void RefreshSettings() => Settings.Refresh();
    internal void OnServerFolderChanged() { _navigatedOnce = false; Settings.Refresh(); }

    private void OnSettingsClick(object sender, RoutedEventArgs e)
    {
        if (Settings.Visibility == Visibility.Visible) HideSettings(); else ShowSettings();
    }

    private void OnOpenInBrowser(object sender, RoutedEventArgs e) => App.OpenExternal(App.Instance.WebUri.ToString());
    private async void OnStartClick(object sender, RoutedEventArgs e) => await App.Instance.StartNimbusAsync();
    private void OnOpenLogs(object sender, RoutedEventArgs e) => App.Instance.OpenLogs();

    internal async Task ConfirmQuitAsync()
    {
        var dialog = new ContentDialog
        {
            XamlRoot = Root.XamlRoot,
            Title = "Quit Nimbus?",
            Content = "This stops the Nimbus server, so agents, scheduled work and phone/remote access stop too. Use \"Exit app only\" in the tray menu to close this app and leave Nimbus running.",
            PrimaryButtonText = "Quit Nimbus",
            CloseButtonText = "Cancel",
            DefaultButton = ContentDialogButton.Close,
        };
        if (await dialog.ShowAsync() == ContentDialogResult.Primary)
        {
            ShowBusy("Stopping Nimbus…", "Waiting for the server to shut down.");
            Settings.Visibility = Visibility.Collapsed;
            await App.Instance.QuitNimbusAsync();
        }
    }
}


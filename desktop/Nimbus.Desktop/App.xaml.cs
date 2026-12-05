using System.Diagnostics;
using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using Microsoft.Windows.AppLifecycle;
using Nimbus.Desktop.Core;

namespace Nimbus.Desktop;

public partial class App : Application
{
    public const int Port = 8787;
    /// <summary>Loopback address for health checks, supervision and the /api/events stream. Never used for the web UI sign-in.</summary>
    public static readonly Uri LoopbackOrigin = WebOrigin.Loopback(Port);
    public static App Instance { get; private set; } = null!;

    private readonly SettingsStore _store = new(SettingsStore.DefaultPath);
    private readonly ToastService _toasts = new();
    private readonly BotDirectory _bots = new();
    private readonly CimProcessInspector _inspector = new();
    private readonly PowerShellScriptRunner _runner = new();
    private DispatcherQueue _ui = null!;
    private DispatcherQueueTimer? _monitor;
    private CancellationTokenSource _live = new();
    private TrayIcon? _tray;
    private LiveEventInterpreter _interpreter = null!;
    private DateTime _botsLoaded = DateTime.MinValue;
    private bool _exiting;

    internal AppSettings Settings { get; private set; } = new();
    internal ServerLayout? Layout { get; private set; }
    internal NimbusController? Controller { get; private set; }
    internal MainWindow? Window { get; private set; }
    internal WebOrigin.Resolved Web { get; private set; } = new(WebOrigin.Loopback(Port), WebOrigin.Source.LoopbackFallback);
    internal Uri WebUri => Web.Origin;
    internal OriginPolicy Policy { get; private set; } = new(WebOrigin.Loopback(Port));
    public bool HasServerFolder => Layout is not null;
    internal string ExePath => Environment.ProcessPath ?? Path.Combine(AppContext.BaseDirectory, "Nimbus.exe");

    public App()
    {
        Instance = this;
        InitializeComponent();
        UnhandledException += (_, e) => { Diag.Log("Unhandled: " + e.Exception); e.Handled = true; };
    }

    protected override void OnLaunched(LaunchActivatedEventArgs args)
    {
        _ui = DispatcherQueue.GetForCurrentThread();
        Settings = _store.Load();

        // Register for toasts before reading activation arguments (required ordering for COM activation).
        _toasts.OpenThread = t => _ui.TryEnqueue(() => ShowWindow(t));
        _toasts.Register();

        var cmd = Environment.GetCommandLineArgs().Skip(1).ToArray();
        var background = cmd.Contains("--background", StringComparer.OrdinalIgnoreCase);
        var testToast = cmd.Contains("--test-toast", StringComparer.OrdinalIgnoreCase);
        Diag.Log($"Launch: args=[{string.Join(' ', cmd)}] exe={ExePath}");

        _interpreter = new LiveEventInterpreter(id => _bots.Name(id));
        AttachServer(ServerRootLocator.Find(Settings.ServerRoot, AppContext.BaseDirectory));
        ResolveWebOrigin();

        Window = new MainWindow();
        Window.PrepareWindow(Settings);

        _tray = new TrayIcon(Path.Combine(AppContext.BaseDirectory, "Assets", "Nimbus.ico"))
        {
            MenuProvider = BuildTrayMenu,
        };
        _tray.Activate += () => ShowWindow(null);
        _tray.CommandSelected += OnTrayCommand;
        var created = _tray.Create();
        Diag.Log("Tray: " + _tray.LastResult);
        UpdateTray(Controller?.Status ?? new NimbusStatus(NimbusState.Unknown, null, null));

        AppInstance.GetCurrent().Activated += (_, a) =>
        {
            var text = a.Kind == ExtendedActivationKind.Launch && a.Data is Windows.ApplicationModel.Activation.ILaunchActivatedEventArgs l ? l.Arguments : "";
            _ui.TryEnqueue(() =>
            {
                if (text.Contains("--exit")) { ExitApp(); return; } // leaves Nimbus running
                if (text.Contains("--test-toast")) SendTestToast();
                if (!text.Contains("--background")) ShowWindow(null);
                if (text.Contains("--settings")) Window?.ShowSettings();
            });
        };

        _monitor = _ui.CreateTimer();
        _monitor.Interval = TimeSpan.FromSeconds(4);
        _monitor.Tick += async (_, _) => { if (Controller is { } c) { try { await c.MonitorTickAsync(CancellationToken.None); } catch (Exception e) { Diag.Log("Monitor: " + e.Message); } } };
        _monitor.Start();

        if (!background) ShowWindow(null);
        if (cmd.Contains("--settings", StringComparer.OrdinalIgnoreCase)) Window.ShowSettings();
        if (testToast) _ui.TryEnqueue(DispatcherQueuePriority.Low, () => SendTestToast());
        _ = EnsureServerAsync(false);
    }

    // ---- server wiring ----

    internal void AttachServer(string? root)
    {
        _live.Cancel();
        _live = new CancellationTokenSource();
        if (Controller is not null) { Controller.StatusChanged -= OnStatus; Controller.StoppedUnexpectedly -= OnUnexpectedStop; }
        if (root is null) { Layout = null; Controller = null; return; }
        Layout = new ServerLayout(root);
        Controller = new NimbusController(Layout, new HttpHealthProbe(LoopbackOrigin), _inspector, _runner);
        Controller.StatusChanged += OnStatus;
        Controller.StoppedUnexpectedly += OnUnexpectedStop;
        var client = new LiveEventClient(LoopbackOrigin, Layout);
        client.EventReceived += ev => OnLiveEvent(client, ev);
        var ct = _live.Token;
        _ = Task.Run(() => client.RunAsync(ct));
    }

    /// <summary>Re-reads the web origin (settings, then the server's .env, then loopback) and re-pins navigation to it.</summary>
    internal void ResolveWebOrigin()
    {
        Web = WebOrigin.Resolve(Settings.WebOrigin, Layout?.Root, Port);
        Policy = new OriginPolicy(Web.Origin);
        Diag.Log($"Web origin: {Web.Origin.GetLeftPart(UriPartial.Authority)} (from {Web.From})");
    }

    /// <summary>Saves the settings value (blank = use .env) and reloads the web view at the new origin. False if the value is not acceptable.</summary>
    internal bool SetWebOrigin(string? value)
    {
        var v = value?.Trim();
        if (!string.IsNullOrEmpty(v) && !WebOrigin.TryNormalize(v, out _)) return false;
        Settings.WebOrigin = string.IsNullOrEmpty(v) ? null : v; SaveSettings();
        ResolveWebOrigin();
        Window?.OnWebOriginChanged();
        return true;
    }

    internal async Task ChangeServerRootAsync(string root)
    {
        Settings.ServerRoot = root; SaveSettings();
        AttachServer(root);
        ResolveWebOrigin();
        Window?.OnServerFolderChanged();
        UpdateTray(Controller?.Status ?? new NimbusStatus(NimbusState.Unknown, null, null));
        await EnsureServerAsync(false);
    }

    internal async Task EnsureServerAsync(bool userRequested)
    {
        if (Controller is null) { Window?.ApplyStatus(null); return; }
        try { await Controller.EnsureRunningAsync(userRequested, CancellationToken.None); }
        catch (Exception e) { Diag.Log("EnsureRunning failed: " + e); }
    }

    internal Task StartNimbusAsync() => EnsureServerAsync(true);
    internal async Task RestartNimbusAsync() { if (Controller is { } c) { try { await c.RestartAsync(CancellationToken.None); } catch (Exception e) { Diag.Log("Restart failed: " + e); } } }
    internal async Task StopNimbusAsync() { if (Controller is { } c) { try { await c.StopAsync(CancellationToken.None); } catch (Exception e) { Diag.Log("Stop failed: " + e); } } }

    private void OnStatus(NimbusStatus s) => _ui.TryEnqueue(() =>
    {
        UpdateTray(s);
        Window?.ApplyStatus(s);
    });

    private void OnUnexpectedStop(NimbusStatus s)
    {
        var first = (s.Detail ?? "Nimbus stopped answering.").Split('\n')[0].Trim();
        _ui.TryEnqueue(() => { if (Settings.Notifications) _toasts.Show(new ToastRequest(ToastKind.ServerStopped, "Nimbus stopped unexpectedly", first, null, "stopped-" + DateTime.UtcNow.Ticks)); });
    }

    private async void OnLiveEvent(LiveEventClient client, SseEvent ev)
    {
        try
        {
            if (ev.Name != "message" && ev.Name != "question.changed") return;
            if (DateTime.UtcNow - _botsLoaded > TimeSpan.FromSeconds(60))
            {
                _botsLoaded = DateTime.UtcNow;
                _bots.Load(await client.GetAsync("/api/state", CancellationToken.None));
            }
            var t = _interpreter.Interpret(ev);
            if (t is null) return;
            _ui.TryEnqueue(() =>
            {
                if (!Settings.Notifications) return;
                if (Window?.IsForeground == true) return; // the web UI already shows it, as app.js does for visible tabs
                _toasts.Show(t);
            });
        }
        catch (Exception e) { Diag.Log("Live event: " + e.Message); }
    }

    // ---- window / tray ----

    internal bool Exiting => _exiting;

    internal void ShowWindow(string? thread)
    {
        if (_exiting || Window is null) return;
        Window.ShowAndFocus();
        if (thread is not null) Window.OpenThread(thread);
    }

    internal void SaveSettings() => _store.Save(Settings);

    private void UpdateTray(NimbusStatus s)
    {
        if (_tray is null) return;
        _tray.SetTooltip("Nimbus · " + s.Describe());
    }

    private const int CmdOpen = 1, CmdRestart = 2, CmdStop = 3, CmdStart = 4, CmdSignIn = 5, CmdData = 6, CmdLogs = 7, CmdQuit = 8, CmdExit = 9, CmdSettings = 10;

    private IReadOnlyList<TrayItem> BuildTrayMenu()
    {
        var s = Controller?.Status ?? new NimbusStatus(NimbusState.Unknown, null, null);
        var running = s.State == NimbusState.Running;
        var busy = s.State is NimbusState.Starting or NimbusState.Stopping;
        var items = new List<TrayItem>
        {
            new(CmdOpen, "Open Nimbus"),
            new(0, "Status: " + s.Describe(), Enabled: false),
            TrayItem.Sep(),
        };
        if (running) { items.Add(new(CmdRestart, "Restart Nimbus", !busy)); items.Add(new(CmdStop, "Stop Nimbus", !busy)); }
        else items.Add(new(CmdStart, "Start Nimbus", !busy && Controller is not null));
        items.Add(TrayItem.Sep());
        items.Add(new(CmdSettings, "Desktop settings…"));
        items.Add(new(CmdSignIn, "Start when I sign in", Checked: StartupRegistration.IsEnabled()));
        items.Add(new(CmdData, "Open data folder", Layout is not null));
        items.Add(new(CmdLogs, "Open logs", Layout is not null));
        items.Add(TrayItem.Sep());
        items.Add(new(CmdQuit, "Quit Nimbus", Controller is not null));
        items.Add(new(CmdExit, "Exit app only"));
        return items;
    }

    private async void OnTrayCommand(int id)
    {
        try
        {
            switch (id)
            {
                case CmdOpen: ShowWindow(null); break;
                case CmdSettings: ShowWindow(null); Window?.ShowSettings(); break;
                case CmdStart: await StartNimbusAsync(); break;
                case CmdRestart: await RestartNimbusAsync(); break;
                case CmdStop: await StopNimbusAsync(); break;
                case CmdSignIn: SetStartAtSignIn(!StartupRegistration.IsEnabled()); break;
                case CmdData: if (Layout is not null) OpenPath(Layout.DataDir); break;
                case CmdLogs: if (Layout is not null) OpenLogs(); break;
                case CmdQuit: ShowWindow(null); if (Window is not null) await Window.ConfirmQuitAsync(); break;
                case CmdExit: ExitApp(); break;
            }
        }
        catch (Exception e) { Diag.Log("Tray command " + id + ": " + e); }
    }

    internal void SetStartAtSignIn(bool on)
    {
        try { StartupRegistration.Set(on, ExePath); Diag.Log("Start at sign-in = " + on + " (" + StartupRegistration.CommandFor(ExePath) + ")"); }
        catch (Exception e) { Diag.Log("Start at sign-in failed: " + e.Message); }
        Window?.RefreshSettings();
    }

    internal void OpenLogs()
    {
        if (Layout is null) return;
        var log = File.Exists(Layout.StderrLog) ? Layout.StderrLog : File.Exists(Layout.StdoutLog) ? Layout.StdoutLog : null;
        if (log is not null) Process.Start(new ProcessStartInfo("explorer.exe", "/select,\"" + log + "\"") { UseShellExecute = true });
        else OpenPath(Layout.DataDir);
    }

    internal static void OpenPath(string path)
    {
        try { Process.Start(new ProcessStartInfo(path) { UseShellExecute = true }); } catch (Exception e) { Diag.Log("Open " + path + ": " + e.Message); }
    }

    internal static void OpenExternal(string url)
    {
        if (!OriginPolicy.IsSafeExternal(url)) return;
        try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); } catch (Exception e) { Diag.Log("Open " + url + ": " + e.Message); }
    }

    internal string SendTestToast()
    {
        var r = _toasts.Show(new ToastRequest(ToastKind.Test, "Nimbus desktop test", "Notifications from Nimbus are working. Click to open the window.", null, "test-" + DateTime.UtcNow.Ticks));
        Diag.Log("TEST-TOAST: " + r);
        return r;
    }

    internal void NotifyTrayHint()
    {
        _toasts.Show(new ToastRequest(ToastKind.Test, "Nimbus is still running", "Closing the window keeps Nimbus in the notification area. Use the tray icon to open it again or quit.", null, "tray-hint"));
    }

    internal async Task QuitNimbusAsync()
    {
        await StopNimbusAsync();
        ExitApp();
    }

    internal void ExitApp()
    {
        if (_exiting) return;
        _exiting = true;
        Diag.Log("Exiting app");
        _monitor?.Stop();
        _live.Cancel();
        _tray?.Dispose();
        _toasts.Unregister();
        SaveSettings();
        Window?.CloseForExit();
        Exit();
        Environment.Exit(0);
    }
}

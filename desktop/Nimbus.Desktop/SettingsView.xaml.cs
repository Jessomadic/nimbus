using System.Reflection;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Nimbus.Desktop.Core;
using WinRT.Interop;

namespace Nimbus.Desktop;

public sealed partial class SettingsView : UserControl
{
    private bool _loading;
    internal Window? Owner { get; set; }
    internal event Action? BackRequested;

    public SettingsView()
    {
        InitializeComponent();
    }

    internal void Refresh()
    {
        var app = App.Instance;
        _loading = true;
        try
        {
            var s = app.Controller?.Status;
            StatusLine.Text = s is null ? "No server folder selected" : s.Describe();
            var h = s?.Health;
            HealthLine.Text = h is null ? (s?.Detail?.Split('\n')[0] ?? "No health data.")
                : $"version {h.Version}  ·  pid {h.Pid}  ·  started {h.StartedAt}  ·  source {(h.SourceHash is { Length: > 12 } sh ? sh[..12] : h.SourceHash)}  ·  Lumos {(h.LumosConnected == true ? "connected" : "not connected")}";
            var state = s?.State ?? NimbusState.Unknown;
            StartBtn.IsEnabled = s is not null && state is NimbusState.Stopped or NimbusState.Error;
            RestartBtn.IsEnabled = state == NimbusState.Running;
            StopBtn.IsEnabled = state == NimbusState.Running;

            FolderBox.Text = app.Layout?.Root ?? "(not found)";
            FolderNote.Text = app.Layout is null ? "No folder containing server.js was found. Choose one." : "Auto-detected from the folder containing server.js; stored in " + SettingsStore.DefaultPath;
            OriginBox.Text = app.Settings.WebOrigin ?? "";
            OriginNote.Text = app.Web.From switch
            {
                WebOrigin.Source.Settings => "Using the address above.",
                WebOrigin.Source.EnvFile => $"Blank: using {WebOrigin.EnvKey} from the server's .env ({app.WebUri.GetLeftPart(UriPartial.Authority)}).",
                _ => WebOrigin.MissingBanner + ". Until then the app shows the local address, where passkeys do not work.",
            };
            SignInToggle.IsOn = StartupRegistration.IsEnabled();
            TrayToggle.IsOn = app.Settings.CloseToTray;
            ToastToggle.IsOn = app.Settings.Notifications;

            var legacy = LegacyStartup.Detect();
            LegacyCard.Visibility = legacy is null ? Visibility.Collapsed : Visibility.Visible;
            if (legacy is not null)
            {
                LegacyText.Text = $"An older startup task is also registered: {legacy.Name}" + (legacy.Enabled ? "" : " (disabled)");
                LegacyButton.IsEnabled = legacy.Enabled;
            }

            var asm = typeof(App).Assembly;
            var ver = asm.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion ?? "0.1.0";
            string web;
            try { web = Microsoft.Web.WebView2.Core.CoreWebView2Environment.GetAvailableBrowserVersionString(); } catch (Exception) { web = "not installed"; }
            VersionText.Text = $"Nimbus Desktop {ver}  ·  Windows App SDK {typeof(Microsoft.UI.Xaml.Application).Assembly.GetName().Version}  ·  WebView2 runtime {web}  ·  .NET {Environment.Version}";
        }
        finally { _loading = false; }
    }

    private void OnBack(object s, RoutedEventArgs e) => BackRequested?.Invoke();
    private async void OnStart(object s, RoutedEventArgs e) => await App.Instance.StartNimbusAsync();
    private async void OnRestart(object s, RoutedEventArgs e) => await App.Instance.RestartNimbusAsync();
    private async void OnStop(object s, RoutedEventArgs e) => await App.Instance.StopNimbusAsync();
    private void OnOpenData(object s, RoutedEventArgs e) { if (App.Instance.Layout is { } l) App.OpenPath(l.DataDir); }
    private void OnOpenLogs(object s, RoutedEventArgs e) => App.Instance.OpenLogs();
    private void OnBrowser(object s, RoutedEventArgs e) => App.OpenExternal(App.Instance.WebUri.ToString());

    private void OnSignInToggled(object s, RoutedEventArgs e) { if (!_loading) App.Instance.SetStartAtSignIn(SignInToggle.IsOn); }
    private void OnTrayToggled(object s, RoutedEventArgs e) { if (_loading) return; App.Instance.Settings.CloseToTray = TrayToggle.IsOn; App.Instance.SaveSettings(); }
    private void OnToastToggled(object s, RoutedEventArgs e) { if (_loading) return; App.Instance.Settings.Notifications = ToastToggle.IsOn; App.Instance.SaveSettings(); }
    private void OnTestToast(object s, RoutedEventArgs e) => ToastResult.Text = App.Instance.SendTestToast();

    private void OnSaveOrigin(object s, RoutedEventArgs e)
    {
        if (!App.Instance.SetWebOrigin(OriginBox.Text)) { OriginNote.Text = "Enter an https address such as https://nimbus.example.test (http is accepted only for localhost)."; return; }
        Refresh();
    }

    private async void OnSignOut(object s, RoutedEventArgs e)
    {
        if (App.Instance.Window is not { } w) return;
        var n = await w.SignOutAsync();
        SignOutResult.Text = n > 0 ? $"Signed out ({n} cookie{(n == 1 ? "" : "s")} removed)." : "No session cookies were stored.";
    }

    private async void OnChangeFolder(object s, RoutedEventArgs e)
    {
        if (Owner is null) return;
        var picker = new Windows.Storage.Pickers.FolderPicker();
        InitializeWithWindow.Initialize(picker, WindowNative.GetWindowHandle(Owner));
        picker.FileTypeFilter.Add("*");
        var folder = await picker.PickSingleFolderAsync();
        if (folder is null) return;
        if (!File.Exists(Path.Combine(folder.Path, "server.js"))) { FolderNote.Text = "That folder does not contain server.js."; return; }
        await App.Instance.ChangeServerRootAsync(folder.Path);
    }

    private async void OnDisableLegacy(object s, RoutedEventArgs e)
    {
        var dialog = new ContentDialog
        {
            XamlRoot = XamlRoot,
            Title = "Disable the older startup task?",
            Content = $"The scheduled task \"{LegacyStartup.TaskName}\" starts and recovers Nimbus at sign-in. Disabling it means Nimbus starts at sign-in only if \"Start Nimbus when I sign in\" is on here.",
            PrimaryButtonText = "Disable task",
            CloseButtonText = "Cancel",
            DefaultButton = ContentDialogButton.Close,
        };
        if (await dialog.ShowAsync() != ContentDialogResult.Primary) return;
        var ok = LegacyStartup.Disable();
        Diag.Log("Legacy task disable (user action): " + ok);
        Refresh();
    }
}

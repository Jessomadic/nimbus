# Nimbus Desktop

A native Windows desktop app for Nimbus: a WinUI 3 (Windows App SDK) window with Mica, a custom title bar, a
tray icon, Windows notifications and a Desktop settings page, hosting the existing Nimbus web UI in a WebView2
control. Closing the window keeps Nimbus running in the tray.

It does not change the Nimbus server. The remote listener and public origin are untouched, so phone and remote
access work exactly as before.

## Build

Requirements: Windows 10 1809+ / Windows 11, .NET SDK 8, and the Microsoft Edge WebView2 Runtime (included with
Windows 11). The Windows App SDK runtime is bundled (unpackaged, self-contained), so nothing else is installed.

```powershell
desktop\build.ps1                 # tests, restore, publish win-x64 self-contained to desktop\dist\Nimbus
desktop\build.ps1 -Configuration Debug -SkipTests
```

`dotnet build` works directly with the WinUI XAML compiler; no extra workaround is needed.

## Install (per user, no administrator)

```powershell
desktop\install.ps1 -StartAtSignIn   # copies to %LOCALAPPDATA%\Programs\Nimbus, adds a Start-menu shortcut
```

The build is unsigned, so Windows SmartScreen may show "Windows protected your PC" the first time it runs from a
download. Choose More info, then Run anyway. A locally built copy normally does not prompt.

## How it works

- **Server supervision.** On launch the app probes `GET /health` on `http://127.0.0.1:8787/`. If it is down and
  `data\stop.request` is absent (or you pressed Start), it runs `Start-Nimbus.ps1 -Automatic` hidden, so
  `Secure-Nimbus.ps1` and the supervisor-lock check stay authoritative. It never starts a second supervisor when
  `data\supervisor.lock` names a live `node.exe` running `scripts\supervisor.mjs`. While waiting it shows
  "Starting Nimbus..."; on failure it shows the exit code and the last lines of `data\server.stderr.log`.
- **Tray.** Left-click opens the window. The menu has Open Nimbus, a status line, Restart / Stop / Start,
  Desktop settings, Start when I sign in, Open data folder, Open logs, Quit Nimbus (stops Nimbus through
  `Stop-Nimbus.ps1`, after a confirmation) and Exit app only (leaves Nimbus running).
- **Start at sign-in.** Registers the app in `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` as
  `"...\Nimbus.exe" --background` (value name `Nimbus Desktop`). Desktop settings also detects the older scheduled
  task `Nimbus` created by `Install-NimbusStartup.ps1` and offers a button to disable it. The app never changes it
  unless you press that button.
- **Notifications.** The app subscribes to `GET /api/events` (the same server-sent events as the web UI) and raises
  Windows notifications for approvals waiting, questions for you, failed or paused runs (the server's own message
  text) and an unexpected Nimbus stop. Clicking one opens the window at that thread. A setting turns them off.
  Notifications are skipped while the window is in the foreground.
- **Sign-in.** The app first tries the server's existing local sign-in: `POST /api/admin/login-ticket` with the
  `data\admin.token` header, then opens the returned single-use `/local-login` link. The server refuses that
  when an owner username or accounts are configured ("Sign in with the account credentials and required factors"),
  and then the normal login page is shown. A passkey bound to the public origin cannot be used at `127.0.0.1`;
  the server change that would remove this limit is to let `adminAuth` callers use `/api/admin/login-ticket` in
  owner mode (see `server.js`, the `login-ticket` route).
- **Settings.** `%LOCALAPPDATA%\Nimbus\Desktop\settings.json` (server folder, close-to-tray, notifications,
  window geometry). WebView data lives in `%LOCALAPPDATA%\Nimbus\Desktop\WebView2`; the app log is
  `%LOCALAPPDATA%\Nimbus\Desktop\desktop.log`.
- **Command line.** `--background` starts hidden in the tray; `--test-toast` raises a test notification;
  `--settings` opens Desktop settings; `--exit` asks a running copy to exit (Nimbus keeps running). Only one copy runs; a second launch focuses the first.

## Packages

| Package | Version | License |
| --- | --- | --- |
| Microsoft.WindowsAppSDK | 2.7.0 | Microsoft Software License Terms (license.txt in the package) |
| xunit, xunit.runner.visualstudio, Microsoft.NET.Test.Sdk (tests only) | see `desktop\Nimbus.Desktop.Tests` | Apache-2.0 / MIT |

The tray icon uses Win32 `Shell_NotifyIcon` directly, so no tray package is needed.

## Tests

```powershell
dotnet test desktop\Nimbus.Desktop.Tests
```

They cover health parsing, the supervisor-lock and "no second supervisor" rules, stop-request handling, the start
and stop flows, unexpected-stop detection, origin pinning, event-to-toast mapping and local sign-in parsing, all
against fakes and temporary folders. They never start or stop the real supervisor.

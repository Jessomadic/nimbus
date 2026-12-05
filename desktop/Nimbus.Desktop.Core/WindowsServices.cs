using System.Diagnostics;
using System.Text;
using Microsoft.Win32;

namespace Nimbus.Desktop.Core;

public sealed class PowerShellScriptRunner : IScriptRunner
{
    public async Task<ScriptResult> RunAsync(string scriptPath, string[] args, string workingDirectory, CancellationToken ct)
    {
        var psi = new ProcessStartInfo("powershell.exe")
        {
            WorkingDirectory = workingDirectory,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
        };
        foreach (var a in new[] { "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath }.Concat(args)) psi.ArgumentList.Add(a);
        using var p = Process.Start(psi) ?? throw new InvalidOperationException("powershell.exe did not start");
        var stdout = p.StandardOutput.ReadToEndAsync(ct);
        var stderr = p.StandardError.ReadToEndAsync(ct);
        await p.WaitForExitAsync(ct).ConfigureAwait(false);
        return new ScriptResult(p.ExitCode, ((await stdout) + Environment.NewLine + (await stderr)).Trim());
    }
}

/// <summary>Reads a process name and command line through CIM (no extra package needed).</summary>
public sealed class CimProcessInspector : IProcessInspector
{
    public ProcessInfo? Get(int pid)
    {
        var psi = new ProcessStartInfo("powershell.exe")
        {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true,
            StandardOutputEncoding = Encoding.UTF8,
        };
        foreach (var a in new[] { "-NoProfile", "-Command",
            $"$p=Get-CimInstance Win32_Process -Filter 'ProcessId={pid}' -ErrorAction SilentlyContinue; if($p){{$p.Name;$p.CommandLine}}" })
            psi.ArgumentList.Add(a);
        using var proc = Process.Start(psi);
        if (proc is null) return null;
        var text = proc.StandardOutput.ReadToEnd();
        proc.WaitForExit(15000);
        var lines = text.Split('\n', StringSplitOptions.RemoveEmptyEntries).Select(l => l.TrimEnd('\r')).ToArray();
        return lines.Length == 0 ? null : new ProcessInfo(lines[0], lines.Length > 1 ? string.Join(" ", lines.Skip(1)) : null);
    }
}

/// <summary>HKCU\...\Run registration for the app itself.</summary>
public static class StartupRegistration
{
    public const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    public const string ValueName = "Nimbus Desktop";

    public static string CommandFor(string exePath) => "\"" + exePath + "\" --background";

    public static bool IsEnabled()
    {
        using var k = Registry.CurrentUser.OpenSubKey(RunKey);
        return k?.GetValue(ValueName) is string s && s.Length > 0;
    }

    public static void Set(bool enabled, string exePath)
    {
        using var k = Registry.CurrentUser.CreateSubKey(RunKey);
        if (enabled) k.SetValue(ValueName, CommandFor(exePath), RegistryValueKind.String);
        else k.DeleteValue(ValueName, false);
    }
}

public sealed record LegacyStartupTask(string Name, bool Enabled);

/// <summary>The sign-in startup that Install-NimbusStartup.ps1 registers (scheduled task "Nimbus").</summary>
public static class LegacyStartup
{
    public const string TaskName = "Nimbus";

    public static LegacyStartupTask? Detect()
    {
        var (code, output) = Run("/Query", "/TN", TaskName, "/FO", "CSV", "/NH");
        if (code != 0) return null;
        return ParseQuery(output);
    }

    /// <summary>Parses schtasks CSV output such as "\Nimbus","12/4/2026 10:42:29 PM","Running"; "Disabled" means it is off.</summary>
    public static LegacyStartupTask? ParseQuery(string output)
    {
        var cols = output.Trim().Split('\n')[0].Trim().Split("\",\"");
        if (cols.Length < 3) return null;
        var status = cols[2].Trim('"', '\r', ' ');
        return new LegacyStartupTask(TaskName, !status.Equals("Disabled", StringComparison.OrdinalIgnoreCase));
    }

    /// <summary>Only called from an explicit user action in Desktop settings.</summary>
    public static bool Disable() => Run("/Change", "/TN", TaskName, "/DISABLE").code == 0;

    private static (int code, string output) Run(params string[] args)
    {
        var psi = new ProcessStartInfo("schtasks.exe") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true };
        foreach (var a in args) psi.ArgumentList.Add(a);
        using var p = Process.Start(psi)!;
        var o = p.StandardOutput.ReadToEnd();
        p.WaitForExit(15000);
        return (p.ExitCode, o);
    }
}

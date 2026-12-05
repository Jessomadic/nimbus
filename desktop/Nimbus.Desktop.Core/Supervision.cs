using System.Text.Json;

namespace Nimbus.Desktop.Core;

public sealed record ProcessInfo(string Name, string? CommandLine);

public interface IProcessInspector
{
    /// <summary>Returns null when no process with that id is running.</summary>
    ProcessInfo? Get(int pid);
}

/// <summary>
/// Mirrors the live-supervisor test in Start-Nimbus.ps1 -Automatic: supervisor.lock names a pid and root,
/// and that pid must be a live node.exe whose command line contains scripts\supervisor.mjs.
/// </summary>
public static class SupervisorGuard
{
    public static bool IsSupervisorAlive(ServerLayout layout, IProcessInspector inspector)
    {
        try
        {
            if (!File.Exists(layout.SupervisorLock)) return false;
            using var doc = JsonDocument.Parse(File.ReadAllText(layout.SupervisorLock));
            var o = doc.RootElement;
            if (o.ValueKind != JsonValueKind.Object) return false;
            if (!o.TryGetProperty("pid", out var pidEl) || pidEl.ValueKind != JsonValueKind.Number || !pidEl.TryGetInt32(out var pid)) return false;
            if (!o.TryGetProperty("root", out var rootEl) || rootEl.ValueKind != JsonValueKind.String) return false;
            var lockRoot = Path.GetFullPath(rootEl.GetString()!).TrimEnd('\\');
            if (!string.Equals(lockRoot, layout.Root.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase)) return false;
            var info = inspector.Get(pid);
            if (info is null || string.IsNullOrEmpty(info.CommandLine)) return false;
            return string.Equals(info.Name, "node.exe", StringComparison.OrdinalIgnoreCase)
                && info.CommandLine.Contains(layout.SupervisorScript, StringComparison.OrdinalIgnoreCase);
        }
        catch (Exception e) when (e is IOException or JsonException or UnauthorizedAccessException or ArgumentException or NotSupportedException)
        {
            return false;
        }
    }
}

public sealed record ScriptResult(int ExitCode, string Output);

public interface IScriptRunner
{
    /// <summary>Runs a PowerShell script file hidden and waits for it to exit.</summary>
    Task<ScriptResult> RunAsync(string scriptPath, string[] args, string workingDirectory, CancellationToken ct);
}

public enum NimbusState { Unknown, Starting, Running, Stopping, Stopped, Error }

public sealed record NimbusStatus(NimbusState State, HealthInfo? Health, string? Detail)
{
    public string Describe() => State switch
    {
        NimbusState.Running => "Running" + (Health?.Version is { } v ? " \u00B7 " + v : ""),
        NimbusState.Starting => "Starting",
        NimbusState.Stopping => "Stopping",
        NimbusState.Stopped => "Stopped",
        NimbusState.Error => "Error",
        _ => "Checking",
    };
}

/// <summary>
/// Starts, stops and watches the Nimbus server through the existing PowerShell scripts, which stay
/// authoritative for Secure-Nimbus.ps1 and supervisor-lock handling.
/// </summary>
public sealed class NimbusController
{
    private readonly ServerLayout _layout;
    private readonly IHealthProbe _probe;
    private readonly IProcessInspector _inspector;
    private readonly IScriptRunner _runner;
    private readonly TimeSpan _poll;
    private readonly TimeSpan _startTimeout;
    private readonly SemaphoreSlim _gate = new(1, 1);
    private NimbusStatus _status = new(NimbusState.Unknown, null, null);
    private int _downStreak;
    private bool _unexpectedRaised;

    public NimbusController(ServerLayout layout, IHealthProbe probe, IProcessInspector inspector, IScriptRunner runner,
        TimeSpan? pollInterval = null, TimeSpan? startTimeout = null)
    {
        _layout = layout; _probe = probe; _inspector = inspector; _runner = runner;
        _poll = pollInterval ?? TimeSpan.FromSeconds(1);
        _startTimeout = startTimeout ?? TimeSpan.FromSeconds(120);
    }

    public ServerLayout Layout => _layout;
    public NimbusStatus Status => _status;
    public event Action<NimbusStatus>? StatusChanged;
    /// <summary>Raised once when a server that was running stops answering without a stop request.</summary>
    public event Action<NimbusStatus>? StoppedUnexpectedly;
    /// <summary>Number of times the start script has been launched (for tests and diagnostics).</summary>
    public int StartLaunches { get; private set; }

    private void Set(NimbusState s, HealthInfo? h = null, string? detail = null)
    {
        _status = new NimbusStatus(s, h, detail);
        StatusChanged?.Invoke(_status);
    }

    /// <summary>
    /// Ensures a server is running. Without userRequested, a pending stop.request suppresses starting.
    /// Never launches a second supervisor while the lock names a live one.
    /// </summary>
    public async Task EnsureRunningAsync(bool userRequested, CancellationToken ct)
    {
        await _gate.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            Set(NimbusState.Starting);
            var h = await _probe.ProbeAsync(ct).ConfigureAwait(false);
            if (h is not null) { OnHealthy(h); return; }

            if (_layout.StopRequested)
            {
                if (!userRequested) { Set(NimbusState.Stopped, null, "Nimbus was stopped on purpose. Press Start to resume."); return; }
                _layout.ClearStopRequest();
            }

            if (!SupervisorGuard.IsSupervisorAlive(_layout, _inspector))
            {
                StartLaunches++;
                var r = await _runner.RunAsync(_layout.StartScript, new[] { "-Automatic" }, _layout.Root, ct).ConfigureAwait(false);
                if (r.ExitCode != 0)
                {
                    Set(NimbusState.Error, null, Failure($"Start-Nimbus.ps1 exited with code {r.ExitCode}.", r.Output));
                    return;
                }
            }

            var deadline = DateTime.UtcNow + _startTimeout;
            while (DateTime.UtcNow < deadline)
            {
                ct.ThrowIfCancellationRequested();
                h = await _probe.ProbeAsync(ct).ConfigureAwait(false);
                if (h is not null) { OnHealthy(h); return; }
                if (_layout.StopRequested && !userRequested) { Set(NimbusState.Stopped, null, "Nimbus was stopped on purpose."); return; }
                await Task.Delay(_poll, ct).ConfigureAwait(false);
            }
            Set(NimbusState.Error, null, Failure($"Nimbus did not answer /health within {(int)_startTimeout.TotalSeconds} seconds.", null));
        }
        finally { _gate.Release(); }
    }

    /// <summary>Stops Nimbus via Stop-Nimbus.ps1 and waits for /health to go quiet.</summary>
    public async Task StopAsync(CancellationToken ct)
    {
        await _gate.WaitAsync(ct).ConfigureAwait(false);
        try { await StopCoreAsync(ct).ConfigureAwait(false); }
        finally { _gate.Release(); }
    }

    private async Task StopCoreAsync(CancellationToken ct)
    {
        Set(NimbusState.Stopping);
        // Stop-Nimbus.ps1 writes data\stop.request before asking the server to shut down.
        var r = await _runner.RunAsync(_layout.StopScript, Array.Empty<string>(), _layout.Root, ct).ConfigureAwait(false);
        var deadline = DateTime.UtcNow + TimeSpan.FromSeconds(30);
        while (DateTime.UtcNow < deadline)
        {
            if (await _probe.ProbeAsync(ct).ConfigureAwait(false) is null) { _downStreak = 0; _unexpectedRaised = false; Set(NimbusState.Stopped); return; }
            await Task.Delay(_poll, ct).ConfigureAwait(false);
        }
        Set(NimbusState.Error, null, Failure(r.ExitCode != 0 ? $"Stop-Nimbus.ps1 exited with code {r.ExitCode}." : "Nimbus still answers /health after the stop request.", r.Output));
    }

    public async Task RestartAsync(CancellationToken ct)
    {
        await StopAsync(ct).ConfigureAwait(false);
        if (_status.State == NimbusState.Stopped) await EnsureRunningAsync(true, ct).ConfigureAwait(false);
    }

    /// <summary>One monitor tick; call periodically. Detects an unexpected stop.</summary>
    public async Task MonitorTickAsync(CancellationToken ct)
    {
        if (!await _gate.WaitAsync(0, ct).ConfigureAwait(false)) return; // a start/stop is in progress
        try
        {
            var h = await _probe.ProbeAsync(ct).ConfigureAwait(false);
            if (h is not null) { _downStreak = 0; _unexpectedRaised = false; if (_status.State != NimbusState.Running || _status.Health?.Pid != h.Pid || _status.Health?.Version != h.Version || _status.Health?.LumosConnected != h.LumosConnected) OnHealthy(h); return; }
            if (_status.State != NimbusState.Running && _status.State != NimbusState.Starting) return;
            if (_layout.StopRequested) { Set(NimbusState.Stopped); return; }
            if (++_downStreak >= 2 && !_unexpectedRaised)
            {
                _unexpectedRaised = true;
                Set(NimbusState.Error, null, Failure("Nimbus stopped answering unexpectedly.", null));
                StoppedUnexpectedly?.Invoke(_status);
            }
        }
        finally { _gate.Release(); }
    }

    private void OnHealthy(HealthInfo h) { _downStreak = 0; _unexpectedRaised = false; Set(NimbusState.Running, h); }

    private string Failure(string summary, string? output)
    {
        var parts = new List<string> { summary };
        if (!string.IsNullOrWhiteSpace(output)) parts.Add(output.Trim());
        var tail = _layout.TailStderr();
        if (tail.Length > 0) parts.Add("Last lines of data\\server.stderr.log:" + Environment.NewLine + tail);
        return string.Join(Environment.NewLine + Environment.NewLine, parts);
    }
}

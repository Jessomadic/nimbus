using Nimbus.Desktop.Core;

namespace Nimbus.Desktop.Tests;

/// <summary>A throwaway checkout folder with a data directory; never the real Nimbus.</summary>
public sealed class TempRoot : IDisposable
{
    public string Path { get; } = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "nimbus-desktop-test-" + Guid.NewGuid().ToString("N"));
    public ServerLayout Layout { get; }
    public TempRoot()
    {
        Directory.CreateDirectory(System.IO.Path.Combine(Path, "data"));
        Directory.CreateDirectory(System.IO.Path.Combine(Path, "scripts"));
        File.WriteAllText(System.IO.Path.Combine(Path, "server.js"), "// fake");
        Layout = new ServerLayout(Path);
    }
    public void WriteLock(int pid, string? root = null) =>
        File.WriteAllText(Layout.SupervisorLock, System.Text.Json.JsonSerializer.Serialize(new { pid, root = root ?? Layout.Root }));
    public void Dispose() { try { Directory.Delete(Path, true); } catch (IOException) { } }
}

public sealed class FakeInspector : IProcessInspector
{
    public Dictionary<int, ProcessInfo> Processes { get; } = new();
    public ProcessInfo? Get(int pid) => Processes.TryGetValue(pid, out var p) ? p : null;
}

/// <summary>Health probe whose answers are scripted; a null entry means "server down".</summary>
public sealed class FakeProbe : IHealthProbe
{
    public Func<int, HealthInfo?> Answer { get; set; } = _ => null;
    public int Calls { get; private set; }
    public Task<HealthInfo?> ProbeAsync(CancellationToken ct) => Task.FromResult(Answer(Calls++));
    public static HealthInfo Ok(int pid = 1) => new(true, "0.2.0", pid, "t", "h", true);
}

public sealed class FakeRunner : IScriptRunner
{
    public List<(string Script, string[] Args)> Runs { get; } = new();
    public Func<string, ScriptResult> Result { get; set; } = _ => new ScriptResult(0, "");
    public Action<string>? OnRun { get; set; }
    public Task<ScriptResult> RunAsync(string scriptPath, string[] args, string workingDirectory, CancellationToken ct)
    {
        Runs.Add((Path.GetFileName(scriptPath), args));
        OnRun?.Invoke(Path.GetFileName(scriptPath));
        return Task.FromResult(Result(Path.GetFileName(scriptPath)));
    }
}

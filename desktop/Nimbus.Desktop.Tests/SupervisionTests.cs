using Nimbus.Desktop.Core;
using Xunit;

namespace Nimbus.Desktop.Tests;

public class HealthParserTests
{
    [Fact]
    public void ParsesTheFieldsHealthReturns()
    {
        var h = HealthParser.Parse("{\"ok\":true,\"version\":\"0.2.0\",\"pid\":59212,\"startedAt\":\"2026-12-02T07:16:51.082Z\",\"sourceHash\":\"abc\",\"lumosConnected\":true}");
        Assert.NotNull(h);
        Assert.Equal("0.2.0", h!.Version); Assert.Equal(59212, h.Pid); Assert.True(h.LumosConnected); Assert.Equal("abc", h.SourceHash);
    }
    [Fact] public void RemoteStyleBodyWithOnlyOkIsStillHealthy() => Assert.NotNull(HealthParser.Parse("{\"ok\":true}"));
    [Theory]
    [InlineData("")] [InlineData("not json")] [InlineData("[]")] [InlineData("{\"ok\":false}")] [InlineData("{\"version\":\"1\"}")] [InlineData("{\"ok\":\"true\"}")]
    public void RejectsAnythingThatIsNotOkTrue(string body) => Assert.Null(HealthParser.Parse(body));
}

public class SupervisorGuardTests
{
    private static string Cmd(ServerLayout l) => $"node.exe --no-warnings --env-file-if-exists=.env \"{l.SupervisorScript}\"";

    [Fact] public void NoLockFileMeansNotAlive() { using var r = new TempRoot(); Assert.False(SupervisorGuard.IsSupervisorAlive(r.Layout, new FakeInspector())); }

    [Fact]
    public void LiveNodeRunningTheSupervisorScriptIsAlive()
    {
        using var r = new TempRoot(); r.WriteLock(4242);
        var i = new FakeInspector(); i.Processes[4242] = new ProcessInfo("node.exe", Cmd(r.Layout));
        Assert.True(SupervisorGuard.IsSupervisorAlive(r.Layout, i));
    }

    [Fact]
    public void CommandLineMatchIgnoresCase()
    {
        using var r = new TempRoot(); r.WriteLock(7);
        var i = new FakeInspector(); i.Processes[7] = new ProcessInfo("NODE.EXE", Cmd(r.Layout).ToUpperInvariant());
        Assert.True(SupervisorGuard.IsSupervisorAlive(r.Layout, i));
    }

    [Fact] public void DeadPidIsNotAlive() { using var r = new TempRoot(); r.WriteLock(4242); Assert.False(SupervisorGuard.IsSupervisorAlive(r.Layout, new FakeInspector())); }

    [Fact]
    public void ReusedPidRunningSomethingElseIsNotAlive()
    {
        using var r = new TempRoot(); r.WriteLock(4242);
        var i = new FakeInspector(); i.Processes[4242] = new ProcessInfo("chrome.exe", "chrome.exe --foo");
        Assert.False(SupervisorGuard.IsSupervisorAlive(r.Layout, i));
    }

    [Fact]
    public void NodeRunningADifferentScriptIsNotAlive()
    {
        using var r = new TempRoot(); r.WriteLock(4242);
        var i = new FakeInspector(); i.Processes[4242] = new ProcessInfo("node.exe", "node.exe other.mjs");
        Assert.False(SupervisorGuard.IsSupervisorAlive(r.Layout, i));
    }

    [Fact]
    public void LockForAnotherCheckoutIsNotAlive()
    {
        using var r = new TempRoot(); r.WriteLock(4242, @"C:\somewhere\else");
        var i = new FakeInspector(); i.Processes[4242] = new ProcessInfo("node.exe", Cmd(r.Layout));
        Assert.False(SupervisorGuard.IsSupervisorAlive(r.Layout, i));
    }

    [Theory] [InlineData("")] [InlineData("garbage")] [InlineData("{\"pid\":\"x\"}")] [InlineData("{\"pid\":1}")]
    public void MalformedLockIsNotAlive(string content)
    {
        using var r = new TempRoot(); File.WriteAllText(r.Layout.SupervisorLock, content);
        Assert.False(SupervisorGuard.IsSupervisorAlive(r.Layout, new FakeInspector()));
    }
}

public class NimbusControllerTests
{
    private static NimbusController Make(TempRoot r, FakeProbe p, FakeInspector i, FakeRunner run, int timeoutMs = 2000) =>
        new(r.Layout, p, i, run, TimeSpan.FromMilliseconds(5), TimeSpan.FromMilliseconds(timeoutMs));

    [Fact]
    public async Task HealthyServerIsLeftAloneAndNothingIsLaunched()
    {
        using var r = new TempRoot(); var run = new FakeRunner();
        var c = Make(r, new FakeProbe { Answer = _ => FakeProbe.Ok() }, new FakeInspector(), run);
        await c.EnsureRunningAsync(false, default);
        Assert.Equal(NimbusState.Running, c.Status.State); Assert.Empty(run.Runs); Assert.Equal(0, c.StartLaunches);
    }

    [Fact]
    public async Task DownServerLaunchesStartScriptOnceWithAutomaticAndWaitsForHealth()
    {
        using var r = new TempRoot(); var run = new FakeRunner();
        var c = Make(r, new FakeProbe { Answer = n => n >= 4 ? FakeProbe.Ok(9) : null }, new FakeInspector(), run);
        await c.EnsureRunningAsync(false, default);
        Assert.Equal(NimbusState.Running, c.Status.State);
        var only = Assert.Single(run.Runs);
        Assert.Equal("Start-Nimbus.ps1", only.Script); Assert.Equal(new[] { "-Automatic" }, only.Args);
    }

    [Fact]
    public async Task NeverStartsASecondSupervisorWhenOneIsAlive()
    {
        using var r = new TempRoot(); r.WriteLock(555);
        var insp = new FakeInspector(); insp.Processes[555] = new ProcessInfo("node.exe", $"node.exe \"{r.Layout.SupervisorScript}\"");
        var run = new FakeRunner();
        var c = Make(r, new FakeProbe { Answer = n => n >= 3 ? FakeProbe.Ok() : null }, insp, run);
        await c.EnsureRunningAsync(true, default);
        Assert.Empty(run.Runs); Assert.Equal(0, c.StartLaunches); Assert.Equal(NimbusState.Running, c.Status.State);
    }

    [Fact]
    public async Task StopRequestSuppressesAutomaticStart()
    {
        using var r = new TempRoot(); File.WriteAllText(r.Layout.StopRequest, "stop"); var run = new FakeRunner();
        var c = Make(r, new FakeProbe(), new FakeInspector(), run);
        await c.EnsureRunningAsync(false, default);
        Assert.Equal(NimbusState.Stopped, c.Status.State); Assert.Empty(run.Runs); Assert.True(File.Exists(r.Layout.StopRequest));
    }

    [Fact]
    public async Task UserPressingStartClearsStopRequestThenLaunches()
    {
        using var r = new TempRoot(); File.WriteAllText(r.Layout.StopRequest, "stop"); var run = new FakeRunner();
        var probe = new FakeProbe(); var c = Make(r, probe, new FakeInspector(), run);
        run.OnRun = _ => probe.Answer = _ => FakeProbe.Ok();
        await c.EnsureRunningAsync(true, default);
        Assert.False(File.Exists(r.Layout.StopRequest)); Assert.Single(run.Runs); Assert.Equal(NimbusState.Running, c.Status.State);
    }

    [Fact]
    public async Task FailedLaunchReportsExitCodeAndStderrTail()
    {
        using var r = new TempRoot();
        File.WriteAllText(r.Layout.StderrLog, string.Join("\n", Enumerable.Range(1, 30).Select(n => "line " + n)));
        var run = new FakeRunner { Result = _ => new ScriptResult(3, "script said no") };
        var c = Make(r, new FakeProbe(), new FakeInspector(), run);
        await c.EnsureRunningAsync(false, default);
        Assert.Equal(NimbusState.Error, c.Status.State);
        Assert.Contains("exited with code 3", c.Status.Detail); Assert.Contains("script said no", c.Status.Detail);
        Assert.Contains("line 30", c.Status.Detail); Assert.DoesNotContain("line 5\n", c.Status.Detail + "\n");
    }

    [Fact]
    public async Task TimeoutBecomesAnErrorWithTheLog()
    {
        using var r = new TempRoot(); File.WriteAllText(r.Layout.StderrLog, "boom: EADDRINUSE");
        var c = Make(r, new FakeProbe(), new FakeInspector(), new FakeRunner(), timeoutMs: 60);
        await c.EnsureRunningAsync(false, default);
        Assert.Equal(NimbusState.Error, c.Status.State); Assert.Contains("did not answer /health", c.Status.Detail); Assert.Contains("EADDRINUSE", c.Status.Detail);
    }

    [Fact]
    public async Task StopRunsStopScriptAndWaitsUntilHealthGoesQuiet()
    {
        using var r = new TempRoot(); var run = new FakeRunner();
        var c = Make(r, new FakeProbe { Answer = n => n < 3 ? FakeProbe.Ok() : null }, new FakeInspector(), run);
        await c.StopAsync(default);
        Assert.Equal("Stop-Nimbus.ps1", Assert.Single(run.Runs).Script); Assert.Equal(NimbusState.Stopped, c.Status.State);
    }

    [Fact]
    public async Task UnexpectedStopIsRaisedOnceAfterTwoFailedProbes()
    {
        using var r = new TempRoot(); var probe = new FakeProbe { Answer = _ => FakeProbe.Ok() };
        var c = Make(r, probe, new FakeInspector(), new FakeRunner()); var raised = 0; c.StoppedUnexpectedly += _ => raised++;
        await c.EnsureRunningAsync(false, default);
        probe.Answer = _ => null;
        await c.MonitorTickAsync(default); Assert.Equal(0, raised);
        await c.MonitorTickAsync(default); await c.MonitorTickAsync(default); await c.MonitorTickAsync(default);
        Assert.Equal(1, raised); Assert.Equal(NimbusState.Error, c.Status.State);
        probe.Answer = _ => FakeProbe.Ok(); await c.MonitorTickAsync(default);
        Assert.Equal(NimbusState.Running, c.Status.State);
    }

    [Fact]
    public async Task IntentionalStopRequestIsNotReportedAsUnexpected()
    {
        using var r = new TempRoot(); var probe = new FakeProbe { Answer = _ => FakeProbe.Ok() };
        var c = Make(r, probe, new FakeInspector(), new FakeRunner()); var raised = 0; c.StoppedUnexpectedly += _ => raised++;
        await c.EnsureRunningAsync(false, default);
        File.WriteAllText(r.Layout.StopRequest, "stop"); probe.Answer = _ => null;
        for (var i = 0; i < 4; i++) await c.MonitorTickAsync(default);
        Assert.Equal(0, raised); Assert.Equal(NimbusState.Stopped, c.Status.State);
    }

    [Fact]
    public void StatusDescriptionMatchesTheTrayText()
    {
        Assert.Equal("Running \u00B7 0.2.0", new NimbusStatus(NimbusState.Running, FakeProbe.Ok(), null).Describe());
        Assert.Equal("Starting", new NimbusStatus(NimbusState.Starting, null, null).Describe());
        Assert.Equal("Stopped", new NimbusStatus(NimbusState.Stopped, null, null).Describe());
        Assert.Equal("Error", new NimbusStatus(NimbusState.Error, null, null).Describe());
    }
}

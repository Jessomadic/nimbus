using Nimbus.Desktop.Core;
using Xunit;

namespace Nimbus.Desktop.Tests;

public class OriginPolicyTests
{
    private static readonly OriginPolicy Policy = new(new Uri("http://127.0.0.1:8787/"));

    [Theory]
    [InlineData("http://127.0.0.1:8787/")] [InlineData("http://127.0.0.1:8787/login")] [InlineData("http://127.0.0.1:8787/#bot:3")]
    [InlineData("http://127.0.0.1:8787/local-login?ticket=abc")] [InlineData("about:blank")]
    public void SameOriginIsInternal(string url) => Assert.True(Policy.IsInternal(url));

    [Theory]
    [InlineData("https://127.0.0.1:8787/")] [InlineData("http://127.0.0.1:8788/")] [InlineData("http://localhost:8787/")]
    [InlineData("http://127.0.0.1.evil.example/")] [InlineData("http://127.0.0.1:8787@evil.example/")] [InlineData("http://evil.example/http://127.0.0.1:8787/")]
    [InlineData("https://nimbus.example.com/")] [InlineData("file:///C:/Windows/win.ini")] [InlineData("javascript:alert(1)")] [InlineData("")] [InlineData("not a url")]
    public void EverythingElseIsExternal(string url) => Assert.False(Policy.IsInternal(url));

    [Theory] [InlineData("https://example.com/", true)] [InlineData("http://example.com/", true)] [InlineData("file:///C:/x", false)] [InlineData("javascript:1", false)] [InlineData("ms-settings:", false)] [InlineData(null, false)]
    public void OnlyHttpAndHttpsMayLeaveToTheBrowser(string? url, bool ok) => Assert.Equal(ok, OriginPolicy.IsSafeExternal(url));

    [Theory] [InlineData("bot:12", "http://127.0.0.1:8787/#bot:12")] [InlineData("room:3", "http://127.0.0.1:8787/#room:3")] [InlineData("bot:x", null)] [InlineData("bot:1;alert(1)", null)] [InlineData(null, null)]
    public void ThreadUrlsAreValidated(string? thread, string? expected) => Assert.Equal(expected, Policy.ThreadUrl(thread)?.ToString());
}

public class PublicOriginPolicyTests
{
    private static readonly OriginPolicy Policy = new(new Uri("https://nimbus.example.test/"));

    [Theory]
    [InlineData("https://nimbus.example.test/")] [InlineData("https://nimbus.example.test/login")] [InlineData("https://NIMBUS.example.test/#bot:3")] [InlineData("about:blank")]
    public void ResolvedOriginIsInternal(string url) => Assert.True(Policy.IsInternal(url));

    [Theory]
    [InlineData("http://nimbus.example.test/")] [InlineData("https://nimbus.example.test:8443/")] [InlineData("https://other.example.test/")]
    [InlineData("https://nimbus.example.test.evil.example/")] [InlineData("https://nimbus.example.test@evil.example/")] [InlineData("http://127.0.0.1:8787/")]
    public void OtherOriginsIncludingLoopbackAreExternal(string url) => Assert.False(Policy.IsInternal(url));

    [Theory] [InlineData("bot:12", "https://nimbus.example.test/#bot:12")] [InlineData("room:3", "https://nimbus.example.test/#room:3")] [InlineData("bot:x", null)]
    public void ToastUrlIsWebOriginHashThread(string thread, string? expected) => Assert.Equal(expected, Policy.ThreadUrl(thread)?.ToString());
}

public class WebOriginTests
{
    private sealed class TempDir : IDisposable
    {
        public string Path { get; } = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "nimbus-origin-" + Guid.NewGuid().ToString("N"));
        public TempDir(string? env) { Directory.CreateDirectory(Path); if (env is not null) File.WriteAllText(System.IO.Path.Combine(Path, ".env"), env); }
        public void Dispose() { try { Directory.Delete(Path, true); } catch (IOException) { } }
    }

    [Fact]
    public void SettingsWinsOverEnv()
    {
        using var d = new TempDir("NIMBUS_PUBLIC_ORIGIN=https://env.example.test\n");
        var r = WebOrigin.Resolve("https://settings.example.test/", d.Path, 8787);
        Assert.Equal("https://settings.example.test/", r.Origin.ToString()); Assert.Equal(WebOrigin.Source.Settings, r.From);
    }

    [Fact]
    public void EnvIsUsedWhenSettingsAreBlankOrInvalid()
    {
        using var d = new TempDir("PORT=1\nNIMBUS_PUBLIC_ORIGIN=\"https://env.example.test\"\n");
        foreach (var bad in new string?[] { null, "", "  ", "http://nimbus.example.test", "not a url" })
        {
            var r = WebOrigin.Resolve(bad, d.Path, 8787);
            Assert.Equal("https://env.example.test/", r.Origin.ToString()); Assert.Equal(WebOrigin.Source.EnvFile, r.From);
        }
    }

    [Fact]
    public void FallsBackToLoopbackWithBannerFlag()
    {
        using var d = new TempDir("SOMETHING=1\n");
        var r = WebOrigin.Resolve(null, d.Path, 8787);
        Assert.Equal("http://127.0.0.1:8787/", r.Origin.ToString()); Assert.True(r.IsFallback);
        Assert.True(WebOrigin.Resolve(null, null, 8787).IsFallback);
        Assert.True(WebOrigin.Resolve(null, Path.Combine(d.Path, "missing"), 8787).IsFallback);
    }

    [Fact]
    public void EnvParsingReadsOnlyThePublicOriginKey()
    {
        using var d = new TempDir("ADMIN_SECRET=hunter2\n# NIMBUS_PUBLIC_ORIGIN=https://commented.example.test\nOTHER_NIMBUS_PUBLIC_ORIGIN=https://wrong.example.test\nexport NIMBUS_PUBLIC_ORIGIN='https://nimbus.example.test'  \nLAST=2\n");
        Assert.Equal("https://nimbus.example.test", WebOrigin.ReadEnvOrigin(Path.Combine(d.Path, ".env")));
        // A line for any other key never yields a value, even if it looks like an origin.
        Assert.Null(WebOrigin.ParseEnvLine("ADMIN_SECRET=https://x.example.test", WebOrigin.EnvKey));
        Assert.Null(WebOrigin.ParseEnvLine("# NIMBUS_PUBLIC_ORIGIN=https://x.example.test", WebOrigin.EnvKey));
        Assert.Equal("https://x.example.test", WebOrigin.ParseEnvLine("NIMBUS_PUBLIC_ORIGIN=https://x.example.test # note", WebOrigin.EnvKey));
    }

    [Theory]
    [InlineData("https://nimbus.example.test", "https://nimbus.example.test/")]
    [InlineData("https://nimbus.example.test:8443/some/path?x=1", "https://nimbus.example.test:8443/")]
    [InlineData("http://127.0.0.1:9000", "http://127.0.0.1:9000/")]
    [InlineData("http://localhost:8787/", "http://localhost:8787/")]
    public void AcceptedOriginsAreReducedToSchemeHostPort(string input, string expected)
    {
        Assert.True(WebOrigin.TryNormalize(input, out var o)); Assert.Equal(expected, o.ToString());
    }

    [Theory]
    [InlineData("http://nimbus.example.test")] [InlineData("ftp://nimbus.example.test")] [InlineData("https://user:pw@nimbus.example.test")] [InlineData("nimbus.example.test")] [InlineData("")] [InlineData(null)]
    public void NonHttpsRemoteOriginsAreRejected(string? input) => Assert.False(WebOrigin.TryNormalize(input, out _));
}

public class LiveEventTests
{
    private static LiveEventInterpreter Make() => new(id => id == "3" ? "Claude Opus" : null);
    private static string Msg(int id, string author, string kind, string body, string thread = "bot:3") =>
        System.Text.Json.JsonSerializer.Serialize(new { id, thread, author, kind, body });

    [Fact]
    public void ParsesSseFramesAndIgnoresComments()
    {
        var p = new SseParser(); var got = new List<SseEvent>();
        foreach (var line in new[] { "retry: 3000", "", ": ping", "", "event: message", "data: {\"a\":1}", "", "data: x", "data: y", "" })
            if (p.Feed(line) is { } e) got.Add(e);
        Assert.Equal(2, got.Count);
        Assert.Equal(new SseEvent("message", "{\"a\":1}"), got[0]); Assert.Equal("x\ny", got[1].Data);
    }

    [Fact]
    public void ApprovalMessageBecomesAnApprovalToastForTheThread()
    {
        var t = Make().Interpret(new SseEvent("message", Msg(10, "3", "approval", "{\"tool\":\"Bash\",\"approvalId\":5}")));
        Assert.NotNull(t); Assert.Equal(ToastKind.Approval, t!.Kind); Assert.Equal("Claude Opus needs approval", t.Title); Assert.Equal("bot:3", t.Thread); Assert.Contains("Bash", t.Body);
    }

    [Fact] public void ApprovalFromTheUserIsIgnored() => Assert.Null(Make().Interpret(new SseEvent("message", Msg(1, "user", "approval", "{}"))));

    [Fact]
    public void FailedRunUsesTheServersOwnTextVerbatim()
    {
        const string text = "Claude Opus: usage limit reached (resets 2:10 AM)";
        var t = Make().Interpret(new SseEvent("message", Msg(11, "system", "error", text)));
        Assert.Equal(ToastKind.RunProblem, t!.Kind); Assert.Equal(text, t.Body); Assert.Contains("run failed", t.Title);
    }

    [Fact]
    public void PausedRunIsLabelledPausedWithVerbatimBody()
    {
        const string text = "Task paused. Claude Opus: usage limit reached (resets 2:10 AM)";
        var t = Make().Interpret(new SseEvent("message", Msg(12, "system", "error", text)));
        Assert.Contains("run paused", t!.Title); Assert.Equal(text, t.Body);
    }

    [Fact] public void OrdinaryChatMessagesDoNotToast() => Assert.Null(Make().Interpret(new SseEvent("message", Msg(13, "3", "text", "hello"))));
    [Fact] public void UnrelatedEventsAndGarbageDoNotToast() { Assert.Null(Make().Interpret(new SseEvent("bot_status", "{}"))); Assert.Null(Make().Interpret(new SseEvent("message", "{broken"))); }

    [Fact]
    public void HumanQuestionToastsOnceWhilePending()
    {
        var m = Make(); var json = "{\"id\":7,\"status\":\"pending\",\"audience\":\"human\",\"thread\":\"bot:3\",\"questions\":[{\"question\":\"Which branch?\"}]}";
        var t = m.Interpret(new SseEvent("question.changed", json));
        Assert.Equal(ToastKind.Question, t!.Kind); Assert.Equal("bot:3", t.Thread); Assert.Equal("Which branch?", t.Body);
        Assert.Null(m.Interpret(new SseEvent("question.changed", json)));
    }

    [Fact]
    public void CoordinatorQuestionsAndAnsweredQuestionsDoNotToast()
    {
        var m = Make();
        Assert.Null(m.Interpret(new SseEvent("question.changed", "{\"id\":1,\"status\":\"pending\",\"audience\":\"coordinator\"}")));
        Assert.Null(m.Interpret(new SseEvent("question.changed", "{\"id\":2,\"status\":\"answered\",\"audience\":\"human\"}")));
    }

    [Fact]
    public void OriginThreadIsUsedWhenThereIsNoCoordinatorThread()
    {
        var t = Make().Interpret(new SseEvent("question.changed", "{\"id\":9,\"status\":\"pending\",\"audience\":\"human\",\"originThread\":\"bot:3\"}"));
        Assert.Equal("bot:3", t!.Thread); Assert.Equal("Open Nimbus to answer.", t.Body);
    }
}

public class MiscTests
{
    [Fact]
    public void ServerRootLocatorPrefersTheConfiguredFolderThenWalksUp()
    {
        using var r = new TempRoot(); var nested = Path.Combine(r.Path, "desktop", "dist", "Nimbus"); Directory.CreateDirectory(nested);
        Assert.Equal(r.Layout.Root, ServerRootLocator.Find(r.Path, nested));
        Assert.Equal(r.Layout.Root, ServerRootLocator.Find(@"Z:\does\not\exist", nested));
    }

    [Fact]
    public void SettingsRoundTripAndSurviveCorruption()
    {
        using var r = new TempRoot(); var store = new SettingsStore(Path.Combine(r.Path, "s", "settings.json"));
        Assert.True(store.Load().CloseToTray);
        store.Save(new AppSettings { ServerRoot = r.Path, Notifications = false, Width = 900 });
        var back = store.Load(); Assert.Equal(r.Path, back.ServerRoot); Assert.False(back.Notifications); Assert.Equal(900, back.Width);
        File.WriteAllText(store.Path_, "{ corrupt"); Assert.True(store.Load().Notifications);
    }

    [Theory]
    [InlineData("\"\\Nimbus\",\"12/4/2026 10:42:29 PM\",\"Running\"\r\n", true)]
    [InlineData("\"\\Nimbus\",\"N/A\",\"Disabled\"", false)]
    public void ParsesTheScheduledTaskStatusColumn(string csv, bool enabled)
    {
        var t = LegacyStartup.ParseQuery(csv);
        Assert.Equal("Nimbus", t!.Name); Assert.Equal(enabled, t.Enabled);
    }
    [Fact] public void ScheduledTaskParseRejectsGarbage() => Assert.Null(LegacyStartup.ParseQuery("ERROR: The system cannot find the file specified."));

    [Fact] public void RunKeyCommandCarriesTheBackgroundFlag() => Assert.Equal("\"C:\\Apps\\Nimbus.exe\" --background", StartupRegistration.CommandFor(@"C:\Apps\Nimbus.exe"));

    [Fact]
    public async Task HttpHealthProbeReadsARealLoopbackResponderButNeverTheRealNimbus()
    {
        var l = new System.Net.HttpListener(); var port = FreePort(); l.Prefixes.Add($"http://127.0.0.1:{port}/"); l.Start();
        var serve = Task.Run(async () => { var c = await l.GetContextAsync(); var b = System.Text.Encoding.UTF8.GetBytes("{\"ok\":true,\"version\":\"9.9\",\"pid\":1}"); c.Response.ContentType = "application/json"; await c.Response.OutputStream.WriteAsync(b); c.Response.Close(); });
        var h = await new HttpHealthProbe(new Uri($"http://127.0.0.1:{port}/")).ProbeAsync(default); await serve; l.Stop();
        Assert.Equal("9.9", h!.Version);
        Assert.Null(await new HttpHealthProbe(new Uri($"http://127.0.0.1:{port}/")).ProbeAsync(default)); // listener now closed
    }

    private static int FreePort() { var t = new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback, 0); t.Start(); var p = ((System.Net.IPEndPoint)t.LocalEndpoint).Port; t.Stop(); return p; }
}

public class WebOriginSettingsTests
{
    [Fact]
    public void SettingsFileUsesTheWebOriginKey()
    {
        var path = Path.Combine(Path.GetTempPath(), "nimbus-settings-" + Guid.NewGuid().ToString("N"), "settings.json");
        try
        {
            var store = new SettingsStore(path);
            store.Save(new AppSettings { WebOrigin = "https://nimbus.example.test" });
            Assert.Contains("\"webOrigin\": \"https://nimbus.example.test\"", File.ReadAllText(path));
            Assert.Equal("https://nimbus.example.test", store.Load().WebOrigin);
        }
        finally { try { Directory.Delete(Path.GetDirectoryName(path)!, true); } catch (IOException) { } }
    }
}

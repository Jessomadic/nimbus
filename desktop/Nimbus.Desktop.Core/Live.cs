using System.Text;
using System.Text.Json;

namespace Nimbus.Desktop.Core;

public sealed record SseEvent(string Name, string Data);

/// <summary>Incremental text/event-stream parser (event:, data:, blank line dispatch, ": comment" ignored).</summary>
public sealed class SseParser
{
    private string _event = "message";
    private readonly StringBuilder _data = new();
    private bool _hasData;

    public SseEvent? Feed(string line)
    {
        if (line.Length == 0)
        {
            if (!_hasData) { _event = "message"; return null; }
            var ev = new SseEvent(_event, _data.ToString());
            _event = "message"; _data.Clear(); _hasData = false;
            return ev;
        }
        if (line[0] == ':') return null;
        var i = line.IndexOf(':');
        var field = i < 0 ? line : line[..i];
        var value = i < 0 ? "" : line[(i + 1)..];
        if (value.StartsWith(' ')) value = value[1..];
        if (field == "event") _event = value;
        else if (field == "data") { if (_hasData) _data.Append('\n'); _data.Append(value); _hasData = true; }
        return null;
    }
}

public enum ToastKind { Approval, Question, RunProblem, ServerStopped, Test }

/// <summary>A toast the desktop app should raise. Body is the server's own text where one exists.</summary>
public sealed record ToastRequest(ToastKind Kind, string Title, string Body, string? Thread, string Key);

/// <summary>Turns the server's live events into toast requests, using the same events public/app.js listens to.</summary>
public sealed class LiveEventInterpreter
{
    private readonly Func<string, string?> _botName;
    private readonly HashSet<string> _seenQuestions = new();
    public LiveEventInterpreter(Func<string, string?> botName) { _botName = botName; }

    private string BotLabel(string? thread)
    {
        if (thread is not null && thread.StartsWith("bot:")) { var n = _botName(thread[4..]); if (!string.IsNullOrWhiteSpace(n)) return n!; }
        return "Nimbus";
    }

    public ToastRequest? Interpret(SseEvent ev)
    {
        try
        {
            using var doc = JsonDocument.Parse(ev.Data);
            var o = doc.RootElement;
            if (o.ValueKind != JsonValueKind.Object) return null;
            switch (ev.Name)
            {
                case "message": return FromMessage(o);
                case "question.changed": return FromQuestion(o);
                default: return null;
            }
        }
        catch (JsonException) { return null; }
    }

    private ToastRequest? FromMessage(JsonElement m)
    {
        var kind = Str(m, "kind"); var author = Str(m, "author"); var thread = Str(m, "thread"); var body = Str(m, "body") ?? "";
        var id = m.TryGetProperty("id", out var idEl) ? idEl.ToString() : body.GetHashCode().ToString();
        if (kind == "approval" && author != "user")
        {
            var tool = "";
            try { using var b = JsonDocument.Parse(body); tool = Str(b.RootElement, "tool") ?? ""; } catch (JsonException) { }
            return new ToastRequest(ToastKind.Approval, $"{BotLabel(thread)} needs approval", tool.Length > 0 ? $"Waiting to use: {tool}" : "An action is waiting for your approval.", thread, "approval-" + id);
        }
        if (kind == "error" && author == "system" && body.Length > 0)
        {
            var paused = body.StartsWith("Task paused.", StringComparison.Ordinal);
            return new ToastRequest(ToastKind.RunProblem, $"{BotLabel(thread)}: {(paused ? "run paused" : "run failed")}", body, thread, "run-" + id);
        }
        return null;
    }

    private ToastRequest? FromQuestion(JsonElement v)
    {
        var id = v.TryGetProperty("id", out var idEl) ? idEl.ToString() : null;
        if (id is null) return null;
        var status = Str(v, "status"); var audience = Str(v, "audience");
        if (status != "pending" || audience != "human") { _seenQuestions.Remove(id); return null; }
        if (!_seenQuestions.Add(id)) return null;
        var thread = Str(v, "thread") ?? Str(v, "originThread");
        var text = "";
        if (v.TryGetProperty("questions", out var qs) && qs.ValueKind == JsonValueKind.Array && qs.GetArrayLength() > 0)
        {
            var q = qs[0];
            if (q.ValueKind == JsonValueKind.String) text = q.GetString() ?? "";
            else if (q.ValueKind == JsonValueKind.Object) text = Str(q, "question") ?? Str(q, "prompt") ?? Str(q, "text") ?? Str(q, "header") ?? "";
        }
        return new ToastRequest(ToastKind.Question, $"{BotLabel(thread)} has a question for you", text.Length > 0 ? text : "Open Nimbus to answer.", thread, "question-" + id);
    }

    private static string? Str(JsonElement e, string n) => e.ValueKind == JsonValueKind.Object && e.TryGetProperty(n, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
}

/// <summary>
/// Subscribes to GET /api/events with the local admin token (adminAuth accepts it from loopback),
/// so the native app needs no browser session. Reconnects with backoff.
/// </summary>
public sealed class LiveEventClient
{
    private readonly Uri _origin;
    private readonly ServerLayout _layout;
    private readonly HttpClient _http = new() { Timeout = Timeout.InfiniteTimeSpan };
    public LiveEventClient(Uri origin, ServerLayout layout) { _origin = origin; _layout = layout; }

    public event Action<SseEvent>? EventReceived;
    public event Action<bool>? ConnectionChanged;
    public string? LastError { get; private set; }

    private string? Token()
    {
        try { return File.Exists(_layout.AdminToken) ? File.ReadAllText(_layout.AdminToken).Trim() : null; }
        catch (IOException) { return null; }
    }

    /// <summary>GET a JSON path with the admin header (used for bot names). Null on any failure.</summary>
    public async Task<string?> GetAsync(string path, CancellationToken ct)
    {
        var token = Token(); if (token is null) return null;
        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Get, new Uri(_origin, path));
            req.Headers.Add("x-nimbus-admin", token);
            using var res = await _http.SendAsync(req, ct).ConfigureAwait(false);
            return res.IsSuccessStatusCode ? await res.Content.ReadAsStringAsync(ct).ConfigureAwait(false) : null;
        }
        catch (HttpRequestException) { return null; }
    }

    public async Task RunAsync(CancellationToken ct)
    {
        var delay = TimeSpan.FromSeconds(2);
        while (!ct.IsCancellationRequested)
        {
            try
            {
                var token = Token();
                if (token is null) { LastError = "data\\admin.token is not readable yet"; }
                else
                {
                    using var req = new HttpRequestMessage(HttpMethod.Get, new Uri(_origin, "/api/events"));
                    req.Headers.Add("x-nimbus-admin", token);
                    req.Headers.Accept.ParseAdd("text/event-stream");
                    using var res = await _http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct).ConfigureAwait(false);
                    if (!res.IsSuccessStatusCode) LastError = "events HTTP " + (int)res.StatusCode;
                    else
                    {
                        LastError = null; delay = TimeSpan.FromSeconds(2);
                        ConnectionChanged?.Invoke(true);
                        using var stream = await res.Content.ReadAsStreamAsync(ct).ConfigureAwait(false);
                        using var reader = new StreamReader(stream, Encoding.UTF8);
                        var parser = new SseParser();
                        string? line;
                        while ((line = await reader.ReadLineAsync(ct).ConfigureAwait(false)) is not null)
                        {
                            var ev = parser.Feed(line);
                            if (ev is not null) { try { EventReceived?.Invoke(ev); } catch (Exception) { /* a toast failure must not drop the stream */ } }
                        }
                    }
                }
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { break; }
            catch (Exception e) when (e is HttpRequestException or IOException) { LastError = e.Message; }
            ConnectionChanged?.Invoke(false);
            try { await Task.Delay(delay, ct).ConfigureAwait(false); } catch (OperationCanceledException) { break; }
            if (delay < TimeSpan.FromSeconds(30)) delay += delay;
        }
    }
}

public sealed class BotDirectory
{
    private readonly Dictionary<string, string> _names = new();
    public string? Name(string id) => _names.TryGetValue(id, out var n) ? n : null;
    public void Load(string? stateJson)
    {
        if (string.IsNullOrEmpty(stateJson)) return;
        try
        {
            using var doc = JsonDocument.Parse(stateJson);
            if (!doc.RootElement.TryGetProperty("bots", out var bots) || bots.ValueKind != JsonValueKind.Array) return;
            foreach (var b in bots.EnumerateArray())
                if (b.TryGetProperty("id", out var id) && b.TryGetProperty("name", out var n) && n.ValueKind == JsonValueKind.String)
                    _names[id.ToString()] = n.GetString()!;
        }
        catch (JsonException) { }
    }
}

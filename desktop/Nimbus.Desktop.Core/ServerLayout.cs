namespace Nimbus.Desktop.Core;

/// <summary>Well-known paths inside a Nimbus checkout (the folder containing server.js).</summary>
public sealed class ServerLayout
{
    public ServerLayout(string root) { Root = Path.GetFullPath(root); }
    public string Root { get; }
    public string DataDir => Path.Combine(Root, "data");
    public string StopRequest => Path.Combine(DataDir, "stop.request");
    public string SupervisorLock => Path.Combine(DataDir, "supervisor.lock");
    public string StderrLog => Path.Combine(DataDir, "server.stderr.log");
    public string StdoutLog => Path.Combine(DataDir, "server.stdout.log");
    public string AdminToken => Path.Combine(DataDir, "admin.token");
    public string StartScript => Path.Combine(Root, "Start-Nimbus.ps1");
    public string StopScript => Path.Combine(Root, "Stop-Nimbus.ps1");
    public string SupervisorScript => Path.Combine(Root, "scripts", "supervisor.mjs");
    public bool LooksValid => File.Exists(Path.Combine(Root, "server.js"));

    public bool StopRequested => File.Exists(StopRequest);

    public void ClearStopRequest()
    {
        try { File.Delete(StopRequest); } catch (IOException) { } catch (UnauthorizedAccessException) { }
    }

    /// <summary>Last non-empty lines of server.stderr.log (empty if missing).</summary>
    public string TailStderr(int lines = 12)
    {
        try
        {
            if (!File.Exists(StderrLog)) return "";
            using var fs = new FileStream(StderrLog, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            var take = (int)Math.Min(fs.Length, 16 * 1024);
            fs.Seek(-take, SeekOrigin.End);
            var buf = new byte[take];
            var n = fs.Read(buf, 0, take);
            var text = System.Text.Encoding.UTF8.GetString(buf, 0, n);
            var all = text.Split('\n').Select(l => l.TrimEnd('\r')).Where(l => l.Length > 0).ToArray();
            return string.Join(Environment.NewLine, all.Skip(Math.Max(0, all.Length - lines)));
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return ""; }
    }
}

public static class ServerRootLocator
{
    public const string DefaultRoot = @"F:\Nimbus";

    /// <summary>
    /// Picks the Nimbus checkout: the configured path, then any parent of the app folder containing
    /// server.js, then the default F:\Nimbus. Returns null if none contains server.js.
    /// </summary>
    public static string? Find(string? configured, string appBaseDir)
    {
        if (!string.IsNullOrWhiteSpace(configured) && File.Exists(Path.Combine(configured, "server.js"))) return Path.GetFullPath(configured);
        try
        {
            for (var dir = new DirectoryInfo(appBaseDir); dir != null; dir = dir.Parent)
                if (File.Exists(Path.Combine(dir.FullName, "server.js"))) return dir.FullName;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
        return File.Exists(Path.Combine(DefaultRoot, "server.js")) ? DefaultRoot : null;
    }
}

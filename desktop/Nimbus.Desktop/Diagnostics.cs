using Nimbus.Desktop.Core;

namespace Nimbus.Desktop;

/// <summary>Small append-only log in %LOCALAPPDATA%\Nimbus\Desktop\desktop.log (a WinExe has no console).</summary>
internal static class Diag
{
    private static readonly object Gate = new();
    public static string LogPath => Path.Combine(SettingsStore.DefaultDirectory, "desktop.log");

    public static void Log(string message)
    {
        try
        {
            lock (Gate)
            {
                Directory.CreateDirectory(SettingsStore.DefaultDirectory);
                var f = new FileInfo(LogPath);
                if (f.Exists && f.Length > 512 * 1024) File.Move(LogPath, LogPath + ".old", true);
                File.AppendAllText(LogPath, $"{DateTime.Now:yyyy-MM-dd HH:mm:ss.fff} {message}{Environment.NewLine}");
            }
        }
        catch (Exception) { }
    }
}

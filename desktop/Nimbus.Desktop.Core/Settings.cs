using System.Text.Json;

namespace Nimbus.Desktop.Core;

public sealed class AppSettings
{
    public string? ServerRoot { get; set; }
    /// <summary>Public https origin of Nimbus for the web UI (passkey sign-in); empty means read it from the server's .env.</summary>
    [System.Text.Json.Serialization.JsonPropertyName("webOrigin")]
    public string? WebOrigin { get; set; }
    public bool CloseToTray { get; set; } = true;
    public bool Notifications { get; set; } = true;
    public bool TrayHintShown { get; set; }
    public int? X { get; set; }
    public int? Y { get; set; }
    public int? Width { get; set; }
    public int? Height { get; set; }
    public bool Maximized { get; set; }
}

public sealed class SettingsStore
{
    private static readonly JsonSerializerOptions Options = new() { WriteIndented = true };
    public SettingsStore(string path) { Path_ = path; }
    public string Path_ { get; }

    public static string DefaultDirectory => System.IO.Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Nimbus", "Desktop");
    public static string DefaultPath => System.IO.Path.Combine(DefaultDirectory, "settings.json");

    public AppSettings Load()
    {
        try
        {
            if (File.Exists(Path_)) return JsonSerializer.Deserialize<AppSettings>(File.ReadAllText(Path_)) ?? new AppSettings();
        }
        catch (Exception e) when (e is IOException or JsonException or UnauthorizedAccessException) { }
        return new AppSettings();
    }

    public void Save(AppSettings s)
    {
        try
        {
            Directory.CreateDirectory(System.IO.Path.GetDirectoryName(Path_)!);
            var tmp = Path_ + ".tmp";
            File.WriteAllText(tmp, JsonSerializer.Serialize(s, Options));
            File.Move(tmp, Path_, true);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
    }
}

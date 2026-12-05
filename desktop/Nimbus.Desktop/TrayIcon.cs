using System.Runtime.InteropServices;
using static Nimbus.Desktop.NativeMethods;

namespace Nimbus.Desktop;

internal sealed record TrayItem(int Id, string Text, bool Enabled = true, bool Checked = false, bool Separator = false)
{
    public static TrayItem Sep() => new(0, "", Separator: true);
}

/// <summary>Notification-area icon built on Shell_NotifyIcon with a hidden window to receive its messages.</summary>
internal sealed class TrayIcon : IDisposable
{
    private const uint TrayMsg = WM_APP + 1;
    private const string ClassName = "NimbusDesktopTrayWindow";
    private readonly WndProc _proc; // kept alive for the lifetime of the window class
    private readonly uint _taskbarCreated;
    private IntPtr _hwnd, _icon;
    private bool _added;
    private string _tip = "Nimbus";

    public TrayIcon(string iconPath)
    {
        _proc = WindowProc;
        _taskbarCreated = RegisterWindowMessageW("TaskbarCreated");
        _icon = LoadImageW(IntPtr.Zero, iconPath, IMAGE_ICON, 16, 16, LR_LOADFROMFILE);
        try { SetPreferredAppMode(1); FlushMenuThemes(); } catch (Exception) { /* menu theming is cosmetic */ }
    }

    public Func<IReadOnlyList<TrayItem>>? MenuProvider { get; set; }
    public event Action? Activate;
    public event Action<int>? CommandSelected;
    /// <summary>Result of the last NIM_ADD, for diagnostics.</summary>
    public string LastResult { get; private set; } = "not created";

    public bool Create()
    {
        var wc = new WNDCLASSEX
        {
            cbSize = (uint)Marshal.SizeOf<WNDCLASSEX>(),
            lpfnWndProc = Marshal.GetFunctionPointerForDelegate(_proc),
            hInstance = GetModuleHandleW(null),
            lpszClassName = ClassName,
        };
        RegisterClassExW(ref wc); // returns 0 if already registered; creation below still works
        _hwnd = CreateWindowExW(0, ClassName, "Nimbus tray", 0, 0, 0, 0, 0, IntPtr.Zero, IntPtr.Zero, wc.hInstance, IntPtr.Zero);
        if (_hwnd == IntPtr.Zero) { LastResult = "CreateWindowEx failed, error " + Marshal.GetLastWin32Error(); return false; }
        return AddIcon();
    }

    private bool AddIcon()
    {
        var d = Data(NIF_MESSAGE | NIF_ICON | NIF_TIP);
        _added = Shell_NotifyIconW(NIM_ADD, ref d);
        LastResult = _added ? "Shell_NotifyIcon(NIM_ADD) returned TRUE" : "Shell_NotifyIcon(NIM_ADD) returned FALSE, error " + Marshal.GetLastWin32Error();
        return _added;
    }

    private NOTIFYICONDATA Data(uint flags) => new()
    {
        cbSize = (uint)Marshal.SizeOf<NOTIFYICONDATA>(), hWnd = _hwnd, uID = 1, uFlags = flags,
        uCallbackMessage = TrayMsg, hIcon = _icon, szTip = _tip, szInfo = "", szInfoTitle = "",
    };

    public void SetTooltip(string tip)
    {
        _tip = tip.Length > 120 ? tip[..119] + "…" : tip;
        if (!_added) return;
        var d = Data(NIF_TIP);
        Shell_NotifyIconW(NIM_MODIFY, ref d);
    }

    private IntPtr WindowProc(IntPtr h, uint msg, IntPtr w, IntPtr l)
    {
        if (msg == TrayMsg)
        {
            var ev = (int)((long)l & 0xFFFF);
            if (ev == WM_LBUTTONUP) Activate?.Invoke();
            else if (ev == WM_RBUTTONUP || ev == WM_CONTEXTMENU) ShowMenu();
            return IntPtr.Zero;
        }
        if (_taskbarCreated != 0 && msg == _taskbarCreated) { AddIcon(); return IntPtr.Zero; }
        return DefWindowProcW(h, msg, w, l);
    }

    private void ShowMenu()
    {
        var items = MenuProvider?.Invoke(); if (items is null) return;
        var menu = CreatePopupMenu();
        try
        {
            foreach (var it in items)
            {
                if (it.Separator) { AppendMenuW(menu, MF_SEPARATOR, UIntPtr.Zero, null); continue; }
                var flags = MF_STRING | (it.Enabled ? 0u : MF_GRAYED) | (it.Checked ? MF_CHECKED : 0u);
                AppendMenuW(menu, flags, (UIntPtr)(uint)it.Id, it.Text);
            }
            GetCursorPos(out var pt);
            SetForegroundWindow(_hwnd); // required so the menu dismisses when focus moves away
            var cmd = TrackPopupMenuEx(menu, TPM_RETURNCMD | TPM_RIGHTBUTTON | TPM_BOTTOMALIGN, pt.X, pt.Y, _hwnd, IntPtr.Zero);
            PostMessageW(_hwnd, WM_NULL, IntPtr.Zero, IntPtr.Zero);
            if (cmd != 0) CommandSelected?.Invoke((int)cmd);
        }
        finally { DestroyMenu(menu); }
    }

    public void Dispose()
    {
        if (_added) { var d = Data(0); Shell_NotifyIconW(NIM_DELETE, ref d); _added = false; }
        if (_hwnd != IntPtr.Zero) { DestroyWindow(_hwnd); _hwnd = IntPtr.Zero; }
    }
}

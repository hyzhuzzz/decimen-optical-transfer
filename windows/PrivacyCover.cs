using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;

internal static class Program
{
    [STAThread]
    private static void Main(string[] arguments)
    {
        NativeWindowPlacement.UsePhysicalPixels();
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new CoverApplication(Array.IndexOf(arguments, "--zh") >= 0));
    }
}

internal sealed class CoverApplication : ApplicationContext
{
    private readonly Form picker;
    private readonly ListBox windows;
    private readonly Button confirm;
    private readonly Timer timer;
    private readonly bool chinese;
    private Task<string> command;
    private TargetWindow target;
    private CoverForm cover;
    private bool requested;
    private bool exiting;
    private string lastReport;

    internal CoverApplication(bool chinese)
    {
        this.chinese = chinese;
        picker = new Form {
            Text = Text("选择 Decimen 遮挡目标", "Choose Decimen cover target"),
            ClientSize = new Size(400, 254),
            FormBorderStyle = FormBorderStyle.FixedDialog,
            MaximizeBox = false,
            MinimizeBox = false,
            StartPosition = FormStartPosition.CenterScreen,
            TopMost = true,
        };
        var label = new Label {
            Text = Text("选择刚才在浏览器里共享的窗口。", "Choose the window you shared in the browser."),
            AutoSize = true,
            Location = new Point(16, 16),
        };
        windows = new ListBox {
            Bounds = new Rectangle(16, 44, 368, 151),
            IntegralHeight = false,
        };
        var refresh = new Button {
            Text = Text("刷新列表", "Refresh"),
            Bounds = new Rectangle(16, 208, 108, 30),
        };
        var cancel = new Button {
            Text = Text("取消", "Cancel"),
            Bounds = new Rectangle(174, 208, 96, 30),
        };
        confirm = new Button {
            Text = Text("覆盖窗口", "Cover window"),
            Bounds = new Rectangle(276, 208, 108, 30),
        };
        refresh.Click += delegate { RefreshWindows(); };
        cancel.Click += delegate { ExitThread(); };
        confirm.Click += delegate { SelectWindow(); };
        windows.SelectedIndexChanged += delegate { confirm.Enabled = windows.SelectedIndex >= 0; };
        picker.FormClosed += delegate { if (target == null) ExitThread(); };
        picker.AcceptButton = confirm;
        picker.CancelButton = cancel;
        picker.Controls.AddRange(new Control[] { label, windows, refresh, cancel, confirm });
        RefreshWindows();
        // The console reader may block on redirected Windows pipes, so the
        // window loop must keep serving paint and input on a separate thread.
        command = Task.Run(() => Console.ReadLine());
        timer = new Timer { Interval = 180 };
        timer.Tick += delegate { Tick(); };
        timer.Start();
        picker.Show();
        Report("choosing");
    }

    private string Text(string zh, string en) { return chinese ? zh : en; }

    private void RefreshWindows()
    {
        windows.Items.Clear();
        windows.Items.AddRange(NativeWindowPlacement.VisibleWindows().ToArray());
        confirm.Enabled = false;
    }

    private void SelectWindow()
    {
        var selected = windows.SelectedItem as TargetWindow;
        Rectangle bounds;
        if (selected == null || !selected.IsCurrent || !NativeWindowPlacement.TryVisibleBounds(selected.Handle, out bounds)) {
            RefreshWindows();
            return;
        }
        target = selected;
        requested = true;
        cover = new CoverForm(
            Text("Decimen · 隐私遮挡", "Decimen · Privacy cover"),
            Text("遮挡中", "Privacy cover"),
            Text("收起遮挡", "Hide cover"), bounds);
        cover.HideRequested += delegate { requested = false; UpdateCover(); };
        picker.Close();
        UpdateCover();
    }

    private void Tick()
    {
        if (command.IsCompleted) {
            if (command.IsFaulted || command.IsCanceled) { ExitThread(); return; }
            string action = command.Result;
            if (action == null) { ExitThread(); return; }
            if (action == "show") requested = true;
            if (action == "hide") requested = false;
            command = Task.Run(() => Console.ReadLine());
        }
        if (target != null) UpdateCover();
    }

    private void UpdateCover()
    {
        if (!target.IsCurrent) { ExitThread(); return; }
        if (!requested) {
            cover.Hide();
            Report("hidden");
            return;
        }
        Rectangle bounds;
        if (!NativeWindowPlacement.TryVisibleBounds(target.Handle, out bounds)) {
            cover.Hide();
            Report("paused");
            return;
        }
        if (!NativeWindowPlacement.PlaceAbove(cover.Handle, target.Handle, bounds)) {
            cover.Hide();
            Report("paused");
            return;
        }
        if (!cover.Visible) cover.Show();
        // Show can change the frame's Z order. Keep the cover beside the source
        // so unrelated foreground windows can continue to cover both.
        NativeWindowPlacement.PlaceAbove(cover.Handle, target.Handle, bounds);
        Report("shown");
    }

    private void Report(string state)
    {
        if (lastReport == state) return;
        lastReport = state;
        Console.Out.WriteLine(state);
        Console.Out.Flush();
    }

    protected override void ExitThreadCore()
    {
        if (exiting) return;
        exiting = true;
        timer.Stop();
        if (cover != null) cover.Dispose();
        if (!picker.IsDisposed) picker.Dispose();
        base.ExitThreadCore();
    }
}

internal sealed class CoverForm : Form
{
    internal event EventHandler HideRequested;

    internal CoverForm(string caption, string status, string hide, Rectangle bounds)
    {
        Text = caption;
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        StartPosition = FormStartPosition.Manual;
        Bounds = bounds;
        BackColor = Color.FromArgb(35, 39, 44);
        ForeColor = Color.WhiteSmoke;
        var label = new Label {
            Text = status,
            ForeColor = Color.FromArgb(181, 188, 197),
            TextAlign = ContentAlignment.MiddleCenter,
            Dock = DockStyle.Fill,
        };
        var hideButton = new Button {
            Text = hide, Dock = DockStyle.Bottom, Height = 34, FlatStyle = FlatStyle.Flat,
            ForeColor = Color.WhiteSmoke, BackColor = Color.FromArgb(52, 58, 65),
        };
        hideButton.Click += delegate { if (HideRequested != null) HideRequested(this, EventArgs.Empty); };
        Controls.Add(label);
        Controls.Add(hideButton);
    }

    protected override bool ShowWithoutActivation { get { return true; } }

    protected override CreateParams CreateParams
    {
        get {
            CreateParams parameters = base.CreateParams;
            parameters.ExStyle |= 0x08000000; // WS_EX_NOACTIVATE
            return parameters;
        }
    }
}

internal sealed class TargetWindow
{
    internal readonly IntPtr Handle;
    internal readonly string Title;
    private readonly uint process;

    internal TargetWindow(IntPtr handle, string title)
    {
        Handle = handle;
        Title = title;
        NativeWindowPlacement.GetWindowThreadProcessId(handle, out process);
    }

    internal bool IsCurrent
    {
        get {
            uint current;
            return process != 0 && NativeWindowPlacement.GetWindowThreadProcessId(Handle, out current) != 0 && current == process;
        }
    }

    public override string ToString() { return Title; }
}

internal static class NativeWindowPlacement
{
    [StructLayout(LayoutKind.Sequential)]
    private struct WinRect { public int Left, Top, Right, Bottom; }

    private delegate bool EnumCallback(IntPtr window, IntPtr arg);

    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumCallback callback, IntPtr arg);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr window, out WinRect rect);
    [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr window, uint command);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int w, int h, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder title, int count);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] private static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll")] internal static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")] private static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();
    [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")]
    private static extern int DwmRectangle(IntPtr window, int attribute, out WinRect rect, int size);
    [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")]
    private static extern int DwmInteger(IntPtr window, int attribute, out int value, int size);

    internal static void UsePhysicalPixels()
    {
        try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return; }
        catch (EntryPointNotFoundException) { }
        SetProcessDPIAware();
    }

    internal static List<TargetWindow> VisibleWindows()
    {
        var result = new List<TargetWindow>();
        uint own = (uint)Process.GetCurrentProcess().Id;
        EnumWindows(delegate(IntPtr window, IntPtr arg) {
            uint pid;
            Rectangle bounds;
            GetWindowThreadProcessId(window, out pid);
            if (pid == own || !TryVisibleBounds(window, out bounds)) return true;
            var title = new StringBuilder(512);
            if (GetWindowText(window, title, title.Capacity) > 0) result.Add(new TargetWindow(window, title.ToString()));
            return true;
        }, IntPtr.Zero);
        return result;
    }

    internal static bool TryVisibleBounds(IntPtr window, out Rectangle bounds)
    {
        bounds = Rectangle.Empty;
        if (!IsWindowVisible(window) || IsIconic(window)) return false;
        if ((GetWindowLong(window, -20) & 0x00000008) != 0) return false; // exclude always-on-top targets
        int cloaked;
        if (DwmInteger(window, 14, out cloaked, sizeof(int)) == 0 && cloaked != 0) return false;
        WinRect rect;
        if (DwmRectangle(window, 9, out rect, Marshal.SizeOf(typeof(WinRect))) != 0 && !GetWindowRect(window, out rect)) return false;
        bounds = Rectangle.FromLTRB(rect.Left, rect.Top, rect.Right, rect.Bottom);
        return bounds.Width >= 120 && bounds.Height >= 80;
    }

    internal static bool PlaceAbove(IntPtr cover, IntPtr target, Rectangle bounds)
    {
        IntPtr previous = GetWindow(target, 3); // GW_HWNDPREV
        uint flags = 0x0010 | 0x0200; // SWP_NOACTIVATE | SWP_NOOWNERZORDER
        if (previous == cover) flags |= 0x0004; // SWP_NOZORDER
        return SetWindowPos(cover, previous, bounds.X, bounds.Y, bounds.Width, bounds.Height, flags);
    }
}

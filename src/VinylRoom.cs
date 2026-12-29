// Vinyl Room - a listening room for your second monitor.
// Reads "now playing" from Windows' own media controls, serves the scene on localhost,
// and shows it in a chromeless Edge window, either behind the desktop icons or full screen.
// Written for the C# 5 compiler that ships with Windows, so build.ps1 needs no downloads.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Linq;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;
using Windows.Media.Control;
using Windows.Storage.Streams;

[assembly: AssemblyTitle("Vinyl Room")]
[assembly: AssemblyProduct("Vinyl Room")]
[assembly: AssemblyVersion("1.0.0.0")]

namespace VinylRoom
{
    static class Program
    {
        [STAThread]
        static int Main(string[] args)
        {
            Native.SetProcessDpiAwarenessContext(new IntPtr(-4));
            bool serveOnly = args.Contains("--serve");
            bool bake = args.Contains("--bake");
            bool first;
            using (var mutex = new Mutex(true, serveOnly ? "VinylRoom.Serve" : "VinylRoom.App", out first))
            {
                if (!first) return 0;
                string root = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "web");
                if (!File.Exists(Path.Combine(root, "index.html")))
                {
                    if (!serveOnly) MessageBox.Show("The \"web\" folder is missing. Keep it next to VinylRoom.exe.", "Vinyl Room");
                    return 1;
                }
                var settings = Settings.Load();
                var media = new MediaWatcher();
                media.Start();
                var server = new Server(root, media, settings, bake);
                if (!server.Start(serveOnly ? 47820 : 47813))
                {
                    if (!serveOnly) MessageBox.Show("Could not open a local port for the scene.", "Vinyl Room");
                    return 2;
                }
                if (serveOnly)
                {
                    Thread.Sleep(Timeout.Infinite);
                    return 0;
                }
                Application.EnableVisualStyles();
                Application.Run(new Tray(settings, media, server));
                server.Stop();
            }
            return 0;
        }
    }

    // ---------------------------------------------------------------- settings
    class Settings
    {
        public string Monitor = "";      // "" = first monitor that is not the main one
        public bool Behind = true;       // behind desktop icons, or a full-screen window
        public bool Lyrics = true;

        public static string Dir
        {
            get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "VinylRoom"); }
        }
        static string FilePath { get { return Path.Combine(Dir, "settings.json"); } }

        public static Settings Load()
        {
            try { return new JavaScriptSerializer().Deserialize<Settings>(File.ReadAllText(FilePath)) ?? new Settings(); }
            catch { return new Settings(); }
        }
        public void Save()
        {
            try { Directory.CreateDirectory(Dir); File.WriteAllText(FilePath, new JavaScriptSerializer().Serialize(this)); }
            catch { }
        }
        public Screen PickScreen()
        {
            var all = Screen.AllScreens;
            return all.FirstOrDefault(s => s.DeviceName == Monitor)
                ?? all.FirstOrDefault(s => !s.Primary)
                ?? Screen.PrimaryScreen;
        }
    }

    // Turns a Windows Runtime operation into a Task. (The stock helper needs the Windows SDK to compile against.)
    static class WinRt
    {
        public static Task<T> Run<T>(Windows.Foundation.IAsyncOperation<T> op)
        {
            var tcs = new TaskCompletionSource<T>();
            op.Completed = delegate(Windows.Foundation.IAsyncOperation<T> o, Windows.Foundation.AsyncStatus status)
            {
                try
                {
                    if (status == Windows.Foundation.AsyncStatus.Completed) tcs.TrySetResult(o.GetResults());
                    else tcs.TrySetException(o.ErrorCode ?? new OperationCanceledException());
                }
                catch (Exception ex) { tcs.TrySetException(ex); }
            };
            return tcs.Task;
        }
    }

    // ---------------------------------------------------------------- now playing
    class Track
    {
        public string Title = "", Artist = "", Album = "", App = "", Art = "";
        public bool Playing;
        public double Pos, Dur;
        public DateTime At = DateTime.UtcNow;
    }

    class MediaWatcher
    {
        volatile Track current = new Track();
        GlobalSystemMediaTransportControlsSession session;
        byte[] art = new byte[0];
        string artId = "", trackKey = "";
        DateTime trackSince = DateTime.UtcNow, artRead = DateTime.MinValue;

        public Track Current { get { return current; } }
        public byte[] Art(string id) { return id == artId ? art : null; }

        public void Start() { Task.Run((Func<Task>)Loop); }

        async Task Loop()
        {
            GlobalSystemMediaTransportControlsSessionManager mgr = null;
            while (true)
            {
                try
                {
                    if (mgr == null) mgr = await WinRt.Run(GlobalSystemMediaTransportControlsSessionManager.RequestAsync());
                    await Tick(mgr);
                }
                catch (Exception ex) { Debug.WriteLine(ex); mgr = null; }
                await Task.Delay(500);
            }
        }

        static bool IsPlaying(GlobalSystemMediaTransportControlsSession s)
        {
            var info = s.GetPlaybackInfo();
            return info != null && info.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing;
        }

        // Music apps win over a video in a browser tab, and playing wins over paused.
        static int Score(GlobalSystemMediaTransportControlsSession s)
        {
            string id = (s.SourceAppUserModelId ?? "").ToLowerInvariant();
            bool music = id.Contains("spotify") || id.Contains("music") || id.Contains("tidal") || id.Contains("deezer") || id.Contains("foobar");
            return (IsPlaying(s) ? 2 : 0) + (music ? 1 : 0);
        }

        async Task Tick(GlobalSystemMediaTransportControlsSessionManager mgr)
        {
            var pick = mgr.GetSessions().OrderByDescending(s => Score(s)).FirstOrDefault();
            session = pick;
            if (pick == null) { trackKey = ""; current = new Track(); return; }

            var props = await WinRt.Run(pick.TryGetMediaPropertiesAsync());
            var time = pick.GetTimelineProperties();
            var t = new Track();
            t.Title = props.Title ?? "";
            t.Artist = string.IsNullOrEmpty(props.Artist) ? (props.AlbumArtist ?? "") : props.Artist;
            t.Album = props.AlbumTitle ?? "";
            t.App = pick.SourceAppUserModelId ?? "";
            t.Playing = IsPlaying(pick);
            t.Dur = (time.EndTime - time.StartTime).TotalSeconds;
            t.Pos = (time.Position - time.StartTime).TotalSeconds;
            if (t.Playing && time.LastUpdatedTime.Year > 2000)
                t.Pos += Math.Max(0, (DateTimeOffset.UtcNow - time.LastUpdatedTime).TotalSeconds);
            if (t.Dur > 0) t.Pos = Math.Min(t.Pos, t.Dur);

            string key = t.App + "|" + t.Title + "|" + t.Artist + "|" + t.Album;
            if (key != trackKey) { trackKey = key; trackSince = DateTime.UtcNow; artRead = DateTime.MinValue; artId = ""; }

            // Covers often arrive a moment after the title, so keep looking for the first few seconds.
            double age = (DateTime.UtcNow - trackSince).TotalSeconds;
            bool look = artRead == DateTime.MinValue || (age < 6 && (DateTime.UtcNow - artRead).TotalSeconds > 1);
            if (look && props.Thumbnail != null)
            {
                artRead = DateTime.UtcNow;
                using (var ras = await WinRt.Run(props.Thumbnail.OpenReadAsync()))
                using (var reader = new DataReader(ras.GetInputStreamAt(0)))
                {
                    var bytes = new byte[await WinRt.Run(reader.LoadAsync((uint)ras.Size))];
                    reader.ReadBytes(bytes);
                    if (bytes.Length > 0) { art = bytes; artId = Hash(bytes); }
                }
            }
            t.Art = artId;
            t.At = DateTime.UtcNow;
            current = t;
        }

        static string Hash(byte[] b)
        {
            ulong h = 14695981039346656037UL;
            foreach (byte x in b) { h ^= x; h *= 1099511628211UL; }
            return h.ToString("x");
        }

        public async Task Command(string cmd)
        {
            var s = session;
            if (s == null) return;
            if (cmd == "toggle") await WinRt.Run(s.TryTogglePlayPauseAsync());
            else if (cmd == "next") await WinRt.Run(s.TrySkipNextAsync());
            else if (cmd == "prev") await WinRt.Run(s.TrySkipPreviousAsync());
        }
    }

    // ---------------------------------------------------------------- local web server
    class Server
    {
        readonly string root; readonly MediaWatcher media; readonly Settings settings; readonly bool bake;
        HttpListener http;
        public int Port;
        public volatile bool Covered;

        public Server(string root, MediaWatcher media, Settings settings, bool bake)
        {
            this.root = Path.GetFullPath(root + Path.DirectorySeparatorChar);
            this.media = media; this.settings = settings; this.bake = bake;
        }

        public bool Start(int port)
        {
            for (int i = 0; i < 6; i++)
            {
                try
                {
                    http = new HttpListener();
                    http.Prefixes.Add("http://localhost:" + (port + i) + "/");
                    http.Start();
                    Port = port + i;
                    new Thread(Accept) { IsBackground = true }.Start();
                    return true;
                }
                catch (HttpListenerException) { }
            }
            return false;
        }
        public void Stop() { try { http.Stop(); } catch { } }

        void Accept()
        {
            while (http.IsListening)
            {
                try { var c = http.GetContext(); ThreadPool.QueueUserWorkItem(delegate { Handle(c); }); }
                catch { if (!http.IsListening) return; }
            }
        }

        void Handle(HttpListenerContext c)
        {
            try
            {
                string path = c.Request.Url.AbsolutePath;
                c.Response.Headers["Cache-Control"] = "no-store";
                if (path == "/api/now") { Json(c, Now()); }
                else if (path == "/api/art")
                {
                    var b = media.Art(c.Request.QueryString["id"] ?? "");
                    if (b == null) c.Response.StatusCode = 404;
                    else Bytes(c, b, "application/octet-stream");
                }
                else if (path == "/api/cmd" && c.Request.HttpMethod == "POST" && c.Request.Headers["X-Vinyl-Room"] == "1")
                {
                    string what = c.Request.QueryString["do"] ?? "";
                    if (what == "lyrics") { settings.Lyrics = !settings.Lyrics; settings.Save(); }
                    else media.Command(what).Wait(2000);
                    c.Response.StatusCode = 204;
                }
                else if (bake && path.StartsWith("/bake/") && c.Request.HttpMethod == "POST")
                {
                    string name = path.Substring(6);
                    if (!new[] { "lamp.png", "glow.png", "window.png", "mask.png", "meta.json" }.Contains(name)) { c.Response.StatusCode = 400; }
                    else
                    {
                        Directory.CreateDirectory(Path.Combine(root, "assets"));
                        using (var f = File.Create(Path.Combine(root, "assets", name))) c.Request.InputStream.CopyTo(f);
                        c.Response.StatusCode = 204;
                    }
                }
                else Static(c, path);
            }
            catch (Exception ex) { Debug.WriteLine(ex); try { c.Response.StatusCode = 500; } catch { } }
            finally { try { c.Response.Close(); } catch { } }
        }

        object Now()
        {
            var t = media.Current;
            double pos = t.Pos + (t.Playing ? (DateTime.UtcNow - t.At).TotalSeconds : 0);
            return new
            {
                title = t.Title, artist = t.Artist, album = t.Album, app = t.App, art = t.Art,
                playing = t.Playing, pos = Math.Round(pos, 3), dur = Math.Round(t.Dur, 3),
                lyrics = settings.Lyrics, covered = Covered
            };
        }

        void Static(HttpListenerContext c, string path)
        {
            if (path == "/") path = "/index.html";
            string full = Path.GetFullPath(Path.Combine(root, Uri.UnescapeDataString(path.TrimStart('/')).Replace('/', Path.DirectorySeparatorChar)));
            if (!full.StartsWith(root, StringComparison.OrdinalIgnoreCase) || !File.Exists(full)) { c.Response.StatusCode = 404; return; }
            string ext = Path.GetExtension(full).ToLowerInvariant();
            string type = ext == ".html" ? "text/html; charset=utf-8" : ext == ".js" ? "text/javascript; charset=utf-8"
                : ext == ".png" ? "image/png" : ext == ".json" ? "application/json" : "application/octet-stream";
            Bytes(c, File.ReadAllBytes(full), type);
        }
        static void Json(HttpListenerContext c, object o)
        {
            Bytes(c, Encoding.UTF8.GetBytes(new JavaScriptSerializer().Serialize(o)), "application/json; charset=utf-8");
        }
        static void Bytes(HttpListenerContext c, byte[] b, string type)
        {
            c.Response.ContentType = type;
            c.Response.ContentLength64 = b.Length;
            c.Response.OutputStream.Write(b, 0, b.Length);
        }
    }

    // ---------------------------------------------------------------- tray icon + scene window
    class Tray : ApplicationContext
    {
        const string Title = "Vinyl Room";
        readonly Settings settings; readonly MediaWatcher media; readonly Server server;
        readonly NotifyIcon icon;
        readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
        Process browser; IntPtr hwnd; DateTime launched; bool placed; int relaunches;

        public Tray(Settings settings, MediaWatcher media, Server server)
        {
            this.settings = settings; this.media = media; this.server = server;
            icon = new NotifyIcon { Icon = DrawIcon(), Text = Title, Visible = true, ContextMenuStrip = new ContextMenuStrip() };
            icon.ContextMenuStrip.Opening += delegate(object s, System.ComponentModel.CancelEventArgs e) { BuildMenu(); e.Cancel = false; };
            BuildMenu();
            SystemEvents.DisplaySettingsChanged += OnDisplays;
            Launch();
            timer.Interval = 250;
            timer.Tick += delegate { Tick(); };
            timer.Start();
        }

        void OnDisplays(object s, EventArgs e) { placed = false; }

        void BuildMenu()
        {
            var m = icon.ContextMenuStrip.Items;
            m.Clear();
            var t = media.Current;
            m.Add(new ToolStripMenuItem(t.Title == "" ? "Nothing playing" : Short(t.Title + " - " + t.Artist)) { Enabled = false });
            m.Add("Play / pause", null, delegate { Run("toggle"); });
            m.Add("Next", null, delegate { Run("next"); });
            m.Add("Previous", null, delegate { Run("prev"); });
            m.Add(new ToolStripSeparator());
            m.Add(Check("Behind desktop icons", settings.Behind, delegate { settings.Behind = true; Restart(); }));
            m.Add(Check("Full-screen window", !settings.Behind, delegate { settings.Behind = false; Restart(); }));
            var screens = new ToolStripMenuItem("Monitor");
            var picked = settings.PickScreen();
            int n = 1;
            foreach (var s in Screen.AllScreens)
            {
                var scr = s;
                string label = "Monitor " + (n++) + "  (" + s.Bounds.Width + " x " + s.Bounds.Height + (s.Primary ? ", main)" : ")");
                screens.DropDownItems.Add(Check(label, s.DeviceName == picked.DeviceName, delegate { settings.Monitor = scr.DeviceName; Restart(); }));
            }
            m.Add(screens);
            m.Add(Check("Lyrics on the wall", settings.Lyrics, delegate { settings.Lyrics = !settings.Lyrics; settings.Save(); }));
            m.Add(Check("Start with Windows", Autostart, delegate { Autostart = !Autostart; }));
            m.Add(new ToolStripSeparator());
            m.Add("Quit", null, delegate { Quit(); });
        }
        static string Short(string s) { return (s.Length > 48 ? s.Substring(0, 47) + "..." : s).Replace("&", "&&"); }
        static ToolStripMenuItem Check(string text, bool on, EventHandler click) { return new ToolStripMenuItem(text, null, click) { Checked = on }; }
        void Run(string cmd) { Task.Run(() => media.Command(cmd)); }

        const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
        static bool Autostart
        {
            get { using (var k = Registry.CurrentUser.OpenSubKey(RunKey)) return k != null && k.GetValue("VinylRoom") != null; }
            set
            {
                using (var k = Registry.CurrentUser.CreateSubKey(RunKey))
                    if (value) k.SetValue("VinylRoom", "\"" + Application.ExecutablePath + "\""); else k.DeleteValue("VinylRoom", false);
            }
        }

        static string FindBrowser()
        {
            string x86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), x64 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            return new[] {
                Path.Combine(x86, @"Microsoft\Edge\Application\msedge.exe"), Path.Combine(x64, @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(x64, @"Google\Chrome\Application\chrome.exe"), Path.Combine(x86, @"Google\Chrome\Application\chrome.exe")
            }.FirstOrDefault(File.Exists);
        }

        void Launch()
        {
            string exe = FindBrowser();
            if (exe == null) { MessageBox.Show("Vinyl Room needs Microsoft Edge or Google Chrome.", Title); Quit(); return; }
            var b = settings.PickScreen().Bounds;
            hwnd = IntPtr.Zero; placed = false; launched = DateTime.UtcNow;
            browser = Process.Start(new ProcessStartInfo(exe,
                "--app=http://localhost:" + server.Port + "/ --user-data-dir=\"" + Path.Combine(Settings.Dir, "browser") + "\"" +
                " --window-position=" + b.X + "," + b.Y + " --window-size=" + b.Width + "," + b.Height + " --start-fullscreen" +
                " --no-first-run --no-default-browser-check --disable-extensions --disable-sync --hide-crash-restore-bubble" +
                " --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows" +
                " --disable-features=CalculateNativeWinOcclusion,Translate") { UseShellExecute = false });
        }

        void Tick()
        {
            if (hwnd == IntPtr.Zero)
            {
                hwnd = FindScene();
                if (hwnd == IntPtr.Zero)
                {
                    if ((DateTime.UtcNow - launched).TotalSeconds > 40) { icon.ShowBalloonTip(5000, Title, "The scene window did not open.", ToolTipIcon.Warning); launched = DateTime.MaxValue; }
                    return;
                }
            }
            if (!Native.IsWindow(hwnd))
            {
                // Closing the full-screen window means "I'm done". Behind the icons, it only vanishes when Explorer restarts.
                if (settings.Behind && relaunches++ < 5) Restart(); else Quit();
                return;
            }
            if (!placed) { Place(); placed = true; }
            server.Covered = IsCovered();
        }

        IntPtr FindScene()
        {
            IntPtr found = IntPtr.Zero;
            Native.EnumWindows(delegate(IntPtr h, IntPtr l)
            {
                if (Native.Class(h) == "Chrome_WidgetWin_1" && Native.Text(h) == Title && Native.IsWindowVisible(h)) { found = h; return false; }
                return true;
            }, IntPtr.Zero);
            return found;
        }

        void Place()
        {
            var b = settings.PickScreen().Bounds;
            if (!settings.Behind || !Desktop.Attach(hwnd, b))
                Native.SetWindowPos(hwnd, IntPtr.Zero, b.X, b.Y, b.Width, b.Height, 0x0004 | 0x0010 | 0x0020);
        }

        // True when a maximised or full-screen window hides the scene, so the page can stop drawing.
        bool IsCovered()
        {
            var area = settings.PickScreen().WorkingArea;
            bool covered = false;
            Native.EnumWindows(delegate(IntPtr h, IntPtr l)
            {
                if (h == hwnd) return false;               // everything after this is below the scene
                if (!Native.IsWindowVisible(h) || Native.IsIconic(h)) return true;
                string cls = Native.Class(h);
                if (cls == "Progman" || cls == "WorkerW" || cls == "Shell_TrayWnd") return true;
                if (((long)Native.GetWindowLongPtr(h, -20) & 0x20) != 0) return true;   // click-through overlays
                int cloaked; Native.DwmGetWindowAttribute(h, 14, out cloaked, 4);
                if (cloaked != 0) return true;
                Native.RECT r; Native.GetWindowRect(h, out r);
                if (r.L <= area.Left + 2 && r.T <= area.Top + 2 && r.R >= area.Right - 2 && r.B >= area.Bottom - 2) { covered = true; return false; }
                return true;
            }, IntPtr.Zero);
            return covered;
        }

        void CloseScene()
        {
            if (hwnd != IntPtr.Zero && Native.IsWindow(hwnd)) Native.PostMessage(hwnd, 0x0010, IntPtr.Zero, IntPtr.Zero);
            try { if (browser != null && !browser.WaitForExit(2500)) browser.Kill(); } catch { }
            hwnd = IntPtr.Zero;
            Desktop.Refresh();
        }
        void Restart() { settings.Save(); CloseScene(); Launch(); }
        void Quit()
        {
            timer.Stop();
            SystemEvents.DisplaySettingsChanged -= OnDisplays;
            CloseScene();
            icon.Visible = false;
            ExitThread();
        }

        static Icon DrawIcon()
        {
            using (var bmp = new Bitmap(32, 32))
            using (var g = Graphics.FromImage(bmp))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.FillEllipse(new SolidBrush(Color.FromArgb(24, 22, 22)), 1, 1, 30, 30);
                g.DrawEllipse(new Pen(Color.FromArgb(120, 112, 104), 1.4f), 1, 1, 29.5f, 29.5f);
                g.DrawEllipse(new Pen(Color.FromArgb(70, 66, 62), 1f), 5, 5, 22, 22);
                g.FillEllipse(new SolidBrush(Color.FromArgb(232, 146, 62)), 10, 10, 12, 12);
                g.FillEllipse(Brushes.Black, 14.5f, 14.5f, 3, 3);
                return Icon.FromHandle(bmp.GetHicon());
            }
        }
    }

    // ---------------------------------------------------------------- putting a window behind the desktop icons
    static class Desktop
    {
        public static bool Attach(IntPtr hwnd, Rectangle b)
        {
            IntPtr progman = Native.FindWindow("Progman", null), ignore;
            if (progman == IntPtr.Zero) return false;
            // Asks Explorer to split the wallpaper from the icon layer. Same message Task View uses.
            Native.SendMessageTimeout(progman, 0x052C, new IntPtr(0xD), new IntPtr(1), 0, 1000, out ignore);

            IntPtr icons = Native.FindWindowEx(progman, IntPtr.Zero, "SHELLDLL_DefView", null);
            IntPtr parent, after;
            if (icons != IntPtr.Zero)
            {
                // Windows 11 24H2 and later: icons and wallpaper are both children of Progman; sit between them.
                parent = progman; after = icons;
            }
            else
            {
                IntPtr layer = IntPtr.Zero;
                Native.EnumWindows(delegate(IntPtr h, IntPtr l)
                {
                    if (Native.FindWindowEx(h, IntPtr.Zero, "SHELLDLL_DefView", null) != IntPtr.Zero)
                        layer = Native.FindWindowEx(IntPtr.Zero, h, "WorkerW", null);
                    return true;
                }, IntPtr.Zero);
                if (layer == IntPtr.Zero) return false;
                parent = layer; after = IntPtr.Zero;
            }

            long style = (long)Native.GetWindowLongPtr(hwnd, -16);
            style = (style & ~(0x80000000L | 0x00C00000L | 0x00040000L | 0x00080000L | 0x00030000L)) | 0x40000000L;
            Native.SetWindowLongPtr(hwnd, -16, new IntPtr(style));
            if (Native.SetParent(hwnd, parent) == IntPtr.Zero) return false;
            var p = new Native.POINT { X = b.X, Y = b.Y };
            Native.ScreenToClient(parent, ref p);
            Native.SetWindowPos(hwnd, after, p.X, p.Y, b.Width, b.Height, 0x0010 | 0x0020 | 0x0040);
            if (after != IntPtr.Zero)
            {
                IntPtr paper = Native.FindWindowEx(progman, IntPtr.Zero, "WorkerW", null);
                if (paper != IntPtr.Zero) Native.SetWindowPos(paper, new IntPtr(1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
            }
            return true;
        }

        // Repaints the user's own wallpaper after the scene goes away.
        public static void Refresh() { Native.SystemParametersInfo(0x0014, 0, null, 0); }
    }

    static class Native
    {
        public delegate bool EnumProc(IntPtr h, IntPtr l);
        [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
        [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
        [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
        [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
        [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
        [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
        [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
        [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
        [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr h, ref POINT p);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr p, IntPtr a, string c, string t);
        [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr SetParent(IntPtr h, IntPtr p);
        [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int w, int ht, uint f);
        [DllImport("user32.dll")] public static extern IntPtr GetWindowLongPtr(IntPtr h, int i);
        [DllImport("user32.dll")] public static extern IntPtr SetWindowLongPtr(IntPtr h, int i, IntPtr v);
        [DllImport("user32.dll")] public static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, IntPtr l, uint f, uint ms, out IntPtr r);
        [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool SystemParametersInfo(uint a, uint b, string c, uint f);
        [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int n);
        public static string Class(IntPtr h) { var s = new StringBuilder(128); GetClassName(h, s, 128); return s.ToString(); }
        public static string Text(IntPtr h) { var s = new StringBuilder(256); GetWindowText(h, s, 256); return s.ToString(); }
    }
}

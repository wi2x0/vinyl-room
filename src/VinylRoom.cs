// Vinyl Room - a listening room for your second monitor.
// Reads "now playing" from Windows' own media controls, serves the scene on localhost,
// and shows it in a chromeless Edge window, either behind the desktop icons or full screen.
// Written for the C# 5 compiler that ships with Windows, so build.ps1 needs no downloads.
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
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
[assembly: AssemblyVersion("1.2.0.0")]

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
                var media = new MediaWatcher(settings);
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
        public int Fade = -1;            // Spotify's crossfade in seconds, learned by watching; -1 = not known yet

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

        readonly Settings settings;
        public MediaWatcher(Settings settings) { this.settings = settings; }

        // With crossfade on, Spotify reports each song that much shorter than it is, which would match lyrics made for
        // another version. Right after a skip it shows the full length for a moment, so the difference gives the crossfade.
        readonly object gate = new object();
        GlobalSystemMediaTransportControlsSession spotify;
        double length, place; DateTime lengthAt, placeAt; bool ticking, dropped, check; int plain;

        void Watch(GlobalSystemMediaTransportControlsSession s)
        {
            if (s == null) { spotify = null; return; }
            if (spotify == null)
            {
                spotify = s; length = 0;
                s.TimelinePropertiesChanged += delegate(GlobalSystemMediaTransportControlsSession from, TimelinePropertiesChangedEventArgs e) { try { Measure(from); } catch (Exception ex) { Debug.WriteLine(ex); } };
            }
            lock (gate)
                if (check && (DateTime.UtcNow - lengthAt).TotalSeconds > 1.5) { check = false; if (!dropped && ++plain >= 2) Learn(0); }
        }
        void Measure(GlobalSystemMediaTransportControlsSession s)
        {
            var t = s.GetTimelineProperties(); bool playing = IsPlaying(s); var now = DateTime.UtcNow;
            lock (gate)
            {
                double len = (t.EndTime - t.StartTime).TotalSeconds, drop = length - len, whole = Math.Round(drop);
                if (Math.Abs(drop) > .01 && len > 0)
                {
                    if ((now - lengthAt).TotalSeconds < 1 && whole >= 1 && whole <= 12 && Math.Abs(drop - whole) < .02) { dropped = true; plain = 0; Learn((int)whole); }
                    else
                    {
                        // Only a song that was left early shows its full length; one that ended by itself says nothing.
                        double left = place + (ticking ? (now - placeAt).TotalSeconds : 0);
                        dropped = false; check = length > 0 && left < length - 4;
                    }
                    length = len; lengthAt = now;
                }
                place = (t.Position - t.StartTime).TotalSeconds; placeAt = now; ticking = playing;
            }
        }
        void Learn(int seconds) { if (settings.Fade != seconds) { settings.Fade = seconds; settings.Save(); } }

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

        static bool IsSpotify(GlobalSystemMediaTransportControlsSession s) { return (s.SourceAppUserModelId ?? "").IndexOf("spotify", StringComparison.OrdinalIgnoreCase) >= 0; }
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
            var all = mgr.GetSessions();
            Watch(all.FirstOrDefault(IsSpotify));
            var pick = all.OrderByDescending(s => Score(s)).FirstOrDefault();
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

    // ---------------------------------------------------------------- Spotify's volume, its own slider in Windows' volume mixer
    static class Volume                                 // (the computer's volume is left alone)
    {
        [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class DeviceEnumerator { }
        [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IDeviceEnumerator
        {
            [PreserveSig] int EnumAudioEndpoints(int flow, int mask, out IDevices list);
        }
        [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IDevices
        {
            [PreserveSig] int GetCount(out int n);
            [PreserveSig] int Item(int i, out IDevice device);
        }
        [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IDevice
        {
            [PreserveSig] int Activate(ref Guid iid, int context, IntPtr args, [MarshalAs(UnmanagedType.IUnknown)] out object made);
        }
        [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface ISessionManager
        {
            [PreserveSig] int GetAudioSessionControl(IntPtr id, int flags, out IntPtr made);
            [PreserveSig] int GetSimpleAudioVolume(IntPtr id, int flags, out IntPtr made);
            [PreserveSig] int GetSessionEnumerator(out ISessions list);
        }
        [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface ISessions
        {
            [PreserveSig] int GetCount(out int n);
            [PreserveSig] int GetSession(int i, [MarshalAs(UnmanagedType.IUnknown)] out object session);
        }
        [ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface ISession
        {
            [PreserveSig] int GetState(out int state);
            [PreserveSig] int GetDisplayName(out IntPtr name);
            [PreserveSig] int SetDisplayName(IntPtr name, IntPtr context);
            [PreserveSig] int GetIconPath(out IntPtr path);
            [PreserveSig] int SetIconPath(IntPtr path, IntPtr context);
            [PreserveSig] int GetGroupingParam(out Guid group);
            [PreserveSig] int SetGroupingParam(IntPtr group, IntPtr context);
            [PreserveSig] int RegisterAudioSessionNotification(IntPtr n);
            [PreserveSig] int UnregisterAudioSessionNotification(IntPtr n);
            [PreserveSig] int GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
        }
        [ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface ISimpleVolume
        {
            [PreserveSig] int SetMasterVolume(float level, ref Guid context);
            [PreserveSig] int GetMasterVolume(out float level);
            [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid context);
            [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
        }

        // Asked for fresh each time, so it follows Spotify from speakers to headphones. The one making sound comes first.
        static List<ISimpleVolume> Spotify()
        {
            var found = new List<ISimpleVolume>(); IDevices devices; int n;
            if (((IDeviceEnumerator)new DeviceEnumerator()).EnumAudioEndpoints(0, 1, out devices) != 0 || devices.GetCount(out n) != 0) return found;
            for (int i = 0; i < n; i++)
            {
                IDevice device; object made; ISessions sessions; int count; var iid = typeof(ISessionManager).GUID;
                if (devices.Item(i, out device) != 0 || device.Activate(ref iid, 23, IntPtr.Zero, out made) != 0) continue;
                if (((ISessionManager)made).GetSessionEnumerator(out sessions) != 0 || sessions.GetCount(out count) != 0) continue;
                for (int k = 0; k < count; k++)
                {
                    object one; string id; int state;
                    if (sessions.GetSession(k, out one) != 0) continue;
                    var s = one as ISession; var v = one as ISimpleVolume;
                    if (s == null || v == null || s.GetSessionIdentifier(out id) != 0 || id == null || s.GetState(out state) != 0 || state == 2) continue;
                    if (id.IndexOf("\\spotify.exe", StringComparison.OrdinalIgnoreCase) < 0) continue;
                    if (state == 1) found.Insert(0, v); else found.Add(v);
                }
            }
            return found;
        }

        // Spotify can let go of the sound device while it is paused. Then the last level still shows, and a change waits for it.
        static readonly object gate = new object();
        static int last = -1, waiting = -1;

        public static int Get()                         // 0 to 100, or -1 when Spotify is not there
        {
            try
            {
                lock (gate)
                {
                    var all = Spotify(); float level; bool mute;
                    if (all.Count == 0)
                    {
                        if (Process.GetProcessesByName("Spotify").Length == 0) last = waiting = -1;
                        return waiting >= 0 ? waiting : last;
                    }
                    if (waiting >= 0) { Put(all, waiting); waiting = -1; }
                    if (all[0].GetMasterVolume(out level) != 0) return last;
                    return last = all[0].GetMute(out mute) == 0 && mute ? 0 : (int)Math.Round(level * 100);
                }
            }
            catch (Exception ex) { Debug.WriteLine(ex); return -1; }
        }
        public static void Set(int percent)
        {
            lock (gate)
            {
                percent = Math.Max(0, Math.Min(100, percent));
                var all = Spotify();
                if (all.Count == 0) waiting = percent; else { waiting = -1; Put(all, percent); }
            }
        }
        static void Put(List<ISimpleVolume> all, int percent)
        {
            var none = Guid.Empty;
            foreach (var v in all) { v.SetMasterVolume(percent / 100f, ref none); if (percent > 0) v.SetMute(false, ref none); }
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
                    else if (what == "vol") { int to; if (int.TryParse(c.Request.QueryString["to"], out to)) Volume.Set(to); }
                    else media.Command(what).Wait(2000);
                    c.Response.StatusCode = 204;
                }
                else if (path == "/api/pointer") PointerStream(c);
                else if (bake && path.StartsWith("/bake/") && c.Request.HttpMethod == "POST")
                {
                    string name = path.Substring(6);
                    if (!new[] { "lamp.png", "glow.png", "window.png", "mask.png", "bare.png", "meta.json" }.Contains(name)) { c.Response.StatusCode = 400; }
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

        // Behind the desktop icons the page never sees the mouse, so the tray app sends it here as a live stream.
        readonly List<BlockingCollection<string>> pages = new List<BlockingCollection<string>>();
        public void Pointer(string kind, double x, double y)
        {
            string line = string.Format(CultureInfo.InvariantCulture, "data: {0} {1:0.#####} {2:0.#####}\n\n", kind, x, y);
            lock (pages) foreach (var p in pages) p.TryAdd(line);
        }
        void PointerStream(HttpListenerContext c)
        {
            var mine = new BlockingCollection<string>(64);
            lock (pages) pages.Add(mine);
            try
            {
                c.Response.ContentType = "text/event-stream";
                c.Response.SendChunked = true;
                string line = ": hello\n\n";
                while (http.IsListening)
                {
                    var b = Encoding.ASCII.GetBytes(line);
                    c.Response.OutputStream.Write(b, 0, b.Length);
                    c.Response.OutputStream.Flush();
                    if (!mine.TryTake(out line, 15000)) line = ": still here\n\n";
                }
            }
            catch (HttpListenerException) { }          // the page went away
            finally { lock (pages) pages.Remove(mine); }
        }

        object Now()
        {
            var t = media.Current;
            double pos = t.Pos + (t.Playing ? (DateTime.UtcNow - t.At).TotalSeconds : 0);
            return new
            {
                title = t.Title, artist = t.Artist, album = t.Album, app = t.App, art = t.Art,
                playing = t.Playing, pos = Math.Round(pos, 3), dur = Math.Round(t.Dur, 3),
                fade = t.App.IndexOf("spotify", StringComparison.OrdinalIgnoreCase) >= 0 ? settings.Fade : 0,
                lyrics = settings.Lyrics, covered = Covered, vol = Volume.Get()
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
        readonly DesktopMouse mouse;
        Process browser; IntPtr hwnd; DateTime launched; bool placed, pointing; int relaunches; Rectangle area;

        public Tray(Settings settings, MediaWatcher media, Server server)
        {
            this.settings = settings; this.media = media; this.server = server;
            icon = new NotifyIcon { Icon = LoadIcon(), Text = Title, Visible = true, ContextMenuStrip = new ContextMenuStrip() };
            icon.ContextMenuStrip.Opening += delegate(object s, System.ComponentModel.CancelEventArgs e) { BuildMenu(); e.Cancel = false; };
            BuildMenu();
            SystemEvents.DisplaySettingsChanged += OnDisplays;
            Launch();
            mouse = new DesktopMouse(OnMouse);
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
            OnMouse("move");
        }

        // Passes the mouse to the scene, but only while it is on the bare desktop in front of it.
        void OnMouse(string kind)
        {
            Native.POINT p; Native.GetCursorPos(out p);
            bool over = settings.Behind && placed && !server.Covered && area.Contains(p.X, p.Y) && OnDesktop(p);
            if (over)
            {
                if (kind == "down" && DesktopMouse.OnIcon(p)) return;
                server.Pointer(kind, (p.X - area.X + .5) / area.Width, (p.Y - area.Y + .5) / area.Height);
            }
            else if (pointing) server.Pointer("leave", 0, 0);
            pointing = over;
        }
        bool OnDesktop(Native.POINT p)
        {
            IntPtr h = Native.WindowFromPoint(p);
            if (h == hwnd || Native.IsChild(hwnd, h)) return false;       // the page gets this one by itself
            string cls = Native.Class(Native.GetAncestor(h, 2));
            return cls == "Progman" || cls == "WorkerW";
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
            var b = area = settings.PickScreen().Bounds;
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
            if (mouse != null) mouse.DestroyHandle();
            SystemEvents.DisplaySettingsChanged -= OnDisplays;
            CloseScene();
            icon.Visible = false;
            ExitThread();
        }

        static Icon LoadIcon()
        {
            using (var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("icon.ico"))
                return new Icon(s, SystemInformation.SmallIconSize);
        }
    }

    // ---------------------------------------------------------------- hearing the mouse from behind the desktop icons
    class DesktopMouse : NativeWindow
    {
        readonly Action<string> heard;
        readonly IntPtr buffer = Marshal.AllocHGlobal(128);
        int lastMove;

        public DesktopMouse(Action<string> heard)
        {
            this.heard = heard;
            CreateHandle(new CreateParams { Parent = new IntPtr(-3) });          // a window that is never shown
            var d = new Native.RAWINPUTDEVICE { Page = 1, Usage = 2, Flags = 0x100, Window = Handle };
            Native.RegisterRawInputDevices(ref d, 1, Marshal.SizeOf(typeof(Native.RAWINPUTDEVICE)));
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == 0x00FF)
            {
                int size = 128;
                if (Native.GetRawInputData(m.LParam, 0x10000003, buffer, ref size, 24) > 0 && Marshal.ReadInt32(buffer) == 0)
                {
                    int buttons = Marshal.ReadInt16(buffer, 28);
                    if ((buttons & 1) != 0) heard("down");
                    if ((buttons & 2) != 0) heard("up");
                    if ((buttons & 0x400) != 0) heard(Marshal.ReadInt16(buffer, 30) > 0 ? "louder" : "softer");
                    int now = Environment.TickCount;
                    if (buttons == 0 && unchecked(now - lastMove) > 30) { lastMove = now; heard("move"); }
                }
            }
            base.WndProc(ref m);
        }

        // A click on a desktop icon belongs to the icon.
        public static bool OnIcon(Native.POINT p)
        {
            object acc, child;
            try { return Native.AccessibleObjectFromPoint(p, out acc, out child) == 0 && child is int && (int)child != 0; }
            catch { return false; }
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
        [StructLayout(LayoutKind.Sequential)] public struct RAWINPUTDEVICE { public ushort Page, Usage; public int Flags; public IntPtr Window; }
        [DllImport("user32.dll")] public static extern bool RegisterRawInputDevices(ref RAWINPUTDEVICE d, int n, int size);
        [DllImport("user32.dll")] public static extern int GetRawInputData(IntPtr h, int what, IntPtr data, ref int size, int header);
        [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
        [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
        [DllImport("user32.dll")] public static extern bool IsChild(IntPtr parent, IntPtr h);
        [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint f);
        [DllImport("oleacc.dll")] public static extern int AccessibleObjectFromPoint(POINT p, [MarshalAs(UnmanagedType.IUnknown)] out object acc, [MarshalAs(UnmanagedType.Struct)] out object child);
        [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int n);
        public static string Class(IntPtr h) { var s = new StringBuilder(128); GetClassName(h, s, 128); return s.ToString(); }
        public static string Text(IntPtr h) { var s = new StringBuilder(256); GetWindowText(h, s, 256); return s.ToString(); }
    }
}

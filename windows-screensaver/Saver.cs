using System;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace SunPathSaver
{
    /// <summary>Runs the globe on the main screen, darkens any others, and ends on any input.</summary>
    sealed class SaverContext : ApplicationContext
    {
        const int GraceMs = 1000;  // ignore the click or key that started it
        const int MovePx = 12;     // and a nudge of the desk

        readonly Timer watch = new Timer { Interval = 50 };
        readonly int startTick = Environment.TickCount;
        bool armed;
        uint lastInput;
        Point origin, lastPos;

        public SaverContext()
        {
            Cursor.Hide();
            foreach (var screen in Screen.AllScreens)
                if (!screen.Primary) new BlankForm(screen.Bounds).Show();
            new GlobeForm(Screen.PrimaryScreen.Bounds).Show();
            watch.Tick += (s, e) => Check();
            watch.Start();
        }

        // The browser control takes the mouse and keyboard, so ask Windows when there was last any
        // input. That says only that something was pressed, never what.
        void Check()
        {
            var info = new LASTINPUTINFO { cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO)) };
            GetLastInputInfo(ref info);
            Point pos = Cursor.Position;
            if (!armed)
            {
                if (unchecked(Environment.TickCount - startTick) < GraceMs) return;
                armed = true;
                lastInput = info.dwTime;
                origin = lastPos = pos;
                return;
            }
            bool input = info.dwTime != lastInput, moved = pos != lastPos;
            lastInput = info.dwTime;
            lastPos = pos;
            bool farMove = Math.Abs(pos.X - origin.X) + Math.Abs(pos.Y - origin.Y) > MovePx;
            // input without the pointer moving is a key, click, wheel or touch
            if (farMove || (input && !moved)) { watch.Stop(); ExitThread(); }
        }

        [StructLayout(LayoutKind.Sequential)] struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
        [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO info);
    }

    class BlankForm : Form
    {
        public BlankForm(Rectangle bounds)
        {
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            AutoScaleMode = AutoScaleMode.None;
            ShowInTaskbar = false;
            TopMost = true;
            BackColor = Color.Black;
            Bounds = bounds;
        }
    }

    sealed class GlobeForm : BlankForm
    {
        const string Origin = "https://sunpath.example/";
        readonly WebView2 web = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.FromArgb(27, 32, 64) };

        public GlobeForm(Rectangle bounds) : base(bounds)
        {
            BackColor = Color.FromArgb(27, 32, 64);
            Controls.Add(web);
        }

        protected override async void OnShown(EventArgs e)
        {
            base.OnShown(e);
            Activate();
            try
            {
                string home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "SunPathScreensaver");
                CoreWebView2Environment.SetLoaderDllFolderPath(UnpackLoader(home));
                var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(home, "WebView2"));
                await web.EnsureCoreWebView2Async(env);
                var core = web.CoreWebView2;
                core.Settings.AreDefaultContextMenusEnabled = false;
                core.Settings.AreDevToolsEnabled = false;
                core.Settings.IsStatusBarEnabled = false;
                // the page comes from inside this file, not from the internet
                core.AddWebResourceRequestedFilter(Origin + "*", CoreWebView2WebResourceContext.All);
                core.WebResourceRequested += (s, a) => a.Response = Serve(env, a.Request.Uri);
                core.Navigate(Origin + "index.html?screensaver");
            }
            catch (Exception ex)
            {
                web.Visible = false;
                Controls.Add(new Label
                {
                    Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter, ForeColor = Color.FromArgb(255, 248, 234),
                    Font = new Font("Segoe UI", 14), Text = ex is WebView2RuntimeNotFoundException
                        ? "Sun Path needs the Microsoft Edge WebView2 Runtime.\nIt is free from Microsoft and already part of Windows 11."
                        : "Sun Path could not start.\n" + ex.Message
                });
            }
        }

        static CoreWebView2WebResourceResponse Serve(CoreWebView2Environment env, string uri)
        {
            string path = new Uri(uri).AbsolutePath.TrimStart('/');
            Stream body = Program.Resource("web/" + path);
            if (body == null) return env.CreateWebResourceResponse(null, 404, "Not Found", "");
            string type = path.EndsWith(".html") ? "text/html; charset=utf-8" : path.EndsWith(".js") ? "text/javascript; charset=utf-8"
                : path.EndsWith(".css") ? "text/css; charset=utf-8" : path.EndsWith(".json") ? "application/json; charset=utf-8" : "text/plain; charset=utf-8";
            return env.CreateWebResourceResponse(new MemoryStream(Program.ReadAll(body)), 200, "OK", "Content-Type: " + type);
        }

        /// <summary>The one library that has to be a real file on disk: write out this processor's copy.</summary>
        static string UnpackLoader(string home)
        {
            string arch = RuntimeInformation.ProcessArchitecture.ToString().ToLowerInvariant(); // x64, x86 or arm64
            string dir = Path.Combine(home, "lib", arch), file = Path.Combine(dir, "WebView2Loader.dll");
            Directory.CreateDirectory(dir);
            using (var r = Program.Resource("lib/" + arch + "/WebView2Loader.dll"))
            {
                byte[] bytes = Program.ReadAll(r);
                if (!File.Exists(file) || new FileInfo(file).Length != bytes.Length) File.WriteAllBytes(file, bytes);
            }
            return dir;
        }
    }
}

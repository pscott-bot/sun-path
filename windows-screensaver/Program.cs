using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace SunPathSaver
{
    /// <summary>
    /// The Sun Path screensaver. Windows starts it with:
    ///   /s         run full screen
    ///   /p [hwnd]  draw in the little preview screen in Screen Saver Settings
    ///   /c[:hwnd]  show settings (also what no argument means)
    /// </summary>
    static class Program
    {
        [STAThread]
        static void Main(string[] args)
        {
            // The WebView2 libraries are packed inside this file; hand them over when asked for
            AppDomain.CurrentDomain.AssemblyResolve += (s, e) =>
            {
                using (var r = Resource("lib/" + new AssemblyName(e.Name).Name + ".dll"))
                    return r == null ? null : Assembly.Load(ReadAll(r));
            };
            Application.EnableVisualStyles();

            string arg = args.Length > 0 ? args[0].Trim().ToLowerInvariant() : "/c";
            string mode = arg.Length >= 2 ? arg.Substring(0, 2).Replace('-', '/') : "/c";
            if (mode == "/s") RunSaver();
            else if (mode == "/p")
            {
                string h = args.Length > 1 ? args[1] : arg.Length > 3 ? arg.Substring(3) : "";
                if (long.TryParse(h, out long parent) && parent != 0) Application.Run(new PreviewForm(new IntPtr(parent)));
            }
            else
                MessageBox.Show("Sun Path has no settings to change.\n\nIt tours the world's cities, starting from Skerries, " +
                    "with each one's local time and weather. Move the mouse or press a key to leave it.",
                    "Sun Path", MessageBoxButtons.OK, MessageBoxIcon.Information);
        }

        // Kept apart so nothing from WebView2 is looked for before the resolver above is in place
        [MethodImpl(MethodImplOptions.NoInlining)]
        static void RunSaver() { Application.Run(new SaverContext()); }

        internal static Stream Resource(string name) => Assembly.GetExecutingAssembly().GetManifestResourceStream(name);

        internal static byte[] ReadAll(Stream s)
        {
            using (var m = new MemoryStream()) { s.CopyTo(m); return m.ToArray(); }
        }
    }

    /// <summary>The picture in the Settings preview: a small paper sun and globe, no browser needed.</summary>
    sealed class PreviewForm : Form
    {
        readonly IntPtr parent;

        public PreviewForm(IntPtr parent)
        {
            this.parent = parent;
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            DoubleBuffered = true;
            BackColor = Color.FromArgb(27, 32, 64);
            // close when the settings window does
            var t = new Timer { Interval = 500, Enabled = true };
            t.Tick += (s, e) => { if (!IsWindow(parent)) Close(); };
        }

        protected override CreateParams CreateParams
        {
            get
            {
                var cp = base.CreateParams;
                cp.Parent = parent;
                cp.Style = 0x40000000 | 0x10000000; // WS_CHILD | WS_VISIBLE
                return cp;
            }
        }

        protected override void OnLoad(EventArgs e)
        {
            base.OnLoad(e);
            if (GetClientRect(parent, out RECT r)) SetBounds(0, 0, r.Right, r.Bottom);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            float w = ClientSize.Width, h = ClientSize.Height, d = h * 0.66f, x = (w - d) / 2, y = (h - d) / 2;
            using (var sea = new SolidBrush(Color.FromArgb(94, 143, 189)))
            using (var night = new SolidBrush(Color.FromArgb(150, 16, 20, 46)))
            using (var sun = new SolidBrush(Color.FromArgb(255, 194, 61)))
            {
                g.FillEllipse(sea, x, y, d, d);
                g.FillPie(night, x, y, d, d, -70, 180);
                g.FillEllipse(sun, w * 0.12f, h * 0.14f, h * 0.17f, h * 0.17f);
            }
        }

        [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
        [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out RECT r);
        [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    }
}

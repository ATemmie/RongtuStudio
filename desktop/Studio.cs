using System;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed class Studio : Form
{
    private const string AppHost = "diejing.local";
    private const string WindowTitle = "叠景 · 溶图工作室";
    private readonly WebView2 view = new WebView2();
    private AiBridge images;
    private bool dirty;
    private bool saving;

    [STAThread]
    private static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        string root = AppDomain.CurrentDomain.BaseDirectory;
        CoreWebView2Environment.SetLoaderDllFolderPath(Path.Combine(root, "runtime"));
        Application.Run(new Studio());
    }

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr handle, int key, ref int value, int size);

    private void StyleTitleBar()
    {
        // Changes only this app window. Older builds use the OS default title bar.
        try
        {
            int dark = 1;
            int caption = ColorTranslator.ToWin32(Color.FromArgb(31, 32, 36));
            DwmSetWindowAttribute(Handle, 20, ref dark, sizeof(int));
            DwmSetWindowAttribute(Handle, 35, ref caption, sizeof(int));
        }
        catch (DllNotFoundException) { }
        catch (EntryPointNotFoundException) { }
    }

    private Studio()
    {
        Text = WindowTitle;
        BackColor = Color.FromArgb(24, 25, 28);
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition = FormStartPosition.CenterScreen;
        Size available = Screen.FromPoint(Cursor.Position).WorkingArea.Size;
        ClientSize = new Size(Math.Min(1440, (int)(available.Width * .94)),
                              Math.Min(920, (int)(available.Height * .90)));
        MinimumSize = new Size(Math.Min(760, available.Width), Math.Min(540, available.Height));
        view.Dock = DockStyle.Fill;
        view.DefaultBackgroundColor = BackColor;
        Controls.Add(view);
        Shown += Initialize;
        FormClosing += ConfirmClose;
    }

    private async void Initialize(object sender, EventArgs e)
    {
        try
        {
            StyleTitleBar();
            string data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RongtuStudio", "WebView");
            var env = await CoreWebView2Environment.CreateAsync(null, data);
            await view.EnsureCoreWebView2Async(env);
            var web = view.CoreWebView2;
            web.SetVirtualHostNameToFolderMapping(AppHost, Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "app"), CoreWebView2HostResourceAccessKind.DenyCors);
            web.Settings.IsStatusBarEnabled = false;
            web.Settings.IsZoomControlEnabled = false;
            web.Settings.AreDefaultContextMenusEnabled = false;
            web.Settings.AreBrowserAcceleratorKeysEnabled = false;
            web.Settings.IsSwipeNavigationEnabled = false;
            web.NewWindowRequested += delegate(object o, CoreWebView2NewWindowRequestedEventArgs a) { a.Handled = true; };
            web.NavigationStarting += delegate(object o, CoreWebView2NavigationStartingEventArgs a)
            {
                if (a.Uri != "https://" + AppHost + "/index.html") a.Cancel = true;
            };
            web.WebMessageReceived += delegate(object o, CoreWebView2WebMessageReceivedEventArgs a)
            {
                if (a.Source != "https://" + AppHost + "/index.html") return;
                string state;
                try { state = a.TryGetWebMessageAsString(); }
                catch (ArgumentException) { return; }
                if (state == "edited" || state == "saved")
                {
                    dirty = state == "edited";
                    Text = WindowTitle + (dirty ? "（工程未保存）" : "");
                }
                else if (state != null && state.StartsWith("{", StringComparison.Ordinal))
                {
                    BeginInvoke(new Action(delegate
                    {
                        if (IsDisposed || Disposing) return;
                        // Local edits and native saves never need an HTTP client or key store.
                        if (images == null) images = new AiBridge(this, Path.GetDirectoryName(data), web.PostWebMessageAsJson);
                        images.Receive(state);
                    }));
                }
            };
            web.DownloadStarting += OnDownload;
            web.Navigate("https://" + AppHost + "/index.html");
        }
        catch (Exception error)
        {
            MessageBox.Show(this, "无法打开工作室。\n" + error.Message, WindowTitle, MessageBoxButtons.OK, MessageBoxIcon.Error);
            Close();
        }
    }

    private void Notify(string result)
    {
        if (!IsDisposed && view.CoreWebView2 != null) view.CoreWebView2.PostWebMessageAsString(result);
    }

    private void OnDownload(object sender, CoreWebView2DownloadStartingEventArgs e)
    {
        var deferral = e.GetDeferral();
        e.Handled = true;
        // Show the modal dialog after the WebView event returns to its message loop.
        BeginInvoke(new Action(delegate
        {
            try
            {
                string suggested = Path.GetFileName(e.ResultFilePath);
                string extension = Path.GetExtension(suggested).ToLowerInvariant();
                string filter;
                switch (extension)
                {
                    case ".png": filter = "PNG 图片 (*.png)|*.png"; break;
                    case ".jpg": filter = "JPEG 图片 (*.jpg)|*.jpg"; break;
                    case ".diejing": filter = "叠景工程 (*.diejing)|*.diejing"; break;
                    default: throw new IOException("不支持此文件格式。");
                }
                using (var dialog = new SaveFileDialog())
                {
                    dialog.Title = extension == ".diejing" ? "保存叠景工程" : "导出成图";
                    dialog.FileName = suggested;
                    dialog.Filter = filter;
                    dialog.DefaultExt = extension.Substring(1);
                    dialog.RestoreDirectory = true;
                    if (dialog.ShowDialog(this) != DialogResult.OK)
                    {
                        e.Cancel = true;
                        Notify("save-cancel");
                        return;
                    }
                    string destination = dialog.FileName;
                    string temporary = Path.Combine(Path.GetDirectoryName(destination), ".diejing-" + Guid.NewGuid().ToString("N") + ".tmp");
                    e.ResultFilePath = temporary;
                    saving = true;
                    CoreWebView2DownloadOperation operation = e.DownloadOperation;
                    EventHandler<object> changed = null;
                    changed = delegate
                    {
                        if (operation.State == CoreWebView2DownloadState.InProgress) return;
                        operation.StateChanged -= changed;
                        try
                        {
                            if (operation.State != CoreWebView2DownloadState.Completed) throw new IOException("文件写入中断，请重新保存。");
                            if (File.Exists(destination)) File.Replace(temporary, destination, null);
                            else File.Move(temporary, destination);
                            Notify("save-ok");
                        }
                        catch (Exception err) { Notify("save-error " + err.Message); }
                        finally
                        {
                            saving = false;
                            try { if (File.Exists(temporary)) File.Delete(temporary); } catch (IOException) { }
                        }
                    };
                    operation.StateChanged += changed;
                }
            }
            catch (Exception err) { e.Cancel = true; Notify("save-error " + err.Message); }
            finally { deferral.Complete(); }
        }));
    }

    private void ConfirmClose(object sender, FormClosingEventArgs e)
    {
        if (saving)
        {
            e.Cancel = true;
            return;
        }
        bool waiting = images != null && images.Busy;
        if (dirty || waiting)
        {
            string reason = dirty ? "当前工程还有未保存的调整。\n" : "";
            if (waiting) reason += "正在等待 AI 成图。关闭后会停止接收图片，服务端可能已经开始处理。\n";
            if (MessageBox.Show(this, reason + "仍要关闭工作室吗？", WindowTitle, MessageBoxButtons.YesNo,
                MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.Yes)
            { e.Cancel = true; return; }
        }
        if (images != null) images.Dispose();
    }
}

using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;

internal sealed class ApiKeyStore
{
    private readonly string file;
    internal ApiKeyStore(string directory) { file = Path.Combine(directory, "openai.key"); }
    internal bool HasSaved { get { return File.Exists(file); } }
    internal string Read(out string source)
    {
        if (HasSaved)
        {
            try
            {
                byte[] plaintext = ProtectedData.Unprotect(File.ReadAllBytes(file), null, DataProtectionScope.CurrentUser);
                try { source = "saved"; return Encoding.UTF8.GetString(plaintext); }
                finally { Array.Clear(plaintext, 0, plaintext.Length); }
            }
            catch (CryptographicException) { }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
        string env = Environment.GetEnvironmentVariable("OPENAI_API_KEY");
        source = String.IsNullOrWhiteSpace(env) ? "none" : "environment";
        return source == "none" ? "" : env.Trim();
    }
    internal void Save(string key)
    {
        key = key.Trim();
        if (key.Length < 12 || key.Length > 1024 || Array.Exists(key.ToCharArray(), c => c < 33 || c > 126))
            throw new ArgumentException("请完整粘贴 OpenAI 平台的 API 密钥。");
        Directory.CreateDirectory(Path.GetDirectoryName(file));
        string temp = file + "." + Guid.NewGuid().ToString("N") + ".tmp";
        byte[] plain = Encoding.UTF8.GetBytes(key);
        try
        {
            File.WriteAllBytes(temp, ProtectedData.Protect(plain, null, DataProtectionScope.CurrentUser));
            if (File.Exists(file)) File.Replace(temp, file, null);
            else File.Move(temp, file);
        }
        finally
        {
            Array.Clear(plain, 0, plain.Length);
            if (File.Exists(temp)) File.Delete(temp);
        }
    }
    internal void Clear() { File.Delete(file); }
}

internal static class ApiKeySettings
{
    internal static void Show(IWin32Window owner, ApiKeyStore keys)
    {
        string source;
        keys.Read(out source);
        using (var form = new Form())
        using (var lifetime = new CancellationTokenSource())
        {
            form.Text = "叠景 · OpenAI 连接";
            form.Font = new Font("Microsoft YaHei UI", 10);
            form.BackColor = Color.FromArgb(246, 246, 242);
            form.ForeColor = Color.FromArgb(36, 43, 37);
            form.FormBorderStyle = FormBorderStyle.FixedDialog;
            form.StartPosition = FormStartPosition.CenterParent;
            form.MaximizeBox = form.MinimizeBox = false;
            form.ShowInTaskbar = false;
            form.AutoScaleMode = AutoScaleMode.Dpi;
            form.ClientSize = new Size(488, 397);
            var title = new Label { Text = "连接你的 OpenAI 项目", Font = new Font(form.Font.FontFamily, 16, FontStyle.Bold), AutoSize = true, Location = new Point(23, 18) };
            var info = new Label { Location = new Point(25, 61), Size = new Size(440, 49),
                Text = "粘贴 OpenAI API 密钥后，可以先测试连接。密钥由当前 Windows 账户加密保存，生成费用计入你的 OpenAI API 项目。" };
            var keyLabel = new Label { Location = new Point(25, 120), AutoSize = true, Text = "API 密钥" };
            var input = new TextBox { Name = "ApiKey", UseSystemPasswordChar = true, MaxLength = 1024, Location = new Point(25, 147), Width = 438, TabIndex = 0 };
            var state = new Label { Location = new Point(25, 185), Size = new Size(437, 24), Text =
                source == "saved" ? "已保存密钥。填写新密钥可替换。" : source == "environment" ? "正在使用环境变量 OPENAI_API_KEY。" : "首次使用可先在 OpenAI 平台创建密钥。" };
            var link = new LinkLabel { Text = "前往 OpenAI 创建密钥", Location = new Point(25, 214), AutoSize = true, LinkColor = Color.FromArgb(28, 90, 61) };
            link.LinkClicked += delegate {
                try { Process.Start(new ProcessStartInfo("https://platform.openai.com/api-keys") { UseShellExecute = true }); }
                catch { MessageBox.Show(form, "请在浏览器打开 https://platform.openai.com/api-keys", form.Text); }
            };
            var test = new Button { Name = "TestConnection", Text = "测试连接", Location = new Point(24, 247), Size = new Size(96, 32), TabIndex = 1 };
            const string hint = "测试会向 OpenAI 查询可用模型。";
            var result = new TextBox { Name = "ConnectionResult", AccessibleName = "连接测试结果", ReadOnly = true,
                Multiline = true, WordWrap = true, ScrollBars = ScrollBars.Vertical, Text = hint,
                Location = new Point(132, 246), Size = new Size(331, 86), TabIndex = 2 };
            var clear = new Button { Text = "移除密钥", Enabled = keys.HasSaved, Location = new Point(24, 350), Size = new Size(98, 32) };
            var cancel = new Button { Text = "关闭", DialogResult = DialogResult.Cancel, Location = new Point(269, 350), Size = new Size(90, 32) };
            var save = new Button { Text = "保存密钥", Location = new Point(372, 350), Size = new Size(91, 32) };
            var token = lifetime.Token;
            input.TextChanged += delegate { result.Text = hint; };
            form.FormClosing += delegate { lifetime.Cancel(); };
            test.Click += async delegate
            {
                string key = input.Text.Trim();
                if (key.Length == 0) key = keys.Read(out source);
                if (String.IsNullOrWhiteSpace(key))
                {
                    result.Text = "请先粘贴 API 密钥，再点“测试连接”。";
                    input.Focus();
                    return;
                }
                test.Enabled = false;
                input.ReadOnly = true;
                result.Text = "正在联系 OpenAI…";
                try
                {
                    string message = await OpenAIImages.CheckConnectionAsync(key, token);
                    if (!token.IsCancellationRequested) result.Text = message;
                }
                catch (OperationCanceledException)
                {
                    if (!token.IsCancellationRequested) result.Text = "连接测试超时，请稍后重试。";
                }
                catch (ImageJobException ex)
                {
                    if (!token.IsCancellationRequested) result.Text = ex.Message;
                }
                catch (Exception)
                {
                    if (!token.IsCancellationRequested) result.Text = "连接测试未完成，请检查网络后重试。";
                }
                finally
                {
                    if (!token.IsCancellationRequested) { input.ReadOnly = false; test.Enabled = true; }
                }
            };
            clear.Click += delegate {
                try { keys.Clear(); form.DialogResult = DialogResult.OK; }
                catch { MessageBox.Show(form, "无法移除本机密钥，请检查当前账户的文件权限。", form.Text); }
            };
            save.Click += delegate {
                try { keys.Save(input.Text); form.DialogResult = DialogResult.OK; }
                catch (ArgumentException ex) { MessageBox.Show(form, ex.Message, form.Text); }
                catch { MessageBox.Show(form, "Windows 未能保存这把密钥，请检查当前账户的存储权限。", form.Text); }
            };
            form.AcceptButton = save; form.CancelButton = cancel;
            form.Controls.AddRange(new Control[] {title, info, keyLabel, input, state, link, test, result, clear, cancel, save});
            form.ActiveControl = input;
            form.ShowDialog(owner);
            input.Clear();
        }
    }
}

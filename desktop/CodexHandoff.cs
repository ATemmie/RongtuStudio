using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;

// An explicit foreground handoff. Codex opens a draft and the user sends it there.
internal static class CodexHandoff
{
    private const int MaxInputBytes = 12 * 1024 * 1024;
    private const int MaxResultBytes = 32 * 1024 * 1024;
    private static readonly string[] ReferenceNames = { "01-layout.png", "02-person.png", "03-scene.png" };
    private const string BriefName = "创作要求.txt";
    private const string DetachedMarker = ".diejing-wait-ended";
    private const string Draft = "请阅读本目录的《创作要求.txt》，按其中的参考图和构图使用内置 $imagegen 创作一张图，并把完整 PNG 保存为本目录的 result.png。请使用当前 Codex 登录的图像生成能力。";

    internal static bool IsAvailable()
    {
        try
        {
            using (RegistryKey key = Registry.ClassesRoot.OpenSubKey("codex"))
                return key != null && key.GetValue("URL Protocol") != null;
        }
        catch (System.Security.SecurityException) { return false; }
        catch (UnauthorizedAccessException) { return false; }
    }

    internal static string BuildDraftUri(string directory)
    {
        string uri = "codex://new?path=" + Uri.EscapeDataString(Path.GetFullPath(directory)) +
            "&prompt=" + Uri.EscapeDataString(Draft);
        if (uri.Length > 1900) throw new InvalidOperationException("任务目录路径过长，无法在 Codex 中打开草稿。");
        return uri;
    }

    internal static async Task<string> RunAsync(string task, string prompt, string size, string quality,
        string[] images, Action waiting, CancellationToken cancel)
    {
        if (!IsAvailable()) throw new InvalidOperationException("请先安装并打开 Codex 桌面应用，然后再试。");
        string parent = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "RongtuStudio", "CodexJobs");
        string directory = Path.Combine(parent, Guid.NewGuid().ToString("N"));
        bool prepared = false, opened = false, collected = false;
        try
        {
            await Task.Run(delegate
            {
                CleanDetached(parent);
                Prepare(directory, task, prompt, size, quality, images, cancel);
            }, cancel);
            prepared = true;
            cancel.ThrowIfCancellationRequested();
            Process launcher = Process.Start(new ProcessStartInfo(BuildDraftUri(directory)) { UseShellExecute = true });
            if (launcher != null) launcher.Dispose();
            opened = true;
            if (waiting != null) waiting();
            string image = await WaitForResultAsync(directory, TimeSpan.FromMinutes(30), cancel);
            cancel.ThrowIfCancellationRequested();
            collected = true;
            return image;
        }
        catch (OperationCanceledException) { throw; }
        catch (InvalidOperationException) { throw; }
        catch (Win32Exception) { throw new InvalidOperationException("无法打开 Codex 草稿。请确认 Codex 桌面应用可以正常启动。"); }
        catch (Exception) { throw new InvalidOperationException("无法读写这次创作的本地文件，请检查可用磁盘空间和文件夹权限后重试。"); }
        finally
        {
            // A cancelled wait does not cancel the independent Codex chat.
            // Its inputs must stay available while it may still be rendering.
            if (prepared && (!opened || collected)) CleanInputs(directory);
        }
    }

    internal static void Prepare(string directory, string task, string prompt, string size, string quality,
        string[] images, CancellationToken cancel)
    {
        bool compose = task == "blend";
        if ((!compose && task != "scene") || string.IsNullOrWhiteSpace(prompt) || prompt.Length > 20000 ||
            (size != "1024x1024" && size != "1024x1536" && size != "1536x1024") ||
            (quality != "medium" && quality != "high") || images == null || images.Length != (compose ? 3 : 0))
            throw new InvalidOperationException("这次创作的参数或素材数量有误，请重新选择素材。");
        string parent = Path.GetDirectoryName(directory);
        Directory.CreateDirectory(parent);
        CheckParents(parent);
        if (Directory.Exists(directory)) throw new InvalidOperationException("任务目录已被占用，请重新开始。");
        Directory.CreateDirectory(directory);
        try
        {
            CheckParents(directory);
            // Persist cleanup ownership before staging inputs, including for an abrupt shutdown.
            using (new FileStream(Path.Combine(directory, DetachedMarker), FileMode.CreateNew, FileAccess.Write, FileShare.None)) { }
            for (int i = 0; i < images.Length; i++)
            {
                cancel.ThrowIfCancellationRequested();
                WriteReference(directory, ReferenceNames[i], images[i]);
            }
            cancel.ThrowIfCancellationRequested();
            WriteBrief(directory, compose, prompt, size, quality);
        }
        catch
        {
            CleanInputs(directory);
            throw;
        }
    }

    private static void WriteBrief(string directory, bool compose, string prompt, string size, string quality)
    {
        string details = compose
            ? "任务：将人物自然融入场景。请先实际查看本目录的三张 PNG，随后将它们作为图像编辑参考传给内置生图工具。\r\n" +
              "01-layout.png 是当前完整构图，保留人物位置、相对大小、画面裁切和背景布置。\r\n" +
              "02-person.png 是角色外观参考，保留人物身份、服装、表情与画风。03-scene.png 是原始场景。\r\n" +
              "统一环境色和光源方向，做好人物暗面、迎光侧轮廓与自然接触阴影，保持人物五官清楚。"
            : "任务：按创作要求生成一张可放入人物的场景背景。画面里留出人物位置；除非用户指定，避免加入主角、文字或水印。";
        string brief = details + "\r\n\r\n用户要求：\r\n" + prompt +
            "\r\n\r\n期望画幅：" + size + "。质量偏好：" + (quality == "high" ? "优先细节" : "日常创作") +
            "。请使用内置 $imagegen 完成创作，仅处理本目录中的任务素材。" +
            "\r\n把最终生成的图片保存为本目录的 result.png（真实 PNG）。先完整写入临时文件，再改名为 result.png，供叠景自动取回。" +
            "如果生成失败，请在聊天里说明原因。";
        using (var fs = new FileStream(Path.Combine(directory, BriefName), FileMode.CreateNew, FileAccess.Write, FileShare.None))
        using (var writer = new StreamWriter(fs, new UTF8Encoding(true))) writer.Write(brief);
    }

    private static void WriteReference(string directory, string name, string data)
    {
        string prefix;
        if (data != null && data.StartsWith("data:image/png;base64,", StringComparison.Ordinal)) prefix = "data:image/png;base64,";
        else if (data != null && data.StartsWith("data:image/jpeg;base64,", StringComparison.Ordinal)) prefix = "data:image/jpeg;base64,";
        else throw new InvalidOperationException("参考图需要使用 PNG 或 JPEG 格式。");
        if (data.Length - prefix.Length > (MaxInputBytes + 2) / 3 * 4)
            throw new InvalidOperationException("参考图过大，请缩小图片后重试。");
        try
        {
            byte[] bytes = Convert.FromBase64String(data.Substring(prefix.Length));
            if (bytes.Length < 12 || bytes.Length > MaxInputBytes) throw new ArgumentException();
            using (var stream = new MemoryStream(bytes, false))
            using (var image = Image.FromStream(stream, false, true))
            {
                bool png = image.RawFormat.Guid == ImageFormat.Png.Guid;
                bool jpeg = image.RawFormat.Guid == ImageFormat.Jpeg.Guid;
                if ((!png && !jpeg) || image.Width > 4096 || image.Height > 4096 || (long)image.Width * image.Height > 16000000L)
                    throw new ArgumentException();
                // Redraw pixels so EXIF, GPS and other ancillary input metadata are not copied.
                using (var pixels = new Bitmap(image.Width, image.Height, PixelFormat.Format32bppArgb))
                {
                    using (Graphics graphics = Graphics.FromImage(pixels))
                    {
                        graphics.CompositingMode = CompositingMode.SourceCopy;
                        graphics.DrawImageUnscaled(image, 0, 0);
                    }
                    using (var file = new FileStream(Path.Combine(directory, name), FileMode.CreateNew, FileAccess.Write, FileShare.None))
                        pixels.Save(file, ImageFormat.Png);
                }
            }
        }
        catch (FormatException) { throw new InvalidOperationException("参考图片数据无效，请重新选图。"); }
        catch (ArgumentException) { throw new InvalidOperationException("参考图片的格式或尺寸不受支持。"); }
        catch (OutOfMemoryException) { throw new InvalidOperationException("无法解码这张参考图，请换一张较小的图片。"); }
    }

    internal static async Task<string> WaitForResultAsync(string directory, TimeSpan timeout, CancellationToken cancel)
    {
        string path = Path.Combine(directory, "result.png");
        var timer = Stopwatch.StartNew();
        long lastLength = -1, lastWrite = -1;
        TimeSpan stableSince = TimeSpan.Zero;
        while (timer.Elapsed < timeout)
        {
            await Task.Delay(650, cancel).ConfigureAwait(false);
            cancel.ThrowIfCancellationRequested();
            CheckParents(directory);
            var result = new FileInfo(path);
            if (!result.Exists) { lastLength = -1; continue; }
            if ((result.Attributes & FileAttributes.ReparsePoint) != 0) throw UnsafeResult();
            if (result.Length > MaxResultBytes) throw new InvalidOperationException("Codex 成图超过 32 MB，请在聊天中另存较小的 PNG。");
            long length = result.Length, write = result.LastWriteTimeUtc.Ticks;
            if (length != lastLength || write != lastWrite)
            {
                lastLength = length; lastWrite = write; stableSince = timer.Elapsed;
                continue;
            }
            try
            {
                using (var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
                {
                    VerifyHandle(file.SafeFileHandle, path);
                    if (file.Length != length || length > MaxResultBytes) continue;
                    var bytes = new byte[(int)length];
                    int read, offset = 0;
                    while (offset < bytes.Length && (read = file.Read(bytes, offset, bytes.Length - offset)) > 0)
                        offset += read;
                    if (offset != bytes.Length) continue;
                    if (IsCompletePng(bytes))
                    {
                        cancel.ThrowIfCancellationRequested();
                        return Convert.ToBase64String(bytes);
                    }
                }
                if (timer.Elapsed - stableSince > TimeSpan.FromSeconds(12))
                    throw new InvalidOperationException("Codex 任务目录中的 result.png 不是完整的 PNG，请在聊天中确认已生成图片。");
            }
            catch (IOException) { /* A publishing writer can still hold its handle. */ }
        }
        throw new InvalidOperationException("等待 Codex 成图已超过 30 分钟。你仍可在 Codex 聊天中查看和保存作品。");
    }

    private static bool IsCompletePng(byte[] b)
    {
        byte[] signature = {137,80,78,71,13,10,26,10};
        byte[] end = {0,0,0,0,73,69,78,68,174,66,96,130};
        if (b.Length < 45) return false;
        for (int i = 0; i < signature.Length; i++) if (b[i] != signature[i]) return false;
        for (int i = 0; i < end.Length; i++) if (b[b.Length-end.Length+i] != end[i]) return false;
        if (b[12] != 'I' || b[13] != 'H' || b[14] != 'D' || b[15] != 'R') return false;
        uint w = BigEndian(b,16), h = BigEndian(b,20);
        if (w == 0 || h == 0 || w > 8192 || h > 8192 || (long)w*h > 20000000L) return false;
        try
        {
            using (var stream = new MemoryStream(b,false))
            using (var image = Image.FromStream(stream,false,true))
            using (var decoded = new Bitmap(image))
                return decoded.Width == w && decoded.Height == h && image.RawFormat.Guid == ImageFormat.Png.Guid;
        }
        catch (ArgumentException) { return false; }
        catch (OutOfMemoryException) { return false; }
        catch (ExternalException) { return false; }
    }

    private static uint BigEndian(byte[] b, int i)
    {
        return ((uint)b[i] << 24) | ((uint)b[i+1] << 16) | ((uint)b[i+2] << 8) | b[i+3];
    }

    private static void CheckParents(string directory)
    {
        for (var dir = new DirectoryInfo(directory); dir != null; dir = dir.Parent)
            if (!dir.Exists || (dir.Attributes & FileAttributes.ReparsePoint) != 0) throw UnsafeResult();
    }

    private static InvalidOperationException UnsafeResult()
    {
        return new InvalidOperationException("任务目录或结果文件已经改动，叠景无法从原任务位置取回图片。");
    }

    private static void CleanInputs(string directory)
    {
        try
        {
            if (!Directory.Exists(directory)) return;
            CheckParents(directory);
            foreach (string filename in ReferenceNames) RemoveInput(directory, filename);
            RemoveInput(directory, BriefName);
            RemoveInput(directory, DetachedMarker);
            if (Directory.GetFileSystemEntries(directory).Length == 0) Directory.Delete(directory, false);
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
        catch (InvalidOperationException) { }
    }

    private static void RemoveInput(string directory, string filename)
    {
        string path = Path.Combine(directory, filename);
        if (File.Exists(path) && (File.GetAttributes(path) & FileAttributes.ReparsePoint) == 0)
            File.Delete(path);
    }

    // Keep cancelled chats usable and remove only our staged inputs after a week
    // on the next handoff. The user's result and any other files stay in place.
    private static void CleanDetached(string parent)
    {
        if (!Directory.Exists(parent)) return;
        CheckParents(parent);
        foreach (string directory in Directory.EnumerateDirectories(parent))
        {
            Guid id;
            if (!Guid.TryParseExact(Path.GetFileName(directory), "N", out id)) continue;
            try
            {
                CheckParents(directory);
                var marker = new FileInfo(Path.Combine(directory, DetachedMarker));
                if (!marker.Exists || (marker.Attributes & FileAttributes.ReparsePoint) != 0 ||
                    marker.LastWriteTimeUtc > DateTime.UtcNow.AddDays(-7)) continue;
                CleanInputs(directory);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            catch (InvalidOperationException) { }
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct FileFacts
    {
        public uint Attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME Created, Accessed, Written;
        public uint Volume, SizeHigh, SizeLow, LinkCount, IndexHigh, IndexLow;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern uint GetFinalPathNameByHandle(SafeFileHandle file, StringBuilder path, uint capacity, uint flags);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetFileInformationByHandle(SafeFileHandle file, out FileFacts facts);

    private static void VerifyHandle(SafeFileHandle handle, string expected)
    {
        var name = new StringBuilder(4096);
        FileFacts facts;
        uint count = GetFinalPathNameByHandle(handle, name, (uint)name.Capacity, 0);
        if (count == 0 || count >= name.Capacity || !GetFileInformationByHandle(handle, out facts) || facts.LinkCount != 1)
            throw UnsafeResult();
        string resolved = name.ToString();
        if (resolved.StartsWith(@"\\?\", StringComparison.Ordinal)) resolved = resolved.Substring(4);
        if (!string.Equals(resolved, Path.GetFullPath(expected), StringComparison.OrdinalIgnoreCase)) throw UnsafeResult();
    }
}

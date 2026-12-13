using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

internal sealed class ImageJob
{
    public string scope { get; set; }
    public string op { get; set; }
    public string id { get; set; }
    public string task { get; set; }
    public string quality { get; set; }
    public string size { get; set; }
    public string prompt { get; set; }
    public string[] images { get; set; }
}

internal sealed class ImageJobException : Exception
{
    internal ImageJobException(string message) : base(message) { }
}

internal static class OpenAIImages
{
    private const string EditUri = "https://api.openai.com/v1/images/edits";
    private const string SceneUri = "https://api.openai.com/v1/images/generations";
    private const string ModelsUri = "https://api.openai.com/v1/models";
    private const string EditModel = "gpt-image-2.6-sunburst";
    private const string SceneModel = "gpt-image-2.6-flare";
    private const int MaxImage = 15 * 1024 * 1024;
    private const int MaxResponse = 40 * 1024 * 1024;
    internal const int MaxMessage = 64 * 1024 * 1024;

    internal static JavaScriptSerializer Json()
    {
        return new JavaScriptSerializer { MaxJsonLength = MaxMessage, RecursionLimit = 16 };
    }

    internal static HttpClient CreateClient()
    {
        return new HttpClient(new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false })
            { Timeout = Timeout.InfiniteTimeSpan };
    }

    private static string MakePrompt(ImageJob job)
    {
        string prefix = job.task == "blend"
            ? "请完成一张精细的人物入景成图。参考图1是构图底稿，请遵循人物的位置、相对大小、视角和画幅。参考图2是人物身份与画风参考，尽量保留脸型、五官、发型、服装和姿态。参考图3是场景，请维持其空间结构与氛围。只呈现一个最终场景，自然处理来光、暗面、轮廓光、遮挡、接触阴影与色温。"
            : "请生成一张可用于人物合成的独立场景背景。主体区域留出适当空间，设定自然可信的光源和景深。";
        return prefix + " 输出单张完整画面，避免额外的文字与水印。用户的创作要求：" + job.prompt.Trim();
    }

    private static HttpContent ReferencePart(string dataUrl, out string extension)
    {
        if (dataUrl == null) throw new ImageJobException("参考图没有准备好，请重新选择素材。");
        int comma = dataUrl.IndexOf(',');
        if (comma < 0 || comma > 35 || dataUrl.Length - comma - 1 > (MaxImage + 2) / 3 * 4)
            throw new ImageJobException("单张参考图最多为 15 MB，请缩小图片后再试。");
        string mime;
        switch (dataUrl.Substring(0, comma))
        {
            case "data:image/jpeg;base64": mime = "image/jpeg"; extension = ".jpg"; break;
            case "data:image/png;base64": mime = "image/png"; extension = ".png"; break;
            case "data:image/webp;base64": mime = "image/webp"; extension = ".webp"; break;
            default: throw new ImageJobException("请选择 PNG、JPEG 或 WebP 参考图。");
        }
        byte[] bytes;
        try { bytes = Convert.FromBase64String(dataUrl.Substring(comma + 1)); }
        catch (FormatException) { throw new ImageJobException("参考图未能解码，请重新选择素材。"); }
        bool valid = bytes.Length >= 12 && bytes.Length <= MaxImage;
        if (valid && extension == ".jpg") valid = bytes[0] == 255 && bytes[1] == 216 && bytes[2] == 255;
        if (valid && extension == ".png") valid = IsPng(bytes);
        if (valid && extension == ".webp") valid = Encoding.ASCII.GetString(bytes, 0, 4) == "RIFF" && Encoding.ASCII.GetString(bytes, 8, 4) == "WEBP";
        if (!valid) throw new ImageJobException("参考图的格式或大小无效，请重新选择素材。");
        var part = new ByteArrayContent(bytes);
        part.Headers.ContentType = new MediaTypeHeaderValue(mime);
        return part;
    }

    private static bool IsPng(byte[] b)
    {
        return b.Length >= 24 && b[0] == 137 && b[1] == 80 && b[2] == 78 && b[3] == 71 &&
            b[4] == 13 && b[5] == 10 && b[6] == 26 && b[7] == 10 && b[12] == 73 && b[13] == 72 && b[14] == 68 && b[15] == 82;
    }

    private static HttpRequestMessage Build(ImageJob job, string key, CancellationToken token)
    {
        if (job.task != "blend" && job.task != "scene") throw new ImageJobException("请选择创作方式。");
        if (String.IsNullOrWhiteSpace(job.prompt) || job.prompt.Length > 12000)
            throw new ImageJobException("请用 1 到 12000 个字描述希望生成的效果。");
        if (job.size != "1024x1024" && job.size != "1536x1024" && job.size != "1024x1536")
            throw new ImageJobException("请选择支持的画幅。");
        if (job.quality != "medium" && job.quality != "high") throw new ImageJobException("请选择标准或精细画质。");
        bool blend = job.task == "blend";
        if ((job.images == null ? 0 : job.images.Length) != (blend ? 3 : 0))
            throw new ImageJobException("人物入景需要构图、人物和背景三张参考图。");
        var fields = new Dictionary<string,string> {
            {"model",blend ? EditModel : SceneModel},
            {"quality",job.quality},{"size",job.size},{"prompt",MakePrompt(job)},{"output_format","png"}
        };
        var request = new HttpRequestMessage(HttpMethod.Post, blend ? EditUri : SceneUri);
        try
        {
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", key);
            if (blend)
            {
                var body = new MultipartFormDataContent();
                request.Content = body;
                foreach (var pair in fields) body.Add(new StringContent(pair.Value, Encoding.UTF8), pair.Key);
                string[] names = { "layout", "character", "scene" };
                for (int i = 0; i < names.Length; i++)
                {
                    token.ThrowIfCancellationRequested();
                    string extension;
                    var part = ReferencePart(job.images[i], out extension);
                    body.Add(part, "image[]", names[i] + extension);
                }
            }
            else request.Content = new StringContent(Json().Serialize(fields), Encoding.UTF8, "application/json");
            return request;
        }
        catch { request.Dispose(); throw; }
    }

    private sealed class ResultEntry { public string b64_json { get; set; } }
    private sealed class ResultError { public string code { get; set; } public string type { get; set; } }
    private sealed class ResultEnvelope { public ResultEntry[] data { get; set; } public ResultError error { get; set; } }
    private sealed class ModelEntry { public string id { get; set; } }
    private sealed class ModelEnvelope { public ModelEntry[] data { get; set; } public ResultError error { get; set; } }

    internal static async Task<string> CheckConnectionAsync(string key, CancellationToken token)
    {
        using (var client = CreateClient())
        using (var deadline = CancellationTokenSource.CreateLinkedTokenSource(token))
        using (var request = new HttpRequestMessage(HttpMethod.Get, ModelsUri))
        {
            deadline.CancelAfter(TimeSpan.FromSeconds(20));
            client.MaxResponseContentBufferSize = 2 * 1024 * 1024;
            if (String.IsNullOrWhiteSpace(key) || Array.Exists(key.ToCharArray(), c => c < 33 || c > 126))
                throw new ImageJobException("密钥格式不正确，请重新粘贴完整密钥。");
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", key);
            try
            {
                using (var reply = await client.SendAsync(request, deadline.Token).ConfigureAwait(false))
                {
                    string json = await reply.Content.ReadAsStringAsync().ConfigureAwait(false);
                    ModelEnvelope models = null;
                    try { models = Json().Deserialize<ModelEnvelope>(json); }
                    catch (ArgumentException) { }
                    catch (InvalidOperationException) { }
                    if (!reply.IsSuccessStatusCode)
                    {
                        if ((int)reply.StatusCode == 403 && (models == null || models.error == null ||
                            models.error.code != "unsupported_country_region_territory"))
                            throw new ImageJobException("已连到 OpenAI。该项目的模型列表查询被拒绝（HTTP 403），图片接口的权限需要单独核实。");
                        throw Failure((int)reply.StatusCode, models == null ? null : models.error);
                    }
                    if (models == null || models.data == null)
                        throw new ImageJobException("收到了回复，但没有读到 OpenAI 模型列表。请检查系统代理是否返回了登录页面。");
                    bool edit = Array.Exists(models.data, m => m != null && m.id == EditModel);
                    bool scene = Array.Exists(models.data, m => m != null && m.id == SceneModel);
                    return "已连接，密钥认证成功。人物融合模型" + (edit ? "可见" : "未列出") +
                        "，背景生成模型" + (scene ? "可见" : "未列出") + "。本次只查询模型，未生成图片。";
                }
            }
            catch (HttpRequestException error) { throw new ImageJobException(NetworkMessage(error)); }
        }
    }

    internal static string NetworkMessage(Exception error)
    {
        for (Exception inner = error; inner != null; inner = inner.InnerException)
        {
            var web = inner as WebException;
            if (web == null) continue;
            switch (web.Status)
            {
                case WebExceptionStatus.TrustFailure:
                    return "Windows 无法验证 OpenAI 连接的证书。请检查系统时间和网络代理的证书设置。";
                case WebExceptionStatus.SecureChannelFailure:
                    return "与 OpenAI 建立加密连接失败（TLS）。请保存工程、重新打开最新版叠景，再用“API 设置 → 测试连接”检查。";
                case WebExceptionStatus.NameResolutionFailure:
                case WebExceptionStatus.ProxyNameResolutionFailure:
                    return "无法解析 OpenAI 或系统代理的地址。请检查网络和代理设置。";
                case WebExceptionStatus.ConnectFailure:
                    return "无法连接到 OpenAI 或系统代理。请在“API 设置”中测试连接。";
                case WebExceptionStatus.Timeout:
                    return "等待 OpenAI 回复超时。请先检查请求记录，再决定是否重新生成。";
            }
        }
        return "与 OpenAI 的连接中断。请在“API 设置”中测试连接；如已提交生成，请先核对平台用量。";
    }

    private static ImageJobException Failure(int status, ResultError error)
    {
        string code = error == null ? "" : (error.code ?? error.type ?? "").ToLowerInvariant();
        if (code == "unsupported_country_region_territory")
            return new ImageJobException("OpenAI 返回地区不可用（HTTP " + status + "）。请核对 API 的地区支持范围。");
        if (code.Contains("quota") || code.Contains("billing") || status == 402)
            return new ImageJobException("这个 OpenAI 项目的 API 余额或预算不足，请在 OpenAI 平台查看账单。");
        if (code.Contains("moderation") || code.Contains("safety") || code.Contains("content_policy"))
            return new ImageJobException("服务未接受这次创作内容，请调整描述或参考图后重试。");
        if (status == 401) return new ImageJobException("OpenAI 未接受这把密钥（HTTP 401），请在 API 设置中重新填写。");
        if (status == 403 || status == 404 || code.Contains("model_not_found"))
            return new ImageJobException("当前项目没有此图像模型的访问权限，请检查 OpenAI 平台的项目权限、组织验证与可用地区。");
        if (status == 429) return new ImageJobException("请求过于频繁，请稍后再生成。");
        if (status == 400 || status == 413 || status == 422) return new ImageJobException("OpenAI 未接受这次请求，请检查素材、描述及模型权限。");
        return new ImageJobException("OpenAI 图像服务暂未完成请求（HTTP " + status + "），请稍后重试。");
    }

    internal static async Task<string> SendAsync(HttpClient client, ImageJob job, string key, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        using (var request = Build(job, key, token))
        using (var reply = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, token).ConfigureAwait(false))
        using (token.Register(reply.Dispose))
        using (var stream = await reply.Content.ReadAsStreamAsync().ConfigureAwait(false))
        using (var memory = new MemoryStream())
        {
            int limit = reply.IsSuccessStatusCode ? MaxResponse : 65536;
            var chunk = new byte[65536];
            int count;
            while ((count = await stream.ReadAsync(chunk, 0, chunk.Length, token).ConfigureAwait(false)) > 0)
            {
                if (memory.Length + count > limit) {
                    if (!reply.IsSuccessStatusCode) throw Failure((int)reply.StatusCode, null);
                    throw new ImageJobException("服务返回的图片超出了接收大小，请选择标准画质。");
                }
                memory.Write(chunk, 0, count);
            }
            token.ThrowIfCancellationRequested();
            ResultEnvelope data = null;
            try { data = Json().Deserialize<ResultEnvelope>(Encoding.UTF8.GetString(memory.GetBuffer(), 0, (int)memory.Length)); }
            catch (ArgumentException) { }
            catch (InvalidOperationException) { }
            if (!reply.IsSuccessStatusCode) throw Failure((int)reply.StatusCode, data == null ? null : data.error);
            if (data == null || data.data == null || data.data.Length == 0 || data.data[0] == null ||
                String.IsNullOrEmpty(data.data[0].b64_json))
                throw new ImageJobException("服务没有返回可用的图片，请检查 OpenAI 平台的请求记录。");
            string result = data.data[0].b64_json;
            byte[] bytes;
            try { bytes = Convert.FromBase64String(result); }
            catch (FormatException) { throw new ImageJobException("返回的图片数据不完整，请检查请求记录。"); }
            if (!IsPng(bytes)) throw new ImageJobException("返回的图片格式有误，请检查请求记录。");
            return result;
        }
    }
}

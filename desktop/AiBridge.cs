using System;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

internal sealed class AiBridge : IDisposable
{
    private readonly Form owner;
    private readonly Action<string> post;
    private readonly ApiKeyStore keys;
    private readonly HttpClient http = OpenAIImages.CreateClient();
    private readonly SemaphoreSlim parsing = new SemaphoreSlim(1, 1);
    private CancellationTokenSource active;
    private string activeId;
    private bool disposed;
    internal bool Busy { get { return active != null; } }

    internal AiBridge(Form owner, string directory, Action<string> post)
    {
        this.owner = owner; this.post = post; keys = new ApiKeyStore(directory);
    }

    private void Emit(object message)
    {
        if (!disposed && !owner.IsDisposed) post(OpenAIImages.Json().Serialize(message));
    }
    private void Status(string id)
    {
        string source;
        keys.Read(out source);
        Emit(new { scope = "ai", id, type = "status", configured = source != "none", source, codexAvailable = CodexHandoff.IsAvailable() });
    }

    internal async void Receive(string wire)
    {
        if (disposed || wire.Length > OpenAIImages.MaxMessage) return;
        // Preserve arrival order even when a large base64 message is decoded off the UI thread.
        await parsing.WaitAsync();
        try
        {
            ImageJob job = await Task.Run(() => OpenAIImages.Json().Deserialize<ImageJob>(wire));
            if (disposed || job == null || job.scope != "ai" || String.IsNullOrEmpty(job.id) || job.id.Length > 100) return;
            switch (job.op)
            {
                case "status": Status(job.id); break;
                case "settings": ApiKeySettings.Show(owner, keys); Status(job.id); break;
                case "cancel":
                    if (active != null && activeId == job.id) active.Cancel();
                    break;
                case "run":
                case "handoff":
                    Start(job);
                    break;
                default: Emit(new {scope="ai", job.id, type="error", message="无法识别这项创作操作。"}); break;
            }
        }
        catch (ArgumentException) { }
        catch (InvalidOperationException) { }
        finally { parsing.Release(); }
    }

    private async void Start(ImageJob job)
    {
        if (Busy)
        {
            Emit(new {scope="ai", job.id, type="error", message="已有一张图片正在生成，请等待完成或先取消。"});
            return;
        }
        bool handoff = job.op == "handoff";
        string source;
        string key = handoff ? "" : keys.Read(out source);
        if (!handoff && String.IsNullOrEmpty(key))
        {
            Emit(new {scope="ai", job.id, type="error", message="请先在 AI 设置中连接你的 OpenAI 项目。"});
            return;
        }
        using (var cancel = new CancellationTokenSource())
        using (var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancel.Token))
        {
            active = cancel; activeId = job.id;
            if (!handoff) deadline.CancelAfter(TimeSpan.FromMinutes(8));
            try
            {
                string output = await Task.Run(async delegate
                {
                    string image;
                    if (handoff)
                    {
                        Action waiting = delegate {
                            if (!disposed && owner.IsHandleCreated)
                                owner.BeginInvoke(new Action(delegate { if (activeId == job.id) Emit(new {scope="ai", job.id, type="waiting"}); }));
                        };
                        image = await CodexHandoff.RunAsync(job.task, job.prompt, job.size, job.quality, job.images, waiting, deadline.Token).ConfigureAwait(false);
                    }
                    else image = await OpenAIImages.SendAsync(http, job, key, deadline.Token).ConfigureAwait(false);
                    deadline.Token.ThrowIfCancellationRequested();
                    return OpenAIImages.Json().Serialize(new {scope="ai", job.id, type="result", image});
                });
                deadline.Token.ThrowIfCancellationRequested();
                if (!disposed && !owner.IsDisposed) post(output);
            }
            catch (Exception ex)
            {
                if (cancel.IsCancellationRequested)
                    Emit(new {scope="ai", job.id, type="cancelled"});
                else
                {
                    string message;
                    if (deadline.IsCancellationRequested)
                        message = "等待图片超过 8 分钟。请先到 OpenAI 平台查看此次请求，再决定是否重新生成。";
                    else if (ex is ImageJobException || (handoff && ex is InvalidOperationException))
                        message = ex.Message;
                    else if (!handoff && ex is HttpRequestException)
                        message = OpenAIImages.NetworkMessage(ex);
                    else message = handoff ? "没有收到 Codex 的成图，请查看刚才的创作聊天。" :
                        "未能收到 OpenAI 的完整回复。请检查网络，并在重新生成前查看平台用量。";
                    Emit(new {scope="ai", job.id, type="error", message});
                }
            }
            finally { active = null; activeId = null; }
        }
    }

    public void Dispose()
    {
        disposed = true;
        if (active != null) active.Cancel();
        http.Dispose();
    }
}

/* AI generation is opt-in. The desktop host owns credentials and cloud requests. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const native = window.chrome?.webview;
  const prompts = {
    blend: [
      ['发梢轮廓光','让朝向窗户的发梢有一点金色轮廓光，保留原来的五官、衣服和构图。'],
      ['柔和自然光','让人物自然融入环境光，肤色柔和，脸部与衣服的暗面有层次。']
    ],
    scene: [
      ['海边咖啡馆','海边的老咖啡馆，暖色窗光从左侧照进来，右侧留出放人物的位置。'],
      ['雨后的车站','傍晚雨后的安静车站，地面有细微反光，人物所在的前景留空。']
    ]
  };

  function setCaption(button, label) {
    const node = [...button.childNodes].find(n => n.nodeType === Node.TEXT_NODE && n.textContent.trim());
    if (node) node.textContent = label;
    else button.append(document.createTextNode(label));
  }
  function pngFromBase64(value) {
    if (typeof value !== 'string' || value.length === 0 || value.length > 90 * 1024 * 1024)
      throw new Error('返回的图片大小异常，请重新生成。');
    const parts = [];
    for (let i = 0; i < value.length; i += 65536) {
      const data = atob(value.slice(i,i+65536));
      const bytes = new Uint8Array(data.length);
      for (let j = 0; j < data.length; j++) bytes[j] = data.charCodeAt(j);
      parts.push(bytes);
    }
    return new Blob(parts,{type:'image/png'});
  }
  function stored(key,fallback) {
    try { return localStorage.getItem('diejing.'+key) || fallback; } catch { return fallback; }
  }
  function store(key,value) {
    try { localStorage.setItem('diejing.'+key,value); } catch { /* Session preferences still work. */ }
  }

  window.AIStudio = {create(editor) {
    let panel = 'manual', resultView = true, state;
    let configured = false, codexAvailable = false, checked = !native;
    let job = null, draft = null, preferencesRequest = null;
    let sourceAvailable = false;
    const drafts = {blend:'',scene:''};
    let task = 'blend';
    const choice = stored('provider','codex');
    $('aiProvider').value = choice === 'api' ? 'api' : 'codex';
    $('aiQuality').value = stored('quality','medium') === 'high' ? 'high' : 'medium';
    const chips = [...document.querySelectorAll('[data-ai-prompt]')];
    const locked = () => Boolean(job || draft);
    const activeResult = () => panel === 'ai' && resultView ? (draft?.asset || state?.aiResult || null) : null;
    function say(text) { $('aiStatus').textContent = text; }
    function request(data) { native.postMessage(JSON.stringify({scope:'ai',...data})); }
    function settings() {
      if (!native || locked()) return;
      preferencesRequest = crypto.randomUUID();
      request({op:'settings',id:preferencesRequest});
    }
    function sync(model, available) {
      sourceAvailable = available;
      if (state !== model) {
        if (model.aiResult && model.aiResult !== state?.aiResult) resultView = true;
        else if (state && !draft) resultView = false;
        state = model;
      }
      const isAi = panel === 'ai', isCodex = $('aiProvider').value === 'codex';
      $('aiPanel').hidden = !isAi;
      $('manualTab').hidden=!isAi;
      $('aiTab').hidden=isAi;
      document.body.classList.toggle('online',isAi);
      $('manualPanel').hidden = isAi;
      for (const [id,on] of [['aiTab',isAi],['manualTab',!isAi]]) {
        $(id).setAttribute('aria-selected',String(on));
        $(id).tabIndex=0;
      }
      $('manualTab').disabled = locked();
      $('aiCompareBar').hidden = !isAi || !(draft || model.aiResult);
      $('aiShowOriginal').setAttribute('aria-pressed',String(!resultView));
      $('aiShowResult').setAttribute('aria-pressed',String(resultView));
      $('aiShowResult').textContent = draft ? 'AI 结果' : '已存成图';
      $('aiResultActions').hidden = !draft;
      $('aiRun').hidden = !!job || !!draft;
      $('aiCancel').hidden = !job || job.demo || job.receiving || job.stopping;
      $('aiCancel').textContent = isCodex ? '停止等待' : '取消请求';
      $('aiAccept').disabled = $('aiDiscard').disabled = !available;
      setCaption($('aiAccept'),draft?.task === 'scene' ? '用作背景' : '采用成图');
      for (const el of [$('aiTask'),$('aiProvider'),$('aiPrompt'),$('aiQuality'),...chips]) el.disabled = locked();
      $('aiDemo').hidden = !editor.isExample() || locked() || task !== 'blend';
      $('aiDemo').disabled = !available;
      $('aiSettings').hidden = isCodex;
      $('aiSettings').disabled = !native || locked();
      $('aiQualityField').hidden = isCodex;
      const dormant = native && !checked && !preferencesRequest;
      $('aiRun').disabled = !available || !native || !!preferencesRequest || (checked && isCodex && !codexAvailable);
      setCaption($('aiRun'), dormant ? '启用联网创作' : isCodex ? '交给 Codex' : !configured ? '连接 OpenAI API' : (task === 'blend' ? '生成融合图' : '生成背景'));
      $('aiConnection').textContent = !native ? '在桌面版中连接 AI' : dormant ? '正在查看本机成图，联网创作未启用' : !checked ? '正在检查连接…' :
        isCodex ? (codexAvailable ? '本机 Codex 可用' : '本机未检测到 Codex，可选 OpenAI API') :
        (configured ? '已配置 OpenAI API 密钥' : '尚未配置 OpenAI API 密钥');
      const payload = task === 'blend' ? '构图、人物、场景和描述' : '场景描述';
      $('aiDisclosure').textContent = isCodex ? '将在 Codex 打开草稿。点发送后使用你的 Codex 额度，完成后在这里查看。' :
        '点击生成会把' + payload + '发送至 OpenAI，并按 API 用量计费。';
      if (task === 'blend') $('aiTaskHint').textContent = model.aiResult && resultView && !draft
        ? '可以在这张 AI 成图上继续改。切换到“原构图”可从素材重新融合。'
        : '保留当前构图，让人物和场景共享同一束光。';
    }
    function updateTask(next) {
      drafts[task] = $('aiPrompt').value;
      task = next;
      $('aiPrompt').value = drafts[next];
      $('aiPromptLabel').textContent = next === 'blend' ? '想要什么效果？' : '想生成怎样的场景？';
      $('aiTaskHint').textContent = next === 'blend' ? '保留当前构图，让人物和场景共享同一束光。' : '先生成一张空场景，满意后放到人物身后。';
      $('aiPrompt').placeholder = next === 'blend' ? '例如，让左边的窗光落在发梢，脸上的暗面柔和一点。' : '例如，雨后的车站，左侧路灯亮起，前景留给人物。';
      chips.forEach((chip,i) => { const [title,text] = prompts[next][i]; chip.textContent = title; chip.dataset.aiPrompt = text; });
    }
    function switchPanel(next) {
      if (next === 'manual' && locked()) return;
      panel = next;
      if(panel==='ai'&&native&&!checked&&!preferencesRequest) {
        preferencesRequest=crypto.randomUUID();request({op:'status',id:preferencesRequest});
      }
      editor.sync();
    }
    $('aiTab').onclick = () => switchPanel('ai');
    $('manualTab').onclick = () => switchPanel('manual');
    $('aiShowOriginal').onclick = () => { resultView = false; editor.sync(); };
    $('aiShowResult').onclick = () => { resultView = true; editor.sync(); };
    $('aiProvider').onchange = () => { store('provider',$('aiProvider').value); say(''); editor.sync(); };
    $('aiQuality').onchange = () => store('quality',$('aiQuality').value);
    $('aiTask').onchange = () => { updateTask($('aiTask').value); say(''); editor.sync(); };
    chips.forEach(chip => chip.onclick = () => { $('aiPrompt').value = chip.dataset.aiPrompt; $('aiPrompt').focus(); });
    $('aiSettings').onclick = settings;
    $('aiRun').onclick = async () => {
      if (!native || locked() || !sourceAvailable) return;
      if (!checked) { switchPanel('ai'); return; }
      const isCodex = $('aiProvider').value === 'codex';
      if (!isCodex && !configured) { settings(); return; }
      const prompt = $('aiPrompt').value.trim() || (task === 'blend'
        ? '保留人物五官、服装、原画风与构图，按场景光源自然融合，协调暗面、发梢轮廓光与色温。'
        : '安静的海边咖啡馆，左窗透入黄昏的光，前景留出人物的位置。');
      const current = {id:crypto.randomUUID(),task,prompt,provider:isCodex?'codex':'api'};
      job = current;
      say(task === 'blend' ? '正在准备参考图…' : '正在准备场景描述…');
      editor.sync();
      try {
        const payload = await editor.references(task);
        if (job !== current) return;
        current.sent = true;
        say(isCodex ? '正在打开 Codex 草稿…' : 'OpenAI 正在生成图片，请稍候。');
        request({id:current.id,op:isCodex ? 'handoff' : 'run',task,prompt,quality:$('aiQuality').value,...payload});
      } catch (error) { if (job === current) { job = null; say(error.message || '准备素材失败。'); editor.sync(); } }
    };
    $('aiCancel').onclick = () => {
      if (!job || job.receiving) return;
      if (job.sent) {
        job.stopping = true;
        say(job.provider === 'codex' ? '正在停止等待…' : '正在取消请求…');
        request({op:'cancel',id:job.id});
      } else { job = null; say('已取消准备。'); }
      editor.sync();
    };
    $('aiDemo').onclick = async () => {
      if (locked() || !sourceAvailable || !editor.isExample()) return;
      job = {demo:true};
      editor.sync();
      try {
        const response = await fetch('assets/window-ai.png');
        if (!response.ok) throw new Error('读不到内置 AI 示例。');
        const asset = await editor.readPhoto(await response.blob(),'窗边逆光 · AI 示例');
        draft = {asset,task:'blend',prompt:'保留原人物和构图，让窗光照亮发梢并协调脸部暗面。'};
        resultView = true;
        say('这是已生成的内置示例，可切换“原构图”查看变化。');
      } catch (error) { say(error.message); }
      finally { job = null; editor.sync(); }
    };
    $('aiDiscard').onclick = () => {
      if (!draft) return;
      draft = null; resultView = false; say('已放弃本次候选图，原素材仍可编辑。'); editor.sync();
    };
    $('aiAccept').onclick = () => {
      if (!draft || !sourceAvailable) return;
      const accepted = draft;
      draft = null;
      resultView = accepted.task === 'blend';
      accepted.asset.prompt = accepted.prompt;
      editor.accept(accepted.asset,accepted.task);
      say(accepted.task === 'scene' ? '背景已换好。可继续摆放人物或生成融合图。' : '成图已采用，可以导出或保存工程。');
    };
    native?.addEventListener('message',async e => {
      const data = e.data;
      if (data?.scope !== 'ai') return;
      if (data.type === 'status' && data.id === preferencesRequest) {
        preferencesRequest = null;
        checked = true;
        configured = data.configured === true; codexAvailable = data.codexAvailable === true;
        if (!codexAvailable && $('aiProvider').value === 'codex') $('aiProvider').value = 'api';
        editor.sync(); return;
      }
      if (data.id === preferencesRequest && data.type === 'error') {
        preferencesRequest = null; checked = true; say(data.message || '无法读取连接设置。'); editor.sync(); return;
      }
      const current = job;
      if (!current || data.id !== current.id) return;
      if (current.stopping) {
        if (data.type === 'waiting') return;
        job = null;
        say(current.provider === 'codex' ? '已停止等待，已发送的创作仍可在 Codex 中查看。' : '已取消等待。已经开始的云端请求可能仍计费。');
        editor.sync(); return;
      }
      if (data.type === 'waiting') { say(data.message || '请在 Codex 的草稿中点“发送”。成图准备好后会回到这里。'); return; }
      if (data.type === 'result') {
        if (current.receiving) return;
        current.receiving = true; editor.sync();
        try {
          const asset = await editor.readPhoto(pngFromBase64(data.image),current.task === 'blend' ? 'AI 人物成图' : 'AI 场景背景');
          if (job !== current) return;
          draft = {asset,task:current.task,prompt:current.prompt};
          resultView = true;
          say('已生成。可以对比、直接导出，或采用后保存工程。');
        } catch (err) { say('成图读取失败。' + (err.message || '')); }
      } else if (data.type === 'error' || data.type === 'cancelled') say(data.message || '生成未完成。');
      else return;
      job = null; editor.sync();
    });
    updateTask('blend');

    return {sync,activeResult,locked,isOnline:()=>panel==='ai'&&!!(checked||preferencesRequest),savedPanel:()=>panel==='ai'&&!checked&&!preferencesRequest,local:()=>switchPanel('manual'), hasDraft:() => !!draft, busy:() => !!job,
      opened(model, showResult) {
        state = model;
        panel = model.aiResult && showResult!==false ? 'ai' : 'manual';
        resultView = !!model.aiResult && showResult !== false;
        say('');
        if (model.aiResult) { $('aiTask').value = 'blend'; updateTask('blend'); $('aiPrompt').value = model.aiResult.prompt || ''; }
      }
    };
  }};
})();


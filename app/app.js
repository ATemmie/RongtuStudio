(() => {
  'use strict';
  const $=id=>document.getElementById(id);
  const all=selector=>[...document.querySelectorAll(selector)];
  const canvas=$('previewCanvas'),wrap=$('canvasWrap'),paper=$('paper');
  const native=window.chrome?.webview;
  const K=window.SceneKit,Engine=window.BlendEngine,V=window.LocalVision;
  const {clamp}=K;
  const identity=()=>({x:0,y:0,scale:1,flip:false,rotation:0});
  const initialSettings=()=>K.preset({
    aspect:'base',mode:'portrait',portrait:window.ProjectFile.portraitDefaults(),
    position:.5,softness:.6,opacity:1,invert:false,
    baseTransform:identity(),topTransform:identity(),strokes:[]
  },'natural');
  let model={base:null,top:null,settings:initialSettings()};
  let savedModel=model,ai,example,drafts;
  const past=[],future=[];
  let selected='top',tool='move',panel='light',brush=.095,frontErase=false;
  let importing=false,writing=false,drawing=null,rangeEdit=null,wheelTimer,queued=false,lastDirty;
  let toneKind='bright',tonePower=.28;
  let comparing=false,holding=false,split=.5,renderedSize='',zoom=1,panX=0,panY=0,fit=1,dragCount=0;
  let mapState=null,toastTimer,looksTimer,lastLooks,autoPulse,panning=null;
  const ring=document.createElement('div');
  ring.setAttribute('aria-hidden','true');
  Object.assign(ring.style,{position:'fixed',border:'1px solid #fff',boxShadow:'0 0 0 1px #202020',
    borderRadius:'50%',pointerEvents:'none',zIndex:5,transform:'translate(-50%,-50%)',display:'none'});
  document.body.append(ring);
  const ready=()=>!!(model.base&&model.top);
  const locked=()=>!!(importing||writing||drawing||ai?.locked());
  const disabled=()=>locked()||!ready()||!!ai?.activeResult();
  const person=()=>model.settings.mode==='portrait';
  const painting=()=>['hide','restore','front','tone'].includes(tool);
  const brushSpace=()=>tool==='tone'?'tone':tool==='front'?'scene':person()?'subject':undefined;
  const pointing=()=>['light','face'].includes(tool);
  const pressed=(el,on)=>el.setAttribute('aria-pressed',String(on));
  function status(text){$('statusText').textContent=text;$('statusText').title=text}
  function notify(message,duration=2200){
    clearTimeout(toastTimer);const el=$('toast');el.textContent=message;el.hidden=false;
    toastTimer=setTimeout(()=>el.hidden=true,duration);
  }
  function report(error){
    if(error?.name==='AbortError'){status('已取消处理，原有画面已保留。');return}
    const message=error?.message||'未能完成操作，请再试一次。';status(message);alert(message);
  }
  function showBusy(step) {
    const tasks={
      loading:['正在准备立绘精抠','本机处理，图片不会上传。'],
      running:['正在分离人物和背景','复杂立绘需要几秒钟，移动和调光时会复用这次结果。'],
      quick:['正在识别人像','正在整理人物边缘。'],
      export:['正在生成图片','按选定尺寸绘制光影和细节。'],
      save:['正在保存工程','准备图片与编辑记录。']
    };
    const t=tasks[step];$('busyCard').hidden=!t;
    if(!t||['export','save'].includes(step)){$('busyThumb').hidden=true;$('busyThumb').removeAttribute('src')}
    if(t){$('busyTitle').textContent=t[0];$('busyText').textContent=t[1];$('stopImport').hidden=!['loading','running'].includes(step)}
  }
  $('stopImport').onclick=()=>V.cancel();
  function dims(value=model){
    const b=value.base,w=b?.width||1536,h=b?.height||1024;
    const ratios={base:w/h,square:1,landscape:1.5,portrait:2/3,wide:16/9,story:9/16,post:4/5,four:4/3};
    const ratio=ratios[value.settings.aspect]||w/h,edge=Math.min(4096,Math.max(w,h));
    return {width:Math.max(1,Math.round(ratio>=1?edge:edge*ratio)),height:Math.max(1,Math.round(ratio>=1?edge/ratio:edge))};
  }
  function renderDoc(value=model){
    const s=value.settings,base=value.base?.image,top=value.top?.image;
    const cut=window.SubjectMatte.get(value.top,s.portrait.cutout);
    const doc={...s,...dims(value),base,top,portraitMask:cut?.mask,matteKey:cut?.key,
      baseDepth:V.peek(base),topDepth:V.peek(top,cut?.mask||null),
      mode:['horizontal','vertical'].includes(s.mode)?'linear':s.mode,angle:s.mode==='vertical'?90:0};
    if(doc.studio?.autoFront)doc.studio={...doc.studio,overlap:K.automaticOverlap(doc)};
    return doc;
  }
  function statusEngine(){
    const online=ai?.isOnline();
    const text=online?'联网创作':window.StudioLight.fallback?'本机兼容模式':mapState?.pending?'本机分析光影…':
      mapState?.failed?'基础光影':'本机处理';
    $('engineState').textContent=text;
    $('engineState').title=mapState?.failed?'未能读取完整深度信息，仍可继续调整本机光影。':'图片在这台电脑上处理';
    $('overlap').disabled=!mapState?.background;
    $('autoFront').disabled=!mapState?.background;
    const depth=renderDoc().studio;
    $('autoFront').lastChild.textContent=depth?.overlap?'取消自动遮挡':'识别近处遮挡';
    if(depth&&rangeEdit?.id!=='overlap')updateSlider('overlap',depth.overlap);
    $('depthHint').textContent=mapState?.pending?'正在分析场景远近…':!mapState?.background?'可以用「前景」把桌沿、树枝等画到人物前面。':
      '向右拖动，让近处的景物挡住人物。也可以用「前景」直接涂出桌沿、树枝等细节。';
  }
  function ensureDepth(){
    if(!ready()||!person()||!model.settings.studio){mapState=null;statusEngine();return Promise.resolve()}
    const d=renderDoc(),mask=d.portraitMask||null;
    if(mapState&&mapState.base===d.base&&mapState.top===d.top&&mapState.mask===mask){statusEngine();return mapState.promise}
    const job={base:d.base,top:d.top,mask,pending:!d.baseDepth||!d.topDepth,background:!!d.baseDepth};
    mapState=job;statusEngine();
    job.promise=Promise.all([V.depth(d.base),V.depth(d.top,mask)]).then(([base,top])=>{
      if(job!==mapState)return;
      job.pending=false;job.failed=!base||!top;job.background=!!base;
      statusEngine();repaint();queueLooks(true);
      if($('looksDialog').open)drawLooks(true);
      if($('exportDialog').open)exportPreview();
    });
    return job.promise;
  }
  function renderFrame(target,doc,result,before=false) {
    if(result){
      const ctx=target.getContext('2d');ctx.clearRect(0,0,target.width,target.height);
      ctx.imageSmoothingQuality='high';ctx.drawImage(result.image,0,0,target.width,target.height);
    }else if(before&&doc.mode!=='portrait')Engine.render(target,doc,{solo:'base'});
    else if(before&&!doc.studio)Engine.render(target,{...doc,portrait:{...doc.portrait,ambient:0,shadow:0,rim:0}});
    else Engine.render(target,doc,{before});
  }
  function applyPan(){
    const dx=Math.max(0,(paper.offsetWidth-wrap.clientWidth)/2);
    const dy=Math.max(0,(paper.offsetHeight-wrap.clientHeight)/2);
    panX=clamp(panX,-dx,dx);panY=clamp(panY,-dy,dy);
    paper.style.setProperty('--pan-x',panX+'px');paper.style.setProperty('--pan-y',panY+'px');
  }
  function setZoom(n,pivot) {
    const next=clamp(n,.35,6);
    const rect=wrap.getBoundingClientRect();
    const dx=pivot?pivot.clientX-rect.left-rect.width/2:0;
    const dy=pivot?pivot.clientY-rect.top-rect.height/2:0;
    panX=dx+(panX-dx)*next/zoom;panY=dy+(panY-dy)*next/zoom;
    zoom=next;
    if(zoom<=1)panX=panY=0;
    repaint();
  }
  function fitView(){setZoom(1)}
  function setSplit(n){
    split=clamp(n,.015,.985);
    paper.style.setProperty('--split',split*100+'%');
    $('splitLine').setAttribute('aria-valuenow',String(Math.round(split*100)));
  }
  function preview() {
    queued=false;
    if(!ready())return;
    const doc=renderDoc(),result=ai?.activeResult(),display=result||doc;
    doc.liveStroke=!!drawing?.stroke;
    fit=Math.min(wrap.clientWidth/display.width,wrap.clientHeight/display.height);
    if(!(fit>0))return;
    const cw=Math.max(1,Math.floor(display.width*fit*zoom)),ch=Math.max(1,Math.floor(display.height*fit*zoom));
    const cap=window.StudioLight.fallback?(drawing||rangeEdit?720:1600):zoom>1.05?4096:2400;
    const density=Math.min(devicePixelRatio||1,2,cap/Math.max(cw,ch));
    const pw=Math.max(1,Math.round(cw*density)),ph=Math.max(1,Math.round(ch*density));
    const key=[cw,ch,pw,ph].join();
    if(key!==renderedSize){
      paper.style.width=canvas.style.width=cw+'px';paper.style.height=canvas.style.height=ch+'px';
      canvas.width=pw;canvas.height=ph;renderedSize=key;
    }
    applyPan();
    const show=!!(!result&&!holding&&(comparing||autoPulse));
    $('splitBefore').hidden=!show;$('splitLabels').hidden=$('splitLine').hidden=!show||!!autoPulse;
    if(show){
      const before=$('beforeCanvas');
      if(before.width!==pw||before.height!==ph){before.width=pw;before.height=ph;}
      renderFrame(before,doc,null,true);
    }
    renderFrame(canvas,doc,result,!result&&holding);
    $('zoomLabel').textContent=Math.round(fit*zoom*100)+'%';
    $('canvasSize').textContent=display.width+' × '+display.height;
    $('facePin').hidden=tool!=='face'||!!result||holding;
    $('lightPin').hidden=tool!=='light'||!!result||holding;
    if(!result&&pointing()&&doc.studio&&person()){
      const L=window.StudioLight.layout(doc,Engine.drawStroke);
      const pin=$(tool+'Pin'),point=tool==='light'?L.light.point:L.light.faceDoc;
      pin.style.left=point.x*100+'%';pin.style.top=point.y*100+'%';
    }
    paintHandles();
    if(window.StudioLight.fallback)statusEngine();
  }
  function repaint(){if(!queued){queued=true;requestAnimationFrame(preview)}}
  function initLooks() {
    for(const id of ['looks','largeLooks']){
      for(const st of K.looks){
        const btn=document.createElement('button');btn.className='look';btn.dataset.style=st.id;
        btn.innerHTML='<canvas width="1" height="1"></canvas><span>'+st.label+'</span><i><svg class="icon" aria-hidden="true"><use href="#i-check"/></svg></i>';
        btn.onclick=()=>{
          if(id==='largeLooks')$('looksDialog').close();
          applyLook(st.id);
        };
        $(id).append(btn);
      }
    }
  }
  function drawLooks(large=false) {
    if(!person()||!ready()||ai?.isOnline()||drawing)return;
    const doc=renderDoc(),ratio=doc.width/doc.height,long=large?620:260;
    const w=Math.max(1,Math.round(long*Math.min(1,ratio))),h=Math.max(1,Math.round(long*Math.min(1,1/ratio)));
    const t=K.transform(doc.top,doc.topTransform,doc.width,doc.height);
    const box=K.subject(doc,Engine.drawStroke).box;
    const center=t.forward(box.face.x,box.face.y);
    for(const btn of $(large?'largeLooks':'looks').children){
      const c=btn.querySelector('canvas');
      c.width=w;c.height=h;
      const x=K.preset(doc,btn.dataset.style);
      Engine.render(c,x);
      const target=large?.5:clamp(.5+(center.x-.5)*1.5,.12,.88);
      c.style.objectPosition=(100*target)+'% '+(100*clamp(center.y,.18,.66))+'%';
      if(large)btn.style.aspectRatio=String(clamp(ratio,.83,2.1));
    }
  }
  function queueLooks(force=false){
    if(!ready()||!person()||importing||drawing||rangeEdit||ai?.isOnline())return;
    const s=model.settings;
    const signature=[model.base,model.top,s.aspect,s.topTransform,s.baseTransform,s.strokes,s.portrait.light,
      s.portrait.cutout,s.studio?.focus,s.studio?.point,s.studio?.overlap,s.opacity,!!s.studio];
    if(!force&&lastLooks?.every((v,i)=>signature[i]===v))return;
    clearTimeout(looksTimer);
    looksTimer=setTimeout(()=>{
      if(!drawing&&!rangeEdit&&person()&&!ai?.isOnline()){drawLooks();lastLooks=signature}
    },force?35:130);
  }
  function updateSlider(id,n) {
    const input=$(id),rot=id==='rotation',rounded=Math.round(n*(rot?1:100));
    input.value=rounded;input.style.setProperty('--fill',(100*(rounded-Number(input.min))/(Number(input.max)-Number(input.min)))+'%');
    $(id+'Value').textContent=(+input.min<0&&rounded>0?'+':'')+rounded+(rot?'°':'%');
  }
  function editPanel(name,scroll=false) {
    if(!person()&&!['light','place'].includes(name))name='light';
    panel=name;
    all('[data-page]').forEach(el=>el.hidden=el.dataset.page!==name||(!person()&&name==='light'));
    all('[data-edit]').forEach(el=>{
      const active=el.dataset.edit===name;
      el.setAttribute('aria-selected',String(active));el.tabIndex=active?0:-1;
      if(el.dataset.edit==='light')el.textContent=person()?'光影':'融合';
    });
    $('photoSettings').hidden=person()||name!=='light';
    if(scroll){
      const scroller=$('manualPanel'),tabs=document.querySelector('.editTabs');
      const bottom=tabs.getBoundingClientRect().bottom,available=scroller.getBoundingClientRect().bottom-bottom;
      if(innerWidth<=704)tabs.scrollIntoView({block:'start',behavior:'smooth'});
      else if(available<Math.min(360,document.querySelector('.edit-body').scrollHeight))scroller.scrollTo({top:scroller.scrollTop+bottom-scroller.getBoundingClientRect().top-tabs.offsetHeight,behavior:'smooth'});
    }
  }
  function sync(){
    const s=model.settings,p=s.portrait,g=s.studio||K.defaults(),has=ready();
    ai?.sync(model,has&&!importing&&!writing&&!drawing);
    const isPerson=person(),hard=!!(ai?.locked()||writing||importing),result=!!ai?.activeResult();
    const online=!!ai?.isOnline();
    if(result||!isPerson&&['light','face','front','tone'].includes(tool))tool='move';
    if(result||ai?.locked()){holding=false;comparing=handles=false}
    document.body.classList.toggle('portrait',isPerson);
    document.body.classList.toggle('legacy',!s.studio);
    document.querySelector('.source-panel').inert=hard;
    $('manualPanel').inert=hard;
    document.querySelector('.tools').inert=hard||result;
    document.querySelector('.mode-nav').inert=hard||result;
    $('aspect').disabled=hard||result;
    $('compare').disabled=hard||result||!has;
    pressed($('compare'),comparing);
    pressed($('transformToggle'),handles);
    for(const id of ['draftLibrary','openProject'])$(id).disabled=hard;
    $('saveProject').disabled=!has||hard;
    $('export').disabled=!has||writing||importing||!!ai?.busy();
    $('confirmExport').disabled=writing||importing;
    $('undo').disabled=!past.length||hard;
    $('redo').disabled=!future.length||hard;
    $('swapLayers').disabled=!has||importing;
    $('portraitSettings').hidden=!isPerson;
    $('photoModes').hidden=isPerson;
    $('panelTitle').textContent=online?'联网创作':ai?.savedPanel()?'已存成图':isPerson?'光影与风格':'渐变拼图';
    pressed($('portraitMode'),isPerson);pressed($('sceneryMode'),!isPerson);
    $('legacyHint').hidden=!!s.studio;
    $('baseHeading').textContent=isPerson?'场景背景':'底图';
    $('topHeading').textContent=isPerson?'人物素材':'叠图';
    $('importBase').querySelector('span').textContent=isPerson?'换背景':'换底图';
    $('importTop').querySelector('span').textContent=isPerson?'换人物':'换叠图';
    $('importBase').title=isPerson?'更换场景背景':'更换底图';
    $('importTop').title=isPerson?'更换人物素材':'更换叠图';
    $('lightDirection').value=s.studio?.point?'manual':p.light;
    $('cutout').value=p.cutout;
    $('cutoutHint').textContent=window.SubjectMatte.get(model.top,p.cutout)?.note||(importing?'正在准备素材…':'');
    for(const id of ['shadow','ambient','rim'])updateSlider(id,p[id]);
    for(const [id,v] of Object.entries(g))if(typeof v==='number')updateSlider(id,v);
    for(const layer of ['base','top']){
      const asset=model[layer];pressed($(layer+'Card'),layer===selected);
      const choice=document.querySelector('[data-layer-choice="'+layer+'"]');
      pressed(choice,layer===selected);
      choice.textContent=layer==='base'?(isPerson?'背景':'底图'):(isPerson?'人物':'叠图');
      if(!asset)continue;
      if($(layer+'Thumb').getAttribute('src')!==asset.thumb)$(layer+'Thumb').src=asset.thumb;
      $(layer+'Name').textContent=asset.name;
      $(layer+'Meta').textContent=asset.width+' × '+asset.height;
      $(layer+'Card').title='选择'+$(layer+'Heading').textContent+' · '+asset.name+'  '+$(layer+'Meta').textContent;
    }
    all('[data-mode]').forEach(b=>pressed(b,s.mode===b.dataset.mode));
    all('[data-style]').forEach(b=>pressed(b,s.studio?.style===b.dataset.style));
    all('[data-tool]').forEach(b=>pressed(b,b.dataset.tool===tool));
    $('aspect').value=s.aspect;$('invert').checked=s.invert;$('invert').disabled=s.mode==='overlay';
    for(const id of ['position','softness','opacity']){
      $(id).disabled=id!=='opacity'&&s.mode==='overlay';updateSlider(id,s[id]);
    }
    document.querySelector('label[for="position"]').textContent=s.mode==='radial'?'中心范围':'过渡位置';
    const tr=s[selected+'Transform'];
    updateSlider('scale',tr.scale);updateSlider('rotation',tr.rotation||0);
    pressed($('mirror'),!!tr.flip);
    updateSlider('brushSize',brush);
    $('brushBar').hidden=!painting()||hard||result;
    $('pointBar').hidden=!pointing()||hard||result;
    $('pointMessage').textContent=tool==='face'?'点脸颊中心，设定提亮区域':'在画面上拖动光源';
    $('autoPoint').textContent=tool==='face'?'自动定位':'跟随场景';
    const tone=tool==='tone';
    $('brushAction').textContent=tone?'提亮':tool==='front'?'盖到前面':'擦除';
    $('brushOpposite').textContent=tone?'压暗':tool==='front'?'擦回':'恢复';
    $('neutralBrush').hidden=$('tonePower').hidden=!tone;
    $('tonePower').textContent=tonePower<.3?'柔和':tonePower<.6?'适中':'强烈';
    const alt=tool==='front'?frontErase:tool==='restore';
    pressed($('brushAction'),tone?toneKind==='bright':!alt);pressed($('brushOpposite'),tone?toneKind==='dark':alt);
    pressed($('neutralBrush'),toneKind==='neutral');
    const space=brushSpace();
    $('resetBrush').disabled=!s.strokes.some(stroke=>stroke.space===space);
    const target=isPerson?(selected==='top'?'人物':'背景'):(selected==='top'?'叠图':'底图');
    const hints={tone:'在人物上涂抹来调整局部明暗',move:'拖动'+target+'，滚轮调整大小',front:frontErase?'涂抹移走前景遮挡':'涂出挡在人物前面的景物',
      light:'点击或拖动，改变来光方向',face:'点击人物的面部',hide:'涂掉多余的区域',restore:'涂抹恢复原图细节'};
    $('toolHint').textContent=result?'正在查看已生成的成图':comparing?'拖动分界线查看前后变化':hints[tool];
    canvas.style.cursor=result||hard?'default':comparing?'ew-resize':tool==='move'?(drawing?'grabbing':'grab'):'crosshair';
    if(!painting())ring.style.display='none';
    editPanel(panel==='finish'&&!s.studio?'light':panel);
    const dirty=savedModel!==model||!!ai?.locked();
    if(dirty!==lastDirty){native?.postMessage(dirty?'edited':'saved');lastDirty=dirty}
    ensureDepth();repaint();queueLooks();
  }
  function trimHistory() {
    // Share source bitmaps between edits. Release old full-size imports under memory pressure.
    while (past.length > 32) past.shift();
    const seen = new Set();
    let bytes = 0;
    for (const state of [model, ...past.slice().reverse()]) {
      for (const asset of [state.base,state.top,state.aiResult]) {
        if (!asset || seen.has(asset)) continue;
        seen.add(asset);
        bytes += asset.image.width * asset.image.height * 4 + asset.blob.size;
      }
      if (bytes > 280 * 1024 * 1024) {
        const i = past.indexOf(state);
        if (i >= 0) past.splice(0, i + 1);
        break;
      }
    }
  }
  function remember(previous){
    if(previous===model)return;
    past.push(previous);future.length=0;trimHistory();
    drafts?.schedule(model);
  }
  function commit(next,message) {
    finishRange();
    const previous=model;model=next;remember(previous);sync();
    if(message)status(message);
  }
  function edit(patch,message) {
    if(disabled())return;
    commit({...model,settings:{...model.settings,...patch}},message);
  }
  const studioEdit=(patch,msg)=>edit({studio:{...(model.settings.studio||K.defaults()),...patch}},msg);
  async function prepareSubject(value) {
    if(value.settings.mode==='portrait'&&value.top){
      $('busyThumb').src=value.top.thumb;$('busyThumb').hidden=false;
      if(value.settings.studio&&value.base)V.depth(value.base.image);
      return window.SubjectMatte.prepare(value.top,value.settings.portrait.cutout,{legacy:!value.settings.studio,progress:showBusy});
    }
    return '';
  }
  function place(value){
    const doc=renderDoc(value),box=K.subject(doc,Engine.drawStroke).box;
    return K.autoPlace(doc,box);
  }
  async function preparedChange(next,message,fitTop=false){
    if(disabled())return;
    finishRange();importing=true;sync();
    try{
      const note=await prepareSubject(next);
      if(fitTop&&next.settings.mode==='portrait')next.settings.topTransform=place(next);
      commit(next,message||note);
    }catch(e){report(e)}
    finally{importing=false;showBusy();sync()}
  }
  function undo(redo=false){
    finishRange();if(locked())return;
    const from=redo?future:past,to=redo?past:future;
    if(!from.length)return;
    to.push(model);model=from.pop();
    drafts?.schedule(model);
    sync();status(redo?'已重做一步':'已撤销一步');
  }
  async function readPhoto(blob, name) {
    if (!blob.size || blob.size > 64 * 1024 * 1024) throw new Error('单张图片需要小于或等于 64 MB。');
    const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
    const tag = String.fromCharCode(...head);
    let mime;
    if (head[0] === 255 && head[1] === 216 && head[2] === 255) mime = 'image/jpeg';
    else if (head[0] === 137 && tag.slice(1,4) === 'PNG') mime = 'image/png';
    else if (tag.startsWith('RIFF') && tag.slice(8,12) === 'WEBP') mime = 'image/webp';
    else if (tag.startsWith('BM')) mime = 'image/bmp';
    else throw new Error('请选择 JPG、PNG、WebP 或 BMP 图片。');
    const file = blob.type === mime ? blob : blob.slice(0, blob.size, mime);
    const url = URL.createObjectURL(file);
    try {
      const photo = new Image();
      photo.src = url;
      try { await photo.decode(); } catch { throw new Error('读不到这张图片的内容，请换一张图片试试。'); }
      const w = photo.naturalWidth, h = photo.naturalHeight;
      if (!w || !h || w * h > 125000000) throw new Error('这张图片太大，请先缩小到 1.25 亿像素以内。');
      const image = document.createElement('canvas');
      const fit = Math.min(1, 4096 / Math.max(w, h));
      image.width = Math.max(1, Math.round(w * fit));
      image.height = Math.max(1, Math.round(h * fit));
      const ctx = image.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(photo, 0, 0, image.width, image.height);
      const small = document.createElement('canvas');
      const ratio = Math.min(1, 420 / Math.max(image.width, image.height));
      small.width = Math.max(1, Math.round(image.width * ratio));
      small.height = Math.max(1, Math.round(image.height * ratio));
      small.getContext('2d').drawImage(image, 0, 0, small.width, small.height);
      return {name: name.slice(0,255), image, blob: file, width:w, height:h, thumb:small.toDataURL('image/webp', .83)};
    } finally { URL.revokeObjectURL(url); }
  }

  function selectLayer(layer) {
    if(locked())return;
    finishRange();selected=layer;tool='move';stopComparison();handles=panel==='place';
    if(ai?.activeResult())ai.local();
    sync();
  }
  async function importFiles(entries,selectAfter,loose=false) {
    if(locked()||!entries.length)return;
    finishRange();importing=true;sync();status('正在读取图片…');
    try{
      let loaded=await Promise.all(entries.map(async ([key,file,name])=>[key,await readPhoto(file,name||file.name)]));
      let reordered=false;
      if(person()&&loose&&loaded.length===2) {
        const a=window.SubjectMatte.inspect(loaded[0][1].image),b=window.SubjectMatte.inspect(loaded[1][1].image);
        const portraitFirst=loaded[0][1].height>1.18*loaded[0][1].width&&loaded[1][1].width>1.18*loaded[1][1].height;
        const keyA=a.green||a.flat,keyB=b.green||b.flat;
        if(!b.transparent&&(a.transparent||(!keyB&&(keyA||portraitFirst)))){
          loaded=[['base',loaded[1][1]],['top',loaded[0][1]]];reordered=true;
        }
      }
      const settings={...model.settings};
      if(!settings.studio)settings.studio=K.defaults();
      const next={...model,settings};
      const topNew=loaded.some(([k])=>k==='top'),baseNew=loaded.some(([k])=>k==='base');
      for(const [key,asset] of loaded){next[key]=asset;settings[key+'Transform']=identity()}
      if(topNew) {
        settings.strokes=baseNew?[]:settings.strokes.filter(s=>s.space==='scene');
        settings.portrait={...settings.portrait,cutout:'auto'};
        settings.studio={...settings.studio,focus:null};
        if(person())status('正在本机处理人物轮廓…');
      }
      if(baseNew){
        settings.strokes=settings.strokes.filter(s=>s.space!=='scene');
        settings.studio={...settings.studio,point:null,overlap:0,autoFront:true};
        settings.portrait={...settings.portrait,light:'auto'};
      }
      const note=await prepareSubject(next);
      if(person()&&next.base&&next.top&&(topNew||model===example||!ready()))settings.topTransform=place(next);
      if(ai?.activeResult())ai.local();
      selected=selectAfter;tool='move';stopComparison();fitView();
      commit(next,reordered?'已把人物放到前面。顺序不对时，点两张素材中间的互换按钮。':topNew&&note?note:'已更换背景，光线已随场景更新。');
      if(note.includes('没有找到')){editPanel('matte',true);notify(note,4300)}
    }catch(e){report(e)}
    finally{importing=false;showBusy();sync()}
  }
  for(const layer of ['base','top']){
    $(layer+'Card').onclick=()=>selectLayer(layer);
    $(layer+'Card').ondblclick=()=>editPanel('place',true);
    const input=$(layer+'File');
    $(layer==='base'?'importBase':'importTop').onclick=()=>{if(!locked())input.click()};
    input.onchange=()=>{
      const file=input.files[0];input.value='';
      if(file)importFiles([[layer,file]],layer==='base'&&person()?'top':layer);
    };
  }
  function dropTarget(e) {
    const rect=$('stage').getBoundingClientRect();
    return e.clientX<rect.left+rect.width/2?'base':'top';
  }
  function dropState(e) {
    const el=$('dropHint');
    const count=e?.dataTransfer?.items?.length||1;
    const section=count===1&&e?.target?.closest?.('.source');
    el.hidden=!!section||!e;
    if(e&&!el.hidden){
      el.dataset.type=count>1?'both':'single';
      const active=count>1?'both':dropTarget(e);
      for(const item of el.children)item.classList.toggle('active',item.dataset.drop===active);
      el.children[0].lastElementChild.textContent=person()?'替换背景':'替换底图';
      el.children[1].lastElementChild.textContent=person()?'替换人物':'替换叠图';
    }
    all('.source').forEach(el=>el.classList.toggle('over',el===section));
  }
  document.addEventListener('dragenter',e=>{
    if(!e.dataTransfer.types.includes('Files')||locked()||document.querySelector('dialog[open]'))return;
    e.preventDefault();dragCount++;dropState(e);
  });
  document.addEventListener('dragover',e=>{
    if(e.dataTransfer.types.includes('Files')){
      e.preventDefault();
      const allow=!locked()&&!document.querySelector('dialog[open]');
      e.dataTransfer.dropEffect=allow?'copy':'none';dropState(allow?e:null);
    }
  });
  document.addEventListener('dragleave',()=>{if(--dragCount<=0){dragCount=0;dropState()}});
  document.addEventListener('drop',e=>{
    e.preventDefault();dragCount=0;dropState();
    const files=[...e.dataTransfer.files];
    if(!files.length||document.querySelector('dialog[open]')||locked())return;
    if(files.length===1&&/\.diejing$/i.test(files[0].name)){openFile(files[0]);return}
    if(files.length>2){report(new Error('一次可以放入一张或两张图片。'));return}
    if(files.length===2){importFiles([['base',files[0]],['top',files[1]]],'top',true);return}
    const layer=e.target.closest('.source')?.dataset.layer||dropTarget(e);
    importFiles([[layer,files[0]]],layer);
  });
  document.addEventListener('paste',e=>{
    if(locked()||document.querySelector('dialog[open]')||e.target.matches('textarea,input[type=text]'))return;
    const files=[...e.clipboardData.files].filter(f=>f.type.startsWith('image/'));
    if(files.length){
      e.preventDefault();
      if(files.length>2){notify('一次可以粘贴一张或两张图片。');return}
      if(files.length===2)importFiles([['base',files[0]],['top',files[1]]],'top',true);
      else importFiles([[selected,files[0]]],selected);
    }
  });
  async function exampleFile(key) {
    const response=await fetch('assets/'+key);
    if(!response.ok)throw new Error('本机示例未能打开，可以选择自己的图片。');
    return response.blob();
  }
  $('scenes').onclick=()=>$('examplesDialog').showModal();
  all('[data-example]').forEach(btn=>btn.onclick=async()=>{
    $('examplesDialog').close();
    try{await importFiles([['base',await exampleFile(btn.dataset.example),btn.textContent.trim()]],'top')}
    catch(e){report(e)}
  });
  $('restoreExample').onclick=()=>{
    $('examplesDialog').close();if(!example||locked())return;
    selected='top';tool='move';stopComparison();fitView();ai.local();commit(example,'已恢复窗边示例，可以撤销。');editPanel('light');
  };
  function chooseMode(mode) {
    if(disabled()||model.settings.mode===mode)return;
    const patch={mode};
    stopComparison();tool='move';selected='top';panel='light';
    if(mode==='portrait'){
      patch.opacity=1;
      if(!model.settings.studio)patch.studio=K.defaults();
      preparedChange({...model,settings:{...model.settings,...patch}},'已切换到人物入景');
    }else{
      if(mode==='overlay'&&model.settings.opacity===1)patch.opacity=.5;
      edit(patch,'已切换融合方式');
    }
  }
  all('[data-mode]').forEach(b=>b.onclick=()=>chooseMode(b.dataset.mode));
  $('portraitMode').onclick=()=>chooseMode('portrait');
  $('sceneryMode').onclick=()=>{if(person())chooseMode('horizontal')};
  $('swapLayers').onclick=()=>{
    if(disabled())return;
    const s=model.settings;
    const settings={...s,baseTransform:identity(),topTransform:identity(),strokes:[],
      portrait:{...s.portrait,cutout:'auto',light:'auto'},studio:{...(s.studio||K.defaults()),focus:null,point:null,overlap:0,autoFront:true}};
    preparedChange({...model,base:model.top,top:model.base,settings},'已互换素材，原先的修边可通过撤销恢复。',true);
  };
  $('cutout').onchange=e=>{
    const portrait={...model.settings.portrait,cutout:e.target.value};
    const settings={...model.settings,portrait,studio:model.settings.studio||K.defaults()};
    preparedChange({...model,settings});
  };
  $('cutShortcut').onclick=()=>{if(!locked()){ai.local();editPanel('matte',true);$('cutout').focus({preventScroll:true})}};
  $('lightDirection').onchange=e=>{
    const light=e.target.value;
    if(light==='manual'){setTool('light');const a=window.StudioLight.layout(renderDoc(),Engine.drawStroke).light;studioEdit({point:a.point});return}
    const s=model.settings;
    edit({portrait:{...s.portrait,light},...(s.studio?{studio:{...s.studio,point:null}}:{})});
  };
  function autoPoint(){
    if(tool==='face')studioEdit({focus:null},'已恢复自动面部定位');
    else edit({portrait:{...model.settings.portrait,light:'auto'},studio:{...(model.settings.studio||K.defaults()),point:null}},'已跟随场景亮处');
  }
  $('autoPoint').onclick=autoPoint;
  $('autoFront').onclick=()=>{
    if(disabled())return;
    const doc=renderDoc();
    if(!doc.baseDepth)return;
    if(doc.studio?.overlap){studioEdit({overlap:0,autoFront:false},'已关闭自动遮挡，保留手绘前景。');return}
    const L=window.StudioLight.layout(doc,Engine.drawStroke);
    const overlap=K.suggestOverlap(doc,L);
    if(!overlap){notify('人物前面没有明显近景，可以用「前景」画出遮挡。',3100);return}
    studioEdit({overlap,autoFront:false},'已选取人物前方的近景。用「前景」可以补画或擦回。');
    notify('已放在近景后面，可用「前景」微调');
  };
  function setTool(name) {
    if(disabled()||(!person()&&['light','face','front','tone'].includes(name)))return;
    finishRange();stopComparison();tool=name;handles=false;
    if(['hide','restore','face','tone'].includes(tool))selected='top';
    if(tool==='front')frontErase=false;
    if(['light','face','front','tone'].includes(tool)&&!model.settings.studio)studioEdit({});
    sync();
  }
  all('[data-tool]').forEach(b=>b.onclick=()=>setTool(tool===b.dataset.tool&&tool!=='move'?'move':b.dataset.tool));
  all('[data-layer-choice]').forEach(b=>b.onclick=()=>selectLayer(b.dataset.layerChoice));
  all('[data-edit]').forEach(b=>{
    b.onclick=()=>{if(handles&&b.dataset.edit!=='place'){handles=false;sync()}editPanel(b.dataset.edit,true)};
    b.onkeydown=e=>{
      if(!['ArrowRight','ArrowLeft','Home','End'].includes(e.key))return;
      e.preventDefault();const items=all('[data-edit]').filter(b=>b.offsetWidth);
      const next=e.key==='Home'?0:e.key==='End'?items.length-1:(items.indexOf(b)+(e.key==='ArrowRight'?1:-1)+items.length)%items.length;
      items[next].click();items[next].focus();
    };
  });
  $('endBrush').onclick=$('endPoint').onclick=()=>setTool('move');
  $('neutralBrush').onclick=()=>{toneKind='neutral';sync()};
  $('tonePower').onclick=()=>{tonePower=tonePower<.30?.53:tonePower<.6?.86:.28;sync()};
  $('brushAction').onclick=()=>{if(tool==='tone'){toneKind='bright';sync()}else if(tool==='front'){frontErase=false;sync()}else setTool('hide')};
  $('brushOpposite').onclick=()=>{if(tool==='tone'){toneKind='dark';sync()}else if(tool==='front'){frontErase=true;sync()}else setTool('restore')};
  $('resetBrush').onclick=()=>{
    const space=brushSpace();
    edit({strokes:model.settings.strokes.filter(s=>s.space!==space)},'已清除这组笔触，可撤销。');
  };
  $('aspect').onchange=()=>{fitView();edit({aspect:$('aspect').value})};
  $('invert').onchange=()=>edit({invert:$('invert').checked});
  function changeTransform(patch,msg) {
    const k=selected+'Transform';edit({[k]:{...model.settings[k],...patch},studio:model.settings.studio||K.defaults()},msg);
  }
  $('mirror').onclick=()=>changeTransform({flip:!model.settings[selected+'Transform'].flip},'已水平翻转选中素材');
  $('recenter').onclick=()=>changeTransform(identity(),'已恢复素材大小和位置');
  $('fitSubject').onclick=()=>{selected='top';setTool('move');edit({topTransform:place(model)},'已按画幅安放人物')};
  function applyLook(id){
    if(disabled())return;
    const next=K.preset(model.settings,id);
    commit({...model,settings:next},'已应用「'+K.style(id).label+'」');
  }
  $('resetLighting').onclick=()=>{
    const s=model.settings,g=K.defaults(s.studio?.style);
    const next={...s.studio,point:null,focus:null};
    for(const k of ['volume','strength','face','ground'])next[k]=g[k];
    edit({portrait:{...s.portrait,...K.style(g.style).portrait,light:'auto'},studio:next},'光影已还原');
  };
  $('resetFinish').onclick=()=>{
    const g=model.settings.studio;
    studioEdit({...K.style(g.style).look,detail:K.defaults().detail},'氛围已还原');
  };
  $('smart').onclick=()=>{
    if(disabled())return;
    finishRange();stopComparison();tool='move';
    const s=model.settings,id=s.studio?.style||'natural';
    const next=K.preset(s,id);next.portrait.light='auto';next.studio.point=null;
    // Preserve manual placement, occlusion and face targeting.
    next.studio.edge=s.studio?.edge??next.studio.edge;
    next.studio.ground=s.studio?.ground??next.studio.ground;
    if(JSON.stringify(s)!==JSON.stringify(next))commit({...model,settings:next});else sync();
    const a=window.StudioLight.layout(renderDoc(),Engine.drawStroke).light;
    const where=a.dy<-.87?'上方':a.dx<0?'左侧':'右侧';
    const title='已按'+where+'来光融合 · '+K.style(id).label;
    status(title);notify(title,1800);
    if(!matchMedia('(prefers-reduced-motion: reduce)').matches)reveal();
  };
  $('gallery').onclick=()=>{if(!disabled()){$('looksDialog').showModal();drawLooks(true)}};
  let inspected=null;
  const lens=$('matteLens'),matteView=$('matteCanvas');
  function magnify(e){
    const src=inspected;if(!src||writing)return;
    const rect=matteView.getBoundingClientRect(),host=$('checkSurface').getBoundingClientRect();
    if(!rect.width||!rect.height)return;
    const x=(e.clientX-rect.left)/rect.width*src.width,y=(e.clientY-rect.top)/rect.height*src.height;
    const d=170*src.width/rect.width/3;
    const ctx=lens.getContext('2d');ctx.clearRect(0,0,lens.width,lens.height);
    ctx.drawImage(src,x-d/2,y-d/2,d,d,0,0,lens.width,lens.height);
    lens.style.left=clamp(e.clientX-host.left,86,host.width-86)+'px';
    lens.style.top=clamp(e.clientY-host.top-(e.pointerType==='touch'?100:0),86,host.height-86)+'px';
    lens.hidden=false;
  }
  matteView.onpointerdown=matteView.onpointermove=magnify;
  matteView.onpointerleave=matteView.onpointercancel=()=>lens.hidden=true;
  $('matteDialog').onclose=()=>{inspected=null;lens.hidden=true;matteView.width=matteView.height=1};
  $('matteDialog').oncancel=e=>{if(writing)e.preventDefault()};
  $('matteEdit').onclick=()=>{if(!writing){$('matteDialog').close();setTool('hide')}};
  $('showMask').onclick=()=>{
    if(disabled())return;
    const src=inspected=K.subject(renderDoc(),Engine.drawStroke).image,c=matteView;
    const ratio=Math.min(1,2300/Math.max(src.width,src.height));
    c.width=Math.max(1,Math.round(src.width*ratio));c.height=Math.max(1,Math.round(src.height*ratio));
    c.getContext('2d').drawImage(src,0,0,c.width,c.height);
    const px=K.sample(src,192).data;
    let clear=false,ink=false;
    for(let i=3;i<px.length;i+=4){if(px[i]<245)clear=true;if(px[i]>8)ink=true;if(clear&&ink)break}
    $('matteSize').textContent=src.width+' × '+src.height+'  ·  PNG';
    $('saveSubject').disabled=!ink||!clear;
    $('matteDetail').textContent=!ink?'画面里看不到人物，可以用「恢复」找回细节。':!clear?'还没有透明区域，可以先去底或擦除多余背景。':'保留原色与修边笔触，换个场景直接用。';
    document.querySelector('[data-check=grid]').click();$('matteDialog').showModal();
  };
  $('saveSubject').onclick=async()=>{
    if(!inspected||locked()||$('saveSubject').disabled)return;
    const src=inspected,controls=[$('saveSubject'),$('matteEdit'),$('matteClose')];
    const stem=model.top.name.replace(/\.[a-z0-9]{2,5}$/i,'').replace(/[<>:"/\\|?*]/g,'').slice(0,70).trim();
    writing=true;sync();lens.hidden=true;
    controls.forEach(b=>b.disabled=true);$('saveSubject').lastElementChild.textContent='正在保存…';
    try{
      const blob=await new Promise(resolve=>src.toBlob(resolve,'image/png'));
      if(!blob)throw new Error('未能生成透明人物，请稍后重试。');
      const ok=await deliver(blob,(stem||'人物')+'·透明人物.png');
      if(ok){
        $('matteDialog').close();
        const note=native?'透明人物已保存。下次直接用它换人物即可。':'已开始下载透明 PNG。';
        status(note);notify(note);
      }else $('matteDetail').textContent='已取消保存，仍然可以继续检查。';
    }catch(error){report(error)}
    finally{
      controls.forEach(b=>b.disabled=false);$('saveSubject').lastElementChild.textContent='保存透明人物';
      writing=false;sync();
    }
  };
  all('[data-check]').forEach(btn=>btn.onclick=()=>{
    all('[data-check]').forEach(el=>pressed(el,el===btn));
    $('checkSurface').style.background=({grid:'',white:'#fff',black:'#111',pink:'#cf438b'})[btn.dataset.check];
  });
  function finishRange(){
    clearTimeout(wheelTimer);
    if(!rangeEdit)return;
    const previous=rangeEdit.before;rangeEdit=null;remember(previous);sync();
  }
  function adjust(id,n){
    if(disabled())return;
    if(id==='brushSize'){brush=n;updateSlider(id,n);return}
    if(rangeEdit?.id!==id){finishRange();rangeEdit={id,before:model}}
    const s=model.settings,k=selected+'Transform';
    let patch;
    if(['scale','rotation'].includes(id))patch={[k]:{...s[k],[id]:n}};
    else if(['ambient','shadow','rim'].includes(id))patch={portrait:{...s.portrait,[id]:n}};
    else if(['position','opacity','softness'].includes(id))patch={[id]:n};
    else patch={studio:{...(s.studio||K.defaults()),[id]:n}};
    if(id==='rotation'&&!s.studio)patch.studio=K.defaults();
    if(id==='overlap')patch.studio.autoFront=false;
    model={...model,settings:{...s,...patch}};
    updateSlider(id,n);repaint();
  }
  all('input[type=range]').forEach(el=>{
    const id=el.id;
    el.oninput=()=>adjust(id,+el.value/(id==='rotation'?1:100));
    el.onchange=el.onblur=finishRange;
    el.ondblclick=()=>{
      if(disabled())return;
      const p=K.preset(initialSettings(),model.settings.studio?.style||'natural');
      const v=({rotation:0,scale:1,brushSize:.095,position:.5,opacity:model.settings.mode==='overlay'?.5:1,softness:.6})[id]??p.portrait[id]??p.studio[id];
      adjust(id,v);finishRange();
    };
  });
  $('undo').onclick=()=>undo();$('redo').onclick=()=>undo(true);
  let handles=false;
  function frameGeometry(value=model) {
    const d=renderDoc(value),t=pointerMap(value,selected);
    const b=selected==='top'&&d.mode==='portrait'?K.subject(d,Engine.drawStroke).box:{l:0,r:1,t:0,b:1,ww:1,hh:1};
    const center=t.forward((b.l+b.r)/2,(b.t+b.b)/2);
    return {center,width:t.w*b.ww/d.width,height:t.h*b.hh/d.height,t};
  }
  function paintHandles() {
    const box=$('transformBox');
    const visible=handles&&tool==='move'&&!comparing&&!holding&&!ai?.activeResult()&&!ai?.locked()&&!autoPulse&&!importing&&!writing;
    box.hidden=!visible;
    if(!visible)return;
    const v=frameGeometry(),angle=model.settings[selected+'Transform'].rotation||0;
    const x=100*v.center.x+'%',y=100*v.center.y+'%';
    Object.assign(box.style,{width:100*v.width+'%',height:100*v.height+'%',left:x,top:y,transform:'translate(-50%,-50%) rotate('+angle+'deg)'});
    box.style.setProperty('--counter',-angle+'deg');
    const topLine=(v.center.y-v.height*.5*v.t.c)*paper.offsetHeight;
    box.classList.toggle('inset-rotation',topLine<30&&v.height*paper.offsetHeight>60);
    $('gripValue').hidden=!drawing?.grip;
    if(drawing?.grip)$('gripValue').textContent=drawing.grip==='rotate'?Math.round(angle)+'°':Math.round(model.settings[selected+'Transform'].scale*100)+'%';
  }
  function toggleHandles(force) {
    if(disabled())return;
    const next=force??!handles;
    if(next){setTool('move');editPanel('place',true)}
    handles=next;sync();
  }
  $('transformToggle').onclick=()=>toggleHandles();
  canvas.ondblclick=e=>{if(e.button===0&&tool==='move'&&!comparing)toggleHandles()};
  function gripStart(e) {
    if(disabled()||e.button!==0||!e.isPrimary||!handles)return;
    e.preventDefault();finishRange();
    const grip=e.currentTarget.dataset.grip,rect=canvas.getBoundingClientRect();
    const {center}=frameGeometry(),key=selected+'Transform',transform=model.settings[key];
    const u=center.x*rect.width+rect.x,v=center.y*rect.height+rect.y;
    const own=e.currentTarget.getBoundingClientRect();
    const handle={x:own.x+own.width/2,y:own.y+own.height/2};
    const anchor=grip==='rotate'||e.altKey?{x:u,y:v}:{x:2*u-handle.x,y:2*v-handle.y};
    const dx=e.clientX-anchor.x,dy=e.clientY-anchor.y;
    const raw={x:rect.x+(.5+transform.x)*rect.width,y:rect.y+(.5+transform.y)*rect.height};
    drawing={id:e.pointerId,tool:'transform',before:model,key,transform,grip,rect,anchor,dx,dy,raw};
    canvas.setPointerCapture(e.pointerId);canvas.style.cursor=grip==='rotate'?'grabbing':'nwse-resize';repaint();
  }
  all('[data-grip]').forEach(el=>el.onpointerdown=gripStart);
  function gripDrag(g,e) {
    const {anchor:a,dx,dy,raw,rect,transform:t}=g;
    const x=e.clientX-a.x,y=e.clientY-a.y;
    let scale=t.scale,angle=t.rotation||0;
    if(g.grip==='rotate'){
      angle+=(Math.atan2(y,x)-Math.atan2(dy,dx))*180/Math.PI;
      angle=e.shiftKey?Math.round(angle/15)*15:Math.round(angle*10)/10;
      angle=((angle+540)%360)-180;
    }else{
      const factor=(x*dx+y*dy)/Math.max(1,dx*dx+dy*dy);
      scale=clamp(t.scale*factor,.1,3);
    }
    const rad=(angle-(t.rotation||0))*Math.PI/180,c=Math.cos(rad),s=Math.sin(rad),k=scale/t.scale;
    const cx=a.x+k*((raw.x-a.x)*c-(raw.y-a.y)*s);
    const cy=a.y+k*((raw.x-a.x)*s+(raw.y-a.y)*c);
    const tr={...t,x:clamp((cx-rect.x)/rect.width-.5,-4,4),y:clamp((cy-rect.y)/rect.height-.5,-4,4),scale,rotation:angle};
    const settings={...g.before.settings,[g.key]:tr};
    settings.studio ||= K.defaults();
    model={...g.before,settings};updateSlider('scale',scale);updateSlider('rotation',angle);
    repaint();
  }
  function pointerPoint(e) {
    const rect=canvas.getBoundingClientRect();
    return {x:clamp((e.clientX-rect.left)/rect.width,-4,5),y:clamp((e.clientY-rect.top)/rect.height,-4,5)};
  }
  function pointerMap(value,layer) {
    const {width,height}=dims(value),image=value[layer].image;
    const t=K.transform(image,value.settings[layer+'Transform'],width,height,layer==='top'&&value.settings.mode==='portrait');
    return {...t,brush:clamp(brush*Math.min(width,height)/Math.min(t.w,t.h),.001,8)};
  }
  function brushPoint(p,t) {
    if(!t)return p;
    const a=t.inverse(p.x,p.y);
    return {x:clamp(a.x,-16,17),y:clamp(a.y,-16,17)};
  }
  function showRing(e) {
    if(!painting()||comparing||holding||e.pointerType==='touch'||ai?.activeResult()){ring.style.display='none';return}
    const rect=canvas.getBoundingClientRect();
    const inside=e.clientX>=rect.left&&e.clientX<=rect.right&&e.clientY>=rect.top&&e.clientY<=rect.bottom;
    const diameter=brush*Math.min(rect.width,rect.height);
    Object.assign(ring.style,{display:inside?'block':'none',left:e.clientX+'px',top:e.clientY+'px',width:diameter+'px',height:diameter+'px'});
  }
  function pin(p,g) {
    const s=g.before.settings;
    const coords=g.tool==='face'?g.map.inverse(p.x,p.y):p;
    const key=g.tool==='face'?'focus':'point';
    const point={x:clamp(coords.x),y:clamp(coords.y)};
    model={...g.before,settings:{...s,studio:{...s.studio,[key]:point}}};
  }
  function scaleAt(p,delta) {
    const k=selected+'Transform',t=model.settings[k];
    const scale=clamp(t.scale*delta,.1,3);
    if(scale===t.scale)return;
    if(rangeEdit?.id!=='wheel'){finishRange();rangeEdit={id:'wheel',before:model}}
    const a=scale/t.scale;
    const x=clamp((p.x-.5)*(1-a)+t.x*a,-4,4),y=clamp((p.y-.5)*(1-a)+t.y*a,-4,4);
    model={...model,settings:{...model.settings,[k]:{...t,x,y,scale}}};
    updateSlider('scale',scale);clearTimeout(wheelTimer);wheelTimer=setTimeout(finishRange,230);repaint();
  }
  $('stage').onwheel=e=>{
    if(e.target.closest('input,button')||!ready()||locked())return;
    e.preventDefault();
    const distance=e.deltaY*(e.deltaMode===1?20:1);
    const factor=Math.exp(-clamp(distance,-220,220)*.00122);
    if(e.ctrlKey||e.metaKey||comparing||ai?.activeResult()||holding||!canvas.contains(e.target))setZoom(zoom*factor,e);
    else if(painting()){brush=clamp(brush*factor,.01,.5);updateSlider('brushSize',brush);showRing(e)}
    else if(tool==='move')scaleAt(pointerPoint(e),factor);
    else setZoom(zoom*factor,e);
  };
  $('zoomOut').onclick=()=>setZoom(zoom/1.25);
  $('zoomIn').onclick=()=>setZoom(zoom*1.25);
  $('zoomLabel').onclick=$('zoomFit').onclick=fitView;
  function panStart(e){
    if(e.button!==1||drawing||!ready())return;
    e.preventDefault();panning={id:e.pointerId,x:e.clientX-panX,y:e.clientY-panY};
    $('stage').setPointerCapture(e.pointerId);canvas.style.cursor='grabbing';
  }
  $('stage').addEventListener('pointerdown',panStart,true);
  $('stage').addEventListener('pointermove',e=>{
    if(!panning||panning.id!==e.pointerId)return;
    panX=e.clientX-panning.x;panY=e.clientY-panning.y;applyPan();
  });
  $('stage').addEventListener('lostpointercapture',e=>{if(panning?.id===e.pointerId){panning=null;sync()}});
  canvas.onpointerdown=e=>{
    if(e.button!==0||!e.isPrimary||holding||disabled()||panning)return;
    e.preventDefault();finishRange();cancelPulse();
    const start=pointerPoint(e);
    const key=selected+'Transform';
    const gesture={id:e.pointerId,before:model,start,key,tool:comparing?'compare':tool,transform:model.settings[key]};
    if(comparing){setSplit(start.x)}
    else if(pointing()){
      if(tool==='face')gesture.map=pointerMap(model,'top');
      pin(start,gesture);
    }else if(painting()){
      const total=model.settings.strokes.reduce((sum,s)=>sum+s.points.length,0);
      if(total>=500000||model.settings.strokes.length>=4096){notify('画笔记录已满，请撤销部分笔画。');return}
      gesture.remaining=500000-total;
      const scene=tool==='front';
      gesture.map=person()?pointerMap(model,scene?'base':'top'):null;
      gesture.stroke={kind:scene?(frontErase?'hide':'restore'):tool,size:gesture.map?.brush??brush,points:[brushPoint(start,gesture.map)]};
      if(gesture.map)gesture.stroke.space=brushSpace();
      if(tool==='tone'){gesture.stroke.kind=toneKind;gesture.stroke.power=toneKind==='neutral'?1:tonePower;}
      model={...model,settings:{...model.settings,strokes:[...model.settings.strokes,gesture.stroke]}};
    }
    drawing=gesture;canvas.setPointerCapture(e.pointerId);showRing(e);
    canvas.style.cursor=comparing?'ew-resize':tool==='move'?'grabbing':'crosshair';
    repaint();
  };
  function trace(e) {
    const g=drawing;
    if(!g||g.id!==e.pointerId)return;
    const p=pointerPoint(e);
    if(g.tool==='transform'){gripDrag(g,e);return}
    if(g.tool==='compare'){setSplit(p.x);return}
    if(g.tool==='move'){
      const x=clamp(g.transform.x+(p.x-g.start.x),-4,4),y=clamp(g.transform.y+(p.y-g.start.y),-4,4);
      if(x===model.settings[g.key].x&&y===model.settings[g.key].y)return;
      model={...model,settings:{...model.settings,[g.key]:{...g.transform,x,y}}};
      const guides=$('guides');guides.hidden=false;
      guides.children[0].hidden=Math.abs(x)>.004;guides.children[1].hidden=Math.abs(y)>.004;
    }else if(g.tool==='light'||g.tool==='face')pin(p,g);
    else{
      const points=g.stroke.points,last=points.at(-1),pt=brushPoint(p,g.map);
      if(points.length>=g.remaining||Math.hypot(pt.x-last.x,pt.y-last.y)<.00045)return;
      points.push(pt);
    }
    repaint();
  }
  canvas.onpointermove=e=>{showRing(e);trace(e)};
  canvas.onpointerleave=()=>ring.style.display='none';
  function finishGesture(e,cancel=false) {
    if(!drawing||(e&&drawing.id!==e.pointerId))return;
    if(e&&!cancel)trace(e);
    const g=drawing;drawing=null;
    if(cancel)model=g.before;else remember(g.before);
    if(canvas.hasPointerCapture(g.id))canvas.releasePointerCapture(g.id);
    $('guides').hidden=true;
    sync();
  }
  canvas.onpointerup=e=>finishGesture(e);
  canvas.onpointercancel=canvas.onlostpointercapture=e=>finishGesture(e,true);
  function cancelPulse(){
    if(!autoPulse)return;
    cancelAnimationFrame(autoPulse);autoPulse=null;
    paper.style.setProperty('--split',split*100+'%');repaint();
  }
  function reveal(){
    const start=performance.now();
    function frame(t){
      const f=clamp((t-start)/820);
      paper.style.setProperty('--split',(100*(1-f*f*(3-2*f)))+'%');
      if(f<1)autoPulse=requestAnimationFrame(frame);else cancelPulse();
    }
    paper.style.setProperty('--split','100%');autoPulse=requestAnimationFrame(frame);repaint();
  }
  function stopComparison(){cancelPulse();handles=comparing=holding=false;ring.style.display='none'}
  $('compare').onclick=()=>{
    if(disabled())return;
    cancelPulse();comparing=!comparing;
    if(comparing){
      handles=false;tool='move';
      const center=person()?window.StudioLight.layout(renderDoc(),Engine.drawStroke).light.faceDoc.x:.5;
      setSplit(clamp(center,.18,.82));ring.style.display='none';
    }
    sync();
  };
  const line=$('splitLine');
  line.onpointerdown=e=>{e.preventDefault();line.setPointerCapture(e.pointerId)};
  line.onpointermove=e=>{if(line.hasPointerCapture(e.pointerId))setSplit(pointerPoint(e).x)};
  line.onkeydown=e=>{
    if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();e.stopPropagation();setSplit(split+(e.key==='ArrowLeft'?-.025:.025))}
  };
  window.addEventListener('blur',()=>{if(drawing)finishGesture(null);holding=false;finishRange();repaint()});
  $('help').onclick=()=>$('helpDialog').showModal();
  function exportDims(){
    const r=ai?.activeResult();
    if(r)return {width:r.width,height:r.height};
    const d=dims(),max=4096/Math.max(d.width,d.height);
    const factor=$('exportScale').value==='max'?max:Math.min(max,Number($('exportScale').value));
    return {width:Math.max(1,Math.round(d.width*factor)),height:Math.max(1,Math.round(d.height*factor))};
  }
  function exportPreview(){
    const size=exportDims(),result=ai?.activeResult();
    $('exportSize').textContent=size.width+' × '+size.height+' 像素';
    const c=$('exportPreview'),scale=Math.min(1,760/Math.max(size.width,size.height));
    c.width=Math.max(1,Math.round(size.width*scale));c.height=Math.max(1,Math.round(size.height*scale));
    renderFrame(c,renderDoc(),result);
  }
  $('export').onclick=()=>{
    if(writing||importing||drawing)return;
    finishRange();stopComparison();sync();
    const result=!!ai?.activeResult(),edge=Math.max(model.base.width,model.base.height);
    $('resolutionNote').hidden=result||edge<=4096;
    $('sizeCaption').hidden=$('exportScale').parentNode.hidden=result;
    $('exportScale').value='1';
    $('exportScale').options[2].disabled=edge>2048;
    $('exportScale').options[3].disabled=edge>=4096;
    exportPreview();$('exportDialog').showModal();
  };
  $('exportScale').onchange=exportPreview;
  let saveReply;
  native?.addEventListener('message', e => {
    if (typeof e.data === 'string' && e.data.startsWith('save-') && saveReply) saveReply(e.data);
  });
  async function deliver(blob, name) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = name;
    document.body.append(anchor);
    try {
      let reply;
      if (native) reply = new Promise(resolve => { saveReply = resolve; });
      anchor.click();
      if (reply) {
        const answer = await reply;
        if (answer.startsWith('save-error')) throw new Error(answer.slice(11) || '保存失败，请选择其他位置。');
        return answer === 'save-ok';
      }
      return true;
    } finally {
      saveReply = null;
      anchor.remove();
      // A browser download may still be consuming the Blob after the click returns.
      setTimeout(() => URL.revokeObjectURL(url), native ? 1000 : 60000);
    }
  }
  function fileStem() {
    const name = model.base.name.replace(/\.[a-z0-9]{2,5}$/i,'').replace(/[<>:"/\\|?*]/g,'').slice(0,70).trim();
    return (name || '我的作品') + '·溶图';
  }
  async function write(project) {
    if (writing || importing || drawing || !model.top || ai?.busy() || (project && ai?.hasDraft())) return;
    finishRange();
    const snapshot = model;
    const viewedResult = ai?.activeResult();
    const outputSize=exportDims();
    writing = true;
    sync();
    status(project ? '正在准备工程…' : '正在生成图片…');
    showBusy(project?'save':'export');
    if(!project){$('confirmExport').lastChild.textContent='正在处理…';$('exportDialog').querySelectorAll('select').forEach(el=>el.disabled=true)}
    try {
      let blob, extension;
      if (project) {
        blob=await pack(snapshot,!!viewedResult);
        extension = '.diejing';
      } else {
        const jpeg = $('exportFormat').value === 'jpeg';
        const image = document.createElement('canvas');
        const result = viewedResult;
        if(!result)await ensureDepth();
        const doc = result || {...renderDoc(),...outputSize};
        image.width = doc.width;
        image.height = doc.height;
        if (result) image.getContext('2d').drawImage(result.image,0,0,image.width,image.height);
        else window.BlendEngine.render(image,doc);
        if (jpeg) {
          const ctx = image.getContext('2d');
          ctx.globalCompositeOperation = 'destination-over';
          ctx.fillStyle = '#fff';
          ctx.fillRect(0,0,image.width,image.height);
        }
        blob = await new Promise((resolve,reject) => image.toBlob(
          b => b ? resolve(b) : reject(new Error('图片未能生成，请重试。')), jpeg ? 'image/jpeg' : 'image/png', .94));
        image.width = image.height = 1;
        extension = jpeg ? '.jpg' : '.png';
      }
      const ok = await deliver(blob, fileStem() + extension);
      if (!ok) { status('已取消保存。'); return; }
      if (project) savedModel = snapshot;
      if (!project && $('exportDialog').open) $('exportDialog').close();
      if (native) status(project ? '工程已保存，两张原图也保存在工程内。' : '成图已保存。');
      else status(project ? '已开始下载工程文件。' : '已开始下载成图。');
    } catch (err) { report(err); }
    finally {
      writing=false;showBusy();$('confirmExport').lastChild.textContent='保存图片';
      $('exportDialog').querySelectorAll('select').forEach(el=>el.disabled=false);sync();
    }
  }
  $('saveProject').onclick = () => write(true);
  $('confirmExport').onclick = () => write(false);
  $('openProject').onclick = () => { if (!importing && !writing) $('projectFile').click(); };
  $('projectFile').onchange = () => {
    const file = $('projectFile').files[0];
    $('projectFile').value = '';
    if (file) openFile(file);
  };
  async function openFile(file,draftId) {
    if (importing || writing || drawing || ai?.locked()) return;
    finishRange();
    importing = true;
    sync();
    status('正在读取工程…');
    try {
      const contents = await window.ProjectFile.unpack(file);
      const [base,top] = await Promise.all(['base','top'].map(key => readPhoto(contents[key].blob, contents[key].name)));
      const next = {base,top,settings:contents.settings};
      if (contents.result) {
        next.aiResult = await readPhoto(contents.result.blob,contents.result.name);
        next.aiResult.prompt = contents.result.prompt;
      }
      if (contents.mask) await window.SubjectMatte.restore(top,contents.settings.portrait.cutout,contents.mask);
      else await prepareSubject(next);
      if (savedModel !== model && !window.confirm('当前工程的调整还未保存。要打开另一个工程吗？')) { status('已保留当前工程。'); return; }
      stopComparison();fitView();
      model = next;
      ai?.opened(next,contents.result?.show);
      drafts.start(next,draftId);
      savedModel = draftId?null:model;
      past.length = future.length = 0;
      selected = 'top';
      tool = 'move';
      comparing = false;
      panel='light';
      status(draftId?'草稿已恢复，可继续调整或另存为工程。':'工程已打开，可继续调整。');
      if(!contents.settings.studio&&person())notify('已按原样打开旧工程，可点「智能溶图」试用新光影。',3500);
    } catch (err) { report(err); }
    finally { importing = false; showBusy();sync(); }
  }

  async function pack(snapshot,show=false){
    const mask=await window.SubjectMatte.encode(snapshot.top,snapshot.settings.portrait.cutout);
    return window.ProjectFile.pack(snapshot.settings,snapshot.base,snapshot.top,mask,snapshot.aiResult,show);
  }
  function thumbnail(value) {
    const d=renderDoc(value),f=Math.min(1,260/Math.max(d.width,d.height));
    const c=K.canvas(d.width*f,d.height*f).canvas;
    Engine.render(c,d);return c.toDataURL('image/webp',.82);
  }
  let keyboardFocus=false;
  document.addEventListener('keydown',e=>{
    if(e.key==='Tab')keyboardFocus=true;
    const dialog=document.querySelector('dialog[open]');
    if(dialog){if(dialog.id==='exportDialog'&&writing&&e.key==='Escape')e.preventDefault();return}
    if(e.key==='Escape'){
      if(drawing){finishGesture(null,true);return}
      if(comparing||holding){stopComparison();sync();return}
      if(handles){toggleHandles(false);return}
      if(tool!=='move'){setTool('move');return}
      if(document.body.classList.contains('focus-canvas')){setFocus(false);return}
      if(zoom!==1){fitView();return}
    }
    if(e.target.matches('textarea,input[type=text]')||drawing||importing||writing)return;
    const key=e.key.toLowerCase();
    if(e.ctrlKey||e.metaKey){
      if(!['z','y','s','o'].includes(key))return;
      e.preventDefault();
      if(key==='z')undo(e.shiftKey);
      if(key==='y')undo(true);
      if(key==='s')write(true);
      if(key==='o')$('openProject').click();
      return;
    }
    if(e.target.matches('input,select')||e.altKey||e.isComposing)return;
    if(key==='tab'&&e.target===document.body&&!e.shiftKey&&!ai.locked()){e.preventDefault();$('focusCanvas').click();return}
    if(disabled())return;
    if(e.code==='Space'&&!(keyboardFocus&&e.target.matches('button'))){
      e.preventDefault();if(!e.repeat){holding=true;ring.style.display='none';repaint()}return;
    }
    if(key==='0')fitView();
    if(key==='+'||key==='=')setZoom(zoom*1.25);
    if(key==='-')setZoom(zoom/1.25);
    if(key==='c'&&!e.repeat)$('compare').click();
    if(key==='t'&&!e.repeat)toggleHandles();
    const name=({v:'move',l:'light',e:'hide',b:'restore',f:'front',h:'tone'})[key];
    if(name&&!e.repeat)setTool(name);
    if(key==='['||key===']'){brush=clamp(brush*(key==='['?.82:1.22),.01,.5);updateSlider('brushSize',brush)}
    if(tool==='move'&&!comparing&&['arrowup','arrowdown','arrowleft','arrowright'].includes(key)) {
      e.preventDefault();
      const t=model.settings[selected+'Transform'],d=dims(),step=e.shiftKey?10:1;
      const dx=(key==='arrowleft'?-1:key==='arrowright'?1:0)*step/d.width;
      const dy=(key==='arrowup'?-1:key==='arrowdown'?1:0)*step/d.height;
      changeTransform({x:clamp(t.x+dx,-4,4),y:clamp(t.y+dy,-4,4)});
    }
  });
  document.addEventListener('keyup',e=>{if(e.code==='Space'&&holding){holding=false;repaint()}});
  document.addEventListener('pointerdown',e=>{
    keyboardFocus=false;
    if(e.target.matches('canvas, .stage, .canvas-space')&&document.activeElement?.matches('input,button,select'))document.activeElement.blur();
  },true);
  new ResizeObserver(repaint).observe(wrap);
  function setFocus(on) {
    document.body.classList.toggle('focus-canvas',on);
    pressed($('focusCanvas'),on);
    $('focusCanvas').title = on ? '还原布局' : '放大画布';
    $('focusCanvas').setAttribute('aria-label',$('focusCanvas').title);
  }
  $('focusCanvas').onclick = () => setFocus(!document.body.classList.contains('focus-canvas'));

  function fitted(source, longest = 1536) {
    const fit = Math.min(1,longest/Math.max(source.width,source.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1,Math.round(source.width*fit)); c.height = Math.max(1,Math.round(source.height*fit));
    return c;
  }
  async function aiReferences(task) {
    await ensureDepth();
    const doc = renderDoc();
    const prior = task === 'blend' ? ai.activeResult() : null;
    const layoutSource = prior || doc;
    const ratio = layoutSource.width/layoutSource.height;
    const size = ratio > 1.23 ? '1536x1024' : ratio < 1/1.23 ? '1024x1536' : '1024x1024';
    if (task === 'scene') return {size,images:[]};
    const layout = fitted(layoutSource);
    if (prior) layout.getContext('2d').drawImage(prior.image,0,0,layout.width,layout.height);
    else window.BlendEngine.render(layout,doc);
    const subject = fitted(model.top.image);
    if (doc.mode === 'portrait') {
      // Keep the character's original colours and the user's silhouette refinements.
      window.BlendEngine.render(subject,{...doc,width:subject.width,height:subject.height,base:null,
        topTransform:identity(),opacity:1,studio:null,portrait:{...doc.portrait,ambient:0,shadow:0,rim:0}});
    } else subject.getContext('2d').drawImage(doc.top,0,0,subject.width,subject.height);
    const scene = fitted(model.base.image);
    scene.getContext('2d').drawImage(doc.base,0,0,scene.width,scene.height);
    const images = await Promise.all([layout,subject,scene].map(asPngDataUrl));
    return {size,images};
  }
  function asPngDataUrl(surface) {
    return new Promise((resolve,reject) => surface.toBlob(blob => {
      if (!blob) { reject(new Error('没能准备好参考图，请重试。')); return; }
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('读取参考图失败，请重试。'));
      reader.readAsDataURL(blob);
    },'image/png'));
  }
  ai = window.AIStudio.create({sync,readPhoto,references:aiReferences,isExample:() => !!example && model === example,
    accept(asset,task) {
      if (task === 'blend') commit({...model,aiResult:asset},'已采用 AI 成图，原构图可继续编辑。');
      else {
        selected = 'top'; tool = 'move';
        commit({...model,base:asset,settings:{...model.settings,baseTransform:identity()}},'已将生成的场景放到人物身后。');
      }
    }
  });

  document.querySelector('.viewbar').append($('brushBar'),$('pointBar'));
  initLooks();
  drafts=window.LocalDrafts.create({current:()=>model,pack,thumbnail,open:openFile,notify,blocked:locked});
  async function start(){
    importing=true;sync();
    try{
      const load=async (key,name)=>readPhoto(await exampleFile(key),name);
      const [base,top]=await Promise.all([load('window-room.jpg','海边的咖啡馆'),load('window-character.png','窗边的她')]);
      const settings=initialSettings();
      settings.topTransform={...identity(),x:.22,y:.042,scale:.92};
      model={base,top,settings};
      await prepareSubject(model);
      savedModel=example=model;
      drafts.start(model);
      status('换入自己的背景和人物，或将两张图一起拖进来。');
    }catch(error){status(error.message)}
    finally{importing=false;sync()}
  }
  start();
})();

/* A local recovery shelf. Each open document has its own id; the shelf never
   overwrites a project on disk. Save only committed edits, never a live stroke. */
(() => {
  'use strict';
  const $=id=>document.getElementById(id);
  const generate=()=>crypto.randomUUID();
  const limit=6;
  const db=new Promise((resolve,reject)=>{
    const open=indexedDB.open('diejing-local-workspace',1);
    open.onupgradeneeded=()=>open.result.createObjectStore('drafts',{keyPath:'id'});
    open.onerror=()=>reject(open.error);
    open.onsuccess=()=>resolve(open.result);
  }).catch(()=>null);
  async function tx(mode,fn) {
    const d=await db;
    if(!d)throw new Error('本机草稿存储不可用，请手动保存工程。');
    return new Promise((resolve,reject)=>{
      const tr=d.transaction('drafts',mode),store=tr.objectStore('drafts');
      const value=fn(store);
      tr.oncomplete=()=>resolve(value?.result);
      tr.onabort=tr.onerror=()=>reject(tr.error||new Error('本机草稿存储空间不足。'));
    });
  }
  const list=async()=> (await tx('readonly',s=>s.getAll())).sort((a,b)=>b.time-a.time);
  function create({current,pack,thumbnail,open,notify,blocked}) {
    let id=generate(),ticket=0,timer,last=null,enabled=true,pending=null,writing=Promise.resolve();
    try{enabled=localStorage.getItem('local.recovery')!=='off'}catch{}
    const check=$('autoDraft');
    check.checked=enabled;
    const label=t=>$('draftState').textContent=t;
    async function refresh() {
      const entries=await list();
      $('draftDot').hidden=!entries.length;
      return entries;
    }
    function noteError(){label('草稿未保存，请手动保存工程')}
    function flush() {
      clearTimeout(timer);
      const job=pending;
      if(!job||job.ticket!==ticket||!enabled)return writing;
      pending=null;
      writing=save(job);
      return writing;
    }
    async function save(job) {
      try{
        job.thumb=thumbnail(job.value);
        const blob=await pack(job.value);
        if(ticket!==job.ticket||!enabled)return;
        const entry={id:job.id,time:Date.now(),blob,name:job.value.base.name,thumb:job.thumb};
        await tx('readwrite',s=>{
          s.put(entry);
          const read=s.getAll();
          read.onsuccess=()=>{
            const drop=read.result.sort((a,b)=>b.time-a.time).slice(limit);
            for(const item of drop)s.delete(item.id);
          };
        });
        if(ticket===job.ticket){label('草稿已保存');$('draftDot').hidden=false}
      }catch{if(ticket===job.ticket)noteError()}
    }
    function cancel() {clearTimeout(timer);pending=null;ticket++;}
    function schedule(value) {
      if(!enabled||!value?.top||!value.base||last===value)return;
      cancel();last=value;
      const thisTicket=ticket;
      pending={ticket,id,value,thumb:null};label('正在留存草稿…');
      timer=setTimeout(()=>{
        if(!pending||thisTicket!==ticket)return;
        flush();
      },650);
    }
    function start(value,existing) {
      cancel();id=existing||generate();last=value;label('');
    }
    async function library() {
      const holder=$('draftList');
      holder.replaceChildren();
      try{
        await flush();
        const entries=await refresh();
        for(const e of entries){
          const row=document.createElement('div');row.className='draft-row';
          const load=document.createElement('button');load.className='draft-open';
          const img=new Image();img.src=e.thumb||'';img.alt='';
          const name=document.createElement('span');name.textContent=e.name;
          const time=document.createElement('small');time.textContent=new Date(e.time).toLocaleString('zh-CN',{hour12:false});
          name.append(time);load.append(img,name);
          load.onclick=()=>{if(!blocked()){$('draftsDialog').close();open(e.blob,e.id)}};
          const remove=document.createElement('button');remove.className='ib';remove.title='删除草稿';
          remove.setAttribute('aria-label','删除草稿 '+e.name);
          remove.innerHTML='<svg class="icon" aria-hidden="true"><use href="#i-trash"/></svg>';
          remove.onclick=async()=>{
            if(!confirm('确定删除这份本机草稿吗？已保存的工程和导出图片会保留。'))return;
            try{
              if(e.id===id)start(current());
              await tx('readwrite',s=>s.delete(e.id));row.remove();await refresh();
            }catch{notify('未能删除草稿。')}
          };
          row.append(load,remove);holder.append(row);
        }
      }catch{holder.textContent='当前无法使用本机草稿，请用「保存」保留工程。'}
      if(!$('draftsDialog').open)$('draftsDialog').showModal();
    }
    $('draftLibrary').onclick=()=>{if(!blocked())library()};
    check.onchange=()=>{
      enabled=check.checked;
      try{localStorage.setItem('local.recovery',enabled?'on':'off')}catch{}
      if(enabled){last=null;schedule(current())}
      else {cancel();label('已关闭自动草稿')}
    };
    document.addEventListener('visibilitychange',()=>{if(document.hidden&&pending)flush()});
    refresh().catch(()=>{check.disabled=true;check.checked=enabled=false;noteError()});
    return {schedule,start,flush};
  }
  window.LocalDrafts=Object.freeze({create});
})();

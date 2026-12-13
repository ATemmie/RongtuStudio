/* Workers do not share the user's editing surface or block the UI. */
(() => {
  'use strict';
  const endpoint=new URL('vision-worker.js',document.currentScript.src);
  const depthCache=new WeakMap(), lanes=new Map();
  let id=0;
  const unavailable=()=>new Error('本机识别模块暂时不可用。');
  function stop(kind,error) {
    const lane=lanes.get(kind);
    if(!lane)return;
    lanes.delete(kind);
    clearTimeout(lane.timer);
    lane.worker.terminate();
    for(const task of lane.jobs.values()) { clearTimeout(task.timer); task.reject(error||unavailable()); }
    lane.jobs.clear();
  }
  function channel(kind) {
    let lane=lanes.get(kind);
    if(lane) {clearTimeout(lane.timer);return lane;}
    const worker = new Worker(endpoint,{name:'叠景 · '+(kind==='depth'?'空间分析':'立绘轮廓')});
    lane={worker,jobs:new Map()};
    lanes.set(kind,lane);
    worker.onerror=event=>{event.preventDefault();stop(kind,unavailable())};
    worker.onmessage=event=>{
      const job=lane.jobs.get(event.data.id);
      if(!job)return;
      if(event.data.stage){job.progress?.(event.data.stage);return;}
      lane.jobs.delete(event.data.id);
      clearTimeout(job.timer);
      if(event.data.error)job.reject(unavailable());else job.resolve(event.data);
      if(!lane.jobs.size)lane.timer=setTimeout(()=>stop(kind),kind==='anime'?15000:45000);
    };
    return lane;
  }
  async function infer(kind,source,matte,progress) {
    const lane=channel(kind);
    const image=await createImageBitmap(source);
    const mask=matte?await createImageBitmap(matte):null;
    if(lanes.get(kind)!==lane){image.close();mask?.close();throw new DOMException('已取消','AbortError')}
    const request=++id;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>stop(kind,unavailable()),kind==='anime'?75000:35000);
      lane.jobs.set(request,{resolve,reject,timer,progress});
      lane.worker.postMessage({id:request,kind,image,mask},mask?[image,mask]:[image]);
    });
  }
  function depth(image,mask=null) {
    if(!image)return Promise.resolve(null);
    let cache=depthCache.get(image);
    if(!cache){cache=new Map();depthCache.set(image,cache)}
    if(cache.has(mask))return cache.get(mask).promise;
    const item={map:null};
    item.promise=infer('depth',image,mask).then(({w,h,bytes})=>{
      const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
      const ctx=canvas.getContext('2d');
      const d=ctx.createImageData(w,h);
      for(let i=0;i<w*h;i++){
        d.data[4*i]=d.data[4*i+1]=d.data[4*i+2]=bytes[i];d.data[4*i+3]=255;
      }
      ctx.putImageData(d,0,0);
      item.map={w,h,bytes,canvas};
      return item.map;
    }).catch(()=>null);
    cache.set(mask,item);
    return item.promise;
  }
  async function animeMask(image,progress) {
    const {w,h,bytes}=await infer('anime',image,null,progress);
    let fg=0,bg=0;
    const src=document.createElement('canvas');src.width=w;src.height=h;
    const ctx=src.getContext('2d');
    const a=ctx.createImageData(w,h);
    for(let i=0;i<w*h;i++){
      if(bytes[i]>128)fg++;else if(bytes[i]<40)bg++;
      a.data[4*i]=a.data[4*i+1]=a.data[4*i+2]=255;
      a.data[4*i+3]=(bytes[i]-16)*1.11;
    }
    if(fg<.002*w*h||bg<.004*w*h)throw new Error('没有识别到清晰的人物轮廓。');
    ctx.putImageData(a,0,0);
    return src;
  }
  window.LocalVision=Object.freeze({depth,animeMask,
    peek:(image,mask=null)=>depthCache.get(image)?.get(mask)?.map||null,
    cancel:()=>stop('anime',new DOMException('已取消抠图','AbortError'))});
})();

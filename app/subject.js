(() => {
  'use strict';
  const masks = new WeakMap(), analyses = new WeakMap();
  const unit = x=>Math.max(0,Math.min(1,x));
  const smooth = x=>x*x*(3-2*x);
  function cacheFor(asset) {
    if (!masks.has(asset)) masks.set(asset, new Map());
    return masks.get(asset);
  }
  function canvasFor(source, maxEdge) {
    const scale = Math.min(1, maxEdge / Math.max(source.width,source.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1,Math.round(source.width * scale));
    c.height = Math.max(1,Math.round(source.height * scale));
    const ctx = c.getContext('2d',{willReadFrequently:true});
    ctx.imageSmoothingQuality='high';
    ctx.drawImage(source,0,0,c.width,c.height);
    return {c,ctx};
  }
  function inspect(source) {
    if(analyses.has(source))return analyses.get(source);
    const {c,ctx} = canvasFor(source,192);
    const d = ctx.getImageData(0,0,c.width,c.height).data;
    const hist=new Map(), border=[];
    let transparent=0,green=0;
    for(let y=0;y<c.height;y++)for(let x=0;x<c.width;x++){
      const i=4*(y*c.width+x);
      if(d[i+3]<128)transparent++;
      if(x>c.width*.038&&x<c.width*.962-1&&y>c.height*.038&&y<c.height*.962-1)continue;
      if(d[i+3]<200)continue;
      const r=d[i],g=d[i+1],b=d[i+2];
      if(g>65 && g-Math.max(r,b)>Math.max(45,.32*g))green++;
      const key=(r>>4)*256+(g>>4)*16+(b>>4);
      const group=hist.get(key)||[0,0,0,0];
      group[0]+=r;group[1]+=g;group[2]+=b;group[3]++;hist.set(key,group);border.push(i);
    }
    const mode=[...hist.values()].sort((a,b)=>b[3]-a[3])[0]||[255,255,255,1];
    const key=mode.slice(0,3).map(v=>v/mode[3]);
    const same=border.filter(i=>Math.max(Math.abs(d[i]-key[0]),Math.abs(d[i+1]-key[1]),Math.abs(d[i+2]-key[2]))<14).length;
    const pure=border.filter(i=>Math.max(Math.abs(d[i]-key[0]),Math.abs(d[i+1]-key[1]),Math.abs(d[i+2]-key[2]))<4).length;
    const info={transparent:transparent>c.width*c.height*.003,green:green>border.length*.50,
      flat:same>border.length*.78||(pure>border.length*.49&&same>border.length*.54),key};
    analyses.set(source,info);return info;
  }
  // Build a trimap from a border flood. A second pass evaluates enclosed gaps:
  // a white pixel in the middle of a blouse is different from one visible through
  // a loose strand a few pixels away from the outer background.
  function flatMask(source,key,green) {
    const {c,ctx}=canvasFor(source,3072);
    const w=c.width,h=c.height,n=w*h;
    const pixels=ctx.getImageData(0,0,w,h),d=pixels.data;
    const confidence=new Uint8ClampedArray(n);
    const [kr,kg,kb]=key;
    for(let j=0,i=0;j<n;j++,i+=4) {
      const r=d[i],g=d[i+1],b=d[i+2];
      const delta=Math.max(Math.abs(r-kr),Math.abs(g-kg),Math.abs(b-kb));
      const excess=g-Math.max(r,b);
      confidence[j]=green?255*smooth(unit((excess-6)/Math.max(39,.73*g))):
        255*smooth(unit((44-delta)/35));
    }
    const queue=new Int32Array(n),seen=new Uint8Array(n);
    let end=0;
    function visit(i) {
      if(!seen[i]&&confidence[i]>=147){seen[i]=1;queue[end++]=i}
    }
    for(let x=0;x<w;x++){visit(x);visit((h-1)*w+x)}
    for(let y=0;y<h;y++){visit(y*w);visit((y+1)*w-1)}
    function grow(start){
      for(let k=start;k<end;k++){
        const j=queue[k],x=j%w;
        if(x)visit(j-1);if(x<w-1)visit(j+1);
        if(j>=w)visit(j-w);if(j<n-w)visit(j+w);
      }
    }
    grow(0);
    const dist=new Uint8Array(n);
    // Truncated two-pass distance in pixels. 0 = known background.
    function distances() {
      for(let i=0;i<n;i++){
        dist[i]=seen[i]===1?0:Math.min(250,(i%w?dist[i-1]:250)+1,(i>=w?dist[i-w]:250)+1);
      }
      for(let i=n-1;i>=0;i--)if(dist[i])dist[i]=Math.min(dist[i],
        (i%w!==w-1?dist[i+1]:250)+1,(i<n-w?dist[i+w]:250)+1);
    }
    distances();
    let changed=false;
    const neck=Math.max(2,Math.round(.018*Math.min(w,h)));
    for(let i=0;i<n;i++) {
      if(seen[i]||confidence[i]<147)continue;
      const start=end;visit(i);grow(start);
      let min=255,max=0,pure=0;
      for(let k=start;k<end;k++){
        const j=queue[k],t=dist[j];
        min=Math.min(min,t);max=Math.max(max,t);
        if(confidence[j]>240)pure++;
      }
      const count=end-start;
      const gap=min<=neck&&max<=neck*5+4&&count<n*.031&&pure>=Math.max(.50*count,1);
      const slit=min<=Math.max(3,neck*.32)&&max<=neck*2&&count<=n*.005;
      if(gap||slit)changed=true;
      else for(let k=start;k<end;k++)seen[queue[k]]=2;
    }
    if(changed)distances();
    let present=0;
    // Estimate subpixel coverage by projecting the source colour onto the line
    // between the backing colour and a nearby, similarly coloured opaque pixel.
    for(let j=0,i=0;j<n;j++,i+=4){
      let a=1;
      if(dist[j]===0&&confidence[j]>=254)a=0;
      else if(dist[j]===0&&green)a=1-confidence[j]/255;
      else if(dist[j]<=3) {
        const x=j%w,y=Math.floor(j/w);
        const dr=d[i]-kr,dg=d[i+1]-kg,db=d[i+2]-kb;
        const norm=dr*dr+dg*dg+db*db;
        let best=norm;
        const radius=dist[j]<=1?3:2;
        for(let v=Math.max(0,y-radius);v<=Math.min(h-1,y+radius);v++)
          for(let u=Math.max(0,x-radius);u<=Math.min(w-1,x+radius);u++){
            const k=(v*w+u)*4;
            const r=d[k]-kr,g=d[k+1]-kg,b=d[k+2]-kb;
            const value=r*r+g*g+b*b;
            if(value<best)continue;
            const dot=r*dr+g*dg+b*db;
            if(dot>0&&dot*dot>=.982*norm*value)best=value;
          }
        if(best>norm*1.045){
          const estimated=Math.sqrt(norm/best);
          const bound=Math.max(dr<0?-dr/Math.max(1,kr):dr/Math.max(1,255-kr),
            dg<0?-dg/Math.max(1,kg):dg/Math.max(1,255-kg),db<0?-db/Math.max(1,kb):db/Math.max(1,255-kb));
          a=1-(1-Math.max(bound,estimated))*(dist[j]<=1?1:dist[j]===2?.73:.29);
        }
        if(dist[j]===0)a=Math.min(a,.20);
        if(green&&seen[j]!==2)a=Math.min(a,1-confidence[j]/255);
      }
      if(a>.44)present++;
      d[i+3]=255*a;
    }
    if(present<n*.0015||present>n*.999)return null;
    for(let i=0;i<d.length;i+=4)d[i]=d[i+1]=d[i+2]=255;
    ctx.putImageData(pixels,0,0);return c;
  }
  function matteKey(method,info) {
    if(method==='green'||(method==='auto'&&info.green))return {color:info.key,green:true};
    if(method==='plain'||(method==='auto'&&info.flat))return {color:info.key};
    return null;
  }
  async function prepare(asset,method,options={}) {
    if(!asset)return '';
    const cache=cacheFor(asset);
    if(cache.has(method))return cache.get(method).note;
    const info=inspect(asset.image), auto=method==='auto';
    let mask=null, key=null, note, actual=method;
    if(method==='original')note='保留整张原图，可用画笔修整。';
    else if(auto&&info.transparent) {note='已使用素材自带的透明轮廓';actual='transparent';}
    else {
      key=matteKey(method,info);
      if(key){
        mask=flatMask(asset.image,key.color,key.green&&!info.flat);
        if(mask){actual=key.green?'green':'plain';note=key.green?'已去除绿幕并减弱边缘绿光':'已移除与四周相连的纯色背景';}
        else key=null;
      }
      if(!mask&&(method==='anime'||(auto&&!options.legacy))){
        try{
          options.progress?.('loading');
          mask=await window.LocalVision.animeMask(asset.image,options.progress);
          actual='anime';note='已在本机提取立绘，可用画笔微调发丝';
        }catch(error){
          if(error.name==='AbortError')throw error;
          if(method==='anime')throw new Error('未能完整提取立绘。可试试「人像照片」或「纯色背景」。');
        }
      }
      if(!mask&&(auto||method==='photo')){
        try {
          options.progress?.('quick');
          mask=await window.PortraitSeg.extract(asset.image);
          if(mask){actual='photo';note='已使用本机人像识别，可用画笔修边';}
        }catch{mask=null}
      }
      if(!mask){
        actual='original';
        note='没有找到清晰轮廓，已保留原图。可切换去底方式或用画笔。';
      }
    }
    const entry={mask,note,key,actual};
    cache.set(method,entry);
    if(mask&&auto&&!cache.has(actual))cache.set(actual,entry);
    return note;
  }
  function get(asset,method) { return masks.get(asset)?.get(method); }
  async function encode(asset,method) {
    const entry=get(asset,method);
    if(!entry?.mask)return null;
    if(!entry.blob)entry.blob=await new Promise((resolve,reject)=>entry.mask.toBlob(
      blob=>blob?resolve(blob):reject(new Error('未能保存人物轮廓。')),'image/png'));
    return entry.blob;
  }
  async function restore(asset,method,blob) {
    const bitmap=await createImageBitmap(blob);
    try {
      const {c}=canvasFor(bitmap,4096);
      const expected=asset.image.width/asset.image.height;
      if(Math.abs(c.width-c.height*expected)>Math.max(3,expected*2))throw new Error('工程内的人物轮廓尺寸与原图不符。');
      cacheFor(asset).set(method,{mask:c,blob,key:matteKey(method,inspect(asset.image)),note:'已载入工程保存的人物轮廓'});
    }finally{bitmap.close()}
  }
  window.SubjectMatte=Object.freeze({prepare,get,encode,restore,inspect});
})();

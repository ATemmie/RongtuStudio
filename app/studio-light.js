/* Controls and readback are shared by previews, style thumbnails, projects and export.
   The GPU context has a bounded set of slots and never retains project history. */
(() => {
  'use strict';
  const K=window.SceneKit;
  let pipeline, fault='';
  const layers=new Map();
  const vertex='#version 300 es\nout vec2 uv;\nvoid main(){ vec2 p = vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2)); uv=vec2(p.x,1.-p.y); gl_Position=vec4(p*2.-1.,0.,1.); }';
  function create() {
    const surface=document.createElement('canvas');
    const gl=surface.getContext('webgl2',{alpha:true,antialias:false,premultipliedAlpha:true,depth:false,stencil:false,preserveDrawingBuffer:false});
    if(!gl)throw new Error('此设备未开启画布加速。');
    const program=gl.createProgram();
    function shader(type,src) {
      const id=gl.createShader(type);gl.shaderSource(id,src);gl.compileShader(id);
      if(!gl.getShaderParameter(id,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(id));
      gl.attachShader(program,id);gl.deleteShader(id);
    }
    shader(gl.VERTEX_SHADER,vertex);shader(gl.FRAGMENT_SHADER,window.LensProgram);
    gl.linkProgram(program);
    if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    gl.disable(gl.DEPTH_TEST);gl.disable(gl.DITHER);gl.disable(gl.BLEND);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,true);
    const names=new Map();
    function uniform(name) {
      if(!names.has(name))names.set(name,gl.getUniformLocation(program,name));
      return names.get(name);
    }
    const set=(name,value)=>{
      const u=uniform(name);
      if(typeof value==='number')gl.uniform1f(u,value);
      else if(value.length===9)gl.uniformMatrix3fv(u,false,value);
      else if(value.length===2)gl.uniform2fv(u,value);
      else if(value.length===3)gl.uniform3fv(u,value);
      else gl.uniform4fv(u,value);
    };
    const int=(name,value)=>gl.uniform1i(uniform(name),Number(value));
    const slots=['sceneTex','subjectTex','depthTex','shapeTex','frontTex','toneTex'].map((name,index)=>{
      const slot=gl.createTexture();
      gl.activeTexture(gl.TEXTURE0+index);gl.bindTexture(gl.TEXTURE_2D,slot);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,index<2?gl.LINEAR_MIPMAP_LINEAR:gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
      int(name,index);
      return {slot,source:undefined};
    });
    function upload(i,source) {
      const loc=slots[i];
      if(loc.source===source)return;
      gl.activeTexture(gl.TEXTURE0+i);gl.bindTexture(gl.TEXTURE_2D,loc.slot);
      if(!source)gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(4));
      else gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,source);
      if(i<2)gl.generateMipmap(gl.TEXTURE_2D);
      loc.source=source;
    }
    surface.addEventListener('webglcontextlost',event=>{event.preventDefault();pipeline=null;fault='画面加速暂停'});
    surface.addEventListener('webglcontextrestored',()=>{pipeline=null;fault=''});
    return {surface,gl,set,int,upload};
  }
  function layerPaint(doc,drawStroke,space) {
    const list=(doc.strokes||[]).filter(s=>s.space===space);
    if(!list.length){layers.delete(space);return null}
    const base=space==='scene'?doc.base:doc.top;
    const prior=layers.get(space);
    const last=list.at(-1).points.length,live=!!doc.liveStroke&&list.at(-1)===doc.strokes.at(-1);
    if(prior&&prior.live===live&&prior.base===base&&prior.last===last&&prior.list.length===list.length&&list.every((v,i)=>prior.list[i]===v))return prior.canvas;
    const factor=Math.min(1,(live?1024:3072)/Math.max(base.width,base.height));
    const ctx=K.canvas(base.width*factor,base.height*factor);
    const {width:w,height:h}=ctx.canvas;
    const count=list.length-1;
    const reuse=prior&&prior.base===base&&prior.list.length===list.length&&
      list.slice(0,count).every((s,i)=>prior.list[i]===s)&&prior.layer?.width===w&&prior.layer?.height===h;
    let layer=reuse?prior.layer:null;
    if(!layer){
      ctx.fillStyle='#808080';ctx.fillRect(0,0,w,h);
      for(let i=0;i<count;i++)drawStroke(ctx,list[i],w,h,live);
      if(live&&count>1){
        const temp=K.canvas(w,h);temp.drawImage(ctx.canvas,0,0);layer=temp.canvas;
      }
    }else ctx.drawImage(layer,0,0);
    drawStroke(ctx,list[count],w,h,live);
    layers.set(space,{base,list,last,live,canvas:ctx.canvas,layer});
    return ctx.canvas;
  }
  function layout(doc,drawStroke) {
    const {width:w,height:h}=doc;
    const actor=K.subject(doc,drawStroke);
    const top=K.transform(doc.top,doc.topTransform,w,h);
    const base=doc.base?K.transform(doc.base,doc.baseTransform,w,h,false):null;
    const light=base?K.lighting(doc,actor.box,top,base):null;
    return {actor,top,base,light,front:base?layerPaint(doc,drawStroke,'scene'):null,
      tone:base?layerPaint(doc,drawStroke,'tone'):null};
  }
  function renderGL(ctx,doc,w,h,L,before) {
    pipeline ||= create();
    const {gl,surface,set,int,upload}=pipeline;
    if(gl.isContextLost())throw new Error('显卡上下文已释放。');
    if(surface.width!==w||surface.height!==h){surface.width=w;surface.height=h;}
    if(gl.drawingBufferWidth!==w||gl.drawingBufferHeight!==h)throw new Error('显卡不支持这个画布尺寸。');
    gl.viewport(0,0,w,h);
    const {actor,top,base,light:a,front}=L;
    const s=doc.studio,p=doc.portrait,b=actor.box;
    upload(0,doc.base);upload(1,actor.image);
    upload(2,doc.baseDepth?.canvas||null);upload(3,doc.topDepth?.canvas||null);upload(4,front);
    upload(5,L.tone);int('tonePaint',!!L.tone);
    set('toScene',base.matrix);set('toActor',top.matrix);
    set('docSize',[doc.width,doc.height]);
    set('sourceSize',[doc.base.width,doc.base.height]);set('actorSize',[actor.image.width,actor.image.height]);
    set('direction',[a.dx,a.dy]);set('localLight',[(a.dx*top.c+a.dy*top.s)*top.m,a.dy*top.c-a.dx*top.s]);
    set('point',[a.point.x,a.point.y]);
    const sun=s.point||a.hot;
    set('lightSource',[sun.x,sun.y]);
    set('sky',a.key);set('bounce',a.ambient);
    set('sceneInfo',[a.value,a.backlit,a.contrast]);set('subjectInfo',[b.value,b.dark,a.height]);
    set('box',[b.l,b.t,b.r,b.b]);
    set('facePos',[a.face.x,a.face.y]);
    const radius=Math.min(b.ww*actor.image.width*.244,b.hh*actor.image.height*(b.cropped?.145:.098));
    set('faceSize',[Math.max(.012,radius/actor.image.width),Math.max(.012,radius*1.20/actor.image.height)]);
    const contact=v=>[v.x,v.y,v.size];
    set('contactA',contact(a.feet[0]));set('contactB',contact(a.feet[1]||a.feet[0]));
    set('portrait',[p.ambient,p.shadow,p.rim,s.face]);
    set('lens',[s.bloom,s.blur,s.air,0]);set('grade',[s.grade,s.warmth,0,0]);
    set('extra',[s.shafts,0,s.ground,0]);set('contour',[s.detail,s.grain,s.edge,0]);
    set('strength',s.strength);set('exposure',s.exposure);set('opacity',doc.opacity);
    set('overlap',s.overlap);set('floorLevel',Math.max(.42,a.occlusion));set('whiteLevel',a.white);
    set('volume',s.volume);
    int('hasDepth',!!doc.baseDepth);int('hasShape',!!doc.topDepth);
    int('grounded',!b.cropped&&a.height>.08&&a.height<2.5);
    int('frontPaint',!!front);int('styleId',K.style(s.style).index);int('before',!!before);
    gl.drawArrays(gl.TRIANGLES,0,3);
    if(gl.isContextLost())throw new Error('画布加速不可用。');
    ctx.drawImage(surface,0,0,w,h);
  }
  function draw(ctx,doc,w,h,drawStroke,before) {
    const L=layout(doc,drawStroke);
    if(!doc.base){
      const tr=K.transform(L.actor.image,doc.topTransform,w,h);tr.draw(ctx,L.actor.image);return;
    }
    if(!fault){
      try{renderGL(ctx,doc,w,h,L,before);return;}
      catch(error){fault=error.message||'画布加速不可用';console.warn('使用兼容绘制。',fault);}
    }
    window.SoftwareLight.draw(ctx,doc,w,h,L,before);
  }
  window.StudioLight=Object.freeze({draw,layout,get fallback(){return fault;}});
})();

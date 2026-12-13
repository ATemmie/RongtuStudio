/* All input stays inside this worker. Only packaged, same-origin files are read.
   See vendor/sight/SOURCES.txt for model authors and preprocessing. */
'use strict';
const root = new URL('./vendor/', self.location.href);
let runtime, pendingSession;
async function load(kind) {
  runtime = await import(new URL('portrait/ort-api.js', root).href);
  runtime.env.wasm.numThreads = 1;
  runtime.env.wasm.wasmPaths = {
    mjs:new URL('portrait/ort-module.js',root).href, wasm:new URL('portrait/ort.wasm',root).href
  };
  const url = new URL(kind === 'anime' ? 'sight/anime.onnx' : 'sight/depth-small.onnx',root);
  return runtime.InferenceSession.create(url.href, {executionProviders:['wasm'], graphOptimizationLevel:'all'});
}
const clamp = (v,a,b) => Math.max(a,Math.min(b,v));
function raster(image, mask, anime) {
  const w = image.width, h = image.height;
  // DINOv2 works on a grid of 14px patches. Bound memory even on panoramas.
  const quantize = v => clamp(Math.round(28*v/Math.max(w,h)),8,28)*14;
  const width = anime ? 1024 : quantize(w);
  const height = anime ? 1024 : quantize(h);
  const target = new OffscreenCanvas(width,height);
  const ctx = target.getContext('2d',{willReadFrequently:true});
  const k = Math.min(width/w,height/h);
  const cw = anime ? Math.max(1,Math.floor(w*k)) : width;
  const ch = anime ? Math.max(1,Math.floor(h*k)) : height;
  const x = (width-cw)>>1, y = (height-ch)>>1;
  ctx.imageSmoothingQuality='high';
  ctx.drawImage(image,x,y,cw,ch);
  if (mask) {
    ctx.globalCompositeOperation='destination-in';
    ctx.drawImage(mask,x,y,cw,ch);
  }
  ctx.globalCompositeOperation='destination-over';
  ctx.fillStyle = anime ? '#000' : '#888';
  ctx.fillRect(0,0,width,height);
  const rgb = ctx.getImageData(0,0,width,height).data;
  const n = width*height, data = new Float32Array(n*3);
  const mean = anime ? [0,0,0] : [.485,.456,.406];
  const dev = anime ? [1,1,1] : [.229,.224,.225];
  for (let c=0;c<3;c++) {
    const a=1/(255*dev[c]), b=mean[c]/dev[c];
    for (let j=c,i=c*n;j<rgb.length;j+=4,i++) data[i]=rgb[j]*a-b;
  }
  return {tensor:new runtime.Tensor('float32',data,[1,3,height,width]),width,height,x,y,cw,ch};
}
async function infer(job) {
  const anime = job.kind === 'anime';
  pendingSession ||= load(job.kind);
  const session = await pendingSession;
  const input = raster(job.image, job.mask, anime);
  let outputs;
  try {
    self.postMessage({id:job.id,stage:'running'});
    outputs = await session.run({[session.inputNames[0]]:input.tensor});
    const out=outputs[session.outputNames[0]];
    const {x,y,cw,ch,width,height}=input;
    if (out.data.length !== width*height) throw new Error('识别结果尺寸有误。');
    let lo=0, hi=1;
    if (!anime) {
      // The model predicts relative inverse depth, not a distance in metres.
      const sample=out.data.slice().sort();
      lo=sample[Math.floor(sample.length*.005)]; hi=sample[Math.floor(sample.length*.995)];
      if (!(hi-lo>.0001)) throw new Error('未识别出明显的远近关系。');
    }
    const bytes=new Uint8ClampedArray(cw*ch);
    for (let j=0;j<ch;j++) {
      const start=(j+y)*width+x;
      for (let i=0;i<cw;i++) bytes[j*cw+i]=(out.data[start+i]-lo)*(255/(hi-lo));
    }
    self.postMessage({id:job.id,bytes,w:cw,h:ch},[bytes.buffer]);
  } finally {
    input.tensor.dispose();
    if (outputs) for(const out of Object.values(outputs))out.dispose();
  }
}
let queue=Promise.resolve();
self.onmessage = event => {
  const job=event.data;
  queue=queue.then(()=>infer(job)).catch(e=>{
    self.postMessage({id:job.id,error:String(e?.message||'本机识别未完成。').slice(0,200)});
  }).finally(()=>{job.image.close();job.mask?.close()});
};


/* Local person selection. Model and runtime notices are in vendor/portrait/. */
(() => {
  'use strict';
  const assets = new URL('./vendor/portrait/', document.currentScript.src);
  const inputSize = 192;
  let runtimePromise;

  function surface(width, height) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }

  async function getRuntime() {
    if (!runtimePromise) {
      runtimePromise = (async () => {
        const ort = await import(new URL('ort-api.js', assets).href);
        ort.env.wasm.numThreads = 1;
        ort.env.wasm.wasmPaths = {
          mjs: new URL('ort-module.js', assets).href,
          wasm: new URL('ort.wasm', assets).href
        };
        const session = await ort.InferenceSession.create(new URL('pphumanseg.onnx', assets).href, {
          executionProviders: ['wasm'], graphOptimizationLevel: 'all'
        });
        return {ort, session};
      })().catch(error => {
        runtimePromise = null;
        throw new Error('本机人物识别模块未能启动。' + (error.message || ''));
      });
    }
    return runtimePromise;
  }

  function makeInput(source, ort) {
    const small = surface(inputSize, inputSize);
    const ctx = small.getContext('2d', {willReadFrequently:true});
    ctx.fillStyle = '#888';
    ctx.fillRect(0, 0, inputSize, inputSize);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, inputSize, inputSize);
    const pixels = ctx.getImageData(0, 0, inputSize, inputSize).data;
    const plane = inputSize * inputSize;
    const data = new Float32Array(3 * plane);
    for (let i = 0; i < plane; i++) {
      for (let c = 0; c < 3; c++) data[c * plane + i] = pixels[4 * i + c] / 127.5 - 1;
    }
    return new ort.Tensor('float32', data, [1, 3, inputSize, inputSize]);
  }

  async function infer(source) {
    const {ort, session} = await getRuntime();
    const input = makeInput(source, ort);
    let outputs;
    try {
      outputs = await session.run({[session.inputNames[0]]: input});
      const output = outputs[session.outputNames[0]];
      const [,channels,height,width] = output.dims;
      if (channels !== 2) throw new Error('人物识别模型返回了未知的图像格式。');
      const mask = surface(width, height);
      const ctx = mask.getContext('2d');
      const image = ctx.createImageData(width,height);
      const plane = width * height;
      let personPixels = 0;
      for (let i = 0; i < plane; i++) {
        const probability = output.data[plane + i];
        if (probability > 0.5) personPixels++;
        image.data[4 * i] = image.data[4 * i + 1] = image.data[4 * i + 2] = probability * 255;
        image.data[4 * i + 3] = 255;
      }
      if (personPixels < plane * .003) throw new Error('没有识别到清晰的人物。可以换一张人物更大的照片，或用画笔手动融合。');
      ctx.putImageData(image, 0, 0);
      return mask;
    } finally {
      input.dispose();
      if (outputs) Object.values(outputs).forEach(tensor => tensor.dispose());
    }
  }

  // A separable box mean supplies the local statistics for an edge-aware guided filter.
  function boxMean(values, width, height, radius) {
    const horizontal = new Float32Array(values.length);
    const result = new Float32Array(values.length);
    for (let row = 0; row < height; row++) {
      const start = row * width;
      let sum = 0;
      for (let x = 0; x < Math.min(radius, width); x++) sum += values[start+x];
      for (let x = 0; x < width; x++) {
        if (x+radius < width) sum += values[start+x+radius];
        if (x-radius > 0) sum -= values[start+x-radius-1];
        horizontal[start+x] = sum / (Math.min(width-1,x+radius)-Math.max(0,x-radius)+1);
      }
    }
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let y = 0; y < Math.min(radius, height); y++) sum += horizontal[y*width+x];
      for (let y = 0; y < height; y++) {
        if (y+radius < height) sum += horizontal[(y+radius)*width+x];
        if (y-radius > 0) sum -= horizontal[(y-radius-1)*width+x];
        result[y*width+x] = sum / (Math.min(height-1,y+radius)-Math.max(0,y-radius)+1);
      }
    }
    return result;
  }

  function refine(mask, photo, width, height) {
    const count = width*height;
    const guide = new Float32Array(count);
    const estimate = new Float32Array(count);
    const square = new Float32Array(count);
    const product = new Float32Array(count);
    const radius = Math.max(2,Math.round(Math.min(width,height)/85));
    for (let i = 0; i < count; i++) {
      const p = i*4;
      guide[i] = (0.2126*photo[p]+0.7152*photo[p+1]+0.0722*photo[p+2])/255;
      estimate[i] = mask[p]/255;
      square[i] = guide[i]*guide[i];
      product[i] = guide[i]*estimate[i];
    }
    const meanGuide = boxMean(guide,width,height,radius);
    const meanMask = boxMean(estimate,width,height,radius);
    const meanSquare = boxMean(square,width,height,radius);
    const meanProduct = boxMean(product,width,height,radius);
    for (let i = 0; i < count; i++) {
      const variance = Math.max(0,meanSquare[i]-meanGuide[i]*meanGuide[i]);
      const covariance = meanProduct[i]-meanGuide[i]*meanMask[i];
      square[i] = covariance / (variance + .001);
      product[i] = meanMask[i] - square[i]*meanGuide[i];
    }
    const a = boxMean(square,width,height,radius);
    const b = boxMean(product,width,height,radius);
    for (let i = 0; i < count; i++) {
      const p = i*4;
      const confidence = (a[i]*guide[i]+b[i]-.08)/.84;
      mask[p] = mask[p+1] = mask[p+2] = 255;
      mask[p+3] = 255*Math.max(0,Math.min(1,confidence));
    }
  }

  function hasCutout(pixels,width,height) {
    let empty = 0, edges = 0, clearEdges = 0, present = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const alpha = pixels[(y*width+x)*4+3];
        if (alpha < 8) empty++;
        if (alpha > 80) present++;
        if (x === 0 || y === 0 || x === width-1 || y === height-1) {
          edges++;
          if (alpha < 8) clearEdges++;
        }
      }
    }
    return empty > width*height*.03 && present > width*height*.003 && clearEdges > edges*.1;
  }

  async function extract(source) {
    const w = source?.naturalWidth || source?.width;
    const h = source?.naturalHeight || source?.height;
    if (!w || !h) throw new Error('请先放入一张人物图片。');
    const ratio = Math.min(1,1024/Math.max(w,h));
    const width = Math.max(1,Math.round(w*ratio)), height = Math.max(1,Math.round(h*ratio));
    const result = surface(width,height);
    const ctx = result.getContext('2d',{willReadFrequently:true});
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source,0,0,width,height);
    const photo = ctx.getImageData(0,0,width,height);
    if (hasCutout(photo.data,width,height)) {
      for (let i = 0; i < photo.data.length; i += 4) {
        photo.data[i] = photo.data[i+1] = photo.data[i+2] = 255;
      }
      ctx.putImageData(photo,0,0);
      return result;
    }
    const coarse = await infer(result);
    ctx.drawImage(coarse,0,0,width,height);
    const mask = ctx.getImageData(0,0,width,height);
    refine(mask.data,photo.data,width,height);
    ctx.putImageData(mask,0,0);
    return result;
  }

  window.PortraitSeg = Object.freeze({extract});
})();

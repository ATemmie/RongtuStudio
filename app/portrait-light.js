/* Scene-aware lighting on a solid foreground, with an inner, directional rim. */
(() => {
  'use strict';
  const targets = new WeakMap();
  const backgrounds = new WeakMap();
  const subjects = new WeakMap();
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const level = x => clamp(Number.isFinite(x) ? x : 0, 0, 1);
  const luma = rgb => .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
  const mix = (a, b, t) => a + (b - a) * t;
  const rgb = c => 'rgb(' + c.map(x => Math.round(clamp(x, 0, 255))).join(',') + ')';
  const rgba = (c, a) => 'rgba(' + c.map(Math.round).join(',') + ',' + a + ')';

  function buffer(w, h, read = false) {
    const el = document.createElement('canvas');
    el.width = w;
    el.height = h;
    return el.getContext('2d', {willReadFrequently: read});
  }

  // Sample the same small scene at every preview and export resolution.
  function sampleBackground(doc, drawPhoto, width, height) {
    if (!doc.base) return null;
    const tr = doc.baseTransform || {};
    const ratio = (doc.width > 0 && doc.height > 0) ? doc.width / doc.height : width / height;
    const key = [ratio, tr.x, tr.y, tr.scale].join('|');
    const last = backgrounds.get(doc.base);
    if (last?.key === key) return last;
    const w = Math.max(1, Math.round(96 * Math.min(1, ratio)));
    const h = Math.max(1, Math.round(96 * Math.min(1, 1 / ratio)));
    const ctx = buffer(w, h, true);
    drawPhoto(ctx, doc.base, tr, w, h);
    const result = {key, w, h, data:ctx.getImageData(0, 0, w, h).data};
    backgrounds.set(doc.base, result);
    return result;
  }

  function originalPixels(source) {
    const width = source.naturalWidth || source.width, height = source.naturalHeight || source.height;
    let ctx = source.getContext?.('2d');
    if (!ctx) {
      ctx = buffer(width,height,true);
      ctx.drawImage(source,0,0);
    }
    return ctx.getImageData(0,0,width,height);
  }

  // Fixed sample locations keep an exported project's illumination identical
  // after its PNG matte is decoded into a different kind of canvas surface.
  function subjectStats(image, mask) {
    const previous = subjects.get(image);
    if (previous && previous.mask === mask) return previous;
    const ratio = (image.naturalWidth || image.width) / (image.naturalHeight || image.height);
    const w = Math.max(1, Math.round(80 * Math.min(1, ratio)));
    const h = Math.max(1, Math.round(80 * Math.min(1, 1 / ratio)));
    const source = originalPixels(image), matte = mask ? originalPixels(mask) : null;
    const pixels = source.data;
    let left = w, top = h, right = 0, bottom = 0, sum = 0, weight = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const u = (x+.5)/w, v = (y+.5)/h;
        const i = 4*(Math.floor(v*source.height)*source.width+Math.floor(u*source.width));
        let a = pixels[i+3]/255;
        if (matte) a *= matte.data[4*(Math.floor(v*matte.height)*matte.width+Math.floor(u*matte.width))+3]/255;
        if (a < 48/255) continue;
        left = Math.min(left, x); top = Math.min(top, y);
        right = Math.max(right, x + 1); bottom = Math.max(bottom, y + 1);
        sum += a * (.2126 * pixels[i] + .7152 * pixels[i+1] + .0722 * pixels[i+2]);
        weight += a;
      }
    }
    const result = weight ? {left:left/w, top:top/h, right:right/w, bottom:bottom/h, value:sum/weight, mask}
      : {left:0, top:0, right:1, bottom:1, value:128, mask};
    subjects.set(image, result);
    return result;
  }

  function samplePatch(scene, cx, cy, rx, ry) {
    if (!scene) return [128,128,128];
    const sum = [0,0,0];
    let weight = 0;
    for (let y = -2; y <= 2; y++) {
      for (let x = -2; x <= 2; x++) {
        const sx = clamp(Math.round((cx + x * rx / 2) * (scene.w - 1)), 0, scene.w-1);
        const sy = clamp(Math.round((cy + y * ry / 2) * (scene.h - 1)), 0, scene.h-1);
        const i = (sy * scene.w + sx) * 4;
        const k = scene.data[i+3] / (255 * (1 + .25 * (x*x + y*y)));
        for (let c = 0; c < 3; c++) sum[c] += scene.data[i+c] * k;
        weight += k;
      }
    }
    return weight ? sum.map(c => c / weight) : [128,128,128];
  }

  function illumination(scene, info, bounds, width, height, direction) {
    const x = bounds.cx / width, y = bounds.cy / height;
    const w = Math.min(1, bounds.w / width), h = Math.min(1, bounds.h / height);
    const rx = .04 + w * .16, ry = .04 + h * .16;
    const samples = {
      left:samplePatch(scene, x - w * .53, y - h * .12, rx, ry),
      right:samplePatch(scene, x + w * .53, y - h * .12, rx, ry),
      top:samplePatch(scene, x, y - h * .48, rx, ry)
    };
    const left = luma(samples.left), right = luma(samples.right), up = luma(samples.top);
    let dx, dy;
    if (direction === 'left') { dx = -.96; dy = -.28; }
    else if (direction === 'right') { dx = .96; dy = -.28; }
    else if (direction === 'top') { dx = 0; dy = -1; }
    else {
      // Similar values on both sides give soft overhead light. The direction
      // changes continuously as the subject moves across a window or lamp.
      dx = (right - left) / 68;
      dy = -Math.max(.3, .36 + (up - (left + right) / 2) / 75);
      const length = Math.hypot(dx, dy);
      dx /= length; dy /= length;
    }
    const center = samplePatch(scene, x, y, Math.max(.08, w * .45), Math.max(.08, h * .35));
    const env = center.map((c, i) => .42*c + .22*(samples.left[i]+samples.right[i]) + .14*samples.top[i]);
    const side = dx < 0 ? samples.left : samples.right;
    const light = side.map((c,i) => mix(samples.top[i], c, Math.abs(dx)));
    return {dx, dy, env, light, subjectValue:info.value};
  }

  function remember(stroke) {
    const coords = new Float64Array(stroke.points.length * 2);
    stroke.points.forEach((p,i) => { coords[i*2] = p.x; coords[i*2+1] = p.y; });
    return {kind:stroke.kind, size:stroke.size, coords};
  }
  function same(saved, stroke) {
    if (!saved || !stroke || saved.kind !== stroke.kind || saved.size !== stroke.size ||
        saved.coords.length !== stroke.points.length * 2) return false;
    for (let i = 0; i < stroke.points.length; i++) {
      if (saved.coords[i*2] !== stroke.points[i].x || saved.coords[i*2+1] !== stroke.points[i].y) return false;
    }
    return true;
  }

  function resetMask(ctx, mask, rect) {
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    if (mask) ctx.drawImage(mask, rect.x, rect.y, rect.width, rect.height);
    else { ctx.fillStyle = 'white'; ctx.fillRect(rect.x, rect.y, rect.width, rect.height); }
  }
  function brush(ctx, stroke, rect, drawStroke) {
    ctx.save();
    ctx.translate(rect.x, rect.y);
    drawStroke(ctx, stroke, rect.width, rect.height);
    ctx.restore();
  }

  function prepareMatte(cache, doc, rect, drawStroke) {
    const mask = doc.portraitMask || null;
    const strokes = (doc.strokes || []).filter(s => s.space === 'subject');
    const geometry = [rect.x, rect.y, rect.width, rect.height].join('|');
    const changed = cache.image !== doc.top || cache.mask !== mask || cache.geometry !== geometry;
    const count = Math.max(0, strokes.length-1);
    const historyChanged = changed || cache.finished.length > count || !cache.finished.every((s,i) => same(s,strokes[i]));
    if (!historyChanged && cache.finished.length === count &&
        (strokes.length ? same(cache.last, strokes[count]) : !cache.last)) return;
    const {matte} = cache;
    cache.image = doc.top; cache.mask = mask; cache.geometry = geometry;
    if (!mask && !strokes.length) {
      cache.finished = []; cache.last = null; cache.brushes = null; cache.rimKey = '';
      matte.clearRect(0,0,cache.w,cache.h);
      matte.imageSmoothingQuality = 'high';
      matte.drawImage(doc.top,rect.x,rect.y,rect.width,rect.height);
      return;
    }
    if (count) {
      if (!cache.brushes) cache.brushes = buffer(cache.w, cache.h);
      if (historyChanged || !cache.finished.length) {
        resetMask(cache.brushes, mask, rect);
        cache.finished = [];
      }
      for (let i = cache.finished.length; i < count; i++) {
        brush(cache.brushes, strokes[i], rect, drawStroke);
        cache.finished.push(remember(strokes[i]));
      }
      matte.clearRect(0, 0, cache.w, cache.h);
      matte.drawImage(cache.brushes.canvas, 0, 0);
    } else {
      cache.finished = []; cache.brushes = null;
      resetMask(matte, mask, rect);
    }
    if (strokes.length) {
      brush(matte, strokes[count], rect, drawStroke);
      cache.last = remember(strokes[count]);
    } else cache.last = null;
    matte.save();
    matte.globalCompositeOperation = 'source-in';
    matte.imageSmoothingQuality = 'high';
    matte.drawImage(doc.top, rect.x, rect.y, rect.width, rect.height);
    matte.restore();
    cache.rimKey = '';
  }

  function tone(ctx, bounds, scene, ambient, shadow) {
    const env = scene.env;
    const sceneValue = luma(env), src = scene.subjectValue;
    const fill = (color, amount) => {
      if (amount <= .00001) return;
      ctx.fillStyle = rgba(color, Math.min(1,amount));
      ctx.fillRect(0,0,ctx.canvas.width,ctx.canvas.height);
    };
    ctx.save();
    ctx.globalCompositeOperation = 'source-atop';
    if (ambient) {
      const exposure = clamp((sceneValue + 28) / (src + 28), .36, 1.55);
      if (exposure < 1) fill([0,0,0], (1-exposure) * .88 * ambient);
      else fill([255,255,255], (exposure-1) * src / Math.max(70,255-src) * .68 * ambient);
      const spread = Math.max(...env) - Math.min(...env);
      const cast = env.map(c => clamp(110 + 1.6*(c-sceneValue),0,255));
      fill(cast, ambient * clamp(spread / 260, 0, .24));
    }
    if (shadow) {
      const extent = Math.max(1, (Math.abs(scene.dx) * bounds.w + Math.abs(scene.dy) * bounds.h) * .5);
      const ax = scene.dx * extent, ay = scene.dy * extent;
      const grad = ctx.createLinearGradient(bounds.cx + ax, bounds.cy + ay, bounds.cx - ax, bounds.cy - ay);
      const color = env.map(c => Math.round(c*.095));
      const low = 1 - sceneValue / 255;
      grad.addColorStop(0, rgba(color,shadow*(.07 + .13*low)));
      grad.addColorStop(.48, rgba(color,shadow*(.31 + .23*low)));
      grad.addColorStop(1, rgba(color,shadow*(.52 + .32*low)));
      ctx.fillStyle = grad;
      ctx.fillRect(0,0,ctx.canvas.width,ctx.canvas.height);
    }
    ctx.restore();
  }

  function contour(cache, rect, bounds, scene) {
    const distance = Math.max(.28, Math.min(bounds.w, bounds.h) * .012);
    const dx = -scene.dx * distance, dy = -scene.dy * distance;
    const peak = Math.max(30,...scene.light);
    const color = scene.light.map(c => 105 + 150 * Math.pow(c/peak,.68));
    const key = [dx,dy,...color].join('|');
    if (key === cache.rimKey) return cache.edge;
    const edge = cache.edge || (cache.edge = buffer(cache.w, cache.h));
    edge.clearRect(0,0,cache.w,cache.h);
    edge.drawImage(cache.matte.canvas,0,0);
    edge.save();
    edge.globalCompositeOperation = 'destination-out';
    // Subtract the alpha just toward the light source. Successive distances
    // make a soft inner contour without putting a glow around the whole head.
    for (const [fraction, strength] of [[1,1],[.67,.5],[.31,.52]]) {
      edge.globalAlpha = strength;
      edge.drawImage(cache.matte.canvas, dx*fraction, dy*fraction);
    }
    edge.globalAlpha = 1;
    edge.globalCompositeOperation = 'source-in';
    edge.fillStyle = rgb(color);
    edge.fillRect(0,0,cache.w,cache.h);
    edge.restore();
    // A cropped photograph or the document frame is not a physical silhouette.
    const clipX = Math.abs(dx) + 1, clipY = Math.abs(dy) + 1;
    for (const x of [0,cache.w,rect.x,rect.x+rect.width]) edge.clearRect(x-clipX,0,2*clipX,cache.h);
    for (const y of [0,cache.h,rect.y,rect.y+rect.height]) edge.clearRect(0,y-clipY,cache.w,2*clipY);
    cache.rimKey = key;
    return edge;
  }

  function draw(ctx, doc, rect, w, h, drawPhoto, drawStroke) {
    let cache = targets.get(ctx.canvas);
    if (!cache || cache.w !== w || cache.h !== h) {
      cache = {w, h, matte:buffer(w,h), finished:[]};
      targets.set(ctx.canvas,cache);
    }
    prepareMatte(cache,doc,rect,drawStroke);
    const settings = doc.portrait || {};
    const ambient = level(settings.ambient), shadow = level(settings.shadow), rim = level(settings.rim);
    if (!(ambient || shadow || rim)) { ctx.drawImage(cache.matte.canvas,0,0); return; }
    const info = subjectStats(doc.top,doc.portraitMask || null);
    const bounds = {cx:rect.x + rect.width*(info.left+info.right)/2, cy:rect.y + rect.height*(info.top+info.bottom)/2,
      w:Math.max(1,rect.width*(info.right-info.left)), h:Math.max(1,rect.height*(info.bottom-info.top))};
    const scene = illumination(sampleBackground(doc,drawPhoto,w,h),info,bounds,w,h,settings.light);
    const work = cache.work || (cache.work = buffer(w,h));
    work.clearRect(0,0,w,h);
    work.drawImage(cache.matte.canvas,0,0);
    tone(work,bounds,scene,ambient,shadow);
    if (rim) {
      const edge = contour(cache,rect,bounds,scene);
      work.save();
      work.globalCompositeOperation = 'source-atop';
      work.globalAlpha = rim * (.40 + .58 * Math.sqrt(luma(scene.light)/255));
      work.drawImage(edge.canvas,0,0);
      work.restore();
    }
    ctx.drawImage(work.canvas,0,0);
  }

  window.PortraitLight = Object.freeze({draw});
})();


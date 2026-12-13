/* All editing coordinates are relative to the document, including when exporting. */
(() => {
  'use strict';

  const buffers = new WeakMap();
  const number = (value, fallback) => Number.isFinite(value) ? value : fallback;
  const unit = value => Math.max(0, Math.min(1, value));
  const smooth = value => value * value * (3 - 2 * value);

  function photoRect(image, transform, width, height, contain = false) {
    if (!image) return null;
    const imageWidth = image.naturalWidth ?? image.width;
    const imageHeight = image.naturalHeight ?? image.height;
    if (!imageWidth || !imageHeight) return null;
    const fit = contain ? Math.min : Math.max;
    const scale = number(transform?.scale, 1) * fit(width / imageWidth, height / imageHeight);
    if (scale <= 0) return null;
    const scaledWidth = imageWidth * scale;
    const scaledHeight = imageHeight * scale;
    const left = (width - scaledWidth) / 2 + number(transform?.x, 0) * width;
    const top = (height - scaledHeight) / 2 + number(transform?.y, 0) * height;
    return {x:left, y:top, width:scaledWidth, height:scaledHeight};
  }

  function drawPhoto(ctx, image, transform, width, height, contain = false) {
    const rect = photoRect(image, transform, width, height, contain);
    if (!rect) return false;
    if (transform?.flip || transform?.rotation)
      window.SceneKit.transform(image,transform,width,height,contain).draw(ctx);
    else ctx.drawImage(image, rect.x, rect.y, rect.width, rect.height);
    return true;
  }

  function settings(doc) {
    return {
      mode: doc.mode || 'linear',
      angle: number(doc.angle, 0),
      position: unit(number(doc.position, 0.5)),
      softness: unit(number(doc.softness, 0.5)),
      invert: Boolean(doc.invert)
    };
  }

  function maskColor(alpha, invert) {
    return 'rgba(255,255,255,' + (invert ? 1 - alpha : alpha) + ')';
  }

  function drawMask(ctx, mask, width, height) {
    ctx.clearRect(0, 0, width, height);
    if (mask.mode === 'overlay') {
      ctx.fillStyle = '#fff';
    } else if (mask.mode === 'radial') {
      const fullRadius = Math.hypot(width, height) / 2;
      const center = mask.position * fullRadius;
      const transition = Math.max(0.001, mask.softness * fullRadius);
      const inner = center - transition / 2;
      const outer = center + transition / 2;
      const gradient = ctx.createRadialGradient(width / 2, height / 2, 0, width / 2, height / 2, outer);
      gradient.addColorStop(0, maskColor(1 - smooth(unit(-inner / transition)), mask.invert));
      for (let i = 0; i <= 16; i++) {
        const fraction = i / 16;
        const radius = inner + transition * fraction;
        if (radius > 0) gradient.addColorStop(unit(radius / outer), maskColor(1 - smooth(fraction), mask.invert));
      }
      ctx.fillStyle = gradient;
    } else {
      const radians = mask.angle * Math.PI / 180;
      const dx = Math.cos(radians);
      const dy = Math.sin(radians);
      const extent = width * Math.abs(dx) + height * Math.abs(dy);
      const center = extent * (mask.position - 0.5);
      const halfWidth = Math.max(0.0005, extent * mask.softness / 2);
      const gradient = ctx.createLinearGradient(
        width / 2 + dx * (center - halfWidth), height / 2 + dy * (center - halfWidth),
        width / 2 + dx * (center + halfWidth), height / 2 + dy * (center + halfWidth)
      );
      for (let i = 0; i <= 16; i++) {
        const fraction = i / 16;
        gradient.addColorStop(fraction, maskColor(smooth(fraction), mask.invert));
      }
      ctx.fillStyle = gradient;
    }
    ctx.fillRect(0, 0, width, height);
  }

  function drawStroke(ctx, stroke, width, height, quick=false) {
    const points = stroke?.points;
    const maxSize = ['subject','scene','tone'].includes(stroke?.space) ? 8 : 1;
    const diameter = Math.min(maxSize, Math.max(0, number(stroke?.size, 0))) * Math.min(width, height);
    if (!points?.length || diameter <= 0) return;
    const path = new Path2D();
    const start = points[0];
    path.moveTo(start.x * width, start.y * height);
    // A tiny initial segment gives a single click the same round cap as a line.
    path.lineTo(start.x * width + 0.0001, start.y * height);
    for (let i = 1; i < points.length; i++) {
      path.lineTo(points[i].x * width, points[i].y * height);
    }
    ctx.save();
    ctx.globalCompositeOperation = stroke.kind === 'restore' || stroke.space === 'scene' || stroke.space === 'tone' ? 'source-over' : 'destination-out';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = stroke.space === 'scene' && stroke.kind === 'hide' ? '#000' : '#fff';
    if(stroke.space==='tone')ctx.strokeStyle=stroke.kind==='bright'?'#fff':stroke.kind==='dark'?'#000':'#808080';
    // Nested paths give a soft, continuous stroke whose strength is independent
    // of pointer sampling frequency. Each pass adds only the missing alpha.
    const bands = Math.max(8, Math.min(quick?13:48, Math.ceil(diameter / 3)));
    let painted = 0;
    for (let band = 0; band < bands; band++) {
      const coverage = smooth(unit((band + 0.5) / (bands * (stroke.space==='tone'?1:.75))))*(stroke.power||1);
      ctx.globalAlpha = (coverage - painted) / (1 - painted);
      ctx.lineWidth = diameter * (1 - band / bands);
      ctx.stroke(path);
      painted = coverage;
      if (painted === 1) break;
    }
    ctx.restore();
  }

  function makeBuffer(width, height) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas.getContext('2d');
  }

  function snapshot(stroke) {
    const points = stroke.points || [];
    const coords = new Float64Array(points.length * 2);
    for (let i = 0; i < points.length; i++) {
      coords[2 * i] = points[i].x;
      coords[2 * i + 1] = points[i].y;
    }
    return { kind: stroke.kind, size: stroke.size, coords };
  }

  function matches(saved, stroke) {
    const points = stroke.points || [];
    if (saved.kind !== stroke.kind || saved.size !== stroke.size || saved.coords.length !== 2 * points.length) return false;
    for (let i = 0; i < points.length; i++) {
      if (saved.coords[2 * i] !== points[i].x || saved.coords[2 * i + 1] !== points[i].y) return false;
    }
    return true;
  }

  function paintLayerMask(cache, mask, strokes, width, height) {
    const layer = cache.layer;
    // Keep finished strokes in a separate mask. While the pointer moves only
    // the live stroke needs painting again. Compare coordinates for undo/redo.
    if (strokes.length <= 1) {
      cache.finished = null;
      cache.saved = [];
      drawMask(layer, mask, width, height);
    } else {
      const key = JSON.stringify(mask);
      const count = strokes.length - 1;
      if (!cache.finished) cache.finished = makeBuffer(width, height);
      if (cache.key !== key || cache.saved.length > count ||
          !cache.saved.every((saved, i) => matches(saved, strokes[i])) || !cache.saved.length) {
        drawMask(cache.finished, mask, width, height);
        cache.key = key;
        cache.saved = [];
      }
      for (let i = cache.saved.length; i < count; i++) {
        drawStroke(cache.finished, strokes[i], width, height);
        cache.saved.push(snapshot(strokes[i]));
      }
      layer.clearRect(0, 0, width, height);
      layer.drawImage(cache.finished.canvas, 0, 0);
    }
    if (strokes.length) drawStroke(layer, strokes[strokes.length - 1], width, height);
  }

  function render(canvas, doc, options = {}) {
    const ctx = canvas.getContext('2d');
    if (!canvas.width || !canvas.height) return canvas;
    const docWidth = Math.max(1, number(doc.width, canvas.width));
    const docHeight = Math.max(1, number(doc.height, canvas.height));
    const fit = Math.min(canvas.width / docWidth, canvas.height / docHeight);
    const width = Math.max(1, Math.round(docWidth * fit));
    const height = Math.max(1, Math.round(docHeight * fit));
    ctx.save();
    try {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.translate(Math.floor((canvas.width - width) / 2), Math.floor((canvas.height - height) / 2));
      ctx.beginPath();
      ctx.rect(0, 0, width, height);
      ctx.clip();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      if (options.solo === 'top') {
        drawPhoto(ctx, doc.top, doc.topTransform, width, height, doc.mode === 'portrait');
        return canvas;
      }
      if (doc.mode === 'portrait' && doc.studio && doc.top && doc.opacity > 0 && options.solo !== 'base') {
        window.StudioLight.draw(ctx, doc, width, height, drawStroke, options.before);
        return canvas;
      }
      drawPhoto(ctx, doc.base, doc.baseTransform, width, height);
      const opacity = unit(number(doc.opacity, 1));
      if (options.solo === 'base' || !doc.top || !opacity) return canvas;
      if (doc.mode === 'portrait') {
        const rect = photoRect(doc.top, doc.topTransform, width, height, true);
        if (rect) {
          ctx.globalAlpha = opacity;
          window.PortraitLight.draw(ctx, doc, rect, width, height, drawPhoto, drawStroke);
        }
        return canvas;
      }
      let cache = buffers.get(canvas);
      if (!cache || cache.layer.canvas.width !== width || cache.layer.canvas.height !== height) {
        cache = { layer: makeBuffer(width, height), saved: [] };
        buffers.set(canvas, cache);
      }
      const layer = cache.layer;
      paintLayerMask(cache, settings(doc), (doc.strokes || []).filter(stroke => !stroke.space), width, height);
      layer.save();
      try {
        layer.globalCompositeOperation = 'source-in';
        layer.imageSmoothingEnabled = true;
        layer.imageSmoothingQuality = 'high';
        if (!drawPhoto(layer, doc.top, doc.topTransform, width, height)) return canvas;
      } finally {
        layer.restore();
      }
      ctx.globalAlpha = opacity;
      ctx.drawImage(layer.canvas, 0, 0);
      return canvas;
    } finally {
      ctx.restore();
    }
  }

  window.BlendEngine = Object.freeze({ render, drawStroke });
})();

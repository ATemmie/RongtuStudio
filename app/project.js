/* v1-v3 retain their original renderer. v4 adds non-destructive scene lighting,
   transforms and brush strokes attached to the background. No external file paths. */
(() => {
  'use strict';

  const MAGIC = new Uint8Array([68, 73, 69, 74, 73, 78, 71, 0]); // DIEJING\0
  const VERSION = 2;
  const HEADER_SIZE = 32;
  const MAX_IMAGE = 64 * 1024 * 1024;
  const MAX_METADATA = 32 * 1024 * 1024;
  const MAX_STROKES = 4096;
  const MAX_POINTS = 500000;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < crcTable.length; i++) {
    let value = i;
    for (let bit = 0; bit < 8; bit++) {
      value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
    }
    crcTable[i] = value;
  }

  function checksum(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
    return (crc ^ 0xffffffff) >>> 0;
  }

  function requireValue(condition, message) {
    if (!condition) throw new Error(message);
  }

  function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function ranged(value, low, high, title) {
    requireValue(Number.isFinite(value) && value >= low && value <= high,
      '作品中的' + title + '超出了支持范围。');
    return value;
  }

  function choice(value, values, title) {
    requireValue(values.includes(value), '作品中的' + title + '无法识别。');
    return value;
  }

  function transform(value) {
    requireValue(isRecord(value), '作品中缺少图片位置。');
    return {
      x: ranged(value.x, -4, 4, '水平位置'),
      y: ranged(value.y, -4, 4, '垂直位置'),
      scale: ranged(value.scale, 0.1, 3, '图片缩放'),
      ...(value.rotation==null?{}:{rotation:ranged(value.rotation,-180,180,'旋转角度')}),
      ...(value.flip==null?{}:{flip:choice(value.flip,[true,false],'镜像')})
    };
  }

  function portraitDefaults() {
    return { ambient: .78, shadow: .75, rim: .65, light: 'auto', cutout: 'auto' };
  }

  function studioSettings(value) {
    requireValue(isRecord(value),'缺少本地光影设置。');
    const id=choice(value.style,window.SceneKit.looks.map(s=>s.id),'画面风格');
    const result=window.SceneKit.defaults(id);
    for(const key of Object.keys(result)) {
      if(key==='style')continue;
      if(key==='autoFront') {
        result[key]=key in value?choice(value[key],[true,false],'近景识别'):false;
      } else if(key==='point'||key==='focus') {
        const p=value[key];
        if(p==null)continue;
        requireValue(isRecord(p),'画面标记无法识别。');
        result[key]={x:ranged(p.x,0,1,'标记位置'),y:ranged(p.y,0,1,'标记位置')};
      } else if(key in value) {
        result[key]=ranged(value[key],['warmth','exposure'].includes(key)?-1:0,1,'光影参数');
      }
    }
    return result;
  }

  function normalizeSettings(value, legacy = false) {
    requireValue(isRecord(value), '作品中缺少编辑设置。');
    const aspect = choice(value.aspect, ['base', 'square', 'landscape', 'portrait','wide','story','post','four'], '画幅');
    const mode = choice(value.mode, ['horizontal', 'vertical', 'radial', 'overlay', 'portrait'], '融合方式');
    const p = legacy || !value.portrait ? portraitDefaults() : value.portrait;
    const portrait = {
      ambient: ranged(p.ambient, 0, 1, '环境色'), shadow: ranged(p.shadow, 0, 1, '暗面'),
      rim: ranged(p.rim, 0, 1, '轮廓光'), light: choice(p.light, ['auto','left','right','top'], '光源方向'),
      cutout: choice(p.cutout, ['auto','green','original','anime','photo','plain'], '人物去底方式')
    };
    requireValue(typeof value.invert === 'boolean', '作品中的反向设置无法识别。');
    requireValue(Array.isArray(value.strokes), '作品中的笔触记录无法识别。');
    requireValue(value.strokes.length <= MAX_STROKES, '单个作品最多支持 4096 笔涂抹。');
    let pointCount = 0;
    const strokes = Array.from(value.strokes, stroke => {
      requireValue(isRecord(stroke) && Array.isArray(stroke.points) && stroke.points.length,
        '作品中有一笔涂抹缺少坐标。');
      pointCount += stroke.points.length;
      requireValue(pointCount <= MAX_POINTS, '单个作品最多支持 50 万个笔触采样点。');
      const subject = ['scene','subject','tone'].includes(stroke.space);
      const tone = stroke.space==='tone';
      return {
        ...(subject ? {space:stroke.space} : {}),
        kind: choice(stroke.kind, tone?['bright','dark','neutral']:['hide','restore'], '画笔方式'),
        ...(tone?{power:ranged(stroke.power,.01,1,'补光强度')}:{}),
        size: ranged(stroke.size, subject ? .001 : .01, subject ? 8 : .5, '画笔大小'),
        points: Array.from(stroke.points, point => {
          requireValue(isRecord(point), '作品中的笔触坐标无法识别。');
          const min = subject ? -16 : -4, max = subject ? 17 : 5;
          return { x: ranged(point.x, min, max, '笔触位置'), y: ranged(point.y, min, max, '笔触位置') };
        })
      };
    });
    return {
      aspect, mode, portrait,
      ...(value.studio?{studio:studioSettings(value.studio)}:{}),
      position: ranged(value.position, 0, 1, '过渡位置'),
      softness: ranged(value.softness, 0, 1, '柔和程度'),
      opacity: ranged(value.opacity, 0, 1, '叠图透明度'),
      invert: value.invert,
      baseTransform: transform(value.baseTransform),
      topTransform: transform(value.topTransform),
      strokes
    };
  }

  function imageInfo(name, mime) {
    requireValue(typeof name === 'string' && name.trim().length > 0 && name.length <= 255 &&
      !/[\\/\u0000-\u001f]/.test(name), '作品中的图片名称无效。');
    requireValue(typeof mime === 'string', '作品中的图片格式无效。');
    const aliases = new Map([
      ['image/jpeg', 'image/jpeg'], ['image/jpg', 'image/jpeg'], ['image/pjpeg', 'image/jpeg'],
      ['image/png', 'image/png'], ['image/x-png', 'image/png'],
      ['image/webp', 'image/webp'], ['image/bmp', 'image/bmp'],
      ['image/x-bmp', 'image/bmp'], ['image/x-ms-bmp', 'image/bmp']
    ]);
    const extensions = new Map([
      ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['jfif', 'image/jpeg'],
      ['png', 'image/png'], ['webp', 'image/webp'], ['bmp', 'image/bmp']
    ]);
    const type = mime ? aliases.get(mime.toLowerCase()) : extensions.get(name.split('.').pop().toLowerCase());
    requireValue(type, '作品只支持 JPG、PNG、WebP 和 BMP 图片。');
    return { name, type };
  }

  function checkImageSize(size) {
    requireValue(size > 0, '作品中有一张空白文件，无法读取图片。');
    requireValue(size <= MAX_IMAGE, '每张图片最多支持 64 MiB，请缩小图片后重试。');
  }

  function describeImage(item) {
    requireValue(isRecord(item) && item.blob instanceof Blob, '保存作品需要底图和叠图。');
    checkImageSize(item.blob.size);
    return imageInfo(item.name, item.blob.type);
  }

  function pack(settings, base, top, mask = null, result = null, showResult = true) {
    requireValue(!mask || (mask instanceof Blob && mask.type === 'image/png' && mask.size <= MAX_IMAGE), '无法保存人物轮廓。');
    const info = { base: describeImage(base), top: describeImage(top), settings: normalizeSettings(settings) };
    if (result) info.result = {...describeImage(result), size:result.blob.size, prompt:(result.prompt || '').slice(0,3000), show:!!showResult};
    const metadata = encoder.encode(JSON.stringify(info));
    requireValue(metadata.length <= MAX_METADATA, '编辑记录过大，请减少笔触后重试。');
    const header = new Uint8Array(HEADER_SIZE);
    header.set(MAGIC);
    const view = new DataView(header.buffer);
    view.setUint16(8, settings.studio ? 4 : result ? 3 : VERSION, true);
    view.setUint16(10, HEADER_SIZE, true);
    view.setUint32(12, metadata.length, true);
    view.setUint32(16, base.blob.size, true);
    view.setUint32(20, top.blob.size, true);
    view.setUint32(24, checksum(metadata), true);
    view.setUint32(28, mask?.size || 0, true);
    const parts = [header, metadata, base.blob, top.blob];
    if (mask) parts.push(mask);
    if (result) parts.push(result.blob);
    return new Blob(parts, { type: 'application/octet-stream' });
  }

  function signatureMatches(bytes, type, fileSize) {
    const starts = (...values) => values.every((value, index) => bytes[index] === value);
    if (type === 'image/jpeg') return bytes.length >= 4 && starts(255, 216, 255);
    if (type === 'image/png') {
      return bytes.length >= 24 && starts(137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82);
    }
    if (type === 'image/webp') {
      return bytes.length >= 20 && starts(82, 73, 70, 70) &&
        bytes[8] === 87 && bytes[9] === 69 && bytes[10] === 66 && bytes[11] === 80 &&
        bytes[12] === 86 && bytes[13] === 80 && bytes[14] === 56 &&
        [32, 76, 88].includes(bytes[15]) && new DataView(bytes.buffer).getUint32(4, true) + 8 <= fileSize;
    }
    return type === 'image/bmp' && bytes.length >= 26 && starts(66, 77) &&
      new DataView(bytes.buffer).getUint32(10, true) < fileSize;
  }

  async function readImage(file, offset, size, record) {
    requireValue(isRecord(record) && record.type, '作品中缺少图片格式信息。');
    const info = imageInfo(record.name, record.type);
    const blob = file.slice(offset, offset + size, info.type);
    const start = new Uint8Array(await blob.slice(0, 32).arrayBuffer());
    requireValue(signatureMatches(start, info.type, size), '作品里的“' + info.name + '”格式不符或已损坏。');
    return { name: info.name, blob };
  }

  async function unpack(file) {
    requireValue(file instanceof Blob && file.size >= HEADER_SIZE, '文件太短，无法读取完整的叠景作品。');
    const bytes = new Uint8Array(await file.slice(0, HEADER_SIZE).arrayBuffer());
    requireValue(MAGIC.every((value, index) => bytes[index] === value), '请选择由叠景保存的 .diejing 作品文件。');
    const view = new DataView(bytes.buffer);
    const version = view.getUint16(8, true);
    requireValue([1,VERSION,3,4].includes(version), '这个作品文件的版本暂不支持。');
    const maskSize = view.getUint32(28, true);
    requireValue(view.getUint16(10, true) === HEADER_SIZE && (version === 1 ? !maskSize : maskSize <= MAX_IMAGE), '作品文件头已损坏。');
    const metadataSize = view.getUint32(12, true);
    const baseSize = view.getUint32(16, true);
    const topSize = view.getUint32(20, true);
    checkImageSize(baseSize);
    checkImageSize(topSize);
    requireValue(metadataSize > 0 && metadataSize <= MAX_METADATA, '作品中的编辑记录长度无效。');
    const imageStart = HEADER_SIZE + metadataSize;
    const maskStart = imageStart + baseSize + topSize;
    const resultOffset = maskStart + maskSize;
    requireValue(version === 4 ? resultOffset <= file.size : version === 3 ? resultOffset < file.size : resultOffset === file.size, '作品文件长度不符，文件可能没有保存完整。');
    const metadata = new Uint8Array(await file.slice(HEADER_SIZE, imageStart).arrayBuffer());
    requireValue(checksum(metadata) === view.getUint32(24, true), '作品中的编辑记录已损坏。');
    let info;
    try {
      info = JSON.parse(decoder.decode(metadata));
    } catch {
      throw new Error('作品中的编辑记录无法读取。');
    }
    requireValue(isRecord(info), '作品缺少编辑记录。');
    let result = null;
    if (version === 4) {
      requireValue(isRecord(info.settings?.studio),'缺少新版光影设置。');
      requireValue(!!info.result === (resultOffset < file.size),'工程内的成图长度不符。');
    }
    if (version === 3 || (version === 4 && info.result)) {
      requireValue(isRecord(info.result) && Number.isInteger(info.result.size) &&
        resultOffset + info.result.size === file.size, '工程中的 AI 成图记录不完整。');
      checkImageSize(info.result.size);
      result = await readImage(file, resultOffset, info.result.size, info.result);
      result.prompt = typeof info.result.prompt === 'string' ? info.result.prompt.slice(0,3000) : '';
      result.show = info.result.show !== false;
    }
    const settings = normalizeSettings(info.settings, version === 1);
    const [base, top] = await Promise.all([
      readImage(file, imageStart, baseSize, info.base),
      readImage(file, imageStart + baseSize, topSize, info.top)
    ]);
    const mask = maskSize ? file.slice(maskStart, resultOffset, 'image/png') : null;
    if (mask) {
      const prefix = new Uint8Array(await mask.slice(0, 32).arrayBuffer());
      requireValue(signatureMatches(prefix, 'image/png', mask.size), '工程中的人物轮廓已损坏。');
      const header = new DataView(prefix.buffer);
      requireValue([16,20].every(at => header.getUint32(at) > 0 && header.getUint32(at) <= 4096), '工程中的人物轮廓尺寸无效。');
    }
    return { settings, base, top, mask, result };
  }

  window.ProjectFile = Object.freeze({ pack, unpack, portraitDefaults });
})();

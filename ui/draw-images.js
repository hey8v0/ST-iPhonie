// Pictures for NovelAI in the drawing app: a base picture fitted for 图生图, a reference fitted for 角色参考, a picture
// as it is for the tools (放大, 导演工具), the brush that marks what 局部重绘 draws again, picking a picture from the
// album or the device, and reading back what a NovelAI PNG was drawn with.
import {esc} from './common.js';
import {pickReplacement} from './replacement-album.js';
import {icon} from './icons.js';
import {REFERENCE_SIZES, NAI_MODELS} from '../core/novelai.js';
import {normalizeMaskLook, MASK_PATTERNS} from '../core/draw.js';
import {pngText} from '../core/png-text.js';
import {pngStealth} from '../core/png-stealth.js';

export {pngText};

function imageAt(win, src) {
  return new Promise((resolve, reject) => {
    const img = new win.Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(Error('图片解码失败'));
    img.src = src;
  });
}

async function imageDataUrl(win, blob) {
  const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  const ascii = (start, end) => String.fromCharCode(...head.subarray(start, end));
  const type = head[0] === 0x89 && ascii(1, 4) === 'PNG' ? 'image/png'
    : head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff ? 'image/jpeg'
    : ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP' ? 'image/webp'
    : blob.type;
  const data = type === blob.type ? blob : blob.slice(0, blob.size, type);
  return new Promise((resolve, reject) => {
    const reader = new win.FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.onabort = () => reject(Error('图片读取已中断'));
    reader.readAsDataURL(data);
  });
}

/** Prefer object URLs. WebViews that cannot open one can still decode the bytes directly. */
export async function loadImage(win, blob) {
  if (!blob?.size) throw Error('这张图是空文件，请重新选图');
  let url;
  try {
    url = win.URL.createObjectURL(blob);
    return await imageAt(win, url);
  } catch {
    // Some WebViews reject blob: URLs across the app's document and embedded phone.
  } finally {
    if (url) win.URL.revokeObjectURL(url);
  }
  try { return await imageAt(win, await imageDataUrl(win, blob)); }
  catch { throw Error('这张图打不开，可能是文件损坏或当前浏览器不支持该格式。可以另存为 PNG 或 JPG 再试'); }
}
const base64Of = canvas => canvas.toDataURL('image/png').split(',')[1];
function canvasOf(doc, width, height) { const c = doc.createElement('canvas'); c.width = width; c.height = height; return c; }

/**
 * 图生图: the picture in its own shape at a size NovelAI draws (sides in multiples of 64, about `area` pixels; never
 * bigger than it is unless it is small). {image (base64 PNG), width, height, preview (data URL)}.
 */
export async function fitBase(win, blob, area = 1024 * 1024) {
  const img = await loadImage(win, blob), ratio = img.naturalWidth / img.naturalHeight;
  const round = n => Math.max(64, Math.round(n / 64) * 64);
  const width = round(Math.sqrt(area * ratio)), height = round(Math.sqrt(area / ratio));
  const canvas = canvasOf(win.document, width, height);
  canvas.getContext('2d').drawImage(img, 0, 0, width, height);
  return {image: base64Of(canvas), width, height, preview: canvas.toDataURL('image/jpeg', .8)};
}

// V5 reference canvas sizes are symmetric about 1024×1024, in 64 px steps within each width's range.
const v5PortraitRefs = [[256,4096,3328], [320,3264,2752], [384,2688,2368], [448,2304,2112], [512,2048,1856],
  [576,1792,1664], [640,1600,1536], [704,1472,1408], [768,1344,1280], [832,1216,1216], [896,1152,1152], [960,1088,1088]]
  .flatMap(([width, max, min]) => Array.from({length: (max - min) / 64 + 1}, (_, i) => [width, max - 64 * i]));
const v5ReferenceSizes = [...v5PortraitRefs, [1024, 1024], ...v5PortraitRefs.map(([w, h]) => [h, w]).reverse()];

/** V4.5 fits the entire image on a black canvas. V5 center-crops to its nearest aspect ratio and preserves alpha. */
export async function fitReference(win, blob, {v5 = false} = {}) {
  const img = await loadImage(win, blob), ratio = img.naturalWidth / img.naturalHeight;
  const sizes = v5 ? v5ReferenceSizes : REFERENCE_SIZES, distance = ([w, h]) => Math.abs(Math.log(w / h / ratio));
  const [width, height] = sizes.reduce((best, size) => distance(size) < distance(best) ? size : best);
  const canvas = canvasOf(win.document, width, height), g = canvas.getContext('2d');
  const sx = width / img.naturalWidth, sy = height / img.naturalHeight, k = v5 ? Math.max(sx, sy) : Math.min(sx, sy);
  if (!v5) { g.fillStyle = '#000'; g.fillRect(0, 0, width, height); }
  else g.imageSmoothingQuality = 'high';
  const w = img.naturalWidth * k, h = img.naturalHeight * k;
  g.drawImage(img, (width - w) / 2, (height - h) / 2, w, h);
  const scale = 160 / Math.max(img.naturalWidth, img.naturalHeight);
  const thumb = canvasOf(win.document, Math.max(1, Math.round(img.naturalWidth * scale)), Math.max(1, Math.round(img.naturalHeight * scale)));
  thumb.getContext('2d').drawImage(img, 0, 0, thumb.width, thumb.height);
  return {image: base64Of(canvas), preview: thumb.toDataURL('image/jpeg', .8)};
}

/**
 * A GPT 参考图: the picture in its own shape, no longer than `side` on its long side, as JPEG on white (every relay
 * takes JPEG, and it keeps 16 of them small to send): {image (base64), type, width, height, preview}.
 */
export async function fitGptReference(win, blob, side = 1536) {
  const img = await loadImage(win, blob), k = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
  const width = Math.max(1, Math.round(img.naturalWidth * k)), height = Math.max(1, Math.round(img.naturalHeight * k));
  const canvas = canvasOf(win.document, width, height), g = canvas.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, width, height); g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, width, height);
  const thumb = canvasOf(win.document, 160, Math.max(1, Math.round(160 * height / width)));
  thumb.getContext('2d').drawImage(canvas, 0, 0, thumb.width, thumb.height);
  return {image: canvas.toDataURL('image/jpeg', .92).split(',')[1], type: 'image/jpeg', width, height, preview: thumb.toDataURL('image/jpeg', .8)};
}

/** A picture redrawn at width×height (增强 sends it larger): {image (base64 PNG), width, height, preview}. */
export async function scaledPicture(win, blob, width, height) {
  const img = await loadImage(win, blob), canvas = canvasOf(win.document, width, height), g = canvas.getContext('2d');
  g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, width, height);
  return {image: base64Of(canvas), width, height, preview: canvas.toDataURL('image/jpeg', .8)};
}
/** NovelAI's biggest picture for 增强 (pixels). */
export const ENHANCE_MAX = 3145728;
/** The 增强 sizes a picture can go to: ×2, ×1.5, ×1 (sides in multiples of 64), the ones within ENHANCE_MAX. */
export const enhanceSizes = (width, height) => [2, 1.5, 1].map(k => [k, Math.round(width * k / 64) * 64, Math.round(height * k / 64) * 64]).filter(([, w, h]) => w * h <= ENHANCE_MAX);

/** A picture as it is, for 放大 and 导演工具: {image (base64 PNG), width, height}. */
export async function pictureData(win, blob) {
  const img = await loadImage(win, blob), canvas = canvasOf(win.document, img.naturalWidth, img.naturalHeight);
  canvas.getContext('2d').drawImage(img, 0, 0);
  return {image: base64Of(canvas), width: img.naturalWidth, height: img.naturalHeight};
}

/** Whether this page may put a picture on the clipboard (only a secure address may). */
export const canCopyPicture = win => typeof win.ClipboardItem === 'function' && typeof win.navigator?.clipboard?.write === 'function';
/**
 * A picture on the clipboard, as a PNG, the one kind every browser takes. picture: a Blob or the promise of one: Safari
 * only allows this inside the tap, so the clipboard is asked at once and the picture follows.
 */
export async function copyPicture(win, picture) {
  const png = Promise.resolve(picture).then(async blob => {
    if (blob.type === 'image/png') return blob;
    const {image} = await pictureData(win, blob);
    return new win.Blob([Uint8Array.from(win.atob(image), c => c.charCodeAt(0))], {type: 'image/png'});
  });
  await win.navigator.clipboard.write([new win.ClipboardItem({'image/png': png})]);
}

/**
 * 参数网格's sheet: the pictures in their rows and columns with the labels of the axes, as a JPEG (it holds many).
 * cells: [{blob | null, xLabel, yLabel}], row by row; a picture that did not come leaves its place empty.
 */
export async function composeGrid(win, {cells, columns, rows, axisX = '', axisY = ''}) {
  const shown = await Promise.all(cells.map(c => c.blob ? loadImage(win, c.blob).catch(() => null) : null)), first = shown.find(Boolean);
  if (!first) return null;
  const k = Math.min(1, 512 / Math.max(first.naturalWidth, first.naturalHeight)), w = Math.round(first.naturalWidth * k), h = Math.round(first.naturalHeight * k), gap = 6;
  const top = cells.some(c => c.xLabel) ? 40 + (axisX ? 28 : 0) : 8, left = cells.some(c => c.yLabel) ? 150 : 8;
  const canvas = canvasOf(win.document, left + columns * (w + gap) + 2, top + rows * (h + gap) + 2), g = canvas.getContext('2d');
  g.fillStyle = '#14161c'; g.fillRect(0, 0, canvas.width, canvas.height);
  g.fillStyle = '#fff'; g.font = '600 17px system-ui, sans-serif'; g.textBaseline = 'middle';
  const fit = (text, room) => { let t = String(text); if (g.measureText(t).width <= room) return t; while (t.length > 1 && g.measureText(t + '…').width > room) t = t.slice(0, -1); return t + '…'; };
  if (axisX || axisY) { g.fillStyle = 'rgba(255,255,255,.6)'; if (axisX) g.fillText(fit(axisX, canvas.width - left - 8), left, 16); if (axisY) g.fillText(fit(axisY, left - 16), 8, top - 18); g.fillStyle = '#fff'; }
  cells.forEach((cell, i) => {
    const x = left + (i % columns) * (w + gap), y = top + Math.floor(i / columns) * (h + gap);
    if (shown[i]) g.drawImage(shown[i], x, y, w, h);
    else { g.fillStyle = 'rgba(255,255,255,.08)'; g.fillRect(x, y, w, h); g.fillStyle = '#fff'; }
    if (i < columns && cell.xLabel) g.fillText(fit(cell.xLabel, w), x, top - 18);
    if (i % columns === 0 && cell.yLabel) g.fillText(fit(cell.yLabel, left - 16), 8, y + h / 2);
  });
  return new Promise(resolve => canvas.toBlob(blob => resolve(blob && {blob, width: canvas.width, height: canvas.height}), 'image/jpeg', .9));
}

/** Uses the shared album picker and returns the picture data needed by drawing tools. */
export async function pickPicture(ctx, api, title = '选一张图', {multiple = 0, albumOnly = false, returnId = false, over = false} = {}) {
  const selected = await pickReplacement(ctx, api, {title, over, multiple, device: !albumOnly});
  if (!selected) return null;
  async function picture(value) {
    if (typeof value !== 'string' || returnId) return value;
    const photo = await api.getPhoto(value);
    if (!photo?.blob) throw Error('这张照片已找不到');
    return photo.blob;
  }
  return multiple ? Promise.all(selected.map(picture)) : picture(selected);
}

/**
 * 局部重绘: paint over what is to be drawn again. Opens over the phone; resolves with {mask (base64 PNG at width×height,
 * white where it is drawn again, in NovelAI's 8-pixel blocks; '' when nothing is painted), focus}, or null when left
 * without saving. mask: the one painted before, to go on with. focus: {x, y, w, h, context} — 聚焦重绘's box, drawn large.
 */
/** How the paint shows: a tile of the pattern in the colour, on a picture's own scale (holes are see-through). null for solid. */
function maskTile(doc, pattern, color, side) {
  if (pattern === 'solid') return null;
  const n = Math.max(12, Math.round(side / 24)), tile = canvasOf(doc, n, n), g = tile.getContext('2d'), line = Math.max(1.5, n / 8);
  g.fillStyle = g.strokeStyle = color; g.lineWidth = line;
  const path = (...points) => { g.beginPath(); g.moveTo(points[0], points[1]); g.lineTo(points[2], points[3]); g.stroke(); };
  if (pattern === 'stripes' || pattern === 'crosshatch') { path(-1, n + 1, n + 1, -1); path(-1, 1, 1, -1); path(n - 1, n + 1, n + 1, n - 1); }
  if (pattern === 'crosshatch') { path(-1, -1, n + 1, n + 1); path(n - 1, -1, n + 1, 1); path(-1, n - 1, 1, n + 1); }
  if (pattern === 'dots') { g.beginPath(); g.arc(n / 2, n / 2, n / 4, 0, Math.PI * 2); g.fill(); }
  if (pattern === 'grid') { path(0, 0, n, 0); path(0, 0, 0, n); }
  if (pattern === 'checker') { g.fillRect(0, 0, n / 2, n / 2); g.fillRect(n / 2, n / 2, n / 2, n / 2); }
  if (pattern === 'hearts') { const r = n / 5, x = n / 2, y = n * .42; g.beginPath(); g.arc(x - r, y, r, Math.PI, 0); g.arc(x + r, y, r, Math.PI, 0); g.lineTo(x, y + r * 2.4); g.closePath(); g.fill(); }
  return tile;
}
export function maskEditor(ctx, {src, width, height, mask = '', focus = null, look = null, onLook = () => {}}) {
  return new Promise(resolve => {
    const doc = ctx.doc, host = doc.querySelector('.screen') || doc.body, layer = doc.createElement('div');
    layer.className = 'mask-editor';
    layer.innerHTML = `<header><button type="button" data-mask="cancel" class="text-button">取消</button><b>涂出要重画的地方</b><button type="button" data-mask="done" class="primary small">好了</button></header>
      <div class="mask-stage"><div class="mask-frame"><img alt="" src="${esc(src)}"><canvas></canvas><span class="mask-box" hidden></span></div></div>
      <div class="mask-look" hidden></div>
      <footer><div class="segmented"><button type="button" data-mask="paint" aria-pressed="true">${icon('paint')}涂</button><button type="button" data-mask="erase" aria-pressed="false">${icon('backspace')}擦</button><button type="button" data-mask="focus" aria-pressed="false">${icon('expand')}聚焦</button></div>
        <label class="mask-size mask-brush"><span>笔刷</span><input type="range" min="2" max="40" value="10" aria-label="笔刷大小"></label>
        <label class="mask-context" hidden><span>周围参考</span><input type="range" min="0" max="256" step="16" value="${focus?.context ?? 64}" aria-label="周围留多少给 AI 参考"></label>
        <button type="button" data-mask="style" class="text-button" aria-expanded="false">样式</button><button type="button" data-mask="clear" class="text-button">全部擦掉</button></footer>
      <p class="mask-tip" hidden>框出要细化的地方（比如脸）：这块放大后重画，细节更多。框里不涂就整块重画。</p>`;
    host.append(layer);
    // The picture as large as the space allows, in its own shape.
    const stage = layer.querySelector('.mask-stage'), frame = layer.querySelector('.mask-frame');
    const fit = () => { const r = stage.getBoundingClientRect(), k = Math.min((r.width - 24) / width, (r.height - 12) / height); frame.style.width = Math.max(40, width * k) + 'px'; frame.style.height = Math.max(40, height * k) + 'px'; };
    fit(); ctx.win.addEventListener('resize', fit);
    // What is seen, in the look picked; the mask itself is read from `truth`, painted plainly beside it.
    const canvas = layer.querySelector('canvas'), g = canvas.getContext('2d'), truth = canvasOf(doc, width, height), t = truth.getContext('2d');
    canvas.width = width; canvas.height = height;
    let shown = normalizeMaskLook(look), paintStyle = shown.color;
    /** Draws what is painted again in the look. */
    function dress() {
      const tile = maskTile(doc, shown.pattern, shown.color, Math.max(width, height));
      paintStyle = tile ? g.createPattern(tile, 'repeat') : shown.color;
      g.globalCompositeOperation = 'source-over'; g.clearRect(0, 0, width, height); g.drawImage(truth, 0, 0);
      g.globalCompositeOperation = 'source-in'; g.fillStyle = paintStyle; g.fillRect(0, 0, width, height);
      g.globalCompositeOperation = 'source-over';
      canvas.style.opacity = shown.opacity / 100;
      canvas.style.filter = shown.border ? 'drop-shadow(0 0 1px #fff) drop-shadow(0 0 1px #fff)' : '';
    }
    const lookBox = layer.querySelector('.mask-look');
    const lookHTML = () => `<label class="mask-look-row"><span>颜色</span><input type="color" data-look="color" value="${esc(shown.color)}" aria-label="遮罩颜色"></label>
      <label class="mask-look-row"><span>透明度</span><input type="range" data-look="opacity" min="10" max="100" step="5" value="${shown.opacity}" aria-label="遮罩透明度"></label>
      <label class="mask-look-row"><span>描边</span><input type="checkbox" class="switch" data-look="border" aria-label="描边"${shown.border ? ' checked' : ''}></label>
      <div class="segmented">${MASK_PATTERNS.map(([k, l]) => `<button type="button" data-look-pattern="${k}" aria-pressed="${k === shown.pattern}">${l}</button>`).join('')}</div>`;
    // Seen while it moves; kept when it is let go.
    const setLook = patch => { shown = normalizeMaskLook({...shown, ...patch}); dress(); };
    lookBox.addEventListener('input', e => { const key = e.target.dataset.look; if (key === 'color' || key === 'opacity') setLook({[key]: e.target.value}); if (key === 'border') setLook({border: e.target.checked}); });
    lookBox.addEventListener('change', () => onLook(shown));
    dress();
    let erase = false, down = false, last = null, painted = false, mode = 'paint', box = focus ? {x: focus.x, y: focus.y, w: focus.w, h: focus.h} : null, from = null;
    const boxEl = layer.querySelector('.mask-box');
    const showBox = () => { boxEl.hidden = !box; if (box) Object.assign(boxEl.style, {left: box.x / width * 100 + '%', top: box.y / height * 100 + '%', width: box.w / width * 100 + '%', height: box.h / height * 100 + '%'}); };
    showBox();
    if (mask) { const old = new ctx.win.Image(); old.onload = () => { t.drawImage(old, 0, 0); painted = true; dress(); }; old.src = 'data:image/png;base64,' + mask; }
    const brush = () => Number(layer.querySelector('.mask-brush input').value) / 100 * Math.max(width, height) / 4;
    const at = e => { const r = canvas.getBoundingClientRect(); return {x: (e.clientX - r.left) / r.width * width, y: (e.clientY - r.top) / r.height * height}; };
    function stroke(from, to) {
      for (const [c, style] of [[g, paintStyle], [t, '#fff']]) {
        c.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
        c.strokeStyle = c.fillStyle = style; c.lineWidth = brush() * 2; c.lineCap = c.lineJoin = 'round';
        c.beginPath(); c.moveTo(from.x, from.y); c.lineTo(to.x, to.y); c.stroke();
      }
      if (!erase) painted = true;
    }
    canvas.addEventListener('pointerdown', e => { down = true; canvas.setPointerCapture?.(e.pointerId); last = at(e); if (mode === 'focus') { from = last; box = null; showBox(); } else stroke(last, last); e.preventDefault(); });
    canvas.addEventListener('pointermove', e => {
      if (!down) return;
      const p = at(e);
      if (mode === 'focus') { const x = Math.max(0, Math.min(from.x, p.x)), y = Math.max(0, Math.min(from.y, p.y)); box = {x, y, w: Math.min(width, Math.max(from.x, p.x)) - x, h: Math.min(height, Math.max(from.y, p.y)) - y}; showBox(); }
      else { stroke(last, p); last = p; }
      e.preventDefault();
    });
    const up = () => { down = false; last = null; };
    canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
    // Escape, and the phone's back (which sends one), leave the brush without saving and go no further.
    const key = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(null); } };
    doc.addEventListener('keydown', key, true);
    const close = value => { doc.removeEventListener('keydown', key, true); ctx.win.removeEventListener('resize', fit); layer.remove(); resolve(value); };
    layer.addEventListener('click', e => {
      const pattern = e.target.closest('[data-look-pattern]')?.dataset.lookPattern;
      if (pattern) { setLook({pattern}); onLook(shown); for (const b of lookBox.querySelectorAll('[data-look-pattern]')) b.setAttribute('aria-pressed', String(b.dataset.lookPattern === pattern)); return; }
      const what = e.target.closest('[data-mask]')?.dataset.mask;
      if (what === 'style') { lookBox.hidden = !lookBox.hidden; if (!lookBox.hidden && !lookBox.firstChild) lookBox.innerHTML = lookHTML(); e.target.closest('[data-mask]').setAttribute('aria-expanded', String(!lookBox.hidden)); ctx.win.requestAnimationFrame?.(fit); return; }
      if (what === 'cancel') close(null);
      else if (what === 'paint' || what === 'erase' || what === 'focus') {
        mode = what; erase = what === 'erase';
        for (const b of layer.querySelectorAll('[data-mask=paint],[data-mask=erase],[data-mask=focus]')) b.setAttribute('aria-pressed', String(b.dataset.mask === what));
        layer.querySelector('.mask-brush').hidden = what === 'focus'; layer.querySelector('.mask-context').hidden = what !== 'focus'; layer.querySelector('.mask-tip').hidden = what !== 'focus';
      }
      else if (what === 'clear') { g.clearRect(0, 0, width, height); t.clearRect(0, 0, width, height); painted = false; box = null; showBox(); }
      else if (what === 'done') {
        const big = box && box.w >= 16 && box.h >= 16;
        close({mask: painted ? blocks(doc, truth) : '', focus: big ? {x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.w), h: Math.round(box.h), context: Number(layer.querySelector('.mask-context input').value)} : null});
      }
    });
  });
}
/** The mask in NovelAI's blocks: each 8×8 block all white (drawn again) or left alone, as its own app sends it. */
function blocks(doc, canvas) {
  const {width, height} = canvas, small = canvasOf(doc, Math.ceil(width / 8), Math.ceil(height / 8)), sg = small.getContext('2d');
  sg.imageSmoothingEnabled = true; sg.drawImage(canvas, 0, 0, small.width, small.height);
  const data = sg.getImageData(0, 0, small.width, small.height);
  for (let i = 0; i < data.data.length; i += 4) { const on = data.data[i + 3] > 24; data.data[i] = data.data[i + 1] = data.data[i + 2] = 255; data.data[i + 3] = on ? 255 : 0; }
  sg.putImageData(data, 0, 0);
  const out = canvasOf(doc, width, height), og = out.getContext('2d');
  og.imageSmoothingEnabled = false; og.drawImage(small, 0, 0, small.width * 8, small.height * 8);
  return base64Of(out);
}

const pictureOf = (win, base64) => { const bytes = Uint8Array.from(win.atob(base64), c => c.charCodeAt(0)); return loadImage(win, new win.Blob([bytes], {type: 'image/png'})); };
/**
 * 聚焦重绘: the box and what is around it, enlarged to about a megapixel, is what NovelAI draws ({request}); the rest of
 * the picture stays here to put it back with composeFocused ({compose}). Nothing painted in the box: all of it is drawn.
 */
export async function focusedBase(win, base) {
  const doc = win.document, {focus, width, height} = base, context = focus.context ?? 64;
  const x0 = Math.max(0, Math.floor(focus.x - context)), y0 = Math.max(0, Math.floor(focus.y - context)), x1 = Math.min(width, Math.ceil(focus.x + focus.w + context)), y1 = Math.min(height, Math.ceil(focus.y + focus.h + context));
  const cw = x1 - x0, ch = y1 - y0, k = Math.sqrt(1048576 / (cw * ch)), tw = Math.max(64, Math.floor(cw * k / 64) * 64), th = Math.max(64, Math.floor(ch * k / 64) * 64);
  const picture = canvasOf(doc, tw, th), pg = picture.getContext('2d');
  pg.imageSmoothingQuality = 'high'; pg.drawImage(await pictureOf(win, base.image), x0, y0, cw, ch, 0, 0, tw, th);
  const painted = canvasOf(doc, tw, th), mg = painted.getContext('2d');
  if (base.mask) { mg.imageSmoothingEnabled = false; mg.drawImage(await pictureOf(win, base.mask), x0, y0, cw, ch, 0, 0, tw, th); }
  const sx = tw / cw, sy = th / ch, inBox = () => { mg.fillStyle = '#fff'; mg.fillRect((focus.x - x0) * sx, (focus.y - y0) * sy, focus.w * sx, focus.h * sy); };
  if (!base.mask || !mg.getImageData(0, 0, tw, th).data.some((v, i) => i % 4 === 3 && v > 24)) inBox();
  const mask = blocks(doc, painted);
  return {request: {image: base64Of(picture), mask, width: tw, height: th, strength: base.strength, noise: 0, overlay: true},
    compose: {image: base.image, width, height, x: x0, y: y0, w: cw, h: ch, mask}};
}
/** The enlarged part back in the whole picture, through its mask with a soft edge: a PNG. */
export async function composeFocused(win, {image, width, height, x, y, w, h, mask}, blob) {
  const doc = win.document, whole = canvasOf(doc, width, height), g = whole.getContext('2d'), part = canvasOf(doc, w, h), pg = part.getContext('2d');
  g.drawImage(await pictureOf(win, image), 0, 0, width, height);
  pg.imageSmoothingQuality = 'high'; pg.drawImage(await loadImage(win, blob), 0, 0, w, h);
  pg.globalCompositeOperation = 'destination-in'; pg.drawImage(await pictureOf(win, mask), 0, 0, w, h);
  g.drawImage(part, x, y);
  return new Promise((resolve, reject) => whole.toBlob(out => out ? resolve(out) : reject(Error('合成图片失败')), 'image/png'));
}
/**
 * 改尺寸: each side moved out (empty space, added to the mask so only it is drawn) or in (cropped, a negative number);
 * both on opposite sides shifts the picture. What was painted before moves with it. {image, mask, width, height, preview}.
 */
export async function padBase(win, base, {top = 0, left = 0, right = 0, bottom = 0}) {
  const doc = win.document, width = base.width + left + right, height = base.height + top + bottom;
  if (width < 64 || height < 64) throw Error('裁得太小了');
  const picture = canvasOf(doc, width, height), g = picture.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, width, height);
  g.drawImage(await pictureOf(win, base.image), left, top, base.width, base.height);
  const space = canvasOf(doc, width, height), sg = space.getContext('2d'), grown = top > 0 || left > 0 || right > 0 || bottom > 0;
  if (grown) { sg.fillStyle = '#fff'; sg.fillRect(0, 0, width, height); sg.clearRect(left, top, base.width, base.height); }
  if (base.mask) { sg.imageSmoothingEnabled = false; sg.drawImage(await pictureOf(win, base.mask), left, top, base.width, base.height); }
  return {image: base64Of(picture), mask: grown || base.mask ? blocks(doc, space) : '', width, height, preview: picture.toDataURL('image/jpeg', .8)};
}

// ---------- 读参数 ----------
const MODEL_WORDS = [[/V5/i, /curated/i, 'nai-diffusion-5-curated'], [/V5/i, null, 'nai-diffusion-5-full'], [/V4\.5/i, /curated/i, 'nai-diffusion-4-5-curated'], [/V4\.5/i, null, 'nai-diffusion-4-5-full'],
  [/V4/i, /curated/i, 'nai-diffusion-4-curated-preview'], [/V4/i, null, 'nai-diffusion-4-full'], [/V3/i, /furry/i, 'nai-diffusion-furry-3'], [/V3/i, null, 'nai-diffusion-3']];
/**
 * What a NovelAI PNG was drawn with: {prompt, negative, characters: [{prompt, negative, position}], params: {model?,
 * width, height, steps, scale, sampler, schedule, cfgRescale, seed}}, or null when the picture says nothing of it.
 * Character positions come back as the 5×5 grid cell nearest their centre (-1 when they had none), and for V5, which
 * places people anywhere, also as the centre itself.
 */
export async function readNovelAI(buffer, options) {
  let text = await pngText(buffer);
  let c = null;
  try { c = typeof text.Comment==='object'?text.Comment:JSON.parse(text.Comment || 'null'); } catch { /* try alpha metadata */ }
  if(!c||typeof c!=='object'){
    const hidden=await pngStealth(buffer,options);
    if(hidden){text={...text,...hidden};try{c=typeof text.Comment==='object'?text.Comment:JSON.parse(text.Comment||'null');}catch{return null;}}
  }
  if (!c || typeof c !== 'object') return null;
  const v4 = c.v4_prompt?.caption, v4n = c.v4_negative_prompt?.caption, coords = c.v4_prompt?.use_coords;
  const cell = ({x, y} = {}) => coords && Number.isFinite(x) && Number.isFinite(y) ? Math.min(4, Math.max(0, Math.round((y - .1) / .2))) * 5 + Math.min(4, Math.max(0, Math.round((x - .1) / .2))) : -1;
  const characters = (v4?.char_captions || []).map((ch, i) => ({prompt: String(ch.char_caption || ''), negative: String(v4n?.char_captions?.[i]?.char_caption || ''), position: cell(ch.centers?.[0]), ...(coords && /V5/i.test(String(text.Source || '') + String(text.Software || '')) && Number.isFinite(ch.centers?.[0]?.x) && Number.isFinite(ch.centers?.[0]?.y) ? {center: {x: ch.centers[0].x, y: ch.centers[0].y}} : {})})).filter(ch => ch.prompt.trim());
  const source = String(text.Source || '') + ' ' + String(text.Software || '');
  const model = MODEL_WORDS.find(([version, kind]) => version.test(source) && (!kind || kind.test(source)))?.[2];
  const num = v => Number.isFinite(Number(v)) ? Number(v) : undefined;
  const effort = model === 'nai-diffusion-5-full'
    ? (/medium/i.test(source) || (num(c.steps) === 14 && c.cfg_rescale === undefined && c.tag_hint_uc_preset === 2) ? 'medium' : 'high')
    : undefined;
  const params = Object.fromEntries(Object.entries({model: NAI_MODELS.includes(model) ? model : undefined, effort, width: num(c.width), height: num(c.height), steps: num(c.steps), scale: num(c.scale),
    sampler: c.sampler, schedule: c.noise_schedule, cfgRescale: num(c.cfg_rescale), seed: num(c.seed),
    // What the settings had added is in the prompt already: read back, the presets start off so as not to add it twice.
    quality: 'none', ucPreset: 'none', decrisper: c.dynamic_thresholding === true ? true : undefined, variety: c.skip_cfg_above_sigma ? true : undefined,
    smea: c.sm === true ? (c.sm_dyn === true ? 'dyn' : 'on') : c.sm === false ? 'off' : undefined}).filter(([, v]) => v !== undefined && v !== null && v !== ''));
  let prompt = String(v4?.base_caption ?? c.prompt ?? text.Description ?? '');
  if (!prompt.trim() && !characters.length) return null;
  // 模式 is written in front of the prompt: read back, it is the setting again rather than words.
  const dataset = /^(fur|background) dataset, /.exec(prompt);
  if (dataset) { prompt = prompt.slice(dataset[0].length); params.mode = dataset[1] === 'fur' ? 'furry' : 'background'; }
  if (c.v4_negative_prompt?.legacy_uc === true) params.legacyUc = true;
  // Vibes come as encodings, each with its strength and 提取信息量 (V3's are pictures, which its app does not take back either).
  const strengths = c.reference_strength_multiple, ies = c.reference_information_extracted_multiple;
  const vibes = Array.isArray(c.reference_image_multiple) && !/V3/i.test(source) ? c.reference_image_multiple.filter(x => typeof x === 'string' && x).map((encoding, i) => ({encoding, strength: num(strengths?.[i]) ?? .6, ie: num(ies?.[i]) ?? 1})) : [];
  // What ||a|b|| came to in this picture, kept beside what was written.
  const drawn = c.actual_prompts?.prompt, drawnNo = c.actual_prompts?.negative_prompt;
  const actual = drawn ? {prompt: String(drawn.base_caption ?? prompt).replace(/^(fur|background) dataset, /, ''), negative: String(drawnNo?.base_caption ?? ''), characters: (drawn.char_captions || []).map((ch, i) => ({prompt: String(ch.char_caption || ''), negative: String(drawnNo?.char_captions?.[i]?.char_caption || '')}))} : null;
  return {prompt, negative: String(v4n?.base_caption ?? c.uc ?? ''), characters, params, vibes, actual, model: params.model || ''};
}

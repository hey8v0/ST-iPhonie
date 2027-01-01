// 相册浏览: a photo full screen inside the phone, like a phone's own album. Swipe (or ‹ ›, or the arrow keys) for the one
// before and after; a tap hides the bars. The photo zooms where it is: pinch (or the wheel), a double tap to 2.5× and
// back, drag to look around while zoomed; pinched smaller than the screen it springs back. As on a phone, a swipe
// down puts the photo away (back into its square in the grid) and a swipe up shows its details (名字, 尺寸, 大小, and
// 参数 for a drawn picture); down again hides them. 放大 opens the zoom viewer. Pictures load as they are needed: the
// one shown and the ones beside it.
import {icon} from './icons.js';
import {esc, swapImageDecoded} from './common.js';
import {openImageViewer} from '../image-viewer.js';
import {fly, moving as motionEnabled, motionLevel} from './carry.js';
import {zoomPoint} from './album-zoom.js';

const SLIDE = 100 / 3;
export function useWidePhotoViewer(nav) {
  const ua = nav?.userAgent || '';
  if (/iPad/i.test(ua) || (/Mac/i.test(nav?.platform || ua) && nav?.maxTouchPoints > 1 && !/iPhone|iPod/i.test(ua))) return true;
  return !nav?.userAgentData?.mobile && !/iPhone|iPod|Mobile|Windows Phone/i.test(ua);
}

const bytes = n => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
const when = t => { const d = new Date(t), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };

/**
 * ids: the photos in order; load(id) → {blob, name, size, createdAt, info}. actions: [{key, icon, label, danger, more, on, labelOn, run(id)}];
 * more: behind the bar's 更多. on(id): the action is a switch (收藏), and this says whether it is on for this photo.
 * a run that resolves to 'removed' takes the photo out of the row (the next one shows; none left closes). from: where
 * the photo was tapped (a rect); the picture grows out of it once it has loaded (ui/carry.js). to(id): where that
 * photo is in the grid (a rect), for a swipe down to put it back there.
 */
export function openAlbum({ctx, host, ids, index = 0, load, actions = [], from = null, to = null, onClose = () => {}, onPage = () => {}, onHold = null, preload = false, onPullDown = null, onDisplay = null, onRequestClose = null}) {
  const {doc, win} = ctx;
  const wideZoom = useWidePhotoViewer(win.navigator) && typeof ctx.api?.panelFull === 'function';
  let zoomViewer = null;
  let list = ids.slice(), at = Math.min(list.length - 1, Math.max(0, index)), closed = false, moving = false, chrome = true, info = false;
  const failed = new Set();
  const urls = new Map(), names = new Map(), infos = new Map(), details = new Map();
  const actionButton = i => { const a = actions[i]; return `<button type="button" data-av-action="${i}" data-album="${esc(a.key || '')}"${a.danger ? ' class="album-danger"' : ''}>${icon(a.icon || 'star')}<span>${esc(a.label)}</span></button>`; };
  const onBar = actions.map((_, i) => i).filter(i => !actions[i].more), behind = actions.map((_, i) => i).filter(i => actions[i].more);
  const root = doc.createElement('div');
  root.className = 'album-viewer';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-label', '照片');
  root.dataset.chrome = 'on';
  root.innerHTML = `<div class="album-stage"><div class="album-track">${[0, 1, 2].map(i => `<figure class="album-slide" data-slot="${i}"><img alt="" draggable="false" hidden></figure>`).join('')}</div></div>
    <header class="album-top"><button type="button" class="album-round" data-av="close" aria-label="返回相册">${icon('back')}</button><span class="album-title"><b data-av-count aria-live="polite"></b><small data-av-name></small></span><button type="button" class="album-round" data-av="zoom" aria-label="${wideZoom ? '全屏查看' : '放大查看'}" title="${wideZoom ? '全屏查看' : '放大查看'}">${icon('search')}</button></header>
    <button type="button" class="album-arrow prev" data-av="prev" aria-label="上一张">${icon('back')}</button><button type="button" class="album-arrow next" data-av="next" aria-label="下一张">${icon('next')}</button>
    <footer class="album-bar">${onBar.filter(i => !actions[i].danger).map(actionButton).join('')}${behind.length ? `<button type="button" data-av="more" aria-expanded="false">${icon('more')}<span>更多</span></button>` : ''}${onBar.filter(i => actions[i].danger).map(actionButton).join('')}</footer>
    ${behind.length ? `<section class="album-more" aria-label="更多" hidden>${behind.map(actionButton).join('')}</section>` : ''}
    <section class="album-info" aria-label="照片信息" hidden></section>`;
  host.append(root);
  const track = root.querySelector('.album-track'), stage = root.querySelector('.album-stage'), sheet = root.querySelector('.album-info'), moreBox = root.querySelector('.album-more');
  let slides = [...root.querySelectorAll('.album-slide')], slots = slides.map(s => s.querySelector('img'));
  function setMore(open) {
    if (!moreBox) return;
    moreBox.hidden = !open;
    root.querySelector('[data-av=more]').setAttribute('aria-expanded', String(open));
  }
  /** What is a switch shows how it stands for the photo in view. */
  function paintSwitches() {
    actions.forEach((a, i) => {
      if (!a.on) return;
      const b = root.querySelector(`[data-av-action="${i}"]`), on = !!a.on(list[at]);
      b.setAttribute('aria-pressed', String(on));
      b.querySelector('svg')?.setAttribute('fill', on ? 'currentColor' : 'none');
      b.querySelector('span').textContent = on ? a.labelOn || a.label : a.label;
    });
  }

  async function ensure(id) {
    if (urls.has(id)) return urls.get(id);
    const photo = await load(id);
    if (closed) return null;
    if (!photo || Object.prototype.toString.call(photo.blob) !== '[object Blob]') throw Error('这张照片读不出来，可能已经删除，请返回相册重试');
    if (urls.has(id)) return urls.get(id);
    const url = win.URL.createObjectURL(photo.blob);
    urls.set(id, url); names.set(id, photo.name || ''); if (photo.info?.length) infos.set(id, photo.info);
    details.set(id, {size: photo.size ?? photo.blob?.size, createdAt: photo.createdAt});
    return url;
  }
  /** The first picture grows out of the tapped thumbnail, once, when it can be measured. */
  let start = from, entryAnimation, leaving = false;
  function grown(img) {
    if (!start) return;
    const rect = start; start = null;
    const id = img.dataset.id;
    const go = () => { if (!closed && !leaving && img.dataset.id === id) entryAnimation = fly(win, img, rect, {duration: 275, easing: 'soft'}); };
    if (img.complete && img.naturalWidth) go(); else img.addEventListener('load', go, {once: true});
  }
  /** The three slides: the one before, this one, the one after; pictures further away are let go. */
  let slotEpochs = [0, 0, 0];
  function rotateSlides(step) {
    if (slides.length !== 3 || (step !== 1 && step !== -1)) return;
    if (step === 1) {
      track.append(slides[0]);
      slides = [slides[1], slides[2], slides[0]];
      slots = [slots[1], slots[2], slots[0]];
      slotEpochs = [slotEpochs[1], slotEpochs[2], slotEpochs[0]];
    } else {
      track.prepend(slides[2]);
      slides = [slides[2], slides[0], slides[1]];
      slots = [slots[2], slots[0], slots[1]];
      slotEpochs = [slotEpochs[2], slotEpochs[0], slotEpochs[1]];
    }
    slides.forEach((slide, i) => { slide.dataset.slot = String(i); });
  }
  function fill() {
    track.classList.remove('dragging', 'settle');
    track.style.transform = root.classList.contains('reading-comic') ? '' : `translateX(-${SLIDE}%)`;
    const want = [at - 1, at, at + 1];
    want.forEach((i, slot) => {
      const slide = slides[slot], img = slots[slot], id = list[i], prevId = img.dataset.id;
      const myEpoch = ++slotEpochs[slot];
      img.dataset.id = id || '';
      if (prevId !== (id || '')) slide.querySelector('.comic-live-frame')?.remove();
      if (!id) { img.hidden = true; img.removeAttribute('src'); return; }
      const ready = urls.get(id);
      if (prevId === id && ready && img.getAttribute('src') === ready && !img.hidden) {
        img.alt = names.get(id) || '';
        if (slot === 1 && id === list[at]) {
          title(); grown(img); describe();
          onDisplay?.(id, img);
        }
        return;
      }
      const apply = url => {
        if (closed || slotEpochs[slot] !== myEpoch || img.dataset.id !== id) return;
        const alt = names.get(id) || '';
        swapImageDecoded(win, img, url, {
          alt,
          onReady: () => {
            if (closed || slotEpochs[slot] !== myEpoch || img.dataset.id !== id) return;
            if (id === list[at]) {
              title(); grown(img); describe();
              if (slot === 1) onDisplay?.(id, img);
            }
          },
        });
      };
      if (ready) {
        apply(ready);
      } else {
        // Keep the existing image on screen when refreshing the same slot/id; hide only if switching to an unloaded slide.
        if (prevId !== id && slot !== 1) img.hidden = true;
        else if (prevId !== id && !img.getAttribute('src')) img.hidden = true;
        ensure(id).then(url => { if (url) apply(url); }).catch(error => {
          if (!closed && slotEpochs[slot] === myEpoch && id === list[at] && img.dataset.id === id && !failed.has(id)) {
            failed.add(id);
            ctx.notify(error.message || '这张照片暂时读不出来', {error: true});
          }
        });
      }
    });
    for (const [id, url] of urls) if (Math.abs(list.indexOf(id) - at) > 2) { win.URL.revokeObjectURL(url); urls.delete(id); }
    for (const img of slots) { img.style.transform = ''; img.style.transition = ''; }
    z = 1; zx = 0; zy = 0; root.removeAttribute('data-zoomed');
    title(); describe(); paintSwitches();
    onPage(list[at], at);
    if (preload) for (const i of [at - 2, at + 2]) if (list[i]) ensure(list[i]).then(() => {
      for (const [id, url] of urls) if (Math.abs(list.indexOf(id) - at) > 2) { win.URL.revokeObjectURL(url); urls.delete(id); }
    }).catch(() => {});
  }
  // ---------- Details: a swipe up ----------
  /** The details of the photo shown: what the sheet says. */
  function describe() {
    if (!info) return;
    const id = list[at], img = slots[1], d = details.get(id) || {};
    const rows = [['名字', names.get(id)], ['尺寸', img.naturalWidth && !img.hidden ? `${img.naturalWidth} × ${img.naturalHeight}` : ''], ['大小', d.size ? bytes(d.size) : ''], ['存入', d.createdAt ? when(d.createdAt) : ''], ...(infos.get(id) || [])];
    sheet.innerHTML = `<dl>${rows.filter(([, v]) => v !== undefined && v !== null && String(v).trim()).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`;
  }
  for (const img of slots) img.addEventListener('load', () => { if (img === slots[1]) describe(); });
  /** Opens or shuts the details; the photo moves up and shrinks to the room above them. */
  function setInfo(open) {
    info = open;
    root.toggleAttribute('data-info', open);
    sheet.hidden = !open;
    if (open) { describe(); setChrome(true); }
    const room = stage.clientHeight || 1, high = open ? sheet.offsetHeight + 12 : 0;
    stage.style.transform = high ? `translateY(${-high / 2}px) scale(${Math.max(.3, (room - high) / room)})` : '';
  }
  function title() {
    root.querySelector('[data-av-count]').textContent = `${at + 1} / ${list.length}`;
    root.querySelector('[data-av-name]').textContent = names.get(list[at]) || '';
    root.querySelector('[data-av=prev]').disabled = at <= 0;
    root.querySelector('[data-av=next]').disabled = at >= list.length - 1;
  }
  /** Slides to the one before (-1) or after (+1). */
  function go(step) {
    const next = at + step;
    if (moving || next < 0 || next >= list.length) { settle(); return; }
    moving = true;
    track.classList.add('settle');
    track.style.transform = root.classList.contains('reading-comic') ? `translateX(${-step * SLIDE}%)` : `translateX(-${SLIDE * (1 + step)}%)`;
    let done = false;
    const finish = () => { if (done || closed) return; done = true; track.classList.remove('settle', 'dragging'); rotateSlides(step); at = next; moving = false; fill(); };
    track.addEventListener('transitionend', finish, {once: true});
    win.setTimeout(finish, 320);
  }
  // ---------- Zooming in place ----------
  let z = 1, zx = 0, zy = 0, pinch = null, wheelTimer = 0;
  const pointers = new Map();
  const box = () => ({w: stage.clientWidth || 1, h: stage.clientHeight || 1});
  function paint(animate = false) {
    const img = slots[1];
    img.style.transition = animate ? 'transform .32s var(--spring-soft, cubic-bezier(.23,1,.32,1))' : 'none';
    img.style.transform = z === 1 && !zx && !zy ? '' : `translate(${zx}px,${zy}px) scale(${z})`;
    root.toggleAttribute('data-zoomed', z > 1.01);
  }
  /** Keeps the zoomed photo over the screen: no empty band where it could still cover. */
  function bound() {
    const img = slots[1], {w, h} = box(), mx = Math.max(0, (img.offsetWidth * z - w) / 2), my = Math.max(0, (img.offsetHeight * z - h) / 2);
    zx = Math.min(mx, Math.max(-mx, zx)); zy = Math.min(my, Math.max(-my, zy));
  }
  /** To scale `next`, keeping the point (x, y) of the stage where it is. loose: a pinch may go below 1 for a moment. */
  function zoomAt(next, x, y, {loose = false, animate = false} = {}) {
    const r = stage.getBoundingClientRect(), cx = x - r.left - box().w / 2, cy = y - r.top - box().h / 2;
    const point = zoomPoint({z, x: zx, y: zy}, next, cx, cy, loose);
    zx = point.x; zy = point.y; z = point.z;
    if (!loose) bound();
    paint(animate);
  }
  function unzoom(animate = true) { z = 1; zx = 0; zy = 0; paint(animate); }
  /** Let go smaller than the screen: back to it. */
  function release() { if (z < 1) unzoom(); else { bound(); paint(true); } }
  stage.addEventListener('wheel', e => {
    e.preventDefault();
    zoomAt(z * Math.exp(-e.deltaY * .0015), e.clientX, e.clientY, {loose: true});
    win.clearTimeout(wheelTimer);
    wheelTimer = win.setTimeout(release, 220);
  }, {passive: false});

  function settle() {
    track.classList.add('settle');
    const comic = root.classList.contains('reading-comic');
    track.style.transform = comic ? 'translateX(0px)' : `translateX(-${SLIDE}%)`;
    win.setTimeout(() => { track.classList.remove('settle', 'dragging'); if (comic && !moving) track.style.transform = ''; }, 300);
  }
  function setChrome(on) { chrome = on; root.dataset.chrome = on ? 'on' : 'off'; }
  // ---------- Putting it away: a swipe down ----------
  /** The finger pulls the photo (not zoomed in): down, it shrinks and the black goes; up, or down to hide the details, it only gives a little. */
  function lift(dx, dy) {
    const img = slots[1], h = box().h;
    root.toggleAttribute('data-pulling', true);
    img.style.transition = 'none';
    if (dy > 0 && !info) {
      img.style.transform = `translate(${dx}px,${dy}px) scale(${Math.max(.55, 1 - dy / (h * 1.4))})`;
      root.style.backgroundColor = `rgba(0,0,0,${Math.max(0, 1 - dy / (h * .5)).toFixed(3)})`;
    } else img.style.transform = `translateY(${dy * .3}px)`;
  }
  function unlift() { root.removeAttribute('data-pulling'); root.style.backgroundColor = ''; paint(true); }
  /** Swiped down: the photo goes back into its square in the grid (or drops away), then the album closes. */
  const requestClose = () => onRequestClose ? onRequestClose() : (to && motionEnabled(win) ? dismiss() : close());
  function dismiss() {
    if (closed || leaving) return;
    leaving = true;
    const img = slots[1], target = to?.(list[at]);
    // A picture that never loaded still goes back the way it came (it may be mid-flight, or simply not decoded yet):
    // closing outright would make the pull-down feel like it dropped the page instead of putting it away.
    const mode = motionLevel(win);
    if (mode === 'reduce') return close();
    // Keep the visible pose even when returning before the opening flight finishes.
    const current = win.getComputedStyle(img).transform;
    entryAnimation?.cancel();
    img.style.transition = 'none';
    img.style.transform = current === 'none' ? '' : current;
    root.toggleAttribute('data-leaving', true);
    root.removeAttribute('data-pulling');
    root.style.backgroundColor = 'rgba(0,0,0,0)';
    if (target?.width > 0 && target?.height > 0) {
      // Where it sits untransformed, so the move lands on the square; then the pulled spot again, for the move to start from.
      const pulled = img.style.transform;
      img.style.transform = '';
      const r = img.getBoundingClientRect();
      img.style.transform = pulled;
      img.getBoundingClientRect();
      img.style.transition = '';
      const k = Math.min(target.width / (r.width || 1), target.height / (r.height || 1));
      img.style.transform = `translate(${target.left + target.width / 2 - r.left - r.width / 2}px,${target.top + target.height / 2 - r.top - r.height / 2}px) scale(${k})`;
    } else {
      // Source thumbnail missing or scrolled off-screen: fade out cleanly instead of jumping.
      img.style.transition = mode === 'light' ? 'opacity .16s ease-out, transform .16s ease-out' : '';
      img.style.transform = mode === 'light' ? 'scale(.94)' : `translateY(${box().h * .4}px) scale(.7)`;
      img.style.opacity = '0';
    }
    win.setTimeout(close, mode === 'light' ? 180 : 280);
  }
  function zoom() {
    const img = slots[1];
    if (!img.getAttribute('src')) return;
    // A drawn picture shows how it was made under 参数.
    zoomViewer?.close();
    const expand = wideZoom ? on => ctx.api.panelFull(on, 'image') : null;
    zoomViewer = openImageViewer({doc, src: img.src, alt: img.alt, from: img, info: infos.get(img.dataset.id) || null, expand});
  }

  // ---------- Swiping and tapping ----------
  let drag = null, lastTap = 0, tapTimer = 0;
  stage.addEventListener('pointerdown', e => {
    setMore(false);
    if (e.button > 0 || moving) return;
    pointers.set(e.pointerId, {x: e.clientX, y: e.clientY});
    try { stage.setPointerCapture?.(e.pointerId); } catch { /* a pointer the browser no longer tracks */ }
    if (pointers.size === 2) {
      // Two fingers: a pinch, not a swipe.
      if (drag?.side) settle();
      if (drag?.lift) unlift();
      drag = null; lastTap = 0;
      const [a, b] = [...pointers.values()];
      pinch = {dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2};
      return;
    }
    if (pointers.size > 2) return;
    drag = {id: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, t0: Date.now(), dx: 0, side: false, pan: z > 1.01};
  });
  stage.addEventListener('pointermove', e => {
    const p = pointers.get(e.pointerId);
    if (p) { p.x = e.clientX; p.y = e.clientY; }
    if (pinch && pointers.size >= 2) {
      const [a, b] = [...pointers.values()], dist = Math.hypot(a.x - b.x, a.y - b.y) || 1, mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      zx += mx - pinch.x; zy += my - pinch.y;
      zoomAt(z * dist / pinch.dist, mx, my, {loose: true});
      pinch = {dist, x: mx, y: my};
      return;
    }
    if (!drag || e.pointerId !== drag.id) return;
    // Zoomed in: the finger moves the photo around instead of turning to the next one.
    if (drag.pan) { zx += e.clientX - drag.x; zy += e.clientY - drag.y; drag.x = e.clientX; drag.y = e.clientY; bound(); paint(); if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) > 10) drag.moved = true; return; }
    const dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
    const deadzone = onHold ? 12 : 8;
    if (!drag.side && !drag.lift && Math.hypot(dx, dy) > deadzone) { if (Math.abs(dx) > Math.abs(dy)) drag.side = true; else drag.lift = true; }
    if (drag.lift) { lift(dx, dy); return; }
    if (!drag.side) return;
    // Past the first or the last photo it only gives a little.
    const edge = (dx > 0 && at <= 0) || (dx < 0 && at >= list.length - 1);
    drag.dx = edge ? dx * 0.35 : dx;
    track.classList.add('dragging');
    track.style.transform = root.classList.contains('reading-comic') ? `translateX(${drag.dx}px)` : `translateX(calc(-${SLIDE}% + ${drag.dx}px))`;
  });
  const end = e => {
    const pinched = !!pinch;
    pointers.delete(e.pointerId);
    if (pinch && pointers.size < 2) { pinch = null; release(); }
    if (pinched) { drag = null; return; }
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    if (d.pan && d.moved) return;
    if (d.lift) {
      const dy = e.clientY - d.y0, fast = Math.abs(dy) / Math.max(1, Date.now() - d.t0) > .5;
      const far = e.type === 'pointerup' && (Math.abs(dy) > 100 || (fast && Math.abs(dy) > 40));
      // onPullDown (书架's comics, 0.9.49): a swipe down does that instead of putting the page away (it was too easy to leave by mistake).
      if (far && dy > 0 && !info && onPullDown) { unlift(); onPullDown(list[at]); return; }
      if (far && dy > 0 && !info) return dismiss();
      unlift();
      if (far) setInfo(dy < 0);
      return;
    }
    if (d.side) {
      const width = stage.clientWidth || 300, fast = Math.abs(d.dx) / Math.max(1, Date.now() - d.t0) > 0.5;
      if (e.type === 'pointerup' && (Math.abs(d.dx) > width * 0.18 || (fast && Math.abs(d.dx) > 30))) go(d.dx < 0 ? 1 : -1);
      else settle();
      return;
    }
    if (e.type !== 'pointerup' || Math.hypot(e.clientX - d.x0, e.clientY - d.y0) > 10) return;
    // One tap hides or shows the bars; two quick taps zoom in there, or back out.
    const now = Date.now();
    win.clearTimeout(tapTimer);
    if (now - lastTap < 300) { lastTap = 0; if (z > 1.01) unzoom(); else zoomAt(2.5, e.clientX, e.clientY, {animate: true}); return; }
    lastTap = now;
    // With the details open, a tap shuts them.
    tapTimer = win.setTimeout(() => { if (lastTap === now) { if (info) setInfo(false); else setChrome(!chrome); } }, 300);
  };
  stage.addEventListener('pointerup', end);
  stage.addEventListener('pointercancel', end);
  const onKey = e => {
    if (leaving || doc.querySelector('.sttts-viewer, .overlay')) return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (info) setInfo(false); else requestClose(); }
  };
  doc.addEventListener('keydown', onKey, true);
  root.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    e.preventDefault();
    const v = b.dataset.av;
    if (leaving) return;
    if (v === 'close') return requestClose();
    if (v === 'prev') return go(-1);
    if (v === 'next') return go(1);
    if (v === 'zoom') return zoom();
    if (v === 'more') return setMore(moreBox.hidden);
    const action = actions[Number(b.dataset.avAction)];
    if (!action) return;
    setMore(false);
    const id = list[at];
    try {
      b.disabled = true;
      const result = await action.run(id);
      if (action.on) {
        paintSwitches();
        if (action.on(id) && list[at] === id) { b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop'); }
      }
      if (result === 'removed' && !closed) {
        const gone = urls.get(id);
        if (gone) { win.URL.revokeObjectURL(gone); urls.delete(id); }
        list = list.filter(x => x !== id);
        if (!list.length) return close();
        at = Math.min(at, list.length - 1);
        fill();
      }
    } catch (error) { ctx.notify(error.message, {error: true}); }
    finally { if (b.isConnected) b.disabled = false; }
  });

  let holdTimer = 0;
  if (onHold) {
    let start;
    stage.addEventListener('pointerdown', e => {
      start = [e.clientX, e.clientY];
      win.clearTimeout(holdTimer);
      if (pointers.size <= 1) holdTimer = win.setTimeout(() => {
        if (drag?.lift) unlift();
        if (drag?.side) settle();
        drag = null;
        onHold(list[at]);
      }, 450);
    });
    stage.addEventListener('pointermove', e => { if (start && Math.hypot(e.clientX - start[0], e.clientY - start[1]) > 14) win.clearTimeout(holdTimer); });
    for (const name of ['pointerup','pointercancel']) stage.addEventListener(name, () => win.clearTimeout(holdTimer));
    stage.addEventListener('contextmenu', e => e.preventDefault());
  }
  function close() {
    if (closed) return;
    closed = true;
    zoomViewer?.close(); zoomViewer = null;
    entryAnimation?.cancel();
    win.clearTimeout(tapTimer); win.clearTimeout(wheelTimer);
    win.clearTimeout(holdTimer);
    doc.removeEventListener('keydown', onKey, true);
    for (const url of urls.values()) win.URL.revokeObjectURL(url);
    urls.clear();
    root.remove();
    onClose();
  }
  fill();
  root.querySelector('[data-av=close]').focus({preventScroll: true});
  return {root, close, requestClose, get index() { return at; }, get id() { return list[at]; }, get open() { return !closed; }, go};
}

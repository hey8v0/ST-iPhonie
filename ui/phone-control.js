// Control center, lock/control music tile, and top-strip/lockscreen touch+pointer gesture lifecycle.
// Extracted from ui/phone.js during R4-F; strictly isolates gesture touchmove listeners from waveform rAF & home scroll.
import {esc, avatar} from './common.js';
import {icon, wave} from './icons.js';

export function createControlCenter({
  win, doc, mount, screen, lockscreen, $, api, signal, motion, run, dialog,
  engineOf, getPreferences, getPlayback, paintPlayback, paintDevice,
  isLocked, isDisposed, isPanelVisible, getSheet, unlock, activePhases,
}) {
  // ---------- 音乐 on the lock screen and in the control center ----------
  const musicNow = () => { try { return api.musicStatus?.() || null; } catch { return null; } };
  const musicLine = s => { const t = s?.track; return !t ? '点这里打开音乐' : s.phase === 'loading' ? '正在找这首歌……' : s.phase === 'error' ? s.message : s.lyric || (t.artist || (t.from === 'bgm' ? '背景音乐' : '')); };

  /** The song playing (cover, song, its lyric line, previous / play / next); a tap on the song opens 音乐. */
  function musicTile(where) {
    const s = musicNow(), t = s?.track, playing = s?.phase === 'playing';
    if (!t && where === 'lock') return '';
    const line = musicLine(s);
    return `<div class="${where === 'lock' ? 'widget' : 'control-tile wide'} music-tile" data-music-tile data-song="${esc(t ? t.title + '|' + t.artist : '')}" data-has="${!!t}" data-playing="${playing ? '1' : ''}">
      <button type="button" class="music-tile-open" data-app="music" aria-label="打开音乐"><span class="music-tile-disc" aria-hidden="true">${icon('music')}</span><span class="music-tile-text"><strong>${esc(t ? t.title : '音乐')}</strong><small data-music-line>${esc(line)}</small></span></button>
      ${t ? `<span class="music-tile-buttons"><button type="button" data-music="prev" aria-label="上一首">${icon('prev', true)}</button><button type="button" data-music="toggle" data-on="${playing}" aria-label="${playing ? '暂停' : '播放'}">${icon(playing ? 'pause' : 'play', true)}</button><button type="button" data-music="next" aria-label="下一首">${icon('skip', true)}</button></span>` : ''}</div>`;
  }

  /** The song changed, or its lyric line: every music tile on screen follows — patched in place while the same song
   *  plays (rebuilt each second, its turning disc would start over), rebuilt for another song. */
  function paintMusic() {
    if (!isLocked() && !getSheet()?.control) return;
    const s = musicNow(), t = s?.track, songKey = t ? t.title + '|' + t.artist : '';
    for (const el of mount.querySelectorAll('[data-music-tile]')) {
      const where = el.classList.contains('widget') ? 'lock' : 'control';
      if (el.dataset.song === songKey && el.dataset.has === String(!!t)) {
        const playing = s?.phase === 'playing';
        el.dataset.playing = playing ? '1' : '';
        const line = el.querySelector('[data-music-line]'), text = musicLine(s);
        if (line && line.textContent !== text) line.textContent = text;
        const b = el.querySelector('[data-music=toggle]');
        if (b && b.dataset.on !== String(playing)) { b.dataset.on = String(playing); b.innerHTML = icon(playing ? 'pause' : 'play', true); b.setAttribute('aria-label', playing ? '暂停' : '播放'); }
        continue;
      }
      const html = musicTile(where);
      if (!html) { el.remove(); continue; }
      const tpl = doc.createElement('template'); tpl.innerHTML = html;
      el.replaceWith(tpl.content.firstElementChild);
    }
    // A song started while the lock screen shows and it had no music widget yet.
    if (isLocked() && !lockscreen.querySelector('[data-music-tile]')) { const html = musicTile('lock'); if (html) lockscreen.querySelector('.lock-bottom')?.insertAdjacentHTML('beforebegin', html); }
  }

  mount.addEventListener('click', e => {
    const b = e.target.closest('[data-music]');
    if (!b) return;
    e.stopPropagation();
    const go = {prev: api.musicPrev, toggle: api.musicToggle, next: api.musicNext}[b.dataset.music];
    if (go) run(() => go());
  }, {signal, capture: true});

  // ---------- Control center ----------
  function control({pulling = false} = {}) {
    const s = api.getState(), p = getPreferences() || {volume: api.getVolume(), theme: s.theme};
    const playback = getPlayback();
    const on = activePhases.includes(playback.phase) && playback.speaker;
    const toggles = [['floating', 'float', '悬浮入口', s.general.floatingEnabled], ['waves', 'wave', '声波动画', s.general.waveformEnabled], ['motion', 'image', '动态壁纸', s.general.wallpaperMotion !== false]];
    const d = dialog('控制中心', `<div class="control-grid">
      <div class="control-tile wide cc-device"><span class="net" data-net></span><span data-net-label></span><span class="cc-battery"><span class="battery" data-battery aria-hidden="true"></span><span data-battery-label></span></span></div>
      <div class="control-tile wide live-wave" data-engine="${on ? engineOf(playback.speaker) : 'none'}">${on ? avatar(playback.speaker, engineOf(playback.speaker), 42) : wave}<div><strong data-playing-speaker></strong><small data-playing-message></small></div><button class="play-round" data-system="toggle" aria-label="暂停或继续">${icon('play', true)}</button></div>
      ${musicTile('control')}
      <div class="control-tile wide" style="flex-direction:column;align-items:stretch"><div class="meter-label"><span>播放音量</span><output>${Math.round(p.volume * 100)}%</output></div><input class="slider" data-control="volume" type="range" min="0" max="100" value="${Math.round(p.volume * 100)}" aria-label="播放音量"></div>
      <div class="control-tile wide cc-toggles">${toggles.map(([key, glyphKey, label, value]) => `<button class="cc-toggle" data-control="${key}" aria-pressed="${value}"><span class="bubble">${icon(glyphKey)}</span>${label}</button>`).join('')}<button class="cc-toggle" data-system="power" aria-pressed="true"><span class="bubble">${icon('lock')}</span>锁屏</button></div>
      <div class="control-tile wide" style="flex-direction:column;align-items:stretch"><span>主题</span><div class="segmented">${[['system', '跟随系统'], ['light', '日间'], ['dark', '夜间']].map(([key, label]) => `<button data-theme="${key}" aria-pressed="${p.theme === key}">${label}</button>`).join('')}</div></div>
      <button class="control-tile" data-control="stop" aria-pressed="true"><span class="bubble">${icon('stop', true)}</span>停止播放<small>清空当前队列</small></button>
      <button class="control-tile" data-app="listen" aria-pressed="true"><span class="bubble">${icon('wave')}</span>打开听取<small>整条播放与记录</small></button>
    </div>`, {top: true});
    d.control = true;
    if (pulling) pullTo(d, 0);
    d.body.addEventListener('input', e => { if (e.target.dataset.control === 'volume') d.body.querySelector('output').textContent = e.target.value + '%'; });
    d.body.addEventListener('change', e => { if (e.target.dataset.control === 'volume') run(() => api.setVolume(Number(e.target.value) / 100)); });
    d.body.addEventListener('click', e => {
      const el = e.target.closest('button');
      if (!el) return;
      run(async () => {
        if (el.dataset.theme) {
          await api.savePhone({theme: el.dataset.theme});
          if (d.live) for (const b of d.body.querySelectorAll('[data-theme]')) b.setAttribute('aria-pressed', String(b === el));
        }
        const flip = {floating: 'floatingEnabled', waves: 'waveformEnabled', motion: 'wallpaperMotion'}[el.dataset.control];
        if (flip) {
          const enabled = el.getAttribute('aria-pressed') !== 'true';
          api.updateGeneral({[flip]: enabled});
          el.setAttribute('aria-pressed', String(enabled));
        }
        if (el.dataset.control === 'stop') api.stop();
      });
    });
    paintPlayback(playback, s);
    paintDevice();
    return d;
  }

  // Pulled down from the top of the screen it follows the finger (or mouse) and stays open once pulled far enough;
  // pushed back up the same way it closes.
  function pullTo(d, amount) {
    d.overlay.classList.add('pulled', 'pulling');
    d.overlay.classList.remove('settling');
    d.overlay.style.setProperty('--pull', String(Math.min(1, Math.max(0, amount))));
  }
  function settle(d, open) {
    if (!d.live) return;
    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      d.overlay.classList.remove('pulling', 'settling');
      d.overlay.style.removeProperty('--pull');
      if (!open) d.close(null);
    };
    d.overlay.classList.add('settling');
    d.overlay.style.setProperty('--pull', open ? '1' : '0');
    if (motion.matches) done();
    else { d.overlay.querySelector('.sheet').addEventListener('transitionend', done, {once: true}); win.setTimeout(done, 360); }
  }

  let gesture = null, pulledAt = 0;
  // Dynamic non-passive touchmove: attached ONLY while a top/lock gesture actually starts, so ordinary app scrolling
  // stays 100% on the browser's compositor thread on mobile devices.
  let touchMoveActive = false;
  const onGestureTouchMove = e => {
    const t = e.touches[0];
    if (t && gesture && gestureMove(t.clientX, t.clientY) && e.cancelable) e.preventDefault();
  };
  const armTouchMove = on => {
    if (on === touchMoveActive) return;
    touchMoveActive = on;
    if (on) mount.addEventListener('touchmove', onGestureTouchMove, {signal, passive: false});
    else mount.removeEventListener('touchmove', onGestureTouchMove);
  };
  const releaseMountCapture = id => {
    if (id === undefined || id === null) return;
    try { if (mount.hasPointerCapture?.(id)) mount.releasePointerCapture?.(id); } catch { /* synthetic */ }
  };
  function cancelGesture() {
    const g = gesture;
    gesture = null;
    armTouchMove(false);
    if (g?.captured) releaseMountCapture(g.pointerId);
    if (g?.pulling && g.d?.live) settle(g.d, g.kind !== 'open');
  }
  function gestureStart(target, x, y, touch = false, pointerId = null, sawButtons = false) {
    if (gesture) cancelGesture();
    if (isDisposed() || !isPanelVisible()) return;
    const sheet = getSheet();
    const locked = isLocked();
    const meta = {touch, pointerId, captured: false, sawButtons};
    if (locked && !sheet) { if (target.closest('.lockscreen')) { gesture = {kind: 'unlock', x, y, ...meta}; if (touch) armTouchMove(true); } return; }
    if (sheet?.control && target.closest('.overlay.top') && !target.closest('input,select,textarea')) {
      const body = target.closest('.sheet-body');
      if (!body || body.scrollHeight <= body.clientHeight + 1) { gesture = {kind: 'close', x, y, d: sheet, ...meta}; if (touch) armTouchMove(true); }
      return;
    }
    if (sheet || locked || target.closest('.stage-bar,.arc-landscape,.mc-landscape,.is-pseudo-fs')) return;
    const top = y - screen.getBoundingClientRect().top;
    if (target.closest('.status-icons,.pull-tab') || top >= 0 && top < Math.max(34, $('.safe-probe').offsetHeight + 26)) { gesture = {kind: 'open', x, y, ...meta}; if (touch) armTouchMove(true); }
  }
  /** Returns true while the drag is ours, so the page does not scroll under it. */
  function gestureMove(x, y) {
    const g = gesture;
    if (!g) return false;
    const dx = x - g.x, dy = y - g.y;
    if (!g.decided) {
      if (Math.abs(dx) < 4 && Math.abs(dy) < 4) return false;
      if (Math.abs(dx) > Math.abs(dy)) { gesture = null; armTouchMove(false); return false; }
      g.decided = true;
      if (!g.touch && g.pointerId !== null && g.pointerId !== undefined) {
        try { mount.setPointerCapture?.(g.pointerId); g.captured = true; } catch { /* synthetic */ }
      }
    }
    if (g.kind === 'unlock') return true;
    if (!g.pulling) {
      if (g.kind === 'open' && dy > 8) g.d = control({pulling: true});
      else if (g.kind === 'close' && dy < -8) pullTo(g.d, 1);
      else return true;
      g.pulling = true;
      g.h = g.d.overlay.querySelector('.sheet')?.offsetHeight || 400;
    }
    if (!g.d.live) {
      const prevId = g.captured ? g.pointerId : null;
      gesture = null;
      armTouchMove(false);
      releaseMountCapture(prevId);
      return false;
    }
    const h = g.h || 400;
    g.amount = g.kind === 'open' ? (dy + 30) / h : 1 + dy / h;
    pullTo(g.d, g.amount);
    return true;
  }
  function gestureEnd(x, y, cancelled = false, pointerId = null) {
    if (!gesture) return;
    if (!gesture.touch && pointerId !== null && pointerId !== undefined && gesture.pointerId !== null && gesture.pointerId !== undefined && gesture.pointerId !== pointerId) return;
    armTouchMove(false);
    const g = gesture;
    gesture = null;
    if (g.captured) releaseMountCapture(g.pointerId);
    const dx = x - g.x, dy = y - g.y;
    if (g.kind === 'unlock') { if (!cancelled && Math.abs(dx) <= 70 && dy < -45) unlock(); return; }
    if (!g.pulling) return;
    pulledAt = Date.now();
    settle(g.d, g.kind === 'open' ? !cancelled && (g.amount > .3 || dy > 90) : cancelled || !(g.amount < .75 || dy < -80));
  }

  // Mouse and pen through pointer events; fingers through touch events (non-passive touchmove only while a gesture is active).
  mount.addEventListener('pointerdown', e => {
    if (e.pointerType === 'touch') return;
    if (gesture) cancelGesture();
    if (e.button === 0) gestureStart(e.target, e.clientX, e.clientY, false, e.pointerId, typeof e.buttons === 'number' && e.buttons > 0);
  }, {signal});
  mount.addEventListener('pointermove', e => {
    if (e.pointerType === 'touch' || !gesture || gesture.touch) return;
    if (gesture.pointerId !== null && gesture.pointerId !== undefined && e.pointerId !== undefined && e.pointerId !== gesture.pointerId) return;
    if (typeof e.buttons === 'number' && (e.buttons & 1) === 0 && (gesture.sawButtons || e.isTrusted)) {
      gestureEnd(e.clientX, e.clientY, true, e.pointerId);
      return;
    }
    if (gestureMove(e.clientX, e.clientY)) e.preventDefault();
  }, {signal});
  mount.addEventListener('pointerup', e => { if (e.pointerType !== 'touch') gestureEnd(e.clientX, e.clientY, false, e.pointerId); }, {signal});
  mount.addEventListener('pointercancel', e => { if (e.pointerType !== 'touch') gestureEnd(e.clientX, e.clientY, true, e.pointerId); }, {signal});
  mount.addEventListener('lostpointercapture', e => { if (e.pointerType !== 'touch') gestureEnd(e.clientX, e.clientY, true, e.pointerId); }, {signal});
  win.addEventListener('blur', cancelGesture, {signal});
  mount.addEventListener('touchstart', e => { const t = e.touches[0]; if (e.touches.length === 1) gestureStart(e.target, t.clientX, t.clientY, true); else gestureEnd(0, 0, true); }, {signal, passive: true});
  mount.addEventListener('touchend', e => { const t = e.changedTouches[0]; if (t) gestureEnd(t.clientX, t.clientY); }, {signal, passive: true});
  mount.addEventListener('touchcancel', () => gestureEnd(0, 0, true), {signal, passive: true});

  return {
    musicTile,
    paintMusic,
    control,
    cancelGesture,
    canTapOpenControl: () => Date.now() - pulledAt > 400,
  };
}

/**
 * Left-edge swipe-back on an open app window: settles by distance or velocity, yields cleanly to horizontal
 * scrollables, swipe rows, paint canvases, reading stages, album viewers and form fields, and cleans up all inline
 * transforms/listeners on cancel, hide, or dispose.
 */
const EDGE_BACK_EXCLUDE = 'input,textarea,select,[contenteditable],canvas,.paint-edit,.paint-stage,.reading-stage,.album-viewer,.home-pages,[data-hscroll],.segmented,.story-tabs,.filter-row,.sl-art,.slider,.sw-row[data-swipe],.book-stage,.vn-stage,.arc-landscape,.mc-landscape,.is-pseudo-fs';
export function installEdgeBack({
  win, doc, screen, frame, signal, motion,
  isDisposed, isPanelVisible, getActive, isLocked, getSheet, onBack,
}) {
  const appWin = frame?.querySelector?.('.app-window');
  if (!frame || !appWin) return {cancel: () => {}};
  let g = null, raf = 0, settleTimer = 0, touchArmed = false;
  const edgeZone = 28;
  const reduced = () => !!(motion?.matches || doc.documentElement.dataset.motion === 'reduce');
  const light = () => doc.documentElement.dataset.motion === 'light';

  function hasScrolledHParent(target) {
    let cur = target;
    while (cur && cur !== frame && cur !== screen) {
      if (cur.scrollWidth > cur.clientWidth + 2 && cur.scrollLeft > 0) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  function clearVisuals() {
    if (settleTimer) { win.clearTimeout(settleTimer); settleTimer = 0; }
    if (raf) { win.cancelAnimationFrame(raf); raf = 0; }
    if (frame.classList.contains('edge-swiping')) frame.classList.remove('edge-swiping');
    if (frame.classList.contains('edge-settling')) frame.classList.remove('edge-settling');
    if (appWin.style.transform) appWin.style.transform = '';
  }
  const paint = () => {
    raf = 0;
    if (!g?.active) return;
    appWin.style.transform = `translateX(${g.dx}px)`;
  };
  const onTouchMove = e => {
    const t = e.touches[0];
    if (t && g && move(t.clientX, t.clientY, e.timeStamp) && e.cancelable) e.preventDefault();
  };
  const armTouch = on => {
    if (on === touchArmed) return;
    touchArmed = on;
    if (on) frame.addEventListener('touchmove', onTouchMove, {signal, passive: false});
    else frame.removeEventListener('touchmove', onTouchMove);
  };
  function releaseCapture(id) {
    if (id === undefined || id === null) return;
    try {
      if (frame.hasPointerCapture?.(id)) frame.releasePointerCapture?.(id);
    } catch { /* element detached or synthetic pointer */ }
  }
  function cancel() {
    const prevId = g?.captured ? g.pointerId : null;
    g = null;
    armTouch(false);
    releaseCapture(prevId);
    clearVisuals();
  }
  function start(target, x, y, timeStamp, touch = false, pointerId = null, sawButtons = false) {
    if (g) cancel();
    if (isDisposed() || !isPanelVisible() || !getActive() || isLocked() || getSheet()) return;
    if (doc.querySelector('.album-viewer,.sttts-viewer,.sttts-ask')) return;
    if (target?.closest?.(EDGE_BACK_EXCLUDE) || hasScrolledHParent(target)) return;
    const rect = screen.getBoundingClientRect();
    const relX = x - rect.left;
    if (relX < -4 || relX > edgeZone) return;
    win.clearTimeout(settleTimer); settleTimer = 0;
    frame.classList.remove('edge-settling');
    g = {
      x, y, dx: 0, vx: 0, lastX: x, lastTime: timeStamp || Date.now(),
      decided: false, active: false, touch, pointerId, captured: false, sawButtons,
      width: rect.width || frame.offsetWidth || 360,
    };
    if (touch) armTouch(true);
  }
  function move(x, y, timeStamp) {
    if (!g) return false;
    const dx = x - g.x, dy = y - g.y;
    if (!g.decided) {
      if (Math.hypot(dx, dy) < 8) return false;
      if (dx <= 0 || Math.abs(dy) >= Math.abs(dx)) { cancel(); return false; }
      g.decided = true;
      g.active = true;
      frame.classList.add('edge-swiping');
      if (!g.touch && g.pointerId !== null && g.pointerId !== undefined) {
        try { frame.setPointerCapture?.(g.pointerId); g.captured = true; } catch { /* synthetic event */ }
      }
    }
    const now = timeStamp || Date.now();
    if (now > g.lastTime) {
      g.vx = (x - g.lastX) / (now - g.lastTime);
      g.lastX = x;
      g.lastTime = now;
    }
    g.dx = Math.max(0, Math.min(g.width, dx));
    if (!raf) raf = win.requestAnimationFrame(paint);
    return true;
  }
  function end(timeStamp, cancelled = false, pointerId = null) {
    if (!g) return;
    if (!g.touch && pointerId !== null && pointerId !== undefined && g.pointerId !== null && g.pointerId !== undefined && g.pointerId !== pointerId) return;
    armTouch(false);
    const was = g;
    g = null;
    if (was.captured) releaseCapture(was.pointerId);
    if (!was.active) return;
    if (raf) { win.cancelAnimationFrame(raf); raf = 0; }
    const now = timeStamp || Date.now();
    const fresh = now - was.lastTime < 100;
    const commit = !cancelled && (was.dx > was.width * .3 || (fresh && was.vx > .55 && was.dx > 28));
    if (commit) {
      clearVisuals();
      onBack();
      return;
    }
    if (reduced()) { clearVisuals(); return; }
    frame.classList.remove('edge-swiping');
    frame.classList.add('edge-settling');
    appWin.style.transform = '';
    const done = () => { if (!g) clearVisuals(); };
    appWin.addEventListener('transitionend', done, {once: true});
    settleTimer = win.setTimeout(done, light() ? 200 : 280);
  }

  frame.addEventListener('pointerdown', e => {
    if (e.pointerType === 'touch') return;
    if (g) cancel();
    if (e.button === 0) start(e.target, e.clientX, e.clientY, e.timeStamp, false, e.pointerId, typeof e.buttons === 'number' && e.buttons > 0);
  }, {signal});
  frame.addEventListener('pointermove', e => {
    if (e.pointerType === 'touch' || !g || g.touch) return;
    if (g.pointerId !== null && g.pointerId !== undefined && e.pointerId !== undefined && e.pointerId !== g.pointerId) return;
    if (typeof e.buttons === 'number' && (e.buttons & 1) === 0 && (g.sawButtons || e.isTrusted)) {
      end(e.timeStamp, true, e.pointerId);
      return;
    }
    if (move(e.clientX, e.clientY, e.timeStamp)) e.preventDefault();
  }, {signal});
  frame.addEventListener('pointerup', e => { if (e.pointerType !== 'touch') end(e.timeStamp, false, e.pointerId); }, {signal});
  frame.addEventListener('pointercancel', e => { if (e.pointerType !== 'touch') end(e.timeStamp, true, e.pointerId); }, {signal});
  frame.addEventListener('lostpointercapture', e => { if (e.pointerType !== 'touch') end(e.timeStamp, true, e.pointerId); }, {signal});
  win.addEventListener('blur', cancel, {signal});
  frame.addEventListener('touchstart', e => { const t = e.touches[0]; if (e.touches.length === 1) start(e.target, t.clientX, t.clientY, e.timeStamp, true); else end(e.timeStamp, true); }, {signal, passive: true});
  frame.addEventListener('touchend', e => { end(e.timeStamp, false); }, {signal, passive: true});
  frame.addEventListener('touchcancel', e => { end(e.timeStamp, true); }, {signal, passive: true});
  signal?.addEventListener?.('abort', cancel, {once: true});

  return {cancel};
}

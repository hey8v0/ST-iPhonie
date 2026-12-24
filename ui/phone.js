import {installDiagnostics} from '../core/runtime-diagnostics.js';
import '../core/compat.js';
import {installHomeSwipe} from './home-swipe.js';
import {findRoute} from '../core/routes.js';
import {connectBackend} from './backend-client.js';
import {glyph, icon, spark, wave} from './icons.js';
import {esc, avatar, plate, setAvatarPictures, setAvatarBuiltinConfig} from './common.js';
import {builtinAvatarUrl} from '../core/builtin-avatars.js';
import {APPS, HOME, SLOT} from './apps.js';
import {wallpaperLook, customWallpaper, motionLayer, skins} from './wallpapers.js';
import {deriveTheme, paintTheme, wheelHue, DEFAULT_THEME_SOURCE} from '../core/theme-colors.js';
import {momentsNew, momentsSeen} from './moments-seen.js';
import {callScreen} from './call.js';
import {installMotion} from './motion.js';
import {installFastScroll} from './fast-scroll.js';
import {bindNativeSelects} from './popup-select.js';
import {grow, launch, nudge, within, visible, islandIn, moving} from './carry.js';
import {todayPage} from './today.js';
import {thumbBlob} from './thumbs.js';
import {inertController} from './inert.js';

// App factories, keyed by the ids in apps.js.
// The apps: each one's module loads when the app is first opened, or in an idle moment after the phone is up
// (preloadApps), so opening the phone loads only its shell (about 20 modules, not 125).
const LOADERS = {
  browser: () => import('./browser.js').then(m => m.browserApp),
  bookshelf: () => import('./bookshelf.js').then(m => m.bookshelfApp),
  story: () => import('./story.js').then(m => m.storyApp),
  journal: () => import('./journal.js').then(m => m.journalApp),
  roles: () => import('./roles.js').then(m => m.rolesApp), engines: () => import('./engines.js').then(m => m.enginesApp),
  presets: () => import('./presets.js').then(m => m.presetsApp), library: () => import('./media-apps.js').then(m => m.libraryApp),
  gallery: () => import('./gallery.js').then(m => m.galleryApp), notes: () => import('./media-apps.js').then(m => m.notesApp),
  listen: () => import('./media-apps.js').then(m => m.listenApp), settings: () => import('./settings.js').then(m => m.settingsApp),
  draw: () => import('./draw.js').then(m => m.drawApp), chat: () => import('./chat.js').then(m => m.chatApp),
  forum: () => import('./forum.js').then(m => m.forumApp), peek: () => import('./peek.js').then(m => m.peekApp),
  sounds: () => import('./sounds.js').then(m => m.soundsApp), assistant: () => import('./assistant.js').then(m => m.assistantApp),
  music: () => import('./music.js').then(m => m.musicApp), games: () => import('./games.js').then(m => m.gamesApp),
  picbook: () => import('./book.js').then(m => m.bookApp), indie: () => import('./indie.js').then(m => m.indieApp),
  paint: () => import('./paint.js').then(m => m.paintApp), vn: () => import('./vn.js').then(m => m.vnApp), logs: () => import('./logs.js').then(m => m.logsApp),
  ledger: () => import('./ledger.js').then(m => m.ledgerApp),
  wardrobe: () => import('./wardrobe.js').then(m => m.wardrobeApp),
  generator: () => import('./generator.js').then(m => m.generatorApp)
};
const FACTORIES = {}, loading = {};
// App-only stylesheets: omitted from index.html so first paint only waits on the 6 core shell sheets.
// Placement: 'phone' inserts right before aura.css (exact original phone.css slot), true inserts right before skins.css,
// and false appends after fast-scroll.css.
const APP_STYLES = {
  chat: [['chat-app.css', 'phone'], ['chat-plus.css', true], ['ledger.css', true]],
  peek: [['peek-shell.css', 'phone'], ['peek-apps.css', true]],
  draw: [['draw-app.css', 'phone'], ['draw-nai.css', true], ['draw-artist-lab.css', false]],
  picbook: [['reading-app.css', 'phone'], ['book.css', true]],
  wardrobe: ['wardrobe.css', true],
  generator: ['generator.css', false],
  bookshelf: [['reading-app.css', 'phone'], ['chat-app.css', 'phone'], ['chat-plus.css', true], ['bookshelf.css', false]],
  browser: ['browser.css', false],
  music: [['music-app.css', 'phone'], ['music.css', false]],
  story: [['story.css', false], ['context-xray.css', false]],
  journal: [['journal.css', false], ['journal-calendar.css', false]],
  ledger: [['ledger.css', true], ['ledger-book.css', false]],
  vn: [['vn-app.css', 'phone'], ['vn.css', false]],
  games: [['games-app.css', 'phone'], ['games-extra.css', false]],
  sounds: [['sounds-app.css', 'phone'], ['sounds-deck.css', false]],
  settings: [['settings.css', false], ['context-xray.css', false]],
  logs: ['context-xray.css', false],
  roles: ['roles.css', false],
  assistant: ['assistant-app.css', 'phone'],
  engines: ['engines-app.css', 'phone'],
  paint: ['paint-app.css', 'phone'],
  notes: ['notes-app.css', false],
  forum: ['forum-app.css', false],
};
const APP_STYLE_TIMEOUT_MS = 2500;
const APP_STYLE_RETRY_MS = 2000;
const APP_STYLE_STATE = new WeakMap();
function ensureAppStyle(doc, name, win = doc?.defaultView, {retry = false} = {}) {
  const entry = APP_STYLES[name];
  if (!entry || !doc?.head) return null;
  const sheets = Array.isArray(entry[0]) ? entry : [entry];
  const liveSheets = Boolean(doc.head.querySelector('link[rel="stylesheet"][href="phone.css"]')?.sheet);
  let state = APP_STYLE_STATE.get(doc);
  if (!state) { state = new Map(); APP_STYLE_STATE.set(doc, state); }
  const waiting = [];
  const now = Date.now();
  for (const [href, place] of sheets) {
    const existing = doc.head.querySelector(`link[rel="stylesheet"][href="${href}"]`);
    const record = state.get(href);
    if (existing) {
      if (!liveSheets || existing.sheet || record?.state === 'ready' || record?.state === 'timedout') continue;
      if (record?.state === 'loading' && record.promise) { waiting.push(record.promise); continue; }
      continue;
    }
    if (record?.state === 'failed' && !retry && now < record.retryAt) continue;
    const link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    const anchor = place === 'phone'
      ? doc.head.querySelector('link[rel="stylesheet"][href="aura.css"]') || doc.head.querySelector('link[rel="stylesheet"][href="skins.css"]')
      : place === true
        ? doc.head.querySelector('link[rel="stylesheet"][href="skins.css"]')
        : null;
    if (anchor) anchor.before(link);
    else doc.head.append(link);
    if (!liveSheets || link.sheet) {
      state.set(href, {state: 'ready'});
      continue;
    }
    let settled = false;
    const rec = {state: 'loading', promise: null, retryAt: 0};
    rec.promise = new Promise(resolve => {
      const done = nextState => {
        if (settled) return;
        settled = true;
        if (timer) win?.clearTimeout?.(timer);
        rec.state = nextState;
        resolve();
      };
      const timer = win?.setTimeout?.(() => done('timedout'), APP_STYLE_TIMEOUT_MS);
      link.addEventListener('load', () => { rec.state = 'ready'; done('ready'); }, {once: true});
      link.addEventListener('error', () => {
        rec.state = 'failed';
        rec.retryAt = Date.now() + APP_STYLE_RETRY_MS;
        link.remove();
        done('failed');
      }, {once: true});
    });
    state.set(href, rec);
    waiting.push(rec.promise);
  }
  return waiting.length ? Promise.all(waiting) : null;
}
// After this long without its module, the phone says the tavern is slow (once a page, per app).
export const SLOW_APP_MS = 8000;
/** Says once, after ms, that what is waited for is still coming, if check() says it still is. Returns a cancel. */
export function waitNote(win, ms, check, say) {
  const timer = win.setTimeout(() => { if (check()) say(); }, ms);
  return () => win.clearTimeout(timer);
}
/** An app's module, once (a load that failed is tried again next time). */
function loadApp(name) {
  return loading[name] ||= LOADERS[name]().then(factory => (FACTORIES[name] = factory), error => { delete loading[name]; throw error; });
}
const ACTIVE_PHASES = ['playing', 'paused', 'generating', 'waiting'];

// Network and battery in the status bar come from the user's own device (where the browser tells them).
const BARS = n => `<svg viewBox="0 0 18 12" fill="currentColor" aria-hidden="true">${[[0, 8, 4], [5, 5.5, 6.5], [10, 3, 9], [15, 0, 12]].map(([x, y, h], i) => `<rect x="${x}" y="${y}" width="3" height="${h}" rx="1"${i < n ? '' : ' opacity=".3"'}/>`).join('')}</svg>`;
const WIFI = (n, off = false) => `<svg viewBox="0 0 18 13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true">${['M1.6 4.9a10.5 10.5 0 0 1 14.8 0', 'M4.4 7.7a6.6 6.6 0 0 1 9.2 0', 'M7.2 10.5a2.6 2.6 0 0 1 3.6 0'].map((d, i) => `<path d="${d}"${3 - i <= n ? '' : ' opacity=".3"'}/>`).join('')}${off ? '<path d="M2.5 1.2 15.5 12"/>' : ''}</svg>`;
const BOLT = '<svg class="bolt" viewBox="0 0 8 12" fill="currentColor" aria-hidden="true"><path d="M4.8 0 0 7h3.2L2.6 12 8 4.6H4.6z"/></svg>';
/** What the browser knows about the connection: offline, mobile data (with a guess at its strength) or Wi-Fi/wired. */
export function networkState(nav) {
  const c = nav?.connection, strength = ({'slow-2g': 1, '2g': 2, '3g': 3, '4g': 4})[c?.effectiveType] || 4;
  if (nav && nav.onLine === false) return {kind: 'offline', level: 0, label: '没有网络'};
  if (c?.type === 'cellular') return {kind: 'cell', level: strength, label: '移动网络' + (c.effectiveType ? ' · ' + c.effectiveType.toUpperCase().replace('SLOW-', '慢速 ') : '')};
  return {kind: 'wifi', level: Math.max(1, strength - 1), label: c?.type === 'ethernet' ? '有线网络' : c?.type === 'wifi' ? 'Wi-Fi' : '已联网'};
}
/** Battery from navigator.getBattery(); null when the browser does not tell (Firefox, Safari). */
export function batteryState(b) {
  if (!b || !Number.isFinite(b.level)) return null;
  const level = Math.round(b.level * 100);
  return {level, charging: !!b.charging, low: level <= 20 && !b.charging};
}

export function createPhoneApp({window: win, api, mount = win.document.getElementById('root')}) {
  const doc = win.document;
  const inert = inertController(mount);
  const controller = new win.AbortController(), signal = controller.signal;
  const views = new Map(), assets = new Map();
  let wallURL = '';
  const stopDiagnostics = installDiagnostics(win, (...args) => api.reportDiagnostic?.(...args));
  signal.addEventListener('abort', stopDiagnostics, {once: true});
  const typing = el => el?.isContentEditable || el?.tagName === 'TEXTAREA' || (el?.tagName === 'INPUT' && /^(text|search|url|email|password|tel|number)$/.test(el.type));
  function resetRootScroll() {
    const focused = doc.activeElement;
    if (signal.aborted || typing(focused) && !focused.readOnly) return;
    if (win.scrollX || win.scrollY) win.scrollTo?.(0, 0);
    if (doc.documentElement.scrollTop) doc.documentElement.scrollTop = 0;
    if (doc.documentElement.scrollLeft) doc.documentElement.scrollLeft = 0;
  }
  win.addEventListener('scroll', resetRootScroll, {signal, passive: true});
  doc.addEventListener('focusout', e => { if (typing(e.target)) win.requestAnimationFrame(resetRootScroll); }, {signal});
  let today = null;
  const media = win.matchMedia('(prefers-color-scheme: dark)'), motion = win.matchMedia('(prefers-reduced-motion: reduce)');
  let panelVisible = true, active = null, opening = null, locked = false, sheet = null, disposed = false, wanted = null;
  const isVisible = name => !disposed && panelVisible && !doc.hidden && ((active === name && !locked) || opening === name);
  // Apps whose slow load was already said (once a page).
  const slowSaid = new Set();
  let clearIcons = new Set(), lastPhase = '', preferences = null, appearanceKey = '', appearanceEpoch = 0, toastTimer, animation, openTimer, unread = 0, unreadTimer, fresh = 0, freshTimer;
  let playback = api.status();

  mount.innerHTML = `
    <div class="stage">
      <div class="stage-bar" title="按住这里拖动手机，双击放回原处"><span>ST-iPhonie</span><div class="stage-actions"><button class="size-button" data-system="size" aria-label="换手机大小" hidden></button><button class="info" data-system="help" aria-label="手机界面说明">i</button><button class="close" data-system="close" aria-label="返回酒馆">${icon('close')}</button></div></div>
      <div class="device">
        <button class="power-key" data-system="power" aria-label="锁屏或唤醒"></button>
        <div class="screen" data-view="home">
          <div class="wallpaper"></div>
          <div class="statusbar"><time data-clock="small"></time><button class="status-icons" data-system="control" aria-label="打开控制中心，或向下拖动"><span class="net" data-net></span><span class="battery" data-battery aria-hidden="true"></span></button></div>
          <button class="pull-tab" data-system="control" aria-label="打开控制中心，也可以从屏幕顶端往下拉"></button><span class="safe-probe" aria-hidden="true"></span>
          <button class="island" data-system="island" aria-label="打开听取"><span class="island-avatar"></span><span class="island-title"></span><span class="island-wave" hidden>${wave}</span><span class="camera"></span></button>
          <div class="island-card" role="dialog" aria-label="正在播放" hidden><div class="ic-head"><span class="ic-avatar"></span><div><strong data-playing-speaker></strong><small data-playing-message></small></div><span class="island-wave ic-wave">${wave}</span></div><div class="ic-actions"><button data-system="toggle" aria-label="暂停或继续"></button><button data-system="stop" aria-label="停止播放">${icon('stop', true)}</button><button class="ic-open" data-app="listen">打开听取</button></div></div>
          <main class="home"><div class="today-veil" aria-hidden="true"></div>
            <button class="home-close" data-system="close" aria-label="返回酒馆">${icon('close')}</button>
            <div class="home-pages"></div>
            <div class="home-foot"><div class="dots" aria-hidden="true"></div>
            <nav class="phone-dock" aria-label="常用应用"></nav></div>
          </main>
          <section class="app-frame" hidden><div class="app-window"><header class="app-nav"><button class="nav-button" data-system="back" aria-label="返回">${icon('back')}<span class="nav-back-label" hidden></span></button><button class="nav-button" data-system="home" aria-label="返回桌面">${icon('home')}</button></header><div class="app-content"></div></div></section>
          <button class="home-indicator" data-system="home" aria-label="返回桌面"></button>
          <section class="lockscreen" role="dialog" aria-modal="true" aria-label="锁屏" hidden></section>
          <div class="toast" role="status" hidden></div>
        </div>
      </div>
    </div>`;
  const $ = s => mount.querySelector(s);
  const screen = $('.screen'), wallpaper = $('.wallpaper'), home = $('.home'), frame = $('.app-frame'), content = $('.app-content'), lockscreen = $('.lockscreen');
  const syncWallpaper = () => { if (wallpaper) wallpaper.hidden = !!(home.hidden && !locked); };
  const hideFastScroll = installFastScroll(win, screen, signal);

  /** A short note out of the island (it grows out of it and goes back in). Errors stay longer (20 s), can be closed
   *  with ×, and can be selected to copy. */
  // toastTap: what tapping the note does (a message came in: its chat opens), or null.
  let toastMove = null, toastTap = null;
  function hideToast() {
    const el = $('.toast');
    win.clearTimeout(toastTimer);
    toastTap = null;
    if (el.hidden) return;
    toastMove?.cancel();
    toastMove = grow(win, el, islandIn($('.island'), el), {back: true, radius: 16, duration: 240});
    if (!toastMove) { el.hidden = true; return; }
    const move = toastMove;
    move.finished.then(() => { if (toastMove !== move) return; el.hidden = true; move.cancel(); toastMove = null; }, () => {});
  }
  // A message from the JavaScript engine itself (a slip in the phone's code, never anything the player did): said in
  // words, with the engine's own line kept in the 日志 App, where a tap on the note goes (0.9.39).
  const INTERNAL = /^(?:[A-Z]\w*Error: )?(?:Cannot (?:read|set|access|convert|destructure|redefine|assign)|[\w.$[\]'"]+ is not (?:a function|defined|iterable|a constructor|an object)|(?:undefined|null) is not|Unexpected (?:token|end|identifier)|Maximum call stack|Failed to execute|Invalid (?:array length|regular expression)|Illegal invocation|Assignment to constant|The (?:provided|object))/;
  const internalLike = text => typeof text === 'string' && !/[㐀-鿿]/.test(text) && INTERNAL.test(text.trim());
  const INTERNAL_NOTE = '小手机这里出了点问题，原话记在「日志」App 里了，点一下去看';
  function notify(text, {error = false, tap = null, logged = false} = {}) {
    if (disposed) return;
    if (internalLike(text)) {
      if (!logged) api.reportDiagnostic?.('小手机界面', {message: text});
      text = INTERNAL_NOTE; tap = () => open('logs'); error = true;
    }
    if (error) api.noteError?.(text || '操作未完成');
    const el = $('.toast');
    el.innerHTML = `<span class="toast-text">${esc(text || '操作未完成')}</span>${error ? `<button type="button" class="toast-close" data-toast-close aria-label="关闭提示">${icon('close')}</button>` : ''}`;
    el.classList.toggle('error', error);
    toastTap = typeof tap === 'function' ? tap : null;
    el.classList.toggle('tappable', !!toastTap);
    el.setAttribute('role', error ? 'alert' : 'status');
    const fresh = el.hidden || !!toastMove;
    toastMove?.cancel(); toastMove = null;
    el.hidden = false;
    if (fresh) {
      const island = $('.island');
      toastMove = grow(win, el, islandIn(island, el), {radius: 16, duration: 380, easing: 'bounce', fade: 1});
      const move = toastMove;
      move?.finished.then(() => { if (toastMove === move) toastMove = null; }, () => {});
      nudge(win, island, [{scale: '1'}, {scale: '1.07 1.12'}, {scale: '1'}], {duration: 360, easing: 'soft'});
    }
    win.clearTimeout(toastTimer);
    toastTimer = win.setTimeout(hideToast, error ? 20000 : 4500);
  }
  // Local storage gone: once in a while is enough, everything that reads it would say the same.
  let lostAt = 0;
  const fail = error => {
    api.reportDiagnostic?.('小手机界面', error);
    if (error?.code === 'STORAGE_LOST') { const now = Date.now(); if (now - lostAt < 20000) return; lostAt = now; }
    notify(error?.message, {error: true, logged: true});
  };
  /** Something brought up to date behind what the user is doing: its failing goes in the log, not over what they just did (a 画风 that saved fine). */
  const quietly = fn => { try { const result = fn(); result?.catch?.(error => api.reportDiagnostic?.('小手机界面', error)); } catch (error) { api.reportDiagnostic?.('小手机界面', error); } };
  function run(fn) {
    try {
      const result = fn();
      result?.catch?.(fail);
      return result;
    } catch (error) { fail(error); }
  }
  bindNativeSelects(win.document);
  mount.addEventListener('click', e => {
    if (e.target.closest('[data-toast-close]')) { hideToast(); return; }
    if (toastTap && e.target.closest('.toast')) { const go = toastTap; hideToast(); run(go); }
  }, {signal});
  function syncInert() {
    inert.set(home, !!active || locked || !!sheet);
    inert.set(frame, !active || locked || !!sheet);
    for (const s of ['.statusbar', '.pull-tab', '.island', '.home-indicator']) inert.set($(s), locked || !!sheet);
    inert.set(lockscreen, !locked || !!sheet);
    syncStill();
  }
  // The wallpaper stands still under a sheet and while 今天 is in (phone.css). Marked on the screen rather than found
  // with .screen:has(…), which made the browser restyle the whole screen on every element added or taken out inside.
  function syncStill() {
    screen.toggleAttribute('data-under-sheet', !!sheet);
    screen.toggleAttribute('data-today-in', home.hasAttribute('data-today-in'));
  }

  // ---------- Sheets ----------
  /** Every sheet open, the one on top first. */
  function closeSheets() { while (sheet) sheet.close(null); }
  /**
   * add: a 「＋」 in the title bar (its label), for a list that grows there; listened for as a click on [data-sheet-add].
   * over: this sheet goes on top of the one open, which is there again when this one closes. Any other sheet takes the
   * place of the one on top.
   */
  function dialog(title, html, {top = false, add = '', over = false} = {}) {
    hideFastScroll();
    const under = (over ? sheet : sheet?.under) || null;
    if (!over) sheet?.close(null);
    const focus = doc.activeElement, overlay = doc.createElement('div');
    overlay.className = 'overlay' + (top ? ' top' : '');
    if (under) inert.set(under.overlay, true);
    if (over) overlay.dataset.over = '';
    overlay.innerHTML = `<section class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}"><header class="sheet-header"><h2>${esc(title)}</h2>${add ? `<button type="button" class="sheet-add" data-sheet-add aria-label="${esc(add)}">${icon('add')}</button>` : ''}<button class="nav-button" data-sheet-close aria-label="关闭">${icon('close')}</button></header><div class="sheet-body">${html}</div></section>`;
    screen.append(overlay);
    let live = true;
    const callbacks = [];
    const result = {
      overlay, under,
      body: overlay.querySelector('.sheet-body'),
      get live() { return live; },
      onClose(fn) { callbacks.push(fn); },
      close(value = null, {from = 0} = {}) {
        if (!live) return;
        live = false;
        hideFastScroll();
        leave(overlay, from);
        if (sheet === result) sheet = under?.live ? under : null;
        if (under?.live && sheet === under) inert.set(under.overlay, false);
        syncInert();
        for (const callback of callbacks) callback(value);
        if (focus?.isConnected && !focus.closest('[inert]')) focus.focus({preventScroll: true});
      }
    };
    overlay.addEventListener('click', e => { if (e.target === overlay || e.target.closest('[data-sheet-close]')) result.close(null); });
    // An 「i」 inside a sheet opens its note right under the row (opening the 说明 sheet would close this one); again to fold it.
    overlay.addEventListener('click', e => {
      const info = e.target.closest('[data-help]');
      if (!info || !overlay.contains(info)) return;
      e.preventDefault();
      const row = info.closest('.setting-row, .field, .actions, .row-heading') || info.parentElement, next = row.nextElementSibling;
      if (next?.classList.contains('sheet-help')) { next.remove(); info.setAttribute('aria-expanded', 'false'); return; }
      const note = doc.createElement('p');
      note.className = 'help-copy sheet-help';
      note.textContent = info.dataset.help;
      row.after(note);
      info.setAttribute('aria-expanded', 'true');
    });
    overlay.addEventListener('keydown', e => {
      if (e.key !== 'Tab') return;
      const controls = [...overlay.querySelectorAll('button,input,select,textarea,a[href]')].filter(el => !el.disabled && !el.hidden);
      if (!controls.length) return;
      const first = controls[0], last = controls.at(-1);
      if (e.shiftKey && doc.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && doc.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    if (!top) dragToClose(overlay, result);
    sheet = result;
    syncInert();
    // A bottom sheet takes the focus itself (its × is hidden; focusing it would bring it back into view).
    const sheetEl = overlay.querySelector('.sheet');
    if (top) overlay.querySelector('button').focus({preventScroll: true}); else { sheetEl.tabIndex = -1; sheetEl.focus({preventScroll: true}); }
    return result;
  }
  /**
   * A sheet that closes slides down as its shade fades. It is out of the way at once: no clicks, and it is no longer
   * an .overlay (a new sheet, or a look for an open one, does not find it). from: where a drag let go of it.
   */
  function leave(overlay, from = 0) {
    const panel = overlay.querySelector('.sheet');
    const isBottom = overlay.className === 'overlay';
    const isTop = overlay.classList.contains('top') && !overlay.classList.contains('pulling');
    if (motion.matches || (!isBottom && !isTop) || typeof panel?.animate !== 'function') { overlay.remove(); return; }
    inert.set(overlay, true);
    overlay.classList.replace('overlay', 'overlay-out');
    const gone = () => { inert.set(overlay, false); overlay.remove(); }, h = panel.offsetHeight || 400;
    const dur = isTop ? 220 : 240;
    overlay.animate([{opacity: 1}, {opacity: 0}], {duration: dur, easing: 'ease-in', fill: 'forwards'});
    const targetY = isTop ? -Math.min(72, Math.max(40, h * .18)) : Math.max(from + 40, h + 24);
    panel.animate([{transform: `translateY(${from}px)`, opacity: 1}, {transform: `translateY(${targetY}px)`, opacity: isTop ? 0 : 1}], {duration: dur, easing: 'cubic-bezier(.45,0,.8,.55)', fill: 'forwards'}).finished.then(gone, gone);
    win.setTimeout(gone, 500);
  }
  /**
   * A sheet pulled down by its top (the grabber and the title) follows the finger, its shade lightening; let go far or
   * fast enough it closes, otherwise it springs back. Pushed up it hardly moves.
   */
  function dragToClose(overlay, d) {
    const panel = overlay.querySelector('.sheet'), head = overlay.querySelector('.sheet-header');
    let g = null, frame = 0, shade;
    const paint = () => {
      frame = 0;
      if (!g?.on || !d.live) return;
      panel.style.transform = `translateY(${g.dy}px)`;
      shade.style.opacity = String(1 - Math.min(1, Math.max(0, g.dy) / g.h));
    };
    panel.addEventListener('pointerdown', e => {
      if (g || e.button > 0 || overlay.className !== 'overlay' || (e.target !== panel && !head.contains(e.target)) || e.target.closest('button,input,select,textarea,a')) return;
      g = {id: e.pointerId, y: e.clientY, dy: 0, v: 0, lastY: e.clientY, lastTime: e.timeStamp, on: false};
      try { panel.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
    });
    panel.addEventListener('pointermove', e => {
      if (!g || e.pointerId !== g.id) return;
      const dy = e.clientY - g.y;
      if (!g.on) {
        if (dy < 6) return;
        g.on = true;
        g.h = panel.offsetHeight || 400;
        // Continue from the displayed position when caught during a spring or entrance.
        const transform = win.getComputedStyle(panel).transform;
        g.base = transform === 'none' || !win.DOMMatrixReadOnly ? 0 : new win.DOMMatrixReadOnly(transform).m42;
        if (!shade) {
          shade = doc.createElement('div');
          shade.className = 'sheet-drag-shade';
          shade.style.backgroundColor = win.getComputedStyle(overlay).backgroundColor;
          overlay.style.backgroundColor = 'transparent';
          overlay.prepend(shade);
        }
        shade.style.transition = panel.style.transition = 'none';
        panel.style.animation = 'none';
      }
      g.dy = Math.max(0, dy + g.base);
      if (e.timeStamp > g.lastTime) {
        g.v = (e.clientY - g.lastY) / (e.timeStamp - g.lastTime);
        g.lastY = e.clientY;
        g.lastTime = e.timeStamp;
      }
      if (!frame) frame = win.requestAnimationFrame(paint);
    });
    const end = e => {
      if (!g || e.pointerId !== g.id) return;
      if (frame) { win.cancelAnimationFrame(frame); paint(); }
      const was = g;
      g = null;
      if (!was.on || !d.live) return;
      const fresh = e.timeStamp - was.lastTime < 90;
      if (e.type === 'pointerup' && (was.dy > was.h * .28 || (fresh && was.v > .55 && was.dy > 20))) {
        d.close(null, {from: was.dy});
        return;
      }
      panel.style.transition = motion.matches ? 'none' : 'transform .26s cubic-bezier(.2,1.08,.3,1)';
      shade.style.transition = motion.matches ? 'none' : 'opacity .22s ease-out';
      panel.style.transform = '';
      shade.style.opacity = '1';
    };
    for (const name of ['pointerup','pointercancel','lostpointercapture']) panel.addEventListener(name, end);
    d.onClose(() => { g = null; if (frame) win.cancelAnimationFrame(frame); });
  }
  function confirm(title, text = '', options = {}) {
    return new Promise(resolve => {
      const d = dialog(title, `<p class="help-copy" data-keep-hint>${esc(text)}</p><div class="actions"><button type="button" class="secondary" data-action="cancel">取消</button><button type="button" class="primary" data-action="confirm">确认</button></div>`, options);
      d.onClose(value => resolve(value === true));
      d.body.addEventListener('click', e => {
        const action = e.target.closest('button')?.dataset.action;
        if (action === 'confirm') d.close(true);
        if (action === 'cancel') d.close(false);
      });
    });
  }
  const help = text => dialog('说明', `<p class="help-copy" data-keep-hint>${esc(text)}</p>`);

  // The roles, read once per piece of work and then let go (a microtask), so the next read sees any change: engineOf
  // is asked for every message, contact and post drawn, and each read of the settings copies all of them.
  let roleCache = null;
  const roleList = () => {
    if (!roleCache) { roleCache = api.rolesHere?.() || api.getState().routes; (win.queueMicrotask || queueMicrotask)(() => { roleCache = null; }); }
    return roleCache;
  };
  const routeFor = name => findRoute(roleList(), name);
  const engineOf = name => { const r = routeFor(name); return r?.voice ? r.engine : 'none'; };
  const ctx = {api, doc, win, notify, dialog, confirm, help, lock, open, routeFor, engineOf, previewSide: side => previewSide(side), openPendingRole: name => openPendingRole(name), visible: isVisible,
    editEngine: id => withView('engines', v => v.edit?.(id)), showSongDraft: id => { open('music'); withView('music', v => v.showDraft?.(id)); }, showPresetKind: kind => withView('presets', v => v.showKind?.(kind)), openDraw: request => { open('draw'); withView('draw', v => v.load?.(request)); },
    paintBase: (picture, done) => {
      open('paint');
      withView('paint', v => run(() => v.paintBase(picture, async blob => { open('draw'); if (blob) await done(blob); })));
    },
    // 0.9.35: a chat (from what another app sent there), a forum post (from a card in a chat).
    openThread: id => { open('chat'); withView('chat', v => v.openThread?.(id)); }, openBrowser: (url, title) => { open('browser'); withView('browser', v => v.openUrl?.(url, title)); }, openForumPost: id => { open('forum'); withView('forum', v => v.openPost?.(id)); }, openBook: id => { open('picbook'); withView('picbook', v => v.openBook?.(id)); }, makeBookFromTheater: id => { open('picbook'); withView('picbook', v => v.makeFromTheater?.(id)); }, momentsSeen: () => { if (fresh) { fresh = 0; renderHome(); } }};
  installMotion(win, mount, signal);
  // On a computer the phone is a floating window: its top bar moves it.
  const stageBar = $('.stage-bar'), sizeButton = $('[data-system=size]');
  function ensureLandscapeStyle() {
    if (!doc.head || doc.head.querySelector('link[rel="stylesheet"][href="phone-landscape.css"]')) return;
    const link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'phone-landscape.css';
    const anchor = doc.head.querySelector('link[rel="stylesheet"][href="aura.css"]');
    if (anchor) anchor.before(link); else doc.head.append(link);
  }
  function floatingBar() {
    let float = false;
    try { float = !!api.panelFloating?.(); } catch { /* outside the tavern */ }
    if (!float && win.innerWidth > win.innerHeight && win.innerHeight > 0 && win.innerHeight <= 540) {
      ensureLandscapeStyle();
    }
    if (stageBar.hasAttribute('data-draggable') === float && doc.documentElement.hasAttribute('data-floating') === float) return;
    stageBar.toggleAttribute('data-draggable', float);
    doc.documentElement.toggleAttribute('data-floating', float);
    sizeButton.toggleAttribute('hidden', !float);
    if (float) {
      const size = api.panelSizeName?.() || '中';
      if (sizeButton.textContent !== size) sizeButton.textContent = size;
    }
  }
  win.addEventListener('resize', floatingBar, {signal});
  stageBar.addEventListener('pointerdown', e => {
    if (e.button || e.target.closest('button') || !stageBar.hasAttribute('data-draggable')) return;
    e.preventDefault();
    stageBar.setPointerCapture?.(e.pointerId);
    stageBar.dataset.dragging = '';
    api.panelDrag?.('start', e.screenX, e.screenY);
  }, {signal});
  stageBar.addEventListener('pointermove', e => { if ('dragging' in stageBar.dataset) api.panelDrag?.('move', e.screenX, e.screenY); }, {signal});
  for (const type of ['pointerup', 'pointercancel']) stageBar.addEventListener(type, () => { if (!('dragging' in stageBar.dataset)) return; delete stageBar.dataset.dragging; api.panelDrag?.('end'); }, {signal});
  stageBar.addEventListener('dblclick', e => { if (!e.target.closest('button')) api.panelDrag?.('reset'); }, {signal});
  // 来电: one layer over everything, drawn from what the tavern side reports.
  const calls = callScreen(ctx, screen);
  // Opening the phone shows a call still going on; one that already ended (the host keeps it) is not shown again.
  const callState = () => { try { const c = api.callStatus?.() || null; calls.update(c?.state === 'ended' ? null : c); } catch { /* not in the tavern */ } };

  // ---------- Navigation ----------
  // An app grows out of what opened it (its icon, the island) and shrinks back into it, or into its icon, on the way
  // home, as on an iPhone (ui/carry.js launch); the home screen zooms past behind it. Turning round halfway (home
  // while it opens, or the icon again while it closes) carries on from where the window is. Without motion it just shows.
  let carrying = [], openedFrom = null, launching = null, returnStack = [];
  function syncReturnCue() {
    const btnEl = $('.app-nav [data-system=back]'), labelEl = btnEl?.querySelector('.nav-back-label');
    if (!btnEl || !labelEl) return;
    const top = returnStack.at(-1);
    const show = Boolean(top && active && active !== top.app);
    btnEl.classList.toggle('has-return', show);
    labelEl.hidden = !show;
    labelEl.textContent = show ? `返回${top.label || APPS[top.app]?.name || '上页'}` : '';
    btnEl.setAttribute('aria-label', show ? `返回${top.label || APPS[top.app]?.name || '上页'}` : '返回');
  }
  function stopCarry() { const o = launching ? {at: launching.openness(), speed: launching.speed()} : null; for (const a of carrying) a?.cancel(); carrying = []; launching = null; delete screen.dataset.carrying; return o; }
  const iconOf = name => home.querySelector(`.app-icon[data-app="${name}"] .icon-tile`);
  const pendingViewCallbacks = new Map();
  let openToken = 0, loadingMark = null, cancelSlowNote = null;
  function cancelWanted({keepCallbacks = false} = {}) {
    if (wanted && !keepCallbacks) pendingViewCallbacks.delete(wanted);
    wanted = null;
    openToken++;
    cancelSlowNote?.(); cancelSlowNote = null;
    loadingMark?.removeAttribute?.('data-loading');
    loadingMark = null;
  }
  function open(name, roleId, from = null, opts = null) {
    if (!LOADERS[name]) return;
    if (wanted && wanted !== name) cancelWanted();
    const styleWait = ensureAppStyle(doc, name, win, {retry: !opts?._reopen});
    if (!FACTORIES[name] || styleWait) {
      // Its module or stylesheet has not come yet (a tap in the first moment after the phone opened, or a tavern that answers slowly):
      // wait for JS and CSS in parallel, then open the app, unless another was asked for meanwhile. The icon breathes until then; past a few
      // seconds the phone says why (a tavern held back by a phone's power saving answers every file slowly).
      cancelWanted({keepCallbacks: true});
      const myToken = openToken;
      wanted = name;
      const mark = from || iconOf(name);
      loadingMark = mark || null;
      mark?.setAttribute?.('data-loading', '');
      const said = slowSaid.has(name) ? () => {} : waitNote(win, SLOW_APP_MS, () => myToken === openToken && wanted === name && !FACTORIES[name] && !disposed, () => {
        slowSaid.add(name);
        notify(`「${APPS[name]?.name || name}」还在下载：酒馆这会儿回得很慢（手机开了省电模式、酒馆在后台被限制时常见）。下载好了会自己打开。`);
      });
      cancelSlowNote = said;
      const pending = [];
      if (!FACTORIES[name]) pending.push(loadApp(name));
      if (styleWait) pending.push(styleWait);
      Promise.all(pending).then(() => {
        said();
        if (cancelSlowNote === said) cancelSlowNote = null;
        mark?.removeAttribute?.('data-loading');
        if (loadingMark === mark) loadingMark = null;
        if (myToken !== openToken || wanted !== name || disposed) return;
        wanted = null;
        open(name, roleId, from, {...(opts || {}), _reopen: true});
      }, error => {
        said();
        if (cancelSlowNote === said) cancelSlowNote = null;
        mark?.removeAttribute?.('data-loading');
        if (loadingMark === mark) loadingMark = null;
        pendingViewCallbacks.delete(name);
        if (myToken !== openToken || wanted !== name || disposed) return;
        wanted = null;
        notify('这个 App 没有打开：' + (error?.message || '加载失败'), {error: true});
      });
      return;
    }
    cancelWanted({keepCallbacks: true});
    if (opts?.returnTo?.app) {
      const top = returnStack.at(-1);
      if (!top || top.app !== opts.returnTo.app || top.roleId !== opts.returnTo.roleId) {
        returnStack.push({app: opts.returnTo.app, roleId: opts.returnTo.roleId, label: opts.returnTo.label || APPS[opts.returnTo.app]?.name || ''});
      }
    } else if (!opts?.keepStack) {
      returnStack = [];
    }
    // Build before leaving the current app: a failed factory must not strand navigation half-open.
    let v = views.get(name);
    const created = !v;
    if (!v) {
      opening = name;
      try { v = FACTORIES[name](ctx); content.append(v.root); views.set(name, v); }
      catch (error) { pendingViewCallbacks.delete(name); fail(error); return; }
      finally { opening = null; }
    }
    hideFastScroll();
    closeSheets();
    if (sidePreview) previewSide(null);
    unlock(true);
    const source = from || (!active && !home.hidden ? iconOf(name) : null);
    const was = stopCarry();
    if (active && active !== name) views.get(active)?.leave?.();
    active = name;
    for (const [id, view] of views) view.root.hidden = id !== name;
    frame.hidden = false;
    screen.dataset.view = 'app';
    openedFrom = source;
    const grown = source && !home.hidden ? launch(win, screen, frame, source, {home, ...(was || {})}) : null;
    if (grown) {
      screen.dataset.carrying = '';
      carrying = [grown]; launching = grown;
      grown.finished.then(ok => { if (!ok || launching !== grown) return; if (active === name) { home.hidden = true; syncWallpaper(); } grown.cancel(); delete screen.dataset.carrying; carrying = []; launching = null; });
    } else {
      // Not out of an icon: the page rises in.
      home.hidden = true;
      syncWallpaper();
      screen.dataset.opening = 'true';
      win.clearTimeout(openTimer);
      openTimer = win.setTimeout(() => delete screen.dataset.opening, 600);
    }
    syncInert();
    syncReturnCue();
    $('.app-nav [data-system=back]').focus({preventScroll: true});
    if (!created) run(() => v.refresh());
    const queued = pendingViewCallbacks.get(name);
    if (queued?.length) {
      pendingViewCallbacks.delete(name);
      for (const fn of queued) if (!disposed) fn(v);
    }
    if (roleId && v.edit) v.edit(roleId);
    if (isVisible(name)) v.onPlayback?.(playback);
  }
  function showHome(immediate = false) {
    cancelWanted();
    returnStack = [];
    syncReturnCue();
    hideFastScroll();
    closeSheets();
    if (sidePreview) previewSide(null);
    if (locked) return;
    const leaving = active, was = stopCarry();
    if (leaving) views.get(leaving)?.leave?.();
    active = null;
    home.hidden = false;
    syncWallpaper();
    if (todayDirty) { todayDirty = false; todayLater(); }
    screen.dataset.view = 'home';
    placeHome();
    syncInert();
    if (immediate) { frame.hidden = true; today?.leave(); const pagesEl = $('.home-pages'); pagesEl.scrollLeft = pagesEl.clientWidth; homeIn(); return; }
    if (!leaving) { frame.hidden = true; today?.leave(); const pagesEl = $('.home-pages'); pagesEl.scrollTo({left: pagesEl.clientWidth, behavior: moving(win) ? 'smooth' : 'auto'}); return; }
    // Back into what it came out of, or its own icon on the page showing; else it sinks away in the middle.
    const target = [openedFrom, iconOf(leaving)].find(el => el?.isConnected && visible(within(el, frame)));
    const shrink = target ? launch(win, screen, frame, target, {back: true, home, ...(was || {})}) : null;
    if (shrink) {
      screen.dataset.carrying = '';
      carrying = [shrink]; launching = shrink;
      shrink.finished.then(ok => { if (!ok || launching !== shrink) return; if (!active) frame.hidden = true; shrink.cancel(); delete screen.dataset.carrying; carrying = []; launching = null; });
      return;
    }
    // No icon to go back into: it sinks away in the middle.
    const sink = nudge(win, frame, [{transform: 'scale(1)', opacity: 1}, {transform: 'scale(.9)', opacity: 0}], {duration: 240, easing: 'out', fill: 'forwards'});
    if (!sink) { frame.hidden = true; homeIn(); return; }
    screen.dataset.carrying = '';
    const back = nudge(win, home, [{transform: 'scale(1.06)', opacity: 0}, {transform: 'scale(1)', opacity: 1}], {duration: 340, easing: 'out'});
    carrying = [sink, back];
    sink.finished.then(() => { if (carrying[0] !== sink) return; if (!active) frame.hidden = true; sink.cancel(); delete screen.dataset.carrying; carrying = []; }, () => {});
  }
  /** The first app page shows first, the first time the home screen can be seen (not while an app hides it); 今天 is a swipe to the right. */
  let placed = false;
  function placeHome() { const el = $('.home-pages'); if (placed || !today || home.hidden || !el.clientWidth) return; el.scrollLeft = el.clientWidth; placed = true; }
  // The dots and the dock float over the bottom of the pages: the app pages keep their height clear.
  const foot = $('.home-foot'), footRoom = () => { if (foot.offsetHeight) home.style.setProperty('--home-foot', foot.offsetHeight + 'px'); };
  if (win.ResizeObserver) { const watch = new win.ResizeObserver(footRoom); watch.observe(foot); signal.addEventListener('abort', () => watch.disconnect()); }
  // The phone may open hidden (a closed panel): placed when it first has a size.
  if (win.ResizeObserver) { const watch = new win.ResizeObserver(() => { placeHome(); if (placed) watch.disconnect(); }); watch.observe($('.home-pages')); signal.addEventListener('abort', () => watch.disconnect()); }
  /** The app page showing (0: the first), 今天 not counted; -1 on 今天. */
  function pageNow() { const el = $('.home-pages'); return Math.round(el.scrollLeft / (el.clientWidth || 1)) - (today ? 1 : 0); }
  let todayTimer = 0, todayDirty = false;
  function todayLater() {
    if (home.hidden) { todayDirty = true; win.clearTimeout(todayTimer); todayTimer = 0; return; }
    todayDirty = false;
    win.clearTimeout(todayTimer);
    todayTimer = win.setTimeout(() => run(() => today?.refresh()), 300);
  }
  // Icons and widgets come in one after another when the home screen appears (not when a badge redraws it).
  let homeTimer = 0;
  function homeIn() {
    win.clearTimeout(homeTimer);
    delete screen.dataset.homeIn;
    const pages = [...doc.querySelectorAll('.home-page')], shown = pages[pageNow()];
    for (const page of pages) page.toggleAttribute('data-in', page === shown);
    void screen.offsetWidth;
    screen.dataset.homeIn = '';
    homeTimer = win.setTimeout(() => delete screen.dataset.homeIn, 800);
  }
  function back() {
    hideFastScroll();
    // The page an app draws next comes in from the left (ui/common.js).
    screen.dataset.navBack = String(Date.now());
    if (sheet) { if (!sheet.onBack?.()) sheet.close(null); return; }
    if (locked) { unlock(); return; }
    if (active && views.get(active)?.back?.()) return;
    if (returnStack.length) {
      const prev = returnStack.pop();
      open(prev.app, prev.roleId, null, {keepStack: true});
      return;
    }
    showHome();
  }
  function lock() {
    cancelPreload();
    cancelWanted();
    hideFastScroll();
    closeSheets();
    if (active) views.get(active)?.leave?.();
    locked = true;
    syncWallpaper();
    renderLock();
    lockscreen.hidden = false;
    syncInert();
    lockscreen.querySelector('[data-system=unlock]').focus({preventScroll: true});
  }
  function unlock(silent = false) {
    if (!locked) return;
    locked = false;
    lockscreen.hidden = true;
    syncWallpaper();
    syncInert();
    if (silent) return;
    if (!active) homeIn();
    if (active && panelVisible && !doc.hidden) run(() => views.get(active)?.resume?.());
    if (active) $('.app-nav [data-system=back]').focus({preventScroll: true});
    else home.querySelector('.app-icon')?.focus({preventScroll: true});
    schedulePreload(600);
  }
  function openPendingRole(name) {
    const route = routeFor(name);
    if (route) { open('roles', route.id); return; }
    open('roles');
    withView('roles', v => v.create?.(name));
  }
  /** Runs fn with an app's view: at once when its view exists, else as soon as open(name) finishes creating it. */
  function withView(name, fn) {
    const existing = views.get(name);
    if (existing) { fn(existing); return; }
    let queue = pendingViewCallbacks.get(name);
    if (!queue) { queue = []; pendingViewCallbacks.set(name, queue); }
    queue.push(fn);
  }
  /** Warm only the dock apps' JS modules in idle moments once the phone is up and visible — never initiates new
   *  background fetches while the panel is closed, document is hidden, or screen is locked. */
  const PRELOAD_ORDER = [...new Set(HOME.dock)].filter(n => LOADERS[n]);
  let readyDone = false, preloadTimer = 0, preloadIdle = 0, preloadIdleKind = '', preloadScheduled = false, preloadDone = false, preloadIndex = 0;
  const canPreload = () => readyDone && !disposed && !preloadDone && panelVisible && !doc.hidden && !locked;
  function cancelPreload() {
    if (preloadTimer) { win.clearTimeout(preloadTimer); preloadTimer = 0; }
    if (preloadIdle) {
      if (preloadIdleKind === 'idle') win.cancelIdleCallback?.(preloadIdle);
      else win.clearTimeout(preloadIdle);
      preloadIdle = 0; preloadIdleKind = '';
    }
    preloadScheduled = false;
  }
  function queuePreloadStep() {
    if (!canPreload()) { preloadScheduled = false; return; }
    preloadScheduled = true;
    const step = () => {
      preloadIdle = 0; preloadIdleKind = ''; preloadScheduled = false;
      if (!canPreload()) return;
      // An app the user is waiting for goes first: yield to the user-initiated open instead of competing on bandwidth.
      if (wanted && LOADERS[wanted] && !FACTORIES[wanted]) {
        ensureAppStyle(doc, wanted, win);
        loadApp(wanted).catch(() => {}).finally(() => { if (canPreload()) schedulePreload(250); });
        return;
      }
      const hasStyle = name => {
        const entry = APP_STYLES[name];
        if (!entry || !doc?.head) return true;
        const sheets = Array.isArray(entry[0]) ? entry : [entry];
        return sheets.every(([href]) => !!doc.head.querySelector(`link[rel="stylesheet"][href="${href}"]`));
      };
      while (preloadIndex < PRELOAD_ORDER.length && FACTORIES[PRELOAD_ORDER[preloadIndex]] && hasStyle(PRELOAD_ORDER[preloadIndex])) preloadIndex++;
      if (preloadIndex >= PRELOAD_ORDER.length) { preloadDone = true; return; }
      const nextApp = PRELOAD_ORDER[preloadIndex++];
      ensureAppStyle(doc, nextApp, win);
      loadApp(nextApp).catch(() => {}).finally(() => { if (canPreload()) schedulePreload(0); });
    };
    if (win.requestIdleCallback) {
      preloadIdleKind = 'idle';
      preloadIdle = win.requestIdleCallback(step, {timeout: 3000});
    } else {
      preloadIdleKind = 'timeout';
      preloadIdle = win.setTimeout(step, 250);
    }
  }
  function schedulePreload(delay = 0) {
    if (!canPreload() || preloadScheduled) return;
    if (delay > 0) {
      preloadScheduled = true;
      preloadTimer = win.setTimeout(() => {
        preloadTimer = 0; preloadScheduled = false;
        if (canPreload()) queuePreloadStep();
      }, delay);
      return;
    }
    queuePreloadStep();
  }

  // ---------- Clock and theme ----------
  let lastClock = '';
  const TIME_FMT = new Intl.DateTimeFormat('zh-CN', {hour: '2-digit', minute: '2-digit', hour12: false});
  const DATE_FMT = new Intl.DateTimeFormat('zh-CN', {month: 'long', day: 'numeric', weekday: 'long'});
  function clock(force = false) {
    if (!force && (!panelVisible || doc.hidden)) return;
    const now = new Date();
    const time = TIME_FMT.format(now);
    const date = DATE_FMT.format(now);
    for (const el of mount.querySelectorAll('[data-clock]')) el.textContent = el.dataset.clock === 'date' ? date : time;
    // The 今天 clock and calendar move on with the minute.
    if (time !== lastClock) { lastClock = time; today?.paint(['clock', 'calendar']); }
  }
  const isDark = () => doc.documentElement.dataset.theme === 'dark';
  const customTheme = phone => phone?.customTheme || deriveTheme(DEFAULT_THEME_SOURCE);
  // sidePreview: the side of a 自定义主题 being edited, shown whatever the 日夜 setting says, until the editing is over.
  let sidePreview = null;
  function applyThemeMode() {
    const mode = preferences?.theme || api.getState().theme;
    doc.documentElement.dataset.theme = sidePreview || (mode === 'system' ? (media.matches ? 'dark' : 'light') : mode);
    doc.documentElement.dataset.skin = preferences?.skin || 'sky';
    paintTheme(doc, preferences?.skin === 'custom' ? customTheme(preferences) : null);
  }
  function previewSide(side) { sidePreview = side; applyThemeMode(); if (preferences) run(() => appearance(preferences)); }
  /** The hue of 单色 icons, or null for grey: 'theme' goes with the colours in use. */
  function monoHue(phone) {
    if (phone.monoHue === 'theme') return wheelHue(phone.skin === 'custom' ? customTheme(phone).day['accent-btn'] : (skins[phone.skin] || skins.sky).preview[2]);
    return typeof phone.monoHue === 'number' ? phone.monoHue : null;
  }
  /** Whether a picture has see-through parts: such an icon shows whole, a photo fills its square. */
  async function seeThrough(blob) {
    try {
      const bitmap = await win.createImageBitmap(blob), size = 32, canvas = doc.createElement('canvas');
      canvas.width = canvas.height = size;
      const g = canvas.getContext('2d');
      g.drawImage(bitmap, 0, 0, size, size);
      bitmap.close?.();
      const data = g.getImageData(0, 0, size, size).data;
      let clear = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i] < 200) clear++;
      return clear >= size * size * .03;
    } catch { return false; }
  }
  function theme() {
    applyThemeMode();
    if (preferences) run(() => appearance(preferences));
  }

  // ---------- Home screen ----------
  const lookIcon = (look, app) => `look:${look}:${app}`;
  function appIcon(id) {
    if (id === SLOT) return `<button class="app-icon slot" data-slot aria-label="预留位置"><span class="icon-tile">${icon('add')}</span><span class="app-label">预留</span></button>`;
    const meta = APPS[id], custom = preferences?.icons?.[id], [t1, t2, tac] = meta.colors;
    const picture = custom?.kind === 'photo' ? custom.photoId : custom?.kind === 'look' ? lookIcon(custom.id, id) : '', image = picture ? assets.get(picture) : null;
    const art = image ? `<img src="${esc(image)}" alt=""${clearIcons.has(picture) ? ' class="see-through"' : ''}>` : glyph(custom?.kind === 'glyph' && custom.key !== 'default' ? custom.key : id);
    // The chat icon: unread messages as a number; new 动态 alone as a dot.
    const count = id === 'chat' ? unread : 0, dot = id === 'chat' && !unread && fresh;
    const badge = count ? `<span class="badge app-badge">${count > 99 ? '99+' : count}</span>` : dot ? '<span class="badge app-badge dot"></span>' : '';
    return `<button class="app-icon" data-app="${id}" aria-label="${esc(meta.name)}${count ? `，${count} 条未读` : dot ? '，有新动态' : ''}"><span class="icon-tile${image ? ' photo-tile' : ''}" style="--t1:${t1};--t2:${t2};--tac:${tac}">${art}</span>${badge}<span class="app-label">${esc(meta.name)}</span></button>`;
  }
  function renderHome() {
    const shown = HOME.pages.map(ids => ids.filter(id => id !== SLOT)).filter((ids, index) => index === 0 || ids.length);
    const pages = shown.map((ids, index) => `<div class="home-page">${index === 0
      ? `<div class="clock-block"><p class="home-date" data-clock="date"></p><p class="home-clock" data-clock="large"></p></div><div class="widgets"><button class="widget live-wave" data-system="island" data-widget="playing"></button><div class="widget" data-widget="cast"></div></div>`
      : ''}<div class="apps-grid">${ids.map(appIcon).join('')}</div></div>`).join('');
    // 今天 (ui/today.js) stays first and is not drawn again; the app pages after it are.
    const pagesEl = $('.home-pages'), made = doc.createElement('template'), coming = [...pagesEl.querySelectorAll('.home-page')].findIndex(p => p.hasAttribute('data-in'));
    made.innerHTML = pages;
    if (coming >= 0) made.content.children[coming]?.toggleAttribute('data-in', true);
    pagesEl.replaceChildren(...(today ? [today.root] : []), ...made.content.children);
    placeHome();
    $('.dots').innerHTML = shown.length > 1 ? shown.map((_, i) => `<i${i === pageNow() ? ' data-on' : ''}></i>`).join('') : '';
    today?.paint();
    $('.phone-dock').innerHTML = HOME.dock.map(appIcon).join('');
    clock();
    renderWidgets();
  }
  function renderWidgets(only = null) {
    const playing = (!only || only === 'playing') ? $('[data-widget=playing]') : null;
    const cast = (!only || only === 'cast') ? $('[data-widget=cast]') : null;
    if (playing) {
      const line = playback.line, speaker = playback.speaker, on = ACTIVE_PHASES.includes(playback.phase) && speaker;
      playing.dataset.engine = on ? engineOf(speaker) : 'none';
      playing.innerHTML = `<span class="widget-head"><span class="eyebrow">Now Playing</span>${wave}</span>${on
        ? `<span class="who">${avatar(speaker, engineOf(speaker), 30)}${plate(speaker)}</span><span class="widget-line">${esc(line?.translation ? '“' + line.translation + '”' : playback.message || '')}</span>`
        : '<span class="widget-line">还没有在播放</span><small>点聊天里的声波，或打开听取</small>'}`;
    }
    if (cast) {
      const routes = api.getState().routes.slice(0, 4);
      cast.innerHTML = `<span class="widget-head"><span class="eyebrow">Cast</span></span>${routes.length
        ? `<div class="cast">${routes.map(r => `<button data-open-role="${esc(r.id)}" aria-label="打开 ${esc(r.name)} 的配音">${avatar(r.name, r.voice ? r.engine : 'none', 28)}<span>${esc(r.name)}</span></button>`).join('')}</div>`
        : `<span class="widget-line">还没有角色</span><button class="chip-button" data-app="roles">新增角色</button>`}`;
    }
  }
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
    if (locked && !lockscreen.querySelector('[data-music-tile]')) { const html = musicTile('lock'); if (html) lockscreen.querySelector('.lock-bottom')?.insertAdjacentHTML('beforebegin', html); }
  }
  mount.addEventListener('click', e => {
    const b = e.target.closest('[data-music]');
    if (!b) return;
    e.stopPropagation();
    const go = {prev: api.musicPrev, toggle: api.musicToggle, next: api.musicNext}[b.dataset.music];
    if (go) run(() => go());
  }, {signal, capture: true});
  function renderLock() {
    const on = ACTIVE_PHASES.includes(playback.phase) && playback.speaker;
    lockscreen.innerHTML = `${icon('lock')}<p class="home-date" data-clock="date"></p><p class="home-clock" data-clock="large"></p>
      <div class="widget live-wave" data-engine="${on ? engineOf(playback.speaker) : 'none'}"><span class="widget-head"><span class="eyebrow">Now Playing</span>${wave}</span>${on ? `<span class="who">${avatar(playback.speaker, engineOf(playback.speaker), 30)}${plate(playback.speaker)}</span>` : ''}<span class="widget-line" data-playing-message>${esc(playback.line?.translation || playback.message || '点击台词开始')}</span></div>
      ${musicTile('lock')}
      <div class="lock-bottom"><button class="primary" data-system="unlock">点这里进入</button><button class="chip-button" data-system="unlock">跳过锁屏</button></div>`;
    clock();
  }

  async function appearance(phone) {
    preferences = phone;
    today?.setList(phone.widgets);
    applyThemeMode();
    const dark = isDark();
    const activeWall = (dark && phone.wallpaperNight) || phone.wallpaper || {kind: 'builtin', key: 'sky'};
    const key = JSON.stringify([phone.wallpaper, phone.wallpaperNight || null, phone.icons, phone.iconStyle, phone.monoHue, phone.skin, phone.skin === 'custom' || activeWall.key === 'custom' ? phone.customTheme : null, dark, phone.look?.at]);
    const ticket = ++appearanceEpoch;
    if (key === appearanceKey) return;
    // The wallpaper is the photo itself; an icon, a few dozen pixels wide, the photo's small picture (ui/thumbs.js).
    const iconIds = [...new Set(Object.values(phone.icons).filter(x => x?.kind === 'photo').map(x => x.photoId))];
    const [wall, ...pictures] = await Promise.all([activeWall.kind === 'photo' ? api.getPhoto(activeWall.photoId).then(r => r?.blob) : null, ...iconIds.map(id => thumbBlob(api, {id}))]);
    // A theme's pictures are small already, and come out of its file together.
    const lookIds = [...new Set([activeWall, ...Object.values(phone.icons)].filter(x => x?.kind === 'look').map(x => x.id))];
    const lookFiles = new Map(await Promise.all(lookIds.map(async id => [id, await api.lookFiles?.(id).catch(() => null)])));
    if (disposed || ticket !== appearanceEpoch) return;
    const clear = new Set((await Promise.all(iconIds.map(async (id, i) => pictures[i] && await seeThrough(pictures[i]) ? id : null))).filter(Boolean));
    // Decode first, then publish all URLs together. No shared resources change across an await.
    if (disposed || ticket !== appearanceEpoch) return;
    for (const url of [...assets.values(), wallURL]) if (url) win.URL.revokeObjectURL(url);
    assets.clear();
    clearIcons = clear;
    iconIds.forEach((id, i) => { if (pictures[i]) assets.set(id, win.URL.createObjectURL(pictures[i])); });
    for (const [app, one] of Object.entries(phone.icons)) {
      const file = one?.kind === 'look' ? lookFiles.get(one.id)?.icons[app] : null;
      if (!file?.blob) continue;
      assets.set(lookIcon(one.id, app), win.URL.createObjectURL(file.blob));
      if (file.clear) clearIcons.add(lookIcon(one.id, app));
    }
    if (disposed || ticket !== appearanceEpoch) return;
    const wallBlob = activeWall.kind === 'look'
      ? (dark && phone.wallpaperNight ? lookFiles.get(activeWall.id)?.wallpaperNight : lookFiles.get(activeWall.id)?.wallpaper)
      : wall;
    wallURL = wallBlob ? win.URL.createObjectURL(wallBlob) : '';
    const photo = wallURL || null;
    // A picture that is not there (its theme was deleted on another device): the theme's own wallpaper.
    const wallKey = activeWall.key || phone.skin;
    const look = wallKey === 'custom' ? customWallpaper(customTheme(phone), dark) : wallpaperLook(wallKey, dark);
    const vars = photo
      ? {'--wall': `linear-gradient(#0000001f,#0000001f),url("${photo}")`, '--wall-size': 'cover', '--wall-pos': 'center', '--wall-ink': '#fff', '--label-halo': '#000'}
      : {'--wall': look.background, '--wall-size': look.size || 'auto', '--wall-pos': look.pos || 'center', '--wall-ink': look.ink, '--clock-stroke': look.stroke, '--clock-shadow': look.shadow || look.stroke, '--label-halo': look.halo};
    for (const [name, value] of Object.entries(vars)) screen.style.setProperty(name, value);
    screen.dataset.clockStyle = photo ? 'shade' : look.clock;
    screen.dataset.iconStyle = phone.iconStyle;
    const hue = phone.iconStyle === 'mono' ? monoHue(phone) : null;
    if (hue === null) { delete screen.dataset.monoHue; screen.style.removeProperty('--mono-hue'); }
    else { screen.dataset.monoHue = ''; screen.style.setProperty('--mono-hue', String(hue)); }
    $('.wallpaper').innerHTML = (photo || look.clock === 'glow' ? '' : [['12%', '20%', 14], ['84%', '14%', 22], ['72%', '28%', 10], ['20%', '58%', 12]].map(([x, y, s]) => spark('spark').replace('<svg', `<svg style="left:${x};top:${y};width:${s}px;height:${s}px"`)).join('')) + (photo ? '' : motionLayer(look.motion));
    wallMotion();
    appearanceKey = key;
    renderHome();
  }

  /** 动态壁纸 on or off (settings); the CSS also stops it for reduced motion and while an app is open. */
  function wallMotion() { screen.dataset.wallMotion = api.getState().general.wallpaperMotion === false ? 'off' : 'on'; }

  // ---------- The island's mini player ----------
  // A tap on the island while something plays opens it into a small player (who, the line, pause, stop, 听取); a tap
  // anywhere else, or the playing ending, takes it back in.
  let cardMove = null;
  const card = () => $('.island-card');
  function openCard() {
    const el = card();
    if (!el.hidden && !cardMove) return;
    cardMove?.cancel(); cardMove = null;
    el.hidden = false;
    $('.island').dataset.open = '';
    cardMove = grow(win, el, islandIn($('.island'), el), {radius: 16, duration: 380, easing: 'bounce', fade: 1});
    const move = cardMove;
    move?.finished.then(() => { if (cardMove === move) cardMove = null; }, () => {});
    el.querySelector('[data-system=toggle]')?.focus({preventScroll: true});
  }
  function closeCard({now = false} = {}) {
    const el = card();
    if (el.hidden) return;
    cardMove?.cancel();
    cardMove = now ? null : grow(win, el, islandIn($('.island'), el), {back: true, radius: 16, duration: 240});
    const done = () => { el.hidden = true; delete $('.island').dataset.open; };
    if (!cardMove) { done(); return; }
    const move = cardMove;
    move.finished.then(() => { if (cardMove !== move) return; done(); move.cancel(); cardMove = null; }, () => {});
  }
  mount.addEventListener('pointerdown', e => { if (!card().hidden && !e.target.closest('.island-card,.island')) closeCard(); }, {signal, capture: true});

  // ---------- Playback ----------
  function animate() {
    win.cancelAnimationFrame(animation);
    win.cancelAnimationFrame(homeScrollRaf); homeScrollRaf = 0;
    armTouchMove(false);
    for (const bar of mount.querySelectorAll('.wave i,.visualizer i')) bar.style.removeProperty('transform');
    for (const el of mount.querySelectorAll('.portrait')) el.style.removeProperty('--level');
    if (disposed || !panelVisible || doc.hidden || motion.matches || playback.phase !== 'playing' || !api.getState().general.waveformEnabled) return;
    // The waves are looked up a few times a second, not on every frame: a lookup goes through the whole phone page.
    // Bars no longer playing when they are looked up again go back to rest.
    let before = 0, looked = -1e9, five = [], vizs = [], portraits = [];
    const draw = time => {
      if (time - before > 32) {
        const levels = api.levels();
        if (time - looked > 400) {
          const now = [...mount.querySelectorAll('.island-wave .wave i,.live-wave .wave i,[data-state=playing] .wave i')];
          for (const bar of five) if (!now.includes(bar)) bar.style.removeProperty('transform');
          five = now; vizs = [...mount.querySelectorAll('.visualizer')]; portraits = [...mount.querySelectorAll('.portrait')]; looked = time;
        }
        five.forEach((bar, i) => bar.style.transform = 'scaleY(' + (.2 + .8 * (levels[i % 5] || 0)) + ')');
        for (const viz of vizs) {
          const bars = viz.children, n = bars.length;
          for (let i = 0; i < n; i++) {
            const envelope = .35 + .65 * Math.sin(Math.PI * (i + .5) / n);
            bars[i].style.transform = 'scaleY(' + (.08 + .92 * envelope * (levels[Math.floor(i * 5 / n)] || 0)) + ')';
          }
        }
        const average = levels.reduce((a, b) => a + b, 0) / (levels.length || 1);
        for (const el of portraits) el.style.setProperty('--level', average.toFixed(3));
        before = time;
      }
      animation = win.requestAnimationFrame(draw);
    };
    animation = win.requestAnimationFrame(draw);
  }
  function paintPlayback(state) {
    playback = state;
    const on = ACTIVE_PHASES.includes(state.phase);
    const island = $('.island');
    island.toggleAttribute('data-active', on && !!state.speaker);
    island.dataset.engine = state.speaker ? engineOf(state.speaker) : 'none';
    $('.island-avatar').textContent = (state.speaker || '').slice(0, 1);
    $('.island-title').textContent = on ? (state.phase === 'waiting' ? '等待 ' + state.speaker : state.speaker || '听取') : '';
    $('.island-wave').hidden = !on || state.phase === 'waiting';
    const c = card();
    c.dataset.engine = island.dataset.engine;
    c.querySelector('.ic-avatar').innerHTML = on && state.speaker ? avatar(state.speaker, engineOf(state.speaker), 40) : '';
    if (!on || !state.speaker) closeCard();
    island.setAttribute('aria-label', on ? '查看 ' + state.speaker + ' 的播放状态' : '打开听取');
    renderWidgets('playing');
    today?.paint(['playing']);
    for (const el of mount.querySelectorAll('[data-playing-speaker]')) el.textContent = state.speaker || '等待播放';
    for (const el of mount.querySelectorAll('[data-playing-message]')) el.textContent = state.line?.translation || state.message || '点击台词开始';
    for (const el of mount.querySelectorAll('[data-system=toggle]')) {
      el.innerHTML = icon(state.phase === 'playing' ? 'pause' : 'play', true);
      el.disabled = !['playing', 'paused', 'generating'].includes(state.phase);
    }
    for (const [id, v] of views) {
      if (isVisible(id)) v.onPlayback?.(state);
      else v.onPlaybackHidden?.(state);
    }
    animate();
  }

  // ---------- Avatars ----------
  // Pictures for avatars: the user's choice (an album photo, or text), else the tavern's own avatar for that name
  // (character card, current persona). Loaded once and again when the choices or the tavern's avatars change.
  const avatarURLs = new Map();
  let avatarKey = '', avatarRun = 0, lastSyncAt = 0;
  async function refreshAvatars() {
    const run = ++avatarRun, chat = api.getState().chat || {}, chosen = chat.avatars || {};
    let tavern = {me: '', characters: {}};
    try { tavern = api.tavernAvatars?.() || tavern; } catch { /* outside the tavern */ }
    const map = {...tavern.characters, ...(tavern.me ? {me: tavern.me} : {})}, used = new Set();
    const textOnly = [], reservedIds = [];
    const photoAvatars = [];
    for (const [name, a] of Object.entries(chosen)) {
      if (a.kind === 'text') { delete map[name]; textOnly.push(name); continue; }
      if (a.kind === 'builtin') {
        const url = builtinAvatarUrl(a.avatarId);
        if (url) { map[name] = url; reservedIds.push(a.avatarId); }
        continue;
      }
      used.add(a.photoId);
      photoAvatars.push([name, a.photoId]);
    }
    const missingIds = [...new Set(photoAvatars.map(([, id]) => id).filter(id => !avatarURLs.has(id)))];
    if (missingIds.length && typeof api.photoThumbs === 'function') {
      const kept = await Promise.resolve().then(() => api.photoThumbs(missingIds)).catch(() => []) || [];
      if (run !== avatarRun || disposed) return;
      for (const row of kept) {
        if (row?.id && row?.blob && !avatarURLs.has(row.id)) avatarURLs.set(row.id, win.URL.createObjectURL(row.blob));
      }
    }
    for (const [name, photoId] of photoAvatars) {
      if (!avatarURLs.has(photoId)) {
        // an avatar is a few dozen pixels wide: the photo's small picture (ui/thumbs.js)
        const blob = await thumbBlob(api, {id: photoId});
        if (run !== avatarRun || disposed) return;
        avatarURLs.set(photoId, blob ? win.URL.createObjectURL(blob) : '');
      }
      if (avatarURLs.get(photoId)) map[name] = avatarURLs.get(photoId);
    }
    for (const [id, url] of avatarURLs) if (!used.has(id)) { if (url) win.URL.revokeObjectURL(url); avatarURLs.delete(id); }
    // A role with a key of its own (another card has someone of that name) shows its own choice, not the other one's.
    for (const r of api.rolesHere?.() || []) {
      if (!r.ownKey) continue;
      if (chosen[r.ownKey]?.kind === 'text') { delete map[r.name]; textOnly.push(r.name, r.ownKey); }
      else if (map[r.ownKey]) map[r.name] = map[r.ownKey];
      else if (chosen[r.name]) { delete map[r.name]; if (tavern.characters[r.name]) map[r.name] = tavern.characters[r.name]; }
      if (map[r.name]) map[r.ownKey] = map[r.name];
    }
    const defaultAvatars = chat.defaultAvatars !== false;
    const envKey = api.phoneSpace?.()?.key || 'default';
    const key = JSON.stringify({map, defaultAvatars, envKey, textOnly});
    if (key === avatarKey || disposed) return;
    avatarKey = key;
    setAvatarPictures(map);
    setAvatarBuiltinConfig({enabled: defaultAvatars, envKey, textOnly, reservedIds});
    renderHome();
    paintPlayback(playback);
    const v = active && views.get(active);
    if (v) run === avatarRun && (v.onAvatars ? v.onAvatars() : v.refresh?.());
  }

  // ---------- Device (network and battery) ----------
  const nav = win.navigator;
  let battery = null;
  function paintDevice() {
    if (disposed) return;
    const n = networkState(nav), b = batteryState(battery);
    const netIcon = n.kind === 'cell' ? BARS(n.level) : WIFI(n.level, n.kind === 'offline');
    const batteryText = b ? `电量 ${b.level}%${b.charging ? '，正在充电' : ''}` : '这个浏览器不提供电量';
    for (const el of mount.querySelectorAll('[data-net]')) { el.innerHTML = netIcon; el.dataset.kind = n.kind; }
    for (const el of mount.querySelectorAll('[data-battery]')) {
      el.style.setProperty('--level', b ? Math.max(b.level, 4) + '%' : '100%');
      el.toggleAttribute('data-unknown', !b);
      el.toggleAttribute('data-charging', !!b?.charging);
      el.toggleAttribute('data-low', !!b?.low);
      el.innerHTML = b?.charging ? BOLT : '';
    }
    for (const el of mount.querySelectorAll('[data-net-label]')) el.textContent = n.label;
    for (const el of mount.querySelectorAll('[data-battery-label]')) el.textContent = b ? `${b.level}%${b.charging ? ' · 充电中' : b.low ? ' · 电量低' : ''}` : '电量未知';
    $('.status-icons').setAttribute('aria-label', `打开控制中心，或向下拖动（${n.label}，${batteryText}）`);
    today?.paint(['battery']);
  }
  win.addEventListener('online', paintDevice, {signal});
  win.addEventListener('offline', paintDevice, {signal});
  nav.connection?.addEventListener?.('change', paintDevice, {signal});
  Promise.resolve(nav.getBattery?.()).then(b => {
    if (!b || disposed) return;
    battery = b;
    for (const type of ['levelchange', 'chargingchange']) b.addEventListener(type, paintDevice, {signal});
    paintDevice();
  }).catch(() => {});

  // ---------- Control center ----------
  function control({pulling = false} = {}) {
    const s = api.getState(), p = preferences || {volume: api.getVolume(), theme: s.theme};
    const on = ACTIVE_PHASES.includes(playback.phase) && playback.speaker;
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
    paintPlayback(playback);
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
  /** Where a drag may start: the top strip of the screen (the status bar; on a real phone, where it would be), the
   *  status icons, an open control center (to push it back up), or the lock screen (to swipe it away). */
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
  function gestureStart(target, x, y, touch = false) {
    gesture = null;
    armTouchMove(false);
    if (disposed || !panelVisible) return;
    if (locked && !sheet) { if (target.closest('.lockscreen')) { gesture = {kind: 'unlock', x, y}; if (touch) armTouchMove(true); } return; }
    if (sheet?.control && target.closest('.overlay.top') && !target.closest('input,select,textarea')) {
      const body = target.closest('.sheet-body');
      if (!body || body.scrollHeight <= body.clientHeight + 1) { gesture = {kind: 'close', x, y, d: sheet}; if (touch) armTouchMove(true); }
      return;
    }
    if (sheet || locked || target.closest('.stage-bar')) return;
    const top = y - screen.getBoundingClientRect().top;
    if (target.closest('.status-icons,.pull-tab') || top >= 0 && top < Math.max(34, $('.safe-probe').offsetHeight + 26)) { gesture = {kind: 'open', x, y}; if (touch) armTouchMove(true); }
  }
  /** Returns true while the drag is ours, so the page does not scroll under it. */
  function gestureMove(x, y) {
    const g = gesture;
    if (!g) return false;
    const dx = x - g.x, dy = y - g.y;
    if (!g.decided) {
      if (Math.abs(dx) < 4 && Math.abs(dy) < 4) return false;
      if (Math.abs(dx) > Math.abs(dy)) { gesture = null; return false; }
      g.decided = true;
    }
    if (g.kind === 'unlock') return true;
    if (!g.pulling) {
      if (g.kind === 'open' && dy > 8) g.d = control({pulling: true});
      else if (g.kind === 'close' && dy < -8) pullTo(g.d, 1);
      else return true;
      g.pulling = true;
      g.h = g.d.overlay.querySelector('.sheet')?.offsetHeight || 400;
    }
    if (!g.d.live) { gesture = null; return false; }
    const h = g.h || 400;
    g.amount = g.kind === 'open' ? (dy + 30) / h : 1 + dy / h;
    pullTo(g.d, g.amount);
    return true;
  }
  function gestureEnd(x, y, cancelled = false) {
    armTouchMove(false);
    const g = gesture;
    gesture = null;
    if (!g) return;
    const dx = x - g.x, dy = y - g.y;
    if (g.kind === 'unlock') { if (!cancelled && Math.abs(dx) <= 70 && dy < -45) unlock(); return; }
    if (!g.pulling) return;
    pulledAt = Date.now();
    settle(g.d, g.kind === 'open' ? !cancelled && (g.amount > .3 || dy > 90) : cancelled || !(g.amount < .75 || dy < -80));
  }

  // ---------- Events ----------
  mount.addEventListener('click', event => {
    const b = event.target.closest('button');
    if (!b || b.disabled) return;
    if (b.dataset.app) { run(() => open(b.dataset.app, undefined, b.closest('.island-card') || b.querySelector('.icon-tile') || b)); closeCard({now: true}); return; }
    if (b.dataset.openRole) { run(() => open('roles', b.dataset.openRole)); return; }
    if (b.matches('.app-icon[data-slot]')) { notify('这个位置留给以后的新 App'); return; }
    if (!b.dataset.system) return;
    run(() => {
      switch (b.dataset.system) {
        case 'close': api.close(); break;
        case 'home': showHome(); break;
        case 'back': back(); break;
        case 'power': locked ? unlock() : lock(); break;
        case 'unlock': unlock(); break;
        case 'island': {
          const pending = playback.phase === 'waiting' && api.pendingRole();
          if (pending) openPendingRole(pending);
          else if (b.hasAttribute('data-active') && b.classList.contains('island')) { if (card().hidden) openCard(); else closeCard(); }
          else open('listen', undefined, b);
          break;
        }
        case 'control': if (Date.now() - pulledAt > 400) control(); break;
        case 'size': b.textContent = api.panelSize?.() || b.textContent; break;
        case 'toggle': api.toggle(); break;
        case 'stop': api.stop(); break;
        case 'help': help('桌面左右滑动翻页，图标打开对应应用；第一页再往右滑是「今天」小组件页，点「编辑」或长按小组件可以添加、移除、拖动换位置；底部横条或左上角返回键回到桌面。\n从屏幕顶端往下拉（或点右上角的信号和电量）打开控制中心，往上推收起。侧键可以看锁屏，锁屏随时可以跳过。\n\n信号和电量是你设备上的真实状态（有的浏览器不提供电量，比如 Safari、Firefox）。语音只在点击台词、播放或试听时生成。'); break;
      }
    });
  }, {signal});
  // A drag pages the desktop without selecting its labels or dragging images.
  installHomeSwipe($('.home-pages'),{signal});
  // How far 今天 is in (1: all of it): the wallpaper blurs and the dock and dots go, following the finger.
  let lastHomePage = -1, lastTodayInto = '', homeScrollRaf = 0;
  $('.home-pages').addEventListener('scroll', e => {
    if (homeScrollRaf) return;
    const box = e.target;
    homeScrollRaf = win.requestAnimationFrame(() => {
      homeScrollRaf = 0;
      if (disposed) return;
      const w = box.clientWidth || 1, i = pageNow(), into = today ? Math.min(1, Math.max(0, 1 - box.scrollLeft / w)) : 0;
      const intoStr = into.toFixed(3);
      if (i !== lastHomePage) {
        lastHomePage = i;
        mount.querySelectorAll('.dots i').forEach((dot, k) => dot.toggleAttribute('data-on', k === i));
      }
      if (intoStr !== lastTodayInto) {
        lastTodayInto = intoStr;
        home.style.setProperty('--today', intoStr);
        home.toggleAttribute('data-today', into > .5);
        home.toggleAttribute('data-today-in', into > .002);
        syncStill();
        if (into < .2 && today?.editing) today.leave();
      }
    });
  }, {signal, passive: true});
  // Mouse and pen through pointer events; fingers through touch events (non-passive touchmove only while a gesture is active).
  mount.addEventListener('pointerdown', e => { if (e.pointerType !== 'touch' && e.button === 0) gestureStart(e.target, e.clientX, e.clientY, false); }, {signal});
  mount.addEventListener('pointermove', e => { if (e.pointerType !== 'touch' && gesture && gestureMove(e.clientX, e.clientY)) e.preventDefault(); }, {signal});
  mount.addEventListener('pointerup', e => { if (e.pointerType !== 'touch') gestureEnd(e.clientX, e.clientY); }, {signal});
  mount.addEventListener('pointercancel', e => { if (e.pointerType !== 'touch') gestureEnd(e.clientX, e.clientY, true); }, {signal});
  mount.addEventListener('touchstart', e => { const t = e.touches[0]; if (e.touches.length === 1) gestureStart(e.target, t.clientX, t.clientY, true); else gestureEnd(0, 0, true); }, {signal, passive: true});
  mount.addEventListener('touchend', e => { const t = e.changedTouches[0]; if (t) gestureEnd(t.clientX, t.clientY); }, {signal, passive: true});
  mount.addEventListener('touchcancel', () => gestureEnd(0, 0, true), {signal, passive: true});
  // Words typed into a box are not getting around by keys (a phone's own keyboard sends keys too): animations stay.
  doc.addEventListener('keydown', e => {
    if (!typing(e.target) || e.key === 'Tab' || e.key === 'Escape') doc.documentElement.dataset.keyboard = 'true';
    if (e.key === 'Escape') {
      e.preventDefault();
      if (sheet || locked || active) back(); else api.close();
    }
    if (locked && e.key === 'Tab') {
      const focusable = [...lockscreen.querySelectorAll('button')].filter(el => !el.disabled), first = focusable[0], last = focusable.at(-1);
      if (e.shiftKey && doc.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && doc.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  }, {signal});
  doc.addEventListener('pointerdown', () => delete doc.documentElement.dataset.keyboard, {signal});
  doc.addEventListener('visibilitychange', () => { syncClockTimer(); if (doc.hidden) { cancelPreload(); if (active) { const view=views.get(active); (view?.suspend || view?.leave)?.call(view); } } else { if (panelVisible) clock(true); if (active && !locked && panelVisible) run(() => views.get(active)?.resume?.()); schedulePreload(600); } animate(); }, {signal});
  media.addEventListener('change', theme, {signal});
  motion.addEventListener('change', animate, {signal});

  const unsubscribe = api.subscribe(event => {
    if (disposed) return;
    if (event.type === 'playback') {
      // A failed play (试听, a line, a voice message) says why right where the user is, not only on the lock screen.
      if (event.phase === 'error' && lastPhase !== 'error') notify(event.message || '播放失败', {error: true});
      lastPhase = event.phase;
      paintPlayback(event);
    }
    if (event.type === 'settings') { theme(); renderWidgets(); today?.paint(['cast', 'wallet']); animate(); wallMotion(); quietly(refreshAvatars); views.get('listen')?.onSettings?.(); }
    if (event.type === 'phone') run(() => appearance(event.preferences));
    if (['chat', 'library', 'space', 'journal', 'story'].includes(event.type)) todayLater();
    if (event.type === 'library') {
      if (event.collection === 'photos') today?.albumChanged();
      if (event.collection === 'cache') { views.get('listen')?.onCacheChange?.(); views.get('chat')?.onCacheChange?.(); }
      const key = ({favorites: 'library', cache: 'library', photos: 'gallery', notes: 'notes', books: 'picbook'})[event.collection];
      if (active === key) run(() => views.get(key)?.refresh());
    }
    if (event.type === 'albums') { if (active === 'gallery') run(() => views.get('gallery')?.refresh()); views.get('draw')?.onAlbums?.(); }
    if (event.type === 'audio-ready') {
      const listenView = views.get('listen');
      if (listenView) (listenView.onAudioReady ? listenView.onAudioReady(event) : isVisible('listen') && listenView.onPlayback?.(api.status()));
      views.get('chat')?.onAudioReady?.(event);
    }
    if (event.type === 'draw') views.get('draw')?.onDraw?.(event);
    if (event.type === 'logs') views.get('logs')?.onLogs?.();
    if (event.type === 'assistant') run(() => views.get('assistant')?.onAssistant?.(event));
    if (event.type === 'music') { run(() => views.get('music')?.onMusic?.(event)); paintMusic(); }
    if (event.type === 'wardrobe') run(() => views.get('wardrobe')?.onWardrobe?.(event));
    if (event.type === 'generator') run(() => views.get('generator')?.onGenerator?.(event));
    if (event.type === 'theater') run(() => views.get('generator')?.onTheater?.(event));
    if (event.type === 'balance') run(() => views.get('engines')?.onBalance?.(event));
    if (event.type === 'chat') { run(() => views.get('chat')?.onChat?.(event)); countUnread(); if (event.incoming && panelVisible && !doc.hidden && !(isVisible('chat') && views.get('chat')?.showing?.() === event.threadId)) notify(`${event.incoming.from}：${event.incoming.kind === 'text' ? event.incoming.text : '发来' + (event.incoming.count > 1 ? ` ${event.incoming.count} 条` : '一条') + '消息'}`.slice(0, 80), {tap: () => { open('chat'); withView('chat', v => v.openThread?.(event.threadId)); }}); }
    if (event.type === 'moments') { views.get('chat')?.onMoments?.(event); countMoments(); }
    if (event.type === 'call') calls.update(event.call);
    if (event.type === 'forum' || event.type === 'peek' || event.type === 'bookshelf') { const app = event.type; if (active === app) run(() => views.get(app)?.refresh()); }
    // 分区: another card was opened in the tavern; the open app and the badges follow it.
    if (event.type === 'space') { run(refreshAvatars); if (active && views.get(active)?.refresh) run(() => views.get(active).refresh()); countUnread(); countMoments(); }
    if (event.type === 'sync') {
      views.get('settings')?.onSync?.();
      views.get('engines')?.onSync?.();
      // Content from another device: say so once, when that sync is over.
      const r = event.lastResult;
      if (!event.busy && event.lastAt !== lastSyncAt && (r?.pulled?.length || r?.merged?.length)) notify(r.merged?.length ? '两台设备都有改动，已经合并好了' : '已读取别的设备的新内容');
      if (!event.busy) lastSyncAt = event.lastAt;
    }
    if (event.type === 'settings') quietly(() => views.get('chat')?.onChat?.({}));
  });

  // Unread chat messages & new 朋友圈 posts: patch the chat icon badge in place instead of rebuilding the whole home screen.
  function updateChatBadge() {
    const buttons = mount.querySelectorAll('.app-icon[data-app="chat"]');
    if (!buttons.length) { renderHome(); return; }
    const count = unread, dot = !unread && fresh;
    const label = `${APPS.chat.name}${count ? `，${count} 条未读` : dot ? '，有新动态' : ''}`;
    for (const button of buttons) {
      button.setAttribute('aria-label', label);
      let badge = button.querySelector('.app-badge');
      if (!count && !dot) { badge?.remove(); continue; }
      if (!badge) {
        badge = doc.createElement('span');
        const tile = button.querySelector('.icon-tile');
        if (tile) tile.after(badge); else button.append(badge);
      }
      badge.className = count ? 'badge app-badge' : 'badge app-badge dot';
      badge.textContent = count ? (count > 99 ? '99+' : String(count)) : '';
    }
  }
  function countMoments() {
    win.clearTimeout(freshTimer);
    freshTimer = win.setTimeout(() => run(async () => {
      const n = momentsNew(await api.listMoments(), momentsSeen(win));
      if (disposed || n === fresh) return;
      fresh = n;
      updateChatBadge();
    }), 150);
  }
  function countUnread() {
    win.clearTimeout(unreadTimer);
    unreadTimer = win.setTimeout(() => run(async () => {
      const n = await api.chatUnread();
      if (disposed || n === unread) return;
      unread = n;
      updateChatBadge();
    }), 120);
  }

  // ---------- Host hooks ----------
  const previousOpenRole = win.stTtsOpenRole, previousVisibility = win.stTtsPanelVisibility, previousOpenDraw = win.stTtsOpenDraw, previousOpenThread = win.stTtsOpenThread;
  win.stTtsOpenRole = id => open('roles', id);
  const previousOpenApp = win.stTtsOpenApp;
  /** An App the tavern page asked for (the music island's double tap): taken when the phone shows, or right away. */
  // 'chat:moments': the chat app on 动态 (the 动态小窗's tap).
  function openPart(value) {
    const [name, part] = String(value || '').split(':');
    if (!LOADERS[name]) return false;
    open(name);
    if (part === 'moments') withView('chat', v => v.showMoments?.());
    return true;
  }
  function takeApp() { return openPart(api.takeApp?.()); }
  win.stTtsOpenApp = name => run(() => name && openPart(name) || takeApp());
  function takeDraw() {
    const request = api.takeDraw?.();
    if (!request) return false;
    open('draw');
    withView('draw', v => v.load?.(request));
    return true;
  }
  win.stTtsOpenDraw = () => run(takeDraw);
  /** The chat a message card on the tavern page was double-tapped for (msg-island.js). */
  function takeThread() {
    const id = api.takeThread?.();
    if (!id) return false;
    open('chat');
    withView('chat', v => v.openThread?.(id));
    return true;
  }
  win.stTtsOpenThread = () => run(takeThread);
  // The browser's back while the phone is open (the edge swipe on a phone, see index.js): whatever is on top closes
  // the way Esc closes it (a picture, the 改提示词 box, a sheet), else the app goes back a step. false at home: the
  // phone itself closes.
  win.stTtsBack = () => {
    if (!sheet && !locked && !active && !doc.querySelector('.sttts-ask, .sttts-viewer, .album-viewer')) return false;
    const keyboard = doc.documentElement.dataset.keyboard;
    doc.dispatchEvent(new win.KeyboardEvent('keydown', {key: 'Escape', bubbles: true, cancelable: true}));
    // It was not a key: the phone keeps its animations (they are off while a keyboard is used).
    if (keyboard === undefined) delete doc.documentElement.dataset.keyboard;
    return true;
  };
  win.stTtsPanelVisibility = (visible, {preserveView = false} = {}) => {
    const reopening = visible && !panelVisible;
    panelVisible = visible;
    if (visible) { clock(true); callState(); run(refreshAvatars); floatingBar(); }
    if (!visible) { cancelPreload(); cancelWanted(); closeSheets(); if (active) { const view = views.get(active); (view?.suspend || view?.leave)?.call(view); } releaseViews(); }
    else if (takeDraw()) { /* opened from a chat picture */ }
    else if (takeThread()) { /* opened from a message card */ }
    else if (takeApp()) { /* opened from the music island */ }
    else if (preferences?.lockOnOpen && !api.pendingRole()) lock();
    else if (reopening && !preserveView && !preferences?.lockOnOpen && !api.pendingRole()) { unlock(); showHome(true); }
    else if (active && !locked && !doc.hidden) run(() => views.get(active)?.resume?.());
    if (visible) schedulePreload(600);
    syncClockTimer();
    animate();
  };
  // The Apps whose page is only a look at what the tavern page keeps (lists, settings, a chat, a drawing's
  // workspace): closing them breaks nothing, and opening one again only draws its page again. Every other App —
  // the ones that play, read or run something of their own (音乐, 听取, 书架, 浏览器, 绘本, 小游戏, 大游戏, 视觉小说,
  // 音效, 画画) — is never closed here, whether or not it is doing anything now.
  const RELEASED = new Set(['chat', 'roles', 'engines', 'settings', 'story', 'journal', 'gallery', 'wardrobe', 'generator', 'peek', 'forum', 'logs', 'ledger', 'presets', 'library', 'notes', 'assistant', 'draw']);
  // The phone closed: the Apps left open behind it (their pages, listeners and cached lists) are let go now
  // instead of staying in memory until the tavern page is reloaded. Work that goes on in the tavern page (a chat's
  // reply, a song being written, a summary, a drawing) is not touched: it never ran in these pages.
  function releaseViews() {
    for (const name of RELEASED) {
      const view = views.get(name);
      if (!view || name === active || !view?.dispose) continue;
      views.delete(name);
      try { view.dispose(); } catch (error) { ctx.api.reportDiagnostic?.('应用 · ' + name, error); }
      view.root?.remove?.();
    }
    returnStack = returnStack.filter(step => step.app === active);
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    cancelPreload();
    cancelWanted();
    pendingViewCallbacks.clear();
    appearanceEpoch++;
    unsubscribe();
    controller.abort();
    closeSheets();
    inert.dispose();
    for (const v of views.values()) v.dispose();
    calls.dispose();
    for (const url of avatarURLs.values()) if (url) win.URL.revokeObjectURL(url);
    setAvatarPictures({});
    setAvatarBuiltinConfig({enabled: true, envKey: 'default', textOnly: [], reservedIds: []});
    for (const url of [...assets.values(), wallURL]) if (url) win.URL.revokeObjectURL(url);
    assets.clear(); wallURL = '';
    win.clearInterval(clockTimer); clockTimer = 0; win.clearTimeout(todayTimer);
    today?.dispose();
    win.clearTimeout(toastTimer);
    win.clearTimeout(openTimer);
    win.clearTimeout(unreadTimer); win.clearTimeout(freshTimer);
    win.cancelAnimationFrame(animation);
    win.cancelAnimationFrame(homeScrollRaf); homeScrollRaf = 0;
    armTouchMove(false);
    win.stTtsOpenRole = previousOpenRole;
    win.stTtsOpenApp = previousOpenApp;
    win.stTtsPanelVisibility = previousVisibility;
    win.stTtsOpenDraw = previousOpenDraw;
    win.stTtsOpenThread = previousOpenThread;
    if (win.stTtsBack) delete win.stTtsBack;
  }
  win.addEventListener('pagehide', dispose, {signal});
  today = todayPage({doc, win, api, open, confirm, dialog, notify, signal, engineOf, appIcon, playback: () => playback, battery: () => batteryState(battery),
    openThread: (id, from) => { open('chat', undefined, from); withView('chat', v => v.openThread?.(id)); }});
  applyThemeMode();
  renderHome();
  run(() => today.refresh());
  let clockTimer = 0;
  function syncClockTimer() {
    const want = !disposed && panelVisible && !doc.hidden;
    if (want && !clockTimer) clockTimer = win.setInterval(clock, 15000);
    else if (!want && clockTimer) { win.clearInterval(clockTimer); clockTimer = 0; }
  }
  syncClockTimer();
  paintDevice();
  countUnread();
  countMoments();
  callState();
  run(refreshAvatars);
  floatingBar();
  paintPlayback(playback);

  const fallback = {wallpaper: {kind: 'builtin', key: 'sky'}, icons: {}, iconStyle: 'color', lockOnOpen: false, volume: api.getVolume(), theme: api.getState().theme};
  const ready = api.getPhone().then(async p => {
    if (disposed) return;
    preferences = p;
    theme();
    await appearance(p);
    if (disposed) return;
    const pending = api.pendingRole();
    if (pending) openPendingRole(pending);
    else if (takeDraw()) { /* opened from a chat picture */ }
    else if (takeThread()) { /* opened from a message card */ }
    else if (takeApp()) { /* opened from the music island */ }
    else if (p.lockOnOpen) lock();
  }).catch(error => {
    if (disposed) return;
    notify(error.message, {error: true});
    return appearance(fallback);
  });
  // Once the phone is up, warm dock apps in idle moments while visible (pauses when closed/hidden/locked).
  ready.then(() => { if (disposed) return; readyDone = true; schedulePreload(600); });
  return {ready, open, home: showHome, back, lock, unlock, dispose, views, loadApps: () => Promise.all(Object.keys(LOADERS).map(loadApp)), get active() { return active; }, get locked() { return locked; }};
}

if (typeof window !== 'undefined' && window.document.getElementById('root')) {
  try { window.stTtsPhone = createPhoneApp({window, api: connectBackend()}); }
  catch (error) {
    const el = window.document.querySelector('.startup');
    if (el) { el.textContent = error.message; el.setAttribute('role', 'alert'); }
  }
}

import {installDiagnostics} from '../core/runtime-diagnostics.js';
import '../core/compat.js';
import {installHomeSwipe} from './home-swipe.js';
import {findRoute} from '../core/routes.js';
import {connectBackend} from './backend-client.js';
import {glyph, icon, wave} from './icons.js';
import {esc, avatar, plate} from './common.js';
import {APPS, HOME, SLOT} from './apps.js';
import {momentsNew, momentsSeen} from './moments-seen.js';
import {callScreen} from './call.js';
import {installMotion} from './motion.js';
import {installFastScroll} from './fast-scroll.js';
import {bindNativeSelects} from './popup-select.js';
import {grow, launch, nudge, within, visible, islandIn, moving} from './carry.js';
import {todayPage} from './today.js';
import {inertController} from './inert.js';
import {networkState, preloadPolicy, batteryState, createDeviceMonitor} from './phone-device.js';
import {createSheetManager} from './phone-sheets.js';
import {createControlCenter, installEdgeBack} from './phone-control.js';
import {lookIcon, createAppearanceController} from './phone-appearance.js';

export {networkState, preloadPolicy, batteryState};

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
  logs: [['logs-app.css', 'phone'], ['context-xray.css', false]],
  roles: ['roles.css', false],
  assistant: ['assistant-app.css', 'phone'],
  engines: ['engines-app.css', 'phone'],
  paint: ['paint-app.css', 'phone'],
  notes: ['notes-app.css', false],
  forum: ['forum-app.css', false],
  guide: ['guide.css', false],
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

export function createPhoneApp({window: win, api, mount = win.document.getElementById('root')}) {
  const doc = win.document;
  const inert = inertController(mount);
  const controller = new win.AbortController(), signal = controller.signal;
  const views = new Map();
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
  let lastPhase = '', preferences = null, toastTimer, animation, openTimer, unread = 0, unreadTimer, fresh = 0, freshTimer, lastSyncAt = 0;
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
  const {closeSheets, dialog, confirm, help} = createSheetManager({
    win, doc, screen, inert, motion, hideFastScroll, syncInert,
    getSheet: () => sheet,
    setSheet: next => { sheet = next; },
  });

  // The roles, read once per piece of work and then let go (a microtask), so the next read sees any change: engineOf
  // is asked for every message, contact and post drawn, and each read of the settings copies all of them.
  let roleCache = null;
  const roleList = () => {
    if (!roleCache) { roleCache = api.rolesHere?.() || api.getState().routes; (win.queueMicrotask || queueMicrotask)(() => { roleCache = null; }); }
    return roleCache;
  };
  const routeFor = name => findRoute(roleList(), name);
  const engineOf = name => { const r = routeFor(name); return r?.voice ? r.engine : 'none'; };
  let spaceSeq = 0, lastPartition = api.getState().chat?.partition || 'none';
  const ctx = {api, doc, win, notify, dialog, confirm, help, lock, open, ensureStyle: name => ensureAppStyle(doc, name, win), routeFor, engineOf, previewSide: side => previewSide(side), openPendingRole: name => openPendingRole(name), visible: isVisible, spaceSeq: () => spaceSeq,
    editEngine: id => withView('engines', v => v.edit?.(id)), showSongDraft: id => { open('music'); withView('music', v => v.showDraft?.(id)); }, showPresetKind: kind => withView('presets', v => v.showKind?.(kind)), openDraw: request => { open('draw'); withView('draw', v => v.load?.(request)); },
    paintBase: (picture, done) => {
      open('paint');
      withView('paint', v => run(() => v.paintBase(picture, async blob => { open('draw'); if (blob) await done(blob); })));
    },
    // 0.9.35: a chat (from what another app sent there), a forum post (from a card in a chat).
    openThread: id => { open('chat'); withView('chat', v => v.openThread?.(id)); }, openBrowser: (url, title) => { open('browser'); withView('browser', v => v.openUrl?.(url, title)); }, openForumPost: id => { open('forum'); withView('forum', v => v.openPost?.(id)); }, openBook: id => { open('picbook'); withView('picbook', v => v.openBook?.(id)); }, makeBookFromTheater: id => { open('picbook'); withView('picbook', v => v.makeFromTheater?.(id)); }, momentsSeen: () => { if (fresh) { fresh = 0; updateChatBadge(); } }};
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
  let viewportRaf = 0, lastViewportH = win.visualViewport?.height || win.innerHeight || 0;
  function keepFocusedInputVisible() {
    const focused = doc.activeElement;
    if (!typing(focused) || focused.readOnly || !mount.contains(focused)) return;
    const scroller = focused.closest('.sheet-body,.view');
    if (!scroller) return;
    const sr = scroller.getBoundingClientRect(), fr = focused.getBoundingClientRect();
    if (!sr.height || !fr.height) return;
    const pad = 18;
    if (fr.bottom > sr.bottom - pad) scroller.scrollTop += fr.bottom - (sr.bottom - pad);
    else if (fr.top < sr.top + pad) scroller.scrollTop -= (sr.top + pad) - fr.top;
  }
  function scheduleViewportSync() {
    if (disposed || viewportRaf) return;
    viewportRaf = win.requestAnimationFrame(() => {
      viewportRaf = 0;
      if (disposed) return;
      floatingBar();
      const curH = win.visualViewport?.height || win.innerHeight || 0;
      if (curH > 0 && lastViewportH > 0 && curH < lastViewportH - 40) keepFocusedInputVisible();
      if (curH > 0) lastViewportH = curH;
    });
  }
  win.addEventListener('resize', scheduleViewportSync, {signal});
  win.visualViewport?.addEventListener?.('resize', scheduleViewportSync, {signal});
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
  let openToken = 0, loadingMark = null, cancelSlowNote = null, storyHostWarmed = false;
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
    cancelPreload();
    if (wanted && wanted !== name) cancelWanted();
    const styleWait = ensureAppStyle(doc, name, win, {retry: !opts?._reopen});
    // Only the Story app gates on storyReady(); Journal opens independently without forcing Story Memory to load.
    const needsStoryHost = name === 'story' && typeof api.storyReady === 'function' && !storyHostWarmed;
    if (!FACTORIES[name] || styleWait || needsStoryHost) {
      // Its module or stylesheet has not come yet (a tap in the first moment after the phone opened, or a tavern that answers slowly):
      // wait for JS and CSS in parallel, then open the app, unless another was asked for meanwhile. Yield background Dock preloading immediately.
      cancelWanted({keepCallbacks: true});
      const myToken = openToken;
      wanted = name;
      const mark = from || iconOf(name);
      loadingMark = mark || null;
      mark?.setAttribute?.('data-loading', '');
      const said = slowSaid.has(name) ? () => {} : waitNote(win, SLOW_APP_MS, () => myToken === openToken && wanted === name && (!FACTORIES[name] || needsStoryHost) && !disposed, () => {
        slowSaid.add(name);
        notify(`「${APPS[name]?.name || name}」还在下载：酒馆这会儿回得很慢（手机开了省电模式、酒馆在后台被限制时常见）。下载好了会自己打开。`);
      });
      cancelSlowNote = said;
      const pending = [];
      if (!FACTORIES[name]) pending.push(loadApp(name));
      if (styleWait) pending.push(styleWait);
      if (needsStoryHost) pending.push(Promise.resolve(api.storyReady()).then(ok => { if (ok !== false) storyHostWarmed = true; }));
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
        if (canPreload()) schedulePreload(1200);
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
    edgeBack?.cancel?.();
    closeSheets();
    if (appear.hasSidePreview()) appear.previewSide(null);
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
    if (!created) run(() => { flushDirtyView(name, {willRefresh: true}); return v.refresh(); });
    else clearDirtyView(name);
    const queued = pendingViewCallbacks.get(name);
    if (queued?.length) {
      pendingViewCallbacks.delete(name);
      for (const fn of queued) if (!disposed) fn(v);
    }
    if (roleId && v.edit) v.edit(roleId);
    if (isVisible(name)) v.onPlayback?.(playback);
    refreshAnimationTargets();
  }
  function showHome(immediate = false) {
    cancelWanted();
    returnStack = [];
    syncReturnCue();
    hideFastScroll();
    edgeBack?.cancel?.();
    closeSheets();
    if (appear.hasSidePreview()) appear.previewSide(null);
    if (locked) return;
    const leaving = active, was = stopCarry();
    if (leaving) views.get(leaving)?.leave?.();
    active = null;
    home.hidden = false;
    syncWallpaper();
    if (homeWidgetsDirty) { homeWidgetsDirty = false; renderWidgets(); }
    if (todayDirty) { todayDirty = false; todayLater(); }
    refreshAnimationTargets();
    screen.dataset.view = 'home';
    placeHome();
    syncInert();
    schedulePreload(1000);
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
  let todayTimer = 0, todayDirty = false, homeWidgetsDirty = false;
  // Unified hidden-view event & dirty-flush coordinator:
  // - visible_or_dirty: run handler while visible, else coalesce dirty kind in dirtyViews
  // - keyed_dirty: coalesce per-key payload (e.g. balance engine/setId) in dirtyKeyed
  // - state_only_then_dirty: pass {visible:false} to update in-memory state with 0 DOM work + mark dirty if renderable
  const dirtyViews = new Map();
  const dirtyKeyed = new Map();
  function markDirtyView(id, kind = 'refresh') {
    if (!views.has(id)) return;
    let set = dirtyViews.get(id);
    if (!set) dirtyViews.set(id, set = new Set());
    set.add(kind);
  }
  function markDirtyKeyed(id, kind, key, payload) {
    if (!views.has(id)) return;
    let byKind = dirtyKeyed.get(id);
    if (!byKind) dirtyKeyed.set(id, byKind = new Map());
    let map = byKind.get(kind);
    if (!map) byKind.set(kind, map = new Map());
    map.set(key, payload);
    markDirtyView(id, kind);
  }
  function clearDirtyView(id) {
    dirtyViews.delete(id);
    dirtyKeyed.delete(id);
  }
  function dispatchViewEvent(id, {
    mode = 'visible_or_dirty',
    requireActive = false,
    dirtyKind = 'refresh',
    key = '',
    payload = null,
    shouldMarkDirty = true,
    onVisible = null,
    onHidden = null,
  }) {
    const visible = isVisible(id) && (!requireActive || active === id);
    const v = views.get(id);
    if (visible) {
      if (v && onVisible) run(() => onVisible(v));
      return;
    }
    if (!v) return;
    if (mode === 'state_only_then_dirty') {
      if (onHidden) run(() => onHidden(v));
      if (shouldMarkDirty) markDirtyView(id, dirtyKind);
      return;
    }
    if (mode === 'keyed_dirty') {
      markDirtyKeyed(id, dirtyKind, key, payload);
      return;
    }
    markDirtyView(id, dirtyKind);
  }
  function flushDirtyView(id, {willRefresh = false} = {}) {
    const set = dirtyViews.get(id);
    const byKind = dirtyKeyed.get(id);
    dirtyViews.delete(id);
    dirtyKeyed.delete(id);
    if (!set || !set.size) return;
    const v = views.get(id);
    if (!v || disposed) return;
    if (set.has('logs') && v.onLogs) run(() => v.onLogs());
    if (set.has('albums') && v.onAlbums) run(() => v.onAlbums());
    if (set.has('sync') && v.onSync && !willRefresh) run(() => v.onSync());
    if (set.has('balance') && v.onBalance) {
      const balMap = byKind?.get('balance');
      const items = balMap?.size ? [...balMap.values()] : [{stale: true}];
      for (const item of items) run(() => v.onBalance(item));
    }
    if (set.has('music') && !willRefresh) run(() => v.refresh?.());
    if (set.has('refresh') && !willRefresh && v.refresh) run(() => v.refresh());
  }
  function resumeActiveView() {
    if (!active || locked || !panelVisible || doc.hidden) return;
    const v = views.get(active);
    if (!v) return;
    const hadDirty = dirtyViews.has(active);
    if (v.resume) {
      const willRefresh = active === 'music' && hadDirty;
      if (hadDirty) flushDirtyView(active, {willRefresh});
      run(() => v.resume());
    } else if (hadDirty) {
      flushDirtyView(active);
    }
    refreshAnimationTargets();
  }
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
    if (sheet) { if (!sheet.onBack?.()) { if (typeof sheet.requestClose === 'function') sheet.requestClose(null); else sheet.close(null); } return; }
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
    edgeBack?.cancel?.();
    closeSheets();
    for (const overlayEl of screen.querySelectorAll('.album-viewer, .mask-editor')) {
      overlayEl.querySelector('[data-close],[data-action="cancel"],[aria-label="关闭"],[aria-label="取消"]')?.click();
      if (overlayEl.isConnected) overlayEl.remove();
    }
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
    if (!active) {
      if (homeWidgetsDirty) { homeWidgetsDirty = false; renderWidgets(); }
      homeIn();
    }
    if (active && panelVisible && !doc.hidden) resumeActiveView();
    refreshAnimationTargets();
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
  const PRELOAD_MAX_RETRIES = 2;
  let readyDone = false, preloadTimer = 0, preloadIdle = 0, preloadIdleKind = '', preloadScheduled = false, preloadDone = false;
  const preloadRetries = new Map();
  // Only preload Dock apps while idling on the Home screen so background fetches never contend with foreground app opens.
  const canPreload = () => readyDone && !disposed && !preloadDone && panelVisible && !doc.hidden && !locked && !active && !wanted && !carrying.length && preloadPolicy(win.navigator).allow;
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
      const policy = preloadPolicy(win.navigator);
      if (!policy.allow) return;
      const hasStyle = name => {
        const entry = APP_STYLES[name];
        if (!entry || !doc?.head) return true;
        const sheets = Array.isArray(entry[0]) ? entry : [entry];
        return sheets.every(([href]) => !!doc.head.querySelector(`link[rel="stylesheet"][href="${href}"]`));
      };
      const limit = Math.min(PRELOAD_ORDER.length, policy.maxApps);
      let nextApp = null;
      for (let i = 0; i < limit; i++) {
        const candidate = PRELOAD_ORDER[i];
        if (FACTORIES[candidate] && hasStyle(candidate)) continue;
        if ((preloadRetries.get(candidate) || 0) >= PRELOAD_MAX_RETRIES) continue;
        nextApp = candidate;
        break;
      }
      if (!nextApp) {
        if (limit >= PRELOAD_ORDER.length) preloadDone = true;
        return;
      }
      ensureAppStyle(doc, nextApp, win);
      loadApp(nextApp).then(() => {
        preloadRetries.delete(nextApp);
        if (canPreload()) schedulePreload(policy.delay);
      }, () => {
        preloadRetries.set(nextApp, (preloadRetries.get(nextApp) || 0) + 1);
        if (canPreload()) schedulePreload(Math.max(policy.delay, 1200));
      });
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
  function onNetworkChange() {
    if (!preloadPolicy(win.navigator).allow) { cancelPreload(); return; }
    preloadRetries.clear();
    preloadDone = false;
    schedulePreload(600);
  }

  // ---------- Clock and appearance ----------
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
  const appear = createAppearanceController({
    win, doc, screen, $, api, media, motion, run,
    isDisposed: () => disposed,
    getPreferences: () => preferences,
    setPreferences: p => { preferences = p; },
    getToday: () => today,
    getActive: () => active,
    getView: id => views.get(id),
    renderHome,
    paintPlayback,
    getPlayback: () => playback,
  });
  const {applyThemeMode, previewSide, theme, wallMotion, appearance, refreshAvatars} = appear;

  // ---------- Home screen ----------
  function appIcon(id) {
    if (id === SLOT) return `<button class="app-icon slot" data-slot aria-label="预留位置"><span class="icon-tile">${icon('add')}</span><span class="app-label">预留</span></button>`;
    const meta = APPS[id], custom = preferences?.icons?.[id], [t1, t2, tac] = meta.colors;
    const picture = custom?.kind === 'photo' ? custom.photoId : custom?.kind === 'look' ? lookIcon(custom.id, id) : '', image = picture ? appear.assets.get(picture) : null;
    const art = image ? `<img src="${esc(image)}" alt=""${appear.hasClearIcon(picture) ? ' class="see-through"' : ''}>` : glyph(custom?.kind === 'glyph' && custom.key !== 'default' ? custom.key : id);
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
  function renderWidgets(only = null, st = null) {
    if (home.hidden) { homeWidgetsDirty = true; return; }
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
      const routes = (st || api.getState()).routes.slice(0, 4);
      cast.innerHTML = `<span class="widget-head"><span class="eyebrow">Cast</span></span>${routes.length
        ? `<div class="cast">${routes.map(r => `<button data-open-role="${esc(r.id)}" aria-label="打开 ${esc(r.name)} 的配音">${avatar(r.name, r.voice ? r.engine : 'none', 28)}<span>${esc(r.name)}</span></button>`).join('')}</div>`
        : `<span class="widget-line">还没有角色</span><button class="chip-button" data-app="roles">新增角色</button>`}`;
    }
  }
  function renderLock() {
    const on = ACTIVE_PHASES.includes(playback.phase) && playback.speaker;
    lockscreen.innerHTML = `${icon('lock')}<p class="home-date" data-clock="date"></p><p class="home-clock" data-clock="large"></p>
      <div class="widget live-wave" data-engine="${on ? engineOf(playback.speaker) : 'none'}"><span class="widget-head"><span class="eyebrow">Now Playing</span>${wave}</span>${on ? `<span class="who">${avatar(playback.speaker, engineOf(playback.speaker), 30)}${plate(playback.speaker)}</span>` : ''}<span class="widget-line" data-playing-message>${esc(playback.line?.translation || playback.message || '点击台词开始')}</span></div>
      ${controlCenter.musicTile('lock')}
      <div class="lock-bottom"><button class="primary" data-system="unlock">点这里进入</button><button class="chip-button" data-system="unlock">跳过锁屏</button></div>`;
    clock();
  }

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
  // Waveform animation owns ONLY its own rAF and visible bar/portrait targets — never gestures or home-scroll rAF.
  let activeBars = [], activeVizs = [], activePortraits = [], animateLooked = -1e9;
  const isNodeVisible = el => !!(el?.isConnected && !el.closest('[hidden]'));
  const refreshAnimationTargets = () => { animateLooked = -1e9; };
  function clearAnimationStyles() {
    for (const bar of activeBars) bar.style.removeProperty('transform');
    for (const viz of activeVizs) for (const bar of viz.children) bar.style.removeProperty('transform');
    for (const el of activePortraits) el.style.removeProperty('--level');
    activeBars = []; activeVizs = []; activePortraits = [];
  }
  function animate(st = null) {
    win.cancelAnimationFrame(animation);
    animation = 0;
    clearAnimationStyles();
    if (disposed || !panelVisible || doc.hidden || motion.matches || playback.phase !== 'playing' || !(st || api.getState()).general.waveformEnabled) return;
    // The waves are looked up a few times a second, restricted to visible nodes only (hidden views are never touched).
    let before = 0;
    animateLooked = -1e9;
    const draw = time => {
      if (time - before > 32) {
        const levels = api.levels();
        if (time - animateLooked > 400) {
          const now = [...mount.querySelectorAll('.island-wave .wave i,.live-wave .wave i,[data-state=playing] .wave i')].filter(isNodeVisible);
          for (const bar of activeBars) if (!now.includes(bar)) bar.style.removeProperty('transform');
          const nextVizs = [...mount.querySelectorAll('.visualizer')].filter(isNodeVisible);
          for (const viz of activeVizs) if (!nextVizs.includes(viz)) for (const bar of viz.children) bar.style.removeProperty('transform');
          const nextPortraits = [...mount.querySelectorAll('.portrait')].filter(isNodeVisible);
          for (const el of activePortraits) if (!nextPortraits.includes(el)) el.style.removeProperty('--level');
          activeBars = now; activeVizs = nextVizs; activePortraits = nextPortraits; animateLooked = time;
        }
        activeBars.forEach((bar, i) => bar.style.transform = 'scaleY(' + (.2 + .8 * (levels[i % 5] || 0)) + ')');
        for (const viz of activeVizs) {
          const bars = viz.children, n = bars.length;
          for (let i = 0; i < n; i++) {
            const envelope = .35 + .65 * Math.sin(Math.PI * (i + .5) / n);
            bars[i].style.transform = 'scaleY(' + (.08 + .92 * envelope * (levels[Math.floor(i * 5 / n)] || 0)) + ')';
          }
        }
        const average = levels.reduce((a, b) => a + b, 0) / (levels.length || 1);
        for (const el of activePortraits) el.style.setProperty('--level', average.toFixed(3));
        before = time;
      }
      animation = win.requestAnimationFrame(draw);
    };
    animation = win.requestAnimationFrame(draw);
  }
  function paintPlayback(state, st = null) {
    playback = state;
    const on = ACTIVE_PHASES.includes(state.phase);
    const island = $('.island');
    const islandActive = on && !!state.speaker;
    const eng = state.speaker ? engineOf(state.speaker) : 'none';
    if (island.hasAttribute('data-active') !== islandActive) island.toggleAttribute('data-active', islandActive);
    if (island.dataset.engine !== eng) island.dataset.engine = eng;
    const avatarText = (state.speaker || '').slice(0, 1);
    const islandAvatar = $('.island-avatar');
    if (islandAvatar.textContent !== avatarText) islandAvatar.textContent = avatarText;
    const titleText = on ? (state.phase === 'waiting' ? '等待 ' + state.speaker : state.speaker || '听取') : '';
    const islandTitle = $('.island-title');
    if (islandTitle.textContent !== titleText) islandTitle.textContent = titleText;
    const waveHidden = !on || state.phase === 'waiting';
    const islandWave = $('.island-wave');
    if (islandWave.hidden !== waveHidden) islandWave.hidden = waveHidden;
    const c = card();
    if (c.dataset.engine !== eng) c.dataset.engine = eng;
    const icAvatar = c.querySelector('.ic-avatar');
    const avatarKey = on && state.speaker ? `${state.speaker}|${eng}` : '';
    if (icAvatar && icAvatar.dataset.avatarKey !== avatarKey) {
      icAvatar.dataset.avatarKey = avatarKey;
      icAvatar.innerHTML = avatarKey ? avatar(state.speaker, eng, 40) : '';
    }
    if (!on || !state.speaker) closeCard();
    const islandLabel = on ? '查看 ' + state.speaker + ' 的播放状态' : '打开听取';
    if (island.getAttribute('aria-label') !== islandLabel) island.setAttribute('aria-label', islandLabel);
    if (!home.hidden) { renderWidgets('playing', st); today?.paint(['playing']); }
    else { homeWidgetsDirty = true; todayDirty = true; }
    const spText = state.speaker || '等待播放';
    const msgText = state.line?.translation || state.message || '点击台词开始';
    const iconKey = state.phase === 'playing' ? 'pause' : 'play';
    const toggleDisabled = !['playing', 'paused', 'generating'].includes(state.phase);
    for (const el of mount.querySelectorAll('[data-playing-speaker]')) if ((isNodeVisible(el) || c.contains(el)) && el.textContent !== spText) el.textContent = spText;
    for (const el of mount.querySelectorAll('[data-playing-message]')) if ((isNodeVisible(el) || c.contains(el)) && el.textContent !== msgText) el.textContent = msgText;
    for (const el of mount.querySelectorAll('[data-system=toggle]')) {
      if (!isNodeVisible(el) && !c.contains(el)) continue;
      if (el.dataset.iconKey !== iconKey) { el.dataset.iconKey = iconKey; el.innerHTML = icon(iconKey, true); }
      if (el.disabled !== toggleDisabled) el.disabled = toggleDisabled;
    }
    for (const [id, v] of views) {
      if (isVisible(id)) v.onPlayback?.(state);
      else v.onPlaybackHidden?.(state);
    }
    animate(st);
  }

  // ---------- Device & Control center ----------
  const device = createDeviceMonitor({
    win, mount, $, signal,
    isDisposed: () => disposed,
    onNetworkChange,
    getToday: () => today,
  });
  const {paintDevice} = device;
  const controlCenter = createControlCenter({
    win, doc, mount, screen, lockscreen, $, api, signal, motion, run, dialog,
    engineOf,
    getPreferences: () => preferences,
    getPlayback: () => playback,
    paintPlayback,
    paintDevice,
    isLocked: () => locked,
    isDisposed: () => disposed,
    isPanelVisible: () => panelVisible,
    getSheet: () => sheet,
    unlock,
    activePhases: ACTIVE_PHASES,
  });
  const {paintMusic, control, cancelGesture} = controlCenter;
  const edgeBack = installEdgeBack({
    win, doc, screen, frame, signal, motion,
    isDisposed: () => disposed,
    isPanelVisible: () => panelVisible,
    getActive: () => active,
    isLocked: () => locked,
    getSheet: () => sheet,
    onBack: () => back(),
  });
  function cancelHomeScroll() {
    if (homeScrollRaf) { win.cancelAnimationFrame(homeScrollRaf); homeScrollRaf = 0; }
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
        case 'control': if (controlCenter.canTapOpenControl()) control(); break;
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
  // Words typed into a box are not getting around by keys (a phone's own keyboard sends keys too): animations stay.
  doc.addEventListener('keydown', e => {
    if (!typing(e.target) || e.key === 'Tab' || e.key === 'Escape') doc.documentElement.dataset.keyboard = 'true';
    if (e.key === 'Escape') {
      if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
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
  doc.addEventListener('visibilitychange', () => { syncClockTimer(); if (doc.hidden) { cancelPreload(); cancelGesture(); edgeBack.cancel(); cancelHomeScroll(); if (active) { const view=views.get(active); (view?.suspend || view?.leave)?.call(view); } } else { if (panelVisible) clock(true); if (active && !locked && panelVisible) resumeActiveView(); schedulePreload(600); } animate(); }, {signal});
  media.addEventListener('change', theme, {signal});
  motion.addEventListener('change', () => { wallMotion(); animate(); }, {signal});

  const unsubscribe = api.subscribe(event => {
    if (disposed) return;
    if (event.type === 'playback') {
      // A failed play (试听, a line, a voice message) says why right where the user is, not only on the lock screen.
      if (event.phase === 'error' && lastPhase !== 'error') notify(event.message || '播放失败', {error: true});
      lastPhase = event.phase;
      paintPlayback(event);
    }
    if (event.type === 'settings') {
      const st = event.state || api.getState();
      const nextPartition = st.chat?.partition || 'none';
      if (nextPartition !== lastPartition) { lastPartition = nextPartition; spaceSeq++; }
      theme(st);
      if (!home.hidden) { renderWidgets(null, st); today?.paint(['cast', 'wallet']); }
      else { homeWidgetsDirty = true; todayDirty = true; }
      animate(st);
      wallMotion(st);
      quietly(() => refreshAvatars(st));
      views.get('listen')?.onSettings?.();
    }
    if (event.type === 'phone') run(() => appearance(event.preferences));
    if (['chat', 'library', 'space', 'partition', 'journal', 'story'].includes(event.type)) todayLater();
    if (event.type === 'library') {
      if (event.collection === 'photos') today?.albumChanged();
      if (event.collection === 'cache') { views.get('listen')?.onCacheChange?.(); views.get('chat')?.onCacheChange?.(); }
      const key = ({favorites: 'library', cache: 'library', photos: 'gallery', notes: 'notes', books: 'picbook'})[event.collection];
      if (key) dispatchViewEvent(key, {requireActive: true, dirtyKind: 'refresh', onVisible: v => v.refresh?.()});
    }
    if (event.type === 'albums') {
      dispatchViewEvent('gallery', {requireActive: true, dirtyKind: 'refresh', onVisible: v => v.refresh?.()});
      dispatchViewEvent('draw', {dirtyKind: 'albums', onVisible: v => v.onAlbums?.()});
    }
    if (event.type === 'audio-ready') {
      const listenView = views.get('listen');
      if (listenView) (listenView.onAudioReady ? listenView.onAudioReady(event) : isVisible('listen') && listenView.onPlayback?.(api.status()));
      views.get('chat')?.onAudioReady?.(event);
    }
    if (event.type === 'draw') {
      dispatchViewEvent('draw', {
        mode: 'state_only_then_dirty',
        dirtyKind: 'refresh',
        shouldMarkDirty: Boolean(event.subscription || event.queue || event.vibes),
        onVisible: v => v.onDraw?.(event, {visible: true}),
        onHidden: v => v.onDraw?.(event, {visible: false}),
      });
    }
    if (event.type === 'logs') dispatchViewEvent('logs', {dirtyKind: 'logs', onVisible: v => v.onLogs?.()});
    if (event.type === 'assistant') run(() => views.get('assistant')?.onAssistant?.(event));
    if (event.type === 'music') { dispatchViewEvent('music', {dirtyKind: 'music', onVisible: v => v.onMusic?.(event)}); paintMusic(); }
    if (event.type === 'wardrobe') dispatchViewEvent('wardrobe', {dirtyKind: 'refresh', onVisible: v => v.onWardrobe?.(event)});
    if (event.type === 'generator') dispatchViewEvent('generator', {dirtyKind: 'refresh', onVisible: v => v.onGenerator?.(event)});
    if (event.type === 'theater') dispatchViewEvent('generator', {dirtyKind: 'refresh', onVisible: v => v.onTheater?.(event)});
    if (event.type === 'balance') {
      const eng = event?.engine ? String(event.engine) : '';
      const sid = eng === 'custom' && event?.setId ? String(event.setId) : '';
      dispatchViewEvent('engines', {
        mode: 'keyed_dirty',
        dirtyKind: 'balance',
        key: eng === 'custom' ? `custom:${sid}` : (eng || '*'),
        payload: {engine: eng, ...(sid ? {setId: sid} : {}), stale: true},
        onVisible: v => v.onBalance?.(event),
      });
    }
    if (event.type === 'chat') { run(() => views.get('chat')?.onChat?.(event)); countUnread(); if (event.incoming && panelVisible && !doc.hidden && !(isVisible('chat') && views.get('chat')?.showing?.() === event.threadId)) notify(`${event.incoming.from}：${event.incoming.kind === 'text' ? event.incoming.text : '发来' + (event.incoming.count > 1 ? ` ${event.incoming.count} 条` : '一条') + '消息'}`.slice(0, 80), {tap: () => { open('chat'); withView('chat', v => v.openThread?.(event.threadId)); }}); }
    if (event.type === 'moments') { views.get('chat')?.onMoments?.(event); countMoments(); }
    if (event.type === 'call') calls.update(event.call);
    if (event.type === 'forum' || event.type === 'peek' || event.type === 'bookshelf') { dispatchViewEvent(event.type, {requireActive: true, dirtyKind: 'refresh', onVisible: v => v.refresh?.()}); }
    // 分区: another card was opened in the tavern; the open app and the badges follow it.
    if (event.type === 'partition') { spaceSeq++; if (active) dispatchViewEvent(active, {dirtyKind: 'refresh', onVisible: v => v.refresh?.()}); countUnread(); countMoments(); }
    if (event.type === 'space') { spaceSeq++; run(refreshAvatars); if (active) dispatchViewEvent(active, {dirtyKind: 'refresh', onVisible: v => v.refresh?.()}); countUnread(); countMoments(); }
    if (event.type === 'sync') {
      dispatchViewEvent('settings', {dirtyKind: 'sync', onVisible: v => v.onSync?.()});
      dispatchViewEvent('engines', {dirtyKind: 'sync', onVisible: v => v.onSync?.()});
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
    if (!visible) { cancelPreload(); cancelWanted(); cancelGesture(); edgeBack.cancel(); cancelHomeScroll(); closeSheets(); if (active) { const view = views.get(active); (view?.suspend || view?.leave)?.call(view); } }
    else if (takeDraw()) { /* opened from a chat picture */ }
    else if (takeThread()) { /* opened from a message card */ }
    else if (takeApp()) { /* opened from the music island */ }
    else if (preferences?.lockOnOpen && !api.pendingRole()) lock();
    else if (reopening && !preserveView && !preferences?.lockOnOpen && !api.pendingRole()) { unlock(); showHome(true); }
    else if (active && !locked && !doc.hidden) resumeActiveView();
    if (visible) schedulePreload(600);
    syncClockTimer();
    animate();
  };
  function dispose() {
    if (disposed) return;
    disposed = true;
    cancelPreload();
    cancelWanted();
    pendingViewCallbacks.clear();
    unsubscribe();
    controller.abort();
    closeSheets();
    inert.dispose();
    for (const v of views.values()) v.dispose();
    calls.dispose();
    appear.dispose();
    win.clearInterval(clockTimer); clockTimer = 0; win.clearTimeout(todayTimer);
    today?.dispose();
    win.clearTimeout(toastTimer);
    win.clearTimeout(openTimer);
    win.clearTimeout(unreadTimer); win.clearTimeout(freshTimer);
    dirtyViews.clear();
    dirtyKeyed.clear();
    win.cancelAnimationFrame(animation);
    animation = 0;
    clearAnimationStyles();
    cancelHomeScroll();
    cancelGesture();
    edgeBack.cancel();
    if (viewportRaf) { win.cancelAnimationFrame(viewportRaf); viewportRaf = 0; }
    win.stTtsOpenRole = previousOpenRole;
    win.stTtsOpenApp = previousOpenApp;
    win.stTtsPanelVisibility = previousVisibility;
    win.stTtsOpenDraw = previousOpenDraw;
    win.stTtsOpenThread = previousOpenThread;
    if (win.stTtsBack) delete win.stTtsBack;
  }
  win.addEventListener('pagehide', dispose, {signal});
  today = todayPage({doc, win, api, open, confirm, dialog, notify, signal, engineOf, appIcon, playback: () => playback, battery: () => device.battery(),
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
  // Once the phone is up, warm dock apps in idle moments while visible on Home (pauses when closed/hidden/locked/in-app).
  ready.then(() => { if (disposed) return; readyDone = true; schedulePreload(800); });
  return {ready, open, home: showHome, back, lock, unlock, dispose, views, loadApps: () => Promise.all(Object.keys(LOADERS).map(loadApp)), get active() { return active; }, get locked() { return locked; }};
}

if (typeof window !== 'undefined' && window.document.getElementById('root')) {
  try { window.stTtsPhone = createPhoneApp({window, api: connectBackend()}); }
  catch (error) {
    const el = window.document.querySelector('.startup');
    if (el) { el.textContent = error.message; el.setAttribute('role', 'alert'); }
  }
}

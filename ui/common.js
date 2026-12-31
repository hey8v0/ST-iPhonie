import {icon, spark} from './icons.js';
import {plainImage} from '../download.js';
import {allocateBuiltinAvatar, builtinAvatarUrl} from '../core/builtin-avatars.js';

export const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
export const engines = {fish: 'Fish Audio', mini: 'MiniMax', eleven: 'ElevenLabs', mimo: '小米 MiMo', doubao: '豆包语音', custom: '自己的接口'};
import {LANGUAGES, customLanguages} from '../core/languages.js';
export const languages = LANGUAGES;
/** Languages typed in by the user anywhere in the settings (default language and every role), for the chip list. */
export const typedLanguages = state => customLanguages([state.general?.defaultLanguage, ...(state.routes || []).map(r => r.language)]);
export const languageName = code => languages.find(([value]) => value === code)?.[1] || code;
export const size = bytes => bytes < 1024 * 1024 ? Math.round(bytes / 1024) + ' KB' : bytes < 1024 ** 3 ? (bytes / 1024 / 1024).toFixed(1) + ' MB' : (bytes / 1024 ** 3).toFixed(1) + ' GB';

// style: primary | secondary | danger | text-button | chip-button
export const btn = (action, text, style = 'secondary', attrs = '') => `<button type="button" class="${style}" data-action="${action}" ${attrs}>${text}</button>`;
export const help = text => `<button type="button" class="info" data-help="${esc(text)}" aria-label="查看说明">i</button>`;
export const field = (label, control, info = '') => `<div class="field"><span>${esc(label)}${info ? help(info) : ''}</span>${control.replace(/aria-label="[^"]*"/, 'aria-label="' + esc(label) + '"')}</div>`;
export const input = (key, value = '', type = 'text', attrs = '') => `<input data-field="${esc(key)}" aria-label="${esc(key)}" type="${type}" value="${esc(value)}" ${attrs}>`;
export const select = (key, value, choices, attrs = '') => `<span class="select"><select data-field="${esc(key)}" aria-label="${esc(key)}" ${attrs}>${choices.map(([v, t, disabled]) => `<option value="${esc(v)}" ${String(value) === String(v) ? 'selected' : ''} ${disabled ? 'disabled' : ''}>${esc(t)}</option>`).join('')}</select></span>`;
export const textArea = (key, value, attrs = '') => `<textarea data-field="${esc(key)}" aria-label="${esc(key)}" ${/\brows=/.test(attrs) ? '' : 'rows="5" '}${attrs}>${esc(value)}</textarea>`;
export const toggle = (key, label, value, info = '', {disabled = false} = {}) => `<div class="setting-row"><span class="switch-label">${esc(label)}${info ? help(info) : ''}</span><input class="switch" aria-label="${esc(label)}" type="checkbox" data-field="${esc(key)}" ${value ? 'checked' : ''}${disabled ? ' disabled' : ''}></div>`;
export const empty = (title, detail = '', art = 'music') => `<div class="empty">${icon(art)}<h2>${esc(title)}</h2>${detail ? `<p>${esc(detail)}</p>` : ''}</div>`;

// Page title: small English eyebrow, a big title with a marker underline, and optional actions.
export const heading = (title, actions = '', eyebrow = '') => `<header class="page-heading"><div>${eyebrow ? `<span class="eyebrow">${esc(eyebrow)}</span>` : ''}<h1><span>${esc(title)}</span>${spark()}</h1></div>${actions ? `<div class="heading-actions">${actions}</div>` : ''}</header>`;
/** Copies text: the clipboard API where the page may use it, else the old selection copy (LAN http addresses). */
export async function copyText(win, text) {
  if (typeof win === 'string' && text && typeof text === 'object') [win, text] = [text, win];
  const targetWin = win?.document ? win : (win?.win?.document ? win.win : globalThis.window);
  const str = String(text ?? '');
  try { if (targetWin?.navigator?.clipboard?.writeText) { await targetWin.navigator.clipboard.writeText(str); return true; } } catch { /* tried the old way below */ }
  const doc = targetWin?.document;
  if (!doc?.createElement || !doc.body) return false;
  const box = doc.createElement('textarea');
  box.value = str; box.setAttribute('readonly', ''); box.style.cssText = 'position:fixed;top:-1000px;opacity:0';
  doc.body.append(box); box.select();
  let done = false;
  try { done = doc.execCommand('copy'); } catch { done = false; }
  box.remove();
  return done;
}
export const groupTitle = (title, extra = '') => `<div class="group-title"><span>${esc(title)}</span>${extra}</div>`;
/**
 * The 「⋯」 of a page: what is not used every time, as a sheet of rows. items: [{key, icon, label, note, danger}] (falsy
 * ones are left out). Resolves to the key tapped, or null when the sheet is closed.
 */
export function menu(ctx, title, items, options) {
  return new Promise(resolve => {
    let picked = null;
    const d = ctx.dialog(title, `<div class="pick-list">${items.filter(Boolean).map(x => `<button type="button" class="list-row${x.danger ? ' danger-row' : ''}" data-menu="${esc(x.key)}">${icon(x.icon || 'next')}<span><strong>${esc(x.label)}</strong>${x.note ? `<small>${esc(x.note)}</small>` : ''}</span></button>`).join('')}</div>`, options);
    d.onClose(() => resolve(picked));
    d.body.addEventListener('click', e => { const key = e.target.closest('[data-menu]')?.dataset.menu; if (key) { picked = key; d.close(key); } });
  });
}

// A skewed name plate; engine colour comes from the nearest data-engine ancestor.
export const plate = (text, attrs = '') => `<span class="plate" ${attrs}><span>${esc(text)}</span></span>`;
// Pictures for avatars, by name ('me' for the user): filled by the phone from the user's choices and the tavern's own
// avatars (ui/phone.js refreshAvatars). When no explicit picture exists and built-in default avatars are on, a sticky
// non-repeating universal avatar is allocated per chat environment; otherwise the first letter is shown.
const avatarPictures = new Map();
const avatarBuiltinState = {enabled: true, envKey: 'default', textOnly: new Set(), reservedIds: new Set()};
const AVATAR_PLACEHOLDERS = new Set(['?', '…', '...', '听', 'TA']);
export function setAvatarPictures(map) { avatarPictures.clear(); for (const [k, v] of Object.entries(map || {})) if (v) avatarPictures.set(k, v); }
export function setAvatarBuiltinConfig({enabled = true, envKey = 'default', textOnly = [], reservedIds = []} = {}) {
  avatarBuiltinState.enabled = enabled !== false;
  avatarBuiltinState.envKey = String(envKey || 'default').trim() || 'default';
  avatarBuiltinState.textOnly = new Set(Array.isArray(textOnly) ? textOnly.filter(Boolean) : []);
  avatarBuiltinState.reservedIds = new Set(Array.isArray(reservedIds) ? reservedIds.filter(Boolean) : []);
}
export const avatarPicture = key => avatarPictures.get(key) || '';
export function resolveAvatarPicture(key, {kind = 'person', name = '', hint = ''} = {}) {
  const explicit = avatarPictures.get(key);
  if (explicit) return explicit;
  if (!avatarBuiltinState.enabled) return '';
  if (avatarBuiltinState.textOnly.has(key)) return '';
  const slot = String(key || name || '').trim();
  if (!slot || AVATAR_PLACEHOLDERS.has(slot)) return '';
  const id = allocateBuiltinAvatar(slot, {
    kind,
    name: String(name || slot).trim(),
    hint,
    envKey: avatarBuiltinState.envKey,
    reservedIds: avatarBuiltinState.reservedIds,
  });
  return id ? builtinAvatarUrl(id) : '';
}
export const avatar = (name, engine = 'none', size = 48, key = name, options = null) => {
  const picture = resolveAvatarPicture(key, options ? {kind: options.kind || 'person', name, hint: options.hint || ''} : {kind: 'person', name});
  const letter = esc(String(name || '?').trim().slice(0, 1) || '?');
  return `<span class="avatar${engine === 'none' ? ' none' : ''}${picture ? ' pic' : ''}" data-engine="${engine}" style="--s:${size}px">${picture ? `<img src="${esc(picture)}" alt="" loading="lazy" decoding="async" draggable="false">` : letter}</span>`;
};

/** Rows that keep who they are when a page is drawn again: they glide to their new places (FLIP), new ones fade in. */
const KEYED = '.sw-row[data-swipe],.conv[data-conv]:not(.sw-row .conv),.list-row[data-id],.list-row[data-name],.moment[data-id],.forum-card[data-id],[data-flip]';
const keyOf = el => el.dataset.swipe || el.dataset.conv || el.dataset.flip || (el.dataset.id ? el.className.split(' ')[0] + ':' + el.dataset.id : 'name:' + el.dataset.name);
const titleOf = root => root.querySelector('.page-heading h1')?.textContent || '';
/** A tap on something that goes back (the phone's back, a 返回 of the app's own) makes the next page come from the left. */
const BACKWARD = '[data-action$=back],[data-action^=back],[aria-label^="返回"],.nav-back';

const scrollSignature = el => `${el.tagName}|${el.getAttribute('role') || ''}|${el.getAttribute('aria-label') || ''}|${typeof el.className === 'string' ? el.className : ''}`;
const FAST_SCROLL_SKIP_MS = 140;

const HSCROLL_CANDIDATES = '.filter-row,.segmented,.tool-pages,.home-pages,.deco-row,.music-shelves,.bs-chips,.canvas-side,.story-tabs,.jn-tabs,.wd-tabs,.gen-tabs,.sd-tabs,.vibe-groups,[role="tablist"],[role="group"],[data-hscroll]';

/** Snapshots vertical + horizontal scroll positions (and open <details>) inside a container before an innerHTML redraw. */
export function captureScroll(container) {
  const inner = new Map(), hScroll = new Map();
  for (const el of container.querySelectorAll('[data-keep-scroll]')) {
    inner.set(el.dataset.keepScroll, {top: el.scrollTop, left: el.scrollLeft});
  }
  const byTag = new Map();
  for (const el of container.querySelectorAll(HSCROLL_CANDIDATES)) {
    if (!el.scrollLeft || el.hasAttribute('data-keep-scroll') || el.matches('input,textarea')) continue;
    const sig = scrollSignature(el);
    let list = byTag.get(sig);
    if (!list) {
      list = [...container.querySelectorAll(HSCROLL_CANDIDATES)].filter(x => !x.hasAttribute('data-keep-scroll') && !x.matches('input,textarea') && scrollSignature(x) === sig);
      byTag.set(sig, list);
    }
    const idx = list.indexOf(el);
    if (idx >= 0) hScroll.set(`${sig}#${idx}`, el.scrollLeft);
  }
  return {
    top: container.scrollTop,
    opened: [...container.querySelectorAll('details[open]')].map(el => el.dataset.group),
    inner,
    hScroll,
  };
}

/** Restores scroll positions captured by captureScroll without triggering a spurious fast-scroll popup. */
export function restoreScroll(container, saved, {restoreTop = true, restoreDetails = true} = {}) {
  const skipUntil = String(Date.now() + FAST_SCROLL_SKIP_MS);
  if (saved) {
    if (restoreDetails) {
      for (const el of container.querySelectorAll('details')) if (saved.opened?.includes(el.dataset.group)) el.open = true;
    }
    for (const el of container.querySelectorAll('[data-keep-scroll]')) {
      const pos = saved.inner?.get(el.dataset.keepScroll);
      if (!pos) continue;
      if (typeof pos === 'number') {
        if (el.scrollTop !== pos) { el.dataset.fastScrollSkipUntil = skipUntil; el.scrollTop = pos; }
      } else {
        if (el.scrollTop !== pos.top) { el.dataset.fastScrollSkipUntil = skipUntil; el.scrollTop = pos.top; }
        if (el.scrollLeft !== pos.left) el.scrollLeft = pos.left;
      }
    }
    if (saved.hScroll?.size) {
      const seen = new Map();
      for (const el of container.querySelectorAll(HSCROLL_CANDIDATES)) {
        if (el.hasAttribute('data-keep-scroll') || el.matches('input,textarea')) continue;
        const sig = scrollSignature(el);
        const idx = seen.get(sig) || 0;
        seen.set(sig, idx + 1);
        const left = saved.hScroll.get(`${sig}#${idx}`);
        if (left !== undefined && el.scrollLeft !== left) el.scrollLeft = left;
      }
    }
  }
  if (restoreTop) {
    const nextTop = saved?.top ?? 0;
    if (container.scrollTop !== nextTop) {
      container.dataset.fastScrollSkipUntil = skipUntil;
      container.scrollTop = nextTop;
    }
  }
}

const actionDoneTimers = new WeakMap();
/** Briefly marks a button as completed after an async action genuinely succeeds. */
export function markActionDone(el, {win = el?.ownerDocument?.defaultView, duration = 1400} = {}) {
  if (!el || !el.isConnected) return;
  const prev = actionDoneTimers.get(el);
  if (prev) win?.clearTimeout?.(prev);
  el.dataset.actionDone = 'true';
  const timer = win?.setTimeout?.(() => {
    actionDoneTimers.delete(el);
    if (el.isConnected && el.dataset.actionDone === 'true') delete el.dataset.actionDone;
  }, duration);
  if (timer) actionDoneTimers.set(el, timer);
}

const imageSwapTokens = new WeakMap();
/**
 * Decode-before-swap helper: keeps the existing image on screen while pre-decoding `url`, and guarantees that stale
 * slower decode tasks never overwrite a newer assignment on the same `<img>`.
 */
export function swapImageDecoded(win, img, url, {alt, onReady} = {}) {
  if (!img) return Promise.resolve(false);
  const token = (imageSwapTokens.get(img) || 0) + 1;
  imageSwapTokens.set(img, token);
  const commit = () => {
    if (imageSwapTokens.get(img) !== token || !img.isConnected) return false;
    if (img.getAttribute('src') !== url) img.src = url;
    if (alt !== undefined) img.alt = alt;
    img.hidden = false;
    onReady?.(img);
    return true;
  };
  if (!url) return Promise.resolve(false);
  if (img.getAttribute('src') === url && img.complete) return Promise.resolve(commit());
  const ImgCtor = win?.Image;
  if (typeof ImgCtor !== 'function') return Promise.resolve(commit());
  try {
    const pre = new ImgCtor();
    pre.src = url;
    if (typeof pre.decode === 'function') {
      return pre.decode().then(() => commit(), () => commit());
    }
    return Promise.resolve(commit());
  } catch {
    return Promise.resolve(commit());
  }
}

export function createView(ctx, name) {
  const root = ctx.doc.createElement('section');
  root.className = 'view';
  root.dataset.app = name;
  const controller = new ctx.win.AbortController();
  const failed = error => { try { ctx.api.reportDiagnostic?.('应用 · ' + name, error); } catch {} ctx.notify(error.message, {error: true, logged: true}); };
  let disposed = false, backAt = 0, drawnPath = [];
  const parentPositions = new Map();
  // ---------- motion between drawings of the page ----------
  const motionMode = () => {
    if (ctx.win.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return 'reduce';
    const m = ctx.doc.documentElement.dataset.motion;
    return m === 'reduce' || m === 'light' ? m : 'full';
  };
  const motionOn = () => typeof root.animate === 'function' && motionMode() !== 'reduce' && root.isConnected;
  const isRowInView = (rect, box) => !box?.height || (rect.bottom >= box.top - 40 && rect.top <= box.bottom + 40);
  root.addEventListener('click', e => { if (e.target.closest?.(BACKWARD)) backAt = Date.now(); }, {capture: true, signal: controller.signal});
  function measure() {
    const rows = new Map(), box = root.getBoundingClientRect();
    for (const el of root.querySelectorAll(KEYED)) {
      const k = keyOf(el);
      if (rows.has(k)) continue;
      const r = el.getBoundingClientRect();
      if (!isRowInView(r, box)) continue;
      rows.set(k, r);
      if (rows.size > 60) break;
    }
    return rows;
  }
  /** Another page (its title changed): it slides in, from the left when going back. The same page: visible rows glide. */
  function settleMotion(before, title) {
    const mode = motionMode();
    if (mode === 'reduce') return;
    const light = mode === 'light';
    const now = titleOf(root), screen = root.closest('.screen'), phoneBack = Number(screen?.dataset.navBack || 0);
    if (title && now && title !== now) {
      const dir = Date.now() - Math.max(backAt, phoneBack) < 600 ? -1 : 1;
      root.animate([{transform: `translateX(${dir * (light ? 16 : 34)}px)`, opacity: light ? .65 : .35}, {transform: 'none', opacity: 1}], {duration: light ? 180 : 340, easing: 'cubic-bezier(.2,.9,.25,1)'});
      return;
    }
    // The first drawing of an app comes in with its own entrance. A page with no title (聊天's list) is the same page if it still has rows it had.
    if (!title && ![...root.querySelectorAll(KEYED)].some(el => before.has(keyOf(el)))) return;
    let moved = 0;
    const fresh = [], glides = [], box = root.getBoundingClientRect();
    // Every visible row is measured first, then the ones that moved are set going: off-screen rows are skipped.
    for (const el of root.querySelectorAll(KEYED)) {
      const rect = el.getBoundingClientRect();
      if (!isRowInView(rect, box)) continue;
      const was = before.get(keyOf(el));
      if (!was) { fresh.push(el); continue; }
      const dy = was.top - rect.top;
      if (Math.abs(dy) > 1 && moved++ < 60) glides.push([el, dy]);
    }
    const glideDur = light ? 200 : 420;
    const glideEase = light ? 'cubic-bezier(.23,1,.32,1)' : 'cubic-bezier(.2,1.15,.3,1)';
    for (const [el, dy] of glides) el.animate([{transform: `translateY(${dy}px)`}, {transform: 'none'}], {duration: glideDur, easing: glideEase});
    // Rows that came (a new message, a song added): only a few visible rows, not a whole new list.
    if (fresh.length && fresh.length <= 6) fresh.forEach((el, i) => el.animate([{opacity: 0, transform: light ? 'translateY(4px)' : 'translateY(10px) scale(.98)'}, {opacity: 1, transform: 'none'}], {duration: light ? 170 : 320, delay: light ? 0 : i * 40, easing: 'cubic-bezier(.2,.9,.25,1)', fill: 'backwards'}));
  }
  let isComposing = false, pendingDraw = null;
  const escAttr = v => (typeof ctx.win?.CSS?.escape === 'function' ? ctx.win.CSS.escape(String(v)) : (typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(String(v)) : String(v).replace(/["\\]/g, '\\$&')));
  root.addEventListener('compositionstart', () => { isComposing = true; }, {signal: controller.signal});
  root.addEventListener('focusout', () => { isComposing = false; }, {signal: controller.signal});
  root.addEventListener('compositionend', () => {
    isComposing = false;
    if (!pendingDraw || disposed) return;
    const queued = pendingDraw;
    // Defer via microtask so all view.on('compositionend') handlers run on the live input BEFORE any queued redraw,
    // and preserve the newly committed IME value if the app did not already issue its own fresher draw().
    queueMicrotask(() => {
      if (disposed || isComposing || pendingDraw !== queued) return;
      pendingDraw = null;
      const doc = root.ownerDocument;
      const activeEl = root.contains(doc.activeElement) ? doc.activeElement : null;
      const isText = activeEl && (/^(text|url|search|password)$/.test(activeEl.type) || activeEl.tagName === 'TEXTAREA');
      const liveValue = isText ? activeEl.value : null;
      const liveFocus = activeEl?.dataset?.field
        ? `[data-field="${escAttr(activeEl.dataset.field)}"]`
        : activeEl?.dataset?.param
          ? `[data-param="${escAttr(activeEl.dataset.param)}"]`
          : activeEl?.hasAttribute?.('data-role-search')
            ? '[data-role-search]'
            : '';
      const liveSel = isText ? (() => {
        try { return { start: activeEl.selectionStart, end: activeEl.selectionEnd, dir: activeEl.selectionDirection || 'none' }; }
        catch { return null; }
      })() : null;
      view.draw(queued[0], queued[1]);
      if (liveValue !== null && liveFocus) {
        const again = root.querySelector(liveFocus);
        if (again && (/^(text|url|search|password)$/.test(again.type) || again.tagName === 'TEXTAREA') && again.value !== liveValue) {
          again.value = liveValue;
          try {
            const len = again.value.length;
            const s0 = Number.isInteger(liveSel?.start) ? Math.min(len, Math.max(0, liveSel.start)) : len;
            const s1 = Number.isInteger(liveSel?.end) ? Math.min(len, Math.max(s0, liveSel.end)) : len;
            again.setSelectionRange(s0, s1, liveSel?.dir || 'none');
          } catch { /* not a text box */ }
        }
      }
    });
  }, {signal: controller.signal});
  const view = {
    root,
    back: null,
    // Apps with subpages can supply the current path, from the list to its active child.
    pagePath: null,
    refresh() {},
    dispose() { disposed = true; pendingDraw = null; controller.abort(); },
    get disposed() { return disposed; },
    // Replaces the view content while keeping scroll position, open <details> groups, selection/caret, and the scroll of
    // inner lists marked data-keep-scroll.
    draw(html, restore) {
      const doc = root.ownerDocument;
      if (isComposing && root.contains(doc.activeElement)) {
        pendingDraw = [html, restore];
        return;
      }
      pendingDraw = null;
      const path = view.pagePath?.() ?? [];
      let shared = 0;
      while (shared < Math.min(path.length, drawnPath.length) && path[shared] === drawnPath[shared]) shared++;
      const samePage = shared === drawnPath.length && shared === path.length;
      const position = captureScroll(root);
      if (!samePage) {
        if (shared === drawnPath.length) parentPositions.set(shared, position);
        drawnPath = path;
      }
      const saved = samePage ? position : shared === path.length ? parentPositions.get(shared) : null;
      if (!samePage) for (const depth of parentPositions.keys()) if (depth > shared || depth === path.length) parentPositions.delete(depth);
      const active = samePage && root.contains(doc.activeElement) ? doc.activeElement : null;
      // The box being typed in stays the one with the cursor and selection range preserved.
      const focus = active?.dataset.field
        ? `[data-field="${escAttr(active.dataset.field)}"]`
        : active?.dataset.param
          ? `[data-param="${escAttr(active.dataset.param)}"]`
          : active?.hasAttribute?.('data-role-search')
            ? '[data-role-search]'
            : '';
      const isTextControl = active && (/^(text|url|search|password)$/.test(active.type) || active.tagName === 'TEXTAREA');
      let sel = null;
      if (isTextControl) {
        try { sel = {start: active.selectionStart, end: active.selectionEnd, dir: active.selectionDirection || 'none'}; } catch { sel = null; }
      }
      const before = motionOn() ? measure() : null, title = before ? titleOf(root) : '';
      const wasEmpty = samePage && root.querySelector('.empty');
      root.innerHTML = html;
      if (!wasEmpty) for (const empty of root.querySelectorAll('.empty')) empty.setAttribute('data-empty-enter', '');
      restore?.(root);
      if (before) settleMotion(before, title);
      restoreScroll(root, saved);
      const again = focus && root.querySelector(focus);
      if (again && again !== doc.activeElement) {
        again.focus({preventScroll: true});
        if (/^(text|url|search|password)$/.test(again.type) || again.tagName === 'TEXTAREA') {
          try {
            const len = again.value.length;
            const s0 = Number.isInteger(sel?.start) ? Math.min(len, Math.max(0, sel.start)) : len;
            const s1 = Number.isInteger(sel?.end) ? Math.min(len, Math.max(s0, sel.end)) : len;
            again.setSelectionRange(s0, s1, sel?.dir || 'none');
          } catch { /* not a text box */ }
        }
      }
    },
    on(type, selector, fn) {
      root.addEventListener(type, event => {
        const el = event.target.closest(selector);
        if (!el || !root.contains(el)) return;
        if (type === 'click') event.preventDefault();
        try {
          const result = fn(el, event);
          if (result?.catch) result.catch(failed);
        } catch (error) { failed(error); }
      }, {signal: controller.signal});
    },
    async busy(el, task, {done = false} = {}) {
      if (el.disabled) return;
      el.disabled = true;
      el.setAttribute('aria-busy', 'true');
      delete el.dataset.actionDone;
      let ok = false;
      try {
        const res = await task();
        ok = res !== false;
        return res;
      } finally {
        el.disabled = false;
        el.removeAttribute('aria-busy');
        if (done && ok && el.isConnected) markActionDone(el, {win: ctx.win});
      }
    }
  };
  view.on('click', '[data-help]', el => ctx.help(el.dataset.help));
  bindCombos(root, controller.signal);
  return view;
}

// A browser <datalist> only lists the entries that match what is already typed (with "ja" in the box it shows only
// 日语), so the language box has its own list: every language as a chip under the box, opened by tapping the box or ▾.
// A language not in the list is simply typed in the box (粤语, 上海话, Cantonese…); while typing, the first chip offers to
// use exactly what was typed, and languages typed before come back as chips marked 自定义.
export function languageField(key, value, inherit = true, typed = []) {
  const chip = (v, t, note = v) => `<button type="button" class="combo-chip" data-combo-value="${esc(v)}" aria-pressed="${String(value) === v}">${esc(t)}${note ? `<small>${esc(note)}</small>` : ''}</button>`;
  const chips = languages.filter(([v]) => v || inherit).map(([v, t]) => chip(v, t)).join('') + typed.map(v => chip(v, v, '自定义')).join('');
  const control = `<span class="combo">${input(key, value, 'text', `placeholder="${inherit ? '留空跟随默认，也可以直接打字' : '选一个，或直接打字，比如 粤语'}" autocomplete="off"`)}<button type="button" class="combo-open" data-combo-open aria-expanded="false" aria-label="展开全部语言">${icon('down')}</button></span><span class="combo-menu" role="group" aria-label="全部语言" hidden><button type="button" class="combo-chip combo-typed" data-combo-value="" hidden></button>${chips}</span>`;
  return field('台词语言', control, '列表里没有的语言，直接在框里打字就行，比如 粤语、上海话、Cantonese，模型会照着写台词。角色留空时用默认台词语言。ElevenLabs 只认语言代码（如 ja、yue），写成名字时它会自己听出来。');
}
/** The language box's list: on a view's root (createView does it), or a sheet's body (with a signal that ends with it). */
export function bindCombos(root, signal) {
  const menuOf = el => el.closest('.field')?.querySelector('.combo-menu');
  const show = (field, open, filter = '') => {
    const menu = field.querySelector('.combo-menu'), box = field.querySelector('.combo input');
    if (!menu || !box) return;
    menu.hidden = !open;
    field.querySelector('[data-combo-open]')?.setAttribute('aria-expanded', String(open));
    const q = filter.trim().toLowerCase(), own = menu.querySelector('.combo-typed');
    for (const chip of menu.querySelectorAll('[data-combo-value]:not(.combo-typed)')) {
      chip.hidden = !!q && !chip.textContent.toLowerCase().includes(q);
      chip.setAttribute('aria-pressed', String(chip.dataset.comboValue === box.value.trim()));
    }
    // What was typed, when it is not one of the chips: 用「粤语」.
    const exact = [...menu.querySelectorAll('[data-combo-value]:not(.combo-typed)')].some(chip => chip.dataset.comboValue.toLowerCase() === q || chip.firstChild?.textContent.toLowerCase() === q);
    if (own) {
      own.hidden = !q || exact;
      own.dataset.comboValue = filter.trim();
      own.textContent = `用「${filter.trim()}」`;
    }
  };
  root.addEventListener('focusin', e => { if (e.target.matches('.combo input')) show(e.target.closest('.field'), true); }, {signal});
  root.addEventListener('click', e => {
    const opener = e.target.closest('[data-combo-open]'), pick = e.target.closest('[data-combo-value]');
    if (opener) { const f = opener.closest('.field'); show(f, menuOf(opener).hidden); return; }
    if (e.target.matches('.combo input')) { show(e.target.closest('.field'), true); return; }
    if (!pick) return;
    const f = pick.closest('.field'), box = f.querySelector('.combo input');
    box.value = pick.dataset.comboValue;
    for (const type of ['input', 'change']) box.dispatchEvent(new box.ownerDocument.defaultView.Event(type, {bubbles: true}));
    show(f, false);
  }, {signal});
  // Typing narrows the list; a value already chosen (like "ja") still opens the whole list.
  root.addEventListener('input', e => { if (e.target.matches('.combo input') && e.target.ownerDocument.activeElement === e.target) show(e.target.closest('.field'), true, e.target.value); }, {signal});
  root.addEventListener('keydown', e => { if (e.key === 'Escape' && e.target.closest('.combo')) { const f = e.target.closest('.field'); if (!menuOf(e.target).hidden) { e.stopPropagation(); show(f, false); } } }, {signal});
  root.ownerDocument.addEventListener('pointerdown', e => {
    // (引擎's model lists look like these menus but stay open, and sit outside any field.)
    for (const menu of root.querySelectorAll('.combo-menu:not([hidden])')) { const field = menu.closest('.field'); if (field && !field.contains(e.target)) show(field, false); }
  }, {signal});
}

const drawn = f => /^image\/(png|webp)/.test(f?.blob?.type || '');
/**
 * 下载 pictures: 原图 keeps what they were drawn with (dropped into NovelAI it reads back the prompt), 不带生成信息
 * makes JPGs without it, to give away. files: [{blob, name}]; null when the choice was closed. JPGs are asked nothing.
 */
export async function pictureCopies(ctx, files) {
  if (!files.some(drawn)) return files;
  const pick = await menu(ctx, '下载哪种？', [
    {key: 'original', icon: 'image', label: '原图', note: '带着生成信息，拖进 NovelAI 能读出提示词和参数'},
    {key: 'plain', icon: 'lock', label: '不带生成信息', note: '转成 JPG 再下载，别人拿到也读不出提示词'}]);
  if (pick !== 'plain') return pick ? files : null;
  return Promise.all(files.map(async f => drawn(f) ? {...f, blob: await plainImage(ctx.doc, f.blob)} : f));
}

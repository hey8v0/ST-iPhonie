// What the games share: best scores (this browser), the theme's colours for drawing, swipes and the arrow pad, canvases
// sharp on any screen, and a loop that stops when the game is left.

const KEY = 'st-iphonie-games';
const SAVE_PREFIX = 'st-iphonie-game:';
/** Best scores and saved games, per browser (only a convenience: a private window keeps none).
 *  Each game's active board snapshot is stored under its own key (`st-iphonie-game:<id>`) so saving one move never
 *  re-serializes all games into a single giant localStorage write. */
export function store(win, report = () => {}) {
  // A storage that fails is told once (to the 日志), not on every move.
  let readFailed = false, writeFailed = false;
  let lastRaw = null, cached = null;
  const savedCache = new Map();
  const read = () => {
    try {
      const raw = win.localStorage.getItem(KEY) || '{}';
      if (cached && raw === lastRaw) return cached;
      const value = JSON.parse(raw) || {};
      lastRaw = raw; cached = value; readFailed = false;
      return value;
    } catch (error) {
      if (!readFailed) { readFailed = true; report({kind: '小游戏存档读取', message: error.message}); }
      return {};
    }
  };
  const write = all => {
    try {
      const raw = JSON.stringify(all);
      if (raw === lastRaw && !writeFailed) return;
      win.localStorage.setItem(KEY, raw);
      lastRaw = raw; cached = all; writeFailed = false;
    } catch (error) {
      if (!writeFailed) { writeFailed = true; report({kind: '小游戏存档保存', message: error.message}); }
    }
  };
  const readSaved = id => {
    try {
      const raw = win.localStorage.getItem(SAVE_PREFIX + id);
      if (raw !== null) {
        const prev = savedCache.get(id);
        if (prev && prev.raw === raw) return prev.val;
        const val = JSON.parse(raw);
        savedCache.set(id, {raw, val});
        return val;
      }
    } catch (error) {
      if (!readFailed) { readFailed = true; report({kind: '小游戏存档读取', message: error.message}); }
    }
    return read()[id]?.saved || null;
  };
  const writeSaved = (id, state) => {
    try {
      if (state) {
        const raw = JSON.stringify(state);
        const prev = savedCache.get(id);
        if (prev && prev.raw === raw && !writeFailed) return;
        win.localStorage.setItem(SAVE_PREFIX + id, raw);
        savedCache.set(id, {raw, val: state});
      } else {
        savedCache.delete(id);
        win.localStorage.removeItem(SAVE_PREFIX + id);
      }
      writeFailed = false;
    } catch (error) {
      if (!writeFailed) { writeFailed = true; report({kind: '小游戏存档保存', message: error.message}); }
    }
  };
  return {
    best: id => Number(read()[id]?.best) || 0,
    // One storage read for the entire shelf, even with large saved boards.
    summary(ids) {
      const all = read();
      return new Map(ids.map(id => {
        const meta = all[id];
        const record = {best: Number(meta?.best) || 0, saved: !!(meta?.has || meta?.saved)};
        if (Number.isFinite(meta?.lastPlayed)) record.lastPlayed = meta.lastPlayed;
        return [id, record];
      }));
    },
    /** Keeps the score when it beats the best; true when it did. lower: smaller is better (times, moves). */
    offer(id, score, {lower = false} = {}) {
      const all = read(), was = Number(all[id]?.best) || 0;
      if (!(score > 0) || (was && (lower ? score >= was : score <= was))) return false;
      all[id] = {...all[id], best: score}; write(all); return true;
    },
    played(id, {resume = false} = {}) {
      const all = read(), meta = {...all[id], lastPlayed: Date.now()};
      if (!resume) meta.plays = (Number(meta.plays) || 0) + 1;
      all[id] = meta;
      write(all);
    },
    /** The game left off (its state), to go on with next time; null when there is none. */
    saved: id => readSaved(id),
    keep(id, state, high = 0) {
      writeSaved(id, state);
      const all = read();
      const prev = all[id] || {};
      let metaDirty = false;
      const next = {...prev};
      if (high > (Number(prev.best) || 0)) { next.best = high; metaDirty = true; }
      const wantHas = state ? 1 : 0;
      if (wantHas && !prev.has) { next.has = 1; metaDirty = true; }
      else if (!wantHas && prev.has) { delete next.has; metaDirty = true; }
      // Clear any legacy inline saved blob so the index stays tiny and fast.
      if ('saved' in next) { delete next.saved; metaDirty = true; }
      if (metaDirty) {
        if (Object.keys(next).length) all[id] = next;
        else delete all[id];
        write(all);
      }
    },
  };
}

const colorCache = new WeakMap();
const styleEpoch = new WeakMap();
function rootStyleRev(doc) {
  let rec = styleEpoch.get(doc);
  if (rec) return rec;
  rec = {v: 1, obs: null};
  styleEpoch.set(doc, rec);
  const root = doc?.documentElement, MO = doc?.defaultView?.MutationObserver;
  if (root && MO) {
    try {
      const obs = new MO(() => { rec.v += 1; });
      obs.observe(root, {attributes: true, attributeFilter: ['style']});
      rec.obs = obs;
    } catch { /* fallback below */ }
  }
  return rec;
}
/** A colour of the theme (CSS variable on the phone), cached per theme/skin + style-mutation epoch so 60fps draw loops never force style recalcs or cssText serializations. */
export function color(el, name, fallback) {
  const doc = el?.ownerDocument, win = doc?.defaultView;
  if (!win) return fallback;
  const root = doc.documentElement;
  const rec = rootStyleRev(doc);
  const styleKey = rec.obs ? rec.v : (root?.style?.cssText || '');
  const epoch = `${root?.dataset?.theme || ''}|${root?.dataset?.skin || ''}|${styleKey}`;
  let bucket = colorCache.get(el);
  if (!bucket || bucket.epoch !== epoch) {
    bucket = {epoch, map: new Map()};
    colorCache.set(el, bucket);
  }
  if (bucket.map.has(name)) return bucket.map.get(name) || fallback;
  const value = (win.getComputedStyle(el).getPropertyValue(name) || '').trim();
  bucket.map.set(name, value);
  return value || fallback;
}

// Bound the cost of large, frequently redrawn surfaces on touch screens.
export function density(win) {
  const mobile = win.matchMedia?.('(pointer: coarse)')?.matches || win.navigator?.maxTouchPoints > 0;
  return Math.min(mobile ? 1.5 : 2, win.devicePixelRatio || 1);
}
export function canvas(doc, w, h, {alpha = true} = {}) {
  const c = doc.createElement('canvas'), ratio = density(doc.defaultView);
  c.width = Math.round(w * ratio); c.height = Math.round(h * ratio);
  c.style.width = w + 'px'; c.style.height = h + 'px';
  const g = alpha ? c.getContext('2d') : (c.getContext('2d', {alpha: false}) || c.getContext('2d'));
  g?.scale?.(c.width / w, c.height / h);
  return {canvas: c, g};
}

/**
 * Swipes on el: fn('up'|'down'|'left'|'right'). Short taps are left alone (tap(x, y, event) if given, in el's pixels).
 * The page does not scroll under the finger.
 */
export function swipes(el, fn, {tap = null, min = 22, immediate = false} = {}) {
  let start = null, swiped = 0;
  el.style.touchAction = 'none';
  // The click that a swipe ends with is not a tap on what it ended over.
  el.addEventListener('click', e => { if (Date.now() - swiped < 400) { e.stopPropagation(); e.preventDefault(); } }, true);
  el.addEventListener('pointerdown', e => { start = {x: e.clientX, y: e.clientY, id: e.pointerId}; });
  if (immediate) el.addEventListener('pointermove', e => {
    if (!start || e.pointerId !== start.id) return;
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < min) return;
    start = null; swiped = Date.now();
    fn(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up'));
  });
  el.addEventListener('pointerup', e => {
    if (!start || e.pointerId !== start.id) return;
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    start = null;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < min) { if (tap) { const r = el.getBoundingClientRect(); tap(e.clientX - r.left, e.clientY - r.top, e); } return; }
    swiped = Date.now();
    fn(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up'));
  });
  el.addEventListener('pointercancel', () => { start = null; });
}

export const ARROWS = {ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', w: 'up', s: 'down', a: 'left', d: 'right', W: 'up', S: 'down', A: 'left', D: 'right'};
const ARROW = {up: 'M12 6l-6 7h12z', down: 'M12 18l-6-7h12z', left: 'M6 12l7-6v12z', right: 'M18 12l-7-6v12z'};
/**
 * On-screen arrows (and extra buttons): [data-pad=dir]. row: one row (← ↑ ↓ → and the extras) instead of a cross.
 * labels: words in place of an arrow, by direction ({up: '转'}).
 */
export function pad(extra = '', {row = false, labels = {}} = {}) {
  const b = d => `<button type="button" class="pad-key pad-${d}" data-pad="${d}" aria-label="${labels[d] || ({up: '上', down: '下', left: '左', right: '右'})[d]}">${labels[d] || `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ARROW[d]}" fill="currentColor"/></svg>`}</button>`;
  return `<div class="game-pad${row ? ' row' : ''}">${b('up')}${b('left')}${b('right')}${b('down')}${extra}</div>`;
}
/** Presses on the pad: fn(dir, again) — again: a repeat while held. hold: ms between repeats (0: once). */
export function padKeys(root, fn, {hold = 0} = {}) {
  const win = root.ownerDocument.defaultView;
  let timer = 0;
  const stop = () => { win.clearInterval(timer); timer = 0; };
  root.addEventListener('pointerdown', e => {
    const k = e.target.closest('[data-pad]');
    if (!k) return;
    e.preventDefault();
    fn(k.dataset.pad);
    stop();
    if (hold) timer = win.setInterval(() => fn(k.dataset.pad, true), hold);
  });
  for (const t of ['pointerup', 'pointercancel', 'pointerleave']) root.addEventListener(t, stop);
  return stop;
}

/** A loop calling step(dt in ms) every frame while running; start/stop. */
export function loop(win, step) {
  let raf = null, last = null, on = false;
  // A step can stop or even restart its own loop. Never enqueue a second chain.
  const frame = now => {
    raf = null;
    if (!on) return;
    const dt = last == null ? 1000 / 60 : Math.min(100, Math.max(0, now - last));
    last = now;
    step(dt);
    if (on && raf === null) raf = win.requestAnimationFrame(frame);
  };
  return {
    start() { if (on) return; on = true; last = null; raf = win.requestAnimationFrame(frame); },
    stop() { on = false; if (raf !== null) win.cancelAnimationFrame(raf); raf = null; },
    get running() { return on; },
  };
}

/** A whole number 0 ≤ n < max. */
export const rand = max => Math.floor(Math.random() * max);
/** The list in a random order (a new list). */
export function shuffle(list, random = rand) { const out = [...list]; for (let i = out.length - 1; i > 0; i--) { const j = random(i + 1); [out[i], out[j]] = [out[j], out[i]]; } return out; }
/** Human-like irregular thinking pause (ms) for turn-based AI opponents: soft bell curve + occasional deeper-thought bump. */
export function thinkDelay({fast = false, quick = false, hard = false, rand: r = Math.random} = {}) {
  const u = (r() + r()) * 0.5;
  if (quick) return Math.round(300 + u * 260);
  const ponder = r() < 0.16 ? (fast ? 160 + r() * 220 : 240 + r() * 380) : 0;
  if (fast) return Math.round((hard ? 420 : 340) + u * 480 + ponder);
  return Math.round((hard ? 580 : 450) + u * 760 + ponder);
}

/** Local calendar date key YYYY-MM-DD for offline deterministic daily puzzles (no login/streak). */
export function dailyKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Deterministic Mulberry32 PRNG keyed by game tag + local date. Returns () => [0, 1). */
export function dailyRng(tag, key = dailyKey()) {
  const str = `${tag}|${key}`;
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  let a = (h || 1) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic integer generator `(max) => 0..max-1` backed by `dailyRng`. */
export function dailyInt(tag, key = dailyKey()) {
  const r = dailyRng(tag, key);
  return max => Math.floor(r() * max);
}

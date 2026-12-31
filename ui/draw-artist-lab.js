// NovelAI 画师炼丹 (Artist String Lab) workbench inside the Drawing app.
// Three-tab flow: 画师库 (import + groups + Danbooru dict check) → 试炼台 (controlled random mix) → 试炼结果 (star + remix).

import {
  DEFAULT_LAB_CONFIG,
  DEFAULT_DICT_SYNC_URL,
  LEGACY_DICT_SYNC_URL,
  SAMPLE_TEST_PROMPT,
  artistKey,
  cleanArtistName,
  formatWeightNumber,
  parseArtistInput,
  normalizeStoredPool,
  extractArtistsFromStyles,
  loadArtistIndex,
  parseArtistIndexText,
  mergeArtistIndexes,
  resolveLatestDictUrl,
  verifyArtists,
  rollArtistString,
  breedArtistString,
} from '../core/artist-lab.js';
import {esc, btn, field, toggle, empty, captureScroll, restoreScroll} from './common.js';
import {IDB_OPEN_TIMEOUT_MS, IDB_TX_TIMEOUT_MS, withIdbTimeout} from '../core/idb.js';
import {icon} from './icons.js';
import {openImageViewer} from '../image-viewer.js';

const STORAGE_KEY = 'st-iphonie-artist-lab-v1';
const WHITELIST_KEY = 'st-iphonie-artist-whitelist-v1';
const DICT_URL_KEY = 'st-iphonie-artist-dict-url-v1';
const DICT_DB_NAME = 'st-iphonie-artist-dict-v1';
const STATE_DB_NAME = 'st-iphonie-artist-lab-store-v1';
const MAX_ROUNDS = 12;
const PAGE_STEP = 60;

// Per-window in-memory mirror: survives closing/reopening the dialog immediately even if localStorage is full,
// while staying isolated across test fixtures via WeakMap.
const memoryStores = new WeakMap();

const MODE_LABELS = {
  blind: '随机试炼',
  crossover: '融合重组',
  refine: '微调权重',
  mutate: '换入新画师',
};

const formatCount = n => {
  const num = Number(n) || 0;
  if (num >= 1000000) return (num / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
  if (num >= 1000) return (num / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
  return num > 0 ? String(num) : '';
};

const modelFamily = model => {
  const m = String(model || '');
  if (/diffusion-5/i.test(m)) return 'v5';
  if (/diffusion-4/i.test(m)) return 'v4';
  if (/diffusion-3/i.test(m)) return 'v3';
  return m || 'nai';
};

// ---------- Persistence Helpers (IndexedDB primary + WeakMap memory + localStorage mirror) ----------

function openBoundedDb(win, dbName, storeName, label) {
  const idb = win?.indexedDB;
  if (!idb?.open) return Promise.resolve(null);
  let abandoned = false;
  const raw = new Promise(resolve => {
    try {
      const req = idb.open(dbName, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(storeName)) db.createObjectStore(storeName);
      };
      req.onsuccess = () => {
        const db = req.result;
        if (abandoned) { try { db.close(); } catch {} resolve(null); return; }
        resolve(db);
      };
      req.onerror = () => resolve(null);
      req.onblocked = () => { abandoned = true; resolve(null); };
    } catch {
      resolve(null);
    }
  });
  return withIdbTimeout(raw, IDB_OPEN_TIMEOUT_MS, {
    label,
    onTimeout: () => { abandoned = true; },
    onLate: db => { try { db?.close?.(); } catch {} },
  }).catch(() => null);
}

function openStoreDb(win) {
  return openBoundedDb(win, STATE_DB_NAME, 'state', '画师炼丹本地存储');
}

async function readIdbStore(win) {
  const db = await openStoreDb(win);
  if (!db) return null;
  const txHolder = {tx: null};
  const promise = new Promise(resolve => {
    try {
      const tx = db.transaction('state', 'readonly');
      txHolder.tx = tx;
      const req = tx.objectStore('state').get('main');
      req.onsuccess = () => { try { db.close(); } catch {} resolve(req.result || null); };
      req.onerror = () => { try { db.close(); } catch {} resolve(null); };
    } catch {
      try { db.close(); } catch {}
      resolve(null);
    }
  });
  return withIdbTimeout(promise, IDB_TX_TIMEOUT_MS, {
    label: '画师炼丹本地存储',
    onTimeout: () => { try { txHolder.tx?.abort?.(); } catch {} try { db.close(); } catch {} },
  }).catch(() => null);
}

async function writeIdbStore(win, payload) {
  const db = await openStoreDb(win);
  if (!db) return false;
  const txHolder = {tx: null};
  const promise = new Promise(resolve => {
    try {
      const tx = db.transaction('state', 'readwrite');
      txHolder.tx = tx;
      tx.objectStore('state').put(payload, 'main');
      tx.oncomplete = () => { try { db.close(); } catch {} resolve(true); };
      tx.onerror = tx.onabort = () => { try { db.close(); } catch {} resolve(false); };
    } catch {
      try { db.close(); } catch {}
      resolve(false);
    }
  });
  return withIdbTimeout(promise, IDB_TX_TIMEOUT_MS, {
    label: '画师炼丹本地存储',
    onTimeout: () => { try { txHolder.tx?.abort?.(); } catch {} try { db.close(); } catch {} },
  }).catch(() => false);
}

function slimSnapshot(data, savedAt) {
  const slimPool = (data.pool || []).map(a => ({
    key: a.key,
    name: a.name,
    weightHint: a.weightHint ?? null,
    group: a.group || '默认',
    enabled: a.enabled !== false,
    locked: !!a.locked,
    status: a.status || 'unchecked',
    count: Number(a.count) || 0,
    canonical: a.canonical || '',
    source: a.source || '',
    candidates: Array.isArray(a.candidates) ? a.candidates.slice(0, 3) : [],
    checkedModel: a.checkedModel || '',
  }));
  const slimRounds = (data.rounds || []).slice(-MAX_ROUNDS).map(r => ({
    id: r.id,
    index: r.index,
    mode: r.mode,
    seed: r.seed,
    prompt: r.prompt,
    createdAt: r.createdAt,
    cards: (r.cards || []).map(c => ({
      id: c.id,
      items: c.items,
      text: c.text,
      photoId: c.photoId || '',
      seed: c.seed,
      liked: !!c.liked,
      savedStyleName: c.savedStyleName || '',
      status: c.status === 'pending' || c.status === 'running' ? 'cancelled' : c.status,
      error: c.error || '',
    })),
  }));
  const customGroups = Array.isArray(data.customGroups)
    ? [...new Set(data.customGroups.map(g => String(g || '').trim()).filter(Boolean))]
    : [];
  return {
    savedAt,
    pool: slimPool,
    config: {...DEFAULT_LAB_CONFIG, ...(data.config || {})},
    rounds: slimRounds,
    customGroups,
  };
}

function readSyncStore(win) {
  const mem = win ? memoryStores.get(win) : null;
  let ls = null;
  try {
    const raw = win?.localStorage?.getItem(STORAGE_KEY);
    if (raw) ls = JSON.parse(raw);
  } catch { /* storage restricted or unavailable */ }

  const pick = (mem && ls)
    ? ((mem.savedAt || 0) >= (ls.savedAt || 0) ? mem : ls)
    : (mem || ls);

  return {
    savedAt: Number(pick?.savedAt) || 0,
    pool: Array.isArray(pick?.pool) ? structuredClone(pick.pool) : [],
    config: {...DEFAULT_LAB_CONFIG, ...(pick?.config || {})},
    rounds: Array.isArray(pick?.rounds) ? structuredClone(pick.rounds).slice(-MAX_ROUNDS) : [],
    customGroups: Array.isArray(pick?.customGroups) ? [...pick.customGroups] : [],
  };
}

function writeAllStores(win, data, savedAt) {
  const snap = slimSnapshot(data, savedAt);
  if (win) memoryStores.set(win, structuredClone(snap));
  // Primary durable storage: IndexedDB (hundreds of MB, never hits SillyTavern's 5 MB localStorage cap).
  writeIdbStore(win, snap).catch(() => {});
  // Fast synchronous mirror in localStorage when space permits.
  try {
    win?.localStorage?.setItem(STORAGE_KEY, JSON.stringify(snap));
  } catch { /* IndexedDB + memory still hold the full state */ }
  return snap;
}

function readWhitelist(win) {
  try {
    const raw = win?.localStorage?.getItem(WHITELIST_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter(x => typeof x === 'string' && x.trim()) : [];
  } catch {
    return [];
  }
}

function writeWhitelist(win, list) {
  try {
    win?.localStorage?.setItem(WHITELIST_KEY, JSON.stringify([...new Set(list)]));
  } catch { /* ignore */ }
}

function openDictDb(win) {
  return openBoundedDb(win, DICT_DB_NAME, 'dicts', '画师词典存储');
}

async function readCustomDict(win) {
  const db = await openDictDb(win);
  if (!db) return null;
  const txHolder = {tx: null};
  const promise = new Promise(resolve => {
    try {
      const tx = db.transaction('dicts', 'readonly');
      txHolder.tx = tx;
      const req = tx.objectStore('dicts').get('extra');
      req.onsuccess = () => { try { db.close(); } catch {} resolve(req.result || null); };
      req.onerror = () => { try { db.close(); } catch {} resolve(null); };
    } catch {
      try { db.close(); } catch {}
      resolve(null);
    }
  });
  return withIdbTimeout(promise, IDB_TX_TIMEOUT_MS, {
    label: '画师词典存储',
    onTimeout: () => { try { txHolder.tx?.abort?.(); } catch {} try { db.close(); } catch {} },
  }).catch(() => null);
}

async function writeCustomDict(win, record) {
  const db = await openDictDb(win);
  if (!db) return false;
  const txHolder = {tx: null};
  const promise = new Promise(resolve => {
    try {
      const tx = db.transaction('dicts', 'readwrite');
      txHolder.tx = tx;
      if (record) tx.objectStore('dicts').put(record, 'extra');
      else tx.objectStore('dicts').delete('extra');
      tx.oncomplete = () => { try { db.close(); } catch {} resolve(true); };
      tx.onerror = tx.onabort = () => { try { db.close(); } catch {} resolve(false); };
    } catch {
      try { db.close(); } catch {}
      resolve(false);
    }
  });
  return withIdbTimeout(promise, IDB_TX_TIMEOUT_MS, {
    label: '画师词典存储',
    onTimeout: () => { try { txHolder.tx?.abort?.(); } catch {} try { db.close(); } catch {} },
  }).catch(() => false);
}

async function copyText(ctx, text) {
  try {
    if (ctx.win.navigator?.clipboard?.writeText) {
      await ctx.win.navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fallback below */ }
  try {
    const area = ctx.doc.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    ctx.doc.body.append(area);
    area.select();
    const ok = ctx.doc.execCommand?.('copy');
    area.remove();
    return !!ok;
  } catch {
    return false;
  }
}

const joinWords = list => list.map(x => String(x || '').trim()).filter(Boolean).join(', ');

/**
 * Opens the NovelAI 画师炼丹 workbench sheet inside the Drawing app.
 */
export function openArtistLab({
  ctx,
  api,
  state,
  style,
  currentPrompt = () => '',
  currentNegative = () => '',
  askPaid,
  onStyleChanged = () => {},
  onAfterPaid = () => {},
}) {
  const store = readSyncStore(ctx.win);
  const normalized = normalizeStoredPool(store.pool);
  let savedAt = store.savedAt || 0;
  let pool = normalized.pool;
  let config = store.config;
  let rounds = store.rounds;
  let customGroups = store.customGroups;
  let whitelist = readWhitelist(ctx.win);
  let dirty = false;

  // Prefill testPrompt from the drawing page when blank.
  if (!String(config.testPrompt || '').trim()) {
    const cur = String(currentPrompt() || '').trim();
    if (cur) config.testPrompt = cur;
  }

  let tab = pool.length ? (rounds.length ? 'results' : 'roll') : 'pool';
  let activeRoundId = rounds.length ? rounds[rounds.length - 1].id : '';
  let importOpen = pool.length === 0;
  let importDraft = '';
  let importGroup = '默认';
  let statusFilter = 'all'; // 'all' | 'verified' | 'suggestion' | 'missing' | 'locked'
  let groupFilter = '';
  let searchQuery = '';
  let visibleLimit = PAGE_STEP;
  let previewRoll = pool.length ? rollArtistString(pool, config) : {items: [], text: ''};
  const expandedCards = new Set();

  // Async verification & generation states
  let verifying = false;
  let verifyProgress = null;
  let verifyAbort = null;
  let running = false;
  let runStatus = '';
  let runAbort = null;

  // Photo object URL caches (revoked on sheet close) — preview/thumbs for grid, full-res lazily on zoom.
  const thumbUrls = new Map();
  const fullUrls = new Map();
  const missingPhotos = new Set();
  const inflightPhotos = new Set();
  let hydrateEpoch = 0;
  let disposed = false;

  const persist = () => {
    dirty = true;
    savedAt = Math.max(Date.now(), savedAt + 1);
    writeAllStores(ctx.win, {pool, config, rounds, customGroups}, savedAt);
  };
  if (normalized.changed) persist();

  const makeAbort = () => {
    const AC = ctx.win.AbortController || globalThis.AbortController;
    return AC ? new AC() : {signal: {aborted: false}, abort() { this.signal.aborted = true; }};
  };

  async function getEffectiveIndex() {
    let base = null;
    try { base = await loadArtistIndex(); } catch { /* bundled optional */ }
    let extra = null;
    try {
      const saved = await readCustomDict(ctx.win);
      if (saved?.text) extra = parseArtistIndexText(saved.text);
    } catch { /* ignore */ }
    return mergeArtistIndexes(base, extra, whitelist);
  }

  const groupsOf = () => {
    const set = new Set(['默认']);
    for (const g of customGroups) if (g) set.add(g);
    for (const a of pool) if (a.group) set.add(a.group);
    return [...set];
  };

  const countsOf = () => {
    let enabled = 0, locked = 0, verified = 0, suggestion = 0, missing = 0;
    for (const a of pool) {
      if (a.enabled !== false) enabled++;
      if (a.locked) locked++;
      if (a.status === 'verified') verified++;
      else if (a.status === 'suggestion') suggestion++;
      else if (a.status === 'missing') missing++;
    }
    return {total: pool.length, enabled, locked, verified, suggestion, missing};
  };

  const filteredPool = () => {
    const q = searchQuery.trim().toLowerCase();
    const qUnder = q.replace(/\s+/g, '_');
    return pool.filter(a => {
      if (groupFilter && (a.group || '默认') !== groupFilter) return false;
      if (statusFilter === 'verified' && a.status !== 'verified') return false;
      if (statusFilter === 'suggestion' && a.status !== 'suggestion') return false;
      if (statusFilter === 'missing' && a.status !== 'missing') return false;
      if (statusFilter === 'locked' && !a.locked) return false;
      if (q) {
        const lowerName = a.name.toLowerCase();
        const spaceName = lowerName.replace(/_/g, ' ');
        const lowerCanon = (a.canonical || '').toLowerCase();
        const lowerGroup = (a.group || '').toLowerCase();
        if (!lowerName.includes(q) && !lowerName.includes(qUnder) && !spaceName.includes(q) && !lowerCanon.includes(q) && !lowerCanon.includes(qUnder) && !lowerGroup.includes(q)) return false;
      }
      return true;
    });
  };

  const likedCards = () => {
    const out = [];
    for (const r of rounds) {
      for (const c of r.cards || []) {
        if (c.liked && Array.isArray(c.items) && c.items.length) out.push(c);
      }
    }
    return out;
  };

  const activeRound = () => rounds.find(r => r.id === activeRoundId) || rounds[rounds.length - 1] || null;

  const mergeIncoming = (incoming) => {
    const map = new Map(pool.map(a => [a.key, a]));
    let added = 0, skipped = 0;
    for (const item of incoming) {
      if (item.group && item.group !== '默认' && !customGroups.includes(item.group)) {
        customGroups = [...customGroups, item.group];
      }
      if (map.has(item.key)) {
        skipped++;
        const cur = map.get(item.key);
        if (cur.weightHint == null && item.weightHint != null) cur.weightHint = item.weightHint;
      } else {
        map.set(item.key, item);
        added++;
      }
    }
    pool = [...map.values()];
    if (added > 0) {
      previewRoll = rollArtistString(pool, config);
      persist();
    }
    return {added, skipped};
  };

  const ensureCardPhoto = async photoId => {
    if (!photoId || disposed) return '';
    if (thumbUrls.has(photoId)) return thumbUrls.get(photoId);
    if (missingPhotos.has(photoId)) return '';
    try {
      const photo = await api.getPhoto?.(photoId);
      if (disposed) return '';
      if (!photo?.blob) {
        missingPhotos.add(photoId);
        return '';
      }
      if (thumbUrls.has(photoId)) return thumbUrls.get(photoId);
      const url = ctx.win.URL.createObjectURL(photo.blob);
      thumbUrls.set(photoId, url);
      if (!fullUrls.has(photoId)) fullUrls.set(photoId, url);
      return url;
    } catch {
      missingPhotos.add(photoId);
      return '';
    }
  };

  const ensureFullUrl = async photoId => {
    if (!photoId || disposed) return '';
    if (fullUrls.has(photoId)) return fullUrls.get(photoId);
    try {
      const photo = await api.getPhoto?.(photoId);
      if (disposed) return '';
      if (photo?.blob) {
        if (!fullUrls.has(photoId)) fullUrls.set(photoId, ctx.win.URL.createObjectURL(photo.blob));
        return fullUrls.get(photoId);
      }
    } catch { /* fallback to cached thumb */ }
    return thumbUrls.get(photoId) || '';
  };

  const cardMediaHTML = (card, idx) => {
    if (card.status === 'error') return `<div class="al-card-state is-error">${icon('alert')}<span>${esc(card.error || '出图失败')}</span></div>`;
    if (card.status === 'cancelled') return `<div class="al-card-state">${icon('stop')}<span>已停止</span></div>`;
    if (card.status === 'running') return `<div class="al-card-state"><span class="al-spinner">${icon('spin')}</span><span>正在绘制…</span></div>`;
    if (card.status === 'done') {
      const url = card.photoId ? (thumbUrls.get(card.photoId) || fullUrls.get(card.photoId)) : '';
      if (url) return `<button type="button" class="al-card-zoom" data-al-zoom="${esc(card.id)}" aria-label="查看大图 #${idx + 1}"><img src="${esc(url)}" alt="试炼结果 #${idx + 1}" loading="lazy" decoding="async"></button>`;
      if (!card.photoId || missingPhotos.has(card.photoId)) return `<div class="al-card-state is-missing">${icon('image')}<span>原图已清理</span></div>`;
      return `<div class="al-card-state is-pending"><span class="al-spinner">${icon('spin')}</span><span>读取图片…</span></div>`;
    }
    return `<div class="al-card-state is-pending">${icon('clock')}<span>排队中…</span></div>`;
  };

  const patchCardMedia = (card, idx) => {
    if (disposed || tab !== 'results') return;
    const slot = [...d.body.querySelectorAll('[data-al-media]')].find(el => el.dataset.alMedia === card.id);
    if (slot) slot.innerHTML = cardMediaHTML(card, idx);
  };

  const hydrateRoundImages = async round => {
    if (!round || disposed) return;
    const ticket = ++hydrateEpoch;
    const roundId = round.id;
    const cards = (round.cards || []).map((card, idx) => ({card, idx}))
      .filter(({card}) => card.status === 'done' && card.photoId && !thumbUrls.has(card.photoId) && !missingPhotos.has(card.photoId) && !inflightPhotos.has(card.photoId));
    if (!cards.length) return;
    for (const {card} of cards) inflightPhotos.add(card.photoId);
    const activeStill = () => !disposed && ticket === hydrateEpoch && tab === 'results' && activeRound()?.id === roundId;
    try {
      // Pass 1: single readonly batch read of already-cached thumbnails (zero canvas encode, zero #previewSoon storm).
      if (typeof api.photoThumbs === 'function') {
        const ids = [...new Set(cards.map(({card}) => card.photoId))];
        const kept = await Promise.resolve().then(() => api.photoThumbs(ids)).catch(() => []) || [];
        if (disposed) return;
        const hitMap = new Map();
        for (const row of kept) if (row?.id && row?.blob) hitMap.set(row.id, row.blob);
        for (const {card, idx} of cards) {
          const blob = hitMap.get(card.photoId);
          if (!blob) continue;
          if (!thumbUrls.has(card.photoId)) thumbUrls.set(card.photoId, ctx.win.URL.createObjectURL(blob));
          inflightPhotos.delete(card.photoId);
          if (activeStill()) patchCardMedia(card, idx);
        }
      }
      // Pass 2: for cards without a cached thumb yet, read directly via getPhoto in fast batches of 4 (1 IDB read, 0 re-encode).
      const remaining = cards.filter(({card}) => !thumbUrls.has(card.photoId) && !missingPhotos.has(card.photoId));
      for (let i = 0; i < remaining.length; i += 4) {
        if (!activeStill()) return;
        const batch = remaining.slice(i, i + 4);
        await Promise.all(batch.map(async ({card, idx}) => {
          try {
            await ensureCardPhoto(card.photoId);
          } finally {
            inflightPhotos.delete(card.photoId);
          }
          if (activeStill()) patchCardMedia(card, idx);
        }));
      }
    } finally {
      for (const {card} of cards) inflightPhotos.delete(card.photoId);
    }
  };

  const d = ctx.dialog('画师炼丹', '');
  d.overlay.classList.add('artist-lab-sheet');
  d.overlay.querySelector('.sheet-header [data-sheet-close]')?.insertAdjacentHTML(
    'beforebegin',
    btn('al-help', 'i', 'info al-info-btn', 'aria-label="画师炼丹说明"')
  );

  d.onClose?.(() => {
    disposed = true;
    hydrateEpoch++;
    verifyAbort?.abort();
    runAbort?.abort();
    const allUrls = new Set([...thumbUrls.values(), ...fullUrls.values()]);
    for (const url of allUrls) if (url) ctx.win.URL.revokeObjectURL(url);
    thumbUrls.clear();
    fullUrls.clear();
    missingPhotos.clear();
    inflightPhotos.clear();
  });

  // Hydrate asynchronously from IndexedDB (recovers full pool/rounds even when localStorage was full or cleared!).
  readIdbStore(ctx.win).then(idbData => {
    if (disposed || dirty || !idbData) return;
    const idbTime = Number(idbData.savedAt) || 0;
    const idbHasMore = (idbData.pool?.length || 0) > 0 && pool.length === 0;
    if (idbTime <= savedAt && !idbHasMore) return;
    const norm = normalizeStoredPool(idbData.pool || []);
    savedAt = idbTime;
    pool = norm.pool;
    config = {...DEFAULT_LAB_CONFIG, ...(idbData.config || {})};
    rounds = Array.isArray(idbData.rounds) ? idbData.rounds.slice(-MAX_ROUNDS) : [];
    customGroups = Array.isArray(idbData.customGroups) ? [...idbData.customGroups] : [];
    activeRoundId = rounds.length ? rounds[rounds.length - 1].id : '';
    importOpen = pool.length === 0;
    if (tab === 'pool' && pool.length && !importDraft) {
      // Keep user on pool if they haven't moved, just show loaded artists.
    }
    previewRoll = pool.length ? rollArtistString(pool, config) : {items: [], text: ''};
    if (ctx.win) memoryStores.set(ctx.win, slimSnapshot({pool, config, rounds, customGroups}, savedAt));
    paint();
  }).catch(() => {});

  // ---------- Render Helpers ----------
  function renderTabs() {
    return `<div class="al-tabs-wrap"><div class="segmented al-tabs" role="tablist" aria-label="画师炼丹分页">
      <button type="button" role="tab" data-al-tab="pool" aria-selected="${tab === 'pool'}" aria-pressed="${tab === 'pool'}">画师库</button>
      <button type="button" role="tab" data-al-tab="roll" aria-selected="${tab === 'roll'}" aria-pressed="${tab === 'roll'}">试炼台</button>
      <button type="button" role="tab" data-al-tab="results" aria-selected="${tab === 'results'}" aria-pressed="${tab === 'results'}">试炼结果</button>
    </div></div>`;
  }

  function renderPoolTab() {
    const c = countsOf();
    const groups = groupsOf();
    const filtered = filteredPool();
    const shown = filtered.slice(0, visibleLimit);
    const remaining = Math.max(0, filtered.length - shown.length);

    const statusBadge = a => {
      if (a.status === 'verified') return `<span class="al-pill is-verified">${icon('check')}已收录${a.count ? ' · ' + esc(formatCount(a.count)) : ''}</span>`;
      if (a.status === 'suggestion') return `<span class="al-pill is-suggestion">${icon('alert')}${a.source === 'danbooru-alias' ? '已改名' : '相近画师'}</span>`;
      if (a.status === 'missing') return `<span class="al-pill is-missing">${icon('alert')}未在词库</span>`;
      return `<span class="al-pill">未查证</span>`;
    };

    const filterChips = [
      ['all', `全部 ${c.total}`],
      ...(c.verified ? [['verified', `已收录 ${c.verified}`]] : []),
      ...(c.suggestion ? [['suggestion', `待修正 ${c.suggestion}`]] : []),
      ...(c.missing ? [['missing', `未在词库 ${c.missing}`]] : []),
      ...(c.locked ? [['locked', `必带 ${c.locked}`]] : []),
    ];

    const groupCounts = new Map();
    for (const a of pool) {
      const g = a.group || '默认';
      groupCounts.set(g, (groupCounts.get(g) || 0) + 1);
    }

    const pct = verifyProgress?.total ? Math.round((verifyProgress.done / verifyProgress.total) * 100) : 0;

    return `<div class="al-pane">
      <details class="tool-fold al-import-fold" data-al-import-fold${importOpen ? ' open' : ''}>
        <summary>${icon('import')}<span>导入画师名单</span><small>${c.total ? '展开添加更多' : '粘贴 / 文件 / 画风'}</small></summary>
        <div class="al-import-body">
          <div class="field" style="margin:0">
            <span>粘贴画师名单</span>
            <textarea data-al-draft placeholder="例如：&#10;ciloranko, ask_(askzy)&#10;1.2::artist:sheya_chen ::&#10;{{mika_pikazo}}" autocomplete="off" spellcheck="false">${esc(importDraft)}</textarea>
          </div>
          <div class="field" style="margin:0">
            <span>导入到分组</span>
            <input type="text" data-al-import-group list="al-group-datalist" value="${esc(importGroup)}" placeholder="默认（或填：厚涂、赛璐璐…）" maxlength="24" autocomplete="off">
            <datalist id="al-group-datalist">${groups.map(g => `<option value="${esc(g)}">`).join('')}</datalist>
          </div>
          <div class="al-import-actions">
            ${btn('al-import-text', icon('add') + '加入画师库', 'primary')}
            <label class="secondary al-file-btn">${icon('file')}导入文件<input type="file" data-al-file accept=".txt,.csv,.json,text/plain,application/json" hidden></label>
            ${btn('al-import-styles', icon('layers') + '从画风提取', 'secondary')}
          </div>
        </div>
      </details>

      ${c.total ? `<div class="al-verify-box">
        <div class="al-verify-head">
          ${verifying
            ? btn('al-verify-stop', icon('stop') + '停止查证', 'secondary')
            : btn('al-verify-start', icon('search') + '免费查证（0 Anlas）', c.verified < c.total ? 'primary' : 'secondary')}
          ${!verifying && (c.verified > 0 || c.suggestion > 0 || c.missing > 0) ? btn('al-verify-all', icon('refresh') + '全部重查', 'chip-button') : ''}
          ${btn('al-pool-menu', icon('more') + '管理', 'chip-button')}
        </div>
        ${verifying && verifyProgress ? `<div class="token-bar"><i data-al-verify-bar style="width:${pct}%"></i></div>
          <div class="al-verify-meta" data-al-verify-meta>正在查证 ${verifyProgress.done} / ${verifyProgress.total} · 已收录 ${verifyProgress.verified} · 待修正 ${verifyProgress.suggestion} · 未在词库 ${verifyProgress.missing}</div>`
          : `<div class="al-verify-meta">共 <strong>${c.total}</strong> 位（已启用 ${c.enabled} · 必带 ${c.locked}）。核对内置 12.6 万 Danbooru 画师词库（含 2.3 万别名），点「管理 → 词库设置」可随时在线同步或导入新词库。</div>`}
        ${(c.suggestion > 0 || c.missing > 0) && !verifying ? `<div class="al-quick-fixes">
          ${c.suggestion > 0 ? btn('al-fix-all', icon('check') + `采用全部建议 (${c.suggestion})`, 'chip-button') : ''}
          ${c.missing > 0 ? btn('al-drop-missing', icon('trash') + `移除未在词库 (${c.missing})`, 'chip-button') : ''}
        </div>` : ''}
      </div>

      <div class="al-group-bar" role="group" aria-label="按分组筛选">
        <button type="button" class="al-group-chip" data-al-group-pick="" aria-pressed="${!groupFilter}">全部分组</button>
        ${groups.map(g => `<button type="button" class="al-group-chip" data-al-group-pick="${esc(g)}" aria-pressed="${groupFilter === g}">${esc(g)}${groupCounts.get(g) ? ` · ${groupCounts.get(g)}` : ''}</button>`).join('')}
        <button type="button" class="al-group-chip is-add" data-action="al-manage-groups">${icon('sliders')}管理分组</button>
      </div>

      ${c.total > 6 ? `<div class="al-search-row">
        <input class="search" type="search" data-al-search value="${esc(searchQuery)}" placeholder="搜索画师名…" aria-label="搜索画师">
      </div>` : ''}

      <div class="al-filter-row" role="group" aria-label="按状态筛选">
        ${filterChips.map(([k, label]) => `<button type="button" class="al-filter-chip" data-al-filter="${k}" aria-pressed="${statusFilter === k}">${esc(label)}</button>`).join('')}
      </div>

      <div class="al-list">
        ${shown.length ? shown.map(a => `<div class="al-row"${a.enabled === false ? ' data-off' : ''}${a.locked ? ' data-locked' : ''}>
          <div class="al-row-main">
            <button type="button" class="al-check" data-al-toggle="${esc(a.key)}" aria-pressed="${a.enabled !== false}" aria-label="${a.enabled !== false ? '停用' : '启用'} ${esc(a.name)}">${icon('check')}</button>
            <div class="al-row-info">
              <div class="al-row-name">${esc(a.name)}</div>
              <div class="al-row-meta">
                ${statusBadge(a)}
                ${a.locked ? `<span class="al-pill is-locked">${icon('tack')}必带</span>` : ''}
                <button type="button" class="al-pill is-group-btn" data-al-move-group="${esc(a.key)}" title="点此修改分组">${esc(a.group || '默认')}</button>
              </div>
            </div>
            <div class="al-row-acts">
              <button type="button" class="al-icon-btn" data-al-copy-name="${esc(a.key)}" aria-label="复制 ${esc(a.name)}" title="复制 D 站画师名">${icon('copy')}</button>
              <button type="button" class="al-icon-btn" data-al-lock="${esc(a.key)}" aria-pressed="${!!a.locked}" aria-label="${a.locked ? '取消必带' : '设为必带画师'}" title="设为必带（每轮都会带上）">${icon('tack')}</button>
              <button type="button" class="al-icon-btn is-del" data-al-del="${esc(a.key)}" aria-label="删除 ${esc(a.name)}">${icon('trash')}</button>
            </div>
          </div>
          ${a.status === 'suggestion' && a.candidates?.length ? `<div class="al-sugg-row">${a.candidates.slice(0, 3).map(cand => `<button type="button" class="al-sugg-btn" data-al-apply="${esc(a.key)}" data-al-cand="${esc(cand.name)}" data-al-cand-count="${cand.count || 0}"><span>改用 ${esc(cand.name)}</span>${cand.count ? `<small>${esc(formatCount(cand.count))}</small>` : ''}</button>`).join('')}<button type="button" class="al-confirm-btn" data-al-confirm="${esc(a.key)}">${icon('check')}保持原名有效</button></div>` : ''}
          ${a.status === 'missing' ? `<div class="al-sugg-row"><button type="button" class="al-confirm-btn" data-al-confirm="${esc(a.key)}">${icon('check')}标为有效画师</button></div>` : ''}
        </div>`).join('') : '<p class="hint" style="text-align:center">当前筛选下没有画师</p>'}
      </div>
      ${remaining > 0 ? btn('al-show-more', `显示更多（还剩 ${remaining} 位）`, 'secondary al-more-btn') : ''}
      ` : empty('画师库还是空的', '把你收藏的画师名单贴进上面的框，或者点「从画风提取」先收一批进来。', 'vial')}
    </div>`;
  }

  function renderRollTab() {
    const c = countsOf();
    const groups = groupsOf();
    const activePool = pool.filter(a => a.enabled !== false && (!config.activeGroup || (a.group || '默认') === config.activeGroup) && (!config.onlyVerified || a.status === 'verified'));
    const lockedCount = activePool.filter(a => a.locked).length;
    const drawState = state();
    const q = api.drawQuote(drawState.params);
    const keyed = api.drawReady();

    if (!c.total) {
      return `<div class="al-pane">
        ${empty('先往画师库加几位画师', '导入名单后就可以随机抽组合、自动平衡权重，一键批量试画。', 'vial')}
        <div class="actions" style="justify-content:center">${btn('al-goto-pool', icon('import') + '去画师库导入', 'primary')}</div>
      </div>`;
    }

    if (!previewRoll?.text && activePool.length) {
      previewRoll = rollArtistString(pool, config);
    }

    return `<div class="al-pane">
      <div class="al-summary">
        <span>当前奖池 <strong>${activePool.length}</strong> 位画师${lockedCount ? `（必带 ${lockedCount} 位）` : ''}</span>
        <span class="al-pill${q.free === false ? ' is-missing' : ' is-verified'}">${q.free === false ? '当前参数会扣 Anlas' : 'Opus 免费档'}</span>
      </div>

      <div class="al-preview-card">
        <div class="al-preview-head">
          <strong>试抽预览</strong>
          ${btn('al-reroll', icon('dice') + '试抽一串', 'chip-button', activePool.length ? '' : 'disabled')}
          ${btn('al-copy-preview', icon('copy') + '复制', 'chip-button', previewRoll?.text ? '' : 'disabled')}
        </div>
        <p class="al-preview-code">${previewRoll?.text ? esc(previewRoll.text) : '当前筛选条件下没有可用画师'}</p>
      </div>

      <div class="group pad">
        ${groups.length > 1 ? field('抽哪个分组', `<span class="select"><select data-al-cfg="activeGroup" aria-label="抽哪个分组"><option value="">全部分组</option>${groups.map(g => `<option value="${esc(g)}"${config.activeGroup === g ? ' selected' : ''}>${esc(g)}</option>`).join('')}</select></span>`) : ''}

        <div class="al-range-grid">
          <div class="field" style="margin:0">
            <span>每次画师个数</span>
            <div class="al-num-pair">
              <input type="number" data-al-cfg="minCount" min="1" max="12" value="${config.minCount}" aria-label="最少画师个数">
              <span>至</span>
              <input type="number" data-al-cfg="maxCount" min="1" max="12" value="${config.maxCount}" aria-label="最多画师个数">
            </div>
          </div>
          ${config.weightMode !== 'none' ? `<div class="field" style="margin:0">
            <span>权重范围</span>
            <div class="al-num-pair">
              <input type="number" data-al-cfg="minWeight" min="0.2" max="2.5" step="0.05" value="${config.minWeight}" aria-label="最小权重">
              <span>至</span>
              <input type="number" data-al-cfg="maxWeight" min="0.2" max="2.5" step="0.05" value="${config.maxWeight}" aria-label="最大权重">
            </div>
          </div>` : ''}
        </div>

        <div class="field" style="margin:0">
          <span>权重分配方式</span>
          <div class="segmented" style="margin:0">
            ${[['random', '随机权重'], ['decay', '前重后轻'], ['none', '无权重']].map(([k, l]) => `<button type="button" data-al-weight-mode="${k}" aria-pressed="${config.weightMode === k}">${l}</button>`).join('')}
          </div>
        </div>

        ${config.weightMode !== 'none' ? toggle('al-balance', '总权重平衡（避免全高炸图或全低发灰）', !!config.balanceWeights) : ''}
        ${toggle('al-prefix', '自动带 artist: 前缀', config.usePrefix !== false)}
        ${c.verified > 0 ? toggle('al-only-verified', `仅抽已收录画师（${c.verified} 位）`, !!config.onlyVerified) : ''}
      </div>

      <div class="group pad">
        <div class="field" style="margin:0">
          <span>测试画面提示词（固定构图用来比画风）</span>
          <textarea data-al-cfg="testPrompt" rows="2" placeholder="${esc(SAMPLE_TEST_PROMPT)}" autocomplete="off" spellcheck="false">${esc(config.testPrompt || '')}</textarea>
          <div class="al-prompt-tools">
            ${btn('al-prompt-sample', '填默认人像', 'chip-button')}
            ${String(currentPrompt() || '').trim() ? btn('al-prompt-sync', '同步绘图页提示词', 'chip-button') : ''}
          </div>
        </div>

        ${toggle('al-lock-seed', '同轮锁定相同种子（公平对比画风）', config.lockSeed !== false)}
        ${config.lockSeed !== false ? `<div class="field" style="margin:0">
          <span>基准种子（留空则每轮自动随机一个固定值）</span>
          <div class="inline-row">
            <input type="number" data-al-cfg="seed" min="-1" value="${config.seed >= 0 ? config.seed : ''}" placeholder="每轮随机固定" aria-label="基准种子">
            ${btn('al-dice-seed', icon('dice'), 'round-button', 'aria-label="随机一个种子"')}
          </div>
        </div>` : ''}

        <div class="field" style="margin:0">
          <span>每轮试画张数（逐张排队，保免费档）</span>
          <div class="segmented" style="margin:0">
            ${[2, 4, 6].map(n => `<button type="button" data-al-batch="${n}" aria-pressed="${Number(config.batchSize) === n}">${n} 张</button>`).join('')}
          </div>
        </div>
      </div>

      <div class="al-run-bar">
        ${running
          ? `<p class="hint" style="margin:0;text-align:center">${esc(runStatus || '正在试炼出图…')}</p>${btn('al-run-stop', icon('stop') + '停止剩余出图', 'secondary')}`
          : btn('al-run-blind', (q.free === false ? icon('alert') : icon('vial')) + `开始试炼（画 ${Number(config.batchSize) || 4} 张）` + (q.free === false ? ' · 会扣 Anlas' : ''), 'primary', (!keyed || !activePool.length) ? 'disabled' : '')}
        ${!keyed ? `<p class="hint" style="margin:0;text-align:center">${esc(api.drawMissing())}。</p>` : ''}
      </div>
    </div>`;
  }

  function renderResultsTab() {
    const round = activeRound();
    const liked = likedCards();
    const drawState = state();
    const q = api.drawQuote(drawState.params);
    const keyed = api.drawReady();

    if (!rounds.length || !round) {
      return `<div class="al-pane">
        ${empty('还没有试炼结果', '先去「试炼台」抽一轮，画完后把喜欢的画风标星，就能在这里继续融合调配。', 'vial')}
        <div class="actions" style="justify-content:center">${btn('al-goto-roll', icon('dice') + '去试炼台开始', 'primary')}</div>
      </div>`;
    }

    const roundTabs = rounds.map(r => {
      const starCount = (r.cards || []).filter(c => c.liked).length;
      return `<button type="button" class="al-round-tab" data-al-round="${esc(r.id)}" aria-pressed="${r.id === round.id}">第 ${r.index} 轮 · ${esc(MODE_LABELS[r.mode] || '试炼')}${starCount ? ` ★${starCount}` : ''}</button>`;
    }).join('');

    const cardsHtml = (round.cards || []).map((card, idx) => {
      const media = cardMediaHTML(card, idx);

      const allItems = card.items || [];
      const isExpanded = expandedCards.has(card.id);
      const shownItems = isExpanded ? allItems : allItems.slice(0, 3);
      const hiddenCount = Math.max(0, allItems.length - shownItems.length);
      const shortLabel = name => isExpanded ? name : String(name || '').replace(/[\s_]*\([^)]*\)$/, '').trim() || name;
      const tags = shownItems.map(it => {
        const showW = Math.abs((Number(it.weight) || 1) - 1) >= 0.005;
        return `<span class="al-tag" title="${esc(it.name)}"><span>${esc(shortLabel(it.name))}</span>${showW ? `<b>${esc(formatWeightNumber(it.weight))}</b>` : ''}</span>`;
      }).join('')
        + (hiddenCount > 0 ? `<button type="button" class="al-tag-more" data-al-expand-card="${esc(card.id)}" aria-label="展开其余 ${hiddenCount} 位画师">+${hiddenCount} 位</button>` : '')
        + (isExpanded && allItems.length > 3 ? `<button type="button" class="al-tag-more" data-al-expand-card="${esc(card.id)}" aria-label="收起画师列表">收起</button>` : '');

      return `<article class="al-card"${card.liked ? ' data-liked' : ''}>
        <div class="al-card-media">
          <span class="al-card-badge">#${idx + 1}</span>
          ${card.status === 'done' ? `<button type="button" class="al-card-star" data-al-like="${esc(card.id)}" aria-pressed="${!!card.liked}" aria-label="${card.liked ? '取消喜欢' : '喜欢，选作下轮参考'}">${icon('star', !!card.liked)}</button>` : ''}
          <div class="al-card-slot" data-al-media="${esc(card.id)}">${media}</div>
        </div>
        <div class="al-card-body">
          <div class="al-tags">${tags}</div>
          <div class="al-card-acts">
            <button type="button" class="al-card-act" data-al-copy-card="${esc(card.id)}" aria-label="复制画师串">${icon('copy')}复制</button>
            <button type="button" class="al-card-act ${card.savedStyleName ? 'is-saved' : 'is-primary'}" data-al-save-card="${esc(card.id)}" aria-label="${card.savedStyleName ? '已存为画风，点此可另存' : '存为画风'}">${icon(card.savedStyleName ? 'check' : 'layers')}${card.savedStyleName ? '已存' : '存画风'}</button>
          </div>
        </div>
      </article>`;
    }).join('');

    return `<div class="al-pane">
      <div class="al-rounds" role="tablist" aria-label="试炼轮次">${roundTabs}</div>
      <div class="al-round-meta">
        <span>${round.seed >= 0 ? `同轮种子 ${round.seed}` : '随机种子'} · ${esc((round.prompt || '').slice(0, 32))}${(round.prompt || '').length > 32 ? '…' : ''}</span>
        ${running
          ? btn('al-run-stop', icon('stop') + '停止剩余', 'text-button')
          : btn('al-clear-rounds', '清空记录', 'text-button')}
      </div>

      ${running ? `<p class="hint" style="margin:0;text-align:center">${esc(runStatus || '正在试炼出图…')}</p>` : ''}

      <div class="al-grid">${cardsHtml}</div>

      ${liked.length > 0 ? `<div class="al-breed-bar">
        <div class="al-breed-head">
          <strong>已选 ${liked.length} 组喜欢画风 · 生成第 ${rounds.length + 1} 轮（${Number(config.batchSize) || 4} 张）</strong>
          ${btn('al-clear-likes', '清空勾选', 'text-button')}
        </div>
        <div class="al-breed-grid">
          <button type="button" class="al-breed-btn is-main" data-al-breed="crossover"${running || !keyed ? ' disabled' : ''}><b>融合重组</b><small>合并喜欢画师重排</small></button>
          <button type="button" class="al-breed-btn" data-al-breed="refine"${running || !keyed ? ' disabled' : ''}><b>微调权重</b><small>原班画师细调比例</small></button>
          <button type="button" class="al-breed-btn" data-al-breed="mutate"${running || !keyed ? ' disabled' : ''}><b>换入新画师</b><small>留核心再补 1–2 位</small></button>
        </div>
        ${q.free === false ? '<p class="hint" style="margin:0;padding:0;text-align:center">当前参数会扣 Anlas，开画前会先确认。</p>' : ''}
      </div>` : `<p class="hint" style="margin:0;text-align:center">点卡片右上角的星标挑出 1 张或多张喜欢的画风，就能基于它们的画师配方继续调配下一轮。</p>`}
    </div>`;
  }

  function paint() {
    if (disposed || d.live === false) return;
    const saved = captureScroll(d.body);
    const bodyHtml = tab === 'pool' ? renderPoolTab() : tab === 'roll' ? renderRollTab() : renderResultsTab();
    d.body.innerHTML = renderTabs() + bodyHtml;
    restoreScroll(d.body, saved);
    if (tab === 'results') hydrateRoundImages(activeRound());
    else hydrateEpoch++;
  }

  // ---------- Group Helpers ----------
  function openManageGroupsDialog() {
    const sub = ctx.dialog('管理分组', '', {over: true});
    const renderSub = () => {
      const counts = new Map();
      for (const a of pool) {
        const g = a.group || '默认';
        counts.set(g, (counts.get(g) || 0) + 1);
      }
      const list = groupsOf().filter(g => g !== '默认');
      sub.body.innerHTML = `<div class="group pad">
        ${field('新建分组', `<div class="inline-row"><input type="text" data-al-new-group-name maxlength="24" placeholder="例如：厚涂、赛璐璐、平涂" autocomplete="off">${btn('al-create-group-ok', icon('add') + '新建', 'chip-button')}</div>`)}
      </div>
      <div class="group pad" style="margin-top:10px">
        <div class="field" style="margin:0">
          <span>自定义分组（${list.length}）</span>
          ${list.length ? `<div class="al-list" style="margin-top:4px">${list.map(g => `<div class="al-row"><div class="al-row-main"><div class="al-row-info"><div class="al-row-name">${esc(g)}</div><div class="al-row-meta"><span class="al-pill">${counts.get(g) || 0} 位画师</span></div></div><div class="al-row-acts"><button type="button" class="al-icon-btn" data-al-rename-group="${esc(g)}" aria-label="重命名分组 ${esc(g)}" title="重命名">${icon('edit')}</button><button type="button" class="al-icon-btn is-del" data-al-delete-group="${esc(g)}" aria-label="删除分组 ${esc(g)}" title="删除分组">${icon('trash')}</button></div></div></div>`).join('')}</div>`
            : '<p class="hint" style="margin:4px 0 0;padding:0">还没有自定义分组。删除分组时，里面的画师会自动移回「默认」，不会删掉画师。</p>'}
        </div>
      </div>`;
    };
    renderSub();

    sub.body.addEventListener('click', async ev => {
      if (ev.target.closest('[data-action=al-create-group-ok]')) {
        const inp = sub.body.querySelector('[data-al-new-group-name]');
        const name = String(inp?.value || '').trim().slice(0, 24);
        if (!name) { ctx.notify('请填写分组名称'); return; }
        if (name === '默认' || groupsOf().includes(name)) { ctx.notify('这个分组名已经存在'); return; }
        customGroups = [...customGroups, name];
        groupFilter = name;
        importGroup = name;
        persist();
        paint();
        renderSub();
        ctx.notify(`已新建分组「${name}」`);
        return;
      }

      const renBtn = ev.target.closest('[data-al-rename-group]');
      if (renBtn) {
        const oldName = renBtn.dataset.alRenameGroup;
        const ren = ctx.dialog('重命名分组', `<div class="group pad">
          ${field('新分组名', `<input type="text" data-al-rename-input value="${esc(oldName)}" maxlength="24" autocomplete="off">`)}
        </div>
        <div class="actions">${btn('al-rename-group-ok', '保存名称', 'primary')}</div>`, {over: true});
        const inp = ren.body.querySelector('[data-al-rename-input]');
        inp?.focus({preventScroll: true});
        inp?.select?.();
        ren.body.addEventListener('click', e2 => {
          if (!e2.target.closest('[data-action=al-rename-group-ok]')) return;
          const nextName = String(inp?.value || '').trim().slice(0, 24);
          if (!nextName) { ctx.notify('请填写分组名称'); return; }
          if (nextName === '默认') { ctx.notify('不能改成「默认」'); return; }
          if (nextName !== oldName && groupsOf().includes(nextName)) { ctx.notify('这个分组名已经存在'); return; }
          customGroups = [...new Set(customGroups.map(g => g === oldName ? nextName : g))];
          if (!customGroups.includes(nextName)) customGroups.push(nextName);
          for (const a of pool) if (a.group === oldName) a.group = nextName;
          if (groupFilter === oldName) groupFilter = nextName;
          if (importGroup === oldName) importGroup = nextName;
          if (config.activeGroup === oldName) config.activeGroup = nextName;
          previewRoll = rollArtistString(pool, config);
          persist();
          ren.close();
          paint();
          if (sub.live !== false) renderSub();
          ctx.notify(`已改名为「${nextName}」`);
        });
        return;
      }

      const delBtn = ev.target.closest('[data-al-delete-group]');
      if (delBtn) {
        const target = delBtn.dataset.alDeleteGroup;
        const members = pool.filter(a => a.group === target);
        if (members.length && !await ctx.confirm(`删除分组「${target}」？`, `里面的 ${members.length} 位画师会移回「默认」，画师本身保留。`, {over: true})) return;
        customGroups = customGroups.filter(g => g !== target);
        for (const a of members) a.group = '默认';
        if (groupFilter === target) groupFilter = '';
        if (importGroup === target) importGroup = '默认';
        if (config.activeGroup === target) config.activeGroup = '';
        previewRoll = rollArtistString(pool, config);
        persist();
        paint();
        if (sub.live !== false) renderSub();
        ctx.notify(`已删除分组「${target}」`);
      }
    });
  }

  function openMoveGroupDialog(targets, title) {
    const groups = groupsOf();
    const sub = ctx.dialog(title, `<div class="pick-list">
      ${groups.map(g => `<button type="button" class="list-row" data-al-pick-dest="${esc(g)}">${icon('layers')}<span><strong>${esc(g)}</strong></span></button>`).join('')}
    </div>
    <div class="group pad" style="margin-top:10px">
      ${field('或新建一个分组并移入', `<div class="inline-row"><input type="text" data-al-dest-new maxlength="24" placeholder="新分组名称" autocomplete="off">${btn('al-dest-new-ok', '移入', 'chip-button')}</div>`)}
    </div>`, {over: true});
    const commitMove = dest => {
      const clean = String(dest || '').trim().slice(0, 24) || '默认';
      if (clean !== '默认' && !customGroups.includes(clean)) customGroups = [...customGroups, clean];
      for (const item of targets) item.group = clean;
      previewRoll = rollArtistString(pool, config);
      persist();
      sub.close();
      paint();
      ctx.notify(`已移到「${clean}」（${targets.length} 位）`);
    };
    sub.body.addEventListener('click', ev => {
      const pick = ev.target.closest('[data-al-pick-dest]');
      if (pick) { commitMove(pick.dataset.alPickDest); return; }
      if (ev.target.closest('[data-action=al-dest-new-ok]')) {
        const val = sub.body.querySelector('[data-al-dest-new]')?.value.trim();
        if (!val) { ctx.notify('请填写新分组名称'); return; }
        commitMove(val);
      }
    });
  }

  // ---------- Dictionary Settings Sub-sheet ----------
  async function openDictSheet() {
    const saved = await readCustomDict(ctx.win);
    const storedUrl = ctx.win?.localStorage?.getItem(DICT_URL_KEY) || '';
    let syncUrl = (!storedUrl || storedUrl === LEGACY_DICT_SYNC_URL) ? DEFAULT_DICT_SYNC_URL : storedUrl;
    if (storedUrl === LEGACY_DICT_SYNC_URL) {
      try { ctx.win?.localStorage?.setItem(DICT_URL_KEY, DEFAULT_DICT_SYNC_URL); } catch { /* ignore */ }
    }
    let syncing = false;
    const sub = ctx.dialog('画师词库设置', '', {over: true});
    const renderSub = (extra = saved) => {
      const updatedAt = extra?.updatedAt ? new Date(extra.updatedAt).toLocaleDateString('zh-CN') : '';
      sub.body.innerHTML = `<div class="group pad">
        <p style="margin:0"><b>内置 Danbooru 画师词库：</b>约 12.6 万位画师（含 2.3 万官方别名，离线可用）。</p>
        <p class="hint" style="margin:6px 0 0;padding:0">扩展词库：${extra?.count ? `已加载 ${extra.count} 条${updatedAt ? `（${updatedAt} 更新）` : ''}` : '未添加'} · 个人确认有效：${whitelist.length} 位。</p>
      </div>
      <div class="group pad">
        <div class="field" style="margin:0">
          <span>在线词库地址（支持 Danbooru 4 列含别名 CSV、artist.csv 或 .txt）</span>
          <input type="url" data-al-dict-url value="${esc(syncUrl)}" placeholder="${esc(DEFAULT_DICT_SYNC_URL)}" autocomplete="off">
        </div>
        <div class="al-import-actions" style="margin-top:8px">
          ${btn('al-dict-sync', icon('refresh') + (syncing ? '正在拉取词库…' : '在线同步最新词库'), 'primary', syncing ? 'disabled' : '')}
          <label class="secondary al-file-btn">${icon('file')}导入本地词库<input type="file" data-al-dict-file accept=".csv,.txt,.tsv,text/plain,text/csv" hidden></label>
          ${btn('al-dict-clear', icon('trash') + '清扩展词库', 'secondary', extra?.count ? '' : 'disabled')}
        </div>
        <p class="hint" style="margin:6px 0 0;padding:0">使用默认地址同步时会自动查找公开仓库里最新日期的 Danbooru 词库（含画师别名重定向），也可导入本地 CSV；新词库会与内置词库自动合并保存。</p>
      </div>`;
    };
    renderSub();

    sub.body.addEventListener('input', e => {
      if (e.target.matches('[data-al-dict-url]')) {
        syncUrl = e.target.value.trim();
        try { ctx.win?.localStorage?.setItem(DICT_URL_KEY, syncUrl); } catch { /* ignore */ }
      }
    });
    sub.body.addEventListener('change', async e => {
      if (!e.target.matches('[data-al-dict-file]')) return;
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      try {
        if (file.size > 20 * 1024 * 1024) throw Error('词库文件超过 20 MB');
        const text = await file.text();
        const parsed = parseArtistIndexText(text);
        if (!parsed.list.length) throw Error('文件里没有解析出画师词条');
        const rec = {text, count: parsed.list.length, updatedAt: Date.now(), source: file.name};
        await writeCustomDict(ctx.win, rec);
        ctx.notify(`已导入扩展词库（${parsed.list.length} 条），点「全部重查」即可生效`);
        renderSub(rec);
      } catch (err) {
        ctx.notify(err.message || '导入词库失败', {error: true});
      }
    });
    sub.body.addEventListener('click', async e => {
      const act = e.target.closest('[data-action]')?.dataset.action;
      if (!act) return;
      if (act === 'al-dict-sync') {
        const rawUrl = (syncUrl || DEFAULT_DICT_SYNC_URL).trim();
        if (!/^https?:\/\//i.test(rawUrl)) { ctx.notify('请填写有效的 http/https 词库地址', {error: true}); return; }
        syncing = true;
        renderSub();
        try {
          const url = await resolveLatestDictUrl(rawUrl, u => ctx.win.fetch(u));
          const resp = await ctx.win.fetch(url);
          if (!resp.ok) throw Error(`下载失败（HTTP ${resp.status}）`);
          const text = await resp.text();
          const parsed = parseArtistIndexText(text);
          if (!parsed.list.length) throw Error('下载到的内容里没有画师词条');
          const rec = {text, count: parsed.list.length, updatedAt: Date.now(), source: url};
          await writeCustomDict(ctx.win, rec);
          ctx.notify(`词库同步成功（${parsed.list.length} 条），正在按新词库重查…`);
          syncing = false;
          sub.close();
          await startVerify(true);
        } catch (err) {
          syncing = false;
          ctx.notify((err.message || '在线同步失败') + '（网络受限时也可下载 CSV 后点「导入本地词库」）', {error: true});
          if (sub.live !== false) renderSub();
        }
      } else if (act === 'al-dict-clear') {
        await writeCustomDict(ctx.win, null);
        ctx.notify('已清空扩展词库，恢复使用内置词库');
        renderSub(null);
      }
    });
  }

  // ---------- Actions ----------
  function findCardById(cardId) {
    for (const r of rounds) {
      const c = (r.cards || []).find(x => x.id === cardId);
      if (c) return {round: r, card: c};
    }
    return null;
  }

  async function startVerify(force = false) {
    if (verifying) return;
    const modelKey = 'v4:' + modelFamily(state().params?.model);
    const pending = pool.filter(a => force || a.status === 'unchecked' || a.checkedModel !== modelKey);
    if (!pending.length) {
      ctx.notify('所有画师都已查证过，点「全部重查」可重新核对');
      return;
    }
    verifying = true;
    verifyAbort = makeAbort();
    verifyProgress = {done: 0, total: pending.length, verified: 0, suggestion: 0, missing: 0, failed: 0};
    paint();

    let lastProgressPaint = 0;
    const updateVerifyBarInPlace = prog => {
      if (disposed || tab !== 'pool') return;
      const now = Date.now();
      if (prog.done < prog.total && now - lastProgressPaint < 80) return;
      lastProgressPaint = now;
      const pct = prog.total ? Math.round((prog.done / prog.total) * 100) : 0;
      const bar = d.body.querySelector('[data-al-verify-bar]');
      const meta = d.body.querySelector('[data-al-verify-meta]');
      if (bar) bar.style.width = `${pct}%`;
      if (meta) meta.textContent = `正在查证 ${prog.done} / ${prog.total} · 已收录 ${prog.verified} · 待修正 ${prog.suggestion} · 未在词库 ${prog.missing}`;
    };

    try {
      const localIndex = await getEffectiveIndex();
      if (disposed || verifyAbort.signal.aborted) return;

      const remoteSuggest = api.drawReady() ? (word, opts) => api.naiSuggestTags(word, opts) : null;
      if (!localIndex?.list?.length && !remoteSuggest) {
        ctx.notify('未加载本地词库且未填写 NovelAI 密钥，暂时无法查证；可以直接去试炼台抽组合', {error: true});
        return;
      }

      const summary = await verifyArtists(pool, remoteSuggest, {
        concurrency: 3,
        signal: verifyAbort.signal,
        modelKey,
        force,
        localIndex,
        onItem: (item, res) => {
          item.status = res.status;
          item.canonical = res.canonical;
          item.source = res.source || '';
          item.count = res.count;
          item.candidates = res.candidates;
          item.checkedModel = res.checkedModel;
        },
        onProgress: prog => {
          verifyProgress = prog;
          updateVerifyBarInPlace(prog);
        },
      });
      persist();
      if (summary.fatalError && !localIndex?.list?.length) {
        ctx.notify('查证中断：' + summary.fatalError + '（可直接跳过查证去试炼）', {error: true});
      } else if (summary.aborted) {
        ctx.notify(`已暂停查证（已完成 ${summary.done}/${summary.total}）`);
      } else {
        ctx.notify(`查证完成：已收录 ${summary.verified} · 相近画师 ${summary.suggestion} · 未在词库 ${summary.missing}`);
      }
    } finally {
      verifying = false;
      verifyAbort = null;
      if (!disposed) paint();
    }
  }

  async function startRound(mode = 'blind') {
    if (running) return;
    if (!api.drawReady()) {
      ctx.notify(api.drawMissing(), {error: true});
      return;
    }
    const parents = mode === 'blind' ? [] : likedCards();
    if (mode !== 'blind' && !parents.length) {
      ctx.notify('请先标星至少 1 张喜欢的图作为参考');
      return;
    }
    const batch = Math.max(1, Math.min(8, Number(config.batchSize) || 4));
    const drawState = state();
    const curStyle = style();
    const lockSeed = config.lockSeed !== false;
    const scenePrompt = String(config.testPrompt || '').trim() || String(currentPrompt() || '').trim() || SAMPLE_TEST_PROMPT;
    const roundSeed = lockSeed
      ? (Number.isInteger(Number(config.seed)) && Number(config.seed) >= 0 ? Number(config.seed) : Math.floor(Math.random() * 4294967295))
      : -1;

    // Roll recipes BEFORE quoting/charging so locked-seed rounds can deduplicate identical recipes
    // and never ask for or waste extra quotas/Anlas on duplicate (prompt + same seed) requests.
    const seenRecipes = new Set();
    const cards = [];
    for (let i = 0; i < batch; i++) {
      let rolled = null;
      for (let attempt = 0; attempt < 12; attempt++) {
        const candidate = mode === 'blind'
          ? rollArtistString(pool, config)
          : breedArtistString(parents, pool, config, {mode});
        rolled = candidate;
        if (!seenRecipes.has(candidate.text)) break;
      }
      if (!rolled?.text) {
        if (!cards.length) {
          ctx.notify('可用画师数量不足，请检查筛选或分组设置', {error: true});
          return;
        }
        break;
      }
      if (lockSeed && seenRecipes.has(rolled.text)) continue;
      seenRecipes.add(rolled.text);
      cards.push({
        id: `c-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
        items: rolled.items,
        text: rolled.text,
        photoId: '',
        seed: roundSeed,
        liked: false,
        savedStyleName: '',
        status: 'pending',
        error: '',
      });
    }

    if (!cards.length) {
      ctx.notify('可用画师数量不足，请检查筛选或分组设置', {error: true});
      return;
    }

    const q = api.drawQuote(drawState.params);
    const paid = await askPaid(q, cards.length);
    if (paid === false) return;

    if (lockSeed && cards.length < batch) {
      ctx.notify(`锁种子模式下可用不重复组合仅 ${cards.length} 种，已自动去重为画 ${cards.length} 张`);
    }

    const round = {
      id: `r-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      index: (rounds[rounds.length - 1]?.index || 0) + 1,
      mode,
      seed: roundSeed,
      prompt: scenePrompt,
      createdAt: Date.now(),
      cards,
    };
    rounds = [...rounds, round].slice(-MAX_ROUNDS);
    activeRoundId = round.id;
    tab = 'results';
    running = true;
    runAbort = makeAbort();
    runStatus = `准备绘制第 1 / ${cards.length} 张…`;
    persist();
    paint();

    try {
      for (let i = 0; i < cards.length; i++) {
        const card = cards[i];
        if (disposed || runAbort.signal.aborted) {
          card.status = 'cancelled';
          continue;
        }
        card.status = 'running';
        runStatus = `正在绘制第 ${i + 1} / ${cards.length} 张…`;
        paint();
        try {
          const made = await api.generateImage({
            prompt: joinWords([card.text, curStyle?.positive, scenePrompt]),
            negative: joinWords([curStyle?.negative, currentNegative()]),
            characters: [],
            params: {...drawState.params, seed: roundSeed},
            allowPaid: paid === true,
            name: 'NovelAI',
            label: `画师炼丹 R${round.index} · ${i + 1}/${cards.length}`,
          });
          if (disposed || runAbort.signal.aborted) {
            card.status = 'cancelled';
            continue;
          }
          card.photoId = made.photoId;
          card.seed = made.seed ?? roundSeed;
          card.status = 'done';
          missingPhotos.delete(made.photoId);
          if (made.blob && !thumbUrls.has(made.photoId)) {
            const url = ctx.win.URL.createObjectURL(made.blob);
            thumbUrls.set(made.photoId, url);
            fullUrls.set(made.photoId, url);
          } else {
            await ensureCardPhoto(made.photoId);
          }
        } catch (err) {
          if (err?.cancelled || runAbort.signal.aborted) {
            card.status = 'cancelled';
          } else {
            card.status = 'error';
            card.error = err?.message || '生成失败';
          }
        }
        persist();
        paint();
      }
      if (paid === true) onAfterPaid();
    } finally {
      running = false;
      runStatus = '';
      runAbort = null;
      persist();
      if (!disposed) paint();
    }
  }

  function defaultStyleNameFor(card) {
    const shortNames = (card.items || [])
      .slice(0, 2)
      .map(x => String(x.name || '').replace(/\s*\([^)]*\)$/, '').trim())
      .filter(Boolean)
      .join(' + ');
    const base = `炼丹 · ${shortNames || '新画风'}`;
    return base.length > 22 ? base.slice(0, 21).trimEnd() + '…' : base;
  }

  async function commitSaveStyle(card, rawName) {
    const name = String(rawName || '').trim().slice(0, 40) || defaultStyleNameFor(card);
    const curStyle = style();
    const created = api.saveStyle({
      name,
      artist: card.text,
      positive: curStyle?.positive || '',
      negative: curStyle?.negative || '',
      params: curStyle?.params,
    });
    api.saveDraw({activeStyle: created.id});
    if (card.photoId) {
      try {
        const photo = await api.getPhoto(card.photoId);
        if (photo?.blob) await api.setStyleCover(created.id, photo.blob);
      } catch { /* cover optional */ }
    }
    card.savedStyleName = created.name;
    persist();
    onStyleChanged();
    if (!disposed) paint();
    ctx.notify(`已存为画风「${created.name}」并设为当前画风`);
    return created;
  }

  function saveCardAsStyle(card) {
    const suggested = card.savedStyleName || defaultStyleNameFor(card);
    const sub = ctx.dialog('存为画风', `<div class="group pad">
      ${field('画风名称', `<input type="text" data-al-style-name value="${esc(suggested)}" maxlength="40" placeholder="给这组画风起个名字" autocomplete="off">`)}
      <div class="field" style="margin:0"><span>画师串</span><p class="al-preview-code">${esc(card.text)}</p></div>
      <p class="hint" style="margin:6px 0 0;padding:0">会自动沿用当前画风的固定正负面和参数，并把这张试炼图设为画风效果图。</p>
    </div>
    <div class="actions">${btn('al-confirm-save-style', icon('check') + '保存并启用画风', 'primary')}</div>`, {over: true});
    const nameInput = sub.body.querySelector('[data-al-style-name]');
    nameInput?.focus({preventScroll: true});
    nameInput?.select?.();
    sub.body.addEventListener('click', async ev => {
      const saveBtn = ev.target.closest('[data-action=al-confirm-save-style]');
      if (!saveBtn || saveBtn.disabled) return;
      saveBtn.disabled = true;
      saveBtn.textContent = '正在保存…';
      try {
        await commitSaveStyle(card, nameInput?.value);
        sub.close();
      } catch (err) {
        saveBtn.disabled = false;
        saveBtn.innerHTML = icon('check') + '保存并启用画风';
        ctx.notify(err?.message || '保存画风失败', {error: true});
      }
    });
  }

  function openCardViewer(round, card, fromEl) {
    const doneCards = (round.cards || []).filter(c => c.status === 'done' && c.photoId && (fullUrls.has(c.photoId) || thumbUrls.has(c.photoId)));
    const startIdx = Math.max(0, doneCards.findIndex(c => c.id === card.id));
    if (!doneCards.length || disposed) return;
    let viewer = null;
    const upgradeFull = idx => {
      const target = doneCards[idx];
      if (!target?.photoId || fullUrls.has(target.photoId)) return;
      ensureFullUrl(target.photoId).then(url => {
        if (url && !disposed) viewer?.setSrc?.(idx, url);
      });
    };
    viewer = openImageViewer({
      doc: ctx.doc,
      from: fromEl,
      gallery: {
        items: doneCards.map((c, idx) => ({
          src: fullUrls.get(c.photoId) || thumbUrls.get(c.photoId),
          alt: `第 ${round.index} 轮 #${idx + 1}`,
          caption: c.text,
        })),
        index: startIdx,
        onIndex: upgradeFull,
      },
      actions: [
        {
          label: i => doneCards[i]?.liked ? '已喜欢' : '喜欢',
          run: i => {
            const target = doneCards[i];
            if (!target) return false;
            target.liked = !target.liked;
            persist();
            paint();
            ctx.notify(target.liked ? '已选作下轮调配参考' : '已取消喜欢标记');
            return false;
          },
        },
        {
          label: '复制',
          run: async i => {
            const target = doneCards[i];
            if (target && await copyText(ctx, target.text)) ctx.notify('已复制画师串');
            return false;
          },
        },
        {
          label: '存画风',
          run: i => {
            const target = doneCards[i];
            if (target) saveCardAsStyle(target);
          },
        },
      ],
    });
    upgradeFull(startIdx);
  }

  // ---------- Event Delegation ----------
  d.overlay.addEventListener('click', e => {
    if (!e.target.closest('[data-action=al-help]')) return;
    ctx.dialog('画师炼丹怎么玩', `<div class="group pad">
      <p><b>1. 建画师库：</b>粘贴或导入名单（支持纯名字、artist: / artist 空格、单双冒号权重与 {{}} 语法），也可一键从已有画风提取，会自动过滤质量词；点每行分组胶囊或顶部分组条可随时整理分组。</p>
      <p><b>2. 免费查证（0 Anlas）：</b>核对内置 12.6 万 Danbooru 画师词库（含 2.3 万官方别名重定向），保留下划线方便直接回 D 站核对；在「管理 → 词库设置」里可随时在线同步最新词库或导入本地 CSV，也可以手动把新画师「标为有效」。</p>
      <p><b>3. 随机试炼：</b>锁定同轮相同种子，固定测试画面，逐张出图对比不同组合的画风差异；开启「总权重平衡」可防止权重全高炸图。</p>
      <p><b>4. 选优调配：</b>给喜欢的图点星标，选「融合重组」「微调权重」或「换入新画师」继续调配下一轮；满意后点「存画风」连效果图一起保存。</p>
    </div>`, {over: true});
  });

  d.body.addEventListener('toggle', e => {
    if (e.target.matches('[data-al-import-fold]')) importOpen = e.target.open;
  }, true);

  d.body.addEventListener('input', e => {
    const el = e.target;
    if (el.matches('[data-al-draft]')) { importDraft = el.value; return; }
    if (el.matches('[data-al-import-group]')) { importGroup = el.value; return; }
    if (el.matches('[data-al-search]')) {
      searchQuery = el.value;
      visibleLimit = PAGE_STEP;
      const start = el.selectionStart, end = el.selectionEnd;
      paint();
      const nextSearch = d.body.querySelector('[data-al-search]');
      if (nextSearch) {
        nextSearch.focus({preventScroll: true});
        if (typeof start === 'number' && typeof end === 'number') nextSearch.setSelectionRange(start, end);
      }
      return;
    }
    const cfgKey = el.dataset.alCfg;
    if (cfgKey) {
      if (cfgKey === 'testPrompt') {
        config.testPrompt = el.value;
        persist();
      } else if (cfgKey === 'seed') {
        config.seed = el.value === '' ? -1 : Math.max(-1, Math.floor(Number(el.value) || -1));
        persist();
      } else if (cfgKey === 'minCount' || cfgKey === 'maxCount') {
        const val = Math.max(1, Math.min(12, Math.round(Number(el.value) || 1)));
        config[cfgKey] = val;
        if (config.minCount > config.maxCount) {
          if (cfgKey === 'minCount') {
            config.maxCount = val;
            const mate = d.body.querySelector('[data-al-cfg=maxCount]');
            if (mate) mate.value = String(val);
          } else {
            config.minCount = val;
            const mate = d.body.querySelector('[data-al-cfg=minCount]');
            if (mate) mate.value = String(val);
          }
        }
        previewRoll = rollArtistString(pool, config);
        const codeEl = d.body.querySelector('.al-preview-code');
        if (codeEl) codeEl.textContent = previewRoll.text || '当前筛选条件下没有可用画师';
        persist();
      } else if (cfgKey === 'minWeight' || cfgKey === 'maxWeight') {
        const val = Math.max(0.2, Math.min(2.5, Number(el.value) || 0.65));
        config[cfgKey] = Number(val.toFixed(2));
        if (config.minWeight > config.maxWeight) {
          if (cfgKey === 'minWeight') {
            config.maxWeight = config.minWeight;
            const mate = d.body.querySelector('[data-al-cfg=maxWeight]');
            if (mate) mate.value = String(config.maxWeight);
          } else {
            config.minWeight = config.maxWeight;
            const mate = d.body.querySelector('[data-al-cfg=minWeight]');
            if (mate) mate.value = String(config.minWeight);
          }
        }
        previewRoll = rollArtistString(pool, config);
        const codeEl = d.body.querySelector('.al-preview-code');
        if (codeEl) codeEl.textContent = previewRoll.text || '当前筛选条件下没有可用画师';
        persist();
      }
    }
  });

  d.body.addEventListener('change', async e => {
    const el = e.target;
    if (el.matches('[data-al-file]')) {
      const file = el.files?.[0];
      el.value = '';
      if (!file) return;
      try {
        if (file.size > 4 * 1024 * 1024) throw Error('文件超过 4 MB');
        const text = await file.text();
        const incoming = parseArtistInput(text, {group: importGroup.trim() || '默认'});
        if (!incoming.length) throw Error('文件里没有识别到画师 tag');
        const {added, skipped} = mergeIncoming(incoming);
        importOpen = false;
        ctx.notify(`导入了 ${added} 位画师` + (skipped ? `（跳过 ${skipped} 位重复）` : ''));
        paint();
      } catch (err) {
        ctx.notify(err.message || '导入失败', {error: true});
      }
      return;
    }
    if (el.dataset.alCfg === 'activeGroup') {
      config.activeGroup = el.value;
      previewRoll = rollArtistString(pool, config);
      persist();
      paint();
      return;
    }
    const toggleKey = el.dataset.field || el.dataset.toggle;
    if (toggleKey === 'al-balance') {
      config.balanceWeights = el.checked;
      previewRoll = rollArtistString(pool, config);
      persist();
      paint();
    } else if (toggleKey === 'al-prefix') {
      config.usePrefix = el.checked;
      previewRoll = rollArtistString(pool, config);
      persist();
      paint();
    } else if (toggleKey === 'al-only-verified') {
      config.onlyVerified = el.checked;
      previewRoll = rollArtistString(pool, config);
      persist();
      paint();
    } else if (toggleKey === 'al-lock-seed') {
      config.lockSeed = el.checked;
      persist();
      paint();
    }
  });

  d.body.addEventListener('click', async e => {
    const tabBtn = e.target.closest('[data-al-tab]');
    if (tabBtn) {
      tab = tabBtn.dataset.alTab;
      if (tab === 'roll' && !previewRoll?.text && pool.length) previewRoll = rollArtistString(pool, config);
      paint();
      return;
    }

    const groupPickBtn = e.target.closest('[data-al-group-pick]');
    if (groupPickBtn) {
      groupFilter = groupPickBtn.dataset.alGroupPick;
      if (groupFilter) importGroup = groupFilter;
      visibleLimit = PAGE_STEP;
      paint();
      return;
    }

    const moveGroupBtn = e.target.closest('[data-al-move-group]');
    if (moveGroupBtn) {
      const item = pool.find(a => a.key === moveGroupBtn.dataset.alMoveGroup);
      if (item) openMoveGroupDialog([item], `移动「${item.name}」到分组`);
      return;
    }

    const filterBtn = e.target.closest('[data-al-filter]');
    if (filterBtn) {
      statusFilter = filterBtn.dataset.alFilter;
      visibleLimit = PAGE_STEP;
      paint();
      return;
    }

    const roundBtn = e.target.closest('[data-al-round]');
    if (roundBtn) {
      activeRoundId = roundBtn.dataset.alRound;
      paint();
      return;
    }

    const toggleBtn = e.target.closest('[data-al-toggle]');
    if (toggleBtn) {
      const item = pool.find(a => a.key === toggleBtn.dataset.alToggle);
      if (item) {
        item.enabled = item.enabled === false;
        previewRoll = rollArtistString(pool, config);
        persist();
        paint();
      }
      return;
    }

    const copyNameBtn = e.target.closest('[data-al-copy-name]');
    if (copyNameBtn) {
      const item = pool.find(a => a.key === copyNameBtn.dataset.alCopyName);
      if (item && await copyText(ctx, item.name)) ctx.notify(`已复制 ${item.name}`);
      return;
    }

    const lockBtn = e.target.closest('[data-al-lock]');
    if (lockBtn) {
      const item = pool.find(a => a.key === lockBtn.dataset.alLock);
      if (item) {
        item.locked = !item.locked;
        if (item.locked) item.enabled = true;
        previewRoll = rollArtistString(pool, config);
        persist();
        paint();
      }
      return;
    }

    const delBtn = e.target.closest('[data-al-del]');
    if (delBtn) {
      pool = pool.filter(a => a.key !== delBtn.dataset.alDel);
      previewRoll = rollArtistString(pool, config);
      persist();
      paint();
      return;
    }

    const confirmBtn = e.target.closest('[data-al-confirm]');
    if (confirmBtn) {
      const item = pool.find(a => a.key === confirmBtn.dataset.alConfirm);
      if (item) {
        item.status = 'verified';
        item.canonical = item.name;
        item.source = 'whitelist';
        item.candidates = [];
        if (!whitelist.includes(item.name)) {
          whitelist = [...whitelist, item.name];
          writeWhitelist(ctx.win, whitelist);
        }
        persist();
        paint();
        ctx.notify(`已将 ${item.name} 标为有效画师`);
      }
      return;
    }

    const applyBtn = e.target.closest('[data-al-apply]');
    if (applyBtn) {
      const oldKey = applyBtn.dataset.alApply;
      const candName = cleanArtistName(applyBtn.dataset.alCand);
      const candCount = Number(applyBtn.dataset.alCandCount) || 0;
      const newKey = artistKey(candName);
      const idx = pool.findIndex(a => a.key === oldKey);
      if (idx >= 0 && newKey) {
        const dup = pool.find(a => a.key === newKey && a.key !== oldKey);
        if (dup) {
          dup.status = 'verified';
          dup.canonical = candName;
          dup.count = Math.max(dup.count || 0, candCount);
          pool.splice(idx, 1);
        } else {
          const item = pool[idx];
          item.key = newKey;
          item.name = candName;
          item.canonical = candName;
          item.source = 'danbooru';
          item.status = 'verified';
          item.count = candCount;
          item.candidates = [];
        }
        previewRoll = rollArtistString(pool, config);
        persist();
        paint();
        ctx.notify(`已改用 ${candName}`);
      }
      return;
    }

    const weightModeBtn = e.target.closest('[data-al-weight-mode]');
    if (weightModeBtn) {
      config.weightMode = weightModeBtn.dataset.alWeightMode;
      previewRoll = rollArtistString(pool, config);
      persist();
      paint();
      return;
    }

    const batchBtn = e.target.closest('[data-al-batch]');
    if (batchBtn) {
      config.batchSize = Number(batchBtn.dataset.alBatch) || 4;
      persist();
      paint();
      return;
    }

    const likeBtn = e.target.closest('[data-al-like]');
    if (likeBtn) {
      const hit = findCardById(likeBtn.dataset.alLike);
      if (hit) {
        hit.card.liked = !hit.card.liked;
        persist();
        paint();
      }
      return;
    }

    const zoomBtn = e.target.closest('[data-al-zoom]');
    if (zoomBtn) {
      const hit = findCardById(zoomBtn.dataset.alZoom);
      if (hit) await openCardViewer(hit.round, hit.card, zoomBtn);
      return;
    }

    const copyCardBtn = e.target.closest('[data-al-copy-card]');
    if (copyCardBtn) {
      const hit = findCardById(copyCardBtn.dataset.alCopyCard);
      if (hit && await copyText(ctx, hit.card.text)) ctx.notify('已复制画师串');
      return;
    }

    const expandCardBtn = e.target.closest('[data-al-expand-card]');
    if (expandCardBtn) {
      const id = expandCardBtn.dataset.alExpandCard;
      if (expandedCards.has(id)) expandedCards.delete(id);
      else expandedCards.add(id);
      paint();
      return;
    }

    const saveCardBtn = e.target.closest('[data-al-save-card]');
    if (saveCardBtn) {
      const hit = findCardById(saveCardBtn.dataset.alSaveCard);
      if (hit) saveCardAsStyle(hit.card);
      return;
    }

    const breedBtn = e.target.closest('[data-al-breed]');
    if (breedBtn && !breedBtn.disabled) {
      await startRound(breedBtn.dataset.alBreed);
      return;
    }

    const action = e.target.closest('[data-action]')?.dataset.action;
    if (!action) return;

    switch (action) {
      case 'al-manage-groups': openManageGroupsDialog(); break;
      case 'al-import-text': {
        const incoming = parseArtistInput(importDraft, {group: importGroup.trim() || '默认'});
        if (!incoming.length) { ctx.notify('请先粘贴至少一个画师名字或 tag'); return; }
        const {added, skipped} = mergeIncoming(incoming);
        importDraft = '';
        importOpen = false;
        ctx.notify(`已加入 ${added} 位画师` + (skipped ? `（跳过 ${skipped} 位重复）` : ''));
        paint();
        break;
      }
      case 'al-import-styles': {
        const styles = state().styles || [];
        let localIndex = null;
        try { localIndex = await getEffectiveIndex(); } catch { /* optional */ }
        if (disposed) return;
        const incoming = extractArtistsFromStyles(styles, {
          group: importGroup.trim() || '来自画风',
          localIndex,
        });
        if (!incoming.length) { ctx.notify('现有画风里没有识别到画师 tag（质量词已自动忽略）'); return; }
        const {added, skipped} = mergeIncoming(incoming);
        importOpen = false;
        ctx.notify(`从画风提取了 ${added} 位画师` + (skipped ? `（跳过 ${skipped} 位重复）` : ''));
        paint();
        break;
      }
      case 'al-verify-start': await startVerify(false); break;
      case 'al-verify-all': await startVerify(true); break;
      case 'al-verify-stop': verifyAbort?.abort(); break;
      case 'al-fix-all': {
        let fixed = 0;
        const merged = new Map();
        for (const item of pool) {
          if (item.status === 'suggestion' && item.canonical) {
            const name = cleanArtistName(item.canonical);
            const key = artistKey(name);
            if (!merged.has(key)) {
              merged.set(key, {...item, key, name, canonical: name, source: 'danbooru', status: 'verified', candidates: []});
            }
            fixed++;
          } else if (!merged.has(item.key)) {
            merged.set(item.key, item);
          }
        }
        pool = [...merged.values()];
        previewRoll = rollArtistString(pool, config);
        persist();
        paint();
        ctx.notify(`已一键修正 ${fixed} 位画师`);
        break;
      }
      case 'al-drop-missing': {
        const missingCount = pool.filter(a => a.status === 'missing').length;
        if (!missingCount) return;
        if (missingCount >= 5 && !await ctx.confirm(`移除 ${missingCount} 位未在词库里的画师？`, '已收录和未查证的画师会保留。', {over: true})) return;
        pool = pool.filter(a => a.status !== 'missing');
        if (statusFilter === 'missing') statusFilter = 'all';
        previewRoll = rollArtistString(pool, config);
        persist();
        paint();
        ctx.notify(`已移除 ${missingCount} 位未在词库里的画师`);
        break;
      }
      case 'al-pool-menu': {
        const shownList = filteredPool();
        const m = ctx.dialog('管理画师库', `<div class="pick-list">
          ${btn('al-dict-open', icon('refresh') + '<span><strong>词库设置</strong><small>在线同步最新 Danbooru 词库或导入 CSV</small></span>', 'list-row')}
          ${shownList.length ? btn('al-batch-group', icon('layers') + `<span><strong>将当前 ${shownList.length} 位移到分组</strong><small>批量归类当前筛选出的画师</small></span>`, 'list-row') : ''}
          ${btn('al-enable-all', icon('check') + '<span><strong>全部启用</strong></span>', 'list-row')}
          ${btn('al-disable-all', icon('minus') + '<span><strong>全部停用</strong></span>', 'list-row')}
          ${btn('al-unlock-all', icon('unlock') + '<span><strong>取消全部必带</strong></span>', 'list-row')}
          ${btn('al-clear-pool', icon('trash') + '<span><strong>清空画师库</strong></span>', 'list-row danger-text')}
        </div>`, {over: true});
        m.body.addEventListener('click', async ev => {
          const act = ev.target.closest('[data-action]')?.dataset.action;
          if (!act) return;
          m.close();
          if (act === 'al-dict-open') { await openDictSheet(); return; }
          if (act === 'al-batch-group') { openMoveGroupDialog(shownList, `将 ${shownList.length} 位画师移到分组`); return; }
          if (act === 'al-enable-all') pool.forEach(a => { a.enabled = true; });
          else if (act === 'al-disable-all') pool.forEach(a => { a.enabled = false; });
          else if (act === 'al-unlock-all') pool.forEach(a => { a.locked = false; });
          else if (act === 'al-clear-pool') {
            if (!await ctx.confirm(`清空全部 ${pool.length} 位画师？`, '试炼记录会保留。', {over: true})) return;
            pool = [];
            importOpen = true;
          }
          previewRoll = rollArtistString(pool, config);
          persist();
          paint();
        });
        break;
      }
      case 'al-show-more': visibleLimit += PAGE_STEP; paint(); break;
      case 'al-goto-pool': tab = 'pool'; importOpen = true; paint(); break;
      case 'al-goto-roll': tab = 'roll'; paint(); break;
      case 'al-reroll':
        previewRoll = rollArtistString(pool, config);
        paint();
        break;
      case 'al-copy-preview':
        if (previewRoll?.text && await copyText(ctx, previewRoll.text)) ctx.notify('已复制画师串');
        break;
      case 'al-prompt-sample':
        config.testPrompt = SAMPLE_TEST_PROMPT;
        persist();
        paint();
        break;
      case 'al-prompt-sync': {
        const cur = String(currentPrompt() || '').trim();
        if (cur) { config.testPrompt = cur; persist(); paint(); }
        break;
      }
      case 'al-dice-seed':
        config.seed = Math.floor(Math.random() * 4294967295);
        persist();
        paint();
        break;
      case 'al-run-blind': await startRound('blind'); break;
      case 'al-run-stop':
        runAbort?.abort();
        api.cancelAllDraws?.();
        ctx.notify('正在停止剩余出图');
        break;
      case 'al-clear-likes':
        for (const r of rounds) for (const c of r.cards || []) c.liked = false;
        persist();
        paint();
        break;
      case 'al-clear-rounds':
        if (!await ctx.confirm('清空试炼记录？', '画出来的图仍保留在相册里，这里只清掉试炼轮次记录。', {over: true})) return;
        rounds = [];
        activeRoundId = '';
        persist();
        paint();
        break;
    }
  });

  paint();
  return d;
}

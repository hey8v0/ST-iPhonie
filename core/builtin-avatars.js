// Universal built-in avatar catalog (240 curated 192×192 WebP avatars across 8 styles)
// and per-environment sticky non-repeating allocator for groups, contacts, crowd members,
// forum netizens, and peek-phone contacts. Pure module: zero DOM, zero network.

import {BUILTIN_AVATAR_CATEGORIES as RAW_CATEGORIES, BUILTIN_AVATAR_ROWS} from './builtin-avatar-data.js';

const STORAGE_KEY = 'st-iphonie-avatar-alloc-v1';
const MAX_ENVS = 24;
const MAX_SLOTS_PER_ENV = 320;
// Solo human-silhouette avatars look great on individual contacts/netizens; avoid them as first-choice group icons.
const SOLO_SILHOUETTE_IDS = new Set(['022', '040', '103', '176']);

export const BUILTIN_AVATARS = Object.freeze(
  BUILTIN_AVATAR_ROWS.map(([id, cat, name]) => Object.freeze({id, cat, name})),
);

const BY_ID = new Map(BUILTIN_AVATARS.map(item => [item.id, item]));
const BY_CAT = new Map();
for (const cat of RAW_CATEGORIES) BY_CAT.set(cat.id, []);
for (const item of BUILTIN_AVATARS) {
  if (!BY_CAT.has(item.cat)) BY_CAT.set(item.cat, []);
  BY_CAT.get(item.cat).push(item);
}

export const BUILTIN_AVATAR_CATEGORIES = Object.freeze(
  RAW_CATEGORIES.map(c => Object.freeze({id: c.id, label: c.label, count: (BY_CAT.get(c.id) || []).length})),
);

export const BUILTIN_AVATAR_COUNT = BUILTIN_AVATARS.length;

export function builtinAvatarById(id) {
  const clean = String(id || '').trim();
  return clean ? BY_ID.get(clean) || null : null;
}

export function builtinAvatarsInCategory(categoryId = 'all') {
  const cat = String(categoryId || 'all').trim();
  if (!cat || cat === 'all') return BUILTIN_AVATARS;
  return BY_CAT.get(cat) || [];
}

const URL_CACHE = new Map();
export function builtinAvatarUrl(id) {
  const item = builtinAvatarById(id);
  if (!item) return '';
  let href = URL_CACHE.get(item.id);
  if (!href) {
    try {
      href = new URL(`../avatars/${item.id}.webp`, import.meta.url).href;
    } catch {
      href = `../avatars/${item.id}.webp`;
    }
    URL_CACHE.set(item.id, href);
  }
  return href;
}

function fnv1a(text) {
  let h = 2166136261;
  const s = String(text || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Suggests ordered style categories that best match a group or individual name/scene hint. */
export function preferredAvatarCategories(kind = 'person', name = '', hint = '') {
  const text = `${String(name || '')} ${String(hint || '')}`.trim();
  if (kind === 'group') {
    if (/家族|父母|爸妈|亲戚|长辈|家里|一家|老家|宗亲|亲友/.test(text)) return ['group', 'oriental', 'food'];
    if (/古风|仙侠|江湖|宗门|书院|王府|朝堂|武林|修仙|书斋|茶社/.test(text)) return ['oriental', 'moody', 'group'];
    if (/吃货|干饭|夜宵|烧烤|火锅|甜品|探店|奶茶|咖啡|下午茶|闺蜜|姐妹|吃瓜|茶话/.test(text)) return ['food', 'drinks', 'group', 'pets'];
    if (/班|学|校|舍|寝室|宿舍|课题|实验|考研|自习|同学|辅导员|老师|图书馆/.test(text)) return ['group', 'minimal', 'drinks', 'funny'];
    if (/公司|工作|部门|项目|同事|职场|办公|研发|运营|市场|客户|业主|物业|小区|邻里|快递|外卖/.test(text)) return ['group', 'minimal', 'moody', 'drinks'];
    if (/游戏|开黑|战队|副本|二次元|追星|同好|漫展|夜猫|露营|好友|发小|死党|兄弟|朋友|搞怪|沙雕/.test(text)) return ['group', 'funny', 'pets', 'moody'];
    return ['group', 'minimal', 'pets', 'drinks', 'food', 'funny'];
  }
  if (/猫|喵|狗|汪|柴|柯基|兔|狐|熊|鸭|鸟|獭|宠|萌|毛绒|团子|鹅/.test(text)) return ['pets', 'funny'];
  if (/吃|饿|饭|面|烤|糖|甜|蛋糕|面包|汉堡|莓|厨|零食|夜宵/.test(text)) return ['food', 'drinks'];
  if (/茶|咖|奶|酒|饮|冰|苏打|可乐|拿铁|可可|汽水/.test(text)) return ['drinks', 'minimal'];
  if (/摸鱼|打工|加班|社畜|躺平|咸鱼|发疯|搞笑|沙雕|吃瓜|整活|迟到|周一|抽象/.test(text)) return ['funny', 'pets'];
  if (/古|侠|剑|仙|道|宗|墨|竹|梅|荷|鹤|锦鲤|玉|瓷|江南|灯|伞|风雅/.test(text)) return ['oriental', 'minimal'];
  if (/夜|雾|雨|雪|月|影|冷|暗|黑|灰|星|宇宙|海|鲸|孤|霜|冬/.test(text)) return ['moody', 'minimal'];
  return ['pets', 'minimal', 'moody', 'funny', 'food', 'drinks', 'oriental'];
}

function safeStorage(storage) {
  if (storage === null) return null;
  if (storage && typeof storage.getItem === 'function' && typeof storage.setItem === 'function') return storage;
  try { return globalThis.localStorage || null; } catch { return null; }
}

/**
 * Sticky per-environment non-repeating avatar allocator.
 * - Once assigned to a slotKey (character / netizen / crowd speaker / group) in an environment, it stays fixed.
 * - New entities in the same environment strictly prefer unused avatars before ever repeating.
 */
export function createAvatarAllocator({storage, storageKey = STORAGE_KEY, defer = false} = {}) {
  const envs = new Map(); // envKey -> Map<slotKey, avatarId>
  let loaded = false, persistQueued = false;

  function load() {
    if (loaded) return;
    loaded = true;
    const store = safeStorage(storage);
    if (!store) return;
    try {
      const raw = store.getItem(storageKey);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return;
      for (const [env, entries] of Object.entries(parsed).slice(-MAX_ENVS)) {
        if (!entries || typeof entries !== 'object') continue;
        const map = new Map();
        for (const [slot, id] of Object.entries(entries).slice(-MAX_SLOTS_PER_ENV)) {
          if (slot && BY_ID.has(id)) map.set(slot, id);
        }
        if (map.size) envs.set(env, map);
      }
    } catch { /* ignore corrupt storage */ }
  }

  function persistNow() {
    persistQueued = false;
    const store = safeStorage(storage);
    if (!store) return;
    try {
      const out = {};
      for (const [env, map] of envs.entries()) {
        if (map.size) out[env] = Object.fromEntries(map.entries());
      }
      store.setItem(storageKey, JSON.stringify(out));
    } catch { /* ignore quota / private mode */ }
  }

  function persist() {
    if (!defer) { persistNow(); return; }
    if (persistQueued) return;
    persistQueued = true;
    (typeof queueMicrotask === 'function' ? queueMicrotask : fn => Promise.resolve().then(fn))(() => {
      if (persistQueued) persistNow();
    });
  }

  function envMapFor(envKey) {
    load();
    const key = String(envKey || 'default').trim().slice(0, 120) || 'default';
    let map = envs.get(key);
    if (map) {
      // Touch LRU order
      envs.delete(key);
      envs.set(key, map);
      return {key, map};
    }
    map = new Map();
    envs.set(key, map);
    while (envs.size > MAX_ENVS) envs.delete(envs.keys().next().value);
    return {key, map};
  }

  function allocate(slotKey, {kind = 'person', name = '', hint = '', envKey = 'default', reservedIds = null} = {}) {
    const slot = String(slotKey || '').trim().slice(0, 120);
    if (!slot || !BUILTIN_AVATARS.length) return '';
    const {key: env, map} = envMapFor(envKey);
    const existing = map.get(slot);
    if (existing && BY_ID.has(existing)) return existing;

    const used = new Set(map.values());
    if (reservedIds) {
      for (const id of reservedIds) if (id) used.add(String(id));
    }

    const cats = preferredAvatarCategories(kind, name || slot, hint);
    const preferred = [];
    for (const catId of cats) {
      for (const item of (BY_CAT.get(catId) || [])) {
        if (kind === 'group' && SOLO_SILHOUETTE_IDS.has(item.id)) continue;
        preferred.push(item);
      }
    }

    const freshPreferred = preferred.filter(item => !used.has(item.id));
    const freshAny = freshPreferred.length
      ? freshPreferred
      : BUILTIN_AVATARS.filter(item => !used.has(item.id) && (kind !== 'group' || !SOLO_SILHOUETTE_IDS.has(item.id)));
    const fallbackAny = freshAny.length ? freshAny : BUILTIN_AVATARS.filter(item => !used.has(item.id));
    const pool = fallbackAny.length ? fallbackAny : (preferred.length ? preferred : BUILTIN_AVATARS);

    const chosen = pool[fnv1a(`${env}|${slot}`) % pool.length];
    map.set(slot, chosen.id);
    while (map.size > MAX_SLOTS_PER_ENV) map.delete(map.keys().next().value);
    persist();
    return chosen.id;
  }

  function assigned(slotKey, envKey = 'default') {
    load();
    const slot = String(slotKey || '').trim().slice(0, 120);
    const key = String(envKey || 'default').trim().slice(0, 120) || 'default';
    return envs.get(key)?.get(slot) || '';
  }

  function release(slotKey, envKey = 'default') {
    load();
    const slot = String(slotKey || '').trim().slice(0, 120);
    const key = String(envKey || 'default').trim().slice(0, 120) || 'default';
    const map = envs.get(key);
    if (map?.delete(slot)) persist();
  }

  function reset(envKey = '') {
    load();
    if (envKey) envs.delete(String(envKey).trim().slice(0, 120) || 'default');
    else envs.clear();
    persistNow();
  }

  return {allocate, assigned, release, reset, flush: persistNow};
}

const defaultAllocator = createAvatarAllocator({defer: true});

export const allocateBuiltinAvatar = (slotKey, options) => defaultAllocator.allocate(slotKey, options);
export const assignedBuiltinAvatar = (slotKey, envKey) => defaultAllocator.assigned(slotKey, envKey);
export const releaseBuiltinAvatar = (slotKey, envKey) => defaultAllocator.release(slotKey, envKey);
export const resetBuiltinAvatarAllocations = envKey => defaultAllocator.reset(envKey);

export function pickRandomBuiltinAvatar({category = 'all', excludeIds = null, random = Math.random} = {}) {
  const list = builtinAvatarsInCategory(category);
  if (!list.length) return null;
  const skip = excludeIds ? new Set([...excludeIds].map(String)) : null;
  const pool = skip ? list.filter(x => !skip.has(x.id)) : list;
  const finalPool = pool.length ? pool : list;
  return finalPool[Math.floor(Math.max(0, Math.min(0.999999, Number(random()) || 0)) * finalPool.length)];
}

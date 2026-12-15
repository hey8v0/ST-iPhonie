// Secure per-platform cookie jar persisted under data/secrets/cookies.json (never leaked raw to frontend).
import { mergeCookieString } from './http.mjs';

const ALLOWED_PLATFORMS = new Set([
  'bilibili',
  'netease',
  'qq',
  'kugou',
  'kuwo',
  'migu',
  'soda',
  'xiaohongshu',
]);

export function createCookieStore(store) {
  let cache = null;

  async function load() {
    if (cache) return cache;
    const saved = await store.readJson('secrets', 'cookies', {});
    cache = saved && typeof saved === 'object' && !Array.isArray(saved) ? { ...saved } : {};
    return cache;
  }

  async function save() {
    if (!cache) return;
    await store.writeJson('secrets', 'cookies', cache, { mode: 0o600 });
  }

  function normalizePlatform(platform) {
    const id = String(platform || '').trim().toLowerCase();
    if (!ALLOWED_PLATFORMS.has(id)) throw new Error(`不支持的平台凭证: ${id}`);
    return id;
  }

  function cleanCookie(raw) {
    return String(raw || '')
      .replace(/^\s*cookie\s*:\s*/i, '')
      .replace(/[\r\n]+/g, ' ')
      .trim()
      .slice(0, 20000);
  }

  async function get(platform) {
    const id = normalizePlatform(platform);
    const data = await load();
    return typeof data[id] === 'string' ? data[id] : '';
  }

  async function set(platform, rawCookie) {
    const id = normalizePlatform(platform);
    const data = await load();
    const clean = cleanCookie(rawCookie);
    if (!clean) delete data[id];
    else data[id] = clean;
    await save();
    return Boolean(data[id]);
  }

  async function merge(platform, setCookieHeaders) {
    const id = normalizePlatform(platform);
    const current = await get(id);
    const next = mergeCookieString(current, setCookieHeaders);
    return set(id, next);
  }

  async function clear(platform) {
    return set(platform, '');
  }

  /** Masked status map for frontend: { bilibili: true, netease: false, ... } — NEVER raw cookie text. */
  async function statusMap(platforms = ['bilibili', 'netease', 'qq', 'kugou', 'soda']) {
    const data = await load();
    const out = {};
    for (const p of platforms) {
      out[p] = Boolean(data[p] && String(data[p]).trim());
    }
    return out;
  }

  function getValue(cookieStr, name) {
    for (const part of String(cookieStr || '').split(';')) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim();
    }
    return '';
  }

  return { get, set, merge, clear, statusMap, getValue };
}

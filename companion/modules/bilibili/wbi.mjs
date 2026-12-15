// Bilibili WBI signature (w_rid / wts) + buvid3/buvid4 guest ticket bootstrap.
import crypto from 'node:crypto';
import { DEFAULT_UA, extractSetCookies, fetchJson, mergeCookieString } from '../../lib/http.mjs';

const MIXIN_KEY_ENC_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
  33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40,
  61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11,
  36, 20, 34, 44, 52,
];

const BILI_REFERER = 'https://www.bilibili.com/';

export function getMixinKey(orig) {
  let out = '';
  for (const idx of MIXIN_KEY_ENC_TAB) {
    if (orig[idx] !== undefined) out += orig[idx];
  }
  return out.slice(0, 32);
}

export function signWbiParams(params, imgKey, subKey, nowSec = Math.floor(Date.now() / 1000)) {
  const mixinKey = getMixinKey(String(imgKey || '') + String(subKey || ''));
  const clean = { ...params, wts: String(nowSec) };
  const chrFilter = /[!'()*]/g;
  const query = Object.keys(clean)
    .sort()
    .map(key => {
      const val = String(clean[key] ?? '').replace(chrFilter, '');
      return `${encodeURIComponent(key)}=${encodeURIComponent(val)}`;
    })
    .join('&');
  const wRid = crypto.createHash('md5').update(query + mixinKey).digest('hex');
  return `${query}&w_rid=${wRid}`;
}

export function extractKeyFromUrl(url) {
  const clean = String(url || '').split('/').pop() || '';
  return clean.split('.')[0] || '';
}

export function createBiliSession({ cookies, fetcher = globalThis.fetch }) {
  let wbiCache = null;
  let guestCookie = '';
  let guestAt = 0;

  async function ensureGuestCookie() {
    const userCookie = await cookies.get('bilibili');
    if (userCookie && /buvid3=/i.test(userCookie)) return userCookie;
    if (guestCookie && Date.now() - guestAt < 6 * 3600 * 1000) {
      return userCookie ? mergeCookieString(guestCookie, [userCookie]) : guestCookie;
    }
    try {
      const { json, headers } = await fetchJson('https://api.bilibili.com/x/frontend/finger/spi', {
        headers: { Referer: BILI_REFERER, Origin: 'https://www.bilibili.com', 'User-Agent': DEFAULT_UA },
      }, 8000, fetcher);
      const b3 = json?.data?.b_3 || '';
      const b4 = json?.data?.b_4 || '';
      const setList = extractSetCookies(headers);
      let built = mergeCookieString('', setList);
      if (b3) built = mergeCookieString(built, [`buvid3=${b3}`]);
      if (b4) built = mergeCookieString(built, [`buvid4=${b4}`]);
      if (built) {
        guestCookie = built;
        guestAt = Date.now();
      }
    } catch {
      // Fallback: synthesize a stable buvid3 token if spi endpoint is temporarily unreachable.
      if (!guestCookie) {
        guestCookie = `buvid3=${crypto.randomUUID().toUpperCase()}infoc`;
        guestAt = Date.now();
      }
    }
    return userCookie ? mergeCookieString(guestCookie, [userCookie]) : guestCookie;
  }

  async function buildHeaders(extra = {}) {
    const cookie = await ensureGuestCookie();
    return {
      Referer: BILI_REFERER,
      Origin: 'https://www.bilibili.com',
      'User-Agent': DEFAULT_UA,
      Accept: 'application/json, text/plain, */*',
      ...(cookie ? { Cookie: cookie } : {}),
      ...extra,
    };
  }

  async function getWbiKeys(force = false) {
    if (!force && wbiCache && Date.now() - wbiCache.at < 30 * 60 * 1000) {
      return wbiCache;
    }
    const headers = await buildHeaders();
    const { json } = await fetchJson('https://api.bilibili.com/x/web-interface/nav', { headers }, 10000, fetcher);
    const wbi = json?.data?.wbi_img || {};
    const imgKey = extractKeyFromUrl(wbi.img_url);
    const subKey = extractKeyFromUrl(wbi.sub_url);
    if (!imgKey || !subKey) {
      return wbiCache || { imgKey: '', subKey: '', at: Date.now() };
    }
    wbiCache = { imgKey, subKey, at: Date.now() };
    return wbiCache;
  }

  async function signedUrl(baseUrl, params = {}) {
    const { imgKey, subKey } = await getWbiKeys();
    if (!imgKey || !subKey) {
      const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null)).toString();
      return qs ? `${baseUrl}?${qs}` : baseUrl;
    }
    const signed = signWbiParams(params, imgKey, subKey);
    return `${baseUrl}?${signed}`;
  }

  function invalidate() {
    wbiCache = null;
  }

  return { buildHeaders, ensureGuestCookie, getWbiKeys, signedUrl, invalidate };
}

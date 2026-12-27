// Safe upstream HTTP client with SSRF guard (IP/DNS/redirect), timeouts, streaming size caps, Range streaming, and custom Referer/UA support.
import net from 'node:net';
import { Readable } from 'node:stream';
import { createHttpError } from './router.mjs';

export const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export function clampTimeout(ms, def = 15000, min = 1000, max = 120000) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return def;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function parseIpv4Part(part) {
  if (!part) return null;
  if (/^0x[0-9a-f]+$/i.test(part)) return parseInt(part.slice(2), 16);
  if (/^0[0-7]+$/.test(part)) return parseInt(part, 8);
  if (/^\d+$/.test(part)) return parseInt(part, 10);
  return null;
}

function parseExoticIpv4(clean) {
  if (!clean) return null;
  // Single integer / hex / octal IPv4 literal (e.g. 2130706433, 0x7f000001)
  if (/^(?:0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(clean)) {
    const val = parseIpv4Part(clean);
    if (val === null || !Number.isSafeInteger(val) || val < 0 || val > 0xffffffff) return null;
    return [(val >>> 24) & 255, (val >>> 16) & 255, (val >>> 8) & 255, val & 255];
  }
  const parts = clean.split('.');
  if (parts.length < 2 || parts.length > 4) return null;
  const nums = [];
  for (const p of parts) {
    const n = parseIpv4Part(p);
    if (n === null || !Number.isSafeInteger(n) || n < 0) return null;
    nums.push(n);
  }
  if (nums.length === 4) {
    if (nums.some(n => n > 255)) return null;
    return nums;
  }
  if (nums.length === 3) {
    if (nums[0] > 255 || nums[1] > 255 || nums[2] > 0xffff) return null;
    return [nums[0], nums[1], (nums[2] >>> 8) & 255, nums[2] & 255];
  }
  if (nums.length === 2) {
    if (nums[0] > 255 || nums[1] > 0xffffff) return null;
    return [nums[0], (nums[1] >>> 16) & 255, (nums[1] >>> 8) & 255, nums[1] & 255];
  }
  return null;
}

function isPrivateIpv4Octets([a, b, c]) {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // Link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true; // Multicast 224/4, reserved 240/4, broadcast
  return false;
}

function expandIpv6(addr) {
  let s = String(addr || '').toLowerCase();
  if (!s.includes(':')) return null;
  // Convert trailing dotted IPv4 (e.g. ::ffff:127.0.0.1) into two hex groups
  const lastColon = s.lastIndexOf(':');
  const tail = s.slice(lastColon + 1);
  if (tail.includes('.')) {
    const octets = parseExoticIpv4(tail);
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    s = `${s.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  if (halves.length === 1 && left.length !== 8) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 0) return null;
  const groups = halves.length === 2 ? [...left, ...Array(missing).fill('0'), ...right] : left;
  if (groups.length !== 8) return null;
  const words = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    words.push(parseInt(g, 16));
  }
  return words;
}

export function isPrivateIp(host) {
  const clean = String(host || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/%.*$/, '')
    .replace(/\.+$/, '');
  if (!clean) return true;
  if (
    clean === 'localhost'
    || clean.endsWith('.localhost')
    || clean.endsWith('.local')
    || clean.endsWith('.internal')
    || clean.endsWith('.home.arpa')
    || clean === 'metadata'
    || clean === 'metadata.google.internal'
  ) {
    return true;
  }

  if (clean.includes(':')) {
    const w = expandIpv6(clean);
    if (!w) return true; // Malformed IPv6 literal: fail closed
    const allZero = w.every(x => x === 0);
    if (allZero) return true; // ::
    const isLoopback = w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0 && w[6] === 0 && w[7] === 1;
    if (isLoopback) return true; // ::1
    const v4Octets = [w[6] >>> 8, w[6] & 255, w[7] >>> 8, w[7] & 255];
    // IPv4-mapped ::ffff:0:0/96 (covers both ::ffff:127.0.0.1 and Node URL canonical ::ffff:7f00:1)
    if (w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0xffff) {
      return isPrivateIpv4Octets(v4Octets);
    }
    // IPv4-compatible ::/96 (deprecated)
    if (w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0) {
      return true;
    }
    // IPv4-translated ::ffff:0:0:0/96
    if (w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0xffff && w[5] === 0) {
      return isPrivateIpv4Octets(v4Octets);
    }
    // NAT64 well-known 64:ff9b::/96
    if (w[0] === 0x0064 && w[1] === 0xff9b && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0) {
      return isPrivateIpv4Octets(v4Octets);
    }
    // NAT64 local-use 64:ff9b:1::/48
    if (w[0] === 0x0064 && w[1] === 0xff9b && w[2] === 0x0001) return true;
    // Discard 100::/64
    if (w[0] === 0x0100 && w[1] === 0 && w[2] === 0 && w[3] === 0) return true;
    // Documentation 2001:db8::/32
    if (w[0] === 0x2001 && w[1] === 0x0db8) return true;
    // Unique local fc00::/7, Link-local fe80::/10, Site-local fec0::/10, Multicast ff00::/8
    if ((w[0] & 0xfe00) === 0xfc00) return true;
    if ((w[0] & 0xffc0) === 0xfe80) return true;
    if ((w[0] & 0xffc0) === 0xfec0) return true;
    if ((w[0] & 0xff00) === 0xff00) return true;
    return false;
  }

  const v4 = parseExoticIpv4(clean);
  if (v4) return isPrivateIpv4Octets(v4);
  return false;
}

export function assertPublicUrl(raw, { allowHosts = null, allowPrivate = false } = {}) {
  let url;
  try {
    url = new URL(String(raw || '').trim());
  } catch {
    throw createHttpError(400, '网址格式无效');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw createHttpError(400, '只支持 HTTP / HTTPS 协议');
  }
  if (url.username || url.password) {
    throw createHttpError(400, '不允许带内嵌账密的网址');
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!allowPrivate && isPrivateIp(host)) {
    throw createHttpError(403, '禁止访问内网或本机保留地址');
  }
  if (Array.isArray(allowHosts) && allowHosts.length) {
    const matched = allowHosts.some(rule => {
      const r = String(rule || '').toLowerCase().replace(/\.+$/, '');
      if (r.startsWith('*.')) {
        const suffix = r.slice(1); // '.bilivideo.com'
        return host.endsWith(suffix) || host === r.slice(2);
      }
      return host === r;
    });
    if (!matched) throw createHttpError(403, `域名不在允许列表中: ${host}`);
  }
  return url;
}

function runDnsLookup(lookup, hostname) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (err, records) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(records);
    };
    try {
      if (lookup.length >= 3) {
        lookup(hostname, { all: true, verbatim: true }, done);
        return;
      }
      const ret = lookup(hostname, { all: true, verbatim: true });
      if (ret && typeof ret.then === 'function') {
        ret.then(val => done(null, val), err => done(err));
      } else {
        done(null, ret);
      }
    } catch (err) {
      done(err);
    }
  });
}

export async function assertSafeResolvedUrl(raw, { allowHosts = null, allowPrivate = false, lookup = null } = {}) {
  const url = assertPublicUrl(raw, { allowHosts, allowPrivate });
  if (allowPrivate || typeof lookup !== 'function') return url;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (net.isIP(host)) return url;

  let records;
  try {
    records = await runDnsLookup(lookup, host);
  } catch (err) {
    throw createHttpError(502, `无法解析目标域名: ${host} (${err?.code || err?.message || 'DNS 错误'})`);
  }
  const list = Array.isArray(records) ? records : (records ? [records] : []);
  if (!list.length) {
    throw createHttpError(502, `目标域名无可用解析记录: ${host}`);
  }
  for (const item of list) {
    const addr = typeof item === 'string' ? item : item?.address;
    if (!addr || isPrivateIp(addr)) {
      throw createHttpError(403, '目标域名解析到内网或本机保留地址，已拒绝访问');
    }
  }
  return url;
}

export async function fetchWithTimeout(url, options = {}, timeoutMs = 15000, fetcher = globalThis.fetch) {
  const safeTimeout = clampTimeout(timeoutMs, 15000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('上游请求超时')), safeTimeout);
  const externalSignal = options.signal;
  const onAbort = () => controller.abort(externalSignal?.reason || new Error('请求已取消'));
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onAbort, { once: true });
    }
  }
  try {
    const headers = new Headers(options.headers || {});
    if (!headers.has('User-Agent')) headers.set('User-Agent', DEFAULT_UA);
    return await fetcher(url, { ...options, headers, signal: controller.signal });
  } catch (err) {
    if (controller.signal.aborted) {
      throw createHttpError(504, '上游服务请求超时，请稍后重试');
    }
    throw createHttpError(502, `无法连接上游服务: ${err?.message || '网络错误'}`);
  } finally {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onAbort);
  }
}

export async function fetchSafeRedirect(
  rawUrl,
  options = {},
  {
    timeoutMs = 15000,
    maxRedirects = 5,
    allowHosts = null,
    allowPrivate = false,
    fetcher = globalThis.fetch,
    lookup = null,
  } = {},
) {
  let currentUrl = String(rawUrl || '');
  let currentMethod = String(options.method || 'GET').toUpperCase();
  const currentHeaders = new Headers(options.headers || {});
  let currentBody = options.body;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const checked = await assertSafeResolvedUrl(currentUrl, { allowHosts, allowPrivate, lookup });
    const reqInit = {
      ...options,
      method: currentMethod,
      headers: currentHeaders,
      redirect: 'manual',
    };
    if (currentMethod !== 'GET' && currentMethod !== 'HEAD' && currentBody !== undefined) {
      reqInit.body = currentBody;
    } else {
      delete reqInit.body;
    }

    const res = await fetchWithTimeout(checked.href, reqInit, timeoutMs, fetcher);
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers?.get?.('location') || '';
      if (!location) return { res, finalUrl: checked.href };
      res.body?.cancel?.().catch?.(() => {});
      if (hop >= maxRedirects) {
        throw createHttpError(502, '上游重定向次数过多');
      }
      let nextUrl;
      try {
        nextUrl = new URL(location, checked.href);
      } catch {
        throw createHttpError(502, '上游返回了无效的重定向地址');
      }
      if (nextUrl.origin !== checked.origin) {
        currentHeaders.delete('authorization');
        currentHeaders.delete('cookie');
        currentHeaders.delete('proxy-authorization');
      }
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && currentMethod === 'POST')) {
        currentMethod = 'GET';
        currentBody = undefined;
        currentHeaders.delete('content-length');
        currentHeaders.delete('content-type');
      }
      currentUrl = nextUrl.href;
      continue;
    }
    return { res, finalUrl: res.url || checked.href };
  }
  throw createHttpError(502, '上游重定向次数过多');
}

export async function readLimitedBytes(
  res,
  maxBytes,
  { truncate = false, errorMessage = '上游响应体积超过限制' } = {},
) {
  const limit = Math.max(1, Number(maxBytes) || 1024 * 1024);
  const clHeader = res?.headers?.get?.('content-length');
  if (!truncate && clHeader) {
    const declared = Number(clHeader);
    if (Number.isFinite(declared) && declared > limit) {
      res.body?.cancel?.().catch?.(() => {});
      throw createHttpError(413, errorMessage);
    }
  }

  if (res?.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    let truncated = false;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
        if (!chunk.byteLength) continue;
        if (total + chunk.byteLength > limit) {
          if (truncate) {
            const remain = limit - total;
            if (remain > 0) {
              chunks.push(chunk.subarray(0, remain));
              total += remain;
            }
            truncated = true;
            await reader.cancel().catch(() => {});
            break;
          }
          await reader.cancel().catch(() => {});
          throw createHttpError(413, errorMessage);
        }
        chunks.push(chunk);
        total += chunk.byteLength;
      }
    } finally {
      try { reader.releaseLock(); } catch {}
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.byteLength;
    }
    return { bytes: out, truncated };
  }

  const raw = new Uint8Array(await res.arrayBuffer());
  if (raw.byteLength > limit) {
    if (truncate) return { bytes: raw.subarray(0, limit), truncated: true };
    throw createHttpError(413, errorMessage);
  }
  return { bytes: raw, truncated: false };
}

export async function fetchJson(url, options = {}, timeoutMs = 15000, fetcher = globalThis.fetch) {
  const res = await fetchWithTimeout(url, options, timeoutMs, fetcher);
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw createHttpError(res.ok ? 502 : res.status, `上游返回了非 JSON 内容（HTTP ${res.status}）`);
  }
  return { res, json, headers: res.headers, status: res.status };
}

export function extractSetCookies(headers) {
  if (!headers) return [];
  if (typeof headers.getSetCookie === 'function') {
    return headers.getSetCookie().filter(Boolean);
  }
  const raw = headers.get?.('set-cookie') || '';
  if (!raw) return [];
  return raw.split(/,(?=\s*[a-zA-Z0-9_.-]+=)/).map(s => s.trim()).filter(Boolean);
}

export function mergeCookieString(baseCookie, setCookieList) {
  const map = new Map();
  const ingest = str => {
    for (const part of String(str || '').split(';')) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      const key = part.slice(0, idx).trim();
      const val = part.slice(idx + 1).trim();
      if (!key) continue;
      map.set(key, val);
    }
  };
  ingest(baseCookie);
  for (const sc of setCookieList || []) {
    const first = String(sc).split(';')[0];
    ingest(first);
  }
  return [...map.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

/**
 * Streams an upstream media/image response to `res` with HTTP Range support (seeking, pausing, mobile Safari safe).
 */
export async function pipeUpstreamStream({
  req,
  res,
  url,
  urls = null,
  headers = {},
  timeoutMs = 10000,
  fallbackContentType = 'application/octet-stream',
  forceContentType = '',
  cacheControl = 'private, max-age=600',
  extraResponseHeaders = null,
  onUpstreamError = null,
  allowHosts = null,
  allowPrivate = false,
  lookup = null,
  fetcher = globalThis.fetch,
}) {
  const candidates = (Array.isArray(urls) && urls.length ? urls : [url]).filter(Boolean);
  if (!candidates.length) throw createHttpError(400, '缺少媒体流地址');

  const outHeaders = new Headers(headers);
  if (!outHeaders.has('User-Agent')) outHeaders.set('User-Agent', DEFAULT_UA);
  if (req.headers?.range) outHeaders.set('Range', String(req.headers.range));

  let clientClosed = false;
  let activeController = null;
  // Node 18+: req emits 'close' as soon as request body ends (immediately on GET/HEAD).
  // Only treat premature res 'close' (before writableEnded) as client disconnect!
  const onResClose = () => {
    if (res.writableEnded) return;
    clientClosed = true;
    activeController?.abort(new Error('客户端断开连接'));
  };
  res.on?.('close', onResClose);

  let upstream = null;
  let lastStatus = 502;
  let lastError = '网络错误';

  for (let i = 0; i < candidates.length; i++) {
    if (clientClosed || res.headersSent || res.writableEnded) {
      res.off?.('close', onResClose);
      return;
    }
    const target = candidates[i];
    const controller = new AbortController();
    activeController = controller;
    const perTryTimeout = i === 0 ? Math.min(clampTimeout(timeoutMs, 10000), 8000) : Math.min(clampTimeout(timeoutMs, 10000), 6000);
    try {
      const { res: resp } = await fetchSafeRedirect(
        target,
        {
          method: req.method === 'HEAD' ? 'HEAD' : 'GET',
          headers: outHeaders,
          signal: controller.signal,
        },
        {
          timeoutMs: perTryTimeout,
          maxRedirects: 5,
          allowHosts,
          allowPrivate,
          fetcher,
          lookup,
        },
      );
      if (resp.ok || resp.status === 206) {
        upstream = resp;
        break;
      }
      lastStatus = resp.status;
      lastError = `HTTP ${resp.status}`;
      resp.body?.cancel?.().catch?.(() => {});
      onUpstreamError?.(target, resp.status);
    } catch (err) {
      if (clientClosed) {
        res.off?.('close', onResClose);
        return;
      }
      // Surface explicit SSRF / allowlist 403 rejections immediately when there are no other candidates
      lastStatus = Number(err?.status) || 502;
      lastError = err?.message || '网络错误';
      onUpstreamError?.(target, lastStatus === 403 ? 403 : 0);
    }
  }

  if (!upstream) {
    res.off?.('close', onResClose);
    if (res.headersSent || res.writableEnded) return;
    throw createHttpError(lastStatus === 403 ? 403 : 502, lastStatus === 403 ? lastError : `媒体流连接失败: ${lastError}`);
  }

  res.statusCode = upstream.status;
  const ct = forceContentType || upstream.headers.get('content-type') || fallbackContentType;
  res.setHeader('Content-Type', ct);
  res.setHeader('Accept-Ranges', upstream.headers.get('accept-ranges') || 'bytes');
  const cl = upstream.headers.get('content-length');
  if (cl) res.setHeader('Content-Length', cl);
  const cr = upstream.headers.get('content-range');
  if (cr) res.setHeader('Content-Range', cr);
  if (cacheControl) res.setHeader('Cache-Control', cacheControl);
  if (extraResponseHeaders && typeof extraResponseHeaders === 'object') {
    for (const [k, v] of Object.entries(extraResponseHeaders)) {
      if (v !== undefined && v !== null) res.setHeader(k, String(v));
    }
  }

  if (req.method === 'HEAD' || !upstream.body) {
    res.off?.('close', onResClose);
    res.end();
    return;
  }

  const nodeStream = typeof upstream.body.pipe === 'function'
    ? upstream.body
    : Readable.fromWeb(upstream.body);

  await new Promise(resolve => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      res.off?.('close', onResClose);
      res.off?.('close', tearDown);
      res.off?.('finish', finish);
      resolve();
    };
    const tearDown = () => {
      if (res.writableEnded) {
        finish();
        return;
      }
      try { activeController?.abort(new Error('客户端断开连接')); } catch {}
      try { nodeStream.destroy?.(); } catch {}
      finish();
    };
    nodeStream.on('error', () => {
      if (!res.writableEnded) res.end();
      finish();
    });
    res.on('close', tearDown);
    res.on('finish', finish);
    nodeStream.pipe(res);
  });
}

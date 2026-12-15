// Safe upstream HTTP client with SSRF guard, timeouts, Range streaming, and custom Referer/UA support.
import { Readable } from 'node:stream';
import { createHttpError } from './router.mjs';

export const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function isPrivateIp(host) {
  const clean = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean) return true;
  if (clean === 'localhost' || clean.endsWith('.localhost') || clean.endsWith('.local') || clean.endsWith('.internal')) return true;
  if (clean === '::1' || clean === '0:0:0:0:0:0:0:1' || clean === '::') return true;
  if (/^(?:fc|fd|fe8|fe9|fea|feb)/i.test(clean) && clean.includes(':')) return true;
  if (/^::ffff:/i.test(clean)) return isPrivateIp(clean.slice(7));
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(clean);
  if (!ipv4) return false;
  const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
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
  const host = url.hostname.toLowerCase();
  if (!allowPrivate && isPrivateIp(host)) {
    throw createHttpError(403, '禁止访问内网或本机保留地址');
  }
  if (Array.isArray(allowHosts) && allowHosts.length) {
    const matched = allowHosts.some(rule => {
      const r = String(rule || '').toLowerCase();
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

export async function fetchWithTimeout(url, options = {}, timeoutMs = 15000, fetcher = globalThis.fetch) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('上游请求超时')), timeoutMs);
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
  onUpstreamError = null,
  fetcher = globalThis.fetch,
}) {
  const candidates = (Array.isArray(urls) && urls.length ? urls : [url]).filter(Boolean);
  if (!candidates.length) throw createHttpError(400, '缺少媒体流地址');

  const outHeaders = new Headers(headers);
  if (!outHeaders.has('User-Agent')) outHeaders.set('User-Agent', DEFAULT_UA);
  if (req.headers?.range) outHeaders.set('Range', String(req.headers.range));

  let clientClosed = false;
  let activeController = null;
  const onClose = () => {
    clientClosed = true;
    activeController?.abort(new Error('客户端断开连接'));
  };
  req.on?.('close', onClose);
  res.on?.('close', onClose);

  let upstream = null;
  let lastStatus = 502;
  let lastError = '网络错误';

  for (let i = 0; i < candidates.length; i++) {
    if (clientClosed || res.headersSent || res.writableEnded) {
      req.off?.('close', onClose);
      res.off?.('close', onClose);
      return;
    }
    const target = candidates[i];
    const controller = new AbortController();
    activeController = controller;
    const perTryTimeout = i === 0 ? Math.min(timeoutMs, 8000) : Math.min(timeoutMs, 6000);
    const timer = setTimeout(() => controller.abort(new Error('流式请求超时')), perTryTimeout);
    try {
      const resp = await fetcher(target, {
        method: req.method === 'HEAD' ? 'HEAD' : 'GET',
        headers: outHeaders,
        redirect: 'follow',
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (resp.ok || resp.status === 206) {
        upstream = resp;
        break;
      }
      lastStatus = resp.status;
      lastError = `HTTP ${resp.status}`;
      resp.body?.cancel?.().catch?.(() => {});
      onUpstreamError?.(target, resp.status);
    } catch (err) {
      clearTimeout(timer);
      if (clientClosed) {
        req.off?.('close', onClose);
        res.off?.('close', onClose);
        return;
      }
      lastStatus = 502;
      lastError = err?.message || '网络错误';
      onUpstreamError?.(target, 0);
    }
  }

  if (!upstream) {
    req.off?.('close', onClose);
    res.off?.('close', onClose);
    if (res.headersSent || res.writableEnded) return;
    throw createHttpError(lastStatus === 403 ? 403 : 502, `媒体流连接失败: ${lastError}`);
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

  if (req.method === 'HEAD' || !upstream.body) {
    req.off?.('close', onClose);
    res.off?.('close', onClose);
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
      req.off?.('close', onClose);
      res.off?.('close', onClose);
      resolve();
    };
    const tearDown = () => {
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

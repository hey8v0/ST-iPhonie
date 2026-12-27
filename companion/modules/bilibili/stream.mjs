// Bilibili media & image CDN stream proxy with strict host allowlist and HTTP Range support.
import { assertPublicUrl, DEFAULT_UA, pipeUpstreamStream } from '../../lib/http.mjs';

export const BILI_MEDIA_HOSTS = Object.freeze([
  '*.bilivideo.com',
  '*.bilivideo.cn',
  '*.acgvideo.com',
  '*.hdslb.com',
  '*.bilibili.com',
  '*.akamaized.net',
  '*.szbdyd.com',
  '*.mcdn.bilivideo.cn',
]);

export const BILI_IMAGE_HOSTS = Object.freeze([
  '*.hdslb.com',
  '*.bilibili.com',
  '*.biliimg.com',
  '*.biliimg.cn',
  '*.bilivideo.com',
  '*.biligame.com',
  '*.bilicomic.com',
  '*.acgvideo.com',
]);

export async function proxyBiliMedia({ req, res, targetUrl, targetUrls = null, contentType = 'video/mp4', forceContentType = '', onUpstreamError = null, lookup = null, fetcher = globalThis.fetch }) {
  const rawList = (Array.isArray(targetUrls) && targetUrls.length ? targetUrls : [targetUrl]).filter(Boolean);
  const safeUrls = [];
  for (const raw of rawList) {
    try {
      const u = assertPublicUrl(raw, { allowHosts: BILI_MEDIA_HOSTS });
      if (!safeUrls.includes(u.href)) safeUrls.push(u.href);
    } catch {
      // Skip PCDN IP-literal or disallowed host; fall through to clean backup CDN URLs
    }
  }
  if (!safeUrls.length) {
    // Re-validate primary URL so proper 403/400 error is surfaced
    const fallback = assertPublicUrl(rawList[0] || '', { allowHosts: BILI_MEDIA_HOSTS });
    safeUrls.push(fallback.href);
  }
  await pipeUpstreamStream({
    req,
    res,
    urls: safeUrls,
    headers: {
      Referer: 'https://www.bilibili.com/',
      Origin: 'https://www.bilibili.com',
      'User-Agent': DEFAULT_UA,
    },
    fallbackContentType: contentType,
    forceContentType,
    cacheControl: 'private, max-age=300',
    timeoutMs: 9000,
    allowHosts: BILI_MEDIA_HOSTS,
    lookup,
    onUpstreamError,
    fetcher,
  });
}

export async function proxyBiliImage({ req, res, targetUrl, lookup = null, fetcher = globalThis.fetch }) {
  const normalized = String(targetUrl || '').trim().replace(/^\/\//, 'https://').replace(/^http:\/\//i, 'https://');
  const url = assertPublicUrl(normalized, { allowHosts: BILI_IMAGE_HOSTS });
  await pipeUpstreamStream({
    req,
    res,
    url: url.href,
    headers: {
      Referer: 'https://www.bilibili.com/',
      'User-Agent': DEFAULT_UA,
      Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
    },
    fallbackContentType: 'image/jpeg',
    cacheControl: 'public, max-age=86400',
    extraResponseHeaders: {
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
    timeoutMs: 15000,
    allowHosts: BILI_IMAGE_HOSTS,
    lookup,
    fetcher,
  });
}

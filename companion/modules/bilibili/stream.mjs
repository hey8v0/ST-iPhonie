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

export async function proxyBiliMedia({ req, res, targetUrl, contentType = 'video/mp4', fetcher = globalThis.fetch }) {
  const url = assertPublicUrl(targetUrl, { allowHosts: BILI_MEDIA_HOSTS });
  await pipeUpstreamStream({
    req,
    res,
    url: url.href,
    headers: {
      Referer: 'https://www.bilibili.com/',
      Origin: 'https://www.bilibili.com',
      'User-Agent': DEFAULT_UA,
    },
    fallbackContentType: contentType,
    cacheControl: 'private, max-age=300',
    timeoutMs: 30000,
    fetcher,
  });
}

export async function proxyBiliImage({ req, res, targetUrl, fetcher = globalThis.fetch }) {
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
    timeoutMs: 15000,
    fetcher,
  });
}

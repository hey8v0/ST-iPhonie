// Out-of-the-box webpage fetching, safe reader extraction, media detection, and keyless web search.
// Uses SillyTavern's built-in /api/search/visit first (zero config, built-in SSRF protection),
// then gracefully falls back to /proxy/ or direct CORS-open endpoints.
import {noTavernProxy, proxyState} from './proxy-url.js';
import {publicWebUrl, sanitizeShareUrl, normalizeSearchResults} from './web-share.js';

const MAX_HTML_BYTES = 600_000;
const MAX_ASSET_BYTES = 3_000_000;
const DEFAULT_TIMEOUT_MS = 10_000;

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  mdash: '—', ndash: '–', hellip: '…', copy: '©', reg: '®',
  laquo: '«', raquo: '»', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', bull: '•', middot: '·',
};

export function decodeHtmlText(raw, maxLen = 4000) {
  const str = String(raw ?? '').replace(/<[^>]*>/g, ' ');
  const decoded = str.replace(/&(#x[\da-f]+|#\d+|[a-z\d]+);/gi, (full, code) => {
    const lower = code.toLowerCase();
    if (Object.hasOwn(ENTITIES, lower)) return ENTITIES[lower];
    if (lower.startsWith('#x')) {
      const n = parseInt(lower.slice(2), 16);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
    }
    if (lower.startsWith('#')) {
      const n = parseInt(lower.slice(1), 10);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
    }
    return full;
  });
  return decoded.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function combinedSignal(signal, ms = DEFAULT_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(Error('请求超时')), ms);
  const onAbort = () => controller.abort(signal.reason || Error('已取消'));
  if (signal) {
    if (signal.aborted) { clearTimeout(timer); controller.abort(signal.reason || Error('已取消')); }
    else signal.addEventListener('abort', onAbort, {once: true});
  }
  return {
    signal: controller.signal,
    cleanup() {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    },
  };
}

async function readBoundedBytes(response, maxBytes) {
  if (!response.body?.getReader) {
    const buf = new Uint8Array(await response.arrayBuffer());
    return buf.byteLength > maxBytes ? buf.subarray(0, maxBytes) : buf;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      const next = total + value.byteLength;
      if (next >= maxBytes) {
        const remain = maxBytes - total;
        if (remain > 0) chunks.push(value.subarray(0, remain));
        total = maxBytes;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      total = next;
    }
  } finally {
    reader.releaseLock?.();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) { merged.set(c, offset); offset += c.byteLength; }
  return merged;
}

function decodeHtmlBytes(bytes, contentType = '') {
  let utf8 = new TextDecoder('utf-8', {fatal: false}).decode(bytes);
  const headerCharset = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1] || '';
  const metaHead = utf8.slice(0, 2048);
  const metaCharset = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(metaHead)?.[1] || '';
  const charset = (headerCharset || metaCharset).toLowerCase();
  if (/^(gbk|gb2312|gb18030)$/i.test(charset)) {
    try { return new TextDecoder('gb18030', {fatal: false}).decode(bytes); } catch { /* fallback to utf8 */ }
  }
  return utf8;
}

/** Detects video pages (Bilibili / YouTube) and produces an audio-capable embed player configuration. */
export function detectMediaEmbed(value) {
  const url = publicWebUrl(value);
  if (!url) return null;
  const host = url.hostname.toLowerCase();
  if (['bilibili.com', 'www.bilibili.com', 'm.bilibili.com'].includes(host) && !url.port) {
    const video = url.pathname.match(/^\/video\/(BV[a-zA-Z0-9]+|av\d+)\/?/i);
    const episode = url.pathname.match(/^\/bangumi\/play\/ep(\d+)\/?/i);
    if (video || episode) {
      const player = new URL('https://player.bilibili.com/player.html');
      if (episode) player.searchParams.set('episodeId', episode[1]);
      else if (/^BV/i.test(video[1])) player.searchParams.set('bvid', video[1]);
      else player.searchParams.set('aid', video[1].slice(2));
      for (const key of ['p', 'page', 'cid', 't']) {
        const val = url.searchParams.get(key);
        if (val && /^\d+$/.test(val)) player.searchParams.set(key === 'p' ? 'page' : key, val);
      }
      player.searchParams.set('autoplay', '0');
      player.searchParams.set('high_quality', '1');
      player.searchParams.set('danmaku', '0');
      return {kind: 'bilibili', siteName: '哔哩哔哩', videoId: episode ? 'ep' + episode[1] : video[1], embedUrl: player.href};
    }
  }
  if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be'].includes(host) && !url.port) {
    let id = '';
    if (host === 'youtu.be') id = url.pathname.slice(1).split('/')[0];
    else if (url.pathname === '/watch') id = url.searchParams.get('v') || '';
    else {
      const m = url.pathname.match(/^\/(?:shorts|embed|live)\/([a-zA-Z0-9_-]{11})/);
      if (m) id = m[1];
    }
    if (/^[a-zA-Z0-9_-]{11}$/.test(id)) {
      const embed = new URL(`https://www.youtube-nocookie.com/embed/${id}`);
      embed.searchParams.set('playsinline', '1');
      embed.searchParams.set('rel', '0');
      return {kind: 'youtube', siteName: 'YouTube', videoId: id, embedUrl: embed.href};
    }
  }
  return null;
}

/** Resolves a relative href/src against baseUrl and verifies it is a safe HTTP(S) address. */
export function resolveSafeUrl(raw, baseUrl, {allowDataImage = false} = {}) {
  const val = String(raw ?? '').trim();
  if (!val || /^(?:javascript|vbscript|file|blob):/i.test(val)) return '';
  if (allowDataImage && val.length <= 4096 && /^data:image\/(?:png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon);base64,[a-z0-9+/=]+$/i.test(val)) {
    return val;
  }
  if (val.startsWith('data:')) return '';
  try {
    const resolved = new URL(val, baseUrl);
    if (!['https:', 'http:'].includes(resolved.protocol) || resolved.username || resolved.password) return '';
    return resolved.href;
  } catch {
    return '';
  }
}

function getAttr(tag, attrName) {
  const re = new RegExp(`(?:^|\\s)${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>` + '`' + `]+))`, 'i');
  const m = re.exec(tag);
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : '';
}

function parseInlineRuns(fragmentHtml, baseUrl) {
  const runs = [];
  const clean = String(fragmentHtml ?? '')
    .replace(/<(?:script|style|noscript|svg|iframe|form|button|input|select|textarea)\b[\s\S]*?<\/(?:script|style|noscript|svg|iframe|form|button|input|select|textarea)>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n');
  const linkRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let last = 0, m;
  const pushPlain = slice => {
    const text = decodeHtmlText(slice, 1200);
    if (text) runs.push({text});
  };
  while ((m = linkRe.exec(clean)) !== null) {
    if (m.index > last) pushPlain(clean.slice(last, m.index));
    const href = resolveSafeUrl(getAttr(m[1], 'href'), baseUrl);
    const label = decodeHtmlText(m[2], 300);
    if (label) runs.push(href ? {text: label, href} : {text: label});
    last = m.index + m[0].length;
  }
  if (last < clean.length) pushPlain(clean.slice(last));
  return runs;
}

function extractBlocksWithDom(doc, baseUrl) {
  for (const junk of doc.querySelectorAll('script,style,noscript,template,iframe,form,nav,footer,aside,[hidden],[aria-hidden="true"]')) {
    junk.remove();
  }
  const container = doc.querySelector('article, [role="main"], main, .post-content, .article-content, .entry-content, #content') || doc.body;
  if (!container) return [];
  const blocks = [];
  const seenImages = new Set();
  const seenText = new Set();
  const elements = container.querySelectorAll('h1, h2, h3, h4, p, li, blockquote, pre, img');
  for (const el of elements) {
    if (blocks.length >= 90) break;
    if (el.tagName !== 'IMG' && el.parentElement?.closest('blockquote, pre, li, p') && el.tagName !== 'LI') continue;
    const tag = el.tagName.toLowerCase();
    if (tag === 'img') {
      const rawSrc = el.getAttribute('src') || el.getAttribute('data-src') || el.getAttribute('data-original') || '';
      const src = resolveSafeUrl(rawSrc, baseUrl);
      const w = Number(el.getAttribute('width') || 0), h = Number(el.getAttribute('height') || 0);
      if (!src || seenImages.has(src) || /\.svg(?:\?|$)/i.test(src) || (w > 0 && w < 48) || (h > 0 && h < 48)) continue;
      seenImages.add(src);
      blocks.push({type: 'img', src, alt: decodeHtmlText(el.getAttribute('alt') || '', 120)});
      continue;
    }
    if (tag === 'pre') {
      const code = String(el.textContent || '').replace(/\r\n?/g, '\n').trim().slice(0, 2000);
      if (code) blocks.push({type: 'pre', text: code});
      continue;
    }
    if (tag === 'blockquote') {
      const quote = decodeHtmlText(el.textContent || '', 800);
      if (quote && !seenText.has(quote)) { seenText.add(quote); blocks.push({type: 'quote', text: quote}); }
      continue;
    }
    if (/^h[1-4]$/.test(tag)) {
      const heading = decodeHtmlText(el.textContent || '', 200);
      if (heading && !seenText.has(heading)) {
        seenText.add(heading);
        blocks.push({type: tag === 'h1' || tag === 'h2' ? 'h2' : 'h3', text: heading});
      }
      continue;
    }
    const runs = [];
    const walk = (node, linkHref = '') => {
      if (node.nodeType === 3) {
        const t = String(node.nodeValue || '').replace(/\s+/g, ' ');
        if (t.trim() || (t && runs.length)) {
          const prev = runs.at(-1);
          if (prev && (prev.href || '') === linkHref) prev.text += t;
          else runs.push(linkHref ? {text: t, href: linkHref} : {text: t});
        }
        return;
      }
      if (node.nodeType !== 1) return;
      const nTag = node.tagName.toLowerCase();
      if (nTag === 'br') { runs.push({text: '\n'}); return; }
      if (['ul', 'ol'].includes(nTag) && tag === 'li') return;
      const nextHref = nTag === 'a' ? (resolveSafeUrl(node.getAttribute('href') || '', baseUrl) || linkHref) : linkHref;
      for (const child of node.childNodes) walk(child, nextHref);
    };
    walk(el);
    const fullText = runs.map(r => r.text).join('').trim();
    if (!fullText || fullText.length < 2 || seenText.has(fullText)) continue;
    seenText.add(fullText);
    blocks.push({type: tag === 'li' ? 'li' : 'p', runs});
  }
  if (!blocks.length && container.textContent) {
    const fallback = decodeHtmlText(container.textContent, 2400);
    if (fallback) blocks.push({type: 'p', runs: [{text: fallback}]});
  }
  return blocks;
}

function extractBlocksFallback(html, baseUrl) {
  const stripped = String(html ?? '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template|svg|iframe|form|nav|footer|aside)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  const mainMatch = /<(article|main)\b[^>]*>([\s\S]*?)<\/\1>/i.exec(stripped);
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(stripped);
  const region = mainMatch?.[2] || bodyMatch?.[1] || stripped;
  const blocks = [];
  const seen = new Set();
  const blockRe = /<(h[1-4]|p|li|blockquote|pre)\b[^>]*>([\s\S]*?)<\/\1>|<img\b([^>]*)>/gi;
  let m;
  while ((m = blockRe.exec(region)) !== null && blocks.length < 80) {
    if (m[3] !== undefined) {
      const src = resolveSafeUrl(getAttr(m[3], 'src') || getAttr(m[3], 'data-src'), baseUrl);
      if (src && !seen.has(src) && !/\.svg(?:\?|$)/i.test(src)) {
        seen.add(src);
        blocks.push({type: 'img', src, alt: decodeHtmlText(getAttr(m[3], 'alt'), 120)});
      }
      continue;
    }
    const tag = m[1].toLowerCase(), inner = m[2];
    if (tag === 'pre') {
      const code = decodeHtmlText(inner, 1600);
      if (code) blocks.push({type: 'pre', text: code});
      continue;
    }
    if (tag === 'blockquote') {
      const q = decodeHtmlText(inner, 800);
      if (q && !seen.has(q)) { seen.add(q); blocks.push({type: 'quote', text: q}); }
      continue;
    }
    if (tag.startsWith('h')) {
      const h = decodeHtmlText(inner, 200);
      if (h && !seen.has(h)) { seen.add(h); blocks.push({type: tag === 'h1' || tag === 'h2' ? 'h2' : 'h3', text: h}); }
      continue;
    }
    const runs = parseInlineRuns(inner, baseUrl);
    const joined = runs.map(r => r.text).join('').trim();
    if (!joined || seen.has(joined)) continue;
    seen.add(joined);
    blocks.push({type: tag === 'li' ? 'li' : 'p', runs});
  }
  return blocks;
}

/** Parses raw HTML into a clean, safe document representation for Smart Reader Mode and Chat Web Sharing. */
export function parseWebDocument(html, baseUrl, Parser = globalThis.DOMParser) {
  const base = publicWebUrl(baseUrl) || new URL('https://example.com/');
  const raw = String(html ?? '');
  let metaTitle = '', docTitle = '', siteName = '', description = '', author = '', cover = '', iconUrl = '', canonical = '';

  if (typeof Parser === 'function') {
    const doc = new Parser().parseFromString(raw, 'text/html');
    docTitle = decodeHtmlText(doc.querySelector('title')?.textContent || '', 160);
    for (const meta of doc.querySelectorAll('meta')) {
      const key = (meta.getAttribute('property') || meta.getAttribute('name') || '').toLowerCase();
      const content = meta.getAttribute('content') || '';
      if (!key || !content) continue;
      if (key === 'og:title' && !metaTitle) metaTitle = decodeHtmlText(content, 160);
      else if (key === 'twitter:title' && !metaTitle) metaTitle = decodeHtmlText(content, 160);
      else if (key === 'og:site_name' && !siteName) siteName = decodeHtmlText(content, 80);
      else if ((key === 'og:description' || key === 'description' || key === 'twitter:description') && !description) {
        description = decodeHtmlText(content, 400);
      } else if ((key === 'author' || key === 'article:author' || key === 'bili:author') && !author) {
        author = decodeHtmlText(content, 80);
      } else if ((key === 'og:image' || key === 'twitter:image') && !cover) {
        cover = resolveSafeUrl(content, base.href);
      }
    }
    const canonEl = doc.querySelector('link[rel="canonical"]');
    if (canonEl) canonical = resolveSafeUrl(canonEl.getAttribute('href') || '', base.href);
    const iconEl = doc.querySelector('link[rel~="icon"], link[rel="apple-touch-icon"]');
    if (iconEl) iconUrl = resolveSafeUrl(iconEl.getAttribute('href') || '', base.href, {allowDataImage: true});
    const blocks = extractBlocksWithDom(doc, base.href);
    return finalizeDocument({base, canonical, metaTitle, docTitle, siteName, description, author, cover, iconUrl, blocks});
  }

  docTitle = decodeHtmlText(/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(raw)?.[1] || '', 160);
  for (const tag of raw.match(/<meta\b[^>]*>/gi) || []) {
    const key = (getAttr(tag, 'property') || getAttr(tag, 'name')).toLowerCase();
    const content = getAttr(tag, 'content');
    if (!key || !content) continue;
    if ((key === 'og:title' || key === 'twitter:title') && !metaTitle) metaTitle = decodeHtmlText(content, 160);
    else if (key === 'og:site_name' && !siteName) siteName = decodeHtmlText(content, 80);
    else if ((key === 'og:description' || key === 'description') && !description) description = decodeHtmlText(content, 400);
    else if ((key === 'author' || key === 'article:author') && !author) author = decodeHtmlText(content, 80);
    else if ((key === 'og:image' || key === 'twitter:image') && !cover) cover = resolveSafeUrl(content, base.href);
  }
  for (const linkTag of raw.match(/<link\b[^>]*>/gi) || []) {
    const rel = getAttr(linkTag, 'rel').toLowerCase();
    const href = getAttr(linkTag, 'href');
    if (!href) continue;
    if (rel === 'canonical' && !canonical) canonical = resolveSafeUrl(href, base.href);
    if ((rel.includes('icon') || rel === 'apple-touch-icon') && !iconUrl) iconUrl = resolveSafeUrl(href, base.href, {allowDataImage: true});
  }
  const blocks = extractBlocksFallback(raw, base.href);
  return finalizeDocument({base, canonical, metaTitle, docTitle, siteName, description, author, cover, iconUrl, blocks});
}

function finalizeDocument({base, canonical, metaTitle, docTitle, siteName, description, author, cover, iconUrl, blocks}) {
  const finalUrl = sanitizeShareUrl(canonical || base.href) || base.href;
  const media = detectMediaEmbed(base.href) || detectMediaEmbed(finalUrl);
  const firstHeading = blocks.find(b => b.type === 'h2' || b.type === 'h3')?.text || '';
  const paragraphs = blocks.filter(b => b.type === 'p' || b.type === 'li' || b.type === 'quote')
    .map(b => b.text || b.runs?.map(r => r.text).join('').trim() || '').filter(Boolean);
  const plainText = paragraphs.join('\n\n').slice(0, 2200);
  const title = (metaTitle || docTitle || firstHeading || base.hostname).replace(/\s*[-_|｜]\s*(?:哔哩哔哩_bilibili|bilibili|知乎|百度百科)$/i, '').trim() || base.hostname;
  const summary = description || paragraphs[0]?.slice(0, 320) || '';
  return {
    url: finalUrl,
    title,
    site: media?.siteName || siteName || base.hostname.replace(/^www\./i, ''),
    author,
    summary,
    cover: cover || blocks.find(b => b.type === 'img')?.src || '',
    icon: iconUrl,
    media,
    mediaKind: media ? 'video' : paragraphs.length >= 2 ? 'article' : 'page',
    blocks,
    plainText,
  };
}

/** Fetches a public webpage's HTML using SillyTavern's built-in /api/search/visit, falling back to /proxy/ or direct CORS. */
export async function fetchWebHtml(url, {fetch: send = globalThis.fetch, tavernHeaders, signal, timeoutMs = DEFAULT_TIMEOUT_MS} = {}) {
  const target = publicWebUrl(url, {publicOnly: true});
  if (!target) throw Error('只能读取公开的 HTTP / HTTPS 网页地址');
  if (typeof send !== 'function') throw Error('当前环境不支持网络请求');

  const {signal: bound, cleanup} = combinedSignal(signal, timeoutMs);
  try {
    // 1. Primary: SillyTavern built-in /api/search/visit (zero configuration, built-in SSRF guard).
    try {
      const headers = {'Content-Type': 'application/json', ...(tavernHeaders?.() || {})};
      const res = await send('/api/search/visit', {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: JSON.stringify({url: target.href, html: true}),
        signal: bound,
      });
      if (res.ok) {
        const bytes = await readBoundedBytes(res, MAX_HTML_BYTES);
        const text = decodeHtmlBytes(bytes, res.headers?.get?.('content-type') || '');
        if (text && !noTavernProxy(text)) return text;
      }
    } catch (err) {
      if (bound.aborted) throw Error(signal?.aborted ? '已取消加载' : '打开网页超时，请重试或在外部打开');
    }

    // 2. Fallback: SillyTavern /proxy/ if enabled.
    try {
      const headers = {...(tavernHeaders?.() || {})};
      const res = await send('/proxy/' + encodeURIComponent(target.href), {
        credentials: 'same-origin',
        headers,
        signal: bound,
      });
      if (res.ok && (await proxyState(res)) === 'ok') {
        const bytes = await readBoundedBytes(res, MAX_HTML_BYTES);
        const text = decodeHtmlBytes(bytes, res.headers?.get?.('content-type') || '');
        if (text) return text;
      }
    } catch {
      if (bound.aborted) throw Error(signal?.aborted ? '已取消加载' : '打开网页超时，请重试或在外部打开');
    }

    // 3. Fallback: Direct CORS fetch (works for public APIs / CORS-enabled pages).
    try {
      const res = await send(target.href, {
        headers: {Accept: 'text/html,application/xhtml+xml'},
        signal: bound,
      });
      if (res.ok) {
        const bytes = await readBoundedBytes(res, MAX_HTML_BYTES);
        return decodeHtmlBytes(bytes, res.headers?.get?.('content-type') || '');
      }
    } catch {
      if (bound.aborted) throw Error(signal?.aborted ? '已取消加载' : '打开网页超时，请重试或在外部打开');
    }

    throw Error('该网站暂不支持内置读取，可切换原始网页或在外部浏览器打开');
  } finally {
    cleanup();
  }
}

/** Fetches a remote image asset via /api/search/visit (html:false) for hotlink-protected covers/illustrations. */
export async function fetchWebAsset(url, {fetch: send = globalThis.fetch, tavernHeaders, signal, timeoutMs = 8000} = {}) {
  const target = publicWebUrl(url, {publicOnly: true});
  if (!target || typeof send !== 'function') return null;
  const {signal: bound, cleanup} = combinedSignal(signal, timeoutMs);
  try {
    const headers = {'Content-Type': 'application/json', ...(tavernHeaders?.() || {})};
    const res = await send('/api/search/visit', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify({url: target.href, html: false}),
      signal: bound,
    });
    if (!res.ok) return null;
    const type = (res.headers?.get?.('content-type') || '').toLowerCase();
    if (!type.startsWith('image/')) return null;
    const bytes = await readBoundedBytes(res, MAX_ASSET_BYTES);
    return bytes.byteLength ? new Blob([bytes], {type: type.split(';')[0]}) : null;
  } catch {
    return null;
  } finally {
    cleanup();
  }
}

/** Fetches YouTube transcript via SillyTavern's built-in /api/search/transcript when available. */
export async function fetchVideoTranscript(videoId, {fetch: send = globalThis.fetch, tavernHeaders, lang = '', signal} = {}) {
  if (!/^[a-zA-Z0-9_-]{11}$/.test(String(videoId || '')) || typeof send !== 'function') return '';
  const {signal: bound, cleanup} = combinedSignal(signal, 8000);
  try {
    const headers = {'Content-Type': 'application/json', ...(tavernHeaders?.() || {})};
    const res = await send('/api/search/transcript', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify({id: videoId, ...(lang ? {lang} : {}), json: true}),
      signal: bound,
    });
    if (!res.ok) return '';
    const data = await res.json().catch(() => null);
    return typeof data?.transcript === 'string' ? decodeHtmlText(data.transcript, 1400) : '';
  } catch {
    return '';
  } finally {
    cleanup();
  }
}

// ---------- Search result HTML parsers (Bing + DuckDuckGo + Wikipedia fallback) ----------

function unwrapRedirectUrl(rawHref, baseOrigin) {
  const resolved = resolveSafeUrl(rawHref, baseOrigin);
  if (!resolved) return '';
  try {
    const u = new URL(resolved);
    // DuckDuckGo /l/?uddg=https%3A%2F%2F...
    const uddg = u.searchParams.get('uddg');
    if (uddg) {
      const real = publicWebUrl(uddg, {publicOnly: true});
      if (real) return real.href;
    }
    // Bing /ck/a?...&u=a1aHR0cHM6Ly9...
    if (u.hostname.endsWith('bing.com') && u.pathname.startsWith('/ck/a')) {
      const encoded = u.searchParams.get('u') || '';
      if (encoded.startsWith('a1')) {
        const b64 = encoded.slice(2).replace(/-/g, '+').replace(/_/g, '/');
        const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
        const decoded = new TextDecoder().decode(Uint8Array.from(atob(padded), c => c.charCodeAt(0)));
        const real = publicWebUrl(decoded, {publicOnly: true});
        if (real) return real.href;
      }
    }
    if (u.hostname.endsWith('bing.com') || u.hostname.endsWith('duckduckgo.com')) return '';
    return publicWebUrl(u.href, {publicOnly: true})?.href || '';
  } catch {
    return '';
  }
}

export function parseBingSearchHtml(html) {
  const items = [];
  const raw = String(html ?? '');
  const blockRe = /<li\b[^>]*class="[^"]*\bb_algo\b[^"]*"[^>]*>([\s\S]*?)<\/li>/gi;
  let m;
  while ((m = blockRe.exec(raw)) !== null && items.length < 10) {
    const block = m[1];
    const h2Link = /<h2\b[^>]*>[\s\S]*?<a\b([^>]*)>([\s\S]*?)<\/a>[\s\S]*?<\/h2>/i.exec(block)
      || /<a\b([^>]*)>([\s\S]*?)<\/a>/i.exec(block);
    if (!h2Link) continue;
    const url = unwrapRedirectUrl(getAttr(h2Link[1], 'href'), 'https://www.bing.com');
    const title = decodeHtmlText(h2Link[2], 160);
    if (!url || !title) continue;
    const snippetMatch = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(block)
      || /<div\b[^>]*class="[^"]*\bb_caption\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(block);
    const summary = decodeHtmlText(snippetMatch?.[1] || '', 320);
    items.push({url, title, summary});
  }
  return normalizeSearchResults(items, 8);
}

export function parseDuckDuckGoHtml(html) {
  const items = [];
  const raw = String(html ?? '');
  const linkRe = /<a\b([^>]*class="[^"]*\bresult__a\b[^"]*"[^>]*)>([\s\S]*?)<\/a>/gi;
  const snippets = [...raw.matchAll(/<(?:a|div)\b[^>]*class="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div)>/gi)]
    .map(s => decodeHtmlText(s[1], 320));
  let m, idx = 0;
  while ((m = linkRe.exec(raw)) !== null && items.length < 10) {
    const url = unwrapRedirectUrl(getAttr(m[1], 'href'), 'https://html.duckduckgo.com');
    const title = decodeHtmlText(m[2], 160);
    const summary = snippets[idx++] || '';
    if (url && title) items.push({url, title, summary});
  }
  return normalizeSearchResults(items, 8);
}

async function searchViaTavernProvider(provider, query, {send, tavernHeaders, signal}) {
  const headers = {'Content-Type': 'application/json', ...(tavernHeaders?.() || {})};
  const res = await send('/api/search/' + provider, {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({query}),
    signal,
  });
  if (!res.ok) throw Error(`搜索服务 ${provider} 未配置或暂不可用（${res.status}）`);
  const data = await res.json();
  if (provider === 'tavily') {
    return normalizeSearchResults((data?.results || []).map(r => ({url: r.url, title: r.title, summary: r.content})), 8);
  }
  if (provider === 'serper') {
    return normalizeSearchResults((data?.organic || []).map(r => ({url: r.link, title: r.title, summary: r.snippet})), 8);
  }
  if (provider === 'zai') {
    const list = data?.search_result || data?.results || data?.data || [];
    return normalizeSearchResults(list.map(r => ({url: r.link || r.url, title: r.title, summary: r.content || r.snippet})), 8);
  }
  return [];
}

async function searchViaBrave(query, key, {send, tavernHeaders, signal}) {
  if (!key) throw Error('请先填写 Brave Search API 密钥，或切换为内置免密钥搜索');
  const api = new URL('https://api.search.brave.com/res/v1/web/search');
  api.searchParams.set('q', query);
  api.searchParams.set('count', '8');
  let res;
  try {
    res = await send(api.href, {
      headers: {Accept: 'application/json', 'X-Subscription-Token': key},
      signal,
    });
  } catch {
    res = await send('/proxy/' + encodeURIComponent(api.href), {
      credentials: 'same-origin',
      headers: {Accept: 'application/json', 'X-Subscription-Token': key, ...(tavernHeaders?.() || {})},
      signal,
    });
  }
  if (!res.ok) throw Error(`Brave 搜索失败（${res.status}）`);
  const data = await res.json();
  return normalizeSearchResults((data?.web?.results || []).map(r => ({url: r.url, title: r.title, summary: r.description})), 8);
}

async function searchViaWikipedia(query, {send, signal}) {
  const cjk = /[\u4e00-\u9fff]/.test(query);
  const host = cjk ? 'zh.wikipedia.org' : 'en.wikipedia.org';
  const api = new URL(`https://${host}/w/api.php`);
  api.searchParams.set('action', 'query');
  api.searchParams.set('list', 'search');
  api.searchParams.set('srsearch', query);
  api.searchParams.set('srlimit', '6');
  api.searchParams.set('format', 'json');
  api.searchParams.set('origin', '*');
  const res = await send(api.href, {signal});
  if (!res.ok) return [];
  const data = await res.json();
  return normalizeSearchResults((data?.query?.search || []).map(item => ({
    url: `https://${host}/wiki/${encodeURIComponent(String(item.title || '').replace(/\s+/g, '_'))}`,
    title: `${item.title} - 维基百科`,
    site: host,
    summary: decodeHtmlText(item.snippet || '', 300),
  })), 6);
}

/**
 * Executes a real web search. Defaults to keyless browser search via SillyTavern's /api/search/visit
 * (Bing -> DuckDuckGo -> Wikipedia), or uses an explicit provider when selected.
 */
export async function searchWeb(rawQuery, {fetch: send = globalThis.fetch, tavernHeaders, provider = 'auto', braveKey = '', signal, timeoutMs = 12_000} = {}) {
  const query = String(rawQuery ?? '').trim().slice(0, 160);
  if (!query) throw Error('请输入搜索关键词');
  if (typeof send !== 'function') throw Error('当前环境不支持网络请求');

  const {signal: bound, cleanup} = combinedSignal(signal, timeoutMs);
  try {
    if (provider === 'brave') {
      const results = await searchViaBrave(query, braveKey, {send, tavernHeaders, signal: bound});
      return {query, source: 'Brave Search', results};
    }
    if (['tavily', 'serper', 'zai'].includes(provider)) {
      const results = await searchViaTavernProvider(provider, query, {send, tavernHeaders, signal: bound});
      return {query, source: provider, results};
    }

    // Default 'auto': keyless search chain (Bing -> DuckDuckGo HTML -> Wikipedia API).
    const bingUrl = 'https://cn.bing.com/search?q=' + encodeURIComponent(query);
    try {
      const html = await fetchWebHtml(bingUrl, {fetch: send, tavernHeaders, signal: bound, timeoutMs: 7500});
      const results = parseBingSearchHtml(html);
      if (results.length) return {query, source: 'Bing', results};
    } catch {
      if (signal?.aborted) throw Error('已取消搜索');
    }

    const ddgUrl = 'https://html.duckduckgo.com/html/?q=' + encodeURIComponent(query);
    try {
      const html = await fetchWebHtml(ddgUrl, {fetch: send, tavernHeaders, signal: bound, timeoutMs: 7500});
      const results = parseDuckDuckGoHtml(html);
      if (results.length) return {query, source: 'DuckDuckGo', results};
    } catch {
      if (signal?.aborted) throw Error('已取消搜索');
    }

    try {
      const results = await searchViaWikipedia(query, {send, signal: bound});
      if (results.length) return {query, source: 'Wikipedia', results};
    } catch {
      if (signal?.aborted) throw Error('已取消搜索');
    }

    return {query, source: 'auto', results: []};
  } finally {
    cleanup();
  }
}

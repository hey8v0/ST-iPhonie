// General safe proxy module: anti-hotlink images, webpage HTML fetch (UTF-8/GBK), server-side reliable web search, and clean API forwarder.
import {
  assertPublicUrl,
  clampTimeout,
  DEFAULT_UA,
  fetchSafeRedirect,
  fetchWithTimeout,
  pipeUpstreamStream,
  readLimitedBytes,
} from '../../lib/http.mjs';

const MAX_FETCH_BYTES = 1024 * 1024;
const MAX_FORWARD_BYTES = 20 * 1024 * 1024;

function decodeText(bytes, contentType = '') {
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  const hCharset = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1] || '';
  const mCharset = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(utf8.slice(0, 2048))?.[1] || '';
  const charset = (hCharset || mCharset).toLowerCase();
  if (/^(gbk|gb2312|gb18030)$/i.test(charset)) {
    try { return new TextDecoder('gb18030', { fatal: false }).decode(bytes); } catch {}
  }
  return utf8;
}

function stripTags(raw, maxLen = 320) {
  return String(raw || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function unwrapLink(rawHref, origin) {
  try {
    const u = new URL(rawHref, origin);
    const uddg = u.searchParams.get('uddg');
    if (uddg) return assertPublicUrl(uddg).href;
    if (u.hostname.endsWith('bing.com') && u.pathname.startsWith('/ck/a')) {
      const enc = u.searchParams.get('u') || '';
      if (enc.startsWith('a1')) {
        const b64 = enc.slice(2).replace(/-/g, '+').replace(/_/g, '/');
        const decoded = Buffer.from(b64, 'base64').toString('utf8');
        return assertPublicUrl(decoded).href;
      }
    }
    if (u.hostname.endsWith('bing.com') || u.hostname.endsWith('duckduckgo.com')) return '';
    return assertPublicUrl(u.href).href;
  } catch {
    return '';
  }
}

function parseBing(html) {
  const items = [];
  const re = /<li\b[^>]*class="[^"]*\bb_algo\b[^"]*"[^>]*>([\s\S]*?)<\/li>/gi;
  let m;
  while ((m = re.exec(html)) !== null && items.length < 10) {
    const block = m[1];
    const link = /<h2\b[^>]*>[\s\S]*?<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block)
      || /<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
    if (!link) continue;
    const url = unwrapLink(link[1], 'https://cn.bing.com');
    const title = stripTags(link[2], 160);
    if (!url || !title) continue;
    const sn = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(block);
    items.push({ url, title, site: new URL(url).hostname.replace(/^www\./, ''), summary: stripTags(sn?.[1] || '', 300) });
  }
  return items;
}

function parseDdg(html) {
  const items = [];
  const re = /<a\b[^>]*class="[^"]*\bresult__a\b[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const snippets = [...html.matchAll(/<(?:a|div)\b[^>]*class="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div)>/gi)]
    .map(x => stripTags(x[1], 300));
  let m, i = 0;
  while ((m = re.exec(html)) !== null && items.length < 10) {
    const url = unwrapLink(m[1], 'https://html.duckduckgo.com');
    const title = stripTags(m[2], 160);
    const summary = snippets[i++] || '';
    if (url && title) items.push({ url, title, site: new URL(url).hostname.replace(/^www\./, ''), summary });
  }
  return items;
}

export async function registerProxyModule(router, ctx) {
  // 1. Anti-hotlink image proxy
  router.get('/image', async ({ req, res, query }) => {
    const target = assertPublicUrl(query.url);
    const referer = query.referer ? assertPublicUrl(query.referer).href : `${target.origin}/`;
    await pipeUpstreamStream({
      req,
      res,
      url: target.href,
      headers: {
        Referer: referer,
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
      lookup: ctx.lookup,
      fetcher: ctx.fetcher,
    });
  });

  // 2. Webpage reader fetch (UTF-8 / GBK safe)
  router.post('/fetch', async ({ readJson, json }) => {
    const body = await readJson();
    const target = assertPublicUrl(body?.url);
    const { res, finalUrl } = await fetchSafeRedirect(target.href, {
      method: 'GET',
      headers: {
        'User-Agent': DEFAULT_UA,
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
        ...(body?.referer ? { Referer: assertPublicUrl(body.referer).href } : {}),
      },
    }, { timeoutMs: 12000, fetcher: ctx.fetcher, lookup: ctx.lookup });
    const { bytes: sliced } = await readLimitedBytes(res, MAX_FETCH_BYTES, { truncate: true });
    const ct = res.headers.get('content-type') || 'text/html; charset=utf-8';
    json({
      ok: res.ok,
      status: res.status,
      finalUrl: finalUrl || target.href,
      contentType: ct,
      text: decodeText(sliced, ct),
    });
  });

  // 3. Server-side reliable aggregated web search (Bing CN -> DuckDuckGo HTML -> Wikipedia API)
  async function handleSearch(rawQuery) {
    const q = String(rawQuery || '').trim().slice(0, 160);
    if (!q) return { ok: true, query: '', source: 'companion', results: [] };
    const headers = { 'User-Agent': DEFAULT_UA, 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' };

    try {
      const r = await fetchWithTimeout(`https://cn.bing.com/search?q=${encodeURIComponent(q)}`, { headers }, 8000, ctx.fetcher);
      if (r.ok) {
        const html = decodeText(new Uint8Array(await r.arrayBuffer()), r.headers.get('content-type') || '');
        const items = parseBing(html);
        if (items.length) return { ok: true, query: q, source: '伴侣 · Bing', results: items.slice(0, 8) };
      }
    } catch {}

    try {
      const r = await fetchWithTimeout(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`, { headers }, 8000, ctx.fetcher);
      if (r.ok) {
        const html = decodeText(new Uint8Array(await r.arrayBuffer()), r.headers.get('content-type') || '');
        const items = parseDdg(html);
        if (items.length) return { ok: true, query: q, source: '伴侣 · DuckDuckGo', results: items.slice(0, 8) };
      }
    } catch {}

    try {
      const host = /[\u4e00-\u9fff]/.test(q) ? 'zh.wikipedia.org' : 'en.wikipedia.org';
      const r = await fetchWithTimeout(`https://${host}/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=6&format=json`, { headers }, 7000, ctx.fetcher);
      if (r.ok) {
        const data = await r.json();
        const items = (data?.query?.search || []).map(x => ({
          url: `https://${host}/wiki/${encodeURIComponent(String(x.title || '').replace(/\s+/g, '_'))}`,
          title: `${x.title} - 维基百科`,
          site: host,
          summary: stripTags(x.snippet || '', 300),
        }));
        if (items.length) return { ok: true, query: q, source: '伴侣 · Wikipedia', results: items };
      }
    } catch {}

    return { ok: true, query: q, source: '伴侣搜索', results: [] };
  }

  router.get('/search', async ({ query, json }) => json(await handleSearch(query.q || query.query)));
  router.post('/search', async ({ readJson, json }) => {
    const body = await readJson();
    json(await handleSearch(body?.q || body?.query));
  });

  // 4. Clean CORS/Basic-Auth-safe API forwarder
  router.post('/forward', async ({ readJson, res }) => {
    const body = await readJson(4 * 1024 * 1024);
    const target = assertPublicUrl(body?.url);
    const method = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].includes(String(body?.method || 'GET').toUpperCase())
      ? String(body.method).toUpperCase()
      : 'GET';
    const headers = new Headers();
    for (const [k, v] of Object.entries(body?.headers || {})) {
      if (!k || /^(?:host|connection|content-length)$/i.test(k)) continue;
      headers.set(k, String(v ?? ''));
    }
    const init = { method, headers };
    if (method !== 'GET' && method !== 'HEAD' && body?.body !== undefined && body?.body !== null) {
      init.body = typeof body.body === 'string' ? body.body : JSON.stringify(body.body);
    }
    const { res: upstream } = await fetchSafeRedirect(target.href, init, {
      timeoutMs: clampTimeout(body?.timeoutMs, 30000),
      fetcher: ctx.fetcher,
      lookup: ctx.lookup,
    });
    const { bytes } = await readLimitedBytes(upstream, MAX_FORWARD_BYTES, {
      truncate: false,
      errorMessage: '转发响应体积超过 20MB 限制',
    });
    const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    res.statusCode = upstream.status;
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Length', String(buf.byteLength));
    res.end(buf);
  });

  // 5. Frame-friendly web browse proxy (strips X-Frame-Options/CSP for public pages & bridges link clicks via postMessage)
  const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
  const escAttr = s => String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const escScriptJson = val => JSON.stringify(val)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  const rewriteBrowseHtml = (html, finalUrl) => {
    const cleaned = String(html || '')
      .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?(?:content-security-policy|x-frame-options)["']?[^>]*>/gi, '')
      .replace(/<base\b[^>]*>/gi, '');
    const bridge = `<base href="${escAttr(finalUrl)}"><script>(function(){var BASE=${escScriptJson(finalUrl)};function send(p){try{window.parent&&window.parent!==window&&window.parent.postMessage(p,'*');}catch(e){}}window.addEventListener('DOMContentLoaded',function(){send({type:'stip-browse-meta',title:document.title||'',url:BASE});});document.addEventListener('click',function(e){var a=e.target&&e.target.closest?e.target.closest('a[href]'):null;if(!a)return;var raw=a.getAttribute('href')||'';if(!raw||raw[0]==='#'||/^javascript:/i.test(raw))return;try{var u=new URL(a.href,BASE);if(u.protocol==='http:'||u.protocol==='https:'){e.preventDefault();send({type:'stip-browse-nav',url:u.href,title:(a.textContent||'').trim().slice(0,120)});}}catch(err){}},true);document.addEventListener('submit',function(e){var f=e.target;if(!f||String(f.method||'get').toLowerCase()!=='get')return;try{var u=new URL(f.getAttribute('action')||BASE,BASE);var fd=new FormData(f);fd.forEach(function(v,k){if(typeof v==='string')u.searchParams.set(k,v);});if(u.protocol==='http:'||u.protocol==='https:'){e.preventDefault();send({type:'stip-browse-nav',url:u.href,title:''});}}catch(err){}},true);})();</script>`;
    if (/<head\b[^>]*>/i.test(cleaned)) return cleaned.replace(/<head\b[^>]*>/i, m => m + bridge);
    if (/<html\b[^>]*>/i.test(cleaned)) return cleaned.replace(/<html\b[^>]*>/i, m => m + '<head>' + bridge + '</head>');
    return `<!doctype html><html><head><meta charset="utf-8">${bridge}</head><body>${cleaned}</body></html>`;
  };

  router.get('/browse', async ({ query, res }) => {
    const target = assertPublicUrl(query.url);
    const ua = query.desktop === '1' ? DEFAULT_UA : MOBILE_UA;
    const { res: upstream, finalUrl } = await fetchSafeRedirect(target.href, {
      method: 'GET',
      headers: {
        'User-Agent': ua,
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    }, { timeoutMs: 14000, fetcher: ctx.fetcher, lookup: ctx.lookup });
    const ct = upstream.headers.get('content-type') || 'text/html; charset=utf-8';
    const { bytes: sliced } = await readLimitedBytes(upstream, MAX_FETCH_BYTES * 2, { truncate: true });
    res.statusCode = upstream.status || 200;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (/text\/html|application\/xhtml/i.test(ct)) {
      // Force opaque sandbox origin even when opened directly in a top-level browser tab (prevents same-origin XSS against SillyTavern).
      res.setHeader('Content-Security-Policy', 'sandbox allow-scripts allow-forms allow-popups');
      const html = rewriteBrowseHtml(decodeText(sliced, ct), finalUrl || target.href);
      const out = Buffer.from(html, 'utf8');
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Content-Length', String(out.byteLength));
      res.end(out);
      return;
    }
    res.setHeader('Content-Security-Policy', 'sandbox');
    res.setHeader('Content-Type', ct);
    res.setHeader('Content-Length', String(sliced.byteLength));
    res.end(Buffer.from(sliced.buffer, sliced.byteOffset, sliced.byteLength));
  });

  return {
    id: 'proxy',
    name: '安全代理、防盗链与搜索',
    version: '1.1.0',
    mountPath: 'proxy',
    capabilities: ['proxy', 'proxy.image', 'proxy.fetch', 'proxy.search', 'proxy.forward', 'proxy.browse'],
  };
}

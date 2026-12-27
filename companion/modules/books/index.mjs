// Bookshelf Online Library module:
// 1. Built-in legal public-domain catalogs: Project Gutenberg (Gutendex EPUB/TXT) & Chinese Wikisource (公版古籍/名著 TXT).
// 2. Universal OPDS 1.2 / 2.0 catalog parser & safe book download proxy (connects Calibre-Web, Komga, Kavita, NAS or any custom OPDS source).
import { createHttpError } from '../../lib/router.mjs';
import { assertPublicUrl, DEFAULT_UA, fetchJson, fetchSafeRedirect, readLimitedBytes } from '../../lib/http.mjs';

const MAX_BOOK_BYTES = 50 * 1024 * 1024;
const MAX_OPDS_BYTES = 5 * 1024 * 1024;

function stripTags(raw, maxLen = 300) {
  return String(raw || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/** Parses standard Atom OPDS 1.2 XML feed into uniform book entries + navigation links. */
export function parseOpdsXml(xml, baseUrl) {
  const books = [];
  const nav = [];
  const entryRe = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
  let m;
  while ((m = entryRe.exec(String(xml || ''))) !== null && books.length + nav.length < 60) {
    const block = m[1];
    const title = stripTags(/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(block)?.[1] || '', 180);
    if (!title) continue;
    const author = stripTags(/<author\b[^>]*>[\s\S]*?<name\b[^>]*>([\s\S]*?)<\/name>/i.exec(block)?.[1] || '', 120);
    const summary = stripTags(/<(?:summary|content)\b[^>]*>([\s\S]*?)<\/(?:summary|content)>/i.exec(block)?.[1] || '', 320);
    let cover = '';
    const formats = [];
    let navHref = '';
    for (const lm of block.matchAll(/<link\b([^>]+)\/?>/gi)) {
      const attrs = lm[1];
      const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] || '';
      const rel = (/\brel\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] || '').toLowerCase();
      const type = (/\btype\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] || '').toLowerCase();
      if (!href) continue;
      let abs = '';
      try { abs = new URL(href, baseUrl).href; } catch { continue; }
      if (rel.includes('image') || rel.includes('thumbnail')) {
        if (!cover) cover = abs;
      } else if (rel.includes('acquisition') || /epub|text\/plain|cbz|zip|pdf/.test(type)) {
        const ext = type.includes('epub') ? 'epub' : type.includes('cbz') || type.includes('zip') ? 'cbz' : type.includes('plain') ? 'txt' : '';
        if (ext) formats.push({ ext, mime: type, url: abs });
      } else if (type.includes('atom+xml') && !navHref) {
        navHref = abs;
      }
    }
    if (formats.length) {
      books.push({ source: 'opds', title, author, summary, cover, formats });
    } else if (navHref) {
      nav.push({ title, url: navHref });
    }
  }
  return { books, nav };
}

export async function registerBooksModule(router, ctx) {
  // 1. Search built-in public-domain catalogs (Gutendex / Project Gutenberg + Chinese Wikisource)
  router.get('/search', async ({ query, json }) => {
    const q = String(query.q || '').trim();
    const source = String(query.source || 'all').toLowerCase();
    if (!q) throw createHttpError(400, '请输入书名或作者');

    const jobs = [];
    const errors = [];
    if (source === 'all' || source === 'gutenberg') {
      jobs.push((async () => {
        const { json: g } = await fetchJson(`https://gutendex.com/books/?search=${encodeURIComponent(q)}`, {}, 6000, ctx.fetcher);
        return (g?.results || []).slice(0, 15).map(b => {
          const fmts = b.formats || {};
          const formats = [];
          const epub = fmts['application/epub+zip'];
          const txt = fmts['text/plain; charset=utf-8'] || fmts['text/plain'];
          if (epub) formats.push({ ext: 'epub', mime: 'application/epub+zip', url: epub });
          if (txt) formats.push({ ext: 'txt', mime: 'text/plain', url: txt });
          return {
            source: 'gutenberg',
            sourceLabel: 'Project Gutenberg（公版）',
            id: String(b.id),
            title: String(b.title || ''),
            author: (b.authors || []).map(a => a.name).filter(Boolean).join(' / '),
            summary: (b.subjects || []).slice(0, 3).join(' · '),
            cover: String(fmts['image/jpeg'] || ''),
            languages: b.languages || [],
            formats,
          };
        }).filter(x => x.formats.length);
      })().catch(err => {
        errors.push({ source: 'gutenberg', message: err?.message || '连接超时' });
        return [];
      }));
    }

    if (source === 'all' || source === 'wikisource') {
      jobs.push((async () => {
        const apiUrl = `https://zh.wikisource.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=12&format=json`;
        const { json: w } = await fetchJson(apiUrl, { headers: { 'User-Agent': 'ST-iPhonie-companion/1.0 (Bookshelf)' } }, 8000, ctx.fetcher);
        return (w?.query?.search || []).map(item => {
          const title = String(item.title || '');
          const rawUrl = `https://zh.wikisource.org/w/api.php?action=query&prop=extracts&explaintext=1&titles=${encodeURIComponent(title)}&format=json`;
          return {
            source: 'wikisource',
            sourceLabel: '中文维基文库（公版）',
            id: String(item.pageid || title),
            title,
            author: '公版古籍 / 文库',
            summary: stripTags(item.snippet || '', 220),
            cover: '',
            formats: [{ ext: 'txt', mime: 'text/plain', url: rawUrl, kind: 'wikisource' }],
          };
        });
      })().catch(err => {
        errors.push({ source: 'wikisource', message: err?.message || '连接超时' });
        return [];
      }));
    }

    const items = (await Promise.all(jobs)).flat();
    json({ ok: true, query: q, items, errors });
  });

  // 2. Browse any OPDS 1.2 / 2.0 catalog (Calibre-Web, Komga, Kavita, self-hosted library)
  router.post('/opds', async ({ readJson, json }) => {
    const body = await readJson();
    const allowPrivate = body?.allowLocal === true;
    const target = assertPublicUrl(body?.url, { allowPrivate });
    const headers = { 'User-Agent': DEFAULT_UA, Accept: 'application/atom+xml, application/opds+json, application/xml, text/xml' };
    if (body?.authHeader) headers.Authorization = String(body.authHeader).slice(0, 500);
    const { res, finalUrl } = await fetchSafeRedirect(target.href, { headers }, {
      timeoutMs: 15000,
      allowPrivate,
      fetcher: ctx.fetcher,
      lookup: ctx.lookup,
    });
    if (!res.ok) throw createHttpError(res.status, `书源返回 HTTP ${res.status}`);
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    const { bytes } = await readLimitedBytes(res, MAX_OPDS_BYTES, {
      truncate: false,
      errorMessage: 'OPDS 书源目录体积超过 5MB 限制',
    });
    const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    const resolvedBase = finalUrl || target.href;
    if (ct.includes('json') || text.trim().startsWith('{')) {
      const data = JSON.parse(text);
      const books = (data.publications || []).map(p => ({
        source: 'opds',
        title: String(p.metadata?.title || ''),
        author: [].concat(p.metadata?.author || []).map(a => typeof a === 'string' ? a : a?.name).filter(Boolean).join(' / '),
        summary: String(p.metadata?.description || '').slice(0, 320),
        cover: p.images?.[0]?.href ? new URL(p.images[0].href, resolvedBase).href : '',
        formats: (p.links || []).filter(l => /epub|plain|cbz|zip/i.test(l.type || '')).map(l => ({
          ext: /epub/i.test(l.type) ? 'epub' : /plain/i.test(l.type) ? 'txt' : 'cbz',
          mime: l.type,
          url: new URL(l.href, resolvedBase).href,
        })),
      })).filter(b => b.title && b.formats.length);
      return json({ ok: true, url: resolvedBase, books, nav: [] });
    }
    const parsed = parseOpdsXml(text, resolvedBase);
    json({ ok: true, url: resolvedBase, ...parsed });
  });

  // 3. Download book binary (EPUB / TXT / CBZ) cleanly for one-tap import into ST-iPhonie Bookshelf
  router.post('/download', async ({ readJson, res }) => {
    const body = await readJson();
    const allowPrivate = body?.allowLocal === true;
    const target = assertPublicUrl(body?.url, { allowPrivate });
    const headers = { 'User-Agent': DEFAULT_UA };
    if (body?.authHeader) headers.Authorization = String(body.authHeader).slice(0, 500);

    if (body?.kind === 'wikisource') {
      const { json } = await fetchJson(target.href, { headers }, 15000, ctx.fetcher);
      const page = Object.values(json?.query?.pages || {})[0];
      const text = String(page?.extract || '').trim();
      if (!text) throw createHttpError(404, '该词条未提取到正文文本（可能是目录页，请选具体章节）');
      const buf = Buffer.from(`${page?.title || ''}\n\n${text}\n`, 'utf8');
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Length', String(buf.byteLength));
      res.end(buf);
      return;
    }

    const { res: upstream } = await fetchSafeRedirect(target.href, { headers }, {
      timeoutMs: 30000,
      allowPrivate,
      fetcher: ctx.fetcher,
      lookup: ctx.lookup,
    });
    if (!upstream.ok) throw createHttpError(upstream.status, `下载书籍失败（HTTP ${upstream.status}）`);
    const { bytes } = await readLimitedBytes(upstream, MAX_BOOK_BYTES, {
      truncate: false,
      errorMessage: '书籍超过 50MB 限制',
    });
    const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    res.statusCode = 200;
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/octet-stream');
    res.setHeader('Content-Length', String(buf.byteLength));
    res.end(buf);
  });

  return {
    id: 'books',
    name: '在线书库与 OPDS 书源',
    version: '1.0.0',
    mountPath: 'books',
    capabilities: ['books', 'books.gutenberg', 'books.wikisource', 'books.opds'],
  };
}

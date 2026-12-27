// Multi-platform music module implementing ST-iPhonie's native Go-Music protocol under /music/api/v1/*.
// Zero extra UI needed in ST-iPhonie Music App — plugs directly into search, albums, playlists, lyrics, logins & /switch!
import { createHttpError } from '../../lib/router.mjs';
import { assertPublicUrl, pipeUpstreamStream } from '../../lib/http.mjs';

function parseExtra(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(String(raw)); } catch { return null; }
}

function parseSourcesParam(raw, allIds) {
  if (!raw) return allIds;
  const list = (Array.isArray(raw) ? raw : String(raw).split(','))
    .map(s => String(s).trim().toLowerCase())
    .filter(s => allIds.includes(s));
  return list.length ? [...new Set(list)] : allIds;
}

export async function registerMusicModule(router, ctx) {
  const load = rel => (typeof ctx.importRel === 'function' ? ctx.importRel(import.meta.url, rel) : import(rel));
  const [
    { createBilibiliMusicAdapter },
    { createNeteaseAdapter },
    { createQqAdapter },
    { createKuwoAdapter },
    { createMiguAdapter },
    { createFiveSingAdapter },
    { createJamendoAdapter },
    { findSwitchCandidate },
    { createMusicQrLogin },
  ] = await Promise.all([
    load('./adapters/bilibili.mjs'),
    load('./adapters/netease.mjs'),
    load('./adapters/qq.mjs'),
    load('./adapters/kuwo.mjs'),
    load('./adapters/migu.mjs'),
    load('./adapters/fivesing.mjs'),
    load('./adapters/jamendo.mjs'),
    load('./switch.mjs'),
    load('./qr-login.mjs'),
  ]);
  const getBili = () => ctx.getModule('bilibili')?.api || null;
  const adapterList = [
    createNeteaseAdapter({ cookies: ctx.cookies, fetcher: ctx.fetcher }),
    createQqAdapter({ cookies: ctx.cookies, fetcher: ctx.fetcher }),
    createKuwoAdapter({ fetcher: ctx.fetcher }),
    createMiguAdapter({ fetcher: ctx.fetcher }),
    createBilibiliMusicAdapter({ getBili }),
    createFiveSingAdapter({ fetcher: ctx.fetcher }),
    createJamendoAdapter({ fetcher: ctx.fetcher }),
  ];
  const adapters = new Map(adapterList.map(a => [a.id, a]));
  const allIds = adapterList.map(a => a.id);
  const urlCache = new Map();
  const qrLogin = createMusicQrLogin({ cookies: ctx.cookies, fetcher: ctx.fetcher });

  const ok = (json, data) => json({ code: 200, msg: 'ok', data });
  const maskCookieMap = map => Object.fromEntries(Object.entries(map || {}).map(([k, v]) => [k, v ? 'configured' : '']));
  const withGroupMeta = list => (list || []).map(x => ({
    ...x,
    ...(x.count !== undefined && x.track_count === undefined ? { track_count: x.count } : {}),
    ...(x.artist && !x.creator ? { creator: x.artist } : {}),
  }));

  async function resolveStream(query) {
    const source = String(query.source || '').trim().toLowerCase();
    const id = String(query.id || '').trim();
    const extra = parseExtra(query.extra);
    const adapter = adapters.get(source);
    if (!adapter) throw createHttpError(400, `未知音乐平台: ${source}`);
    const cacheKey = `${source}:${id}:${JSON.stringify(extra || {})}`;
    const cached = urlCache.get(cacheKey);
    if (cached && Date.now() - cached.at < 8 * 60 * 1000) return cached;
    const resolved = await adapter.resolveUrl({ id, extra, name: query.name || '', artist: query.artist || '' });
    if (!resolved?.url) throw createHttpError(404, `${adapter.name}暂无可用播放链接`);
    const entry = { ...resolved, at: Date.now() };
    urlCache.set(cacheKey, entry);
    if (urlCache.size > 200) urlCache.delete(urlCache.keys().next().value);
    return entry;
  }

  // ---------- System & Auth (Go-Music compatible) ----------
  router.get('/api/v1/system/qr_login/sources', ({ json }) => {
    ok(json, ['netease', 'qq', 'bilibili']);
  });

  router.get('/api/v1/system/cookies', async ({ json }) => {
    const status = await ctx.cookies.statusMap(['netease', 'qq', 'kugou', 'bilibili', 'soda']);
    json(maskCookieMap(status));
  });

  router.post('/api/v1/system/cookies', async ({ readJson, json }) => {
    const body = await readJson();
    for (const [platform, val] of Object.entries(body || {})) {
      if (['netease', 'qq', 'kugou', 'bilibili', 'soda'].includes(platform)) {
        await ctx.cookies.set(platform, String(val || ''));
      }
    }
    json({ status: 'ok' });
  });

  router.post('/api/v1/system/qr_login/:way', async ({ params, json }) => {
    if (params.way === 'bilibili') {
      const bili = getBili();
      if (!bili) throw createHttpError(503, 'B 站模块未就绪');
      const qr = await bili.generateQr();
      return ok(json, { key: qr.qrcodeKey, url: qr.url, expires_at: qr.expiresAt });
    }
    const qr = await qrLogin.generate(params.way);
    ok(json, qr);
  });

  router.get('/api/v1/system/qr_login/:way', async ({ params, query, json }) => {
    if (params.way === 'bilibili') {
      const bili = getBili();
      if (!bili) throw createHttpError(503, 'B 站模块未就绪');
      const state = await bili.pollQr(query.key);
      return ok(json, { status: state.status, message: state.message });
    }
    const state = await qrLogin.poll(params.way, query.key);
    ok(json, state);
  });

  // ---------- Search, Play URL, Stream, Switch, Lyric ----------
  router.get('/api/v1/music/search', async ({ query, json }) => {
    const q = String(query.q || '').trim();
    if (!q) throw createHttpError(400, '请输入搜索关键词');
    const type = ['song', 'album', 'playlist'].includes(query.type) ? query.type : 'song';
    const picked = parseSourcesParam(query.sources, allIds);
    const results = await Promise.all(
      picked.map(async id => {
        try { return await adapters.get(id).search(q, type, 18); }
        catch { return []; }
      }),
    );
    const flat = results.flat();
    if (type === 'album') return ok(json, { albums: withGroupMeta(flat) });
    if (type === 'playlist') return ok(json, { playlists: withGroupMeta(flat) });
    return ok(json, { songs: flat });
  });

  router.get('/api/v1/music/url', async ({ query, json }) => {
    const resolved = await resolveStream(query);
    ok(json, { url: resolved.url, mime: resolved.mime || 'audio/mpeg' });
  });

  router.get('/api/v1/music/stream', async ({ req, res, query }) => {
    const resolved = await resolveStream(query);
    const safeUrl = assertPublicUrl(resolved.url);
    await pipeUpstreamStream({
      req,
      res,
      url: safeUrl.href,
      headers: resolved.headers || {},
      fallbackContentType: resolved.mime || 'audio/mpeg',
      cacheControl: 'private, max-age=300',
      lookup: ctx.lookup,
      fetcher: ctx.fetcher,
    });
  });

  router.get('/api/v1/music/switch', async ({ query, json }) => {
    const match = await findSwitchCandidate({
      adapters,
      excludeSource: String(query.source || '').trim().toLowerCase(),
      name: query.name || '',
      artist: query.artist || '',
      duration: Number(query.duration) || 0,
    });
    if (!match) throw createHttpError(404, 'no playable match');
    ok(json, match);
  });

  router.get('/api/v1/music/lyric', async ({ query, json }) => {
    const source = String(query.source || '').trim().toLowerCase();
    const adapter = adapters.get(source);
    if (!adapter || typeof adapter.getLyric !== 'function') return ok(json, { lyric: '' });
    const lyric = await adapter.getLyric({ id: query.id, extra: parseExtra(query.extra) }).catch(() => '');
    ok(json, { lyric: String(lyric || '') });
  });

  // ---------- Albums, Playlists & Discover ----------
  router.get('/api/v1/album/detail', async ({ query, json }) => {
    const adapter = adapters.get(String(query.source || '').trim().toLowerCase());
    if (!adapter || typeof adapter.albumDetail !== 'function') return ok(json, []);
    const list = await adapter.albumDetail(String(query.id || ''));
    ok(json, list);
  });

  router.get('/api/v1/playlist/detail', async ({ query, json }) => {
    const adapter = adapters.get(String(query.source || '').trim().toLowerCase());
    if (!adapter || typeof adapter.playlistDetail !== 'function') return ok(json, []);
    const list = await adapter.playlistDetail(String(query.id || ''));
    ok(json, list);
  });

  router.get('/api/v1/playlist/user', async ({ query, json }) => {
    const adapter = adapters.get(String(query.source || '').trim().toLowerCase());
    if (!adapter || typeof adapter.userPlaylists !== 'function') throw createHttpError(400, '该平台暂不支持读取账号歌单');
    const playlists = await adapter.userPlaylists();
    ok(json, { playlists: withGroupMeta(playlists) });
  });

  router.get('/api/v1/playlist/recommend', async ({ query, json }) => {
    const picked = parseSourcesParam(query.sources, allIds);
    const lists = await Promise.all(
      picked.map(async id => {
        const a = adapters.get(id);
        if (!a || typeof a.recommendPlaylists !== 'function') return [];
        try { return await a.recommendPlaylists(); } catch { return []; }
      }),
    );
    ok(json, withGroupMeta(lists.flat()));
  });

  let cachedCategories = null;
  router.get('/api/v1/playlist/categories', async ({ query, json }) => {
    const picked = parseSourcesParam(query.sources, allIds);
    const key = picked.join(',');
    if (cachedCategories && cachedCategories.key === key && Date.now() - cachedCategories.at < 30 * 60 * 1000) {
      return ok(json, cachedCategories.data);
    }
    const entries = await Promise.all(
      picked.map(async id => {
        const a = adapters.get(id);
        if (!a || typeof a.playlistCategories !== 'function') return null;
        try {
          const categories = await a.playlistCategories();
          return Array.isArray(categories) && categories.length ? { source: id, categories } : null;
        } catch { return null; }
      }),
    );
    const data = entries.filter(Boolean);
    if (data.length) cachedCategories = { key, at: Date.now(), data };
    ok(json, data);
  });

  router.get('/api/v1/playlist/category', async ({ query, json }) => {
    const source = String(query.source || 'netease').trim().toLowerCase();
    const categoryId = String(query.category_id || query.cat || '全部').trim();
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.max(6, Math.min(50, Number(query.limit) || 24));
    const adapter = adapters.get(source);
    if (!adapter || typeof adapter.categoryPlaylists !== 'function') return ok(json, { playlists: [] });
    const list = await adapter.categoryPlaylists(categoryId, page, limit).catch(() => []);
    ok(json, { playlists: withGroupMeta(list) });
  });

  return {
    id: 'music',
    name: '多平台聚合音源',
    version: '1.0.0',
    mountPath: 'music',
    capabilities: [
      'music',
      'music.switch',
      ...allIds.map(id => `music.${id}`),
    ],
    api: { platforms: allIds },
    dispose() {
      urlCache.clear();
      qrLogin.clear();
    },
  };
}

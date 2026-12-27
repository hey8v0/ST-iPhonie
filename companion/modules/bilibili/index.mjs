// Bilibili companion module registration: login, feeds, search, favorites, video detail, MP4/audio stream proxy, comments, danmaku.
export async function registerBilibiliModule(router, ctx) {
  const load = rel => (typeof ctx.importRel === 'function' ? ctx.importRel(import.meta.url, rel) : import(rel));
  const [
    { createBiliSession },
    { createBiliApi },
    { createBiliExtraApi },
    { detectFfmpeg, streamMuxedDash },
    { proxyBiliImage, proxyBiliMedia },
  ] = await Promise.all([
    load('./wbi.mjs'),
    load('./api.mjs'),
    load('./extra.mjs'),
    load('./mux.mjs'),
    load('./stream.mjs'),
  ]);
  const session = createBiliSession({ cookies: ctx.cookies, fetcher: ctx.fetcher });
  const bili = createBiliApi({ session, cookies: ctx.cookies, fetcher: ctx.fetcher });
  const extra = createBiliExtraApi({ session, fetcher: ctx.fetcher, lookup: ctx.lookup });
  const ffmpegAvailable = detectFfmpeg();

  // Auth & QR login
  router.get('/auth/status', async ({ json }) => {
    json({ ok: true, ...(await bili.getAuthStatus()) });
  });
  router.post('/auth/qr', async ({ json }) => {
    json({ ok: true, ...(await bili.generateQr()) });
  });
  router.get('/auth/qr/poll', async ({ query, json }) => {
    const res = await bili.pollQr(query.key || query.qrcode_key);
    if (res.status === 'success') ctx.events.emit('bilibili.login', { user: res.user });
    json({ ok: true, ...res });
  });
  router.post('/auth/cookie', async ({ readJson, json }) => {
    const body = await readJson();
    const res = await bili.setManualCookie(body?.cookie || '');
    ctx.events.emit('bilibili.login', { loggedIn: res.loggedIn, user: res.user });
    json({ ok: true, ...res });
  });
  router.post('/auth/logout', async ({ json }) => {
    const res = await bili.logout();
    ctx.events.emit('bilibili.logout', {});
    json({ ok: true, ...res });
  });

  // Feeds & Search
  router.get('/feed', async ({ query, json }) => {
    const tab = String(query.tab || 'recommend');
    const page = Number(query.page) || 1;
    if (tab === 'popular') return json({ ok: true, ...(await bili.getPopular(page)) });
    if (tab === 'ranking') return json({ ok: true, ...(await bili.getRanking(query.rid)) });
    return json({ ok: true, ...(await bili.getRecommend(page)) });
  });
  router.get('/search', async ({ query, json }) => {
    json({
      ok: true,
      ...(await bili.searchVideos(query.q || query.keyword || '', {
        page: Number(query.page) || 1,
        order: String(query.order || 'totalrank'),
      })),
    });
  });

  // Favorites
  router.get('/favorites/folders', async ({ json }) => {
    json({ ok: true, ...(await bili.getFavoriteFolders()) });
  });
  router.get('/favorites/list', async ({ query, json }) => {
    json({
      ok: true,
      ...(await bili.getFavoriteVideos(query.media_id || query.id, {
        page: Number(query.page) || 1,
        pageSize: Number(query.ps) || 20,
        keyword: query.keyword || '',
      })),
    });
  });

  // Video detail, comments, danmaku
  router.get('/video', async ({ query, json }) => {
    json({ ok: true, video: await bili.getVideoDetail({ bvid: query.bvid, aid: query.aid }) });
  });
  router.get('/comments', async ({ query, json }) => {
    json({
      ok: true,
      ...(await bili.getComments({
        aid: query.aid,
        bvid: query.bvid,
        sort: query.sort === 'time' ? 'time' : 'hot',
        page: Number(query.page) || 1,
        cursor: query.cursor || '',
      })),
    });
  });
  router.get('/comments/replies', async ({ query, json }) => {
    json({
      ok: true,
      ...(await bili.getSubReplies({
        aid: query.aid,
        bvid: query.bvid,
        rpid: query.rpid || query.root,
        page: Number(query.page) || 1,
      })),
    });
  });
  router.get('/danmaku', async ({ query, json }) => {
    json({ ok: true, ...(await bili.getDanmaku(query.cid)) });
  });

  // Bangumi (番剧) & Live (直播)
  router.get('/bangumi/list', async ({ query, json }) => {
    json({ ok: true, ...(await extra.getBangumiList(Number(query.page) || 1)) });
  });
  router.get('/bangumi/detail', async ({ query, json }) => {
    json({ ok: true, season: await extra.getBangumiDetail(query.season_id || query.id) });
  });
  router.get('/live/list', async ({ query, json }) => {
    json({ ok: true, ...(await extra.getLiveList(Number(query.page) || 1)) });
  });
  router.get('/live/play', async ({ query, json }) => {
    json({ ok: true, ...(await extra.getLivePlayInfo(query.room_id || query.id)) });
  });
  router.get('/live/stream', async ({ req, res, query }) => {
    await extra.proxyLiveStream({ req, res, targetUrl: query.url });
  });

  // Video, 1080P HD mux (when ffmpeg present) & Audio-only stream proxy (with UPOS ranking + progressive MP4 failover)
  router.get('/stream', async ({ req, res, query }) => {
    const mode = query.mode === 'audio' ? 'audio' : query.mode === 'audio_mp4' ? 'audio_mp4' : query.mode === 'hd' ? 'hd' : 'video';
    if (mode === 'hd' && ffmpegAvailable) {
      try {
        let cid = Number(query.cid) || 0;
        let bvid = String(query.bvid || '').trim();
        if (!cid) {
          const detail = await bili.getVideoDetail({ bvid, aid: query.aid });
          cid = detail.cid;
          bvid = detail.bvid;
        }
        const hd = await extra.resolveDashHd({ bvid, aid: query.aid, cid, qn: Number(query.qn) || 80 });
        await streamMuxedDash({ req, res, videoUrl: hd.videoUrl, audioUrl: hd.audioUrl, lookup: ctx.lookup });
        return;
      } catch {
        // Gracefully fall back to direct MP4 stream if DASH HD mux fails
      }
    }
    const resolvedMode = mode === 'audio' ? 'audio' : mode === 'audio_mp4' ? 'audio_mp4' : 'video';
    const media = await bili.resolvePlayMedia({
      bvid: query.bvid,
      aid: query.aid,
      cid: query.cid,
      mode: resolvedMode,
      qn: Number(query.qn) || 64,
    });
    try {
      await proxyBiliMedia({
        req,
        res,
        targetUrl: media.url,
        targetUrls: media.urls,
        contentType: media.mime || (resolvedMode === 'audio' ? 'audio/mp4' : 'video/mp4'),
        forceContentType: resolvedMode === 'audio' ? 'audio/mp4' : '',
        onUpstreamError: (_u, status) => {
          if (status === 403 || status === 404 || status === 410) bili.invalidatePlayCache(media.cacheKey);
        },
        lookup: ctx.lookup,
        fetcher: ctx.fetcher,
      });
    } catch (err) {
      bili.invalidatePlayCache(media.cacheKey);
      // If DASH audio stream failed across all candidates, fall back transparently to lightweight progressive MP4!
      if (resolvedMode === 'audio' && !res.headersSent && !res.writableEnded) {
        const fallback = await bili.resolvePlayMedia({
          bvid: query.bvid,
          aid: query.aid,
          cid: query.cid,
          mode: 'audio_mp4',
          qn: 16,
        });
        await proxyBiliMedia({
          req,
          res,
          targetUrl: fallback.url,
          targetUrls: fallback.urls,
          contentType: 'video/mp4',
          lookup: ctx.lookup,
          fetcher: ctx.fetcher,
        });
        return;
      }
      throw err;
    }
  });

  // Cover & avatar image proxy (adds Bilibili Referer so covers never break)
  router.get('/image', async ({ req, res, query }) => {
    await proxyBiliImage({ req, res, targetUrl: query.url, lookup: ctx.lookup, fetcher: ctx.fetcher });
  });

  return {
    id: 'bilibili',
    name: '哔哩哔哩',
    version: '1.0.0',
    mountPath: 'bilibili',
    capabilities: [
      'bilibili',
      'bilibili.login',
      'bilibili.favorites',
      'bilibili.bangumi',
      'bilibili.live',
      'bilibili.stream',
      'bilibili.audio',
      'bilibili.danmaku',
      'bilibili.comments',
      ...(ffmpegAvailable ? ['ffmpeg', 'bilibili.1080p'] : []),
    ],
    api: bili,
    dispose() {
      bili.clearCache();
      session.invalidate();
    },
  };
}

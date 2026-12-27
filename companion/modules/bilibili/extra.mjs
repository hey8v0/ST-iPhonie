// Bilibili Bangumi (PGC) & Live room APIs + DASH HD resolution helper.
import { createHttpError } from '../../lib/router.mjs';
import { assertPublicUrl, DEFAULT_UA, fetchJson, pipeUpstreamStream } from '../../lib/http.mjs';

const LIVE_STREAM_HOSTS = Object.freeze([
  '*.bilivideo.com', '*.bilivideo.cn', '*.hdslb.com', '*.acgvideo.com',
  '*.live-play.acgvideo.com', '*.mcdn.bilivideo.cn', '*.ov.bilivideo.com',
]);

function normalizeImg(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  if (s.startsWith('//')) return 'https:' + s;
  if (s.startsWith('http://')) return 'https://' + s.slice(7);
  return s;
}

export function createBiliExtraApi({ session, fetcher = globalThis.fetch, lookup = null }) {
  // ---------- Bangumi (番剧) ----------
  async function getBangumiList(page = 1) {
    const headers = await session.buildHeaders();
    const pn = Math.max(1, Number(page) || 1);
    const { json } = await fetchJson(
      `https://api.bilibili.com/pgc/season/index/result?st=1&season_type=1&order=2&sort=0&page=${pn}&pagesize=20&type=1`,
      { headers },
      12000,
      fetcher,
    );
    const list = json?.data?.list || [];
    const items = list.map(s => ({
      kind: 'bangumi',
      seasonId: Number(s.season_id) || 0,
      epId: Number(s.first_ep?.ep_id || 0),
      title: String(s.title || ''),
      cover: normalizeImg(s.cover || ''),
      badge: String(s.badge || s.score || '番剧'),
      indexShow: String(s.index_show || ''),
      views: Number(s.order_num || 0),
      author: String(s.subTitle || s.badge || '番剧'),
    })).filter(x => x.seasonId && x.title);
    return { tab: 'bangumi', page: pn, hasMore: Boolean(json?.data?.has_next), items };
  }

  async function getBangumiDetail(seasonId) {
    const sid = Number(seasonId) || 0;
    if (!sid) throw createHttpError(400, '缺少番剧 season_id');
    const headers = await session.buildHeaders();
    const { json } = await fetchJson(
      `https://api.bilibili.com/pgc/view/web/season?season_id=${sid}`,
      { headers },
      12000,
      fetcher,
    );
    const r = json?.result;
    if (json?.code !== 0 || !r) throw createHttpError(404, json?.message || '未找到该番剧');
    const eps = (r.episodes || []).map((ep, idx) => ({
      page: idx + 1,
      epId: Number(ep.id || ep.ep_id || 0),
      bvid: String(ep.bvid || ''),
      aid: Number(ep.aid || 0),
      cid: Number(ep.cid || 0),
      part: String(ep.long_title ? `${ep.title} ${ep.long_title}` : (ep.title || `第${idx + 1}话`)),
      duration: Math.round((Number(ep.duration || 0)) / 1000),
      badge: String(ep.badge || ''),
    }));
    const first = eps[0] || {};
    return {
      kind: 'bangumi',
      seasonId: sid,
      epId: first.epId || 0,
      bvid: first.bvid || '',
      aid: first.aid || 0,
      cid: first.cid || 0,
      title: String(r.title || ''),
      cover: normalizeImg(r.cover || ''),
      desc: String(r.evaluate || '').slice(0, 600),
      author: String(r.up_info?.uname || '哔哩哔哩番剧'),
      views: Number(r.stat?.views || 0),
      likes: Number(r.stat?.likes || 0),
      danmaku: Number(r.stat?.danmakus || 0),
      pages: eps,
      related: [],
    };
  }

  // ---------- DASH 1080P Dual Track Resolution ----------
  async function resolveDashHd({ bvid, aid = 0, cid, qn = 80 }) {
    const headers = await session.buildHeaders();
    const url = await session.signedUrl('https://api.bilibili.com/x/player/wbi/playurl', {
      ...(bvid ? { bvid } : { avid: aid }),
      cid: Number(cid),
      qn: Number(qn) || 80,
      fnval: 16,
      fnver: 0,
      fourk: 0,
    });
    const { json } = await fetchJson(url, { headers }, 12000, fetcher);
    const dash = json?.data?.dash;
    const videos = [...(dash?.video || [])]
      .filter(v => Number(v.id) <= 80 && !/av01/i.test(String(v.codecs || '')))
      .sort((a, b) => (Number(b.id) - Number(a.id)) || ((Number(b.bandwidth) || 0) - (Number(a.bandwidth) || 0)));
    const audios = [...(dash?.audio || [])].sort((a, b) => (Number(b.bandwidth) || 0) - (Number(a.bandwidth) || 0));
    const v = videos[0];
    const a = audios[0];
    const videoUrl = v?.baseUrl || v?.base_url || v?.backupUrl?.[0] || '';
    const audioUrl = a?.baseUrl || a?.base_url || a?.backupUrl?.[0] || '';
    if (!videoUrl || !audioUrl) throw createHttpError(404, '未获取到可混流的 DASH 音视频轨');
    return { videoUrl, audioUrl, qn: Number(v.id || qn) };
  }

  // ---------- Live (直播) ----------
  async function getLiveList(page = 1) {
    const headers = await session.buildHeaders({ Referer: 'https://live.bilibili.com/' });
    const pn = Math.max(1, Number(page) || 1);
    const normalizeRoom = r => ({
      kind: 'live',
      roomId: Number(r.roomid || r.room_id) || 0,
      title: String(r.title || ''),
      author: String(r.uname || ''),
      cover: normalizeImg(r.cover || r.user_cover || r.system_cover || r.keyframe || ''),
      online: Number(r.online || 0),
      area: String(r.area_name || r.areaName || r.parent_name || ''),
    });

    // Primary: room/v1/Area/getListByAreaID (stable, not blocked by -352 risk control)
    try {
      const { json } = await fetchJson(
        `https://api.live.bilibili.com/room/v1/Area/getListByAreaID?areaId=0&sort=online&pageSize=20&page=${pn}`,
        { headers },
        12000,
        fetcher,
      );
      if (json?.code === 0 && Array.isArray(json.data) && json.data.length) {
        const items = json.data.map(normalizeRoom).filter(x => x.roomId && x.title);
        if (items.length) return { tab: 'live', page: pn, hasMore: json.data.length >= 20, items };
      }
    } catch { /* fall through to secondary endpoint */ }

    // Fallback: xlive/web-interface/v1/second/getList
    const { json } = await fetchJson(
      `https://api.live.bilibili.com/xlive/web-interface/v1/second/getList?platform=web&parent_area_id=0&area_id=0&sort_type=online&page=${pn}`,
      { headers },
      12000,
      fetcher,
    );
    const list = json?.data?.list || [];
    const items = list.map(normalizeRoom).filter(x => x.roomId && x.title);
    return { tab: 'live', page: pn, hasMore: Boolean(json?.data?.has_more), items };
  }

  async function getLivePlayInfo(roomId) {
    const rid = Number(roomId) || 0;
    if (!rid) throw createHttpError(400, '缺少直播间 room_id');
    const headers = await session.buildHeaders({ Referer: 'https://live.bilibili.com/' });
    const [infoRes, playRes] = await Promise.all([
      fetchJson(`https://api.live.bilibili.com/room/v1/Room/get_info?room_id=${rid}`, { headers }, 10000, fetcher).catch(() => null),
      fetchJson(`https://api.live.bilibili.com/xlive/web-room/v2/index/getRoomPlayInfo?room_id=${rid}&protocol=0,1&format=0,1,2&codec=0&qn=150&platform=h5`, { headers }, 10000, fetcher),
    ]);
    const streams = playRes?.json?.data?.playurl_info?.playurl?.stream || [];
    let streamUrl = '';
    let streamType = 'hls';
    // Prefer HLS (.m3u8) for mobile Safari / native playback
    for (const proto of ['http_hls', 'http_stream']) {
      const s = streams.find(x => x.protocol_name === proto);
      const fmt = s?.format?.[0];
      const codec = fmt?.codec?.[0];
      const info = codec?.url_info?.[0];
      if (codec?.base_url && info?.host) {
        streamUrl = `${info.host}${codec.base_url}${info.extra || ''}`;
        streamType = proto === 'http_hls' ? 'hls' : 'flv';
        break;
      }
    }
    const r = infoRes?.json?.data || {};
    return {
      room: {
        roomId: rid,
        title: String(r.title || ''),
        online: Number(r.online || 0),
        cover: normalizeImg(r.user_cover || ''),
        liveStatus: Number(r.live_status ?? 1),
      },
      streamUrl,
      streamType,
    };
  }

  async function proxyLiveStream({ req, res, targetUrl }) {
    const url = assertPublicUrl(targetUrl, { allowHosts: LIVE_STREAM_HOSTS });
    await pipeUpstreamStream({
      req,
      res,
      url: url.href,
      headers: { Referer: 'https://live.bilibili.com/', 'User-Agent': DEFAULT_UA },
      fallbackContentType: url.pathname.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t',
      cacheControl: 'no-store',
      timeoutMs: 20000,
      allowHosts: LIVE_STREAM_HOSTS,
      lookup,
      fetcher,
    });
  }

  return { getBangumiList, getBangumiDetail, resolveDashHd, getLiveList, getLivePlayInfo, proxyLiveStream };
}

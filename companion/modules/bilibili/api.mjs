// Bilibili JSON/XML API client: login (QR/Cookie), feed, search, favorites, video detail, multi-P, playurl (MP4 & DASH audio), comments, danmaku.
import zlib from 'node:zlib';
import { createHttpError } from '../../lib/router.mjs';
import { assertPublicUrl, DEFAULT_UA, extractSetCookies, fetchJson, fetchWithTimeout } from '../../lib/http.mjs';

const PASSPORT_REFERER = 'https://passport.bilibili.com/';

function stripHtmlTags(str) {
  return String(str || '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
}

function normalizeImg(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  if (s.startsWith('//')) return 'https:' + s;
  if (s.startsWith('http://')) return 'https://' + s.slice(7);
  return s;
}

function parseDurationSec(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.max(0, Math.round(raw));
  const str = String(raw || '').trim();
  if (!str) return 0;
  if (/^\d+$/.test(str)) return Number(str);
  const parts = str.split(':').map(n => Number(n) || 0);
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

export function normalizeVideoItem(raw = {}) {
  const bvid = String(raw.bvid || raw.bv_id || '').trim();
  const aid = Number(raw.aid || raw.id || 0) || 0;
  const cid = Number(raw.cid || 0) || 0;
  const stat = raw.stat || raw.cnt_info || {};
  const owner = raw.owner || raw.upper || {};
  return {
    bvid,
    aid,
    cid,
    title: stripHtmlTags(raw.title || ''),
    cover: normalizeImg(raw.pic || raw.cover || ''),
    duration: parseDurationSec(raw.duration),
    views: Number(stat.view ?? stat.play ?? raw.play ?? 0) || 0,
    danmaku: Number(stat.danmaku ?? stat.danmu ?? raw.video_review ?? 0) || 0,
    likes: Number(stat.like ?? 0) || 0,
    author: stripHtmlTags(owner.name || raw.author || ''),
    authorMid: Number(owner.mid || raw.mid || 0) || 0,
    authorFace: normalizeImg(owner.face || ''),
    pubdate: Number(raw.pubdate || raw.ctime || raw.pubtime || 0) || 0,
    desc: stripHtmlTags(raw.desc || raw.description || raw.intro || '').slice(0, 600),
  };
}

export function extractBiliId(input) {
  const text = String(input || '').trim();
  const bv = /\b(BV[0-9A-Za-z]{10,12})\b/.exec(text);
  if (bv) return { bvid: bv[1] };
  const av = /\bav(\d{3,15})\b/i.exec(text);
  if (av) return { aid: Number(av[1]) };
  return null;
}

export function parseDanmakuXml(xml, limit = 1500) {
  const out = [];
  const re = /<d\s+p="([^"]+)"[^>]*>([\s\S]*?)<\/d>/gi;
  let m;
  while ((m = re.exec(String(xml || ''))) !== null && out.length < limit) {
    const parts = m[1].split(',');
    const time = Number(parts[0]);
    const mode = Number(parts[1]) || 1;
    const colorNum = Number(parts[3]) || 0xffffff;
    const text = stripHtmlTags(m[2]);
    if (!Number.isFinite(time) || !text) continue;
    out.push({
      time: Math.round(time * 100) / 100,
      mode,
      color: '#' + colorNum.toString(16).padStart(6, '0'),
      text: text.slice(0, 120),
    });
  }
  out.sort((a, b) => a.time - b.time);
  return out;
}

function checkBiliCode(json, fallbackMsg = 'B 站接口返回异常') {
  if (!json || typeof json !== 'object') throw createHttpError(502, fallbackMsg);
  const code = Number(json.code);
  if (code === 0) return json.data;
  if (code === -101) throw createHttpError(401, 'B 站未登录或登录已过期，请重新扫码登录');
  if (code === -352 || code === -412) throw createHttpError(429, '触发了 B 站频率/风控校验，建议扫码登录后再试');
  if (code === -404 || code === 62002) throw createHttpError(404, '该视频不存在或已被删除');
  throw createHttpError(502, `${fallbackMsg}（${code}: ${json.message || '未知错误'}）`);
}

export function createBiliApi({ session, cookies, fetcher = globalThis.fetch }) {
  const playCache = new Map(); // `${bvid}:${cid}:${mode}:${qn}` -> { url, mime, at, qn }

  async function resolveShortLink(rawUrl) {
    const parsed = assertPublicUrl(rawUrl, { allowHosts: ['b23.tv', '*.bilibili.com', 'bilibili.com'] });
    const direct = extractBiliId(parsed.href);
    if (direct) return direct;
    const res = await fetchWithTimeout(parsed.href, {
      method: 'GET',
      redirect: 'follow',
      headers: { 'User-Agent': DEFAULT_UA },
    }, 8000, fetcher);
    const finalUrl = res.url || parsed.href;
    res.body?.cancel?.().catch?.(() => {});
    const found = extractBiliId(finalUrl);
    if (!found) throw createHttpError(400, '未能从该链接中识别出 B 站 BV/AV 号');
    return found;
  }

  // ---------- Auth ----------
  async function getAuthStatus() {
    const rawCookie = await cookies.get('bilibili');
    if (!rawCookie) return { loggedIn: false, user: null };
    const headers = await session.buildHeaders();
    try {
      const { json } = await fetchJson('https://api.bilibili.com/x/web-interface/nav', { headers }, 10000, fetcher);
      const d = json?.data;
      if (json?.code === 0 && d?.isLogin) {
        return {
          loggedIn: true,
          user: {
            mid: Number(d.mid) || 0,
            name: String(d.uname || ''),
            face: normalizeImg(d.face || ''),
            level: Number(d.level_info?.current_level || 0),
            vip: Boolean(d.vipStatus),
            vipLabel: String(d.vip_label?.text || ''),
          },
        };
      }
      return { loggedIn: false, user: null, expired: true };
    } catch {
      return { loggedIn: false, user: null };
    }
  }

  async function generateQr() {
    const { json } = await fetchJson('https://passport.bilibili.com/x/passport-login/web/qrcode/generate', {
      headers: { Referer: PASSPORT_REFERER, 'User-Agent': DEFAULT_UA },
    }, 10000, fetcher);
    const d = checkBiliCode(json, '申请 B 站登录二维码失败');
    return {
      url: String(d.url || ''),
      qrcodeKey: String(d.qrcode_key || ''),
      expiresAt: Date.now() + 180 * 1000,
    };
  }

  async function pollQr(qrcodeKey) {
    const key = String(qrcodeKey || '').trim();
    if (!key) throw createHttpError(400, '缺少二维码标识');
    const url = `https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key=${encodeURIComponent(key)}`;
    const { json, headers } = await fetchJson(url, {
      headers: { Referer: PASSPORT_REFERER, 'User-Agent': DEFAULT_UA },
    }, 10000, fetcher);
    const d = json?.data || {};
    const code = Number(d.code);
    if (code === 86101) return { status: 'waiting', message: '等待使用哔哩哔哩 App 扫码' };
    if (code === 86090) return { status: 'scanned', message: '已扫码，请在手机上点击确认登录' };
    if (code === 86038) return { status: 'expired', message: '二维码已过期，请刷新重试' };
    if (code === 0) {
      const setList = extractSetCookies(headers);
      // Bilibili also passes SESSDATA/bili_jct/DedeUserID in `d.url` query parameters as a reliable backup!
      const extraPairs = [];
      if (d.url) {
        try {
          const u = new URL(d.url);
          for (const k of ['DedeUserID', 'DedeUserID__ckMd5', 'SESSDATA', 'bili_jct', 'sid']) {
            const v = u.searchParams.get(k);
            if (v) extraPairs.push(`${k}=${v}`);
          }
        } catch {}
      }
      await cookies.merge('bilibili', [...setList, ...extraPairs]);
      session.invalidate();
      const status = await getAuthStatus();
      return { status: 'success', message: '登录成功', ...status };
    }
    return { status: 'error', message: d.message || json?.message || `扫码状态未知（${code}）` };
  }

  async function setManualCookie(rawCookie) {
    const saved = await cookies.set('bilibili', rawCookie);
    session.invalidate();
    if (!saved) return { loggedIn: false, user: null };
    return getAuthStatus();
  }

  async function logout() {
    await cookies.clear('bilibili');
    session.invalidate();
    return { loggedIn: false, user: null };
  }

  // ---------- Feeds ----------
  async function getRecommend(page = 1) {
    const headers = await session.buildHeaders();
    const url = await session.signedUrl('https://api.bilibili.com/x/web-interface/wbi/index/top/feed/rcmd', {
      fresh_type: 4,
      version: 1,
      ps: 14,
      fresh_idx: Math.max(1, Number(page) || 1),
      fresh_idx_1h: Math.max(1, Number(page) || 1),
      homepage_ver: 1,
    });
    try {
      const { json } = await fetchJson(url, { headers }, 12000, fetcher);
      const data = checkBiliCode(json, '读取 B 站推荐失败');
      const items = (data?.item || []).filter(it => it && it.bvid && (it.pic || it.cover)).map(normalizeVideoItem);
      if (items.length) return { tab: 'recommend', items };
    } catch {
      // Graceful fallback to popular feed if guest rcmd is rate-limited
    }
    return getPopular(page);
  }

  async function getPopular(page = 1) {
    const headers = await session.buildHeaders();
    const pn = Math.max(1, Number(page) || 1);
    const { json } = await fetchJson(`https://api.bilibili.com/x/web-interface/popular?pn=${pn}&ps=20`, { headers }, 12000, fetcher);
    const data = checkBiliCode(json, '读取 B 站热门失败');
    const items = (data?.list || []).map(normalizeVideoItem);
    return { tab: 'popular', page: pn, hasMore: !data?.no_more, items };
  }

  async function getRanking(rid = 0) {
    const headers = await session.buildHeaders();
    const url = await session.signedUrl('https://api.bilibili.com/x/web-interface/ranking/v2', {
      rid: Number(rid) || 0,
      type: 'all',
    });
    const { json } = await fetchJson(url, { headers }, 12000, fetcher);
    const data = checkBiliCode(json, '读取 B 站排行榜失败');
    const items = (data?.list || []).slice(0, 40).map(normalizeVideoItem);
    return { tab: 'ranking', items };
  }

  async function searchVideos(rawQuery, { page = 1, order = 'totalrank' } = {}) {
    const keyword = String(rawQuery || '').trim();
    if (!keyword) throw createHttpError(400, '请输入搜索关键词或 BV 号');

    // Direct BV / av / b23.tv link shortcut
    const direct = extractBiliId(keyword);
    if (direct) {
      const detail = await getVideoDetail(direct);
      return {
        keyword,
        directVideo: detail,
        items: [detail],
        page: 1,
        hasMore: false,
      };
    }
    if (/^https?:\/\/(?:b23\.tv|(?:www\.|m\.)?bilibili\.com)\//i.test(keyword)) {
      const resolved = await resolveShortLink(keyword);
      const detail = await getVideoDetail(resolved);
      return { keyword, directVideo: detail, items: [detail], page: 1, hasMore: false };
    }

    const headers = await session.buildHeaders();
    const pn = Math.max(1, Number(page) || 1);
    const url = await session.signedUrl('https://api.bilibili.com/x/web-interface/wbi/search/type', {
      search_type: 'video',
      keyword,
      page: pn,
      page_size: 20,
      order: ['totalrank', 'click', 'pubdate', 'dm', 'stow'].includes(order) ? order : 'totalrank',
    });
    const { json } = await fetchJson(url, { headers }, 12000, fetcher);
    const data = checkBiliCode(json, 'B 站搜索失败');
    const items = (data?.result || []).filter(r => r.bvid || r.aid).map(normalizeVideoItem);
    return {
      keyword,
      page: pn,
      numResults: Number(data?.numResults || items.length),
      hasMore: pn < Number(data?.numPages || 1),
      items,
    };
  }

  // ---------- Favorites ----------
  async function getFavoriteFolders() {
    const auth = await getAuthStatus();
    if (!auth.loggedIn || !auth.user?.mid) {
      throw createHttpError(401, '查看收藏夹需要先扫码登录 B 站');
    }
    const headers = await session.buildHeaders();
    const { json } = await fetchJson(
      `https://api.bilibili.com/x/v3/fav/folder/created/list-all?up_mid=${auth.user.mid}`,
      { headers },
      12000,
      fetcher,
    );
    const data = checkBiliCode(json, '读取收藏夹列表失败');
    const folders = (data?.list || []).map(f => ({
      id: String(f.id),
      fid: Number(f.fid) || 0,
      title: String(f.title || '默认收藏夹'),
      count: Number(f.media_count) || 0,
    }));
    return { folders };
  }

  async function getFavoriteVideos(mediaId, { page = 1, pageSize = 20, keyword = '' } = {}) {
    const id = String(mediaId || '').trim();
    if (!/^\d+$/.test(id)) throw createHttpError(400, '收藏夹 ID 无效');
    const headers = await session.buildHeaders();
    const pn = Math.max(1, Number(page) || 1);
    const ps = Math.max(1, Math.min(20, Number(pageSize) || 20));
    const params = new URLSearchParams({
      media_id: id,
      pn: String(pn),
      ps: String(ps),
      platform: 'web',
      ...(keyword ? { keyword: String(keyword).trim() } : {}),
    });
    const { json } = await fetchJson(`https://api.bilibili.com/x/v3/fav/resource/list?${params}`, { headers }, 12000, fetcher);
    const data = checkBiliCode(json, '读取收藏夹视频失败');
    const items = (data?.medias || [])
      .filter(m => m && m.attr !== 9 && (m.bvid || m.bv_id))
      .map(normalizeVideoItem);
    return {
      info: {
        id,
        title: String(data?.info?.title || '收藏夹'),
        count: Number(data?.info?.media_count || items.length),
      },
      page: pn,
      hasMore: Boolean(data?.has_more),
      items,
    };
  }

  // ---------- Video Detail, Multi-P, Related ----------
  async function getVideoDetail({ bvid = '', aid = 0 } = {}) {
    const cleanBv = String(bvid || '').trim();
    const cleanAid = Number(aid) || 0;
    if (!cleanBv && !cleanAid) throw createHttpError(400, '请提供 BV 号或 AV 号');
    const headers = await session.buildHeaders();
    const qs = cleanBv ? `bvid=${encodeURIComponent(cleanBv)}` : `aid=${cleanAid}`;
    const [viewRes, relRes] = await Promise.all([
      fetchJson(`https://api.bilibili.com/x/web-interface/view?${qs}`, { headers }, 12000, fetcher),
      fetchJson(`https://api.bilibili.com/x/web-interface/archive/related?${qs}`, { headers }, 10000, fetcher).catch(() => null),
    ]);
    const d = checkBiliCode(viewRes.json, '获取视频详情失败');
    const pages = (d.pages || []).map(p => ({
      page: Number(p.page) || 1,
      cid: Number(p.cid) || 0,
      part: String(p.part || `P${p.page}`),
      duration: Number(p.duration) || 0,
    }));
    const related = (relRes?.json?.code === 0 ? relRes.json.data || [] : []).slice(0, 15).map(normalizeVideoItem);
    return {
      ...normalizeVideoItem(d),
      cid: Number(d.cid) || pages[0]?.cid || 0,
      pages,
      related,
      tname: String(d.tname || ''),
    };
  }

  // ---------- PlayURL (MP4 video + DASH audio-only) ----------
  async function resolvePlayMedia({ bvid, aid = 0, cid, mode = 'video', qn = 64 } = {}) {
    let targetCid = Number(cid) || 0;
    let cleanBv = String(bvid || '').trim();
    if (!cleanBv && !aid) throw createHttpError(400, '缺少视频 BV 号');
    if (!targetCid) {
      const detail = await getVideoDetail({ bvid: cleanBv, aid });
      targetCid = detail.cid;
      cleanBv = detail.bvid;
    }
    if (!targetCid) throw createHttpError(404, '未找到可播放的分P信息');

    const wantAudio = mode === 'audio';
    const cacheKey = `${cleanBv || aid}:${targetCid}:${wantAudio ? 'audio' : 'video'}:${qn}`;
    const cached = playCache.get(cacheKey);
    if (cached && Date.now() - cached.at < 12 * 60 * 1000) return cached;

    const headers = await session.buildHeaders();
    const baseParams = {
      ...(cleanBv ? { bvid: cleanBv } : { avid: aid }),
      cid: targetCid,
      qn: wantAudio ? 64 : (Number(qn) || 64),
      fourk: 0,
    };

    if (wantAudio) {
      // Prefer DASH pure audio track (.m4a): saves 90% bandwidth & plays in background/lock-screen smoothly!
      const dashUrl = await session.signedUrl('https://api.bilibili.com/x/player/wbi/playurl', {
        ...baseParams,
        fnval: 16,
        fnver: 0,
      });
      const { json } = await fetchJson(dashUrl, { headers }, 12000, fetcher);
      const d = checkBiliCode(json, '获取 B 站音频流失败');
      const audios = [...(d?.dash?.audio || [])].sort((a, b) => (Number(b.bandwidth) || 0) - (Number(a.bandwidth) || 0));
      const pick = audios[0];
      const streamUrl = pick?.baseUrl || pick?.base_url || pick?.backupUrl?.[0] || pick?.backup_url?.[0] || d?.durl?.[0]?.url || '';
      if (!streamUrl) throw createHttpError(404, '该视频未提供可用音频流');
      const entry = {
        url: streamUrl,
        mime: pick?.mimeType || pick?.mime_type || 'audio/mp4',
        qn: Number(pick?.id || d?.quality || 0),
        mode: 'audio',
        cid: targetCid,
        bvid: cleanBv,
        at: Date.now(),
      };
      playCache.set(cacheKey, entry);
      if (playCache.size > 120) playCache.delete(playCache.keys().next().value);
      return entry;
    }

    // Video mode: request direct single-stream MP4 (fnval=1, platform=html5 fallback if needed) for universal PC + Android + iOS Safari playback!
    const mp4Url = await session.signedUrl('https://api.bilibili.com/x/player/wbi/playurl', {
      ...baseParams,
      fnval: 1,
      fnver: 0,
    });
    const { json } = await fetchJson(mp4Url, { headers }, 12000, fetcher);
    const d = checkBiliCode(json, '获取 B 站视频流失败');
    const streamUrl = d?.durl?.[0]?.url || d?.durl?.[0]?.backup_url?.[0] || '';
    if (!streamUrl) throw createHttpError(404, '该视频暂无可直播的 MP4 流（可切换「仅音频」试试）');
    const entry = {
      url: streamUrl,
      mime: 'video/mp4',
      qn: Number(d?.quality || 0),
      acceptQuality: d?.accept_description || [],
      mode: 'video',
      cid: targetCid,
      bvid: cleanBv,
      at: Date.now(),
    };
    playCache.set(cacheKey, entry);
    if (playCache.size > 120) playCache.delete(playCache.keys().next().value);
    return entry;
  }

  // ---------- Comments ----------
  async function getComments({ aid, bvid = '', sort = 'hot', page = 1 } = {}) {
    let oid = Number(aid) || 0;
    if (!oid && bvid) {
      const detail = await getVideoDetail({ bvid });
      oid = detail.aid;
    }
    if (!oid) throw createHttpError(400, '缺少评论区视频 ID');
    const headers = await session.buildHeaders();
    const pn = Math.max(1, Number(page) || 1);
    const sortNum = sort === 'time' ? 0 : 2; // 2 = hot, 0 = time
    const { json } = await fetchJson(
      `https://api.bilibili.com/x/v2/reply?type=1&oid=${oid}&sort=${sortNum}&pn=${pn}&ps=20&nohot=0`,
      { headers },
      12000,
      fetcher,
    );
    const data = checkBiliCode(json, '读取评论失败');
    const mapReply = r => ({
      rpid: String(r.rpid_str || r.rpid || ''),
      author: String(r.member?.uname || '用户'),
      avatar: normalizeImg(r.member?.avatar || ''),
      level: Number(r.member?.level_info?.current_level || 0),
      content: String(r.content?.message || ''),
      likes: Number(r.like || 0),
      ctime: Number(r.ctime || 0),
      replyCount: Number(r.rcount || 0),
      subReplies: (r.replies || []).slice(0, 3).map(sub => ({
        author: String(sub.member?.uname || '用户'),
        content: String(sub.content?.message || ''),
        likes: Number(sub.like || 0),
      })),
    });
    const replies = (data?.replies || []).map(mapReply);
    const top = (data?.top_replies || []).map(r => ({ ...mapReply(r), pinned: true }));
    return {
      total: Number(data?.page?.count || data?.page?.acount || replies.length),
      page: pn,
      hasMore: pn * 20 < Number(data?.page?.count || 0),
      sort: sort === 'time' ? 'time' : 'hot',
      items: pn === 1 ? [...top, ...replies] : replies,
    };
  }

  // ---------- Danmaku (XML) ----------
  async function getDanmaku(cid) {
    const target = Number(cid) || 0;
    if (!target) throw createHttpError(400, '缺少分P cid');
    const headers = await session.buildHeaders({ Accept: 'application/xml, text/xml, */*' });
    const res = await fetchWithTimeout(`https://comment.bilibili.com/${target}.xml`, { headers }, 10000, fetcher);
    if (!res.ok) throw createHttpError(502, `读取弹幕失败（HTTP ${res.status}）`);
    const rawBuf = Buffer.from(await res.arrayBuffer());
    let xml = '';
    const enc = (res.headers.get('content-encoding') || '').toLowerCase();
    try {
      if (enc === 'deflate') xml = zlib.inflateRawSync(rawBuf).toString('utf8');
      else xml = rawBuf.toString('utf8');
    } catch {
      try { xml = zlib.inflateSync(rawBuf).toString('utf8'); }
      catch { xml = rawBuf.toString('utf8'); }
    }
    return { cid: target, items: parseDanmakuXml(xml, 1500) };
  }

  return {
    getAuthStatus,
    generateQr,
    pollQr,
    setManualCookie,
    logout,
    getRecommend,
    getPopular,
    getRanking,
    searchVideos,
    getFavoriteFolders,
    getFavoriteVideos,
    getVideoDetail,
    resolvePlayMedia,
    getComments,
    getDanmaku,
    clearCache: () => playCache.clear(),
  };
}

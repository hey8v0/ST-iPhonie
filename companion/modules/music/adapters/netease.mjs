// NetEase Cloud Music adapter: search (song/album/playlist), album/playlist detail, lyric, playable URL, user playlists, recommend.
import { DEFAULT_UA, fetchJson } from '../../../lib/http.mjs';

const NETEASE_HEADERS = {
  Referer: 'https://music.163.com/',
  Origin: 'https://music.163.com',
  'User-Agent': DEFAULT_UA,
};

function joinArtists(list) {
  return (Array.isArray(list) ? list : []).map(a => a?.name).filter(Boolean).join(' / ');
}

export function createNeteaseAdapter({ cookies, fetcher = globalThis.fetch }) {
  async function headers(extra = {}) {
    const cookie = await cookies.get('netease');
    return { ...NETEASE_HEADERS, ...(cookie ? { Cookie: cookie } : {}), ...extra };
  }

  return {
    id: 'netease',
    name: '网易云',
    supportsQr: [],
    supportsUserPlaylists: true,

    async search(query, type = 'song', limit = 25) {
      const typeCode = type === 'album' ? 10 : type === 'playlist' ? 1000 : 1;
      const body = new URLSearchParams({
        s: String(query || '').trim(),
        type: String(typeCode),
        limit: String(limit),
        offset: '0',
      });
      const { json } = await fetchJson('https://music.163.com/api/cloudsearch/pc', {
        method: 'POST',
        headers: await headers({ 'Content-Type': 'application/x-www-form-urlencoded' }),
        body: body.toString(),
      }, 10000, fetcher);

      const res = json?.result || {};
      if (type === 'album') {
        return (res.albums || []).map(a => ({
          id: String(a.id),
          name: String(a.name || ''),
          artist: joinArtists(a.artists || [a.artist]),
          count: Number(a.size || 0),
          source: 'netease',
        }));
      }
      if (type === 'playlist') {
        return (res.playlists || []).map(p => ({
          id: String(p.id),
          name: String(p.name || ''),
          artist: String(p.creator?.nickname || ''),
          count: Number(p.trackCount || 0),
          source: 'netease',
        }));
      }
      return (res.songs || []).map(s => ({
        id: String(s.id),
        name: String(s.name || ''),
        artist: joinArtists(s.ar || s.artists),
        album: String(s.al?.name || s.album?.name || ''),
        duration: Math.round((Number(s.dt || s.duration || 0)) / 1000),
        source: 'netease',
        extra: { fee: Number(s.fee || 0) },
      }));
    },

    async resolveUrl({ id }) {
      const cleanId = String(id || '').replace(/\D+/g, '');
      if (!cleanId) return null;
      const { json } = await fetchJson(
        `https://music.163.com/api/song/enhance/player/url?ids=[${cleanId}]&br=320000`,
        { headers: await headers() },
        10000,
        fetcher,
      );
      const item = json?.data?.[0];
      const url = String(item?.url || '').trim().replace(/^http:\/\//i, 'https://');
      // Reject 30-second VIP preview clips when freeTrialInfo is present so /switch can find a full version!
      if (!url || item?.freeTrialInfo) return null;
      return {
        url,
        mime: item?.type === 'flac' ? 'audio/flac' : 'audio/mpeg',
        headers: { Referer: 'https://music.163.com/' },
      };
    },

    async getLyric({ id }) {
      const cleanId = String(id || '').replace(/\D+/g, '');
      if (!cleanId) return '';
      const { json } = await fetchJson(
        `https://music.163.com/api/song/lyric?id=${cleanId}&lv=-1&tv=-1`,
        { headers: await headers() },
        8000,
        fetcher,
      );
      return String(json?.lrc?.lyric || '');
    },

    async albumDetail(id) {
      const cleanId = String(id || '').replace(/\D+/g, '');
      if (!cleanId) return [];
      const { json } = await fetchJson(`https://music.163.com/api/v1/album/${cleanId}`, { headers: await headers() }, 10000, fetcher);
      return (json?.songs || []).map(s => ({
        id: String(s.id),
        name: String(s.name || ''),
        artist: joinArtists(s.ar || s.artists),
        duration: Math.round((Number(s.dt || s.duration || 0)) / 1000),
        source: 'netease',
      }));
    },

    async playlistDetail(id) {
      const cleanId = String(id || '').replace(/\D+/g, '');
      if (!cleanId) return [];
      const { json } = await fetchJson(`https://music.163.com/api/v6/playlist/detail?id=${cleanId}&n=200`, { headers: await headers() }, 10000, fetcher);
      return (json?.playlist?.tracks || []).map(s => ({
        id: String(s.id),
        name: String(s.name || ''),
        artist: joinArtists(s.ar || s.artists),
        duration: Math.round((Number(s.dt || s.duration || 0)) / 1000),
        source: 'netease',
      }));
    },

    async userPlaylists() {
      const rawCookie = await cookies.get('netease');
      if (!rawCookie) {
        const err = new Error('请先填写网易云 Cookie');
        err.status = 401;
        throw err;
      }
      const { json: acc } = await fetchJson('https://music.163.com/api/nuser/account/get', { headers: await headers() }, 10000, fetcher);
      const uid = acc?.account?.id || acc?.profile?.userId;
      if (!uid) {
        const err = new Error('网易云登录已失效，请更新 Cookie');
        err.status = 401;
        throw err;
      }
      const { json } = await fetchJson(`https://music.163.com/api/user/playlist?uid=${uid}&limit=100&offset=0`, { headers: await headers() }, 10000, fetcher);
      return (json?.playlist || []).map(p => ({
        id: String(p.id),
        name: String(p.name || ''),
        artist: String(p.creator?.nickname || ''),
        count: Number(p.trackCount || 0),
        source: 'netease',
      }));
    },

    async recommendPlaylists() {
      const hdrs = await headers();
      const { json } = await fetchJson('https://music.163.com/api/personalized/playlist?limit=18', { headers: hdrs }, 10000, fetcher).catch(() => ({ json: null }));
      const rec = (json?.result || []).map(p => ({
        id: String(p.id),
        name: String(p.name || ''),
        artist: String(p.copywriter || '网易云推荐'),
        count: Number(p.trackCount || 0),
        source: 'netease',
      }));
      if (rec.length) return rec;
      const { json: hot } = await fetchJson('https://music.163.com/api/playlist/list?cat=%E5%85%A8%E9%83%A8&order=hot&limit=18&offset=0', { headers: hdrs }, 10000, fetcher).catch(() => ({ json: null }));
      return (hot?.playlists || []).map(p => ({
        id: String(p.id),
        name: String(p.name || ''),
        artist: String(p.creator?.nickname || ''),
        count: Number(p.trackCount || 0),
        source: 'netease',
      }));
    },

    async playlistCategories() {
      const { json } = await fetchJson('https://music.163.com/api/playlist/catalogue', { headers: await headers() }, 10000, fetcher).catch(() => ({ json: null }));
      const groups = json?.categories || {};
      const subs = Array.isArray(json?.sub) ? json.sub : [];
      if (!subs.length) {
        return [
          { id: '全部', name: '全部', group: '热门' },
          { id: '华语', name: '华语', group: '语种' },
          { id: '欧美', name: '欧美', group: '语种' },
          { id: '日语', name: '日语', group: '语种' },
          { id: '流行', name: '流行', group: '风格' },
          { id: '民谣', name: '民谣', group: '风格' },
          { id: '轻音乐', name: '轻音乐', group: '风格' },
          { id: '古风', name: '古风', group: '风格' },
          { id: 'ACG', name: 'ACG', group: '主题' },
          { id: '夜晚', name: '夜晚', group: '场景' },
          { id: '学习', name: '学习', group: '场景' },
        ];
      }
      const list = [{ id: '全部', name: '全部', group: '热门' }];
      for (const item of subs) {
        const name = String(item?.name || '').trim();
        if (!name || name === '全部') continue;
        list.push({ id: name, name, group: String(groups[item.category] || '分类') });
      }
      return list;
    },

    async categoryPlaylists(categoryId, page = 1, limit = 24) {
      const cat = String(categoryId || '全部').trim() || '全部';
      const safeLimit = Math.max(6, Math.min(50, Number(limit) || 24));
      const offset = Math.max(0, (Math.max(1, Number(page) || 1) - 1) * safeLimit);
      const { json } = await fetchJson(
        `https://music.163.com/api/playlist/list?cat=${encodeURIComponent(cat)}&order=hot&limit=${safeLimit}&offset=${offset}`,
        { headers: await headers() },
        10000,
        fetcher,
      );
      return (json?.playlists || []).map(p => ({
        id: String(p.id),
        name: String(p.name || ''),
        artist: String(p.creator?.nickname || ''),
        count: Number(p.trackCount || 0),
        source: 'netease',
      }));
    },
  };
}

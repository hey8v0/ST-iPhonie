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
      const { json } = await fetchJson('https://music.163.com/api/personalized/playlist?limit=12', { headers: await headers() }, 10000, fetcher);
      return (json?.result || []).map(p => ({
        id: String(p.id),
        name: String(p.name || ''),
        count: Number(p.trackCount || 0),
        source: 'netease',
      }));
    },
  };
}

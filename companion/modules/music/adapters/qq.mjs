// QQ Music adapter: search (song/album/playlist), lyric, album/playlist detail, playable URL, Cookie user playlists.
import { DEFAULT_UA, fetchJson } from '../../../lib/http.mjs';

const QQ_HEADERS = {
  Referer: 'https://y.qq.com/',
  Origin: 'https://y.qq.com',
  'User-Agent': DEFAULT_UA,
};

function joinSingers(list) {
  return (Array.isArray(list) ? list : []).map(s => s?.name).filter(Boolean).join(' / ');
}

export function createQqAdapter({ cookies, fetcher = globalThis.fetch }) {
  async function headers(extra = {}) {
    const cookie = await cookies.get('qq');
    return { ...QQ_HEADERS, ...(cookie ? { Cookie: cookie } : {}), ...extra };
  }

  async function musicu(payload) {
    const { json } = await fetchJson('https://u.y.qq.com/cgi-bin/musicu.fcg', {
      method: 'POST',
      headers: await headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
    }, 10000, fetcher);
    return json;
  }

  return {
    id: 'qq',
    name: 'QQ 音乐',
    supportsQr: [],
    supportsUserPlaylists: true,

    async search(query, type = 'song', limit = 25) {
      const searchType = type === 'album' ? 2 : type === 'playlist' ? 3 : 0;
      const json = await musicu({
        req: {
          module: 'music.search.SearchCgiService',
          method: 'DoSearchForQQMusicDesktop',
          param: {
            query: String(query || '').trim(),
            num_per_page: limit,
            page_num: 1,
            search_type: searchType,
          },
        },
      });
      const body = json?.req?.data?.body || {};
      if (type === 'album') {
        return (body.album?.list || []).map(a => ({
          id: String(a.albumMID || a.albumID || ''),
          name: String(a.albumName || ''),
          artist: String(a.singerName || ''),
          count: Number(a.song_count || 0),
          source: 'qq',
        }));
      }
      if (type === 'playlist') {
        return (body.songlist?.list || []).map(p => ({
          id: String(p.dissid || ''),
          name: String(p.dissname || ''),
          artist: String(p.creator?.name || ''),
          count: Number(p.song_count || 0),
          source: 'qq',
        }));
      }
      return (body.song?.list || []).map(s => ({
        id: String(s.mid || s.id || ''),
        name: String(s.name || s.title || ''),
        artist: joinSingers(s.singer),
        album: String(s.album?.name || ''),
        duration: Number(s.interval || 0),
        source: 'qq',
        extra: { mid: s.mid, mediaMid: s.file?.media_mid || s.mid },
      }));
    },

    async resolveUrl({ id, extra }) {
      const songmid = String(extra?.mid || id || '').trim();
      if (!songmid) return null;
      const cookie = await cookies.get('qq');
      const uin = cookies.getValue(cookie, 'uin') || cookies.getValue(cookie, 'wxuin') || '0';
      const json = await musicu({
        req_0: {
          module: 'vkey.GetVkeyServer',
          method: 'CgiGetVkey',
          param: {
            guid: '10000',
            songmid: [songmid],
            songtype: [0],
            uin: String(uin).replace(/\D+/g, '') || '0',
            loginflag: cookie ? 1 : 0,
            platform: '20',
          },
        },
      });
      const data = json?.req_0?.data;
      const info = data?.midurlinfo?.[0];
      const purl = String(info?.purl || '').trim();
      if (!purl) return null;
      const sip = (data?.sip || []).find(s => /^https?:\/\//.test(s)) || 'https://ws.stream.qqmusic.qq.com/';
      const full = sip.replace(/^http:\/\//i, 'https://').replace(/\/?$/, '/') + purl.replace(/^\/+/, '');
      return {
        url: full,
        mime: 'audio/mp4',
        headers: { Referer: 'https://y.qq.com/' },
      };
    },

    async getLyric({ id, extra }) {
      const songmid = String(extra?.mid || id || '').trim();
      if (!songmid) return '';
      const { json } = await fetchJson(
        `https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=${encodeURIComponent(songmid)}&format=json&nobase64=1`,
        { headers: await headers() },
        8000,
        fetcher,
      );
      return String(json?.lyric || '');
    },

    async albumDetail(id) {
      const { json } = await fetchJson(
        `https://c.y.qq.com/v8/fcg-bin/fcg_v8_album_info_cp.fcg?albummid=${encodeURIComponent(id)}&format=json`,
        { headers: await headers() },
        10000,
        fetcher,
      );
      return (json?.data?.list || []).map(s => ({
        id: String(s.songmid || ''),
        name: String(s.songname || ''),
        artist: joinSingers(s.singer),
        duration: Number(s.interval || 0),
        source: 'qq',
        extra: { mid: s.songmid },
      }));
    },

    async playlistDetail(id) {
      const { json } = await fetchJson(
        `https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?type=1&json=1&utf8=1&onlysong=0&disstid=${encodeURIComponent(id)}&format=json`,
        { headers: await headers() },
        10000,
        fetcher,
      );
      return (json?.cdlist?.[0]?.songlist || []).map(s => ({
        id: String(s.songmid || ''),
        name: String(s.songname || ''),
        artist: joinSingers(s.singer),
        duration: Number(s.interval || 0),
        source: 'qq',
        extra: { mid: s.songmid },
      }));
    },

    async userPlaylists() {
      const cookie = await cookies.get('qq');
      const uin = (cookies.getValue(cookie, 'uin') || cookies.getValue(cookie, 'wxuin') || '').replace(/\D+/g, '');
      if (!cookie || !uin) {
        const err = new Error('请先填写 QQ 音乐 Cookie');
        err.status = 401;
        throw err;
      }
      const { json } = await fetchJson(
        `https://c.y.qq.com/rsc/fcgi-bin/fcg_user_created_diss?hostuin=${uin}&sin=0&size=100&format=json`,
        { headers: await headers() },
        10000,
        fetcher,
      );
      return (json?.data?.disslist || [])
        .filter(d => Number(d.tid) > 0)
        .map(d => ({
          id: String(d.tid),
          name: String(d.diss_name || ''),
          count: Number(d.song_cnt || 0),
          source: 'qq',
        }));
    },

    async recommendPlaylists() {
      return [];
    },
  };
}

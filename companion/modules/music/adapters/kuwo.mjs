// Kuwo Music adapter: search, lyric, and playable URL (strong free catalog & VIP fallback).
import { DEFAULT_UA, fetchJson, fetchWithTimeout } from '../../../lib/http.mjs';

const KUWO_HEADERS = {
  Referer: 'https://www.kuwo.cn/',
  'User-Agent': DEFAULT_UA,
};

export function createKuwoAdapter({ fetcher = globalThis.fetch }) {
  return {
    id: 'kuwo',
    name: '酷我',
    supportsQr: [],
    supportsUserPlaylists: false,

    async search(query, type = 'song', limit = 25) {
      if (type !== 'song') return [];
      const url = `https://search.kuwo.cn/r.s?all=${encodeURIComponent(String(query || '').trim())}&ft=music&rformat=json&encoding=utf8&rn=${limit}&pn=0&vipver=1`;
      const res = await fetchWithTimeout(url, { headers: KUWO_HEADERS }, 10000, fetcher);
      const raw = (await res.text()).replace(/'/g, '"');
      let json;
      try { json = JSON.parse(raw); } catch { return []; }
      return (json?.abslist || []).map(s => {
        const rid = String(s.MUSICRID || '').replace(/^MUSIC_/i, '');
        return {
          id: rid,
          name: String(s.SONGNAME || s.NAME || ''),
          artist: String(s.ARTIST || ''),
          album: String(s.ALBUM || ''),
          duration: Number(s.DURATION || 0),
          source: 'kuwo',
        };
      }).filter(x => x.id && x.name);
    },

    async resolveUrl({ id }) {
      const rid = String(id || '').replace(/\D+/g, '');
      if (!rid) return null;
      const { json } = await fetchJson(
        `https://www.kuwo.cn/api/v1/www/music/playUrl?mid=${rid}&type=music&httpsStatus=1`,
        { headers: KUWO_HEADERS },
        10000,
        fetcher,
      );
      const url = String(json?.data?.url || '').trim();
      if (!url || !/^https?:\/\//i.test(url)) return null;
      return { url, mime: 'audio/mpeg', headers: { Referer: 'https://www.kuwo.cn/' } };
    },

    async getLyric({ id }) {
      const rid = String(id || '').replace(/\D+/g, '');
      if (!rid) return '';
      const { json } = await fetchJson(
        `https://m.kuwo.cn/newh5/singles/songinfoandlrc?musicId=${rid}`,
        { headers: KUWO_HEADERS },
        8000,
        fetcher,
      );
      const lines = json?.data?.lrclist || [];
      return lines
        .map(row => {
          const sec = Number(row.time) || 0;
          const mm = String(Math.floor(sec / 60)).padStart(2, '0');
          const ss = (sec % 60).toFixed(2).padStart(5, '0');
          return `[${mm}:${ss}]${row.lineLyric || ''}`;
        })
        .join('\n');
    },
  };
}

// 5sing original & cover music adapter (popular for Chinese gufeng / anime / vocaloid / covers).
import { DEFAULT_UA, fetchJson } from '../../../lib/http.mjs';

const FIVESING_HEADERS = {
  Referer: 'https://5sing.kugou.com/',
  'User-Agent': DEFAULT_UA,
};

function cleanEm(str) {
  return String(str || '').replace(/<\/?em>/gi, '').trim();
}

export function createFiveSingAdapter({ fetcher = globalThis.fetch }) {
  return {
    id: 'fivesing',
    name: '5sing',
    supportsQr: [],
    supportsUserPlaylists: false,

    async search(query, type = 'song', limit = 20) {
      if (type !== 'song') return [];
      const url = `https://search.5sing.kugou.com/home/json?keyword=${encodeURIComponent(String(query || '').trim())}&sort=1&page=1&filter=0&type=0`;
      const { json } = await fetchJson(url, { headers: FIVESING_HEADERS }, 10000, fetcher);
      return (json?.list || []).slice(0, limit).map(s => ({
        id: `${s.typeEname || 'yc'}_${s.songId}`,
        name: cleanEm(s.songName),
        artist: cleanEm(s.singer),
        album: s.typeName || '5sing',
        duration: 0,
        source: 'fivesing',
        extra: { songId: String(s.songId), songType: String(s.typeEname || 'yc') },
      })).filter(x => x.extra.songId && x.name);
    },

    async resolveUrl({ id, extra }) {
      const parts = String(id || '').split('_');
      const songType = extra?.songType || parts[0] || 'yc';
      const songId = extra?.songId || parts[1] || '';
      if (!songId) return null;
      const { json } = await fetchJson(
        `https://service.5sing.kugou.com/song/getsongurl?songid=${encodeURIComponent(songId)}&songtype=${encodeURIComponent(songType)}`,
        { headers: FIVESING_HEADERS },
        10000,
        fetcher,
      );
      const d = json?.data || {};
      const url = String(d.squrl || d.hqurl || d.lqurl || '').trim().replace(/^http:\/\//i, 'https://');
      if (!url) return null;
      return { url, mime: 'audio/mpeg', headers: { Referer: 'https://5sing.kugou.com/' } };
    },

    async getLyric() {
      return '';
    },
  };
}

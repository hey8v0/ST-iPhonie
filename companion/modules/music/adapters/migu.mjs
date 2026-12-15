// Migu Music adapter: search, lyric, playable URL (great free catalog & fallback for VIP songs).
import { DEFAULT_UA, fetchJson, fetchWithTimeout } from '../../../lib/http.mjs';

const MIGU_HEADERS = {
  Referer: 'https://m.music.migu.cn/',
  'User-Agent': DEFAULT_UA,
  channel: '0146951',
};

export function createMiguAdapter({ fetcher = globalThis.fetch }) {
  return {
    id: 'migu',
    name: '咪咕',
    supportsQr: [],
    supportsUserPlaylists: false,

    async search(query, type = 'song', limit = 25) {
      if (type !== 'song') return [];
      const url = `https://pd.musicapp.migu.cn/MIGUM3.0/v1.0/content/search_all.do?text=${encodeURIComponent(String(query || '').trim())}&pageNo=1&pageSize=${limit}&searchSwitch=%7B%22song%22:1%7D`;
      const { json } = await fetchJson(url, { headers: MIGU_HEADERS }, 10000, fetcher);
      const list = json?.songResultData?.result || [];
      return list.map(s => {
        const format = (s.newRateFormats || s.rateFormats || []).find(f => f.androidUrl || f.url) || {};
        return {
          id: String(s.copyrightId || s.id || ''),
          name: String(s.name || ''),
          artist: (s.singers || []).map(a => a.name).filter(Boolean).join(' / '),
          album: String(s.albums?.[0]?.name || ''),
          duration: Number(s.duration || 0),
          source: 'migu',
          extra: {
            contentId: s.contentId || '',
            copyrightId: s.copyrightId || '',
            lyricUrl: s.lyricUrl || '',
            playUrl: format.androidUrl || format.url || '',
          },
        };
      }).filter(x => x.id && x.name);
    },

    async resolveUrl({ extra }) {
      let url = String(extra?.playUrl || '').trim();
      if (url) {
        url = url.replace(/^ftp:\/\/[^/]+/i, 'https://freetyst.nf.migu.cn').replace(/^http:\/\//i, 'https://');
        return { url, mime: 'audio/mpeg', headers: { Referer: 'https://m.music.migu.cn/' } };
      }
      if (!extra?.contentId || !extra?.copyrightId) return null;
      const { json } = await fetchJson(
        `https://app.c.nf.migu.cn/MIGUM2.0/strategy/listen-url/v2.4?copyrightId=${encodeURIComponent(extra.copyrightId)}&contentId=${encodeURIComponent(extra.contentId)}&resourceType=2&toneFlag=HQ`,
        { headers: MIGU_HEADERS },
        10000,
        fetcher,
      );
      const resolved = String(json?.data?.url || '').trim().replace(/^http:\/\//i, 'https://');
      if (!resolved) return null;
      return { url: resolved, mime: 'audio/mpeg', headers: { Referer: 'https://m.music.migu.cn/' } };
    },

    async getLyric({ extra }) {
      const lrcUrl = String(extra?.lyricUrl || '').trim().replace(/^http:\/\//i, 'https://');
      if (!lrcUrl) return '';
      const res = await fetchWithTimeout(lrcUrl, { headers: MIGU_HEADERS }, 8000, fetcher);
      return res.ok ? await res.text() : '';
    },
  };
}

// Jamendo open royalty-free / indie / ambient music adapter (great for BGM & reliable open audio).
import { DEFAULT_UA, fetchJson } from '../../../lib/http.mjs';

const JAMENDO_CLIENT_ID = '56d30c95'; // public Jamendo catalog client id

export function createJamendoAdapter({ fetcher = globalThis.fetch }) {
  return {
    id: 'jamendo',
    name: 'Jamendo',
    supportsQr: [],
    supportsUserPlaylists: false,

    async search(query, type = 'song', limit = 20) {
      if (type !== 'song') return [];
      const url = `https://api.jamendo.com/v3.0/tracks/?client_id=${JAMENDO_CLIENT_ID}&format=json&limit=${limit}&namesearch=${encodeURIComponent(String(query || '').trim())}&audioformat=mp32`;
      const { json } = await fetchJson(url, { headers: { 'User-Agent': DEFAULT_UA } }, 10000, fetcher);
      return (json?.results || []).map(t => ({
        id: String(t.id || ''),
        name: String(t.name || ''),
        artist: String(t.artist_name || ''),
        album: String(t.album_name || ''),
        duration: Number(t.duration || 0),
        source: 'jamendo',
        extra: { audio: t.audio || '' },
      })).filter(x => x.id && x.name);
    },

    async resolveUrl({ id, extra }) {
      if (extra?.audio && /^https?:\/\//i.test(extra.audio)) {
        return { url: extra.audio, mime: 'audio/mpeg', headers: {} };
      }
      const url = `https://api.jamendo.com/v3.0/tracks/?client_id=${JAMENDO_CLIENT_ID}&format=json&id=${encodeURIComponent(id)}&audioformat=mp32`;
      const { json } = await fetchJson(url, { headers: { 'User-Agent': DEFAULT_UA } }, 10000, fetcher);
      const audio = String(json?.results?.[0]?.audio || '').trim();
      return audio ? { url: audio, mime: 'audio/mpeg', headers: {} } : null;
    },

    async getLyric() {
      return '';
    },
  };
}

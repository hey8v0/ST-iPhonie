// Bilibili music adapter: searches Bilibili videos as audio tracks, streams pure DASH .m4a audio,
// and exposes logged-in user's Bilibili favorite folders as playlists!

export function createBilibiliMusicAdapter({ getBili }) {
  const bili = () => getBili?.();

  return {
    id: 'bilibili',
    name: 'B 站',
    supportsQr: ['bilibili'],
    supportsUserPlaylists: true,

    async search(query, type = 'song', limit = 20) {
      if (type !== 'song') return [];
      const api = bili();
      if (!api) return [];
      const res = await api.searchVideos(query, { page: 1 });
      return (res.items || []).slice(0, limit).map(v => ({
        id: v.bvid || String(v.aid),
        name: v.title,
        artist: v.author || 'B站UP主',
        album: '哔哩哔哩',
        duration: Number(v.duration) || 0,
        source: 'bilibili',
        cover: v.cover,
        extra: { bvid: v.bvid, aid: v.aid, cid: v.cid || 0 },
      }));
    },

    async resolveUrl({ id, extra }) {
      const api = bili();
      if (!api) return null;
      const bvid = extra?.bvid || (/^BV/i.test(String(id)) ? String(id) : '');
      const aid = extra?.aid || (/^\d+$/.test(String(id)) ? Number(id) : 0);
      const cid = Number(extra?.cid) || 0;
      const media = await api.resolvePlayMedia({ bvid, aid, cid, mode: 'audio' });
      return {
        url: media.url,
        mime: media.mime || 'audio/mp4',
        headers: { Referer: 'https://www.bilibili.com/', Origin: 'https://www.bilibili.com' },
      };
    },

    async getLyric() {
      return '';
    },

    async userPlaylists() {
      const api = bili();
      if (!api) return [];
      const { folders } = await api.getFavoriteFolders();
      return (folders || []).map(f => ({
        id: String(f.id),
        name: f.title,
        count: f.count,
        source: 'bilibili',
      }));
    },

    async playlistDetail(id) {
      const api = bili();
      if (!api) return [];
      const res = await api.getFavoriteVideos(id, { page: 1, pageSize: 20 });
      return (res.items || []).map(v => ({
        id: v.bvid || String(v.aid),
        name: v.title,
        artist: v.author || 'B站UP主',
        duration: Number(v.duration) || 0,
        source: 'bilibili',
        extra: { bvid: v.bvid, aid: v.aid, cid: v.cid || 0 },
      }));
    },

    async recommendPlaylists() {
      return [];
    },
  };
}

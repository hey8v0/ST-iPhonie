// 音乐音源搜索、播放地址解析与 Go Music 后端交互 in the backend (core/backend.js).
// Methods of TTSBackend kept in a dedicated module (installMusicSearch puts them on its prototype).
import { noTavernProxy } from './proxy-url.js';
import { companionBase, isSameOriginCompanion } from './companion.js';
import {
    isGoMusic, goUrl, goData, goErrorDetail, goItem, goSearchList, goSongs, goGroups,
    goCategories, goQrSession, goQrState, goLogins, goSongParams, readGoId,
    GO_PLATFORMS, GO_LOGINS, GO_LIMITS,
} from './go-music.js';
import {
    MUSIC_LIMITS, normalizeMusic, normalizeSource, validateSource, readSearch, readGroups,
    paged, PAGE_WAYS, withPages, readLink, missingLink, trialOnly, asChina, playable,
    onTavern, isAudio, fill as fillSource, pick as pickPath, GROUP_KINDS,
} from './music.js';

const clone = value => structuredClone(value);
/** musicFetch's answer when a 取歌地址 gave the song itself. */
const AUDIO = Symbol('audio');
function companionHeadersForUrl(backend, url) {
    const cfg = backend.settings?.companion;
    if (!cfg || isSameOriginCompanion(cfg) || !backend.companionToken) return null;
    try {
        const targetOrigin = new URL(url).origin;
        const compOrigin = new URL(companionBase(cfg)).origin;
        if (targetOrigin === compOrigin) return backend.companionHeaders(cfg);
    } catch { /* not an absolute URL matching standalone companion */ }
    return null;
}

const mediaTicketCache = new WeakMap();
async function companionStreamAuthParams(backend, targetUrl) {
    const cfg = backend.settings?.companion;
    if (!cfg || isSameOriginCompanion(cfg) || !backend.companionToken) return null;
    let targetOrigin = '', compOrigin = '';
    try {
        targetOrigin = new URL(targetUrl).origin;
        compOrigin = new URL(companionBase(cfg)).origin;
    } catch { return null; }
    if (!targetOrigin || targetOrigin !== compOrigin) return null;
    const key = `${compOrigin}|/music/api/v1/music/stream`;
    let map = mediaTicketCache.get(backend);
    if (!map) { map = new Map(); mediaTicketCache.set(backend, map); }
    const hit = map.get(key);
    if (hit && hit.exp > Date.now() + 30_000) return { ticket: hit.ticket };
    if (typeof backend.companionRequest === 'function') {
        try {
            const res = await backend.companionRequest('/proxy/ticket', {
                method: 'POST',
                body: { path: '/music/api/v1/music/stream' },
                timeoutMs: 4000,
            });
            if (typeof res?.ticket === 'string' && res.ticket) {
                map.set(key, { ticket: res.ticket, exp: Date.now() + Math.min(Number(res.expiresIn) || 240_000, 270_000) });
                return { ticket: res.ticket };
            }
        } catch { /* fallback to first-party stream query token below */ }
    }
    return { token: backend.companionToken };
}
function appendStreamAuth(url, auth) {
    if (!auth) return url;
    try {
        const u = new URL(url);
        if (auth.ticket) u.searchParams.set('ticket', auth.ticket);
        else if (auth.token) u.searchParams.set('token', auth.token);
        return u.href;
    } catch {
        const sep = url.includes('?') ? '&' : '?';
        if (auth.ticket) return `${url}${sep}ticket=${encodeURIComponent(auth.ticket)}`;
        if (auth.token) return `${url}${sep}token=${encodeURIComponent(auth.token)}`;
        return url;
    }
}

class MusicSearchMethods {
    /** Music options: {bgm, rule, volume, duck, share, sources}. Sources are checked before they are kept. */
    saveMusic(patch) {
        const next = this.getState(), allowed = ['bgm', 'bgmTagMode', 'rule', 'volume', 'duck', 'share', 'sources', 'mode', 'taste', 'writing', 'sing'];
        const merged = { ...next.music, ...Object.fromEntries(Object.entries(patch || {}).filter(([key]) => allowed.includes(key))) };
        if (patch?.sing) merged.sing = { ...next.music.sing, ...patch.sing };
        if (Array.isArray(patch?.sources)) { if (patch.sources.length > MUSIC_LIMITS.sources) throw Error(`最多 ${MUSIC_LIMITS.sources} 个音源`); merged.sources = patch.sources.map((s, i) => validateSource(normalizeSource(s, i))); }
        next.music = normalizeMusic(merged);
        const saved = this.save(next).music;
        this.emit('music', { settings: true });
        return saved;
    }
    /** A web address read from the page, else (it does not allow pages to read it) through the tavern's own proxy. */
    async musicFetch(url, as = 'json') {
        const failure = async (response, raw) => {
            let detail = '';
            if (as === 'go-json') {
                try { detail = goErrorDetail(JSON.parse(raw ?? await response.text())); } catch { /* may be an HTML error page */ }
            }
            return Object.assign(Error([`HTTP ${response.status}`, detail].filter(Boolean).join(' · ')), { status: response.status });
        };
        const read = async response => {
            if (!response.ok) throw await failure(response);
            // Asked for a link and given the song itself: no need to download it here.
            if (as === 'link' && isAudio(response.headers?.get?.('content-type'))) { response.body?.cancel?.().catch?.(() => {}); return AUDIO; }
            const raw = await response.text();
            if (as === 'text') return raw;
            if (as === 'link' && /^https?:\/\/\S+$/i.test(raw.trim())) return raw.trim();
            try { return JSON.parse(raw); } catch { throw Error('音源返回的不是有效 JSON 或歌曲链接，请检查音源地址'); }
        };
        // A server plugin on the tavern itself: with the tavern's login and checks; there is no proxy to try then.
        if (onTavern(url)) {
            let response;
            try { response = await this.musicTransport(url, { credentials: 'same-origin', headers: this.tavernHeaders() }); } catch { throw Error('连不上酒馆里的这个地址'); }
            if (response.status === 404) throw Error('酒馆里没有这个地址：服务端插件装好了吗？（config.yaml 里 enableServerPlugins 要是 true，装完要完全重启酒馆）');
            return read(response).catch(error => { throw Error(`酒馆里的音源回答 ${error.message}`); });
        }
        let direct;
        const compHeaders = companionHeadersForUrl(this, url);
        try { direct = await this.musicTransport(url, { credentials: 'omit', ...(compHeaders ? { headers: compHeaders } : {}) }); }
        catch {
            const proxied = await this.musicTransport('/proxy/' + encodeURIComponent(url), { credentials: 'same-origin' }).catch(() => null);
            if (!proxied) throw Error('连不上这个音源：网址不对，或者它不让网页直接读取，酒馆代理也连不上');
            if (noTavernProxy(await proxied.clone().text().catch(() => ''))) throw Error('连不上这个音源：它不让网页直接读取，这个酒馆没有转发功能（TauriTavern 这类 App 酒馆现在没有）');
            if (!proxied.ok) {
                const said = await proxied.text().catch(() => '');
                if (/CORS proxy is disabled/i.test(said)) throw Error('这个音源不让网页直接读取：可以在酒馆的 config.yaml 里把 enableCorsProxy 改成 true 再重启酒馆');
                if (as === 'go-json') throw await failure(proxied, said);
                throw Error(`音源回答 HTTP ${proxied.status}`);
            }
            return read(proxied);
        }
        return read(direct);
    }
    musicSource(id) {
        // A draft can be tried without changing saved sources or notifying other views.
        if (id && typeof id === 'object') return validateSource(normalizeSource(clone(id)));
        const s = this.settings.music.sources.find(x => x.id === id);
        if (!s) throw Error('这个音源已经不在了');
        return clone(s);
    }
    /**
     * Searches the enabled sources (or one) for songs ({songs: [{source, sourceName, id, title, artist}]}) or, with
     * kind 'album' / 'artist', albums or artists ({groups: [{source, sourceName, kind, id, name, artist, count}]}) — on
     * the sources that say how. page 0, 1, …: more is true when a source gave a full page. seen: 'source|id' of what
     * was found already. An address with no {{offset}} / {{page}} in it may still give pages: after its first page the
     * usual ways of asking for one are tried in turn (as groupSongs does), and the first that gives results not had yet
     * is kept for that source and that kind of search; none does: the source is named in unpaged.
     */
    async searchMusic(query, sourceId = '', { kind = 'song', page = 0, seen } = {}) {
        this.assertOpen();
        const words = String(query || '').trim().slice(0, 100);
        if (!words) throw Error(kind === 'album' ? '写一下专辑名' : kind === 'artist' ? '写一下歌手名' : '写一下想听的歌');
        const all = sourceId && typeof sourceId === 'object' ? [this.musicSource(sourceId)] : clone(this.settings.music.sources.filter(s => sourceId ? s.id === sourceId : s.enabled));
        if (!all.length) throw Error('还没有能用的音源：先在「音乐 → 设置 → 音源」里添加一个');
        const key = GROUP_KINDS[kind] ? kind + 'Search' : 'search', sources = all.filter(s => isGoMusic(s) ? kind !== 'artist' && !!s.base : s[key]);
        if (!sources.length) throw Error(`音源都不能搜${GROUP_KINDS[kind]}：在音源设置的「搜专辑、歌手和歌单」里填地址（自己搭的网易云后端会自动填好）`);
        const songs = [], groups = [], errors = [], unpaged = [], at = { query: words, offset: page * 30, page: page + 1, limit: 30 };
        const had = new Set((Array.isArray(seen) ? seen : []).map(String));
        let more = false;
        await Promise.all(sources.map(async s => {
            try {
                // Go Music: one answer from all its platforms, taken in turns so the first ones are not all from one.
                if (isGoMusic(s)) {
                    if (page > 0) return;
                    const data = goData(await this.musicFetch(goUrl(s.base, 'music/search', { q: words, type: kind, sources: s.platforms }), 'go-json'));
                    if (key === 'search') {
                        const byPlatform = new Map();
                        for (const song of goSongs(s, goSearchList(data, 'songs'))) byPlatform.set(song.platform, [...(byPlatform.get(song.platform) || []), song]);
                        const lanes = [...byPlatform.values()];
                        for (let i = 0; lanes.some(l => l.length > i) && songs.length < 150; i++) for (const lane of lanes) if (lane[i]) songs.push(lane[i]);
                    }
                    else groups.push(...goGroups(s, goSearchList(data, kind === 'album' ? 'albums' : 'playlists'), kind));
                    return;
                }
                const read = json => (key === 'search' ? readSearch(s, json) : readGroups(s, json, kind)).map(x => ({ ...x, sourceName: s.name }));
                let found = null;
                if (paged(s[key]) || page === 0) found = read(await this.musicFetch(fillSource(s[key], at)));
                else {
                    const wayKey = s.id + '|' + key + '|' + s[key], known = (this.pageWays ||= new Map()).get(wayKey);
                    for (const way of known ? [known] : PAGE_WAYS) {
                        const got = await this.musicFetch(fillSource(withPages(s[key], way), at)).then(read).catch(() => null);
                        const fresh = (got || []).filter(x => !had.has(x.source + '|' + x.id));
                        if (fresh.length) { this.pageWays.set(wayKey, way); found = fresh; break; }
                    }
                    if (!found && !known) unpaged.push(s.name);
                    found ||= [];
                }
                (key === 'search' ? songs : groups).push(...found);
                if (found.length >= 20) more = true;
            }
            catch (error) { errors.push({ source: s.name, message: error.message }); }
        }));
        return key === 'search' ? { songs, errors, more, unpaged } : { groups, errors, more, unpaged };
    }
    /**
     * The songs of an album, an artist or a playlist a search found: {songs, more} — page 0, 1, … of `limit` songs (at
     * most MUSIC_LIMITS.bulk, for sources whose address says how many); offset: where the page starts, when the pages
     * before were of another size; seen: the ids had already (for an address that does not say how its pages go).
     *
     * An address with no {{offset}} / {{page}} in it may still give pages: after its first page the usual ways of
     * asking for one are tried in turn, and the first that gives songs not had yet is kept for that source while the
     * tavern page is open (for that address: an address changed is tried again). None does: {songs: [], more: false,
     * unpaged: true} — the first page is all there is.
     */
    async groupSongs(sourceId, kind, id, page = 0, { limit = 50, offset, seen } = {}) {
        this.assertOpen();
        const s = this.musicSource(sourceId);
        if (isGoMusic(s)) {
            const g = readGoId(id);
            if (!g || !['album', 'playlist'].includes(kind)) throw Error(`这个音源不能取${GROUP_KINDS[kind] || '专辑'}里的歌`);
            if (page > 0) return { songs: [], more: false };
            const data = goData(await this.musicFetch(goUrl(s.base, kind === 'album' ? 'album/detail' : 'playlist/detail', { source: g.platform, id: g.id }), 'go-json'));
            return { songs: goSongs(s, (Array.isArray(data) ? data : []).map(x => ({ ...x, source: x?.source || g.platform })), GO_LIMITS.songs), more: false };
        }
        const template = GROUP_KINDS[kind] ? s[kind + 'Songs'] : '';
        if (!template) throw Error(`这个音源不能取${GROUP_KINDS[kind] || '专辑'}里的歌`);
        const size = Math.max(1, Math.min(MUSIC_LIMITS.bulk, Math.floor(limit) || 50));
        const get = async address => readSearch(s, await this.musicFetch(fillSource(address, { id, offset: offset ?? page * size, page: page + 1, limit: size })), s[kind + 'SongsPath'], size).map(x => ({ ...x, sourceName: s.name }));
        if (paged(template) || page === 0) {
            const songs = await get(template);
            return { songs, more: songs.length >= Math.min(20, size) };
        }
        const had = new Set((Array.isArray(seen) ? seen : []).map(String)), key = sourceId + '|' + kind + '|' + template, known = (this.pageWays ||= new Map()).get(key);
        for (const way of known ? [known] : PAGE_WAYS) {
            const songs = await get(withPages(template, way)).catch(() => null), fresh = (songs || []).filter(x => !had.has(String(x.id)));
            if (fresh.length) { this.pageWays.set(key, way); return { songs: fresh, more: songs.length >= Math.min(20, size) }; }
        }
        return { songs: [], more: false, unpaged: !known };
    }
    /** A playable link for a song of a source. */
    async musicLink(sourceId, songId, hint = {}) {
        this.assertOpen();
        const s = this.musicSource(sourceId);
        if (isGoMusic(s)) return this.goMusicLink(s, songId, hint);
        const address = fillSource(s.url, { id: songId, title: hint.title, artist: hint.artist });
        // The address itself is the song: played as it is (the tavern's own address stays as it is, the page's origin).
        const own = () => onTavern(address) ? address : playable(address, globalThis.location?.protocol);
        if (s.direct) return own();
        let answer = await this.musicFetch(address, 'link');
        if (answer === AUDIO) return own();
        let link = readLink(s, answer);
        // No link from a NeteaseCloudMusicApi-style backend: asked once more as a Chinese IP (core/music.js asChina).
        const again = !link && asChina(address);
        if (again) { const second = await this.musicFetch(again, 'link').catch(() => null); if (second === AUDIO) return playable(again, globalThis.location?.protocol); if (second) { const found = readLink(s, second); if (found) { link = found; answer = second; } } }
        if (!link) throw Error(`「${s.name}」没有给出播放链接：${missingLink(s, answer)}`);
        const out = playable(link, globalThis.location?.protocol);
        // Only the 30-second preview: kept, so the player can say why the song stops (core/music.js trialOnly).
        if (trialOnly(answer)) { this.trialLinks ??= new Set(); this.trialLinks.add(out); if (this.trialLinks.size > 50) this.trialLinks.delete(this.trialLinks.values().next().value); }
        return out;
    }
    /** What to say when a link from musicLink plays (a Go Music song found on another platform), or ''. */
    musicNote(link) { return this.musicNotes?.get(link) || ''; }
    /** Whether a link from musicLink is only a 30-second preview (a 会员 song, the source not logged in). */
    musicTrial(link) { return !!this.trialLinks?.has(link); }
    async musicLyric(sourceId, songId, hint = {}) {
        const s = this.musicSource(sourceId);
        if (isGoMusic(s)) {
            const song = readGoId(songId);
            if (!song) return '';
            try { const data = goData(await this.musicFetch(goUrl(s.base, 'music/lyric', { id: song.id, source: song.platform }))); return typeof data?.lyric === 'string' ? data.lyric.slice(0, 60000) : ''; } catch { return ''; }
        }
        if (!s.lyric) return '';
        try { const value = pickPath(await this.musicFetch(fillSource(s.lyric, { id: songId, title: hint.title, artist: hint.artist })), s.lyricPath); return typeof value === 'string' ? value.slice(0, 60000) : ''; } catch { return ''; }
    }
    // ---------- Go Music (core/go-music.js) ----------
    /** A Go Music source: saved (by id) or a draft being set up. */
    goSource(id) {
        const s = this.musicSource(id);
        if (!isGoMusic(s)) throw Error('这不是 Go Music 音源');
        return s;
    }
    /**
     * Requests that send or answer with Cookies (the logins, 扫码): straight to the backend, else through the tavern's
     * own proxy, and never into the request log — the backend names Cookies by platform, so the log would not hide them.
     */
    async goPrivate(url, init = {}) {
        let response = null;
        if (onTavern(url)) {
            try { response = await this.assetFetch(url, { ...init, credentials: 'same-origin', headers: { ...this.tavernHeaders(), ...init.headers } }); }
            catch { response = null; }
            if (!response) throw Error('连不上酒馆伴侣音乐接口：请确认服务端伴侣插件已启动');
        } else {
            const compHeaders = companionHeadersForUrl(this, url);
            const directHeaders = compHeaders ? { ...compHeaders, ...init.headers } : init.headers;
            try { response = await this.assetFetch(url, { ...init, credentials: 'omit', ...(directHeaders ? { headers: directHeaders } : {}) }); }
            catch { response = await this.assetFetch('/proxy/' + encodeURIComponent(url), { ...init, credentials: 'same-origin', headers: { ...this.tavernHeaders(), ...init.headers } }).catch(() => null); }
            if (!response) throw Error('连不上 Go Music：地址不对，或者后端没有开着');
        }
        let json = null;
        try { json = await response.json(); } catch { /* not JSON */ }
        if (!response.ok) throw Error(`音源后端回答：${String(json?.msg || json?.error || 'HTTP ' + response.status).slice(0, 200)}`);
        return json;
    }
    /** Which platforms the backend holds a login for: {qq: true, …} (the Cookies stay with the backend). */
    async goMusicQrSources(sourceId) {
        this.assertOpen();
        const data = goData(await this.goPrivate(goUrl(this.goSource(sourceId).base, 'system/qr_login/sources')));
        if (!Array.isArray(data)) throw Error('音源没有返回扫码方式');
        return data.map(row => typeof row === 'string' ? row : row?.source).filter(key => typeof key === 'string');
    }
    async goMusicLogins(sourceId) {
        this.assertOpen();
        return goLogins(await this.goPrivate(goUrl(this.goSource(sourceId).base, 'system/cookies')));
    }
    /** A Cookie the user pasted, sent on to the backend (empty: logged out there); the phone keeps nothing of it. */
    async goMusicSetCookie(sourceId, platform, cookie) {
        this.assertOpen();
        const s = this.goSource(sourceId);
        if (!GO_LOGINS.some(l => l.id === platform)) throw Error('这个平台不能登录');
        const value = String(cookie ?? '').replace(/^\s*cookie\s*:\s*/i, '').trim().slice(0, 20000);
        await this.goPrivate(goUrl(s.base, 'system/cookies'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [platform]: value }) });
        this.emit('music', { logins: true });
        return this.goMusicLogins(sourceId);
    }
    /** 扫码登录 started: {key, url (to draw), image (the platform's own picture, when it gives one), expiresAt}. */
    async goMusicQr(sourceId, way) {
        this.assertOpen();
        const s = this.goSource(sourceId);
        const supported = way === 'soda' ? (await this.goMusicQrSources(sourceId).catch(() => [])).includes(way) : GO_LOGINS.some(l => l.qr.includes(way));
        if (!supported) throw Error('这个平台不能扫码登录');
        return goQrSession(goData(await this.goPrivate(goUrl(s.base, `system/qr_login/${way}`), { method: 'POST' })));
    }
    /** Where a 扫码登录 is ({status, message}); on success the backend has kept the login itself. */
    async goMusicQrCheck(sourceId, way, key) {
        this.assertOpen();
        const s = this.goSource(sourceId), state = goQrState(goData(await this.goPrivate(goUrl(s.base, `system/qr_login/${way}`, { key }))));
        if (state.status === 'success') this.emit('music', { logins: true });
        return state;
    }
    /** The logged-in account's own playlists on a platform (我喜欢, made, kept), as groups to open or take in. */
    async goMusicAccountLists(sourceId, platform) {
        this.assertOpen();
        const s = this.goSource(sourceId);
        let json;
        try { json = await this.musicFetch(goUrl(s.base, 'playlist/user', { source: platform, page: 1, limit: 100 })); }
        catch (error) { if (/\b401\b/.test(error.message)) throw Error(`${GO_PLATFORMS[platform] || platform}还没登录：先登录再来读`); throw error; }
        return goGroups(s, goData(json)?.playlists, 'playlist');
    }
    /** 发现: the backend's 推荐歌单 (what 'recommend'), its 歌单分类 ('categories') or a category's playlists ('category'). */
    async goMusicDiscover(sourceId, { what = 'recommend', platform = '', category = '', page = 1 } = {}) {
        this.assertOpen();
        const s = this.goSource(sourceId);
        if (what === 'categories') return goCategories(goData(await this.musicFetch(goUrl(s.base, 'playlist/categories', { sources: s.platforms }))));
        if (what === 'category') return goGroups(s, goData(await this.musicFetch(goUrl(s.base, 'playlist/category', { source: platform, category_id: category, page: Math.max(1, Math.floor(page) || 1), limit: 30 })))?.playlists, 'playlist');
        const recommended = goData(await this.musicFetch(goUrl(s.base, 'playlist/recommend', { sources: s.platforms })));
        return goGroups(s, Array.isArray(recommended) ? recommended : recommended?.playlists, 'playlist');
    }
    /**
     * Resolve the original link before playing through /stream, which handles the platform's referer.
     * If the original lookup fails, /switch looks for the same song.
     */
    async goMusicLink(s, songId, hint = {}) {
        const song = readGoId(songId), here = globalThis.location?.protocol;
        if (!song) throw Error('这首歌的信息不全：重新搜一次再放');
        const params = goSongParams(song, hint), platform = GO_PLATFORMS[song.platform] || song.platform;
        let reason = '没有返回播放链接';
        try {
            const data = goData(await this.musicFetch(goUrl(s.base, 'music/url', params), 'go-json'));
            if (typeof data?.url === 'string' && /^https?:\/\/\S+$/i.test(data.url.trim())) {
                const rawStream = playable(goUrl(s.base, 'music/stream', params), here);
                const auth = await companionStreamAuthParams(this, rawStream);
                return appendStreamAuth(rawStream, auth);
            }
        } catch (error) { reason = error.message; }
        let fallback = '别的平台也没找到能播放的版本';
        if (String(params.name).trim()) {
            try {
                const other = goData(await this.musicFetch(goUrl(s.base, 'music/switch', { name: params.name, artist: params.artist, source: song.platform, duration: params.duration }), 'go-json'));
                if (goItem(other)) {
                    const match = goSongParams({ ...other, platform: other.source }, { title: other.name || params.name, artist: other.artist || params.artist });
                    const rawStream = playable(goUrl(s.base, 'music/stream', match), here);
                    const auth = await companionStreamAuthParams(this, rawStream);
                    const out = appendStreamAuth(rawStream, auth);
                    (this.musicNotes ??= new Map()).set(out, `「${params.name}」在${platform}放不了，换成了${GO_PLATFORMS[other.source] || other.source}的`);
                    if (this.musicNotes.size > 50) this.musicNotes.delete(this.musicNotes.keys().next().value);
                    return out;
                }
            } catch (error) {
                if (error.status !== 404 || !/no (?:playable )?match$/i.test(error.message)) fallback = `换源失败（${error.message}）`;
            }
        } else {
            fallback = '缺少歌名，无法换源';
        }
        throw Error(`Go Music 未能获取${platform}的播放链接（${reason}）。${fallback}`);
    }
}

export function installMusicSearch(Backend) {
    for (const key of Object.getOwnPropertyNames(MusicSearchMethods.prototype)) {
        if (key === 'constructor') continue;
        Object.defineProperty(Backend.prototype, key, Object.getOwnPropertyDescriptor(MusicSearchMethods.prototype, key));
    }
}

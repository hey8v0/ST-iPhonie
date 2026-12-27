// 本地歌单与正文点歌记录 in the backend (core/backend.js): heard tracks, local song files, playlists,
// lyrics matching, and song lookup. Methods of TTSBackend kept in a module of their own
// (installMusicLibrary puts them on its prototype, matching backend-wardrobe.js and backend-sounds.js).
import { ownBlob } from './compat.js';
import { MUSIC_LIMITS, songKey, songRow, sameFile, lyricOwner, bestMatch, matchScore } from './music.js';

const listGone = error => { throw error?.code === 'MISSING' ? Error('这个歌单已经删掉了') : error; };

class MusicLibraryMethods {
    /** 正文点的歌: the songs the story picked, newest first, each once (the oldest go past MUSIC_LIMITS.heard). */
    async listHeard() { this.assertOpen(); return this.music.list('heard'); }
    /** Keeps a song the story picked (again: it moves to the top; once found on a source, where it was found). */
    async heard(song) {
        this.assertOpen();
        const title = String(song?.title || '').trim().slice(0, 200);
        if (!title) return null;
        // (later than the last one even within the same millisecond, so the newest is always on top)
        this.heardAt = Math.max(Date.now(), (this.heardAt || 0) + 1);
        const row = { id: 'heard:' + songKey(song), kind: 'heard', at: this.heardAt, title, artist: String(song.artist || '').trim().slice(0, 200) };
        const old = await this.music.get(row.id).catch(() => null);
        if (song.source && song.songId) Object.assign(row, { source: String(song.source).slice(0, 60), songId: String(song.songId).slice(0, 2000) });
        else if (old?.source && old.songId) Object.assign(row, { source: old.source, songId: old.songId });
        // its lyrics, once they were fetched (keepLyric), stay with it
        const lyric = song.lyric || old?.lyric;
        if (lyric) row.lyric = String(lyric).slice(0, 60000);
        await this.music.put([row], { keep: MUSIC_LIMITS.heard });
        this.emit('music', { heard: true });
        return row;
    }
    /** Lyrics fetched while a song played, kept with it: in 正文点的歌, and in the 歌单 where it is there without any. The
     *  next time it plays they show at once, even when its source cannot be reached. song: the track ({rowId or id,
     *  title, artist}); true when kept anywhere. */
    async keepLyric(song, text) {
        this.assertOpen();
        const lyric = String(text || '').slice(0, 60000);
        if (!lyric.trim() || !song?.title) return false;
        const ids = [...new Set([song.rowId, song.id, 'heard:' + songKey(song)].filter(id => typeof id === 'string' && /^(?:heard|song):/.test(id)))];
        let kept = false;
        for (const id of ids) {
            const row = await this.music.get(id).catch(() => null);
            if (!row || row.lyric || !['heard', 'song'].includes(row.kind)) continue;
            await this.music.change(id, r => { if (!r.lyric) r.lyric = lyric; }).catch(() => null);
            kept = true;
        }
        return kept;
    }
    async forgetHeard(ids) { for (const id of ids) await this.music.remove(id); this.noteGone('music', ids); this.emit('music', { heard: true }); return true; }
    async clearHeard() { await this.dropping('music', () => this.partRows('music'), () => this.music.clear('heard')); this.emit('music', { heard: true }); return true; }
    /** The 歌单 (全部): songs without their files. */
    async listSongs() { this.assertOpen(); return (await this.music.list('song')).map(({ blob, ...row }) => row); }
    async songBlob(id) { const row = await this.music.get(id); return row?.blob || null; }
    /** Adds files ({title, artist, blob}) or source songs ({title, artist, source, songId}) to the 歌单. */
    async addSongs(list) { return (await this.storeSongs(list)).added; }
    /** Adds songs to the 歌单 and puts them into one the user made: {added: the songs new to the 歌单, kept: how many
     *  went into that one (those in it already stay where they are)}. */
    async addSongsTo(playlistId, list) {
        const { added, ids } = await this.storeSongs(list);
        const { kept } = await this.addToPlaylist(playlistId, ids);
        return { added, kept };
    }
    /**
     * Songs from files picked many at a time ({title, artist, lyric?, blob, file}): a file that cannot be kept is skipped
     * and said why, one the 歌单 has already (the same file, core/music.js sameFile) is not kept twice — it only gets the
     * lyrics that came with it. at: the time of the first; each after it a millisecond older, so what was picked stays in
     * its order with the newest on top. {added, ids (each song's own, new or the one here already), same: the names
     * here already, skipped: [{name, why}], lyrics: how many of those here already got lyrics}.
     */
    async addSongFiles(list, { at = Date.now() } = {}) { return this.storeSongs(list, { picked: true, at }); }
    /** .lrc files picked without their songs ([{file, lyric}]): each given to the 本机的歌 of the same name (core/music.js
     *  lyricOwner). {given: how many songs got lyrics, missed: the files no song is for}. */
    async addLyrics(list) {
        this.assertOpen();
        const songs = (await this.listSongs()).filter(s => s.origin === 'file'), missed = [];
        let given = 0;
        for (const { file, lyric } of list) {
            const song = lyric && lyricOwner(String(file), songs);
            if (!song) { missed.push(String(file)); continue; }
            await this.music.change(song.id, row => { row.lyric = String(lyric).slice(0, 60000); row.updatedAt = Date.now(); });
            given++;
        }
        if (given) this.emit('music', { library: true });
        return { given, missed };
    }
    /** Keeps songs in the 歌单: {added: the new ones, ids: each song's own (new, or the one the 歌单 had already)}.
     *  picked: files picked many at a time (addSongFiles): one that cannot be kept is skipped, not the end of it all. */
    async storeSongs(list, { picked = false, at = 0 } = {}) {
        this.assertOpen();
        const now = Date.now(), have = await this.listSongs(), ids = [], same = [], skipped = [], lyrics = [];
        // a source's songs already here (or earlier in this list), by where they are; the files, when picked
        const known = new Map(have.filter(h => h.origin === 'source').map(h => [h.source + '\n' + h.songId, h]));
        const files = picked ? have.filter(h => h.origin === 'file') : [];
        const rows = list.map((value, i) => {
            const name = String(value?.file || value?.title || '').slice(0, 200);
            let row;
            const bad = why => { if (!picked) throw Error(`「${row.title}」${why}`); skipped.push({ name, why }); return null; };
            try { row = songRow({ ...value, origin: value.blob ? 'file' : 'source' }, at ? at - i : now + i); }
            catch (error) { if (!picked) throw error; skipped.push({ name, why: error.message }); return null; }
            if (row.origin === 'source') {
                const k = row.source + '\n' + row.songId, dup = known.get(k);
                ids.push((dup || row).id);
                if (dup) return null;
                known.set(k, row);
                return row;
            }
            let blob;
            try { blob = ownBlob(value.blob); } catch { return bad('不是能用的音频文件'); }
            if (!blob.size) return bad('是空文件');
            if (blob.size > MUSIC_LIMITS.file) return bad(`太大了（一首最多 ${MUSIC_LIMITS.file / 1024 / 1024} MB）`);
            const type = String(blob.type || '').toLowerCase();
            if (type && !type.startsWith('audio/') && !['application/octet-stream', 'video/mp4', 'video/webm', 'video/ogg'].includes(type)) return bad('不是音频文件');
            const file = picked && value.file ? { file: String(value.file).slice(0, 200) } : {};
            if (picked) {
                const dup = files.find(h => sameFile({ ...row, ...file, size: blob.size }, h));
                if (dup) { ids.push(dup.id); same.push(name); if (row.lyric && row.lyric !== dup.lyric) lyrics.push([dup.id, row.lyric]); return null; }
                files.push({ ...row, ...file, size: blob.size });
            }
            ids.push(row.id);
            return { ...row, ...file, blob, size: blob.size, mime: type };
        }).filter(Boolean);
        if (have.length + rows.length > MUSIC_LIMITS.songs) throw Error(`歌单最多 ${MUSIC_LIMITS.songs} 首`);
        if (rows.length) await this.music.put(rows);
        for (const [id, lyric] of lyrics) await this.music.change(id, row => { row.lyric = lyric; row.updatedAt = Date.now(); }).catch(() => null);
        if (rows.length || lyrics.length || !picked) this.emit('music', { library: true });
        return { added: rows.map(({ blob, ...row }) => row), ids, same, skipped, lyrics: lyrics.length };
    }
    /** The 歌单 the user made: [{id, name, at, songs: [song ids, the newest on top]}], in the order they were made. */
    async listPlaylists() { this.assertOpen(); return (await this.music.list('playlist')).sort((a, b) => a.at - b.at); }
    /** Makes a 歌单 ({name}) or renames one ({id, name}). */
    async savePlaylist({ id = '', name = '' } = {}) {
        this.assertOpen();
        const title = String(name || '').trim().slice(0, 40), all = await this.listPlaylists();
        if (!title) throw Error('给歌单起个名字');
        if (all.some(p => p.name === title && p.id !== id)) throw Error(`已经有叫「${title}」的歌单了`);
        let row;
        if (id) row = await this.music.change(id, p => { p.name = title; p.updatedAt = Date.now(); }).catch(listGone);
        else {
            if (all.length >= MUSIC_LIMITS.lists) throw Error(`最多建 ${MUSIC_LIMITS.lists} 个歌单`);
            // (Later than the last one, also within the same millisecond: the 歌单 stay in the order they were made.)
            [row] = await this.music.put([{ id: 'playlist:' + globalThis.crypto.randomUUID().slice(0, 8), kind: 'playlist', at: Math.max(Date.now(), (all.at(-1)?.at || 0) + 1), name: title, songs: [] }]);
        }
        this.emit('music', { library: true });
        return row;
    }
    /** Deletes a 歌单 the user made: its songs stay in 全部, or (withSongs) go too — but for those in another 歌单. */
    async deletePlaylist(id, { withSongs = false } = {}) {
        this.assertOpen();
        if (withSongs) {
            const lists = await this.listPlaylists(), elsewhere = new Set(lists.filter(p => p.id !== id).flatMap(p => p.songs));
            const gone = (lists.find(p => p.id === id)?.songs || []).filter(s => !elsewhere.has(s));
            if (gone.length) await this.music.removeMany(gone);
            this.noteGone('music', gone);
        }
        await this.music.remove(id);
        this.noteGone('music', [id]);
        this.emit('music', { library: true });
        return true;
    }
    /** Puts songs of the 歌单 into one the user made, on top: {playlist, kept: how many were not in it yet}. */
    async addToPlaylist(id, songIds) {
        this.assertOpen();
        const known = new Set((await this.listSongs()).map(s => s.id)), want = [...new Set(songIds.map(String))].filter(s => known.has(s));
        let kept = 0;
        const playlist = await this.music.change(id, p => {
            const inside = new Set(p.songs), fresh = want.filter(s => !inside.has(s));
            if (p.songs.length + fresh.length > MUSIC_LIMITS.songs) throw Error(`一个歌单最多 ${MUSIC_LIMITS.songs} 首`);
            kept = fresh.length;
            p.songs = [...fresh, ...p.songs];
            p.updatedAt = Date.now();
        }).catch(listGone);
        this.emit('music', { library: true });
        return { playlist, kept };
    }
    /** Takes songs out of a 歌单 the user made (they stay in 全部). */
    async removeFromPlaylist(id, songIds) {
        this.assertOpen();
        const gone = new Set(songIds.map(String));
        const playlist = await this.music.change(id, p => { p.songs = p.songs.filter(s => !gone.has(s)); p.updatedAt = Date.now(); }).catch(listGone);
        this.emit('music', { library: true });
        return playlist;
    }
    async updateSong(id, patch = {}) {
        const saved = await this.music.change(id, row => {
            if ('title' in patch) { const t = String(patch.title || '').trim().slice(0, 200); if (!t) throw Error('歌名不能空着'); row.title = t; }
            if ('artist' in patch) row.artist = String(patch.artist || '').trim().slice(0, 200);
            if ('lyric' in patch) { if (patch.lyric) row.lyric = String(patch.lyric).slice(0, 60000); else delete row.lyric; }
            row.updatedAt = Date.now();
        });
        this.emit('music', { library: true });
        const { blob, ...row } = saved; return row;
    }
    /** Deletes songs from the 歌单 (and so from every 歌单 the user made). */
    async deleteSongs(ids) {
        const gone = new Set(ids.map(String));
        await this.music.removeMany([...gone]);
        this.noteGone('music', [...gone]);
        const lists = (await this.music.list('playlist')).filter(p => p.songs.some(s => gone.has(s)));
        if (lists.length) await this.music.put(lists.map(p => ({ ...p, songs: p.songs.filter(s => !gone.has(s)), updatedAt: Date.now() })));
        this.emit('music', { library: true });
        return true;
    }
    /** A song asked for by name (<bgm>, a shared song): the 歌单 first, then the first fitting search result. */
    async findSong(want) {
        // The 歌单 only when the title is the same (晴天 is not 晴天（Live）); a search may be looser.
        const mine = bestMatch((await this.listSongs()).filter(s => matchScore(s, want) >= 2), want);
        if (mine) return mine;
        if (!this.settings.music.sources.some(s => s.enabled)) return null;
        const { songs } = await this.searchMusic([want.title, want.artist].filter(Boolean).join(' ')).catch(() => ({ songs: [] }));
        // Nothing by that name: the search's first song stands in, marked so the player shows what really plays.
        const match = bestMatch(songs, want), found = match || songs[0];
        return found ? { origin: 'source', source: found.source, songId: found.id, title: found.title, artist: found.artist, ...(match ? {} : { standIn: true }) } : null;
    }
}

export function installMusicLibrary(Backend) {
    for (const key of Object.getOwnPropertyNames(MusicLibraryMethods.prototype)) {
        if (key === 'constructor') continue;
        Object.defineProperty(Backend.prototype, key, Object.getOwnPropertyDescriptor(MusicLibraryMethods.prototype, key));
    }
}

// 保存到酒馆、加密密钥保险库与完整备份恢复 in the backend (core/backend.js).
// Methods of TTSBackend kept in a dedicated module (installSyncAndBackup puts them on its prototype,
// matching backend-draw.js, backend-wardrobe.js, backend-sounds.js, backend-music-library.js and backend-assistant.js).
import { castFiles, moveCastFiles } from './vn.js';
import { normalizeSettings } from './state.js';
import { tavernPicture } from './draw.js';
import { WARDROBE_KINDS } from './wardrobe.js';
import { SONG_KEYS } from './song-engines.js';
import { KEY_ENGINES, validateKey } from './keys.js';
import { normalizeMemoryBooks, normalizeAssistantThreads } from './data-transfer.js';
import { normalizeSync, runSync, removeSync, joinGone, SYNC_PARTS, photoFile, partFile } from './sync.js';
import { KEY_VAULT_FILE, deriveVaultMaterial, sealKeyVault, parseKeyVault, openKeyVault, inspectKeyVaultDoc, materialMatchesDoc, cleanVaultKeys, vaultCryptoAvailable } from './key-vault.js';
import { BACKUP_PARTS, PART_STORES, ROW_PARTS, fieldsOf, writeBackup, readBackup, rowJSON, withBlobs, sealKeys, openKeys, backupPhotoRows } from './backup.js';

const clone = value => structuredClone(value);
const ENGINES = ['fish', 'mini', 'eleven', 'mimo', 'doubao', 'custom'];
const engineCheck = engine => { if (!ENGINES.includes(engine)) throw Error('引擎无效'); };
const keyCheck = engine => { if (engine !== 'nai' && engine !== 'llm' && engine !== 'gpt' && engine !== 'embed' && engine !== 'brave' && engine !== 'companion' && !SONG_KEYS.includes(engine)) engineCheck(engine); };
const message = error => error instanceof TypeError ? '设置格式无效，请检查字段和条目' : error.message;

// Which documents of the apps' stores make up a part of a backup and of 保存到酒馆 (画画的作品 has a store of its own).
export const PART_KINDS = Object.freeze({ forum: ['forum', 'forum-hot'], peek: ['peek'], ledger: ['ledger'], wardrobe: WARDROBE_KINDS, theater: ['theater'], looks: ['look'], albums: ['album'], music: ['song', 'playlist', 'heard', 'draft'], sounds: ['sound'], games: ['gamesave'] });
// the 大游戏 whose saves the phone keeps (方块世界's worlds are too big to carry; they stay in the browser)
export const GAME_SAVES = Object.freeze(['antarctic']);
// The tavern takes 500 MB a request, and a file goes as base64.
export const tooBigToSync = work => (work?.bytes || 0) > 300 * 1024 * 1024;
export const BOOKSHELF_SYNC_FILE_MAX = 50 * 1024 * 1024;

export function readSyncMemory(backend, value) {
    const key = 'st-iphonie-sync:' + backend.settings.scope;
    if (value !== undefined) backend.syncMemoryLocal = { key, value: clone(value), dirty: true };
    if (value === undefined && backend.syncMemoryLocal?.key === key && backend.syncMemoryLocal.dirty) return clone(backend.syncMemoryLocal.value);
    try {
        const storage = backend.syncStorage();
        if (value === undefined) { const read = JSON.parse(storage?.getItem(key) || 'null') || {}; backend.syncMemoryLocal = { key, value: read, dirty: false }; return read; }
        if (storage) { storage.setItem(key, JSON.stringify(value)); backend.syncMemoryLocal.dirty = false; }
    } catch { /* private window: this device starts from the tavern's copy again next time */ }
    return backend.syncMemoryLocal?.key === key ? clone(backend.syncMemoryLocal.value) : {};
}

export function syncDeviceId(backend) {
    try {
        const storage = backend.syncStorage();
        let id = storage?.getItem('st-iphonie-device');
        if (!id) { id = crypto.randomUUID(); storage?.setItem('st-iphonie-device', id); }
        return id;
    } catch { return 'unknown'; }
}

function clearEngineKeys(backend, engine) {
    if (engine === 'llm') { backend.storeTextKeys(new Map()); return; }
    if (engine === 'custom') { backend.storeCustomKeys(new Map()); return; }
    if (engine === 'nai' || engine === 'gpt') { backend.storeImageKeys(engine, new Map()); return; }
    backend.clearKey(engine);
}

async function applyVaultKeys(backend, keys, { replace = false } = {}) {
    const clean = cleanVaultKeys(keys);
    const applied = [];
    backend.vaultApplying = true;
    try {
        if (replace) {
            for (const engine of KEY_ENGINES) {
                if (!Object.hasOwn(clean, engine) && backend.keyStore.load().has(engine)) clearEngineKeys(backend, engine);
            }
        }
        for (const [engine, value] of Object.entries(clean)) {
            backend.setKey(engine, value);
            applied.push(engine);
        }
        await backend.keyStore.flush?.({ strict: true, engines: applied });
    } finally {
        backend.vaultApplying = false;
    }
    return applied;
}

async function readRemoteKeyVault(backend) {
    if (!backend.syncFiles) return null;
    const raw = await backend.syncFiles.read(KEY_VAULT_FILE);
    if (raw === null || raw === undefined || !String(raw).trim()) return null;
    return parseKeyVault(raw);
}

class SyncAndBackupMethods {
    // ---------- The apps' own rows in a backup and in 保存到酒馆 ----------
    partStore(part) { return part === 'music' ? this.music : part === 'sounds' ? this.sounds : this.apps; }
    async partRows(part) {
        if (part === 'bookshelf') {
            const out = [];
            for (const row of await this.bookshelf.list()) { const file = await this.bookshelf.files.get(row.id); if (file?.blob) out.push({ ...row, blob: file.blob, cover: file.cover }); }
            return out;
        }
        if (part === 'paint') return this.paintWorks.all();
        if (part === 'ledger') await this.ledger.flush();
        if (part === 'ledger' || part === 'peek' || part === 'looks' || part === 'albums' || part === 'wardrobe' || part === 'theater') return this.apps.listFrom(part + ':');
        const kinds = PART_KINDS[part];
        return (await this.partStore(part).list()).filter(row => kinds.includes(row.kind));
    }
    /**
     * Puts a part's rows back, those of other kinds staying as they are. Another's rows are of no use here: checked for
     * what the app needs to show them. replace: this part's rows now are only these; merge: makes the list when it is written.
     */
    async putPartRows(part, rows, { replace = false, merge } = {}) {
        if (part === 'bookshelf') {
            const clean = rows.filter(r => r?.kind === 'reading' && typeof r.id === 'string' && r.id.startsWith('reading:') && Array.isArray(r.chapters) && typeof r.blob?.arrayBuffer === 'function');
            for (const row of clean) {
                const { blob, cover, ...meta } = row;
                await this.bookshelf.files.put([{ id: row.id, kind: 'reading-file', at: row.at, blob, cover }]);
                await this.bookshelf.meta.put([meta]);
            }
            if (replace) for (const row of await this.bookshelf.list()) if (!clean.some(r => r.id === row.id)) await this.bookshelf.remove(row.id);
            return clean.length;
        }
        if (part === 'paint') return this.paintWorks.importWorks(rows.filter(row => row && typeof row.id === 'string' && Array.isArray(row.layers)), { replace });
        const kinds = PART_KINDS[part], fileBacked = row => row.kind === 'sound' || row.kind === 'look' || (row.kind === 'song' && row.origin !== 'source');
        const clean = rows.filter(row => row && typeof row.id === 'string' && kinds.includes(row.kind) && (merge || !fileBacked(row) || typeof row.blob?.arrayBuffer === 'function')), ids = new Set(clean.map(row => row.id));
        const done = await this.partStore(part).transformKinds(kinds, old => merge ? merge(old) : replace ? clean : [...old.filter(row => !ids.has(row.id)), ...clean]);
        return done.length;
    }
    /** Tells the app a part's rows changed under it. */
    partsChanged(part) {
        if (part === 'music') this.emit('music', { library: true, heard: true });
        else if (part === 'forum' || part === 'peek' || part === 'sounds' || part === 'ledger' || part === 'paint' || part === 'looks' || part === 'albums' || part === 'wardrobe' || part === 'theater' || part === 'bookshelf') this.emit(part, {});
    }
    /** Reads bookshelf rows for sync: always includes metadata/progress/notes; attaches binary book file when enabled & within cap. */
    async syncBookshelfRows() {
        const allowFiles = this.settings.sync.bookshelfFiles !== false;
        const out = [];
        for (const row of await this.bookshelf.list()) {
            const file = await this.bookshelf.files.get(row.id).catch(() => null);
            const hasFile = Boolean(file?.blob && file.blob.size > 0);
            const syncFile = Boolean(allowFiles && hasFile && file.blob.size <= BOOKSHELF_SYNC_FILE_MAX);
            out.push({
                ...row,
                fileSynced: syncFile,
                ...(syncFile ? { fileMime: row.fileMime || file.blob.type || '', blob: file.blob, ...(file.cover ? { cover: file.cover } : {}) } : {}),
            });
        }
        return out;
    }
    /** Writes synced bookshelf rows atomically: downloaded book files land first so immediate re-reads match hashes. */
    async putBookshelfSyncRows(rows, { replace = false, merge } = {}) {
        const allowFiles = this.settings.sync.bookshelfFiles !== false;
        const validRow = r => r?.kind === 'reading' && typeof r.id === 'string' && r.id.startsWith('reading:') && Array.isArray(r.chapters);
        const incoming = (rows || []).filter(validRow);
        const existingFiles = new Map();
        for (const row of await this.bookshelf.list()) {
            const f = await this.bookshelf.files.get(row.id).catch(() => null);
            if (f) existingFiles.set(row.id, f);
        }
        for (const row of incoming) {
            if (typeof row.blob?.arrayBuffer !== 'function') continue;
            const prev = existingFiles.get(row.id);
            const entry = { id: row.id, kind: 'reading-file', at: row.at || Date.now(), blob: row.blob, ...(row.cover ? { cover: row.cover } : prev?.cover ? { cover: prev.cover } : {}) };
            await this.bookshelf.files.put([entry]);
            existingFiles.set(row.id, entry);
        }
        const strip = row => {
            const { blob, cover, fileSynced, ...meta } = row;
            return meta;
        };
        const withSyncFlag = row => {
            const f = existingFiles.get(row.id);
            const syncFile = Boolean(allowFiles && f?.blob && f.blob.size > 0 && f.blob.size <= BOOKSHELF_SYNC_FILE_MAX);
            return { ...row, fileSynced: syncFile, ...(syncFile ? { fileMime: row.fileMime || f.blob.type || '', blob: f.blob } : {}) };
        };
        const ids = new Set(incoming.map(r => r.id));
        const written = await this.bookshelf.meta.transformKinds(['reading'], old => {
            const next = merge ? merge(old.map(withSyncFlag)) : replace ? incoming : [...old.filter(r => !ids.has(r.id)), ...incoming];
            return next.filter(validRow).map(strip);
        });
        if (replace) {
            const kept = new Set(written.map(r => r.id));
            for (const id of existingFiles.keys()) if (!kept.has(id)) await this.bookshelf.files.remove(id).catch(() => {});
        }
        return written.length;
    }
    async addReadingBook(data, blob, cover) {
        const row = await this.bookshelf.add(clone(data), blob, cover);
        this.emit('bookshelf', {});
        return row;
    }
    async updateReadingBook(id, patch) {
        const row = await this.bookshelf.update(String(id), clone(patch));
        this.emit('bookshelf', {});
        return row;
    }
    async deleteReadingBook(id) {
        const key = String(id);
        this.noteGone('bookshelf', [key]);
        await this.bookshelf.remove(key);
        this.emit('bookshelf', {});
    }
    async updateReadingBooks(ids, patch) {
        const rows = await this.bookshelf.updateMany(Array.isArray(ids) ? ids.map(String) : [], clone(patch || {}));
        if (rows.length) this.emit('bookshelf', {});
        return rows;
    }
    async deleteReadingBooks(ids) {
        const list = Array.isArray(ids) ? ids.map(String).filter(Boolean) : [];
        if (list.length) this.noteGone('bookshelf', list);
        const gone = await this.bookshelf.removeMany(list);
        if (gone) this.emit('bookshelf', {});
        return gone;
    }
    /** What the backup page shows of the parts that are not simply counted. */
    async backupCounts() {
        this.assertOpen();
        const bytes = rows => rows.reduce((n, row) => n + (row.blob?.size || row.size || row.bytes || 0), 0);
        const [docs, music, sounds, works] = await Promise.all([this.apps.list(), this.music.list(), this.sounds.list('sound'), this.paintRows().catch(() => [])]);
        const songs = music.filter(row => row.kind === 'song' && row.origin !== 'source'), looks = docs.filter(row => row.kind === 'look');
        return { wardrobe: docs.filter(row => row.kind === 'wardrobe-item' || row.kind === 'wardrobe-set').length, theater: docs.filter(row => row.kind === 'theater').length, games: docs.filter(row => row.kind === 'gamesave').map(row => ({ game: row.game, day: Number(row.data?.day) || 0 })), looks: looks.length, lookBytes: bytes(looks), forum: docs.filter(row => row.kind === 'forum').length, peek: docs.filter(row => row.kind === 'peek').length, ledger: new Set(docs.filter(row => row.kind === 'ledger').map(row => row.day)).size, playlists: music.filter(row => row.kind === 'playlist').length, songs: songs.length, musicBytes: bytes(songs), sounds: sounds.length, soundBytes: bytes(sounds), works: works.length, workBytes: bytes(works) };
    }
    /** The works' list; one saved before it kept its size has its layers read for that. */
    async paintRows() {
        const works = await this.paintWorks.list();
        for (const work of works) if (work.bytes === undefined) work.bytes = ((await this.paintWorks.get(work.id))?.layers || []).reduce((n, layer) => n + (layer.blob?.size || 0), 0);
        return works;
    }
    /** A work of 画画 was saved or deleted in the phone. */
    paintChanged(gone = []) { this.noteGone('paint', gone); this.scheduleSync(); }
    /** 大游戏's save as the phone keeps it ({data, savedAt}, or null): the game keeps its own in the browser too, and
     *  goes on with the later of the two (index.js hands them over). */
    async gameSave(game) {
        this.assertOpen();
        const row = await this.apps.get('gamesave:' + String(game)).catch(() => null);
        return row?.data && typeof row.data === 'object' ? { data: row.data, savedAt: Number(row.updatedAt) || 0 } : null;
    }
    /** Keeps a game's save (one a game; 保存到酒馆 and backups take it along). An older one than kept is left (a copy
     *  arriving late, or from a device behind): false. */
    async putGameSave(game, data, savedAt) {
        this.assertOpen();
        if (!GAME_SAVES.includes(game)) throw Error('没有这个游戏');
        if (!data || typeof data !== 'object' || !Number.isFinite(data.day)) throw Error('存档格式不对');
        if (JSON.stringify(data).length > 4 * 1024 * 1024) throw Error('存档太大了');
        const at = Number(savedAt) || Date.now(), id = 'gamesave:' + game, old = await this.apps.get(id).catch(() => null);
        if (old && (Number(old.updatedAt) || 0) > at) return false;
        await this.apps.put([{ id, kind: 'gamesave', game, at, updatedAt: at, data }]);
        this.emit('games', { game });
        return true;
    }
    /** Human-readable owner label for each tavern file referenced by vn.cast, vn.moves, draw.styles and routes. */
    vnFileOwner(path) {
        const owners = [];
        const has = value => value && castFiles(value).includes(path);
        for (const [name, entry] of Object.entries(this.settings.vn?.cast || {})) {
            if (!has(entry)) continue;
            const model = (entry?.models || []).find(m => has(m));
            if (model) { const tag = model.title || model.file || ''; owners.push(`角色「${name}」的模型${tag ? `「${tag}」` : ''}`); continue; }
            const outfit = (entry?.outfits || []).find(o => has(o));
            if (outfit) { owners.push(`角色「${name}」形象「${outfit.label || '未命名'}」的立绘`); continue; }
            owners.push(`角色「${name}」的${/user\/files\//.test(path) ? '模型' : '立绘'}`);
        }
        for (const move of Array.isArray(this.settings.vn?.moves) ? this.settings.vn.moves : Object.values(this.settings.vn?.moves || {})) {
            if (has(move)) owners.push(`视觉小说动作「${move?.name || move?.label || '自定义动作'}」`);
        }
        for (const style of this.settings.draw?.styles || []) {
            if (style?.cover && has(style.cover)) owners.push(`画风「${style.name || '未命名'}」的效果图`);
        }
        for (const route of this.settings.routes || []) {
            if (route?.ref && has(route.ref)) owners.push(`角色「${route.name || '未命名'}」的参考图`);
        }
        return owners.length ? [...new Set(owners)].join('、') : `文件 ${path}`;
    }
    /** A backup file of the chosen parts (core/backup.js BACKUP_PARTS). Keys and the account scope are never written. */
    async exportBackup(parts = Object.keys(BACKUP_PARTS), version = '', { password = '', skipMissing = false } = {}) {
        this.assertOpen();
        const want = [...new Set(parts)].filter(part => BACKUP_PARTS[part]);
        if (!want.length) throw Error('请至少选一项要备份的内容');
        const stores = want.flatMap(part => PART_STORES[part]).filter(store => store !== 'photos');
        const library = stores.length ? await this.library.exportRows(stores) : {};
        if (want.includes('photos')) {
            const files = this.settings.sync.enabled && this.syncFiles;
            let manifest;
            const recover = async row => {
                if (!files?.read) return null;
                try {
                    manifest ??= Promise.resolve(files.read(partFile('photos'))).then(text => JSON.parse(text));
                    const entries = await manifest;
                    // Imported IDs can collide after filename sanitization. Accept only a unique, matching revision.
                    const name = photoFile(row);
                    const matches = entries.filter(entry => photoFile(entry) === name);
                    const other = matches[0];
                    if (matches.length !== 1 || !['id', 'type', 'size', 'createdAt', 'updatedAt'].every(key => row[key] === other[key])) return null;
                    const file = await files.read(name, { blob: true });
                    if (!file || !row.size || file.size !== row.size) return null;
                    const bytes = new Uint8Array(await file.arrayBuffer());
                    return bytes.length === row.size ? bytes : null;
                } catch { return null; }
            };
            library.photos = backupPhotoRows(this.library, recover);
        }
        let settings = null;
        if (want.includes('settings')) { settings = this.getState(); delete settings.scope; delete settings.floating; }
        const chats = want.includes('chats') ? await this.chats.exportThreads() : null, moments = want.includes('moments') ? await this.moments.exportPosts() : null;
        const recordings = want.includes('chats') ? await this.chats.exportRecordings() : null;
        const lifeMemory = (want.includes('chats') || want.includes('moments')) ? (this.lifeMemory?.exportData?.() || null) : null;
        // Keys only with a password: sealed here, never written as they are.
        let keys = null;
        if (want.includes('keys')) { const all = Object.fromEntries(this.keyStore.load()); if (!Object.keys(all).length) throw Error('这台浏览器里还没有保存密钥，备份里不用带'); keys = await sealKeys(all, password); }
        // Vibe groups live in the settings; they travel with the vibes too, so a backup of only the vibes keeps them.
        const vibeGroups = want.includes('vibes') ? clone(this.settings.draw.vibe.groups) : null;
        const memories = want.includes('memories') ? await this.exportChatMemories() : null;
        const assistant = want.includes('assistant') ? await this.exportAssistantThreads() : null;
        // The 视觉小说's 立绘 and 模型 are files in the tavern; the settings only name them. A backup carries the files.
        let vnFiles = null;
        const skipped = [];
        if (want.includes('vnFiles')) {
            const paths = castFiles([this.settings.vn.cast, this.settings.vn.moves, this.settings.draw.styles.map(s => s.cover || null), this.settings.routes.map(r => r.ref || null)]);
            if (paths.length && !this.syncFiles?.readPath) throw Error('要在酒馆里打开小手机，才能把视觉小说的立绘和模型放进备份（不要的话把这一项关掉）');
            vnFiles = [];
            const missing = [];
            for (const path of paths) {
                let blob;
                try { blob = await this.syncFiles.readPath(path); } catch (error) { throw Error(`备份没有完成：读不到${this.vnFileOwner(path)}（${path}，${message(error)}）`); }
                if (!blob) { missing.push({ path, owner: this.vnFileOwner(path) }); continue; }
                vnFiles.push({ path, blob });
            }
            if (missing.length && !skipMissing) {
                const detail = missing.length === 1
                    ? `${missing[0].owner}（${missing[0].path}）已不在酒馆里，请补回或清理该条目，或跳过缺失文件继续备份`
                    : `有 ${missing.length} 个立绘或模型文件已不在酒馆里（${missing.slice(0, 3).map(m => m.owner).join('、')}${missing.length > 3 ? ' 等' : ''}），请补回或跳过缺失文件继续备份`;
                throw Object.assign(Error(`备份没有完成：${detail}`), { code: 'MISSING_VN_FILES', missingFiles: missing });
            }
            skipped.push(...missing);
        }
        const rows = {};
        for (const part of want) if (ROW_PARTS.includes(part)) rows[part] = await this.partRows(part);
        if (want.includes('photos')) rows.albums = await this.partRows('albums').catch(error => {
            throw Error('备份没有完成：无法读取相簿和收藏清单（' + (error.name || '读取异常') + '）');
        });
        const blob = await writeBackup({ version, settings, library, chats, recordings, lifeMemory, moments, keys, vibeGroups, memories, assistant, vnFiles, rows });
        const day = new Date(), pad = n => String(n).padStart(2, '0');
        return { blob, name: `ST-iPhonie 备份 ${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`, ...(skipped.length ? { skipped } : {}) };
    }
    /** What a backup file holds, to show before restoring. */
    async inspectBackup(file) {
        this.assertOpen();
        // Only what it holds: the pictures and songs are not read for this.
        const backup = await readBackup(file, { wanted: new Set() });
        return { version: backup.version, createdAt: backup.createdAt, summary: backup.summary };
    }
    /**
     * Restores the chosen parts of a backup. replace: those kinds of data are emptied first; otherwise rows with the
     * same id are overwritten and the rest kept. Settings are taken whole from the backup; keys, the account scope and
     * the floating ball's place stay. Everything is checked before anything is written.
     */
    async importBackup(file, options = {}) {
        this.assertOpen();
        if (this.backupRestoring) throw Error('备份还在恢复，请稍等');
        let finish;
        const running = this.syncState.running;
        this.backupRestoring = new Promise(resolve => { finish = resolve; });
        clearTimeout(this.syncTimer);
        try { if (running) await running.catch(() => {}); return await this.restoreBackup(file, options); }
        finally { this.backupRestoring = null; finish(); this.scheduleSync(); }
    }
    async restoreBackup(file, { parts = [], replace = false, password = '' } = {}) {
        this.assertOpen();
        const want = new Set(parts.filter(part => BACKUP_PARTS[part])), done = {};
        if (!want.size) throw Error('请至少选一项要恢复的内容');
        const backup = await readBackup(file, { wanted: fieldsOf([...want]) });
        if (want.has('moments') && backup.moments) this.moments.checkImport(backup.moments);
        // Keys first: a wrong password stops the restore before anything else changes.
        let keys = null;
        if (want.has('keys') && backup.keys) keys = await openKeys(backup.keys, password);
        let settings = null;
        if (want.has('settings') && backup.settings) {
            settings = normalizeSettings({ ...backup.settings, scope: this.settings.scope, floating: this.settings.floating });
            settings = this.prepareSettings(settings);
        }
        // Validate selected payloads before writing files or replacing library rows.
        if (want.has('chats') && backup.chats) this.chats.checkImport(backup.chats);
        const libraryRows = {};
        for (const part of want) for (const store of PART_STORES[part]) if (backup.library[store]) libraryRows[store] = backup.library[store];
        this.library.checkImport(libraryRows);
        if (want.has('memories') && backup.memories) normalizeMemoryBooks(backup.memories);
        if (want.has('assistant') && backup.assistant) normalizeAssistantThreads(backup.assistant);
        if (keys) for (const [engine, key] of Object.entries(keys)) {
            keyCheck(engine); if (!String(key).trim()) throw Error('备份里有空密钥：' + engine); validateKey(engine, key);
            if (engine === 'nai' || engine === 'gpt') this.assertImageIdle();
        }
        // The 视觉小说's files the tavern lacks (another tavern, or deleted since the backup) go back in first; where
        // one lands elsewhere, the settings are pointed there.
        let moved = null;
        if (want.has('vnFiles') && backup.vnFiles?.length) {
            if (!this.syncFiles?.writePath) throw Error('要在酒馆里打开小手机，才能恢复视觉小说的立绘和模型');
            moved = {}; done.vnFiles = 0;
            for (const f of backup.vnFiles) {
                if (await this.syncFiles.hasPath(f.path).catch(() => false)) continue;
                moved[tavernPicture(f.path)] = await this.syncFiles.writePath(f.path, f.blob);
                done.vnFiles++;
            }
            if (settings) { settings.vn.cast = moveCastFiles(settings.vn.cast, moved); settings.vn.moves = moveCastFiles(settings.vn.moves, moved); if (settings.draw?.styles) settings.draw.styles = moveCastFiles(settings.draw.styles, moved); if (Array.isArray(settings.routes)) settings.routes = moveCastFiles(settings.routes, moved); }
        }
        const rows = {};
        for (const part of want) for (const store of PART_STORES[part]) if (backup.library[store]) rows[store] = backup.library[store];
        // One transaction for the library: photos land before the phone's look that uses them, references before the
        // settings that point at them.
        if (Object.keys(rows).length) {
            Object.assign(done, await this.library.importRows(rows, { replace }));
            for (const [part, values] of Object.entries(rows)) if (Object.hasOwn(SYNC_PARTS, part)) this.reviveSync(part, values.map(row => String(row.id)));
        }
        if (settings) { this.save(settings); done.settings = true; await this.loadReferences(); }
        else if (moved && Object.entries(moved).some(([a, b]) => a !== b)) { this.saveVn({ cast: moveCastFiles(this.settings.vn.cast, moved), moves: moveCastFiles(this.settings.vn.moves, moved) }); const next = this.getState(); next.draw.styles = moveCastFiles(next.draw.styles, moved); next.routes = moveCastFiles(next.routes, moved); this.save(next); }
        if (want.has('vibes') && backup.library.vibes) {
            // The groups: replace takes the backup's; merge keeps the current ones and adds or overwrites by id.
            const now = this.settings.draw.vibe, incoming = backup.vibeGroups || [];
            const groups = replace ? incoming : [...now.groups.filter(g => !incoming.some(x => x?.id === g.id)), ...incoming];
            this.saveDraw({ vibe: { groups } });
            await this.loadVibes();
            const use = this.settings.draw.vibe.use;
            if (use.kind === 'vibe' && !this.vibes.has(use.id)) this.saveDraw({ vibe: { use: { kind: '', id: '' } } });
            this.emit('draw', { vibes: true });
            done.vibeGroups = this.settings.draw.vibe.groups.length;
        }
        if (want.has('chats') && backup.chats) {
            done.chats = await this.chats.importThreads(backup.chats, { replace });
            this.reviveSync('chats', backup.chats.map(row => String(row.id)));
            if (Array.isArray(backup.recordings) || replace) {
                const recRows = Array.isArray(backup.recordings) ? backup.recordings : [];
                done.recordings = await this.chats.importRecordings(recRows, { replace });
                if (recRows.length) this.reviveSync('recordings', recRows.map(row => String(row.id)));
            }
            this.emit('chat', { threadId: '' });
        }
        if ((want.has('chats') || want.has('moments')) && backup.lifeMemory) {
            this.lifeMemory?.importData?.(backup.lifeMemory, { replace });
        }
        if (want.has('moments') && backup.moments) { done.moments = await this.moments.importPosts(backup.moments, { replace }); this.reviveSync('moments', backup.moments.map(row => String(row.id))); this.emit('moments', {}); }
        if (want.has('memories') && backup.memories) done.memories = await this.importChatMemories(backup.memories, { replace, restoring: true });
        if (want.has('assistant') && backup.assistant) done.assistant = await this.importAssistantThreads(backup.assistant, { replace, restoring: true });
        for (const part of ROW_PARTS) {
            if (!want.has(part === 'albums' ? 'photos' : part) || !backup.rows[part]) continue;
            done[part] = await this.putPartRows(part, backup.rows[part], { replace });
            this.reviveSync(part, backup.rows[part].map(row => String(row?.id)));
            this.partsChanged(part);
        }
        if (keys) { let count = 0; for (const [engine, key] of Object.entries(keys)) { this.setKey(engine, key); count++; } await this.keyStore.flush?.({ strict: true, engines: Object.keys(keys) }); done.keys = count; }
        for (const collection of ['favorites', 'photos', 'notes', 'books']) if (collection in done) this.emit('library', { collection });
        if ('phone' in done || 'photos' in done) this.emit('phone', { preferences: await this.getPhone() });
        return done;
    }

    // ---------- 保存到酒馆 ----------
    /** The tavern's user files: {read(name, {blob}), write(name, data), remove(name)}. Without it, syncing is off. */
    setSyncFiles(files) { this.syncFiles = files; }
    /** Remembers deleted items (keys as in joinGone) so a sync does not bring them back from another device's copy. */
    noteGone(part, keys, after = 0) {
        const list = [...new Set((keys || []).map(String).filter(Boolean))];
        if (!list.length) return;
        const memory = readSyncMemory(this), parent = key => key.split('/')[0];
        const now = Math.max(Date.now(), after + 1, ...list.map(key => Math.max(memory.revived?.[part]?.[parent(key)] || 0, memory.observedRevived?.[part]?.[parent(key)] || 0, memory.restores?.[part]?.[parent(key)] || 0) + 1));
        const restores = clone(memory.restores || {});
        for (const key of list) if (restores[part]) delete restores[part][key];
        readSyncMemory(this, { ...memory, restores, gone: joinGone([memory.gone, { [part]: Object.fromEntries(list.map(key => [key, now])) }], now) });
    }
    reviveSync(part, ids) {
        const memory = readSyncMemory(this), restores = clone(memory.restores || {});
        for (const id of new Set(ids.map(String))) {
            const times = Object.entries(memory.gone?.[part] || {}).filter(([key]) => key === id || key.startsWith(id + '/')).map(([, at]) => at + 1);
            (restores[part] ||= {})[id] = Math.max(Date.now(), (memory.revived?.[part]?.[id] || 0) + 1, (restores[part]?.[id] || 0) + 1, ...times);
        }
        readSyncMemory(this, { ...memory, restores });
    }
    /** Runs a deletion of a part's items and remembers which went. */
    async dropping(part, list, task) {
        const before = new Set((await list()).map(x => String(x.id))), result = await task();
        for (const x of await list()) before.delete(String(x.id));
        this.noteGone(part, [...before]);
        return result;
    }
    syncStatus() {
        const { running, ...state } = this.syncState;
        const mem = readSyncMemory(this);
        return clone({
            enabled: this.settings.sync.enabled,
            bookshelfFiles: this.settings.sync.bookshelfFiles !== false,
            phoneAppearance: this.settings.sync.phoneAppearance === true,
            keyVault: this.settings.sync.keyVault === true,
            hintDismissed: this.settings.sync.hintDismissed === true,
            available: !!this.syncFiles,
            parts: SYNC_PARTS,
            ...state,
            memoryAt: mem.savedAt || 0,
            vault: { ...this.vaultState, cryptoAvailable: vaultCryptoAvailable() },
        });
    }
    saveSync(patch) {
        const prev = this.settings.sync;
        const next = this.getState();
        next.sync = normalizeSync({ ...next.sync, ...(patch || {}) });
        const saved = this.save(next).sync;
        if (saved.enabled && (!prev.enabled || prev.bookshelfFiles !== saved.bookshelfFiles || prev.phoneAppearance !== saved.phoneAppearance)) this.scheduleSync(200);
        this.emit('sync', this.syncStatus());
        return saved;
    }
    /** Marks an engine key as changed locally so encrypted key vault syncs it when enabled. */
    noteKeyChanged(engine) {
        if (this.vaultApplying || this.closed) return;
        if (engine) this.vaultDirtyEngines.add(String(engine));
        if (!this.settings.sync.enabled || !this.settings.sync.keyVault || !this.syncFiles) return;
        this.vaultState.pendingPush = true;
        clearTimeout(this.vaultTimer);
        this.vaultTimer = setTimeout(() => { this.syncKeyVaultNow().catch(() => {}); }, 1500);
        this.vaultTimer.unref?.();
        this.emit('sync', this.syncStatus());
    }
    /** Inspects whether an encrypted key vault exists in the tavern without modifying local keys. */
    async inspectKeyVault() {
        this.assertOpen();
        if (!this.syncFiles) return this.syncStatus().vault;
        try {
            const doc = await readRemoteKeyVault(this);
            const material = await this.keyStore.loadVaultMaterial?.().catch(() => null);
            if (!doc) {
                this.vaultState = { ...this.vaultState, hasRemote: false, needsUnlock: false, passwordChanged: false, remote: null, error: '', unlocked: Boolean(material) };
            } else {
                const meta = inspectKeyVaultDoc(doc);
                const matches = materialMatchesDoc(material, doc);
                this.vaultState = {
                    ...this.vaultState,
                    hasRemote: true,
                    remote: meta,
                    unlocked: matches,
                    passwordChanged: Boolean(material && !matches),
                    needsUnlock: !matches && meta.count > 0,
                    error: '',
                };
            }
        } catch (error) {
            this.vaultState = { ...this.vaultState, error: error?.message || '无法读取酒馆加密密钥' };
        }
        this.emit('sync', this.syncStatus());
        return this.syncStatus().vault;
    }
    /** Turns on encrypted key vault sync with a master password. Never overwrites a remote vault encrypted with a different password. */
    async enableKeyVault(password) {
        this.assertOpen();
        if (!this.syncFiles) throw Error('在酒馆里打开小手机时才能加密同步密钥');
        if (this.vaultRunning) await this.vaultRunning.catch(() => {});
        clearTimeout(this.vaultTimer);
        const remote = await readRemoteKeyVault(this);
        const localKeys = cleanVaultKeys(this.keyStore.load());
        let material, mergedKeys = localKeys, restored = 0;
        if (remote) {
            let opened;
            try { opened = await openKeyVault(remote, password); }
            catch (error) {
                if (error?.code === 'WRONG_PASSWORD') throw Error('酒馆里已存在用其他主密码加密的密钥。请先输入原主密码解锁，或先删除酒馆里的旧加密密钥后再重新设置。');
                throw error;
            }
            material = opened.material;
            mergedKeys = { ...opened.keys, ...localKeys };
            const missingLocally = Object.fromEntries(Object.entries(opened.keys).filter(([engine]) => !Object.hasOwn(localKeys, engine)));
            if (Object.keys(missingLocally).length) restored = (await applyVaultKeys(this, missingLocally, { replace: false })).length;
        } else {
            material = await deriveVaultMaterial(password);
        }
        await this.keyStore.saveVaultMaterial?.(material);
        const doc = await sealKeyVault(mergedKeys, material, { device: syncDeviceId(this), deviceName: this.syncDeviceName || '' });
        await this.syncFiles.write(KEY_VAULT_FILE, JSON.stringify(doc));
        const mem = readSyncMemory(this);
        readSyncMemory(this, { ...mem, vaultAt: doc.updatedAt });
        this.vaultDirtyEngines.clear();
        const meta = inspectKeyVaultDoc(parseKeyVault(doc));
        this.vaultState = { busy: false, unlocked: true, hasRemote: true, needsUnlock: false, passwordChanged: false, pendingPush: false, error: '', syncedAt: doc.updatedAt, remote: meta };
        const next = this.getState();
        next.sync = normalizeSync({ ...next.sync, enabled: true, keyVault: true });
        this.save(next);
        this.emit('sync', this.syncStatus());
        return { count: Object.keys(mergedKeys).length, restored, status: this.syncStatus() };
    }
    /** Unlocks the encrypted key vault from the tavern with the master password and restores keys into this browser. */
    async unlockKeyVault(password, { mode = 'merge' } = {}) {
        this.assertOpen();
        if (!this.syncFiles) throw Error('在酒馆里打开小手机时才能恢复加密密钥');
        if (this.vaultRunning) await this.vaultRunning.catch(() => {});
        clearTimeout(this.vaultTimer);
        const remote = await readRemoteKeyVault(this);
        if (!remote) throw Error('酒馆里还没有加密保存的密钥');
        const { keys, material } = await openKeyVault(remote, password);
        const replace = mode === 'replace';
        const localBefore = cleanVaultKeys(this.keyStore.load());
        const applied = await applyVaultKeys(this, keys, { replace });
        await this.keyStore.saveVaultMaterial?.(material);
        let syncedAt = remote.updatedAt;
        let finalMeta = inspectKeyVaultDoc(remote);
        // If merge kept extra local keys that weren't in remote, push the merged vault back once.
        const extraLocal = !replace && Object.keys(localBefore).some(engine => !Object.hasOwn(keys, engine));
        if (extraLocal) {
            const merged = cleanVaultKeys(this.keyStore.load());
            const doc = await sealKeyVault(merged, material, { device: syncDeviceId(this), deviceName: this.syncDeviceName || '' });
            await this.syncFiles.write(KEY_VAULT_FILE, JSON.stringify(doc));
            syncedAt = doc.updatedAt;
            finalMeta = inspectKeyVaultDoc(parseKeyVault(doc));
        }
        const mem = readSyncMemory(this);
        readSyncMemory(this, { ...mem, vaultAt: syncedAt });
        this.vaultDirtyEngines.clear();
        this.vaultState = { busy: false, unlocked: true, hasRemote: true, needsUnlock: false, passwordChanged: false, pendingPush: false, error: '', syncedAt, remote: finalMeta };
        if (!this.settings.sync.keyVault) {
            const next = this.getState();
            next.sync = normalizeSync({ ...next.sync, keyVault: true });
            this.save(next);
        }
        this.emit('sync', this.syncStatus());
        return { restored: applied.length, engines: applied, status: this.syncStatus() };
    }
    /** Re-encrypts all local keys under a new master password with a fresh salt and uploads to the tavern. */
    async changeKeyVaultPassword(newPassword) {
        this.assertOpen();
        if (!this.syncFiles) throw Error('在酒馆里打开小手机时才能更改加密密钥主密码');
        if (this.vaultRunning) await this.vaultRunning.catch(() => {});
        const remote = await readRemoteKeyVault(this);
        const existingMaterial = await this.keyStore.loadVaultMaterial?.().catch(() => null);
        if (remote && !materialMatchesDoc(existingMaterial, remote) && remote.engines.length > 0) {
            throw Error('请先输入当前主密码恢复酒馆里的密钥，再更改主密码（或先删除酒馆里的旧加密密钥）');
        }
        clearTimeout(this.vaultTimer);
        const material = await deriveVaultMaterial(newPassword);
        const localKeys = cleanVaultKeys(this.keyStore.load());
        const doc = await sealKeyVault(localKeys, material, { device: syncDeviceId(this), deviceName: this.syncDeviceName || '' });
        await this.syncFiles.write(KEY_VAULT_FILE, JSON.stringify(doc));
        await this.keyStore.saveVaultMaterial?.(material);
        const mem = readSyncMemory(this);
        readSyncMemory(this, { ...mem, vaultAt: doc.updatedAt });
        this.vaultDirtyEngines.clear();
        this.vaultState = { busy: false, unlocked: true, hasRemote: true, needsUnlock: false, passwordChanged: false, pendingPush: false, error: '', syncedAt: doc.updatedAt, remote: inspectKeyVaultDoc(parseKeyVault(doc)) };
        this.emit('sync', this.syncStatus());
        return { count: Object.keys(localKeys).length, status: this.syncStatus() };
    }
    /** Turns off encrypted key vault sync (and optionally removes st-iphonie-keys.json from the tavern). Local keys stay untouched. */
    async disableKeyVault({ removeRemote = false } = {}) {
        this.assertOpen();
        if (this.vaultRunning) await this.vaultRunning.catch(() => {});
        clearTimeout(this.vaultTimer);
        await this.keyStore.clearVaultMaterial?.();
        if (removeRemote && this.syncFiles) await this.syncFiles.remove(KEY_VAULT_FILE).catch(() => {});
        this.vaultDirtyEngines.clear();
        const next = this.getState();
        next.sync = normalizeSync({ ...next.sync, keyVault: false });
        this.save(next);
        this.vaultState = { ...this.vaultState, busy: false, unlocked: false, pendingPush: false, passwordChanged: false, error: '', ...(removeRemote ? { hasRemote: false, needsUnlock: false, remote: null, syncedAt: 0 } : {}) };
        this.emit('sync', this.syncStatus());
        return this.syncStatus();
    }
    /** Removes only st-iphonie-keys.json from the tavern; local keys stay untouched. */
    async clearKeyVault() {
        this.assertOpen();
        if (!this.syncFiles) throw Error('在酒馆里打开小手机时才能删除酒馆里的加密密钥');
        if (this.vaultRunning) await this.vaultRunning.catch(() => {});
        clearTimeout(this.vaultTimer);
        await this.syncFiles.remove(KEY_VAULT_FILE);
        await this.keyStore.clearVaultMaterial?.();
        this.vaultDirtyEngines.clear();
        const mem = readSyncMemory(this);
        delete mem.vaultAt;
        readSyncMemory(this, mem);
        this.vaultState = { busy: false, unlocked: false, hasRemote: false, needsUnlock: false, passwordChanged: false, pendingPush: false, error: '', syncedAt: 0, remote: null };
        this.emit('sync', this.syncStatus());
        return this.syncStatus();
    }
    /** Background/manual sync of st-iphonie-keys.json. Never blocks or breaks normal data sync. */
    async syncKeyVaultNow({ pullOnly = false } = {}) {
        if (this.closed || !this.syncFiles) return this.syncStatus().vault;
        if (this.vaultRunning) return this.vaultRunning;
        clearTimeout(this.vaultTimer);
        this.vaultRunning = (async () => {
            this.vaultState = { ...this.vaultState, busy: true, error: '' };
            try {
                const remote = await readRemoteKeyVault(this);
                const material = await this.keyStore.loadVaultMaterial?.().catch(() => null);
                const enabled = this.settings.sync.enabled && this.settings.sync.keyVault;
                const mem = readSyncMemory(this);
                const lastVaultAt = Number(mem.vaultAt) || 0;
                if (!remote) {
                    if (enabled && material && !pullOnly) {
                        const localKeys = cleanVaultKeys(this.keyStore.load());
                        const doc = await sealKeyVault(localKeys, material, { device: syncDeviceId(this), deviceName: this.syncDeviceName || '' });
                        await this.syncFiles.write(KEY_VAULT_FILE, JSON.stringify(doc));
                        readSyncMemory(this, { ...readSyncMemory(this), vaultAt: doc.updatedAt });
                        this.vaultDirtyEngines.clear();
                        this.vaultState = { busy: false, unlocked: true, hasRemote: true, needsUnlock: false, passwordChanged: false, pendingPush: false, error: '', syncedAt: doc.updatedAt, remote: inspectKeyVaultDoc(parseKeyVault(doc)) };
                    } else {
                        this.vaultState = { ...this.vaultState, busy: false, hasRemote: false, needsUnlock: false, passwordChanged: false, remote: null, unlocked: Boolean(material) };
                    }
                    return this.syncStatus().vault;
                }
                const meta = inspectKeyVaultDoc(remote);
                const matches = materialMatchesDoc(material, remote);
                if (!matches) {
                    this.vaultState = {
                        ...this.vaultState,
                        busy: false,
                        unlocked: false,
                        hasRemote: true,
                        remote: meta,
                        passwordChanged: Boolean(material),
                        needsUnlock: meta.count > 0,
                        error: '',
                    };
                    return this.syncStatus().vault;
                }
                // Matching cached non-extractable CryptoKey: decrypt & sync bidirectionally.
                const { keys: remoteKeys } = await openKeyVault(remote, material);
                const localKeys = cleanVaultKeys(this.keyStore.load());
                const remoteNewer = remote.updatedAt > lastVaultAt;
                const localDirty = this.vaultDirtyEngines.size > 0 || this.vaultState.pendingPush;
                if (remoteNewer && !localDirty) {
                    const same = JSON.stringify(Object.entries(localKeys).sort()) === JSON.stringify(Object.entries(remoteKeys).sort());
                    if (!same) await applyVaultKeys(this, remoteKeys, { replace: lastVaultAt > 0 });
                    readSyncMemory(this, { ...readSyncMemory(this), vaultAt: remote.updatedAt });
                    this.vaultState = { busy: false, unlocked: true, hasRemote: true, needsUnlock: false, passwordChanged: false, pendingPush: false, error: '', syncedAt: remote.updatedAt, remote: meta };
                } else if (enabled && !pullOnly && (localDirty || (remoteNewer && localDirty))) {
                    let target = localKeys;
                    if (remoteNewer) {
                        target = { ...remoteKeys };
                        for (const engine of this.vaultDirtyEngines) {
                            if (Object.hasOwn(localKeys, engine)) target[engine] = localKeys[engine];
                            else delete target[engine];
                        }
                        await applyVaultKeys(this, target, { replace: true });
                    }
                    const doc = await sealKeyVault(target, material, { device: syncDeviceId(this), deviceName: this.syncDeviceName || '' });
                    await this.syncFiles.write(KEY_VAULT_FILE, JSON.stringify(doc));
                    readSyncMemory(this, { ...readSyncMemory(this), vaultAt: doc.updatedAt });
                    this.vaultDirtyEngines.clear();
                    this.vaultState = { busy: false, unlocked: true, hasRemote: true, needsUnlock: false, passwordChanged: false, pendingPush: false, error: '', syncedAt: doc.updatedAt, remote: inspectKeyVaultDoc(parseKeyVault(doc)) };
                } else {
                    this.vaultState = { busy: false, unlocked: true, hasRemote: true, needsUnlock: false, passwordChanged: false, pendingPush: localDirty, error: '', syncedAt: Math.max(lastVaultAt, remote.updatedAt), remote: meta };
                }
                return this.syncStatus().vault;
            } catch (error) {
                this.vaultState = { ...this.vaultState, busy: false, error: error?.message || '加密密钥同步失败' };
                return this.syncStatus().vault;
            } finally {
                this.vaultRunning = null;
                if (!this.closed) this.emit('sync', this.syncStatus());
            }
        })();
        return this.vaultRunning;
    }
    /** Syncs soon (changes come in bursts: a chat reply is several writes). */
    scheduleSync(delay = 4000) {
        if (this.backupRestoring) return;
        if (!this.settings.sync.enabled || !this.syncFiles || this.closed) return;
        clearTimeout(this.syncTimer);
        this.syncState.pending = true;
        if (this.syncState.busy) return;
        this.syncTimer = setTimeout(() => { this.syncNow().catch(() => {}); }, delay);
    }
    /** Deletes the phone's copy in the tavern (this device keeps everything); the next sync starts from scratch. */
    async clearSyncFiles() {
        this.assertOpen();
        if (!this.syncFiles) throw Error('在酒馆里打开小手机时才能删除酒馆里的那份');
        if (this.syncState.running) await this.syncState.running.catch(() => {});
        if (this.vaultRunning) await this.vaultRunning.catch(() => {});
        clearTimeout(this.syncTimer);
        clearTimeout(this.vaultTimer);
        const removed = await removeSync(this.syncFiles);
        readSyncMemory(this, {});
        this.syncState = { ...this.syncState, pending: false, error: '', lastAt: 0, remote: null, lastResult: null };
        this.vaultState = { ...this.vaultState, busy: false, hasRemote: false, needsUnlock: false, passwordChanged: false, pendingPush: false, remote: null, syncedAt: 0, error: '' };
        this.emit('sync', this.syncStatus());
        return removed;
    }
    /** One sync with the tavern: takes what changed there, writes what changed here. */
    async syncNow({ deviceName = '' } = {}) {
        this.assertOpen();
        if (this.backupRestoring) { await this.backupRestoring; return this.syncNow({ deviceName }); }
        if (!this.syncFiles) throw Error('在酒馆里打开小手机时才能保存到酒馆');
        if (this.syncState.busy) return this.syncState.running;
        clearTimeout(this.syncTimer);
        const stores = {
            read: async part => part === 'bookshelf' ? this.syncBookshelfRows() : part === 'paint' ? (await this.paintRows()).filter(work => !tooBigToSync(work)) : PART_KINDS[part] ? this.partRows(part) : part === 'chats' ? this.chats.exportThreads() : part === 'recordings' ? this.chats.exportRecordings() : part === 'moments' ? this.moments.exportPosts() : part === 'memories' ? this.exportChatMemories() : part === 'assistant' ? this.exportAssistantThreads() : (await this.library.exportRows([part]))[part],
            write: async (part, items, options) => {
                if (part === 'chats') await this.chats.importThreads(items, options);
                else if (part === 'recordings') await this.chats.importRecordings(items, options);
                else if (part === 'moments') await this.moments.importPosts(items, options);
                else if (part === 'memories') await this.importChatMemories(items, { ...options, notifySync: false });
                else if (part === 'assistant') await this.importAssistantThreads(items, { ...options, notifySync: false });
                else if (part === 'bookshelf') await this.putBookshelfSyncRows(items, options);
                else if (part === 'paint') {
                    // What came from the tavern is a file of layers: opened before the store's transaction starts.
                    const opened = await Promise.all(items.map(async row => row.blob ? { ...row, ...withBlobs(JSON.parse(await row.blob.text())), blob: undefined } : row));
                    await this.paintWorks.importWorks(opened, { ...options, skip: tooBigToSync });
                }
                else if (PART_KINDS[part]) await this.putPartRows(part, items, options);
                else await this.library.importRows({ [part]: items }, options);
            },
            fileBlob: async (part, row) => {
                if (part === 'bookshelf') return row.blob || (await this.bookshelf.files.get(row.id))?.blob || null;
                if (part !== 'paint') return row.blob;
                const work = await this.paintWorks.get(row.id);
                return new Blob([await rowJSON({ thumb: work?.thumb ?? row.thumb, layers: work?.layers || [] })], { type: 'application/json' });
            },
        };
        this.syncState = { ...this.syncState, busy: true, pending: false, error: '' };
        this.emit('sync', this.syncStatus());
        this.syncState.running = (async () => {
            try {
                const syncParts = this.settings.sync.phoneAppearance ? [...Object.keys(SYNC_PARTS), 'phone'] : Object.keys(SYNC_PARTS);
                const result = await runSync({ stores, files: this.syncFiles, memory: readSyncMemory(this), readGone: () => readSyncMemory(this).gone, readRestores: () => readSyncMemory(this).restores,
                    onRevived: (revived, gone, observedRevived) => { const current = readSyncMemory(this); readSyncMemory(this, { ...current, revived: joinGone([current.revived, revived]), gone: joinGone([current.gone, gone]), observedRevived }); },
                    onPartApplied: (part, versions) => { const current = readSyncMemory(this); readSyncMemory(this, { ...current, revived: joinGone([current.revived, { [part]: versions }]) }); },
                    device: syncDeviceId(this), deviceName: deviceName || this.syncDeviceName || '', parts: syncParts });
                // Deletions made while it ran are kept too.
                const prevMem = readSyncMemory(this);
                readSyncMemory(this, { ...result.memory, ...(prevMem.vaultAt ? { vaultAt: prevMem.vaultAt } : {}), gone: joinGone([result.memory.gone, prevMem.gone]), revived: joinGone([result.memory.revived, prevMem.revived]) });
                const preferences = [...result.pulled, ...result.merged].some(p => p === 'photos' || p === 'phone') ? await this.getPhone() : null;
                this.syncState = { ...this.syncState, error: '', lastAt: Date.now(), remote: result.remote, lastResult: { pulled: result.pulled, pushed: result.pushed, merged: result.merged } };
                // Only these refresh notifications came from syncing. User writes during network waits stay dirty.
                for (const part of [...result.pulled, ...result.merged]) {
                    if (part === 'vibes') await this.loadVibes();
                    if (part === 'references') await this.loadReferences();
                    this.syncApplying = true;
                    try {
                        if (part === 'chats' || part === 'recordings') this.emit('chat', { threadId: '' });
                        else if (part === 'moments') this.emit('moments', {});
                        else if (part === 'memories') this.emit('memory', { threadId: '', reset: true });
                        else if (part === 'assistant') this.emit('assistant', { threadId: '', restored: true });
                        else if (part === 'vibes') this.emit('draw', { vibes: true });
                        else if (part === 'references' || part === 'phone') {}
                        else if (PART_KINDS[part] || part === 'paint' || part === 'bookshelf') this.partsChanged(part);
                        else this.emit('library', { collection: part });
                    } finally { this.syncApplying = false; }
                }
                if (preferences) {
                    this.player.setVolume(preferences.volume);
                    this.syncApplying = true;
                    try { this.emit('phone', { preferences }); } finally { this.syncApplying = false; }
                }
                // Check / sync encrypted key vault safely without failing data sync.
                await this.syncKeyVaultNow({ pullOnly: !this.settings.sync.keyVault }).catch(() => {});
                return clone(result);
            } catch (error) {
                this.syncState = { ...this.syncState, busy: false, error: error.message || '同步失败' };
                throw error;
            } finally {
                this.syncApplying = false;
                this.syncState.busy = false;
                delete this.syncState.running;
                if (this.syncState.pending) this.scheduleSync(200);
                this.emit('sync', this.syncStatus());
            }
        })();
        return this.syncState.running;
    }
}

export function installSyncAndBackup(Backend) {
    for (const key of Object.getOwnPropertyNames(SyncAndBackupMethods.prototype)) {
        if (key === 'constructor') continue;
        Object.defineProperty(Backend.prototype, key, Object.getOwnPropertyDescriptor(SyncAndBackupMethods.prototype, key));
    }
}

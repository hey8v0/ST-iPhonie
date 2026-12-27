// 音效库 in the backend (core/backend.js): shipped sound pack, user/ElevenLabs sounds, missing-sound tracking,
// ElevenLabs sound-effect generation takes, and sound-pack import/export. Methods of TTSBackend kept in a module
// of their own (installSounds puts them on its prototype, matching backend-wardrobe.js and backend-song.js).
import { ownBlob } from './compat.js';
import { normalizeSounds, soundRow, readPack, missingKey, soundName, packRows, PACK_FORMAT, SOUND_LIMITS, SOUND_KINDS, normalizeSfx, SFX_MODELS, SFX_FORMATS, SFX_LIMITS } from './sounds.js';

class SoundMethods {
    saveSounds(patch) {
        const next = this.getState(), allowed = ['enabled', 'tagMode', 'ambienceVolume', 'sfxVolume', 'vary', 'tapOnly', 'generate', 'versions', 'pack', 'packHidden', 'groups', 'groupOf', 'order', 'make'];
        next.sounds = normalizeSounds({ ...next.sounds, ...Object.fromEntries(Object.entries(patch || {}).filter(([key]) => allowed.includes(key))) });
        return this.save(next).sounds;
    }
    /** The shipped pack, read once (none when the plugin has no sounds folder or it cannot be read). */
    packAll() {
        if (!this.soundPack) return Promise.resolve([]);
        this.packLoad ||= this.assetFetch(new URL('pack.json', this.soundPack).href).then(r => r.ok ? r.json() : null).then(pack => packRows(pack, this.soundPack)).catch(() => { this.packLoad = null; return []; });
        return this.packLoad;
    }
    /** The shipped sounds in use: none while the pack is off, and not the ones taken out. */
    async packSounds() {
        const s = this.settings.sounds;
        if (s.pack === false) return [];
        const hidden = new Set(s.packHidden || []);
        return (await this.packAll()).filter(r => !hidden.has(r.id));
    }
    /** The sound library without the audio: the user's own and ElevenLabs-made ones newest first, then the shipped pack. */
    async listSounds() { return [...(await this.sounds.list('sound')).map(({ blob, kind, ...row }) => row), ...(await this.packSounds()).map(({ url, ...row }) => row)]; }
    async soundBlob(id) {
        if (String(id).startsWith('pack:')) {
            const row = (await this.packAll()).find(r => r.id === id);
            if (!row) return null;
            const r = await this.assetFetch(row.url);
            if (!r.ok) throw Error('读不到自带的声音（' + r.status + '）');
            return r.blob();
        }
        const row = await this.sounds.get(id); return row?.kind === 'sound' ? row.blob : null;
    }
    /** How many of the shipped sounds there are, and how many were taken out. */
    async packInfo() { const all = await this.packAll(); return { names: new Set(all.map(r => r.type + '|' + r.name)).size, count: all.length, hidden: (this.settings.sounds.packHidden || []).length }; }
    /** Adds sounds: each {name, type, layer, strength, source, describe, seconds, blob}. The names they answer are no longer missing. */
    async addSounds(list) {
        this.assertOpen();
        const at = Date.now(), rows = (Array.isArray(list) ? list : [list]).map((value, i) => {
            const row = soundRow(value);
            if (!row.name) throw Error('给声音起个名字');
            // Files selected in the phone iframe belong to another window: core/compat.js ownBlob.
            let blob;
            try { blob = ownBlob(value?.blob); }
            catch { throw Error(`「${row.name}」不是能用的音频文件`); }
            if (!blob.size) throw Error(`「${row.name}」不是能用的音频文件`);
            if (blob.size > SOUND_LIMITS.file) throw Error(`「${row.name}」太大了（单个声音最多 ${SOUND_LIMITS.file / 1024 / 1024} MB）`);
            const type = String(blob.type || '').toLowerCase();
            if (type && !type.startsWith('audio/') && !['application/octet-stream', 'video/webm', 'video/ogg'].includes(type)) throw Error(`「${row.name}」不是音频文件`);
            return { ...row, id: crypto.randomUUID(), kind: 'sound', at: at + i, mime: type.startsWith('audio/') ? type : 'audio/mpeg', size: blob.size, blob };
        });
        if (!rows.length) return [];
        await this.sounds.put(rows);
        for (const key of new Set(rows.map(r => missingKey(r.type, r.name)))) await this.sounds.remove(key);
        this.emit('sounds', {});
        return rows.map(({ blob, kind, ...row }) => row);
    }
    /** Renames or re-sorts a sound: name, type, layer, strength, describe. */
    async updateSound(id, patch = {}) {
        const allowed = ['name', 'type', 'layer', 'strength', 'describe'];
        if (String(id).startsWith('pack:')) throw Error('自带的声音不能改：可以删掉它，再自己传一个');
        const row = await this.sounds.change(id, doc => {
            if (doc.kind !== 'sound') throw Error('这个声音已经不在了');
            const next = soundRow({ ...doc, ...Object.fromEntries(Object.entries(patch || {}).filter(([key]) => allowed.includes(key))) });
            if (!next.name) throw Error('给声音起个名字');
            Object.assign(doc, next);
        });
        await this.sounds.remove(missingKey(row.type, row.name));
        this.emit('sounds', {});
        const { blob, kind, ...rest } = row;
        return rest;
    }
    async deleteSounds(ids) {
        const list = [...new Set((Array.isArray(ids) ? ids : [ids]).map(String).filter(Boolean))];
        // A shipped sound is only taken out of use (it can come back); the others are deleted.
        const pack = list.filter(id => id.startsWith('pack:'));
        if (pack.length) this.saveSounds({ packHidden: [...(this.settings.sounds.packHidden || []), ...pack] });
        for (const id of list) if (!id.startsWith('pack:')) await this.sounds.remove(id);
        this.noteGone('sounds', list.filter(id => !id.startsWith('pack:')));
        if (list.length) this.emit('sounds', {});
        return list.length;
    }
    /** 缺的声音: {type, name, describe, count, at}, the most recent first. */
    async soundMissing() { return (await this.sounds.list('missing')).map(({ kind, id, ...row }) => row); }
    async noteMissing({ type, name, describe = '' } = {}) {
        name = soundName(name);
        if (!name || !SOUND_KINDS.includes(type)) return;
        const id = missingKey(type, name), old = await this.sounds.get(id);
        await this.sounds.put([{ id, kind: 'missing', type, name, describe: String(describe || old?.describe || '').slice(0, 200), count: (old?.count || 0) + 1, at: Date.now() }], { keep: 60 });
        this.emit('sounds', { missing: true });
    }
    async dismissMissing(type, name) { await this.sounds.remove(missingKey(type, name)); this.emit('sounds', { missing: true }); }
    /** Has ElevenLabs make a sound from an English description and keeps it (an ambience loops: about 22 seconds). */
    async generateSound({ name, type = 'sfx', describe = '' } = {}, signal) {
        this.assertOpen();
        if (!this.providers.currentKey('eleven')) throw Error('要先在引擎 App 里填 ElevenLabs 的密钥，才能生成音效');
        const text = String(describe || '').trim();
        if (!/[a-z]/i.test(text)) throw Error('写一句英文描述（比如 heavy wooden door knock），ElevenLabs 才知道做什么声音');
        const ambience = type === 'ambience', o = normalizeSfx(this.settings.sounds.make);
        // (A loop is never WAV: an ambience made this way is MP3 at the quality chosen, or plain MP3.)
        const format = ambience && SFX_FORMATS[o.format].noLoop ? SFX_FORMATS.mp3.id : SFX_FORMATS[o.format].id;
        const blob = await this.providers.soundEffect({ text, loop: ambience, seconds: ambience ? 22 : 0, model: SFX_MODELS[o.model], influence: o.influence, format }, signal);
        this.ledger.sfx();
        const [row] = await this.addSounds([{ name, type, layer: 'bed', source: 'eleven', describe: text, blob }]);
        return row;
    }
    /**
     * 「ElevenLabs 做一个声音」 (0.9.37): one take with the page's options, not kept until the user keeps it.
     * text: the English prompt (the page has the text model write it when 改写 is on). Answers {blob, cost, text}.
     */
    async makeSoundTake({ text = '', model, loop, seconds, influence, format } = {}, signal) {
        this.assertOpen();
        if (!this.providers.currentKey('eleven')) throw Error('要先在引擎 App 里填 ElevenLabs 的密钥，才能生成音效');
        const prompt = String(text || '').trim().slice(0, SFX_LIMITS.text);
        if (!/[a-z]/i.test(prompt)) throw Error('要一句英文描述：写英文，或者打开「改写」让小手机的文字模型翻成英文');
        const o = normalizeSfx({ model, loop, seconds, influence, format });
        const take = await this.providers.soundEffectTake({ text: prompt, model: SFX_MODELS[o.model], loop: o.loop, seconds: o.seconds, influence: o.influence, format: SFX_FORMATS[o.format].id }, signal);
        this.ledger.sfx();
        return { blob: take.blob, cost: take.cost, text: prompt };
    }
    /** A take the user keeps: into the library as an ElevenLabs sound, under its name and kind. */
    async keepSoundTake({ name, type = 'sfx', layer = 'bed', describe = '', blob } = {}) {
        if (!(blob instanceof Blob) && typeof blob?.arrayBuffer !== 'function') throw Error('这个版本已经不在了');
        const [row] = await this.addSounds([{ name, type, layer: type === 'ambience' && layer === 'dot' ? 'dot' : 'bed', source: 'eleven', describe: String(describe || '').slice(0, SFX_LIMITS.text), blob }]);
        return row;
    }
    /** 导出音效包: the chosen sounds (all when none are named) in one file to share. */
    async exportSounds(ids = null, name = '') {
        const wanted = Array.isArray(ids) && ids.length ? new Set(ids) : null;
        // Only the user's own and ElevenLabs-made sounds: everyone has the shipped pack.
        const rows = (await this.sounds.list('sound')).filter(r => !wanted || wanted.has(r.id)).reverse();
        if (!rows.length) throw Error('还没有声音可以导出');
        const sounds = [];
        for (const r of rows) sounds.push({ ...soundRow(r), mime: r.mime, data: await this.base64(r.blob) });
        return new Blob([JSON.stringify({ format: PACK_FORMAT, version: 1, name: String(name || '').slice(0, 60), at: Date.now(), sounds })], { type: 'application/json' });
    }
    /** 导入音效包: adds the pack's sounds (one already here, same name, kind and size, is skipped). source: who made them (自带 for the shipped pack). */
    async importSounds(file, { source = '' } = {}) {
        const pack = readPack(typeof file === 'string' ? file : await file.text());
        const have = new Set((await this.sounds.list('sound')).map(r => [r.type, r.name, r.layer, r.size].join('|')));
        const add = [];
        for (const s of pack.sounds) {
            let bytes;
            try { bytes = Uint8Array.from(atob(s.data), c => c.charCodeAt(0)); } catch { continue; }
            const key = [s.type, s.name, s.layer, bytes.length].join('|');
            if (have.has(key)) continue;
            have.add(key);
            add.push({ ...s, ...(source ? { source } : {}), blob: new Blob([bytes], { type: s.mime }) });
        }
        await this.addSounds(add);
        return { added: add.length, skipped: pack.sounds.length - add.length, name: pack.name };
    }
}

export function installSounds(Backend) {
    for (const key of Object.getOwnPropertyNames(SoundMethods.prototype)) {
        if (key === 'constructor') continue;
        Object.defineProperty(Backend.prototype, key, Object.getOwnPropertyDescriptor(SoundMethods.prototype, key));
    }
}

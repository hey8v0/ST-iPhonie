// NovelAI Vibe 管理、导入导出与编码 in the backend (core/backend.js).
// Methods of TTSBackend kept in a dedicated module (installVibes puts them on its prototype).
import { normalizeVibeSettings } from './draw.js';
import {
    vibeKey, vibeMode, vibeReady, readVibeFile, imageVibe, encodingVibe, mergeVibe, encodingFor,
    withEncoding, vibeSummary, vibeParameters, rawVibeParameters, encodingsOnly, embedVibeFile,
    embeddedVibeFile, singleFile, bundleFile, chatu8File, extracted as vibeExtracted,
    strength as vibeStrength, MAX_FREE_VIBES,
} from './vibes.js';

const clone = value => structuredClone(value);

/** A small JPEG data URI of a base64 picture, for the vibe list; '' where pictures cannot be drawn (no canvas). */
async function vibeThumbnail(base64) {
    try {
        if (typeof createImageBitmap !== 'function' || !globalThis.document?.createElement) return '';
        const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), c => c.charCodeAt(0))]));
        const scale = Math.min(1, 256 / Math.max(bitmap.width, bitmap.height)), canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height); bitmap.close?.();
        return canvas.toDataURL('image/jpeg', 0.82);
    } catch { return ''; }
}

/**
 * A vibe's picture kept small: the long side at most 1024px, as JPEG. The picture is only sent again to encode it for
 * another model or 提取信息量 (encodings already made are kept as they are), and a full-size PNG kept as base64 took
 * 1–2 MB a vibe. Returns the base64 unchanged when it is small already, when this one is not smaller, or without a canvas.
 */
async function smallVibeImage(base64) {
    try {
        if (!base64 || base64.length < 300 * 1024 || typeof createImageBitmap !== 'function' || !globalThis.document?.createElement) return base64;
        const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), c => c.charCodeAt(0))]));
        const scale = Math.min(1, 1024 / Math.max(bitmap.width, bitmap.height)), canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        const g = canvas.getContext('2d');
        g.fillStyle = '#fff'; g.fillRect(0, 0, canvas.width, canvas.height);
        g.drawImage(bitmap, 0, 0, canvas.width, canvas.height); bitmap.close?.();
        const small = canvas.toDataURL('image/jpeg', 0.92).replace(/^data:[^,]*,/, '');
        return small && small.length < base64.length * 0.8 ? small : base64;
    } catch { return base64; }
}

/** A vibe's picture as V3 takes it: fitted whole into 448×448 on black, as a PNG. Unchanged where there is no canvas. */
async function rawVibeImage(base64) {
    try {
        if (typeof createImageBitmap !== 'function' || !globalThis.document?.createElement) return base64;
        const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), c => c.charCodeAt(0))]));
        const canvas = document.createElement('canvas'), g = canvas.getContext('2d'), scale = Math.min(448 / bitmap.width, 448 / bitmap.height), w = bitmap.width * scale, h = bitmap.height * scale;
        canvas.width = canvas.height = 448;
        g.fillStyle = '#000'; g.fillRect(0, 0, 448, 448);
        g.drawImage(bitmap, (448 - w) / 2, (448 - h) / 2, w, h); bitmap.close?.();
        return canvas.toDataURL('image/png').replace(/^data:[^,]*,/, '');
    } catch { return base64; }
}

class VibeMethods {
    async loadVibes() { const rows = await this.library.listVibes(); this.vibes = new Map(rows.map(row => [row.id, { ...row.meta, id: row.id, name: row.name }])); }
    listVibes() { return [...this.vibes.values()].map(clone); }
    async vibeDoc(id) {
        const row = await this.library.getVibe(id);
        if (!row) throw Error('这个 Vibe 已经不在了');
        try { return JSON.parse(await row.blob.text()); } catch { throw Error('这个 Vibe 的数据坏了，请删掉重新导入'); }
    }
    async changeVibe(id, change, { allowNew = false } = {}) {
        this.vibeChanges ||= new Map();
        const prior = this.vibeChanges.get(id) || Promise.resolve();
        const task = prior.catch(() => {}).then(async () => this.storeVibe(await change(allowNew && !this.vibes.has(id) ? null : await this.vibeDoc(id))));
        this.vibeChanges.set(id, task);
        try { return await task; } finally { if (this.vibeChanges.get(id) === task) this.vibeChanges.delete(id); }
    }
    /** Import and editing share one queue per Vibe, including its first creation. */
    async mergeImportedVibe(doc) {
        let added = false;
        await this.changeVibe(doc.id, latest => {
            added = !latest;
            return latest ? mergeVibe(latest, doc) : doc;
        }, { allowNew: true });
        return added;
    }
    /** Swappable in tests (no canvas there). */
    shrinkVibeImage(base64) { return smallVibeImage(base64); }
    async storeVibe(doc) {
        if (!doc.thumbnail && doc.image) { const thumb = await vibeThumbnail(doc.image); if (thumb) doc = { ...doc, thumbnail: thumb }; }
        // The picture is kept small; the vibe keeps its id (taken from the picture it was made from), so groups and
        // a later import of the same picture still find it.
        if (doc.image) { const small = await this.shrinkVibeImage(doc.image); if (small !== doc.image) doc = { ...doc, image: small }; }
        const summary = vibeSummary(doc);
        await this.library.saveVibe({ id: doc.id, name: doc.name, meta: summary, blob: new Blob([JSON.stringify(doc)], { type: 'application/json' }) });
        this.vibes.set(doc.id, summary);
        this.emit('draw', { vibes: true });
        return summary;
    }
    /**
     * Imports vibe files (.naiv4vibe, .naiv4vibebundle, 智绘姬 exports, which 全部导出 writes too) and pictures. A vibe
     * already saved gains what it lacked (encodings, image); groups in the files become groups here.
     * {added, updated, groups, errors: [{name, message}]}.
     */
    async importVibes(files) {
        this.assertOpen();
        const result = { added: 0, updated: 0, groups: 0, errors: [] }, groups = [];
        for (const file of [...(files || [])]) {
            const name = String(file?.name || 'vibe');
            try {
                // By how the name ends: x.naiv4vibebundle.png is a picture with a vibe in it.
                const picture = !/\.naiv4vibe(bundle)?$/i.test(name) && (/^image\//.test(file.type || '') || /\.(png|jpe?g|webp|avif|gif)$/i.test(name));
                const carried = picture ? await embeddedVibeFile(await file.arrayBuffer()).catch(() => null) : null;
                const found = picture && !carried ? { vibes: [await imageVibe(name, await this.base64(file), '', this.settings.draw.params.model)], groups: [] } : await readVibeFile(name, carried || await file.text());
                for (const doc of found.vibes) {
                    if (await this.mergeImportedVibe(doc)) result.added++; else result.updated++;
                }
                groups.push(...found.groups);
            } catch (error) { result.errors.push({ name, message: error.message }); }
        }
        if (groups.length) {
            const next = this.getState(), taken = new Set(next.draw.vibe.groups.map(g => g.name));
            for (const group of groups) {
                const same = next.draw.vibe.groups.some(g => g.name === group.name && JSON.stringify(g.items.map(i => [i.vibe, i.strength])) === JSON.stringify(group.items.map(i => [i.id, i.strength])));
                if (same) continue;
                // A group of that name left empty (its vibes were deleted, to import them again): fill it rather than make a copy.
                const empty = next.draw.vibe.groups.find(g => g.name === group.name && !g.items.length);
                if (empty) { empty.items = group.items.map(i => ({ vibe: i.id, strength: i.strength })); result.groups++; continue; }
                let name = group.name, n = 1;
                while (taken.has(name)) name = `${group.name} (${++n})`;
                taken.add(name);
                next.draw.vibe.groups.push({ id: crypto.randomUUID(), name, items: group.items.map(i => ({ vibe: i.id, strength: i.strength })) });
                result.groups++;
            }
            next.draw.vibe = normalizeVibeSettings(next.draw.vibe);
            this.save(next);
        }
        this.emit('draw', { vibes: true });
        return result;
    }
    /** Makes the pictures of the vibes saved before small (see smallVibeImage): {count, before, after} in bytes. */
    async compactVibes() {
        this.assertOpen();
        const rows = await this.library.listVibes();
        let count = 0;
        for (const row of rows) {
            const doc = await this.vibeDoc(row.id);
            if (!doc.image) continue;
            const small = await this.shrinkVibeImage(doc.image);
            if (small === doc.image) continue;
            await this.changeVibe(row.id, latest => ({ ...latest, image: latest.image === doc.image ? small : latest.image }));
            count++;
        }
        const total = list => list.reduce((n, row) => n + (row.size || 0), 0);
        this.emit('draw', { vibes: true });
        return { count, before: total(rows), after: total(await this.library.listVibes()) };
    }
    /** A picture (PNG, as a Blob) with the vibes of exportVibes' target inside, where NovelAI's app reads them: {name, blob}. */
    async embedVibes(target, picture, name = '') {
        const file = await this.exportVibes(target), text = await file.blob.text();
        const stem = String(name || '').replace(/\.[^.]+$/, '') || file.name.replace(/\.[^.]+$/, '');
        return { name: `${stem}.${target.group ? 'naiv4vibebundle' : 'naiv4vibe'}.png`, blob: new Blob([embedVibeFile(await picture.arrayBuffer(), text)], { type: 'image/png' }) };
    }
    /** Vibes read from a picture's parameters (they are encodings there): kept, and used as a group, or added to the group in use. */
    async importPictureVibes(list, { model, name = '读入的 Vibe', append = false } = {}) {
        this.assertOpen();
        const items = [];
        if (!vibeKey(model)) model = 'nai-diffusion-4-5-full';
        for (const [i, v] of (list || []).entries()) {
            const doc = await encodingVibe(`${name} ${i + 1}`, v.encoding, model, v.ie, v.strength);
            await this.mergeImportedVibe(doc);
            items.push({ vibe: doc.id, strength: vibeStrength(v.strength) });
        }
        if (!items.length) return null;
        const next = this.getState(), v = next.draw.vibe, using = append && v.use.kind === 'group' ? v.groups.find(g => g.id === v.use.id) : null;
        if (using) { for (const item of items) if (!using.items.some(x => x.vibe === item.vibe)) using.items.push(item); }
        else {
            const taken = new Set(v.groups.map(g => g.name));
            let groupName = name, n = 1;
            while (taken.has(groupName)) groupName = `${name} (${++n})`;
            const id = crypto.randomUUID();
            v.groups.push({ id, name: groupName, items });
            v.use = { kind: 'group', id };
        }
        v.enabled = true;
        next.draw.vibe = normalizeVibeSettings(v);
        this.save(next);
        this.emit('draw', { vibes: true });
        return items.length;
    }
    /** Renames a vibe, sets its own strength (used when it is used alone, and as the default when added to a group) or its 提取信息量. */
    async updateVibe(id, patch = {}) {
        const summary = await this.changeVibe(id, async doc => {
            if ('name' in patch) { const name = String(patch.name || '').trim().slice(0, 80); if (!name) throw Error('请填写 Vibe 名字'); doc.name = name; }
            if ('strength' in patch) doc.importInfo.strength = vibeStrength(patch.strength, doc.importInfo.strength);
            if ('ie' in patch && vibeExtracted(patch.ie) !== doc.importInfo.information_extracted) {
                // Without its picture a vibe has only the encodings it came with.
                if (!doc.image) throw Error('这个 Vibe 没有原图，不能改提取信息量');
                doc.importInfo.information_extracted = vibeExtracted(patch.ie); doc.importInfo.picked = true;
            }
            return doc;
        });
        this.emit('draw', { vibes: true });
        return clone(summary);
    }
    /** Deletes a vibe, and takes it out of every group (and out of use). */
    async deleteVibe(id) { await this.deleteVibes([id]); }
    /** Deletes several vibes at once (one save, one redraw). Returns how many were deleted. */
    async deleteVibes(ids) {
        this.assertOpen();
        const gone = new Set([...(ids || [])].map(String).filter(id => this.vibes.has(id)));
        if (gone.size) this.assertImageIdle('删除 Vibe');
        for (const id of gone) { await this.library.deleteVibe(id); this.vibes.delete(id); }
        this.noteGone('vibes', [...gone]);
        const next = this.getState(), v = next.draw.vibe;
        for (const group of v.groups) group.items = group.items.filter(item => !gone.has(item.vibe));
        if (v.use.kind === 'vibe' && gone.has(v.use.id)) v.use = { kind: '', id: '' };
        this.save(next);
        this.emit('draw', { vibes: true });
        return gone.size;
    }
    /**
     * A file to save: {vibe: id} → .naiv4vibe; {group: id} → .naiv4vibebundle; {all: true} → everything, in the 智绘姬 form.
     * encodings: without the pictures, only what the model in use needs (it cannot be encoded again for anything else).
     */
    async exportVibes(target = {}) {
        const safe = name => String(name).replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60) || 'vibe';
        const asked = async doc => {
            if (!target.encodings) return doc;
            const only = await encodingsOnly(doc, this.settings.draw.params.model);
            if (!only) throw Error(`「${doc.name}」还没有当前模型和提取信息量的编码：先用它画一张，或者换成有编码的模型`);
            return only;
        };
        if (target.vibe) { const doc = await asked(await this.vibeDoc(target.vibe)); // Not marked as JSON: saving would add .json after .naiv4vibe.
            return { name: safe(doc.name) + '.naiv4vibe', blob: new Blob([singleFile(doc)], { type: 'application/octet-stream' }) }; }
        if (target.group) {
            const group = this.settings.draw.vibe.groups.find(g => g.id === target.group);
            if (!group) throw Error('这个 Vibe 组已经不在了');
            const entries = [];
            for (const item of group.items) if (this.vibes.has(item.vibe)) entries.push({ doc: await asked(await this.vibeDoc(item.vibe)), strength: item.strength });
            if (!entries.length) throw Error('这个组里没有 Vibe');
            return { name: safe(group.name) + '.naiv4vibebundle', blob: new Blob([bundleFile(entries)], { type: 'application/octet-stream' }) };
        }
        const docs = new Map();
        for (const id of this.vibes.keys()) docs.set(id, await this.vibeDoc(id));
        if (!docs.size) throw Error('还没有 Vibe');
        const groups = this.settings.draw.vibe.groups.map(g => ({ name: g.name, items: g.items.map(i => ({ id: i.vibe, strength: i.strength })) }));
        return { name: `vibes-${new Date().toISOString().slice(0, 10)}.json`, blob: new Blob([chatu8File(groups, docs)], { type: 'application/json' }) };
    }
    /**
     * The vibes a picture with this model would use (see VibePlan in ui/backend-client.d.ts). The free-tier guard keeps
     * the first four; a vibe without an encoding for the model is encoded first (2 Anlas), or left out without a picture.
     * V3 takes the pictures themselves: nothing is encoded, and a vibe without its picture is left out. One switched off
     * in its group is not used.
     */
    vibePlan(model) {
        const v = this.settings.draw.vibe, mode = vibeMode(model), empty = { on: false, model: !!mode, used: [], skipped: [], over: 0, encode: 0, extra: 0 };
        if (!v.enabled || !v.use.kind) return empty;
        const items = v.use.kind === 'group' ? (v.groups.find(g => g.id === v.use.id)?.items || []).filter(i => i.enabled !== false).map(i => ({ id: i.vibe, strength: i.strength }))
            : [{ id: v.use.id, strength: this.vibes.get(v.use.id)?.strength ?? 0.6 }];
        const key = vibeKey(model), used = [], skipped = [];
        for (const item of items) {
            const s = this.vibes.get(item.id);
            if (!s) { skipped.push({ name: '已删除的 Vibe', why: 'missing' }); continue; }
            if (!mode) { skipped.push({ name: s.name, why: 'model' }); continue; }
            if (mode === 'raw') { if (s.image) used.push({ id: item.id, name: s.name, strength: item.strength, encode: false }); else skipped.push({ name: s.name, why: 'no-encoding' }); continue; }
            const encoded = vibeReady(s, key);
            if (!encoded && !s.image) { skipped.push({ name: s.name, why: 'no-encoding' }); continue; }
            used.push({ id: item.id, name: s.name, strength: item.strength, encode: !encoded });
        }
        if (used.length > 16) used.length = 16;
        const over = this.settings.draw.guard ? Math.max(0, used.length - MAX_FREE_VIBES) : 0;
        if (over) used.length = MAX_FREE_VIBES;
        return { on: true, model: !!mode, used, skipped, over, encode: used.filter(u => u.encode).length, extra: Math.max(0, used.length - MAX_FREE_VIBES) };
    }
    /** What a picture sends for its vibes: the encodings (encoded first where missing), or on V3 the pictures themselves. */
    async vibeFields(used, model, signal) {
        const normalize = this.settings.draw.vibe.normalize !== false;
        if (vibeMode(model) === 'raw') {
            const list = [];
            for (const u of used) { const doc = await this.vibeDoc(u.id); list.push({ image: await rawVibeImage(doc.image), ie: doc.importInfo.information_extracted, strength: u.strength }); }
            return rawVibeParameters(list, normalize);
        }
        return vibeParameters(await this.vibeEncodings(used, model, signal), normalize);
    }
    /** The encodings to send, encoding (and keeping) those missing for the model first. */
    async vibeEncodings(used, model, signal) {
        const key = vibeKey(model), list = [];
        for (const u of used) {
            let doc = await this.vibeDoc(u.id), encoding = encodingFor(doc, key);
            if (!encoding) {
                this.novelai.relay = this.settings.draw.relay.url;
                encoding = await this.novelai.encodeVibe(doc.image, model, doc.importInfo.information_extracted, signal);
                this.spentAnlas();
                const ie = doc.importInfo.information_extracted;
                await this.changeVibe(u.id, latest => withEncoding(latest, key, ie, encoding));
                if (this.subscription) this.subscription.checkedAt = 0;
                this.emit('draw', { vibes: true });
            }
            list.push({ encoding, strength: u.strength });
        }
        return list;
    }
}

export function installVibes(Backend) {
    for (const key of Object.getOwnPropertyNames(VibeMethods.prototype)) {
        if (key === 'constructor') continue;
        Object.defineProperty(Backend.prototype, key, Object.getOwnPropertyDescriptor(VibeMethods.prototype, key));
    }
}

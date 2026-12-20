// 衣柜 in the backend (core/backend.js): clothes, outfits, categories, candidates, current wear, and universal
// wardrobe packs. Methods of TTSBackend kept in a module of their own (installWardrobe puts them on its prototype,
// matching backend-draw.js and backend-song.js).
import { inSpace } from './chat.js';
import { cleanItem, cleanSet, cleanWear, sameWardrobeDrawing, WARDROBE_LIMITS, CATEGORY_DOC, categoryName, wardrobeCategories, candidateRefs, nextWardrobePhotos } from './wardrobe.js';

let _wardrobePack = null;
const loadWardrobePack = () => (_wardrobePack ||= import('./wardrobe-pack.js'));

class WardrobeMethods {
    /** The 衣柜 here (this card's, with 分区): its clothes and outfits, newest first, and what each one wears; one owner's only. */
    async wardrobe(owner = '') {
        this.assertOpen();
        const here = this.here(), rows = await this.apps.listFrom('wardrobe:');
        const visible = rows.filter(d => (!owner || d.owner === owner) && (d.kind !== 'wardrobe-wear' || inSpace(d, here)));
        const newest = (a, b) => b.at - a.at;
        return { items: visible.filter(d => d.kind === 'wardrobe-item').sort(newest), sets: visible.filter(d => d.kind === 'wardrobe-set').sort(newest),
            wears: visible.filter(d => d.kind === 'wardrobe-wear'), candidates: visible.filter(d => d.kind === 'wardrobe-candidates'),
            categories: wardrobeCategories(rows.filter(d => d.kind === 'wardrobe-item'), rows.find(d => d.id === CATEGORY_DOC)?.names) };
    }
    async exportWardrobePack(ids) {
        const picks = Array.isArray(ids) ? new Set(ids) : null;
        const [{items}, {writeWardrobePack}] = await Promise.all([this.wardrobe(), loadWardrobePack()]);
        return writeWardrobePack(items.filter(item => !picks || picks.has(item.id)), id => this.library.getPhoto(id));
    }
    async previewWardrobePack(file) {
        const [{items}, {readWardrobePack, compareWardrobePack}] = await Promise.all([this.wardrobe(), loadWardrobePack()]);
        const {summary, plans, revision} = await compareWardrobePack(await readWardrobePack(file), items, id => this.library.getPhoto(id));
        return {...summary, revision, names:plans.filter(row => row.action === 'conflicts').map(row => row.item.name)};
    }
    async importWardrobePack(file, {overwrite = false, expected} = {}) {
        const [{items}, {readWardrobePack, compareWardrobePack}] = await Promise.all([this.wardrobe(), loadWardrobePack()]);
        const {summary, plans, revision} = await compareWardrobePack(await readWardrobePack(file), items, id => this.library.getPhoto(id));
        if (expected && expected.revision !== revision) throw Error('衣柜内容已变化，请重新预览');
        const selected = plans.filter(plan => plan.action === 'added' || overwrite && plan.action === 'conflicts');
        if (!selected.length) return {added:0, replaced:0};
        const photos = [], docs = [], ids = new Set(items.map(item => item.id));
        try {
            for (const plan of selected) {
                const {item, photo, photos: packed, prior, action} = plan, now = Date.now();
                const blobs = Array.isArray(packed) && packed.length ? packed : photo ? [photo] : [];
                const createdIds = [];
                for (const [idx, blob] of blobs.entries()) {
                    const created = await this.library.addPhoto({name:'衣柜-' + item.name + (idx ? '-' + (idx + 1) : ''), blob});
                    photos.push(created.id);
                    createdIds.push(created.id);
                }
                const id = action === 'conflicts' || !ids.has(item.id) ? item.id : undefined;
                const old = action === 'conflicts' ? prior : null;
                docs.push(cleanItem({...item, id, owner:old?.owner || item.owner, space:old?.space, save:old?.save, at:old?.at || now, updatedAt:now, photoId:createdIds[0] || '', photoIds:createdIds}));
            }
            await this.appsMutate('wardrobe', () => this.apps.transformKinds(['wardrobe-item'], rows => {
                const live = new Map(rows.map(row => [row.id, row]));
                for (const plan of selected) {
                    const row = live.get(plan.item.id);
                    if (JSON.stringify(row) !== JSON.stringify(plan.prior)) throw Error('衣柜内容已变化，请重新预览');
                }
                if (rows.filter(row => row.owner === 'shared').length + docs.filter(row => row.owner === 'shared' && !live.has(row.id)).length > WARDROBE_LIMITS.items) throw Error('通用衣柜的存储数量已满');
                for (const doc of docs) {
                    if (live.has(doc.id) && !selected.some(row => row.action === 'conflicts' && row.item.id === doc.id)) throw Error('衣物编号发生冲突，请重试');
                    live.set(doc.id, doc);
                }
                return [...live.values()];
            }));
        } catch (error) {
            await Promise.allSettled(photos.map(id => this.library.deletePhoto(id)));
            throw error;
        }
        if (photos.length) {
            if (typeof createImageBitmap === 'function') for (const id of photos) setTimeout(() => this.photoThumb(id), 400);
            this.emit('library', {collection:'photos'});
        }
        return {added:selected.filter(row => row.action === 'added').length, replaced:overwrite ? summary.conflicts : 0};
    }
    async wardrobeStory(key, value) {
        const id = 'wardrobe:story:' + String(key || '').slice(0, 800);
        if (!key) return false;
        if (value === undefined) return (await this.apps.get(id))?.enabled === true;
        const now = Date.now(), enabled = value === true;
        await this.appsMutate('wardrobe', () => this.apps.put([{id, kind:'wardrobe-story', enabled, at:now, updatedAt:now}]));
        return enabled;
    }
    async editWardrobeCategory({old = '', name = '', remove = false, deleteItems = false, expectedCount, order} = {}) {
        const before = categoryName(old), after = categoryName(name);
        const sorting = Array.isArray(order);
        if (!sorting && (remove ? !before : !after)) throw Error('请填写有效的分类名称');
        let gone = [];
        await this.appsMutate('wardrobe', () => this.apps.transformKinds(['wardrobe-item','wardrobe-categories'], rows => {
            const items = rows.filter(row => row.kind === 'wardrobe-item'), saved = rows.find(row => row.id === CATEGORY_DOC);
            const names = wardrobeCategories(items, saved?.names);
            const now = Date.now();
            const categoryDoc = names => ({id:CATEGORY_DOC, kind:'wardrobe-categories', names, at:saved?.at || now, updatedAt:now});
            if (sorting) {
                const requested = new Set(order);
                if (order.length !== names.length || requested.size !== names.length || names.some(name => !requested.has(name))) {
                    throw Error('分类已变化，请重新打开管理分类');
                }
                return [categoryDoc(order), ...items];
            }
            if (before && !names.includes(before)) throw Error('这个分类已不存在');
            if (!remove && before !== after && names.includes(after)) throw Error('已有同名分类');
            if (remove && after && (!names.includes(after) || before === after)) throw Error('请选择其他分类');
            const affected = before ? items.filter(item => item.category === before) : [];
            if (deleteItems && (!remove || affected.length !== expectedCount)) throw Error('分类下的衣物已变化，请重新确认');
            gone = deleteItems ? affected : [];
            const next = remove ? names.filter(value => value !== before) : before ? names.map(value => value === before ? after : value) : [...names, after];
            return [categoryDoc(next),
                ...items.filter(row => !gone.includes(row)).map(row => before && row.category === before ? {...row, category:after, updatedAt:now} : row)];
        }));
        if (gone.length) this.noteGone('wardrobe', gone.map(row => row.id), Math.max(...gone.map(row => row.updatedAt || 0)));
        return (await this.wardrobe()).categories;
    }
    async setWardrobeCandidate(owner, id, on) {
        const key = String(owner || ''), [ref] = candidateRefs([id]);
        if (!/^(?:me|role:.{1,40})$/.test(key) || !ref) throw Error('请选择衣物和角色');
        await this.appsMutate('wardrobe', () => this.apps.transformKinds(['wardrobe-item', 'wardrobe-set', 'wardrobe-candidates'], rows => {
            const item = rows.find(row => row.id === ref);
            if (on && (!item || item.owner !== key && !(item.kind === 'wardrobe-item' && item.shared))) throw Error('这个角色无法使用该衣物');
            const docId = 'wardrobe:candidates:' + key, prior = rows.find(row => row.id === docId), now = Date.now();
            const refs = new Set(candidateRefs(prior?.refs));
            if (on) refs.add(ref); else refs.delete(ref);
            return [...rows.filter(row => row.id !== docId), {id:docId, kind:'wardrobe-candidates', owner:key, refs:[...refs], at:prior?.at || now, updatedAt:now}];
        }));
    }
    /** A piece of clothing, new or changed (kept where it was made: its card, with 分区). */
    async saveWardrobeItem(item) {
        this.assertOpen();
        const old = item?.id ? await this.apps.get(item.id) : null;
        if (old) return this.appsMutate('wardrobe', () => this.apps.change(old.id, row => {
            if (row.kind !== 'wardrobe-item') throw Error('这件单品已经不在衣柜里');
            const photos = nextWardrobePhotos(row, item);
            const doc = cleanItem({...row, ...item, photoId: photos[0] || '', photoIds: photos, id:row.id, at:row.at, space:row.space, save:row.save, updatedAt:Date.now()});
            if (!sameWardrobeDrawing(doc, row) && !item.keepNaiTags) {
                if (!item.naiTags || item.naiTags === row.naiTags) delete doc.naiTags;
                delete row.naiTags;
            }
            if (!doc.naiTags) delete row.naiTags;
            if (!doc.photoId) delete row.photoId;
            if (!doc.photoIds) delete row.photoIds;
            if (!doc.shared) delete row.shared;
            Object.assign(row, doc);
        }));
        const doc = cleanItem({...this.spaceTag(), ...item, updatedAt:Date.now()});
        if ((await this.wardrobe(doc.owner)).items.length >= WARDROBE_LIMITS.items) throw Error(`一个人的衣柜最多放 ${WARDROBE_LIMITS.items} 件`);
        return (await this.appsMutate('wardrobe', () => this.apps.put([doc])))[0];
    }
    /** Save only the drawing fields, against the clothing description that was sent to the model. */
    async updateWardrobeDrawing(item, {naiTags, photoId}) {
        this.assertOpen();
        try {
            return await this.appsMutate('wardrobe', () => this.apps.change(item.id, row => {
                if (row.kind !== 'wardrobe-item' || !sameWardrobeDrawing(item, row) || (photoId && row.photoId !== item.photoId)) {
                    throw Object.assign(Error('单品在出图期间已修改'), {code:'WARDROBE_CHANGED'});
                }
                if (naiTags) row.naiTags = naiTags.trim().slice(0, 3000);
                if (photoId) {
                    const photos = nextWardrobePhotos(row, {photoId});
                    row.photoId = photos[0];
                    if (photos.length > 1) row.photoIds = photos;
                    else delete row.photoIds;
                }
                row.updatedAt = Date.now();
            }));
        } catch (error) {
            if (error.code === 'MISSING' || error.code === 'WARDROBE_CHANGED') return null;
            throw error;
        }
    }
    /** An outfit kept (存成一套). */
    async saveWardrobeSet(set) {
        this.assertOpen();
        if (set?.id) return this.appsMutate('wardrobe', () => this.apps.change(set.id, row => {
            if (row.kind !== 'wardrobe-set') throw Error('这套搭配已经不在了');
            const photos = nextWardrobePhotos(row, set);
            const saved = cleanSet({...row, ...set, photoId: photos[0] || '', photoIds: photos, id:row.id, owner:row.owner, at:row.at, space:row.space, save:row.save, updatedAt:Date.now()});
            Object.assign(row, saved);
            if (!saved.photoId) delete row.photoId;
            if (!saved.photoIds) delete row.photoIds;
            if (!saved.tags) delete row.tags;
        }));
        const doc = cleanSet({...this.spaceTag(), ...set, updatedAt:Date.now()});
        if ((await this.wardrobe(doc.owner)).sets.length >= WARDROBE_LIMITS.sets) throw Error(`一个人最多存 ${WARDROBE_LIMITS.sets} 套`);
        return (await this.appsMutate('wardrobe', () => this.apps.put([doc])))[0];
    }
    /** Clothes or outfits taken out (their photos stay in the album). */
    async deleteWardrobe(ids) {
        this.assertOpen();
        const list = [...new Set((ids || []).map(String).filter(id => /^wardrobe:(?:item|set):/.test(id)))];
        if (!list.length) return false;
        await this.appsMutate('wardrobe', async () => {
            const rows = await Promise.all(list.map(id => this.apps.get(id)));
            await this.apps.removeMany(list);
            this.noteGone('wardrobe', list, Math.max(0, ...rows.map(row => row?.updatedAt || 0)));
        });
        return true;
    }
    /** What someone wears now: put on from the phone (told to the next story reply, once) or changed by the story. One a
     *  person here: what they wore before (here, also from another card while 分区 is off) is taken off. */
    async setWardrobeWear({ owner, text, items, setId, tags, pieces, layering, from = 'phone', remove }) {
        this.assertOpen();
        const here = this.here(), tag = this.spaceTag(), key = this.spaceKey();
        let saved, gone = [];
        await this.appsMutate('wardrobe', () => this.apps.transformKinds(['wardrobe-wear'], rows => {
            const previous = rows.filter(row => row.owner === owner && inSpace(row, here)).sort((a,b) => b.at-a.at);
            if (remove) {
                const current = previous[0];
                if (!current?.items?.includes(remove)) { saved = current; return rows; }
                items = current.items.filter(id => id !== remove);
                pieces = (current.pieces || []).filter(piece => piece.itemId !== remove);
                text = pieces.map(piece => piece.description).join('；');
                setId = undefined;
                tags = undefined;
                layering = '';
            }
            saved = cleanWear({owner, text, items, setId, tags, pieces, layering, from, pending:from !== 'story', ...tag, key});
            if (!saved && !remove && !/^(?:me|role:.{1,40})$/.test(owner)) throw Error('先选一个角色');
            if (!saved && !remove && from !== 'story') throw Error('先写一下穿什么');
            gone = previous.filter(row => row.id !== saved?.id);
            const oldIds = new Set(previous.map(row => row.id));
            return [...rows.filter(row => !oldIds.has(row.id)), ...(saved ? [saved] : [])];
        }));
        if (gone.length) this.noteGone('wardrobe', gone.map(row => row.id), Math.max(...gone.map(row => row.updatedAt || 0)));
        if (saved && saved.text && from === 'phone' && !remove) {
            if (owner === 'me') {
                this.recordLifeEvent?.({ kind: 'outfit', scope: 'public', text: `在衣柜换上了新穿搭：${saved.text.slice(0, 42)}`, dedupKey: 'outfit:me' });
            } else if (owner.startsWith('role:')) {
                const who = owner.slice(5).trim();
                if (who) this.recordLifeEvent?.({ kind: 'outfit', scope: 'direct', actors: [who], text: `在衣柜帮${who}搭配了新衣服：${saved.text.slice(0, 38)}`, dedupKey: `outfit:${who}` });
            }
        }
        return saved || null;
    }
    /** 脱下: no longer told anything about. */
    async clearWardrobeWear(owner) {
        this.assertOpen();
        const ids = (await this.wardrobe(String(owner || '') || '-')).wears.map(w => w.id);
        if (!ids.length) return false;
        await this.appsMutate('wardrobe', () => this.apps.removeMany(ids));
        this.noteGone('wardrobe', ids);
        return true;
    }
    /** The outfits put on and not yet told, for the story reply starting now: told, so no longer pending (still worn;
     *  the told copy is the newer one when two devices meet). */
    async takeWardrobeWear() {
        this.assertOpen();
        const here = this.here();
        let pending = [];
        await this.appsMutate('wardrobe', () => this.apps.transformKinds(['wardrobe-wear'], rows => {
            pending = rows.filter(row => row.pending && inSpace(row, here));
            return rows.map(row => pending.includes(row) ? {...row, pending:false, updatedAt:Date.now()} : row);
        }));
        return pending;
    }
}

export function installWardrobe(Backend) {
    for (const key of Object.getOwnPropertyNames(WardrobeMethods.prototype)) {
        if (key === 'constructor') continue;
        Object.defineProperty(Backend.prototype, key, Object.getOwnPropertyDescriptor(WardrobeMethods.prototype, key));
    }
}

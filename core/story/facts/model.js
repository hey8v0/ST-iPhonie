/**
 * 剧情事实 (fact cards): the chat's semantic memory. Cards hold free-text fields per kind; 整理事实 rewrites the
 * cards a stage summary touched and records the diff so it can be undone. Pure: no DOM, no host, no persistence.
 */
import { getHash } from '../shared/text.js';

export const factKinds = Object.freeze(['person', 'relationship', 'place', 'item', 'thread', 'rule', 'note']);
export const factKindLabels = Object.freeze({
    person: '人物', relationship: '关系', place: '地点', item: '物品', thread: '线索', rule: '设定', note: '便签',
});
// Field order is the order they are shown and injected: what helps the next reply first.
export const factFields = Object.freeze({
    person: ['处境', '心境', '目标', '认知', '持有', '偏好', '性格', '外貌', '备注'],
    relationship: ['双方', '当前关系', '态度', '经历', '基础关系'],
    place: ['所属', '描述', '常在此处'],
    item: ['持有者', '描述', '意义'],
    thread: ['内容', '状态', '起因', '结果', '参与者', '期限'],
    rule: ['说明', '影响范围'],
    note: ['内容'],
});
export const factFieldHints = Object.freeze({
    person: { 处境: '当前位置、伤势、正在做什么（客观状态）', 心境: '当下的情绪走向、动摇、心结与未出口的想法', 目标: '想要什么、在追求什么、动机', 认知: '知晓的秘密、被隐瞒或误以为真的事', 持有: '随身或名下的重要物品', 偏好: '喜好、习惯、雷点禁忌与相处默契', 性格: '稳定的性格特征', 外貌: '外貌与衣着中稳定的部分', 备注: '说法、传闻、其他' },
    relationship: { 双方: '甲 与 乙', 当前关系: '现在的流动状态，如冷战中、秘密恋人', 态度: '甲对乙 / 乙对甲，分开写', 经历: '重要共同经历与情感拐点，带楼层锚点（如 第12楼共同突围），至多保留 5 条用分号隔开', 基础关系: '稳定身份，如继母与继子、同僚' },
    place: { 所属: '上级地点名或路径，可用 → 分隔任意层级，如 大梁 → 青丘城 → 城西街（顶级大地点留空）', 描述: '是什么地方、现在的样子', 常在此处: '经常在这里的人' },
    item: { 持有者: '现在在谁手上、放在哪', 描述: '是什么', 意义: '对剧情或人物的意义' },
    thread: { 内容: '约定、任务或伏笔是什么', 状态: '未了 / 已了 / 失效', 起因: '由哪件事或第几楼引发', 结果: '造成的后果或后续影响', 参与者: '牵涉的人', 期限: '何时之前' },
    rule: { 说明: '设定内容', 影响范围: '影响哪些人、地方或事' },
    note: { 内容: '只由你填写，模型只读' },
});
export const factConfidenceLevels = Object.freeze(['fact', 'claim', 'guess']);
export const factConfidenceLabels = Object.freeze({ fact: '实锤', claim: '自述', guess: '推测' });
export const factSettingKeys = Object.freeze(['version', 'enabled', 'auto', 'deepAuto', 'review', 'everySummaries', 'idleMinutes', 'budgetAuto', 'budgetRatio', 'budgetChars', 'maxCards', 'recentFloors', 'materialChars', 'injectReflection', 'injectAutoDepth', 'injectDepth']);

// settings.version 2: on by default (v1.32.0). Settings saved before that carry no version and get the new default once.
// settings.version 3: the injection budget follows the model's context (v1.40.0).
export const factSettingsVersion = 3;
export function createDefaultFactSettings() {
    // everySummaries: 整理 runs once this many new 剧情摘要 have gathered; idleMinutes: retired (kept 0 for schema compat).
    // deepAuto: run a global 深度整理 sweep after a 阶段总结 is saved (+1 request).
    // budgetAuto: inject up to budgetRatio % of the model's context; off: up to budgetChars characters.
    // injectAutoDepth: place the section right before the unconsolidated sent messages (capped at maxAutoInjectDepth); off: fixed injectDepth.
    // injectDepth: minimum/fallback messages before the latest one (0 = after the last, 999 = before the whole chat).
    return { version: factSettingsVersion, enabled: true, auto: true, deepAuto: true, review: false, everySummaries: 6, idleMinutes: 0, budgetAuto: true, budgetRatio: 6, budgetChars: 6000,
        maxCards: 40, recentFloors: 6, materialChars: 24000, injectReflection: true, injectAutoDepth: true, injectDepth: 2 };
}
// The automatic budget in characters (Chinese text runs close to one token per character): never below `min`, never
// above `max`, and `unknown` when the model's context cannot be read. A context slider at a million says nothing about
// how much a section should take of it; more than `max` is a fixed number the user sets.
export const budgetLimits = Object.freeze({ min: 800, max: 8000, unknown: 4000 });
export const maxAutoInjectDepth = 30;
export const isSentChatMessage = message => !!message && (!message.is_system || (Array.isArray(message.extra?.tool_invocations) && message.extra.tool_invocations.length > 0));

// Places 剧情事实 right before the sent messages newer than `lastIntegratedFloor` so the snapshot up to floor N precedes
// floor N+1's summaries and prose without duplicating them or overriding newer events. Falls back to `injectDepth` when
// auto-depth is off, `injectDepth` is 999, or no newer sent messages exist yet; capped at `maxAutoInjectDepth`.
export function resolveFactsInjectDepth(facts, chat = [], { skippedFloors = null } = {}) {
    const settings = facts?.settings || {};
    const raw = settings.injectDepth;
    const base = raw === '' || raw == null || !Number.isFinite(Number(raw)) ? 2 : Math.max(0, Math.min(999, Math.round(Number(raw))));
    if (settings.injectAutoDepth === false || base >= 999) return base;
    const cursor = Number.isInteger(facts?.lastIntegratedFloor) ? facts.lastIntegratedFloor : -1;
    if (cursor < 0 || !Array.isArray(chat) || !chat.length) return base;
    const skipped = skippedFloors instanceof Set ? skippedFloors : new Set(skippedFloors || []);
    let afterCursor = 0;
    for (let id = cursor + 1; id < chat.length; id++) {
        if (!isSentChatMessage(chat[id]) || skipped.has(id)) continue;
        afterCursor += 1;
    }
    return afterCursor > 0 ? Math.min(maxAutoInjectDepth, Math.max(base, afterCursor)) : base;
}
export function injectionBudget(settings = {}, contextTokens = 0) {
    const ratio = Number(settings.budgetRatio) || 6;
    const context = Number(contextTokens) > 0 ? Math.round(Number(contextTokens)) : 0;
    if (settings.budgetAuto === false) return { chars: Number(settings.budgetChars) || 6000, auto: false, ratio, contextTokens: context };
    const chars = context ? Math.max(budgetLimits.min, Math.min(budgetLimits.max, Math.round(context * ratio / 100))) : budgetLimits.unknown;
    return { chars, auto: true, ratio, contextTokens: context };
}
// How long a field should be, told to the model. Nothing is cut when written: a field well past its limit is asked to
// be rewritten at the next 整理. Fields the user wrote and cards just imported are left as they are.
export const factFieldLimits = Object.freeze({
    person: { 处境: 60, 心境: 50, 目标: 60, 认知: 60, 持有: 40, 偏好: 50, 性格: 40, 外貌: 40, 备注: 120 },
    relationship: { 双方: 20, 当前关系: 40, 态度: 60, 经历: 180, 基础关系: 20 },
    place: { 所属: 60, 描述: 60, 常在此处: 30 },
    item: { 持有者: 20, 描述: 40, 意义: 40 },
    thread: { 内容: 60, 状态: 20, 起因: 50, 结果: 50, 参与者: 30, 期限: 20 },
    rule: { 说明: 100, 影响范围: 30 },
    note: {},
});
const pastLimit = (kind, key, value) => { const limit = factFieldLimits[kind]?.[key]; return !!limit && String(value || '').length > limit * 1.3; };
export const overlongFields = card => card.updatedBy === 'import' ? []
    : factFields[card.kind].filter(key => !card.userFields?.includes(key) && pastLimit(card.kind, key, card.fields[key]));
export const cardTextLength = card => Object.values(card?.fields || {}).reduce((sum, value) => sum + String(value || '').length, 0);

export function createDefaultFacts() {
    return { version: 1, revision: 0, cards: [], reflection: { mainline: '', threads: '', arcs: '', tensions: '', updatedAt: null },
        history: [], doneStages: [], deepDoneStages: [], settings: createDefaultFactSettings(), lastRunAt: null, lastIntegratedFloor: -1, integrated: {}, lastActivityAt: null, conflicts: [], timelineVersion: 1 };
}

const text = (value, max = 4000) => String(value ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
export const clip = (value, max) => { const source = String(value ?? ''); return source.length > max ? `${source.slice(0, max)}…` : source; };
export const normalizeName = value => text(value, 200).toLowerCase().replace(/[\s「」『』“”"'·・,，。.、()（）]/g, '');

export function normalizeFactSettings(value) {
    const defaults = createDefaultFactSettings();
    const source = value && typeof value === 'object' ? value : {};
    const number = (key, min, max) => Math.max(min, Math.min(max, Number(source[key] ?? defaults[key]) || defaults[key]));
    const version = Number(source.version) || 0;
    // Before v1.40 the budget was a fixed 6000 nobody could change: that moves to the automatic budget once; another
    // number someone set (an imported configuration) stays as a fixed budget.
    const budgetAuto = version >= 3 ? source.budgetAuto !== false : !(Number(source.budgetChars) && Number(source.budgetChars) !== 6000);
    const depth = source.injectDepth === '' || source.injectDepth == null ? NaN : Number(source.injectDepth);
    return { version: factSettingsVersion, enabled: version >= 2 ? !!source.enabled : defaults.enabled, auto: source.auto !== false, deepAuto: source.deepAuto !== false, review: !!source.review,
        everySummaries: number('everySummaries', 1, 50), idleMinutes: 0,
        budgetAuto, budgetRatio: number('budgetRatio', 1, 30),
        budgetChars: number('budgetChars', 500, 60000), maxCards: number('maxCards', 5, 200), recentFloors: number('recentFloors', 1, 50),
        materialChars: number('materialChars', 2000, 120000), injectReflection: source.injectReflection !== false,
        injectAutoDepth: source.injectAutoDepth !== false,
        injectDepth: Number.isFinite(depth) ? Math.max(0, Math.min(999, Math.round(depth))) : defaults.injectDepth };
}

export const triggerCap = 8;
export function normalizeTriggers(values, name = '', aliases = []) {
    const taken = new Set([name, ...(Array.isArray(aliases) ? aliases : [])].map(normalizeName).filter(Boolean));
    const out = [];
    for (const raw of Array.isArray(values) ? values : []) {
        const item = text(raw, 40);
        const key = normalizeName(item);
        if (!item || item.length < 2 || !key || taken.has(key)) continue;
        taken.add(key);
        out.push(item);
        if (out.length >= triggerCap) break;
    }
    return out;
}

export const relationCap = 8;
const relationClearMarker = /^【?清除】?$/;
function parseRelationEntry(raw) {
    if (typeof raw === 'string') {
        const clean = text(raw, 120);
        const sep = clean.match(/^([^:：→>-]{1,18})\s*[:：]\s*(.+)$/);
        if (sep) return { target: text(sep[2], 80), rel: text(sep[1], 24), remove: false };
        const arrow = clean.match(/^(.+?)\s*(?:->|→)\s*(.+)$/);
        if (arrow) return { target: text(arrow[2], 80), rel: text(arrow[1], 24), remove: false };
        return null;
    }
    if (!raw || typeof raw !== 'object') return null;
    const target = text(raw.target ?? raw.to ?? raw.name, 80);
    if (!target) return null;
    const rawRel = 'rel' in raw ? raw.rel : 'relation' in raw ? raw.relation : raw.label;
    const remove = rawRel === null || (typeof rawRel === 'string' && relationClearMarker.test(text(rawRel, 24)));
    const rel = remove ? '' : (text(rawRel, 24) || '关联');
    return { target, rel, remove };
}
export function normalizeRelations(values, name = '', aliases = []) {
    const selfKeys = new Set([name, ...(Array.isArray(aliases) ? aliases : [])].map(normalizeName).filter(Boolean));
    const byTarget = new Map();
    for (const raw of Array.isArray(values) ? values : []) {
        const parsed = parseRelationEntry(raw);
        if (!parsed || parsed.remove) continue;
        const targetKey = normalizeName(parsed.target);
        if (!targetKey || parsed.target.length < 2 || selfKeys.has(targetKey)) continue;
        byTarget.set(targetKey, { target: parsed.target, rel: parsed.rel || '关联' });
        if (byTarget.size >= relationCap) break;
    }
    return [...byTarget.values()];
}
function mergeRelations(existing, incoming, name = '', aliases = []) {
    if (incoming === null) return [];
    const selfKeys = new Set([name, ...(Array.isArray(aliases) ? aliases : [])].map(normalizeName).filter(Boolean));
    const byTarget = new Map();
    for (const item of normalizeRelations(existing, name, aliases)) {
        byTarget.set(normalizeName(item.target), item);
    }
    for (const raw of Array.isArray(incoming) ? incoming : []) {
        const parsed = parseRelationEntry(raw);
        if (!parsed) continue;
        const targetKey = normalizeName(parsed.target);
        if (!targetKey || parsed.target.length < 2 || selfKeys.has(targetKey)) continue;
        if (parsed.remove) { byTarget.delete(targetKey); continue; }
        byTarget.set(targetKey, { target: parsed.target, rel: parsed.rel || '关联' });
    }
    return [...byTarget.values()].slice(-relationCap);
}

export function normalizeConfidence(raw) {
    const s = String(raw ?? '').trim().toLowerCase();
    if (!s) return '';
    if (s === 'fact' || s === 'confirmed' || s === '实锤' || s === '事实' || s === '明确' || s === '确认') return 'fact';
    if (s === 'claim' || s === 'hearsay' || s === '自述' || s === '声称' || s === '传闻' || s === '转述') return 'claim';
    if (s === 'guess' || s === 'speculation' || s === 'inferred' || s === '推测' || s === '猜测' || s === '存疑') return 'guess';
    return '';
}

export function normalizeFieldConfidence(raw, kind) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const allowed = factFields[kind] || [];
    const out = {};
    for (const [key, val] of Object.entries(raw)) {
        if (!allowed.includes(key)) continue;
        const level = normalizeConfidence(val);
        if (level) out[key] = level;
    }
    return out;
}

export function normalizeSwipeVariantKey(rawKey = '') {
    const s = String(rawKey || '').trim();
    if (!s) return '';
    if (s.startsWith('swipe:')) return s;
    // Legacy format `${swipeId}:${swipeCount}` (e.g. `0:1`, `0:2`, `-1:0`) -> normalize to stable `swipe:<id>`
    // so regenerating extra candidate swipes and switching back to swipe 0 preserves the original variant identity.
    const legacy = /^(-?\d+):(\d+)$/.exec(s);
    if (legacy) {
        const id = Number(legacy[1]);
        return `swipe:${id >= 0 ? id : 0}`;
    }
    if (/^\d+$/.test(s)) return `swipe:${Number(s)}`;
    return s;
}

export function sameSwipeVariant(savedKey, liveKey) {
    const a = normalizeSwipeVariantKey(savedKey);
    if (!a) return true;
    const b = normalizeSwipeVariantKey(liveKey);
    return a === b;
}

export function normalizeEvidenceEntry(raw, fallbackFloor = null) {
    if (typeof raw === 'string') {
        const quote = text(raw, 48);
        if (!quote) return null;
        const refs = extractFloorRefs(quote, { max: 1 });
        const floor = refs.length ? refs[0] : (Number.isInteger(fallbackFloor) ? fallbackFloor : null);
        return { quote, ...(floor != null ? { floor } : {}) };
    }
    if (!raw || typeof raw !== 'object') return null;
    const excerpt = text(raw.excerpt ?? '', 64);
    const note = text(raw.note ?? '', 64);
    const quote = text(raw.quote ?? raw.excerpt ?? raw.text ?? raw.snippet ?? raw.source ?? '', 64);
    if (!quote) return null;
    const sourceChatId = typeof raw.sourceChatId === 'string' && raw.sourceChatId.trim() ? raw.sourceChatId.trim().slice(0, 120) : '';
    const parsedSourceFloor = Number.isInteger(raw.sourceFloor) ? raw.sourceFloor
        : (raw.sourceFloor !== '' && raw.sourceFloor != null && Number.isInteger(Number(raw.sourceFloor)) ? Number(raw.sourceFloor) : null);
    const parsedFloor = raw.floor === null ? null
        : (Number.isInteger(raw.floor) ? raw.floor
            : (raw.floor !== '' && raw.floor != null && Number.isInteger(Number(raw.floor)) ? Number(raw.floor) : null));
    const refs = parsedFloor != null || sourceChatId ? (parsedFloor != null ? [parsedFloor] : []) : extractFloorRefs(note || quote, { max: 1 });
    const floor = sourceChatId && parsedFloor == null
        ? null
        : (refs.length ? refs[0] : (Number.isInteger(fallbackFloor) ? fallbackFloor : null));
    const textHash = typeof raw.textHash === 'string' && raw.textHash.trim() ? raw.textHash.trim().slice(0, 32) : '';
    const swipeKey = typeof raw.swipeKey === 'string' && raw.swipeKey.trim()
        ? normalizeSwipeVariantKey(raw.swipeKey.trim()).slice(0, 24)
        : '';
    const stale = raw.stale === true;
    return {
        quote,
        ...(excerpt && excerpt !== quote ? { excerpt } : {}),
        ...(note && note !== quote ? { note } : {}),
        ...(floor != null ? { floor } : {}),
        ...(sourceChatId ? { sourceChatId } : {}),
        ...(parsedSourceFloor != null && parsedSourceFloor >= 0 ? { sourceFloor: parsedSourceFloor } : {}),
        ...(textHash ? { textHash } : {}),
        ...(swipeKey ? { swipeKey } : {}),
        ...(stale ? { stale: true } : {}),
    };
}

/**
 * Effective confidence of a card field: keeps stored `fieldConfidence` separate from live evidence validity.
 * When a field's backing floor was edited/swiped (`fieldEvidence[key].stale === true`) and not user-locked,
 * effective confidence degrades to `'guess'` until the floor is restored or re-verified.
 */
export function effectiveFieldConfidence(card, key) {
    if (!card || !key) return '';
    if (card.fieldEvidence?.[key]?.stale === true && !card.userFields?.includes(key)) return 'guess';
    return card.fieldConfidence?.[key] || '';
}

/**
 * Re-verifies persisted fieldEvidence fingerprints against the live chat floors.
 * Keeps stored `fieldConfidence` intact and toggles only `ev.stale`, so restoring an edited floor
 * losslessly restores the field's original confidence without overwriting it.
 */
export function auditStaleFieldEvidence(facts, fingerprintForFloor) {
    const flagged = [];
    const staleMilestones = [];
    flagged.mutated = false;
    flagged.milestones = staleMilestones;
    if (!facts || !Array.isArray(facts.cards) || typeof fingerprintForFloor !== 'function') return flagged;
    for (const card of facts.cards) {
        if (!card || card.kind === 'note') continue;
        const locked = new Set(Array.isArray(card.userFields) ? card.userFields : []);
        if (card.fieldEvidence && typeof card.fieldEvidence === 'object') {
            for (const [field, ev] of Object.entries(card.fieldEvidence)) {
                if (!ev || ev.sourceChatId || !Number.isInteger(ev.floor) || !ev.textHash) continue;
                const live = fingerprintForFloor(ev.floor);
                const changed = !live
                    || live.textHash !== ev.textHash
                    || (typeof ev.swipeKey === 'string' && ev.swipeKey && !sameSwipeVariant(ev.swipeKey, live.swipeKey));
                if (!changed) {
                    if (ev.stale) {
                        delete ev.stale;
                        flagged.mutated = true;
                    }
                    continue;
                }
                if (locked.has(field)) continue;
                if (!ev.stale) flagged.mutated = true;
                ev.stale = true;
                flagged.push({ cardId: card.id, name: card.name, field, floor: ev.floor });
            }
        }
        // Audit both hot milestones and cold archived milestones so edited/swiped source floors
        // immediately suspend stale archived memories and cleanly restore them if the floor reverts.
        for (const list of [card.milestones, card.milestoneArchive]) {
            if (!Array.isArray(list) || !list.length) continue;
            for (const ms of list) {
                if (!ms || ms.sourceChatId || !Number.isInteger(ms.floor) || !ms.textHash) continue;
                const live = fingerprintForFloor(ms.floor);
                const changed = !live
                    || live.textHash !== ms.textHash
                    || (typeof ms.swipeKey === 'string' && ms.swipeKey && !sameSwipeVariant(ms.swipeKey, live.swipeKey));
                if (!changed) {
                    if (ms.stale) {
                        delete ms.stale;
                        flagged.mutated = true;
                        cardMilestonesCache.delete(card);
                    }
                    continue;
                }
                if (!ms.stale) {
                    flagged.mutated = true;
                    cardMilestonesCache.delete(card);
                }
                ms.stale = true;
                staleMilestones.push({ cardId: card.id, name: card.name, field: ms.field, floor: ms.floor, milestoneId: ms.id });
            }
        }
    }
    return flagged;
}

export function normalizeFieldEvidence(raw, kind, fallbackFloor = null) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const allowed = factFields[kind] || [];
    const out = {};
    for (const [key, val] of Object.entries(raw)) {
        if (!allowed.includes(key)) continue;
        const entry = normalizeEvidenceEntry(val, fallbackFloor);
        if (entry) out[key] = entry;
    }
    return out;
}

export const milestoneCap = 24;
export const milestoneArchiveCap = 200;
const HIGH_IMPORTANCE_ARCHIVE_THRESHOLD = 80;
const milestoneTextChars = 160;
const cardMilestonesCache = new WeakMap();
const CONFIDENCE_RANK = Object.freeze({ '': 0, guess: 1, claim: 2, fact: 3 });
const IMMUTABLE_TRANSITION_FIELDS = Object.freeze({
    item: ['持有者'],
    relationship: ['当前关系', '基础关系'],
    thread: ['状态'],
});
const KEY_TRANSITION_FIELD_SET = new Set(['持有者', '当前关系', '基础关系', '状态']);
const SETTLED_THREAD_RE = /已了|失效|完成|结束|放弃|作废|取消|兑现/;
const THREAD_SETTLEMENT_ACTION_RE = /(?:撕毁|毁掉|烧毁|查明|水落石出|真相大白|兑现|履行|完成|达成|结束|了结|放弃|作废|取消|解决|破案|揭穿|落幕|消散|已了)/;
const NON_NEGATING_DISCOURSE_RE = /(?:不仅|不止|不但|不过|不久|不料|不禁|不由|不得不|无论|不管|非常|非凡|无意间|无疑)/g;
const MILESTONE_NEGATION_RE = /(?:不原谅|不接受|不再|不会|不能|不想|不愿|不信|不爱|不去|不在|不留|不给|不认|不敢|拒绝|否定|反悔|反对|尚未|未曾|未能|无法|无意|没原谅|没接受|没去|没在|没给|没拿|没搬|\b(?:not|never|no\s+longer|refuse|refused|deny|denied|reject|rejected)\b)/i;
const IMPORTANCE_LIFE_IDENTITY_RE = /(?:出生|诞下|降生|身死|死亡|殉职|牺牲|阵亡|复活|重生|死而复生|真实身份|身世揭晓|揭开身份|真身|血脉|救回)/;
const IMPORTANCE_RELATION_TURN_RE = /(?:相救|救命|婚约|成婚|结婚|告白|决裂|背叛|原谅|和好|解除误会|反目|生死之交|定情|相认)/;
const IMPORTANCE_VOW_SECRET_RE = /(?:誓约|立誓|承诺|约定|红绳|秘密|真相|水落石出|已了|兑现|破案)/;

export function inferMilestoneImportance(ms = {}, cardKind = '') {
    const explicit = Number(ms?.importance);
    if (Number.isFinite(explicit) && explicit >= 1 && explicit <= 100) {
        return Math.round(explicit);
    }
    const body = `${ms?.text || ''} ${ms?.excerpt || ''}`;
    let score = 50;
    if (IMPORTANCE_LIFE_IDENTITY_RE.test(body)) score = 100;
    else if (IMPORTANCE_RELATION_TURN_RE.test(body)) score = 95;
    else if (IMPORTANCE_VOW_SECRET_RE.test(body)) score = 90;
    else if (ms?.field === '持有者' || cardKind === 'item') score = (ms?.verified || ms?.immutable) ? 85 : 60;
    else if (ms?.field === '当前关系' || ms?.field === '基础关系') score = (ms?.verified || ms?.immutable) ? 85 : 65;
    else if (ms?.field === '状态') score = (ms?.verified || ms?.immutable) ? 85 : 55;
    else if (ms?.field === '经历') score = 65;
    else if (ms?.field === '心境') score = 40;
    if (ms?.verified || ms?.immutable) score = Math.max(score, 80);
    if (ms?.confidence === 'guess') score = Math.min(score, 35);
    else if (ms?.confidence === 'claim') score = Math.min(score, 55);
    return Math.max(10, Math.min(100, Math.round(score)));
}

function milestoneHasNegation(value) {
    const raw = String(value || '');
    if (!raw) return false;
    if (NEGATION_EVIDENCE_RE.test(raw) || MILESTONE_NEGATION_RE.test(raw)) return true;
    const stripped = raw.replace(NON_NEGATING_DISCOURSE_RE, '');
    return /[不没未无非否拒]/.test(stripped);
}

function milestoneNormalizedBody(value) {
    return normalizeName(String(value || '').replace(/第\s*\d+\s*楼/g, ''));
}

function milestoneTokens(value) {
    const clean = normalizeName(String(value || '').replace(/第\s*\d+\s*楼/g, '').replace(/[\s，。、；：！？（）()【】《》“”"'·—\-→]/g, ''));
    const set = new Set();
    if (!clean) return set;
    for (const word of clean.match(/[a-z0-9]{2,}/g) || []) set.add(word);
    const cjk = clean.replace(/[a-z0-9]/g, '');
    if (cjk.length === 1) set.add(cjk);
    for (let i = 0; i + 1 < cjk.length; i++) set.add(cjk.slice(i, i + 2));
    return set;
}

function milestonesLookNearDuplicate(a, b) {
    if (!a || !b || a.field !== b.field) return false;
    if ((a.floor ?? null) !== (b.floor ?? null)) return false;
    if ((a.sourceChatId || '') !== (b.sourceChatId || '')) return false;
    if ((a.sourceFloor ?? null) !== (b.sourceFloor ?? null)) return false;
    // Different provenance versions of the same floor must never collapse into one record.
    if (a.textHash && b.textHash && a.textHash !== b.textHash) return false;
    if (a.swipeKey && b.swipeKey && !sameSwipeVariant(a.swipeKey, b.swipeKey)) return false;
    // Structured transition endpoints must match exactly when present.
    if ((a.from || b.from) && normalizeName(a.from) !== normalizeName(b.from)) return false;
    if ((a.to || b.to) && normalizeName(a.to) !== normalizeName(b.to)) return false;
    // Opposite polarity (affirmative vs negated) or certainty (hearsay/conditional vs stated) must never merge.
    if (milestoneHasNegation(a.text) !== milestoneHasNegation(b.text)) return false;
    if (UNCERTAIN_EVIDENCE_RE.test(String(a.text || '')) !== UNCERTAIN_EVIDENCE_RE.test(String(b.text || ''))) return false;
    const na = normalizeName(a.text), nb = normalizeName(b.text);
    if (!na || !nb) return false;
    if (na === nb) return true;
    const nBodyA = milestoneNormalizedBody(a.text), nBodyB = milestoneNormalizedBody(b.text);
    if (nBodyA && nBodyA === nBodyB) return true;
    // Key-fact transitions and sealed immutable records require exact normalized text equivalence (no fuzzy Jaccard).
    if (a.immutable || b.immutable || KEY_TRANSITION_FIELD_SET.has(a.field)) return false;
    const ta = milestoneTokens(a.text), tb = milestoneTokens(b.text);
    if (ta.size < 3 || tb.size < 3) return false;
    let inter = 0;
    for (const tok of ta) if (tb.has(tok)) inter++;
    const union = ta.size + tb.size - inter;
    return union > 0 && (inter / union) >= 0.75;
}

function mergeMilestoneRecord(prev, incoming) {
    const prevRank = CONFIDENCE_RANK[prev.confidence || ''] || 0;
    const nextRank = CONFIDENCE_RANK[incoming.confidence || ''] || 0;
    const confidence = nextRank > prevRank ? incoming.confidence : (prev.confidence || incoming.confidence || '');
    const prevImp = Number.isFinite(Number(prev.importance)) ? Number(prev.importance) : 0;
    const nextImp = Number.isFinite(Number(incoming.importance)) ? Number(incoming.importance) : 0;
    const importance = Math.max(prevImp, nextImp);
    const preferIncomingExcerpt = incoming.excerpt && (
        !prev.excerpt
        || (incoming.excerptSource === 'prose' && prev.excerptSource !== 'prose')
    );
    const excerptSource = (prev.excerptSource === 'prose' || incoming.excerptSource === 'prose')
        ? 'prose'
        : (prev.excerptSource || incoming.excerptSource || '');
    return {
        ...prev,
        ...(incoming.immutable ? { immutable: true } : {}),
        ...(incoming.verified ? { verified: true } : {}),
        ...(confidence ? { confidence } : {}),
        ...(importance > 0 ? { importance } : {}),
        ...(preferIncomingExcerpt ? { excerpt: incoming.excerpt } : {}),
        ...(excerptSource ? { excerptSource } : {}),
        ...(!prev.sourceChatId && incoming.sourceChatId ? { sourceChatId: incoming.sourceChatId } : {}),
        ...(prev.sourceFloor == null && Number.isInteger(incoming.sourceFloor) ? { sourceFloor: incoming.sourceFloor } : {}),
        ...(!prev.textHash && incoming.textHash ? { textHash: incoming.textHash } : {}),
        ...(!prev.swipeKey && incoming.swipeKey ? { swipeKey: incoming.swipeKey } : {}),
        ...(incoming.stale ? { stale: true } : (prev.stale && incoming.stale === false ? {} : (prev.stale ? { stale: true } : {}))),
    };
}

export function normalizeMilestone(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const field = text(raw.field, 40);
    const body = clip(text(raw.text, 240), milestoneTextChars);
    if (!field || !body) return null;
    const floor = Number.isInteger(Number(raw.floor)) && raw.floor !== '' && raw.floor != null ? Number(raw.floor) : null;
    const sourceChatId = typeof raw.sourceChatId === 'string' && raw.sourceChatId.trim() ? raw.sourceChatId.trim().slice(0, 120) : '';
    const sourceFloor = Number.isInteger(Number(raw.sourceFloor)) && raw.sourceFloor !== '' && raw.sourceFloor != null && Number(raw.sourceFloor) >= 0
        ? Number(raw.sourceFloor)
        : null;
    const from = raw.from ? clip(text(raw.from, 160), 80) : '';
    const to = raw.to ? clip(text(raw.to, 160), 80) : '';
    const excerpt = raw.excerpt ? clip(text(raw.excerpt, 160), 80) : '';
    const excerptSource = raw.excerptSource === 'prose' || raw.excerptSource === 'model' ? raw.excerptSource : '';
    const textHash = typeof raw.textHash === 'string' && raw.textHash.trim() ? raw.textHash.trim().slice(0, 32) : '';
    const swipeKey = typeof raw.swipeKey === 'string' && raw.swipeKey.trim()
        ? normalizeSwipeVariantKey(raw.swipeKey.trim()).slice(0, 32)
        : '';
    const confidence = typeof raw.confidence === 'string' ? normalizeConfidence(raw.confidence) : '';
    const rawImp = Number(raw.importance);
    const importance = Number.isFinite(rawImp) && rawImp >= 1 && rawImp <= 100 ? Math.round(rawImp) : null;
    const id = typeof raw.id === 'string' && raw.id.trim()
        ? raw.id.trim().slice(0, 48)
        : `ms-${getHash(`${field}|${sourceChatId}|${floor ?? sourceFloor ?? ''}|${normalizeName(body)}`)}`;
    return {
        id,
        field,
        text: body,
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
        floor,
        ...(sourceChatId ? { sourceChatId } : {}),
        ...(sourceFloor != null ? { sourceFloor } : {}),
        ...(excerpt ? { excerpt } : {}),
        ...(excerptSource ? { excerptSource } : {}),
        ...(textHash ? { textHash } : {}),
        ...(swipeKey ? { swipeKey } : {}),
        ...(confidence ? { confidence } : {}),
        ...(importance != null ? { importance } : {}),
        ...(raw.verified ? { verified: true } : {}),
        ...(raw.immutable ? { immutable: true } : {}),
        ...(raw.stale ? { stale: true } : {}),
        archivedAt: typeof raw.archivedAt === 'string' ? raw.archivedAt : null,
        entryId: typeof raw.entryId === 'string' ? raw.entryId : null,
        ...(typeof raw.mergedByEntryId === 'string' && raw.mergedByEntryId ? { mergedByEntryId: raw.mergedByEntryId } : {}),
    };
}

function milestonesConflictOnProvenance(a, b) {
    if (!a || !b) return false;
    if ((a.sourceChatId || '') !== (b.sourceChatId || '')) return true;
    if ((a.sourceFloor ?? null) !== (b.sourceFloor ?? null)) return true;
    if (a.textHash && b.textHash && a.textHash !== b.textHash) return true;
    if (a.swipeKey && b.swipeKey && !sameSwipeVariant(a.swipeKey, b.swipeKey)) return true;
    return false;
}

function milestonesSameOrNearDuplicate(a, b) {
    if (!a || !b) return false;
    if (milestonesConflictOnProvenance(a, b)) return false;
    return a.id === b.id || milestonesLookNearDuplicate(a, b);
}

function dedupeMilestoneList(rawList) {
    const out = [];
    const byId = new Map();
    const byBucket = new Map();
    const indexPush = (map, key, idx) => {
        let arr = map.get(key);
        if (!arr) {
            arr = [];
            map.set(key, arr);
        }
        arr.push(idx);
    };
    for (const raw of Array.isArray(rawList) ? rawList : []) {
        const item = normalizeMilestone(raw);
        if (!item) continue;
        const bucketKey = `${item.field}|${item.sourceChatId || ''}|${item.floor ?? ''}|${item.sourceFloor ?? ''}`;
        const idCandidates = byId.get(item.id) || [];
        const bucketCandidates = byBucket.get(bucketKey) || [];
        let matchIdx = -1;
        for (const idx of idCandidates) {
            if (milestonesSameOrNearDuplicate(out[idx], item)) {
                matchIdx = idx;
                break;
            }
        }
        for (const idx of bucketCandidates) {
            if (matchIdx >= 0 && idx >= matchIdx) break;
            if (milestonesSameOrNearDuplicate(out[idx], item)) {
                matchIdx = idx;
                break;
            }
        }
        if (matchIdx < 0) {
            if (idCandidates.length) {
                const verSuffix = getHash(`${item.sourceChatId || ''}|${item.sourceFloor ?? ''}|${item.textHash || ''}|${normalizeSwipeVariantKey(item.swipeKey)}|${out.length}`).slice(0, 6);
                item.id = `${item.id.slice(0, 41)}-${verSuffix}`;
            }
            const nextIdx = out.length;
            out.push(item);
            indexPush(byId, item.id, nextIdx);
            indexPush(byBucket, bucketKey, nextIdx);
        } else {
            out[matchIdx] = mergeMilestoneRecord(out[matchIdx], item);
        }
    }
    return out.sort((a, b) => (a.floor ?? Infinity) - (b.floor ?? Infinity));
}

function pickLowestPriorityMilestoneIndex(list, cardKind = '') {
    let bestIdx = 0;
    let bestImp = inferMilestoneImportance(list[0], cardKind);
    let bestImm = list[0]?.immutable ? 1 : 0;
    let bestFloor = list[0]?.floor ?? Infinity;
    for (let i = 1; i < list.length; i++) {
        const cur = list[i];
        const imp = inferMilestoneImportance(cur, cardKind);
        const imm = cur?.immutable ? 1 : 0;
        const fl = cur?.floor ?? Infinity;
        if (imp < bestImp
            || (imp === bestImp && imm < bestImm)
            || (imp === bestImp && imm === bestImm && fl < bestFloor)) {
            bestIdx = i;
            bestImp = imp;
            bestImm = imm;
            bestFloor = fl;
        }
    }
    return bestIdx;
}

export function partitionMilestones(hotRaw, archiveRaw = [], hotCap = milestoneCap, archiveCap = milestoneArchiveCap, cardKind = '') {
    const hot = dedupeMilestoneList(hotRaw);
    const archive = dedupeMilestoneList(archiveRaw).filter(item => !hot.some(h => milestonesSameOrNearDuplicate(h, item)));
    const evicted = [];
    const demotedToArchive = [];
    while (hot.length > hotCap) {
        // Importance-aware hot window eviction: drop lowest-importance (non-immutable, oldest tie-break) records first.
        // High-importance (>= 80) or immutable records demote to cold archive while preserving their exact verified/immutable flags.
        const idx = pickLowestPriorityMilestoneIndex(hot, cardKind);
        const [candidate] = hot.splice(idx, 1);
        const importance = inferMilestoneImportance(candidate, cardKind);
        if (candidate.immutable || importance >= HIGH_IMPORTANCE_ARCHIVE_THRESHOLD) {
            archive.push(candidate);
            demotedToArchive.push(candidate);
        } else {
            evicted.push(candidate);
        }
    }
    const cleanArchive = dedupeMilestoneList(archive);
    const archiveEvicted = [];
    while (cleanArchive.length > archiveCap) {
        // Importance-protected eviction: drop lowest-importance (oldest tie-break) cold records first,
        // and record every evicted record so undoFactsUpdate() can restore it losslessly.
        const evictIdx = pickLowestPriorityMilestoneIndex(cleanArchive, cardKind);
        const [removed] = cleanArchive.splice(evictIdx, 1);
        archiveEvicted.push(removed);
    }
    return { milestones: hot, milestoneArchive: cleanArchive, evicted, demotedToArchive, archiveEvicted };
}

export function normalizeMilestones(rawList, cap = milestoneCap, cardKind = '') {
    if (!Array.isArray(rawList) || !rawList.length) return [];
    const list = dedupeMilestoneList(rawList);
    if (list.length <= cap) return list;
    while (list.length > cap) {
        const idx = pickLowestPriorityMilestoneIndex(list, cardKind);
        list.splice(idx, 1);
    }
    return list;
}

function snapshotMilestoneRefs(list) {
    return list.map(m => ({
        ref: m,
        id: m?.id,
        text: m?.text,
        stale: !!m?.stale,
        confidence: m?.confidence || '',
        verified: !!m?.verified,
        immutable: !!m?.immutable,
        importance: m?.importance ?? null,
        excerptSource: m?.excerptSource || '',
        sourceChatId: m?.sourceChatId || '',
        sourceFloor: m?.sourceFloor ?? null,
    }));
}

function matchesMilestoneRefs(list, snap) {
    if (!Array.isArray(snap) || list.length !== snap.length) return false;
    for (let i = 0; i < list.length; i++) {
        const a = list[i];
        const b = snap[i];
        if (a !== b.ref
            || a?.id !== b.id
            || a?.text !== b.text
            || !!a?.stale !== b.stale
            || (a?.confidence || '') !== b.confidence
            || !!a?.verified !== b.verified
            || !!a?.immutable !== b.immutable
            || (a?.importance ?? null) !== b.importance
            || (a?.excerptSource || '') !== b.excerptSource
            || (a?.sourceChatId || '') !== b.sourceChatId
            || (a?.sourceFloor ?? null) !== b.sourceFloor) {
            return false;
        }
    }
    return true;
}

export function allCardMilestones(card) {
    if (!card || card.kind === 'note') return [];
    const archive = Array.isArray(card.milestoneArchive) ? card.milestoneArchive : [];
    const hot = Array.isArray(card.milestones) ? card.milestones : [];
    if (!archive.length) return hot;
    if (!hot.length) return archive;
    const cached = cardMilestonesCache.get(card);
    if (cached && matchesMilestoneRefs(hot, cached.hotSnap) && matchesMilestoneRefs(archive, cached.archSnap)) {
        return cached.merged;
    }
    const merged = dedupeMilestoneList([...archive, ...hot]);
    cardMilestonesCache.set(card, {
        hotSnap: snapshotMilestoneRefs(hot),
        archSnap: snapshotMilestoneRefs(archive),
        merged,
    });
    return merged;
}

export function appendCardMilestone(card, raw, { onEvict, onMutate } = {}) {
    if (!card || card.kind === 'note') return null;
    const item = normalizeMilestone(raw);
    if (!item) return null;
    const existingHot = Array.isArray(card.milestones) ? [...card.milestones] : [];
    const existingArchive = Array.isArray(card.milestoneArchive) ? [...card.milestoneArchive] : [];
    // If an identical/near-duplicate record is already in hot list, enrich it in place and record pre-merge state for undo.
    const hotMatch = existingHot.findIndex(prev => milestonesSameOrNearDuplicate(prev, item));
    if (hotMatch >= 0) {
        const before = structuredClone(existingHot[hotMatch]);
        const merged = mergeMilestoneRecord(existingHot[hotMatch], item);
        existingHot[hotMatch] = merged;
        card.milestones = existingHot;
        cardMilestonesCache.delete(card);
        if (typeof onMutate === 'function' && JSON.stringify(before) !== JSON.stringify(merged)) {
            onMutate({ bucket: 'hot', before, afterId: merged.id });
        }
        return merged;
    }
    // If an identical/near-duplicate record is already in cold archive, enrich it in place and record pre-merge state for undo.
    const archMatch = existingArchive.findIndex(prev => milestonesSameOrNearDuplicate(prev, item));
    if (archMatch >= 0) {
        const before = structuredClone(existingArchive[archMatch]);
        const merged = mergeMilestoneRecord(existingArchive[archMatch], item);
        existingArchive[archMatch] = merged;
        card.milestoneArchive = existingArchive;
        cardMilestonesCache.delete(card);
        if (typeof onMutate === 'function' && JSON.stringify(before) !== JSON.stringify(merged)) {
            onMutate({ bucket: 'archive', before, afterId: merged.id });
        }
        return merged;
    }
    if (existingHot.some(prev => prev.id === item.id) || existingArchive.some(prev => prev.id === item.id)) {
        const verSuffix = getHash(`${item.textHash || ''}|${item.swipeKey || ''}|${existingHot.length + existingArchive.length}`).slice(0, 6);
        item.id = `${item.id.slice(0, 41)}-${verSuffix}`;
    }
    const { milestones, milestoneArchive, evicted, demotedToArchive, archiveEvicted } = partitionMilestones(
        [...existingHot, item],
        existingArchive,
        milestoneCap,
        milestoneArchiveCap,
        card.kind,
    );
    if (milestones.length) card.milestones = milestones;
    else delete card.milestones;
    if (milestoneArchive.length) card.milestoneArchive = milestoneArchive;
    else delete card.milestoneArchive;
    cardMilestonesCache.delete(card);
    if ((evicted.length || demotedToArchive.length || archiveEvicted.length) && typeof onEvict === 'function') {
        onEvict({ evicted, demotedToArchive, archiveEvicted });
    }
    return milestones.find(m => milestonesSameOrNearDuplicate(m, item))
        || milestoneArchive.find(m => milestonesSameOrNearDuplicate(m, item))
        || item;
}

function splitMilestoneSegments(value) {
    return String(value || '')
        .split(/[；;\n]+/)
        .map(s => text(s, milestoneTextChars))
        .filter(s => s.length >= 4);
}

function segmentStillPresent(seg, nextSegments, nextFullLower) {
    const segNorm = normalizeName(seg);
    if (!segNorm) return true;
    const segNoFloor = normalizeName(seg.replace(/第\s*\d+\s*楼/g, ''));
    if (nextFullLower.includes(segNorm)) return true;
    if (segNoFloor.length >= 4 && nextFullLower.includes(segNoFloor)) return true;
    for (const candidate of nextSegments) {
        const candNorm = normalizeName(candidate);
        if (!candNorm) continue;
        if (candNorm.includes(segNorm) || segNorm.includes(candNorm)) return true;
        if (segNoFloor.length >= 5) {
            const candNoFloor = normalizeName(candidate.replace(/第\s*\d+\s*楼/g, ''));
            if (candNoFloor.length >= 4 && (candNoFloor.includes(segNoFloor) || segNoFloor.includes(candNoFloor))) return true;
        }
    }
    return false;
}

const OWNERSHIP_TRANSFER_RE = /(?:交给|交予|交到|交还|转交|递给|递予|送给|赠予|赠给|赠送|赐予|赐给|赏给|托付|交付|让给|留给|还给|归于|归给|归|属于|所有|归属|拿走|拿起|拿回|夺走|抢走|偷走|捡起|拾起|收下|收好|收入|收回|收起|收着|揣进|揣入|戴上|佩戴|佩在|握着|握在|攥在|拿着|持有|保管|掌管|执掌|占有|买下|购得|获得|拿到|得到|取走|带走|落入|落在|易主|转手|继承|接过|接下|给了|递了|送了|归了|拥有|贴身藏好|藏好|藏起|藏着|藏在|锁回|锁进|锁在|放回|留在|留着|带在身上|随身携带|随身带着|贴身带着|贴身佩戴|存放在|\b(?:give|gave|given|hand|handed|pass|passed|belong|belongs|own|owns|owned|hold|holds|held|keep|keeps|kept|take|took|taken|receive|received|possess|possesses|custody)\b)/i;
const OWNERSHIP_GIVER_ARROW_RE = /(?:交给|交予|交到|交还|转交|递给|递予|送给|赠予|赠给|赠送|赐予|赐给|赏给|托付给?|交付给?|让给|留给|还给|给了|递了|送了|归于|归给|归)\s*(?:了)?/;
const OWNERSHIP_RECIPIENT_SELF_RE = /(?:拿走|拿起|拿回|夺走|抢走|偷走|捡起|拾起|收下|收好|收入|收回|收起|收着|揣进|揣入|戴上|佩戴|佩在|握着|握在|攥在|拿着|持有|保管|掌管|执掌|占有|买下|购得|获得|拿到|得到|取走|带走|继承|接过|接下|拥有|所有|归属|属于|贴身藏好|藏好|藏起|藏着|藏在|锁回|锁进|锁在|放回|留在|留着|带在身上|随身携带|随身带着|贴身带着|贴身佩戴|存放在|\b(?:own|owns|owned|hold|holds|held|keep|keeps|kept|take|took|taken|receive|received|possess|possesses|belong|belongs)\b)/i;
const OWNERSHIP_RETAIN_PREFIX_RE = /(?:仍然|依然|依旧|仍旧|还是|仍|一直|始终)/;
const OWNERSHIP_PAST_PREFIX_RE = /(?:原本|本来|原先|此前|以前|曾|曾经|过去)/;
const OWNERSHIP_RECLAIM_RE = /(?:收回|收了回去|收了回来|收归|拿回|拿了回去|取回|夺回|抢回|要回|还回|还了回去|退回|退还|放回原处|锁回|重新收好|物归原主)/;
const TEMPORARY_INSPECT_RE = /(?:递给|递予|交给|交予|借给|拿给)[^，,。！？!?；;\n]{0,12}(?:看|瞧|端详|端看|鉴赏|验看|一观|一眼|翻看|试戴|观摩)/;
const ITEM_PRONOUN_RE = /(?:它|此物|这件|那件|这枚|那枚|这把|那把|这块|那块|这只|那只|这支|那支)/;
const BA_OBJECT_RE = /(?:把|将)([^，,。！？!?；;\n]{1,22}?)(?:交给|交予|交到|交还|转交|递给|递予|送给|赠予|赠给|赠送|赐予|赐给|赏给|托付|交付|让给|留给|还给|给了|递了|送了|拿走|拿起|拿回|夺走|抢走|偷走|捡起|拾起|收下|收好|收回|收起|锁回|锁进|锁在|放回|藏好|藏起|贴身藏好|带走|取走|借给)/;
const ANOTHER_OBJECT_RE = /另一[把件枚块只支个条张份本颗串根面枚]?|别的|其他/;

function resolveOwnerNameVariants(ownerVal, allCards = []) {
    const clean = String(ownerVal || '').replace(/【[^】]*】/g, '').trim();
    if (!clean) return [];
    const card = Array.isArray(allCards) ? findCard(allCards, clean, 'person') : null;
    const names = card ? [clean, ...cardNameList(card)] : [clean];
    return [...new Set(names.filter(n => n.length >= 2))];
}

function textMentionsAnyName(haystack, names) {
    if (!haystack || !names.length) return false;
    const lower = String(haystack).toLowerCase();
    return names.some(n => lower.includes(n.toLowerCase()));
}

function verifyOwnershipTransferGrounding({ snippetText = '', card = null, from = '', to = '', allCards = [] } = {}) {
    const rawSnippet = String(snippetText || '').trim();
    if (!rawSnippet) return { ok: false, code: 'no_live_floor_text' };
    const toNames = resolveOwnerNameVariants(to, allCards);
    if (!toNames.length) return { ok: false, code: 'ungrounded_ownership_transfer' };
    const fromNames = resolveOwnerNameVariants(from, allCards).filter(n => !toNames.some(t => normalizeName(t) === normalizeName(n)));
    const otherNames = (Array.isArray(allCards) ? allCards : [])
        .filter(c => c && c.kind === 'person')
        .flatMap(c => cardNameList(c))
        .filter(n => !toNames.some(t => normalizeName(t) === normalizeName(n)));
    const otherItemCards = (Array.isArray(allCards) ? allCards : [])
        .filter(c => c && c.kind === 'item' && c.id !== card?.id);

    const clauseMentionsOtherItem = clause => {
        if (ANOTHER_OBJECT_RE.test(clause)) return true;
        return otherItemCards.some(other => cardMentions(other, clause) > 0);
    };

    const sentences = splitEvidenceSentences(rawSnippet);
    let prevSentenceHadItem = false;
    let lastTransferToNew = null;
    let lastRetainedByOldOrder = -1;
    let lastNegatedToNewOrder = -1;

    for (let sIdx = 0; sIdx < sentences.length; sIdx++) {
        const sentence = sentences[sIdx];
        if (QUESTION_ENDING_RE.test(sentence)) continue;
        const mentionsItemInSentence = clauseMentionsTarget(sentence, card, card?.name);
        const sentenceHasItem = mentionsItemInSentence || (prevSentenceHadItem && ITEM_PRONOUN_RE.test(sentence));
        if (mentionsItemInSentence) prevSentenceHadItem = true;
        if (!sentenceHasItem) continue;

        const clauses = splitEvidenceClauses(sentence);
        let sentenceUncertainScope = false;
        let activeItemBound = !mentionsItemInSentence && prevSentenceHadItem && ITEM_PRONOUN_RE.test(clauses[0] || '');

        for (let cIdx = 0; cIdx < clauses.length; cIdx++) {
            const clause = clauses[cIdx];
            const order = sIdx * 1000 + cIdx;
            if (REALITY_CONTRAST_RE.test(clause)) {
                sentenceUncertainScope = false;
            } else if (UNCERTAIN_EVIDENCE_RE.test(clause)) {
                sentenceUncertainScope = true;
            }

            // Clause-level object binding: prevent actions on another object in a sibling clause
            // (e.g. "沈砚把白玉佩锁回柜中，同时把另一把铜钥匙交给了林晚") from being attributed to THIS item!
            const mentionsThisItem = clauseMentionsTarget(clause, card, card?.name);
            const baMatch = BA_OBJECT_RE.exec(clause);
            if (mentionsThisItem) {
                if (baMatch) {
                    const objPhrase = String(baMatch[1] || '').trim();
                    activeItemBound = clauseMentionsTarget(objPhrase, card, card?.name)
                        || (ITEM_PRONOUN_RE.test(objPhrase) && !ANOTHER_OBJECT_RE.test(objPhrase));
                } else {
                    activeItemBound = true;
                }
            } else if (baMatch) {
                const objPhrase = String(baMatch[1] || '').trim();
                activeItemBound = clauseMentionsTarget(objPhrase, card, card?.name)
                    || (ITEM_PRONOUN_RE.test(objPhrase) && !ANOTHER_OBJECT_RE.test(objPhrase));
            } else if (clauseMentionsOtherItem(clause)) {
                activeItemBound = false;
            } else if (cIdx === 0 && prevSentenceHadItem && ITEM_PRONOUN_RE.test(clause)) {
                activeItemBound = true;
            }

            if (sentenceUncertainScope || UNCERTAIN_EVIDENCE_RE.test(clause)) continue;
            if (!activeItemBound) continue;

            const mentionsTo = textMentionsAnyName(clause, toNames);
            const mentionsFrom = fromNames.length > 0 && textMentionsAnyName(clause, fromNames);
            const negated = NEGATION_EVIDENCE_RE.test(clause);
            const hasTransferVerb = OWNERSHIP_TRANSFER_RE.test(clause);
            const arrowMatch = OWNERSHIP_GIVER_ARROW_RE.exec(clause);
            const afterArrow = arrowMatch ? clause.slice(arrowMatch.index + arrowMatch[0].length) : '';

            // Explicit negation of transfer / possession by `to`
            if (negated && mentionsTo && hasTransferVerb) {
                lastNegatedToNewOrder = order;
                continue;
            }
            if (negated) continue;

            // Explicit immediate reclaim / lock-back without naming `to` as the reclaimer
            // (e.g. "沈砚把白玉佩递给林晚看，又立即收回") invalidates any preceding handover.
            if (OWNERSHIP_RECLAIM_RE.test(clause) && (!mentionsTo || mentionsFrom)) {
                lastRetainedByOldOrder = order;
                continue;
            }

            // Explicit counter-evidence that old holder (`from`) still retains or received back the item
            if (mentionsFrom && !OWNERSHIP_PAST_PREFIX_RE.test(clause)) {
                const arrowToOld = arrowMatch && textMentionsAnyName(afterArrow, fromNames) && !textMentionsAnyName(afterArrow, toNames);
                const retainedByOld = (OWNERSHIP_RETAIN_PREFIX_RE.test(clause) && (hasTransferVerb || /(?:手里|手中|身上|处|保管|留着)/.test(clause)))
                    || arrowToOld
                    || (!mentionsTo && hasTransferVerb && OWNERSHIP_RECIPIENT_SELF_RE.test(clause));
                if (retainedByOld) {
                    lastRetainedByOldOrder = order;
                    continue;
                }
            }

            // Passing an item purely for temporary viewing/inspection ("递给林晚看了一眼") is NOT an ownership transfer.
            if (TEMPORARY_INSPECT_RE.test(clause)) continue;

            // Positive transfer / custody evidence for `to` (rejects passive observation like "看了一眼")
            if (mentionsTo && hasTransferVerb) {
                let directedToNew = false;
                if (arrowMatch) {
                    if (textMentionsAnyName(afterArrow, toNames)) {
                        directedToNew = true;
                    } else if (/^(?:他|她|其|对方|自己)/.test(afterArrow.trim()) && OWNERSHIP_RECIPIENT_SELF_RE.test(clause.slice(0, arrowMatch.index))) {
                        directedToNew = true;
                    }
                } else if (OWNERSHIP_RECIPIENT_SELF_RE.test(clause)) {
                    directedToNew = true;
                }
                if (directedToNew) {
                    lastTransferToNew = {
                        order,
                        clause: clip(sentence.length <= 56 ? sentence : clause, 56),
                    };
                }
            }
        }
    }

    if (!lastTransferToNew) {
        return {
            ok: false,
            code: (lastRetainedByOldOrder >= 0 || lastNegatedToNewOrder >= 0) ? 'ownership_counter_evidence' : 'ungrounded_ownership_transfer',
        };
    }
    if (lastRetainedByOldOrder >= lastTransferToNew.order || lastNegatedToNewOrder >= lastTransferToNew.order) {
        return { ok: false, code: 'ownership_counter_evidence' };
    }
    return { ok: true, code: 'grounded_ownership_transfer', matchedClause: lastTransferToNew.clause };
}

function verifyMilestoneGrounding({ card, field, from = '', to = '', ev = null, liveFloorText = '', allCards = [] } = {}) {
    // Strictly require program-read live chat prose for automatic sealing; never fall back to model-supplied quotes.
    const snippetText = String(liveFloorText || '').trim();
    if (!snippetText) return { ok: false, code: 'no_live_floor_text' };
    if (card?.kind === 'item' && field === '持有者') {
        return verifyOwnershipTransferGrounding({ snippetText, card, from, to, allCards });
    }
    const base = verifySnippetGrounding({
        snippetText,
        card,
        nextVal: to,
        excludeFromTokens: from,
        allCards,
    });
    if (base.ok === true) return base;
    // Thread settlement states like 「已了」 are normalized enum values whose source prose often describes
    // the settling event (e.g. 「撕毁了伪造的北境密信」) rather than containing the literal token 「已了」.
    if (card?.kind === 'thread' && field === '状态' && SETTLED_THREAD_RE.test(String(to || '')) && base.code === 'ungrounded_accept') {
        const resultVal = String(card.fields?.结果 || '').trim();
        if (resultVal) {
            const byResult = verifySnippetGrounding({ snippetText, card, nextVal: resultVal, excludeFromTokens: from, allCards });
            if (byResult.ok === true) return byResult;
        }
        const sentences = splitEvidenceSentences(snippetText);
        for (const sentence of sentences) {
            if (QUESTION_ENDING_RE.test(sentence) || NEGATION_EVIDENCE_RE.test(sentence) || UNCERTAIN_EVIDENCE_RE.test(sentence)) continue;
            const mentionsThread = clauseMentionsTarget(sentence, card, card.name)
                || evidenceGroundingTokens(card.fields?.内容 || '').some(tok => sentence.toLowerCase().includes(tok));
            if (mentionsThread && THREAD_SETTLEMENT_ACTION_RE.test(sentence)) {
                return { ok: true, code: 'grounded_thread_settlement', matchedClause: clip(sentence, 56) };
            }
        }
    }
    return base;
}

function archiveChangeMilestones(card, change, { floor, at, entryId, trigger = 'facts', fingerprintForFloor = null, verifiedEvidenceList = [], allCards = [], onEvict = null, onMutate = null }) {
    if (!card || card.kind === 'note' || change.created) return;
    const metaEv = change.metaBefore?.fieldEvidence || {};
    const metaConf = change.metaBefore?.fieldConfidence || {};
    const metaCardConf = change.metaBefore?.confidence || '';
    const metaAsOf = change.metaBefore?.asOf || {};
    const curEv = card.fieldEvidence || {};
    const curConf = card.fieldConfidence || {};

    const resolveFloorProvenance = (targetFloor, sourceEv) => {
        const liveFp = (Number.isInteger(targetFloor) && typeof fingerprintForFloor === 'function')
            ? fingerprintForFloor(targetFloor)
            : null;
        const verifiedEvText = (Number.isInteger(targetFloor) && Array.isArray(verifiedEvidenceList))
            ? String(verifiedEvidenceList.find(item => item && item.floor === targetFloor && item.text)?.text || '').trim()
            : '';
        const cleaned = String(liveFp?.cleaned || verifiedEvText || '').trim();
        const sameFloorAsEv = Number.isInteger(targetFloor) && Number.isInteger(sourceEv?.floor) && targetFloor === sourceEv.floor;
        if (sameFloorAsEv) {
            return {
                excerpt: sourceEv?.excerpt || sourceEv?.quote || '',
                textHash: sourceEv?.textHash || liveFp?.textHash || '',
                swipeKey: sourceEv?.swipeKey || liveFp?.swipeKey || '',
                cleaned,
                stale: !!sourceEv?.stale,
            };
        }
        // Never borrow another floor's textHash/swipeKey/excerpt; resolve this floor's own live fingerprint if available.
        return {
            excerpt: '',
            textHash: liveFp?.textHash || '',
            swipeKey: liveFp?.swipeKey || '',
            cleaned,
            stale: false,
        };
    };

    // 1. Relationship `经历`: archive any earlier milestone segments dropped/compressed out of the 5-item active window.
    if (card.kind === 'relationship' && '经历' in (change.before || {})) {
        const beforeVal = change.before['经历'] || '';
        const afterVal = change.after?.['经历'] ?? card.fields?.['经历'] ?? '';
        if (beforeVal && beforeVal !== afterVal) {
            const prevSegs = splitMilestoneSegments(beforeVal);
            const nextSegs = splitMilestoneSegments(afterVal);
            const nextFullLower = normalizeName(afterVal);
            const prevEv = metaEv['经历'] || null;
            const prevConf = metaConf['经历'] || metaCardConf || '';
            const fallbackFloor = Number.isInteger(metaAsOf['经历']) ? metaAsOf['经历'] : (card.floors?.[0] ?? null);
            for (const seg of prevSegs) {
                if (segmentStillPresent(seg, nextSegs, nextFullLower)) continue;
                const segFloor = extractFloorRefs(seg, { max: 1 })[0] ?? fallbackFloor;
                const prov = resolveFloorProvenance(segFloor, prevEv);
                const excerptMatchesProse = !!(prov.excerpt && prov.cleaned && normalizeName(prov.cleaned).includes(normalizeName(prov.excerpt)));
                const rec = {
                    field: '经历',
                    text: seg,
                    floor: segFloor,
                    excerpt: prov.excerpt,
                    ...(prov.excerpt ? { excerptSource: excerptMatchesProse ? 'prose' : 'model' } : {}),
                    textHash: prov.textHash,
                    swipeKey: prov.swipeKey,
                    ...(prevConf ? { confidence: prevConf } : {}),
                    ...(prov.stale ? { stale: true } : {}),
                    immutable: false,
                    archivedAt: at,
                    entryId,
                };
                rec.importance = inferMilestoneImportance(rec, card.kind);
                appendCardMilestone(card, rec, { onEvict, onMutate });
            }
        }
    }

    // 2. Person `心境`: archive superseded emotional arc states when substantively replaced (non-compacted).
    if (card.kind === 'person' && '心境' in (change.before || {}) && !change.compacted?.includes('心境')) {
        const prevMood = text(change.before['心境'] || '', milestoneTextChars);
        const nextMood = text(change.after?.['心境'] ?? card.fields?.['心境'] ?? '', milestoneTextChars);
        if (prevMood.length >= 4 && prevMood !== nextMood && !normalizeName(nextMood).includes(normalizeName(prevMood))) {
            const prevEv = metaEv['心境'] || null;
            const prevConf = metaConf['心境'] || metaCardConf || '';
            const moodFloor = Number.isInteger(prevEv?.floor) ? prevEv.floor : (Number.isInteger(metaAsOf['心境']) ? metaAsOf['心境'] : (card.floors?.at(-1) ?? null));
            const prov = resolveFloorProvenance(moodFloor, prevEv);
            const excerptMatchesProse = !!(prov.excerpt && prov.cleaned && normalizeName(prov.cleaned).includes(normalizeName(prov.excerpt)));
            const rec = {
                field: '心境',
                text: prevMood,
                from: prevMood,
                to: nextMood,
                floor: moodFloor,
                excerpt: prov.excerpt,
                ...(prov.excerpt ? { excerptSource: excerptMatchesProse ? 'prose' : 'model' } : {}),
                textHash: prov.textHash,
                swipeKey: prov.swipeKey,
                ...(prevConf ? { confidence: prevConf } : {}),
                ...(prov.stale ? { stale: true } : {}),
                immutable: false,
                archivedAt: at,
                entryId,
            };
            rec.importance = inferMilestoneImportance(rec, card.kind);
            appendCardMilestone(card, rec, { onEvict, onMutate });
        }
    }

    // 3. Key-fact transition milestones: strictly separate confidence (model belief), textHash (version fingerprint),
    // verified (source text actually grounds the new value or user confirmed), and immutable (protected history).
    const immutableKeys = IMMUTABLE_TRANSITION_FIELDS[card.kind] || [];
    for (const field of immutableKeys) {
        if (!(field in (change.before || {})) || change.compacted?.includes(field)) continue;
        const from = text(change.before[field] || '', 80);
        const to = text(change.after?.[field] ?? card.fields?.[field] ?? '', 80);
        if (from === to) continue;
        if (card.kind === 'thread' && field === '状态' && !SETTLED_THREAD_RE.test(to)) continue;
        if (!from && !to) continue;
        const ev = curEv[field] || null;
        const fieldConf = curConf[field] || card.confidence || '';
        const evFloor = Number.isInteger(ev?.floor) ? ev.floor : (Number.isInteger(floor) ? floor : null);
        const prov = resolveFloorProvenance(evFloor, ev);
        const hasLiveEvidence = !!(ev && !ev.stale && Number.isInteger(ev.floor) && prov.cleaned);
        let isVerified = trigger === 'user';
        let groundedExcerpt = prov.excerpt;
        let excerptSource = prov.excerpt
            ? ((prov.cleaned && normalizeName(prov.cleaned).includes(normalizeName(prov.excerpt))) ? 'prose' : 'model')
            : '';
        if (!isVerified && fieldConf === 'fact' && hasLiveEvidence) {
            const grounding = verifyMilestoneGrounding({
                card,
                field,
                from,
                to,
                ev,
                liveFloorText: prov.cleaned,
                allCards,
            });
            isVerified = grounding.ok === true;
            if (isVerified && grounding.matchedClause) {
                groundedExcerpt = grounding.matchedClause;
                excerptSource = 'prose';
            }
        }
        const summary = from ? `${field}：${from} → ${to || '（清空）'}` : `${field}：${to}`;
        const rec = {
            field,
            text: summary,
            from,
            to,
            floor: evFloor,
            excerpt: groundedExcerpt,
            ...(groundedExcerpt ? { excerptSource: excerptSource || 'model' } : {}),
            textHash: prov.textHash,
            swipeKey: prov.swipeKey,
            confidence: isVerified ? 'fact' : (fieldConf || ''),
            ...(isVerified ? { verified: true, immutable: true } : { immutable: false }),
            ...(prov.stale ? { stale: true } : {}),
            archivedAt: at,
            entryId,
        };
        rec.importance = inferMilestoneImportance(rec, card.kind);
        appendCardMilestone(card, rec, { onEvict, onMutate });
    }
}

export function normalizeCard(value, index = 0) {
    if (!value || typeof value !== 'object') return null;
    const kind = factKinds.includes(value.kind) ? value.kind : null;
    const name = text(value.name, 200);
    if (!kind || !name) return null;
    const fields = {};
    for (const key of factFields[kind]) fields[key] = text(value.fields?.[key]);
    const aliases = [...new Set((Array.isArray(value.aliases) ? value.aliases : []).map(alias => text(alias, 200)).filter(alias => alias && normalizeName(alias) !== normalizeName(name)))];
    const cardConfidence = typeof value.confidence === 'string' ? normalizeConfidence(value.confidence) : '';
    const fieldConfidence = normalizeFieldConfidence(
        value.fieldConfidence || (value.confidence && typeof value.confidence === 'object' ? value.confidence : null),
        kind
    );
    const fieldEvidence = normalizeFieldEvidence(value.fieldEvidence || value.evidence, kind);
    const { milestones, milestoneArchive } = kind === 'note'
        ? { milestones: [], milestoneArchive: [] }
        : partitionMilestones(value.milestones, value.milestoneArchive, milestoneCap, milestoneArchiveCap, kind);
    return {
        id: typeof value.id === 'string' && value.id ? value.id : `fact-${getHash(`${kind}|${name}|${index}`)}`,
        kind, name,
        aliases,
        // Scene trigger cues (distinct from aliases: they wake up the card for injection/recall without merging by name).
        triggers: kind === 'note' ? [] : normalizeTriggers(value.triggers, name, aliases),
        triggersBy: value.triggersBy === 'user' ? 'user' : 'facts',
        fields,
        status: value.status === 'retired' ? 'retired' : 'active',
        // Who set the status last: a status the user set is not changed by 整理 (it becomes a conflict instead).
        statusBy: value.statusBy === 'user' ? 'user' : 'facts',
        pinned: !!value.pinned,
        userFields: [...new Set((Array.isArray(value.userFields) ? value.userFields : []).filter(key => factFields[kind].includes(key)))],
        updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : null,
        updatedBy: ['user', 'import', 'facts'].includes(value.updatedBy) ? value.updatedBy : 'facts',
        sourceStage: typeof value.sourceStage === 'string' ? value.sourceStage : null,
        // Key transitions of this card (see recordTransition): where it was, who held it, how the relationship stood.
        timeline: (Array.isArray(value.timeline) ? value.timeline : []).filter(item => item && typeof item === 'object' && typeof item.field === 'string')
            .map(item => ({ field: item.field, from: text(item.from, 400), to: text(item.to, 400), floor: Number.isInteger(item.floor) ? item.floor : null,
                at: typeof item.at === 'string' ? item.at : null, entryId: typeof item.entryId === 'string' ? item.entryId : null, ...(item.past ? { past: true } : {}),
                ...(Array.isArray(item.floors) && item.floors.length ? { floors: floorList(item.floors, 8) } : {}),
                ...(typeof item.sourceChatId === 'string' && item.sourceChatId.trim() ? { sourceChatId: item.sourceChatId.trim().slice(0, 120) } : {}),
                ...(Number.isInteger(item.sourceFloor) && item.sourceFloor >= 0 ? { sourceFloor: item.sourceFloor } : {}),
                ...(Array.isArray(item.sourceFloors) && item.sourceFloors.length ? { sourceFloors: floorList(item.sourceFloors, 8) } : {}) })).slice(-timelineCap),
        // The floors whose 剧情摘要 mention this card (when it was consolidated): where its facts come from, and where
        // recall can look for the old events. Floors only; the text stays in the summaries.
        floors: floorList(value.floors, cardFloorCap),
        // Optional explicit causal origin floors (also parsed dynamically from 起因 floor anchors via cardCausalFloors).
        ...(Array.isArray(value.causalFloors || value.causes) && floorList(value.causalFloors || value.causes, 16).length
            ? { causalFloors: floorList(value.causalFloors || value.causes, 16) }
            : {}),
        // Optional explicit cross-card relations (e.g. [{ target: '玉佩', rel: '持有' }]) for local PPR associative recall.
        ...(kind !== 'note' && normalizeRelations(value.relations, name, aliases).length
            ? { relations: normalizeRelations(value.relations, name, aliases) }
            : {}),
        ...(cardConfidence ? { confidence: cardConfidence } : {}),
        ...(Object.keys(fieldConfidence).length ? { fieldConfidence } : {}),
        ...(Object.keys(fieldEvidence).length ? { fieldEvidence } : {}),
        ...(milestones.length ? { milestones } : {}),
        ...(milestoneArchive.length ? { milestoneArchive } : {}),
        ...(value.carriedOver ? { carriedOver: true } : {}),
        // From which floor each current-state field (and `__status`) holds: the first floor of the batch that set it.
        // Material from before that floor cannot replace it (see applyFactsUpdate).
        asOf: Object.fromEntries(Object.entries(value.asOf && typeof value.asOf === 'object' ? value.asOf : {})
            .filter(([key, floor]) => (key === '__status' || factFields[kind].includes(key)) && Number.isInteger(floor))),
    };
}

export const cardFloorCap = 40;
// Sorted, unique, whole floors; the latest `max` are kept.
export function floorList(values, max = cardFloorCap) {
    return [...new Set((Array.isArray(values) ? values : []).filter(Number.isInteger))].sort((a, b) => a - b).slice(-max);
}

// Extracts floor numbers referenced in causal/provenance prose (“第 12 楼”, “第12–14楼”, “#12”).
export function extractFloorRefs(textValue, { maxSpan = 6, max = 16 } = {}) {
    const source = String(textValue || '');
    if (!source) return [];
    const out = [];
    for (const match of source.matchAll(/第\s*(\d{1,6})(?:\s*[-–—~至到]\s*(\d{1,6}))?\s*楼/g)) {
        const start = Number(match[1]);
        const end = match[2] != null ? Number(match[2]) : start;
        if (!Number.isInteger(start) || !Number.isInteger(end)) continue;
        const lo = Math.min(start, end), hi = Math.max(start, end);
        if (hi - lo <= maxSpan) { for (let f = lo; f <= hi; f++) out.push(f); }
        else out.push(lo, hi);
    }
    for (const match of source.matchAll(/(?:^|[^\w])#(\d{1,6})(?!\d)/g)) {
        const floor = Number(match[1]);
        if (Number.isInteger(floor)) out.push(floor);
    }
    return floorList(out, max);
}

export function cardCausalFloors(card) {
    if (!card) return [];
    const explicit = Array.isArray(card.causalFloors) ? card.causalFloors : [];
    const fromCause = card.fields?.起因 ? extractFloorRefs(card.fields.起因) : [];
    return floorList([...explicit, ...fromCause], 16);
}

export function cardEffectFloors(card) {
    if (!card?.fields?.结果) return [];
    return extractFloorRefs(card.fields.结果);
}

// The transitions worth keeping per card: the current-state fields changing from one value to another, and the
// card ending. Capped; the oldest give way. The first value of a field is not a transition. A value is kept short:
// the whole of it is in the history entry, and 经过 goes into every request and injected line.
export const timelineCap = 12;
const transitionChars = 80;
export function recordTransition(card, { field, from = '', to = '', floor = null, at = null, entryId = null, past = false, floors = [] }) {
    if (field !== '已结束' && field !== '恢复' && !from) return null;
    const item = { field, from: clip(text(from), transitionChars), to: clip(text(to), transitionChars), floor: Number.isInteger(floor) ? floor : null, at, entryId, ...(past ? { past: true } : {}),
        ...(floors.length ? { floors: floorList(floors, 8) } : {}) };
    card.timeline = [...(card.timeline || []), item].slice(-timelineCap);
    return item;
}
const transitionFields = kind => currentStateFields[kind] || [];
function recordChangeTransitions(card, change, { floor, at, entryId, floors = [] }) {
    if (change.created) return;
    for (const field of transitionFields(card.kind)) {
        // A long value rewritten short (请精简) says the same thing: nothing happened in the story.
        if (change.compacted?.includes(field)) continue;
        const from = change.before?.[field] || '', to = change.after?.[field] || '';
        if (from !== to) recordTransition(card, { field, from, to, floor, at, entryId, floors });
    }
    if (change.statusAfter === 'retired' && change.statusBefore !== 'retired') recordTransition(card, { field: '已结束', floor, at, entryId, floors });
    if (change.statusAfter === 'active' && change.statusBefore === 'retired') recordTransition(card, { field: '恢复', floor, at, entryId, floors });
}

// The floor from which a card's field (or `__status`) holds. Cards from before v1.38.1 have no asOf: the latest
// 整理 that changed it tells, as the first floor after what had been consolidated before it.
export function stateFloor(facts, card, field) {
    if (Number.isInteger(card.asOf?.[field])) return card.asOf[field];
    for (const entry of [...(facts.history || [])].reverse()) {
        if (entry.undone || entry.trigger === 'user') continue;
        const change = entry.changes?.find(item => item.cardId === card.id);
        if (!change) continue;
        const moved = field === '__status' ? change.statusBefore !== change.statusAfter
            : (change.before?.[field] || '') !== (change.after?.[field] || '');
        if (!moved) continue;
        if (Number.isInteger(entry.floorFrom)) return entry.floorFrom;
        if (Number.isInteger(entry.floorBefore) && Number.isInteger(entry.floorTo)) return Math.min(entry.floorTo, entry.floorBefore + 1);
        return null;
    }
    return null;
}
// Chats from before v1.36.0 have the diffs in their history but no timelines: build them once from what is there.
export function seedTimelines(facts) {
    if (facts.timelineVersion === 1) return 0;
    let count = 0;
    for (const entry of facts.history || []) {
        if (entry.undone || entry.trigger === 'user') continue;
        for (const change of entry.changes || []) {
            const card = facts.cards.find(item => item.id === change.cardId);
            if (!card) continue;
            const before = card.timeline?.length || 0;
            recordChangeTransitions(card, change, { floor: entry.floorTo ?? null, at: entry.at, entryId: entry.id });
            count += (card.timeline?.length || 0) - before;
        }
    }
    facts.timelineVersion = 1;
    return count;
}
// The timeline in story order (a value recorded later from backfilled floors sits where it happened), and how one
// item reads: a change (from → to), a value that held at an older floor (past), an end or a return.
export const storyOrder = timeline => (timeline || []).map((item, index) => ({ item, index }))
    .sort((a, b) => (a.item.floor ?? Infinity) - (b.item.floor ?? Infinity) || a.index - b.index).map(({ item }) => item);
export function describeTransition(item, { max = 0 } = {}) {
    if (item.field === '已结束' || item.field === '恢复') return item.field;
    const show = value => max ? clip(value, max) : value;
    if (item.past) return `${item.field}：${show(item.from)}（当时）`;
    return `${item.field}：${show(item.from) || '（空）'} → ${show(item.to) || '（清空）'}`;
}
// A 线索 still standing: its 状态 does not say it ended.
export const isOpenThread = card => card.kind === 'thread' && card.status === 'active' && !/已了|失效|完成|结束|放弃|作废|取消/.test(card.fields.状态 || '');
// The latest floor a card was touched at, for putting recent threads first.
export const latestFloor = card => Math.max(-1, ...(card.floors || []), ...Object.values(card.asOf || {}).filter(Number.isInteger), ...(card.timeline || []).map(item => item.floor).filter(Number.isInteger));

export function normalizeFacts(value) {
    const defaults = createDefaultFacts();
    const source = value && typeof value === 'object' ? value : {};
    const seen = new Set();
    const cards = (Array.isArray(source.cards) ? source.cards : []).map(normalizeCard).filter(card => card && !seen.has(card.id) && seen.add(card.id));
    const reflection = source.reflection && typeof source.reflection === 'object' ? source.reflection : {};
    return {
        version: 1,
        revision: Number.isInteger(source.revision) ? source.revision : 0,
        cards,
        reflection: { mainline: text(reflection.mainline), threads: text(reflection.threads), arcs: text(reflection.arcs), tensions: text(reflection.tensions),
            updatedAt: typeof reflection.updatedAt === 'string' ? reflection.updatedAt : null },
        history: (Array.isArray(source.history) ? source.history : []).filter(entry => entry && typeof entry === 'object' && typeof entry.id === 'string').slice(-60),
        doneStages: [...new Set((Array.isArray(source.doneStages) ? source.doneStages : []).filter(hash => typeof hash === 'string'))],
        // Stage summaries already swept by 深度整理; null on chats from before v1.45 so existing chapters are seeded once without triggering old sweeps.
        deepDoneStages: Array.isArray(source.deepDoneStages)
            ? [...new Set(source.deepDoneStages.filter(hash => typeof hash === 'string' && hash))]
            : null,
        ...(source.deepStageCursor && typeof source.deepStageCursor === 'object' && !Array.isArray(source.deepStageCursor)
            ? (() => {
                const entries = Object.entries(source.deepStageCursor)
                    .filter(([hash, cur]) => hash && cur && typeof cur === 'object' && typeof cur.revision === 'string' && Number.isInteger(cur.readChars) && cur.readChars > 0)
                    .map(([hash, cur]) => [hash, {
                        revision: cur.revision,
                        readChars: cur.readChars,
                        ...(Number.isInteger(cur.totalChars) && cur.totalChars > 0 ? { totalChars: cur.totalChars } : {}),
                    }]);
                return entries.length ? { deepStageCursor: Object.fromEntries(entries) } : {};
            })()
            : {}),
        settings: normalizeFactSettings(source.settings),
        lastRunAt: typeof source.lastRunAt === 'string' ? source.lastRunAt : defaults.lastRunAt,
        // How far the consolidation has read, as a floor: shown to the user, and the reference point for material
        // that arrives for older floors. Progress itself is `integrated`.
        lastIntegratedFloor: Number.isInteger(source.lastIntegratedFloor) ? source.lastIntegratedFloor : -1,
        // Every 剧情摘要 consolidated so far, by its id, with the text version that was read: an edited summary
        // (same id, new text) or one written later for an older floor is pending again. null = not yet migrated
        // from the floor cursor (chats from before v1.34.1); the controller fills it once the chat is loaded.
        integrated: source.integrated && typeof source.integrated === 'object'
            ? Object.fromEntries(Object.entries(source.integrated).filter(([hash, revision]) => hash && typeof revision === 'string'))
            : null,
        // When the last message was sent or received, for the idle check after a reload or a return to the foreground.
        lastActivityAt: typeof source.lastActivityAt === 'string' ? source.lastActivityAt : null,
        // What the model could not settle, for the user to pick (see addConflict).
        conflicts: (Array.isArray(source.conflicts) ? source.conflicts : []).filter(item => item && typeof item === 'object' && typeof item.id === 'string')
            .map(item => ({ ...item, status: ['open', 'accepted', 'dismissed'].includes(item.status) ? item.status : 'open' })).slice(-40),
        // 0 = card timelines not built yet from the history (chats from before v1.36.0); seedTimelines sets 1.
        timelineVersion: source.timelineVersion === 1 ? 1 : 0,
    };
}

// Summaries that no longer exist (deleted, or rescanned under another id) leave the record.
export function pruneIntegrated(facts, knownHashes) {
    if (!facts.integrated) return 0;
    const known = knownHashes instanceof Set ? knownHashes : new Set(knownHashes);
    let dropped = 0;
    for (const hash of Object.keys(facts.integrated)) if (!known.has(hash)) { delete facts.integrated[hash]; dropped += 1; }
    return dropped;
}

export function cardMatchesName(card, name) {
    const key = normalizeName(name);
    return !!key && (normalizeName(card?.name) === key || (card?.aliases || []).some(alias => normalizeName(alias) === key));
}
export function isUserPersonaCard(card, userName = '') {
    if (!card || card.kind !== 'person') return false;
    if (cardMatchesName(card, '{{user}}')) return true;
    const clean = text(userName, 200);
    return !!clean && cardMatchesName(card, clean);
}

// Kinds that name the same sort of thing: a 约定 the model calls a thread one time and a rule the next is one card.
// A person, a place and an item with the same name are three.
const kindGroup = { person: 'person', relationship: 'relationship', place: 'place', item: 'item', thread: 'thread', rule: 'thread', note: 'note' };
export function findCards(cards, name, kind = null) {
    const group = kind ? kindGroup[kind] : null;
    return cards.filter(card => cardMatchesName(card, name) && (!group || kindGroup[card.kind] === group));
}
// A name names one card within its kind's group; without a kind, any card of that name.
export function findCard(cards, name, kind = null) {
    const matches = findCards(cards, name, kind);
    return matches.find(card => card.kind === kind) || matches.find(card => card.status === 'active') || matches[0] || null;
}

// Fields that state what is the case now. Anything a character says, believes or guesses goes to the note field
// instead, marked, so the model sees it as hearsay and the current state is not rewritten by it (except 认知, which
// explicitly records a person's epistemic boundaries, secrets known, and misconceptions).
export const currentStateFields = Object.freeze({ person: ['处境', '心境', '目标', '认知', '持有'], item: ['持有者'], relationship: ['当前关系'], thread: ['状态'], place: ['常在此处'] });
export const noteFieldOf = Object.freeze({ person: '备注', item: '描述', relationship: '态度', thread: '内容', place: '描述', rule: '说明', note: '内容' });
export const hearsayMarker = /【(?:声称|猜测|推测|传闻|已推翻|秘密)】|【[^】\n]{1,12}(?:认为|知道)】/;
const escapeRegExp = value => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// What a current-state field must not hold even when the model left out the marks: a value that opens with hearsay
// or a hedge, or with a known person saying or believing something. Returns the mark to add, or ''. Conservative:
// a value that opens with a place or an action (在酒馆听说了…, 沈砚说服了船长) is left alone.
export function reportedSpeech(value, people = []) {
    const source = String(value || '').trim();
    if (!source) return '';
    if (/^(?:据说|听说|传闻|传言|有人说|有传言|坊间传)/.test(source)) return '【传闻】';
    if (/^(?:似乎|好像|也许|或许|大概|可能|疑似|估计|兴许)/.test(source)) return '【猜测】';
    const names = [...new Set(people.map(name => String(name || '').trim()).filter(name => name.length >= 2))].sort((a, b) => b.length - a.length);
    if (!names.length) return '';
    const subject = `(${names.map(escapeRegExp).join('|')})`;
    if (new RegExp(`^${subject}(?:说(?![服明话笑书和情])|声称|自称|坚称|宣称|表示|承认自己)`).test(source)) return '【声称】';
    const belief = new RegExp(`^${subject}(?:以为|认为|相信|怀疑|猜测|觉得|坚信)`).exec(source);
    return belief ? `【${belief[1]}认为】` : '';
}
const clearMarker = /^【?清除】?$/;
// Added text joins the field on one line: an injected card is one line.
const appendText = (base, piece) => !piece ? base : String(base || '').includes(piece) ? base : base ? `${base}；${piece}` : piece;

// Something the model could not settle: the material contradicts a card and it cannot tell which is right, or one
// name may be two things. Kept open until the user picks; the card is not changed meanwhile.
function addConflict(facts, data, { now, taskId = null, floorTo = null }) {
    facts.conflicts ||= [];
    const same = facts.conflicts.find(item => item.status === 'open' && item.cardId === data.cardId && item.field === data.field && item.says === data.says);
    if (same) return null;
    const conflict = { id: `conflict-${getHash(`${now}|${data.cardId}|${data.field}|${data.says}|${facts.conflicts.length}`)}`, ...data, at: now, taskId, floorTo, status: 'open' };
    facts.conflicts.push(conflict);
    facts.conflicts = facts.conflicts.slice(-40);
    return conflict;
}

const occurrences = (haystack, needle) => {
    if (!needle || needle.length < 2) return 0;
    let count = 0, index = 0;
    while ((index = haystack.indexOf(needle, index)) >= 0) { count += 1; index += needle.length; }
    return count;
};
export function cardMentions(card, textValue) {
    const source = String(textValue || '').toLowerCase();
    return [card.name, ...card.aliases].reduce((sum, name) => sum + occurrences(source, String(name).toLowerCase()), 0);
}
export function cardTriggerHits(card, textValue) {
    if (!card?.triggers?.length) return 0;
    const source = String(textValue || '').toLowerCase();
    return card.triggers.reduce((sum, cue) => sum + occurrences(source, String(cue).toLowerCase()), 0);
}
export const cardInvolvesPerson = (person, card) => cardMentions(person, [card.name, ...(card.aliases || []), ...Object.values(card.fields || {})].join('\n')) > 0;

const EVIDENCE_STOP_TOKENS = new Set([
    '已经', '目前', '现在', '曾经', '正在', '这里', '那里', '这个', '那个', '自己', '他们', '她们', '我们', '你们',
    '因为', '所以', '但是', '不过', '如果', '虽然', '或者', '还是', '可能', '大概', '似乎', '好像', '其实', '确实',
    '明确', '确认', '原文', '楼层', '记录', '说法', '冲突', '现状', '不是', '没有', '已经', '可以', '应该', '需要',
    '转移', '改为', '变成', '成为', '依然', '仍然', '还是', '一直', '一起', '之后', '之前', '附近', '时候', '地方',
]);

export function extractCitedFloors(rawText = '') {
    const source = String(rawText || '');
    if (!source) return [];
    const found = new Set();
    const rangeRe = /第\s*(\d+)\s*(?:[—–\-~至到]\s*(\d+)\s*)?楼/g;
    let match;
    while ((match = rangeRe.exec(source))) {
        const a = Number(match[1]);
        if (Number.isInteger(a) && a >= 0) found.add(a);
        if (match[2] != null) {
            const b = Number(match[2]);
            if (Number.isInteger(b) && b >= 0) found.add(b);
        }
    }
    const plainFloorRe = /(\d+)\s*楼/g;
    while ((match = plainFloorRe.exec(source))) {
        const n = Number(match[1]);
        if (Number.isInteger(n) && n >= 0) found.add(n);
    }
    const hashFloorRe = /(?:^|[^\w])#(\d+)(?!\w)/g;
    while ((match = hashFloorRe.exec(source))) {
        const n = Number(match[1]);
        if (Number.isInteger(n) && n >= 0) found.add(n);
    }
    return [...found].sort((a, b) => a - b);
}

export function normalizeEvidenceList(evidence = null, evidenceFloors = null) {
    const byFloor = new Map();
    for (const raw of Array.isArray(evidence) ? evidence : []) {
        if (Number.isInteger(raw) && raw >= 0) {
            if (!byFloor.has(raw)) byFloor.set(raw, { floor: raw, text: '', reason: '' });
            continue;
        }
        if (!raw || typeof raw !== 'object') continue;
        const floor = Number(raw.floor);
        if (!Number.isInteger(floor) || floor < 0) continue;
        const prev = byFloor.get(floor);
        const textVal = String(raw.text || '').trim();
        const reasonVal = String(raw.reason || '').trim();
        if (!prev) {
            byFloor.set(floor, {
                floor,
                text: textVal,
                reason: reasonVal,
                ...(typeof raw.textHash === 'string' && raw.textHash ? { textHash: raw.textHash } : {}),
                ...(typeof raw.swipeKey === 'string' && raw.swipeKey ? { swipeKey: raw.swipeKey } : {}),
            });
        } else {
            if (!prev.text && textVal) prev.text = textVal;
            if (!prev.textHash && typeof raw.textHash === 'string' && raw.textHash) prev.textHash = raw.textHash;
            if (!prev.swipeKey && typeof raw.swipeKey === 'string' && raw.swipeKey) prev.swipeKey = raw.swipeKey;
            if (reasonVal && !prev.reason.includes(reasonVal)) prev.reason = prev.reason ? `${prev.reason}；${reasonVal}` : reasonVal;
        }
    }
    for (const rawFloor of Array.isArray(evidenceFloors) ? evidenceFloors : []) {
        const floor = Number(rawFloor);
        if (Number.isInteger(floor) && floor >= 0 && !byFloor.has(floor)) {
            byFloor.set(floor, { floor, text: '', reason: '' });
        }
    }
    return [...byFloor.values()].sort((a, b) => a.floor - b.floor);
}

export function conflictRelatedFloors(conflict, card = null) {
    const floors = new Set();
    if (Number.isInteger(conflict?.floorTo) && conflict.floorTo >= 0) floors.add(conflict.floorTo);
    for (const f of card?.floors || []) if (Number.isInteger(f) && f >= 0) floors.add(f);
    const asOfFloor = card?.asOf?.[conflict?.field];
    if (Number.isInteger(asOfFloor) && asOfFloor >= 0) floors.add(asOfFloor);
    const evFloor = card?.fieldEvidence?.[conflict?.field]?.floor;
    if (Number.isInteger(evFloor) && evFloor >= 0) floors.add(evFloor);
    return floors;
}

export function matchConflictEvidence(conflict, card = null, evidence = null) {
    const list = normalizeEvidenceList(evidence);
    if (!conflict || !list.length) return [];
    const related = conflictRelatedFloors(conflict, card);
    const conflictName = String(conflict.name || '').trim();
    const conflictNameLower = conflictName.toLowerCase();
    return list.filter(item => {
        if (related.has(item.floor)) return true;
        if (conflictName && item.reason && item.reason.includes(conflictName)) return true;
        if (item.text) {
            if (card && cardMentions(card, item.text) > 0) return true;
            if (conflictNameLower.length >= 2 && item.text.toLowerCase().includes(conflictNameLower)) return true;
        }
        return false;
    });
}

function evidenceGroundingTokens(rawValue = '') {
    const clean = String(rawValue || '')
        .toLowerCase()
        .replace(/【[^】]*】/g, ' ')
        .replace(/第\s*\d+\s*楼/g, ' ')
        .replace(/[\s，。！？、：；“”"'（）()【】\[\]《》<>·・\-—_\/|｜]+/g, ' ')
        .trim();
    if (!clean) return [];
    const tokens = new Set();
    for (const chunk of clean.split(' ')) {
        if (!chunk) continue;
        if (/^[a-z0-9_]+$/i.test(chunk)) {
            if (chunk.length >= 3 || (/^\d+$/.test(chunk) && chunk.length >= 2)) tokens.add(chunk);
            continue;
        }
        if (chunk.length === 1) continue;
        for (let i = 0; i <= chunk.length - 2; i++) {
            const bg = chunk.slice(i, i + 2);
            if (!EVIDENCE_STOP_TOKENS.has(bg)) tokens.add(bg);
        }
    }
    return [...tokens];
}

const NEGATION_EVIDENCE_RE = /(?:从未|从没|从不|并未|并没|并没有|没有|没能|没去|没在|没把|没拿|没搬|没来|没离开|并非|不是|绝非|绝不|决不|不再|不会|不可能|压根没|根本没|根本不|否认|矢口否认|辟谣|绝无此事|子虚乌有|纯属谣言|胡说|胡扯|瞎说|谎称|假装|假扮|伪装|实则并未|并非如此)/;
const UNCERTAIN_EVIDENCE_RE = /(?:据说|听说|传闻|传言|谣传|风传|有人说|坊间传|路人说|路人胡乱传言|似乎|好像|仿佛|或许|也许|大概|可能|恐怕|估计|猜测|怀疑|以为|误以为|如果|假如|要是|倘若|万一|假设|若非|若是|一旦|倘使|难道|是否|是不是)/;
const REALITY_CONTRAST_RE = /(?:其实|实则|实际上|事实上|真相是|但实际上|然而实际上|不过实际上|却是|却早已)/;
const JOINT_ACTOR_LINK_RE = /^[\s、]*(?:与|和|同|跟|及|以及|带着|携|拉着|扶着|陪着|陪同|并肩|一起|共同|一道)[\s、]*$/;
const QUESTION_ENDING_RE = /[？?]\s*$|吗[。！？!?\s]*$/;

function splitEvidenceSentences(textValue = '') {
    return (String(textValue || '').match(/[^。！？!?；;\n]+[。！？!?；;\n]?/g) || [])
        .map(s => s.trim())
        .filter(Boolean);
}

function splitEvidenceClauses(sentence = '') {
    return String(sentence || '')
        .split(/[，,、：:]+/)
        .map(s => s.trim())
        .filter(Boolean);
}

function cardNameList(card, fallbackName = '') {
    const names = [];
    if (card) {
        if (card.name) names.push(String(card.name).trim());
        for (const a of card.aliases || []) if (String(a || '').trim()) names.push(String(a).trim());
    } else if (fallbackName) {
        names.push(String(fallbackName).trim());
    }
    return [...new Set(names.filter(n => n.length >= 2))];
}

function lastMentionRangeBefore(clauseLower, names, limitPos) {
    let best = null;
    for (const rawName of names) {
        const needle = rawName.toLowerCase();
        let idx = clauseLower.indexOf(needle);
        while (idx >= 0 && idx < limitPos) {
            if (!best || idx > best.start) best = { start: idx, end: idx + needle.length };
            idx = clauseLower.indexOf(needle, idx + 1);
        }
    }
    return best;
}

function clauseMentionsTarget(clause, card, conflictName) {
    if (!clause) return false;
    if (card && cardMentions(card, clause) > 0) return true;
    if (card?.kind === 'relationship' && card.fields?.双方) {
        const pair = String(card.fields.双方 || '').split(/[、，,与和跟&×↔—–\-\/\s]+/).map(s => s.trim()).filter(s => s.length >= 2);
        const lower = clause.toLowerCase();
        if (pair.length >= 2 && pair.every(name => lower.includes(name.toLowerCase()))) return true;
    }
    const nameLower = String(conflictName || '').trim().toLowerCase();
    return nameLower.length >= 2 && clause.toLowerCase().includes(nameLower);
}

function clauseMentionsOtherPerson(clause, card, otherCards = []) {
    if (!clause || !otherCards.length) return false;
    for (const other of otherCards) {
        if (!other || other.id === card?.id || other.kind !== 'person') continue;
        if (cardMentions(other, clause) > 0) return true;
    }
    return false;
}

function verifySnippetGrounding({ snippetText = '', card = null, openItem = null, nextVal = '', excludeFromTokens = '', allCards = [] } = {}) {
    const rawSnippet = String(snippetText || '').trim();
    if (!rawSnippet) return { ok: null, code: 'no_text' };
    const trimmed = String(nextVal || '').replace(/【[^】]*】/g, '').trim();
    const trimmedLower = trimmed.toLowerCase();
    if (!trimmedLower) return { ok: false, code: 'ungrounded_accept' };

    const allNextTokens = evidenceGroundingTokens(trimmedLower);
    const excludeTokenSet = new Set(evidenceGroundingTokens(excludeFromTokens || ''));
    const deltaTokens = allNextTokens.filter(tok => !excludeTokenSet.has(tok));
    const targetTokens = deltaTokens.length ? deltaTokens : allNextTokens;
    const minTokenHits = targetTokens.length >= 3 ? 2 : 1;

    const claimIsNegative = NEGATION_EVIDENCE_RE.test(trimmed);
    const claimIsUncertain = UNCERTAIN_EVIDENCE_RE.test(trimmed);
    const targetNames = cardNameList(card, openItem?.name);
    const otherPeople = (Array.isArray(allCards) ? allCards : []).filter(c => c && c.kind === 'person' && c.id !== card?.id);
    const otherNames = otherPeople.flatMap(p => cardNameList(p));

    const matchValueInClause = clause => {
        const lower = clause.toLowerCase();
        if (trimmedLower.length >= 2) {
            const exactPos = lower.indexOf(trimmedLower);
            if (exactPos >= 0) return { hit: true, pos: exactPos };
        }
        if (targetTokens.length) {
            let hits = 0;
            let earliestPos = Infinity;
            for (const tok of targetTokens) {
                const pos = lower.indexOf(tok);
                if (pos >= 0) {
                    hits += 1;
                    if (pos < earliestPos) earliestPos = pos;
                }
            }
            if (hits >= minTokenHits) return { hit: true, pos: earliestPos };
            return { hit: false, pos: -1 };
        }
        if (trimmedLower.length === 1) {
            const pos = lower.indexOf(trimmedLower);
            if (pos >= 0) return { hit: true, pos };
        }
        return { hit: false, pos: -1 };
    };

    const sentences = splitEvidenceSentences(rawSnippet);
    let sawNegatedOrUncertain = false;
    let sawEntityMismatch = false;
    let prevSentenceHadTarget = false;

    for (const sentence of sentences) {
        const sentenceIsQuestion = QUESTION_ENDING_RE.test(sentence);
        const clauses = splitEvidenceClauses(sentence);
        let activeSubjectIsTarget = false;
        let sentenceMatchedTarget = false;
        // Hearsay and conditional scope ("据说，...", "如果...，她就会...") persist across commas in the same sentence
        // unless explicitly broken by a reality-contrast pivot ("其实 / 实则 / 事实上").
        let sentenceUncertainScope = false;

        for (let i = 0; i < clauses.length; i++) {
            const clause = clauses[i];
            const clauseLower = clause.toLowerCase();
            if (REALITY_CONTRAST_RE.test(clause)) {
                sentenceUncertainScope = false;
            } else if (UNCERTAIN_EVIDENCE_RE.test(clause)) {
                sentenceUncertainScope = true;
            }

            const mentionsTarget = clauseMentionsTarget(clause, card, openItem?.name);
            const mentionsOther = !mentionsTarget && clauseMentionsOtherPerson(clause, card, otherPeople);

            if (mentionsTarget) {
                activeSubjectIsTarget = true;
                sentenceMatchedTarget = true;
            } else if (mentionsOther) {
                activeSubjectIsTarget = false;
            } else if (i === 0 && prevSentenceHadTarget && /^(?:他|她|它|其|此人|这人|对方)/.test(clause)) {
                activeSubjectIsTarget = true;
            }

            const valueMatch = matchValueInClause(clause);
            if (!valueMatch.hit) continue;

            // Check multi-entity actor proximity inside the same clause:
            // e.g. "林晚目送沈砚搬入城东药铺" -> 沈砚 is the direct actor before "搬入", NOT 林晚!
            // Joint actions ("林晚与沈砚一起搬入...") remain bound to both.
            let actorBelongsToOther = false;
            if (card?.kind === 'person' && otherNames.length && valueMatch.pos > 0) {
                const otherBefore = lastMentionRangeBefore(clauseLower, otherNames, valueMatch.pos);
                if (otherBefore) {
                    const targetBefore = lastMentionRangeBefore(clauseLower, targetNames, valueMatch.pos);
                    if (!targetBefore) {
                        actorBelongsToOther = true;
                    } else if (otherBefore.start > targetBefore.start) {
                        const between = clause.slice(targetBefore.end, otherBefore.start).trim();
                        if (!JOINT_ACTOR_LINK_RE.test(between)) actorBelongsToOther = true;
                    }
                }
            }

            // Entity binding: clause must target this card (or inherit subject in same sentence / direct pronoun continuation),
            // or for non-person cards (item/place/thread/rule) allow sentence-level mention of the card or holder.
            const entityBound = !actorBelongsToOther && (
                activeSubjectIsTarget
                || (card && card.kind !== 'person' && (sentenceMatchedTarget || clauseMentionsTarget(sentence, card, openItem?.name)))
            );
            if (!entityBound && (card || openItem?.name)) {
                sawEntityMismatch = true;
                continue;
            }

            const clauseHasNegation = NEGATION_EVIDENCE_RE.test(clause);
            const clauseHasUncertain = UNCERTAIN_EVIDENCE_RE.test(clause) || sentenceUncertainScope || sentenceIsQuestion;

            if (!claimIsNegative && clauseHasNegation) {
                sawNegatedOrUncertain = true;
                continue;
            }
            if (claimIsNegative && !clauseHasNegation) {
                sawNegatedOrUncertain = true;
                continue;
            }
            if (!claimIsUncertain && clauseHasUncertain) {
                sawNegatedOrUncertain = true;
                continue;
            }
            const excerpt = clip(sentence.length <= 56 ? sentence : clause, 56);
            return { ok: true, code: 'grounded', matchedClause: excerpt };
        }
        prevSentenceHadTarget = sentenceMatchedTarget;
    }

    if (sawNegatedOrUncertain) return { ok: false, code: 'negated_or_uncertain_evidence' };
    if (sawEntityMismatch) return { ok: false, code: 'entity_mismatch_evidence' };
    return { ok: false, code: 'ungrounded_accept' };
}

const DISTINCT_ROLE_GROUPS = [
    ['长女', '次女', '三女', '幼女', '小女'],
    ['长子', '次子', '三子', '幼子', '小儿'],
    ['长兄', '次兄', '兄长', '大哥', '二哥', '三哥', '哥哥', '弟弟', '小弟'],
    ['长姐', '次姐', '大姐', '二姐', '三姐', '姐姐', '妹妹', '小妹'],
    ['大少爷', '二少爷', '三少爷', '四少爷'],
    ['大小姐', '二小姐', '三小姐', '四小姐'],
    ['大师兄', '二师兄', '三师兄', '师兄', '师弟'],
    ['大师姐', '二师姐', '三师姐', '师姐', '师妹'],
    ['父亲', '母亲', '爸爸', '妈妈', '父王', '母后'],
    ['左护法', '右护法'],
];
const ALIAS_REL_RE = /^(?:马甲|别名|化名|真身|同人|同一人|分身|旧名|曾用名|alias|same_as)$/i;

/**
 * Returns true when two same-kind cards carry strong evidence of being distinct individuals rather than aliases
 * (e.g. an active relationship card connects them, explicit non-alias relation links them, or contrasting
 * kinship/ordinal titles like 「林家长女」 vs 「林家次女」).
 */
export function cardsLookDistinctEntities(a, b, allCards = []) {
    if (!a || !b || a.id === b.id) return false;
    const nameA = String(a.name || '').trim();
    const nameB = String(b.name || '').trim();
    if (nameA && nameB) {
        for (const group of DISTINCT_ROLE_GROUPS) {
            const tokA = group.find(tok => nameA.includes(tok));
            const tokB = group.find(tok => nameB.includes(tok));
            if (tokA && tokB && tokA !== tokB && nameA.replace(tokA, '') === nameB.replace(tokB, '')) {
                return true;
            }
        }
    }
    const relA = (a.relations || []).some(r => r && !ALIAS_REL_RE.test(String(r.rel || '').trim()) && cardMatchesName(b, r.target));
    const relB = (b.relations || []).some(r => r && !ALIAS_REL_RE.test(String(r.rel || '').trim()) && cardMatchesName(a, r.target));
    if (relA || relB) return true;
    if (a.kind === 'person' && b.kind === 'person' && Array.isArray(allCards)) {
        for (const c of allCards) {
            if (!c || c.kind !== 'relationship' || c.status === 'retired') continue;
            if (cardInvolvesPerson(a, c) && cardInvolvesPerson(b, c)) return true;
        }
    }
    return false;
}

export function verifyConflictResolution({ openItem, card = null, verdict = '', nextVal = '', reason = '', evidenceList = [], allCards = [] } = {}) {
    if (!openItem || !verdict) return { ok: false, code: 'invalid', message: '裁决信息不完整，已保留由你裁决' };
    if (!Array.isArray(evidenceList) || !evidenceList.length) {
        return { ok: false, code: 'no_evidence', message: `冲突「${openItem.name}·${openItem.field}」缺少原文证据核查，已保留由你裁决` };
    }
    const evidenceByFloor = new Map(evidenceList.map(item => [item.floor, item]));
    const citedFloors = extractCitedFloors(reason);
    const citedVerified = citedFloors.filter(f => evidenceByFloor.has(f));
    if (citedFloors.length && !citedVerified.length) {
        return { ok: false, code: 'cited_floor_not_in_evidence', message: `冲突「${openItem.name}·${openItem.field}」引用的楼层不在本次原文核查范围内，已保留由你裁决` };
    }
    const matchedAll = matchConflictEvidence(openItem, card, evidenceList);
    const matchedFloorSet = new Set(matchedAll.map(item => item.floor));
    let candidates;
    if (citedVerified.length) {
        candidates = citedVerified
            .map(f => evidenceByFloor.get(f))
            .filter(item => item && (matchedFloorSet.has(item.floor) || (item.text && card && cardMentions(card, item.text) > 0)));
        if (!candidates.length) {
            return { ok: false, code: 'irrelevant_evidence_floor', message: `冲突「${openItem.name}·${openItem.field}」引用的原文楼层与该卡片无关，已保留由你裁决` };
        }
    } else {
        if (!String(reason || '').trim() || !matchedAll.length) {
            return { ok: false, code: 'missing_conflict_evidence', message: `冲突「${openItem.name}·${openItem.field}」未附对应原文证据，已保留由你裁决` };
        }
        candidates = matchedAll;
    }
    // #02: Require actual raw-text snippets — bare floor numbers without prose can locate a floor, never auto-adjudicate.
    const candidateSnippets = candidates
        .filter(item => item && String(item.text || '').trim())
        .sort((a, b) => (a.floor ?? 0) - (b.floor ?? 0));
    if (!candidateSnippets.length) {
        return {
            ok: false,
            code: 'missing_evidence_text',
            message: `冲突「${openItem.name}·${openItem.field}」仅有楼层编号、缺少原文正文核验，已保留由你裁决`,
        };
    }
    // #01: Inspect the full union of cited AND all conflict-matched snippets (sorted chronologically) so a model
    // cannot cherry-pick an earlier floor to dismiss a real later floor or hide a strictly later contradiction.
    const inspectMap = new Map();
    for (const item of [...matchedAll, ...candidateSnippets]) {
        if (!item || !String(item.text || '').trim()) continue;
        if (!inspectMap.has(item.floor)) inspectMap.set(item.floor, item);
    }
    const textSnippets = [...inspectMap.values()].sort((a, b) => (a.floor ?? 0) - (b.floor ?? 0));
    const candidateFloorSet = new Set(candidateSnippets.map(item => item.floor));

    const targetSaysVal = verdict === 'accept' ? nextVal : openItem.says;
    const affirmSays = [];
    const negatedSays = [];
    const affirmCurrent = [];
    let bestAcceptFailCode = 'ungrounded_accept';
    const isItemOwnerConflict = card?.kind === 'item' && openItem?.field === '持有者';
    for (const item of textSnippets) {
        const saysCheck = isItemOwnerConflict
            ? verifyOwnershipTransferGrounding({ snippetText: item.text, card, from: openItem.current || '', to: targetSaysVal, allCards })
            : verifySnippetGrounding({ snippetText: item.text, card, openItem, nextVal: targetSaysVal, excludeFromTokens: openItem.current || '', allCards });
        if (saysCheck.ok === true) {
            affirmSays.push({ item, matchedClause: saysCheck.matchedClause || '' });
        } else {
            if (saysCheck.code === 'negated_or_uncertain_evidence' || saysCheck.code === 'ownership_counter_evidence') {
                negatedSays.push(item);
                if (candidateFloorSet.has(item.floor)) bestAcceptFailCode = saysCheck.code;
            } else if (saysCheck.code === 'entity_mismatch_evidence' && candidateFloorSet.has(item.floor) && bestAcceptFailCode === 'ungrounded_accept') {
                bestAcceptFailCode = saysCheck.code;
            }
        }
        if (openItem.current) {
            const currentCheck = isItemOwnerConflict
                ? verifyOwnershipTransferGrounding({ snippetText: item.text, card, from: targetSaysVal || '', to: openItem.current, allCards })
                : verifySnippetGrounding({ snippetText: item.text, card, openItem, nextVal: openItem.current, excludeFromTokens: targetSaysVal || '', allCards });
            if (currentCheck.ok === true) {
                affirmCurrent.push(item);
            }
        }
    }

    if (verdict === 'accept') {
        const citedAffirms = affirmSays.filter(a => candidateFloorSet.has(a.item.floor));
        if (!citedAffirms.length) {
            if (bestAcceptFailCode === 'negated_or_uncertain_evidence' || bestAcceptFailCode === 'ownership_counter_evidence') {
                return { ok: false, code: bestAcceptFailCode, message: `冲突「${openItem.name}·${openItem.field}」的原文包含否定、反证、传闻或假设表述，不能作为实锤自动结案，已保留由你裁决` };
            }
            if (bestAcceptFailCode === 'entity_mismatch_evidence') {
                return { ok: false, code: bestAcceptFailCode, message: `冲突「${openItem.name}·${openItem.field}」的原文片段未直接指向该卡片对象，未自动升为实锤，已保留由你裁决` };
            }
            return { ok: false, code: 'ungrounded_accept', message: `冲突「${openItem.name}·${openItem.field}」的原文片段未直接印证新说法，未自动升为实锤，已保留由你裁决` };
        }
        const latestAccept = citedAffirms.at(-1);
        // If a strictly later floor negated the new claim or re-affirmed the old state, keep open for user adjudication.
        const contradictedLater = negatedSays.some(n => (n.floor ?? -1) > (latestAccept.item.floor ?? -1))
            || affirmCurrent.some(c => (c.floor ?? -1) > (latestAccept.item.floor ?? -1));
        if (contradictedLater) {
            return { ok: false, code: 'accept_contradicted_later', message: `冲突「${openItem.name}·${openItem.field}」存在更晚楼层的相反或存疑原文，未自动升为实锤，已保留由你裁决` };
        }
        return { ok: true, verifiedFloor: latestAccept.item.floor, verifiedEvidence: latestAccept.item, matchedClause: latestAccept.matchedClause };
    }

    // Dismiss verification: whenever ANY inspected raw snippet affirmatively grounds openItem.says, never auto-dismiss.
    if (affirmSays.length) {
        return { ok: false, code: 'dismiss_contradicted_by_evidence', message: `冲突「${openItem.name}·${openItem.field}」的原文支持新说法（或跨楼存在新旧并列证据），已拦截驳回并保留由你裁决` };
    }
    const citedNegated = negatedSays.filter(n => candidateFloorSet.has(n.floor));
    const citedCurrent = affirmCurrent.filter(c => candidateFloorSet.has(c.floor));
    const dismissSupport = citedNegated.length ? citedNegated.at(-1) : (citedCurrent.length ? citedCurrent.at(-1) : null);
    if (dismissSupport) {
        return { ok: true, verifiedFloor: dismissSupport.floor, verifiedEvidence: dismissSupport };
    }
    return { ok: false, code: 'ungrounded_dismiss', message: `冲突「${openItem.name}·${openItem.field}」的原文不足以直接驳回新说法，已保留由你裁决` };
}

// Cards to send or inject for a piece of text: the ones it names (or triggers), pinned ones, and open 线索. Notes are the
// user's own guidance and come along too. A card that ended (a death, a closed 约定) comes only when the text
// names it. Ordered by how often the text names them. `namedOnly`: just the ones it names or triggers (a 整理 request).
export function selectRelevantCards(cards, textValue, { max = 40, includeNotes = true, namedOnly = false } = {}) {
    const scored = cards.map(card => ({ card,
        score: cardMentions(card, textValue) + (card.status === 'active' ? cardTriggerHits(card, textValue) * 0.5 : 0) + (namedOnly || card.status !== 'active' ? 0
            : (card.pinned ? 1000 : 0) + (isOpenThread(card) ? 100 : 0) + (includeNotes && card.kind === 'note' ? 500 : 0)) }));
    return scored.filter(item => item.score > 0).sort((a, b) => b.score - a.score).slice(0, Math.max(1, max)).map(item => item.card);
}

// Incoming field values: a string replaces, null (or 【清除】) clears, an omitted or empty one keeps. `add` holds
// sentences to append instead, so a model that has one thing to add need not copy the field to say it.
const cleanIncoming = (kind, fields) => {
    const set = {}, clear = [];
    for (const key of factFields[kind]) {
        const raw = fields?.[key];
        if (raw === null) { clear.push(key); continue; }
        const value = text(raw);
        if (clearMarker.test(value)) clear.push(key);
        else if (value) set[key] = value;
    }
    return { set, clear };
};

// Writes one 整理事实 result into the cards. Fields the model leaves out or empties are unchanged (省略=保持);
// fields the user edited are kept unless `overrideUser`. `sources` are the summaries this result read
// ({ hash, revision }): they are recorded as integrated, and the history entry carries them so an undo reopens them.
// Returns the history entry; a result that changed nothing still leaves a light entry (changes: []) when it read
// anything, so "checked" and "changed" are both on record. Null only when there was nothing at all to record.
// Time order: `floorFrom`–`floorTo` are the floors the material covers. A current-state field (or the card's end)
// set from a later floor is not replaced by material from before it: the older value goes into 经过 as what was
// true then. A card's status changes only through `retired` / `revived`, never because the card was mentioned.
// `mentionFloors(card)`: the floors of this result's material that mention the card (the controller reads the
// summaries); they go onto the card and the changes in its 经过.
export function applyFactsUpdate(facts, parsed, { trigger = 'facts', deep = false, stageHash = null, deepStages = [], deepChunkProgress = null, taskId = null, floorFrom = null, floorTo = null, sources = [], mentionFloors = null, evidence = null, evidenceFloors = null, fingerprintForFloor = null, now = new Date().toISOString(), overrideUser = false } = {}) {
    const floorBefore = facts.lastIntegratedFloor ?? -1;
    const from = Number.isInteger(floorFrom) ? floorFrom : Number.isInteger(floorTo) ? floorTo : null;
    // #07: Uniformly stamp live floor prose fingerprints (`textHash` / `swipeKey`) onto newly ingested evidence
    // so normal fact cards and deep-reconciled cards share the exact same live retcon/swipe staleness detection.
    const singleFloorBatch = Number.isInteger(from) && Number.isInteger(floorTo) && from === floorTo;
    const stampEvidenceFingerprint = (entry, rawEv = null) => {
        if (!entry || typeof entry !== 'object' || entry.textHash || typeof fingerprintForFloor !== 'function') return entry;
        if (!Number.isInteger(entry.floor)) return entry;
        const explicitFloor = (rawEv && typeof rawEv === 'object' && Number.isInteger(Number(rawEv.floor)) && rawEv.floor !== '' && rawEv.floor != null)
            || extractFloorRefs(typeof rawEv === 'string' ? rawEv : (rawEv?.quote || rawEv?.note || entry.quote || ''), { max: 1 }).length > 0;
        const fp = fingerprintForFloor(entry.floor);
        if (!fp?.textHash) return entry;
        if (!explicitFloor && !singleFloorBatch) {
            // In multi-floor batches, only bind the fallback batch-end floor when its cleaned prose matches a token from the quote.
            const tokens = evidenceGroundingTokens(entry.quote || '');
            const cleanLower = String(fp.cleaned || '').toLowerCase();
            if (!tokens.length || !cleanLower || !tokens.some(tok => cleanLower.includes(tok))) return entry;
        }
        return {
            ...entry,
            textHash: fp.textHash,
            ...(fp.swipeKey ? { swipeKey: fp.swipeKey } : {}),
        };
    };
    // Material older than what the field already says: its last floor is before the floor the field holds from.
    const older = (card, field) => { const since = Number.isInteger(floorTo) ? stateFloor(facts, card, field) : null; return since != null && floorTo < since ? since : null; };
    const markState = (card, fields) => { if (from == null) return; card.asOf = { ...(card.asOf || {}) }; for (const field of fields) card.asOf[field] = from; };
    const pastIds = new Set();
    // Speakers for the hearsay check: the people on record and the ones this result names.
    const people = [...facts.cards, ...(Array.isArray(parsed?.cards) ? parsed.cards : [])].filter(card => card?.kind === 'person')
        .flatMap(card => [card.name, ...(Array.isArray(card.aliases) ? card.aliases : [])]);
    const changes = [], warnings = [], conflictIds = [];
    const entryId = `facts-${getHash(`${now}|${(facts.revision || 0) + 1}|${stageHash || ''}`)}`;
    // Capture in-memory pre-transaction milestone state per touched card so undo computes an exact net diff
    // (immune to intra-transaction add-then-evict resurrection without bloating persisted history JSON).
    const preTxMilestones = new Map();
    const capturePreTxMilestones = card => {
        if (!card || card.kind === 'note' || preTxMilestones.has(card.id)) return;
        preTxMilestones.set(card.id, {
            hot: Array.isArray(card.milestones) ? structuredClone(card.milestones) : [],
            archive: Array.isArray(card.milestoneArchive) ? structuredClone(card.milestoneArchive) : [],
        });
    };
    const finalizeMilestoneTxDiff = (card, change) => {
        const pre = preTxMilestones.get(card.id);
        if (!pre) return;
        const postHot = Array.isArray(card.milestones) ? card.milestones : [];
        const postArch = Array.isArray(card.milestoneArchive) ? card.milestoneArchive : [];
        const postHotById = new Map(postHot.map(item => [item.id, item]));
        const postArchById = new Map(postArch.map(item => [item.id, item]));
        const evicted = [];
        const demoted = [];
        const archiveEvicted = [];
        const mutated = [];
        for (const preItem of pre.hot) {
            const inHot = postHotById.get(preItem.id);
            if (inHot) {
                if (JSON.stringify(preItem) !== JSON.stringify(inHot)) {
                    mutated.push({ bucket: 'hot', before: structuredClone(preItem) });
                }
                continue;
            }
            const inArch = postArchById.get(preItem.id);
            if (inArch) {
                if (JSON.stringify(preItem) === JSON.stringify(inArch)) {
                    demoted.push(preItem.id);
                } else {
                    mutated.push({ bucket: 'hot', before: structuredClone(preItem) });
                }
                continue;
            }
            evicted.push(structuredClone(preItem));
        }
        for (const preItem of pre.archive) {
            const inArch = postArchById.get(preItem.id);
            if (inArch) {
                if (JSON.stringify(preItem) !== JSON.stringify(inArch)) {
                    mutated.push({ bucket: 'archive', before: structuredClone(preItem) });
                }
                continue;
            }
            const inHot = postHotById.get(preItem.id);
            if (inHot) {
                mutated.push({ bucket: 'archive', before: structuredClone(preItem) });
                continue;
            }
            archiveEvicted.push(structuredClone(preItem));
        }
        delete change.milestonesEvicted;
        delete change.milestonesDemoted;
        delete change.milestonesArchiveEvicted;
        delete change.milestonesMutated;
        if (evicted.length) change.milestonesEvicted = evicted;
        if (demoted.length) change.milestonesDemoted = demoted;
        if (archiveEvicted.length) change.milestonesArchiveEvicted = archiveEvicted;
        if (mutated.length) change.milestonesMutated = mutated;
    };
    const makeMilestoneTxCallbacks = () => ({});
    const touched = new Set();
    const conflict = data => { const made = addConflict(facts, data, { now, taskId, floorTo }); if (made) conflictIds.push(made.id); };
    const verifiedEvidenceList = normalizeEvidenceList(evidence, evidenceFloors);
    const isDeepPass = !!deep || trigger === 'deep' || trigger === 'deep_manual' || (trigger === 'review' && (deepStages.length > 0 || verifiedEvidenceList.length > 0 || (Array.isArray(parsed?.resolveConflicts) && parsed.resolveConflicts.length > 0)));
    // Open-conflict guard: disputed fields cannot be silently overwritten or promoted to `fact` via plain `cards` writes
    // in the same reply; they must pass the evidence-gated `resolveConflicts` path below.
    const openConflictsByCardField = new Map();
    for (const item of facts.conflicts || []) {
        if (!item || item.status !== 'open') continue;
        const c = facts.cards.find(card => card.id === item.cardId) || findCard(facts.cards, item.name, item.kind);
        if (c && item.field) openConflictsByCardField.set(`${c.id}|${item.field}`, item);
    }
    const resolveTargetCardFields = new Set();
    for (const raw of Array.isArray(parsed?.resolveConflicts) ? parsed.resolveConflicts : []) {
        const targetId = text(raw?.id, 120), targetName = text(raw?.name, 200), targetField = text(raw?.field, 50);
        const match = (facts.conflicts || []).find(item => {
            if (!item || item.status !== 'open') return false;
            if (targetId && item.id === targetId) return true;
            if (!targetName) return false;
            const cCard = facts.cards.find(c => c.id === item.cardId);
            const nameMatch = normalizeName(item.name) === normalizeName(targetName) || (cCard && cardMatchesName(cCard, targetName));
            return nameMatch && (!targetField || item.field === targetField);
        });
        if (!match) continue;
        const c = facts.cards.find(card => card.id === match.cardId) || findCard(facts.cards, match.name, match.kind);
        if (c && match.field) resolveTargetCardFields.add(`${c.id}|${match.field}`);
    }
    (Array.isArray(parsed?.cards) ? parsed.cards : []).forEach((incoming, index) => {
        const name = text(incoming?.name, 200);
        const kind = factKinds.includes(incoming?.kind) ? incoming.kind : null;
        if (!name) { warnings.push(`第 ${index + 1} 张卡没有名字，已跳过`); return; }
        if (trigger !== 'user' && /^(?:\{\{?[^}]{1,28}\}?\}|<[^>]{1,28}>|名字|姓名|名称|角色名|人物名|卡名|对方卡名|保留名|旧名|物品名|地点名|线索名|关系名|未知|暂无|无)$/i.test(name)) {
            warnings.push(`第 ${index + 1} 张卡名「${name}」像模板占位词，已跳过`);
            return;
        }
        if (kind === 'note') { warnings.push(`「${name}」是便签，模型不能修改，已跳过`); return; }
        const aliases = (Array.isArray(incoming.aliases) ? incoming.aliases : []).map(alias => text(alias, 200)).filter(Boolean);
        // The model may lead with a new spelling and give the recorded name as an alias. A name (or the names
        // together) that could mean two cards is not guessed at: the cards stay and the user decides.
        const candidates = [...new Set([name, ...aliases].flatMap(value => findCards(facts.cards, value, kind)))];
        if (candidates.length > 1) {
            const names = candidates.map(item => item.name);
            warnings.push(`「${name}」可能指 ${names.join('、')} 中的哪一个不明确，没有改动`);
            conflict({ cardId: candidates[0].id, name: candidates[0].name, kind: candidates[0].kind, field: '身份', current: names.join(' / '),
                says: `材料里的「${name}」${aliases.length ? `（别名 ${aliases.join('、')}）` : ''}同时对上了 ${names.join(' 和 ')}，可能是同一个，也可能不是` });
            return;
        }
        let card = candidates[0] || null;
        if (!card && !kind) { warnings.push(`「${name}」类型不明（${String(incoming?.kind || '')}），已跳过`); return; }
        if (card?.kind === 'note') { warnings.push(`「${name}」是便签，模型不能修改，已跳过`); return; }
        if (card && touched.has(card.id)) return;
        const targetKind = card?.kind || kind;
        const { set: fields, clear } = cleanIncoming(targetKind, incoming.fields);
        const { set: added } = cleanIncoming(targetKind, incoming.add);
        // Hearsay in a current-state field moves to the note field, marked as it came.
        const note = noteFieldOf[targetKind];
        for (const key of currentStateFields[targetKind] || []) {
            if (!note || key === note || key === '认知' || key === '心境') continue;
            for (const incomingFields of [fields, added]) {
                if (!incomingFields[key]) continue;
                const mark = hearsayMarker.test(incomingFields[key]) ? '' : reportedSpeech(incomingFields[key], people);
                if (!mark && !hearsayMarker.test(incomingFields[key])) continue;
                if (incomingFields === fields) fields[note] = appendText(fields[note] ?? card?.fields[note] ?? '', mark + fields[key]);
                else added[note] = appendText(added[note], mark + added[key]);
                delete incomingFields[key];
                warnings.push(`「${name}」的${key}写的是传闻或猜测，已移到${note}`);
            }
        }
        const incomingCardConf = typeof incoming.confidence === 'string' ? normalizeConfidence(incoming.confidence) : '';
        const incomingClearConf = incoming.confidence === null || (typeof incoming.confidence === 'string' && clearMarker.test(text(incoming.confidence, 20)));
        const incomingFieldConf = normalizeFieldConfidence(
            incoming.fieldConfidence || (incoming.confidence && typeof incoming.confidence === 'object' ? incoming.confidence : null),
            targetKind
        );
        const incomingEvidenceRaw = incoming.fieldEvidence ?? incoming.evidence;
        const incomingFieldEv = incomingEvidenceRaw && typeof incomingEvidenceRaw === 'object' && !Array.isArray(incomingEvidenceRaw)
            ? Object.fromEntries(
                Object.entries(normalizeFieldEvidence(incomingEvidenceRaw, targetKind, floorTo))
                    .map(([k, v]) => [k, stampEvidenceFingerprint(v, incomingEvidenceRaw[k])])
            )
            : {};
        const incomingScalarEv = typeof incomingEvidenceRaw === 'string'
            ? stampEvidenceFingerprint(normalizeEvidenceEntry(incomingEvidenceRaw, floorTo), incomingEvidenceRaw)
            : null;
        if (!card) {
            for (const [key, value] of Object.entries(added)) fields[key] = appendText(fields[key], value);
            const initRelations = normalizeRelations(incoming.relations, name, aliases);
            if (!Object.keys(fields).length && !initRelations.length) { warnings.push(`「${name}」没有任何内容，已跳过`); return; }
            const initEvidence = { ...incomingFieldEv };
            if (incomingScalarEv && !Object.keys(initEvidence).length) {
                const primaryKey = factFields[targetKind].find(key => fields[key]);
                if (primaryKey) initEvidence[primaryKey] = incomingScalarEv;
            }
            card = normalizeCard({
                id: `fact-${getHash(`${kind}|${name}|${now}|${index}`)}`, kind, name, aliases, triggers: incoming.triggers, relations: initRelations,
                causes: incoming.causes || incoming.causalFloors, fields,
                ...(incomingCardConf ? { confidence: incomingCardConf } : {}),
                ...(Object.keys(incomingFieldConf).length ? { fieldConfidence: incomingFieldConf } : {}),
                ...(Object.keys(initEvidence).length ? { fieldEvidence: initEvidence } : {}),
                updatedAt: now, sourceStage: stageHash,
            }, index);
            markState(card, transitionFields(kind).filter(key => card.fields[key]));
            facts.cards.push(card);
            touched.add(card.id);
            changes.push({ cardId: card.id, kind: card.kind, name: card.name, created: true, before: null, after: { ...card.fields }, ...(card.relations?.length ? { relationsAfter: card.relations.map(item => ({ ...item })) } : {}), statusBefore: null, statusAfter: 'active', kept: [] });
            return;
        }
        const before = { ...card.fields }, kept = [];
        const metaBefore = {
            updatedAt: card.updatedAt, updatedBy: card.updatedBy, sourceStage: card.sourceStage,
            aliases: [...card.aliases], triggers: [...(card.triggers || [])], triggersBy: card.triggersBy || 'facts',
            ...(card.relations?.length ? { relations: card.relations.map(item => ({ ...item })) } : {}),
            ...(card.causalFloors ? { causalFloors: [...card.causalFloors] } : {}),
            confidence: card.confidence || '',
            fieldConfidence: card.fieldConfidence ? { ...card.fieldConfidence } : null,
            fieldEvidence: card.fieldEvidence ? structuredClone(card.fieldEvidence) : null,
            asOf: { ...(card.asOf || {}) }, statusBy: card.statusBy,
        };
        const after = { ...card.fields };
        const stateKeys = transitionFields(card.kind);
        const stale = (key, value) => {
            if (!stateKeys.includes(key) || (card.fields[key] || '') === value) return false;
            const since = older(card, key);
            if (since == null) return false;
            warnings.push(`「${card.name}」的${key}来自第 ${floorTo} 楼，早于现状（第 ${since} 楼起），保留现状${value ? '，旧的记进经过' : ''}`);
            if (value) { recordTransition(card, { field: key, from: value, to: card.fields[key] || '', floor: floorTo, at: now, entryId, past: true }); pastIds.add(card.id); }
            return true;
        };
        const isDisputedField = key => {
            if (overrideUser) return false;
            const cfKey = `${card.id}|${key}`;
            if (!openConflictsByCardField.has(cfKey)) return false;
            return isDeepPass || resolveTargetCardFields.has(cfKey);
        };
        // #03 & #05: Track per-field outcome (`rejectedFields`: userLocked / disputed / rejectedAsStale) so
        // confidence and evidence updates strictly obey the same atomic decision as field value writes.
        const blockedConflictFields = new Set();
        const rejectedFields = new Set();
        for (const [key, value] of Object.entries(fields)) {
            if (!overrideUser && card.userFields.includes(key) && card.fields[key] && card.fields[key] !== value) { kept.push(key); rejectedFields.add(key); continue; }
            if (isDisputedField(key) && card.fields[key] !== value) { blockedConflictFields.add(key); rejectedFields.add(key); continue; }
            if (stale(key, value)) { rejectedFields.add(key); continue; }
            // Unified live-prose ownership gate: when changing an item's 持有者 with readable live prose on the cited
            // floor, verify ownership transfer BEFORE mutating the card so card state, milestone & prompt stay consistent.
            if (!overrideUser && trigger !== 'user' && card.kind === 'item' && key === '持有者' && card.fields[key] && card.fields[key] !== value) {
                const evCandidate = incomingFieldEv[key] || incomingScalarEv || null;
                const evFloor = Number.isInteger(evCandidate?.floor) ? evCandidate.floor : (Number.isInteger(floorTo) ? floorTo : null);
                const liveFp = (Number.isInteger(evFloor) && typeof fingerprintForFloor === 'function')
                    ? fingerprintForFloor(evFloor)
                    : null;
                const verifiedEvText = Number.isInteger(evFloor)
                    ? String(verifiedEvidenceList.find(item => item && item.floor === evFloor && item.text)?.text || '').trim()
                    : '';
                const liveProse = String(liveFp?.cleaned || verifiedEvText || '').trim();
                if (liveProse) {
                    const ownerCheck = verifyOwnershipTransferGrounding({
                        snippetText: liveProse,
                        card,
                        from: card.fields[key] || '',
                        to: value,
                        allCards: facts.cards,
                    });
                    if (ownerCheck.ok !== true) {
                        rejectedFields.add(key);
                        conflict({
                            cardId: card.id,
                            name: card.name,
                            kind: card.kind,
                            field: key,
                            current: card.fields[key] || '',
                            says: value,
                        });
                        warnings.push(`「${card.name}」的持有者变更未获第 ${evFloor ?? '?'} 楼原文支持，已保留原持有者「${card.fields[key]}」并转入待裁决`);
                        continue;
                    }
                }
            }
            after[key] = value;
        }
        for (const key of clear) {
            if (!card.fields[key]) continue;
            if (!overrideUser && card.userFields.includes(key)) { kept.push(key); rejectedFields.add(key); continue; }
            if (isDisputedField(key)) { blockedConflictFields.add(key); rejectedFields.add(key); continue; }
            if (stale(key, '')) { rejectedFields.add(key); continue; }
            after[key] = '';
        }
        for (const [key, value] of Object.entries(added)) {
            if (String(after[key] || '').includes(value)) continue;
            if (!overrideUser && card.userFields.includes(key) && card.fields[key]) { kept.push(key); rejectedFields.add(key); continue; }
            if (isDisputedField(key)) { blockedConflictFields.add(key); rejectedFields.add(key); continue; }
            if (stale(key, value)) { rejectedFields.add(key); continue; }
            after[key] = appendText(after[key], value);
        }
        for (const key of blockedConflictFields) {
            if (!resolveTargetCardFields.has(`${card.id}|${key}`)) {
                warnings.push(`「${card.name}」的${key}存在待裁决冲突，不能直接覆写，已保留待裁决`);
            }
        }
        // A new spelling the model led with becomes an alias; the recorded name stays the name.
        const newAliases = [...new Set([name, ...aliases])].filter(alias => !cardMatchesName(card, alias));
        const allAliases = [...new Set([...card.aliases, ...newAliases])];
        let nextTriggers = card.triggers || [];
        let triggersChanged = false;
        if (Array.isArray(incoming.triggers)) {
            if (!overrideUser && card.triggersBy === 'user') kept.push('触发词');
            else {
                nextTriggers = normalizeTriggers(incoming.triggers, card.name, allAliases);
                triggersChanged = JSON.stringify(nextTriggers) !== JSON.stringify(card.triggers || []);
            }
        } else if (newAliases.length && card.triggers?.length) {
            nextTriggers = normalizeTriggers(card.triggers, card.name, allAliases);
            triggersChanged = JSON.stringify(nextTriggers) !== JSON.stringify(card.triggers || []);
        }
        const incomingCauses = Array.isArray(incoming.causes || incoming.causalFloors) ? floorList(incoming.causes || incoming.causalFloors, 16) : null;
        const causesChanged = incomingCauses !== null && JSON.stringify(incomingCauses) !== JSON.stringify(card.causalFloors || []);
        const hasIncomingRelations = incoming.relations === null || Array.isArray(incoming.relations);
        const nextRelations = hasIncomingRelations
            ? mergeRelations(card.relations || [], incoming.relations, card.name, allAliases)
            : (newAliases.length && card.relations?.length ? normalizeRelations(card.relations, card.name, allAliases) : (card.relations || []));
        const relationsChanged = JSON.stringify(nextRelations) !== JSON.stringify(card.relations || []);
        const moved = Object.keys(after).filter(key => after[key] !== before[key]);
        const compacted = moved.filter(key => after[key] && pastLimit(card.kind, key, before[key]) && !pastLimit(card.kind, key, after[key]));
        const substantiveMoved = new Set(moved.filter(key => {
            if (compacted.includes(key) || clear.includes(key)) return false;
            // Pure append via `add` keeps the original prefix intact; substantive replacement invalidates old proof.
            if (key in added && !(key in fields) && before[key] && String(after[key] || '').startsWith(String(before[key]))) return false;
            return true;
        }));
        const nextConfidence = incomingClearConf ? '' : (incomingCardConf || card.confidence || '');
        const confidenceChanged = nextConfidence !== (card.confidence || '');
        const isStaleMeta = (key, evEntry = null) => {
            if (!stateKeys.includes(key)) return false;
            const since = stateFloor(facts, card, key);
            if (since == null) return false;
            if (Number.isInteger(evEntry?.floor) && evEntry.floor < since) return true;
            return older(card, key) != null;
        };
        const acceptedFieldConf = {};
        for (const [key, level] of Object.entries(incomingFieldConf)) {
            if (rejectedFields.has(key)) continue;
            if (!overrideUser && card.userFields.includes(key) && card.fields[key]) continue;
            if (isDisputedField(key)) continue;
            if (isStaleMeta(key, incomingFieldEv[key])) continue;
            acceptedFieldConf[key] = level;
        }
        const acceptedFieldEv = {};
        for (const [key, entry] of Object.entries(incomingFieldEv)) {
            if (rejectedFields.has(key)) continue;
            if (!overrideUser && card.userFields.includes(key) && card.fields[key] && !moved.includes(key)) continue;
            if (isDisputedField(key)) continue;
            if (isStaleMeta(key, entry)) continue;
            acceptedFieldEv[key] = entry;
        }
        if (incomingScalarEv && !Object.keys(incomingFieldEv).length) {
            const targetKeys = moved.length && moved.length <= 2 ? moved : [moved[0] || factFields[card.kind].find(key => after[key] && !rejectedFields.has(key))].filter(Boolean);
            for (const key of targetKeys) {
                if (rejectedFields.has(key) || isDisputedField(key) || isStaleMeta(key, incomingScalarEv)) continue;
                if (!overrideUser && card.userFields.includes(key) && card.fields[key] && !moved.includes(key)) continue;
                acceptedFieldEv[key] = incomingScalarEv;
            }
        }
        // Atomic cleanup: when a field value changed substantively, clear stale old confidence/evidence unless a valid
        // replacement actually passed acceptance (never keep old evidence attached to a newly accepted fact).
        const nextFieldConf = { ...(card.fieldConfidence || {}) };
        for (const key of clear) if (!rejectedFields.has(key)) delete nextFieldConf[key];
        for (const key of substantiveMoved) {
            if (!(key in acceptedFieldConf)) delete nextFieldConf[key];
        }
        Object.assign(nextFieldConf, acceptedFieldConf);
        const fieldConfClean = Object.keys(nextFieldConf).length ? nextFieldConf : null;
        const fieldConfChanged = JSON.stringify(fieldConfClean) !== JSON.stringify(card.fieldConfidence || null);
        const nextFieldEv = card.fieldEvidence ? structuredClone(card.fieldEvidence) : {};
        for (const key of clear) if (!rejectedFields.has(key)) delete nextFieldEv[key];
        for (const key of substantiveMoved) {
            if (!(key in acceptedFieldEv)) delete nextFieldEv[key];
        }
        Object.assign(nextFieldEv, acceptedFieldEv);
        const fieldEvClean = Object.keys(nextFieldEv).length ? nextFieldEv : null;
        const fieldEvChanged = JSON.stringify(fieldEvClean) !== JSON.stringify(card.fieldEvidence || null);
        const changed = moved.length > 0 || newAliases.length || triggersChanged || causesChanged || relationsChanged || confidenceChanged || fieldConfChanged || fieldEvChanged;
        if (!changed) return;
        const relationsBefore = (card.relations || []).map(item => ({ ...item }));
        card.fields = after;
        card.aliases = allAliases;
        if (triggersChanged) card.triggers = nextTriggers;
        if (relationsChanged) {
            if (nextRelations.length) card.relations = nextRelations;
            else delete card.relations;
        }
        if (causesChanged) {
            if (incomingCauses.length) card.causalFloors = incomingCauses;
            else delete card.causalFloors;
        }
        if (confidenceChanged) {
            if (nextConfidence) card.confidence = nextConfidence;
            else delete card.confidence;
        }
        if (fieldConfChanged) {
            if (fieldConfClean) card.fieldConfidence = fieldConfClean;
            else delete card.fieldConfidence;
        }
        if (fieldEvChanged) {
            if (fieldEvClean) card.fieldEvidence = fieldEvClean;
            else delete card.fieldEvidence;
        }
        markState(card, stateKeys.filter(key => moved.includes(key) && !compacted.includes(key)));
        card.updatedAt = now;
        card.updatedBy = trigger === 'user' ? 'user' : 'facts';
        card.sourceStage = stageHash ?? card.sourceStage;
        touched.add(card.id);
        // Only the fields that changed are kept: undo, the diff and the timeline all read just those (history is part of
        // the chat file, which is written whole on every save).
        changes.push({ cardId: card.id, kind: card.kind, name: card.name, created: false, before: Object.fromEntries(moved.map(key => [key, before[key]])),
            after: Object.fromEntries(moved.map(key => [key, after[key]])), ...(relationsChanged ? { relationsBefore, relationsAfter: nextRelations } : {}), statusBefore: card.status, statusAfter: card.status, kept, metaBefore, ...(compacted.length ? { compacted } : {}) });
    });
    // Confirmed merges (e.g. an early disguise card revealed to be a named character): reversible via mergedFrom.
    for (const raw of Array.isArray(parsed?.merge) ? parsed.merge : []) {
        const intoName = text(raw?.into, 200), fromName = text(raw?.from, 200);
        if (!intoName || !fromName) continue;
        const keep = findCard(facts.cards, intoName);
        const remove = keep ? findCard(facts.cards, fromName, keep.kind) : null;
        if (!keep || !remove || keep.id === remove.id || keep.kind === 'note' || remove.kind === 'note' || kindGroup[keep.kind] !== kindGroup[remove.kind]) continue;
        if (remove.updatedBy === 'user' || remove.statusBy === 'user' || remove.userFields?.length) {
            conflict({ cardId: keep.id, name: keep.name, kind: keep.kind, field: '身份', current: `${keep.name} / ${remove.name}`,
                says: `整理认为「${remove.name}」与「${keep.name}」是同一对象；因「${remove.name}」有你的修改，保留未并，可在卡片“⋯”里手动合并` });
            continue;
        }
        // #12: Never auto-merge two cards that already have an explicit relationship or distinct kinship/ordinal titles.
        if (cardsLookDistinctEntities(keep, remove, facts.cards)) {
            warnings.push(`「${remove.name}」与「${keep.name}」存在独立关系或称谓区分，未自动合并，已保留由你确认`);
            conflict({ cardId: keep.id, name: keep.name, kind: keep.kind, field: '身份', current: `${keep.name} / ${remove.name}`,
                says: `整理怀疑「${remove.name}」与「${keep.name}」为同一对象，但两者在剧情中已有独立关系或排行称谓，请由你确认是否手动合并` });
            continue;
        }
        const removedSnapshot = structuredClone(remove);
        const wasPinned = !!keep.pinned;
        let change = changes.find(item => item.cardId === keep.id);
        if (!change) {
            change = { cardId: keep.id, kind: keep.kind, name: keep.name, created: false, before: {}, after: {}, statusBefore: keep.status, statusAfter: keep.status, kept: [],
                metaBefore: {
                    updatedAt: keep.updatedAt, updatedBy: keep.updatedBy, sourceStage: keep.sourceStage,
                    aliases: [...keep.aliases], triggers: [...(keep.triggers || [])], triggersBy: keep.triggersBy || 'facts',
                    relations: (keep.relations || []).map(item => ({ ...item })),
                    causalFloors: [...(keep.causalFloors || [])],
                    pinned: wasPinned,
                    confidence: keep.confidence || '',
                    fieldConfidence: keep.fieldConfidence ? { ...keep.fieldConfidence } : null,
                    fieldEvidence: keep.fieldEvidence ? structuredClone(keep.fieldEvidence) : null,
                    asOf: { ...(keep.asOf || {}) }, statusBy: keep.statusBy, floors: [...(keep.floors || [])],
                } };
            changes.push(change);
        } else if (change.metaBefore) {
            if (!('floors' in change.metaBefore)) change.metaBefore.floors = [...(keep.floors || [])];
            if (!('causalFloors' in change.metaBefore)) change.metaBefore.causalFloors = [...(keep.causalFloors || [])];
            if (!('relations' in change.metaBefore)) change.metaBefore.relations = (keep.relations || []).map(item => ({ ...item }));
            if (!('pinned' in change.metaBefore)) change.metaBefore.pinned = wasPinned;
        }
        const note = noteFieldOf[keep.kind];
        for (const key of factFields[keep.kind]) {
            if (!keep.fields[key] && remove.fields[key]) {
                if (!change.created && !(key in change.before)) change.before[key] = '';
                keep.fields[key] = remove.fields[key];
                change.after[key] = keep.fields[key];
                if (remove.fieldConfidence?.[key] && !keep.fieldConfidence?.[key]) keep.fieldConfidence = { ...(keep.fieldConfidence || {}), [key]: remove.fieldConfidence[key] };
                if (remove.fieldEvidence?.[key] && !keep.fieldEvidence?.[key]) keep.fieldEvidence = { ...(keep.fieldEvidence || {}), [key]: structuredClone(remove.fieldEvidence[key]) };
                if (Number.isInteger(remove.asOf?.[key]) && !Number.isInteger(keep.asOf?.[key])) keep.asOf = { ...(keep.asOf || {}), [key]: remove.asOf[key] };
            } else if (key === note && remove.fields[key] && !keep.userFields?.includes(key) && !String(keep.fields[key] || '').includes(remove.fields[key])) {
                if (!change.created && !(key in change.before)) change.before[key] = keep.fields[key] || '';
                keep.fields[key] = appendText(keep.fields[key], remove.fields[key]);
                change.after[key] = keep.fields[key];
            }
        }
        keep.aliases = [...new Set([...keep.aliases, remove.name, ...remove.aliases])].filter(alias => normalizeName(alias) !== normalizeName(keep.name));
        keep.triggers = normalizeTriggers([...(keep.triggers || []), ...(remove.triggers || [])], keep.name, keep.aliases);
        const mergedRelations = mergeRelations(keep.relations || [], remove.relations || [], keep.name, keep.aliases);
        if (mergedRelations.length) keep.relations = mergedRelations;
        keep.floors = floorList([...(keep.floors || []), ...(remove.floors || [])]);
        const mergedCauses = floorList([...(keep.causalFloors || []), ...(remove.causalFloors || [])], 16);
        if (mergedCauses.length) keep.causalFloors = mergedCauses;
        if (Array.isArray(remove.timeline) && remove.timeline.length) {
            const seenTl = new Set((keep.timeline || []).map(t => `${t.field}|${t.from || ''}|${t.to || ''}|${t.floor ?? ''}`));
            const mergedTl = [...(keep.timeline || [])];
            for (const item of remove.timeline) {
                const sig = `${item.field}|${item.from || ''}|${item.to || ''}|${item.floor ?? ''}`;
                if (seenTl.has(sig)) continue;
                seenTl.add(sig);
                mergedTl.push({ ...structuredClone(item), mergedByEntryId: entryId });
            }
            keep.timeline = mergedTl.sort((a, b) => (a.floor ?? -1) - (b.floor ?? -1)).slice(-24);
        }
        capturePreTxMilestones(keep);
        const mergeMilestoneCallbacks = makeMilestoneTxCallbacks(change);
        for (const item of allCardMilestones(remove)) {
            appendCardMilestone(keep, { ...structuredClone(item), mergedByEntryId: entryId }, mergeMilestoneCallbacks);
        }
        const reboundConflicts = [];
        for (const item of facts.conflicts || []) {
            if (item && item.cardId === remove.id) {
                reboundConflicts.push({ id: item.id, prevCardId: item.cardId, prevName: item.name });
                item.cardId = keep.id;
                item.name = keep.name;
            }
        }
        if (reboundConflicts.length) change.reboundConflicts = [...(change.reboundConflicts || []), ...reboundConflicts];
        keep.pinned = keep.pinned || remove.pinned;
        if (!wasPinned && keep.pinned) change.mergedPinnedAdded = true;
        keep.updatedAt = now;
        facts.cards = facts.cards.filter(card => card.id !== remove.id);
        change.mergedFrom = [...(change.mergedFrom || []), removedSnapshot];
        touched.add(keep.id);
    }
    // Status changes: an end or a return the result names, from material not older than the current status, and not
    // over a status the user set (that becomes a conflict for the user).
    const setStatus = (card, status, label) => {
        const since = older(card, '__status');
        if (since != null) { warnings.push(`「${card.name}」${label}的材料（第 ${floorTo} 楼）早于它现在的状态（第 ${since} 楼起），没有改`); return; }
        if (card.statusBy === 'user') {
            conflict({ cardId: card.id, name: card.name, kind: card.kind, field: status === 'active' ? '恢复' : '结束', current: card.status === 'retired' ? '已结束（你设的）' : '在场（你设的）',
                says: `第 ${floorTo ?? '?'} 楼的材料说「${card.name}」${label}` });
            return;
        }
        let change = changes.find(item => item.cardId === card.id);
        if (!change) {
            change = { cardId: card.id, kind: card.kind, name: card.name, created: false, before: {}, after: {}, statusBefore: card.status, statusAfter: card.status, kept: [],
                metaBefore: { updatedAt: card.updatedAt, updatedBy: card.updatedBy, sourceStage: card.sourceStage, aliases: [...card.aliases], asOf: { ...(card.asOf || {}) }, statusBy: card.statusBy } };
            changes.push(change);
            card.updatedAt = now;
        }
        card.status = status;
        card.statusBy = 'facts';
        markState(card, ['__status']);
        change.statusAfter = status;
        touched.add(card.id);
    };
    // The same result may give a card its last state and end it (a death with where it happened).
    for (const name of Array.isArray(parsed?.retired) ? parsed.retired : []) {
        const card = findCard(facts.cards, text(name, 200));
        if (!card || card.kind === 'note' || card.status === 'retired') continue;
        setStatus(card, 'retired', '结束');
    }
    for (const name of Array.isArray(parsed?.revived) ? parsed.revived : []) {
        const card = findCard(facts.cards, text(name, 200));
        if (!card || card.kind === 'note' || card.status !== 'retired') continue;
        setStatus(card, 'active', '恢复');
    }
    // Deep consolidation conflict adjudication: settles previously open conflicts ONLY when verified against
    // raw-text evidence supplied to this consolidation pass. Identity/status conflicts, user-locked fields,
    // and un-evidenced or ungrounded verdicts are rejected and left open for the user.
    const resolvedConflicts = [];
    for (const raw of Array.isArray(parsed?.resolveConflicts) ? parsed.resolveConflicts : []) {
        const verdict = raw?.verdict === 'accept' || raw?.verdict === 'dismiss' ? raw.verdict : '';
        if (!verdict) continue;
        const targetId = text(raw?.id, 120);
        const targetName = text(raw?.name, 200);
        const targetField = text(raw?.field, 50);
        const reason = text(raw?.reason, 200);
        const openItem = (facts.conflicts || []).find(item => {
            if (item.status !== 'open') return false;
            if (targetId && item.id === targetId) return true;
            if (!targetName) return false;
            const cCard = facts.cards.find(c => c.id === item.cardId);
            const nameMatch = normalizeName(item.name) === normalizeName(targetName) || (cCard && cardMatchesName(cCard, targetName));
            if (!nameMatch) return false;
            return !targetField || item.field === targetField;
        });
        if (!openItem) continue;
        const card = facts.cards.find(item => item.id === openItem.cardId) || findCard(facts.cards, openItem.name);
        // #06: Manual-adjudication guards apply equally to BOTH accept and dismiss verdicts.
        if (openItem.field === '身份' || openItem.field === '恢复' || openItem.field === '结束') {
            warnings.push(`冲突「${openItem.name}·${openItem.field}」需由你亲自裁决，已保留待处理`);
            continue;
        }
        if (!card || !factFields[card.kind].includes(openItem.field)) continue;
        if (!overrideUser && card.userFields?.includes(openItem.field)) {
            warnings.push(`「${card.name}」的${openItem.field}由你手动锁定，冲突保留由你裁决`);
            continue;
        }
        const nextVal = verdict === 'accept' ? (text(raw?.value) || text(openItem.says)) : '';
        if (verdict === 'accept' && !nextVal) continue;
        const verification = verifyConflictResolution({
            openItem,
            card,
            verdict,
            nextVal,
            reason,
            evidenceList: verifiedEvidenceList,
            allCards: facts.cards,
        });
        if (!verification.ok) {
            warnings.push(verification.message);
            continue;
        }
        if (verdict === 'accept') {
            const evAnchor = Number.isInteger(verification.verifiedFloor) ? verification.verifiedFloor : (openItem.floorTo ?? floorTo);
            // #04: Prevent deep auto-adjudication from rolling a current-state field back to an earlier verified floor.
            if (transitionFields(card.kind).includes(openItem.field)) {
                const since = stateFloor(facts, card, openItem.field);
                if (Number.isInteger(evAnchor) && since != null && evAnchor < since) {
                    warnings.push(`冲突「${openItem.name}·${openItem.field}」核实到的证据来自第 ${evAnchor} 楼，早于现状（第 ${since} 楼起），已保留现状${nextVal && (card.fields[openItem.field] || '') !== nextVal ? '并将旧状态记进经过' : ''}`);
                    if (nextVal && (card.fields[openItem.field] || '') !== nextVal) {
                        recordTransition(card, { field: openItem.field, from: nextVal, to: card.fields[openItem.field] || '', floor: evAnchor, at: now, entryId, past: true });
                        pastIds.add(card.id);
                    }
                    continue;
                }
            }
            let change = changes.find(item => item.cardId === card.id);
            if (!change) {
                change = {
                    cardId: card.id, kind: card.kind, name: card.name, created: false, before: {}, after: {},
                    statusBefore: card.status, statusAfter: card.status, kept: [],
                    metaBefore: {
                        updatedAt: card.updatedAt, updatedBy: card.updatedBy, sourceStage: card.sourceStage,
                        aliases: [...card.aliases], triggers: [...(card.triggers || [])], triggersBy: card.triggersBy || 'facts',
                        ...(card.relations?.length ? { relations: card.relations.map(item => ({ ...item })) } : {}),
                        ...(card.causalFloors ? { causalFloors: [...card.causalFloors] } : {}),
                        confidence: card.confidence || '',
                        fieldConfidence: card.fieldConfidence ? { ...card.fieldConfidence } : null,
                        fieldEvidence: card.fieldEvidence ? structuredClone(card.fieldEvidence) : null,
                        asOf: { ...(card.asOf || {}) }, statusBy: card.statusBy,
                    },
                };
                changes.push(change);
            }
            const prevVal = card.fields[openItem.field] || '';
            if (prevVal !== nextVal) {
                if (!change.created && !(openItem.field in change.before)) change.before[openItem.field] = prevVal;
                card.fields[openItem.field] = nextVal;
                change.after[openItem.field] = nextVal;
                if (transitionFields(card.kind).includes(openItem.field)) {
                    if (Number.isInteger(evAnchor)) {
                        card.asOf = { ...(card.asOf || {}), [openItem.field]: evAnchor };
                    } else {
                        markState(card, [openItem.field]);
                    }
                }
            }
            card.fieldConfidence = { ...(card.fieldConfidence || {}), [openItem.field]: 'fact' };
            const verifiedEv = verification.verifiedEvidence || null;
            const excerpt = text(verification.matchedClause || '', 64);
            const liveFp = (!verifiedEv?.textHash && Number.isInteger(evAnchor) && typeof fingerprintForFloor === 'function')
                ? fingerprintForFloor(evAnchor)
                : null;
            const provExtras = {
                ...((verifiedEv?.textHash || liveFp?.textHash) ? { textHash: verifiedEv?.textHash || liveFp.textHash } : {}),
                ...((verifiedEv?.swipeKey || liveFp?.swipeKey) ? { swipeKey: verifiedEv?.swipeKey || liveFp.swipeKey } : {}),
            };
            const displayQuote = excerpt || reason || (Number.isInteger(verification.verifiedFloor) ? `第${verification.verifiedFloor}楼原文核实` : '');
            if (displayQuote) {
                const ev = normalizeEvidenceEntry({
                    quote: displayQuote,
                    ...(excerpt ? { excerpt } : {}),
                    ...(reason && reason !== displayQuote ? { note: reason } : {}),
                    floor: evAnchor,
                    ...provExtras,
                }, evAnchor);
                if (ev) {
                    if (Number.isInteger(verification.verifiedFloor)) ev.floor = verification.verifiedFloor;
                    card.fieldEvidence = { ...(card.fieldEvidence || {}), [openItem.field]: ev };
                }
            }
            // Evidence-verified deep adjudication always seals an immutable milestone so future passes cannot wash it away.
            if (prevVal !== nextVal) {
                capturePreTxMilestones(card);
                const deepMs = {
                    field: openItem.field,
                    text: prevVal ? `${openItem.field}：${prevVal} → ${nextVal}` : `${openItem.field}：${nextVal}`,
                    from: prevVal,
                    to: nextVal,
                    floor: Number.isInteger(verification.verifiedFloor) ? verification.verifiedFloor : evAnchor,
                    excerpt: excerpt || displayQuote,
                    excerptSource: excerpt ? 'prose' : 'model',
                    ...(provExtras.textHash ? { textHash: provExtras.textHash } : {}),
                    ...(provExtras.swipeKey ? { swipeKey: provExtras.swipeKey } : {}),
                    confidence: 'fact',
                    verified: true,
                    immutable: true,
                    archivedAt: now,
                    entryId,
                };
                deepMs.importance = inferMilestoneImportance(deepMs, card.kind);
                appendCardMilestone(card, deepMs, makeMilestoneTxCallbacks(change));
            }
            card.updatedAt = now;
            touched.add(card.id);
        }
        resolvedConflicts.push({
            id: openItem.id, cardId: openItem.cardId, name: openItem.name, field: openItem.field,
            verdict, reason, verifiedFloor: verification.verifiedFloor ?? null,
            prevStatus: openItem.status, prevResolvedAt: openItem.resolvedAt ?? null,
            prevResolvedBy: openItem.resolvedBy ?? null, prevReason: openItem.resolutionReason ?? '',
        });
        openItem.status = verdict === 'accept' ? 'accepted' : 'dismissed';
        openItem.resolvedAt = now;
        openItem.resolvedBy = 'deep';
        if (reason) openItem.resolutionReason = reason;
    }
    for (const raw of Array.isArray(parsed?.conflicts) ? parsed.conflicts : []) {
        const name = text(raw?.name, 200), field = text(raw?.field, 50), says = text(raw?.says, 1000);
        if (!name || !says) continue;
        const card = findCard(facts.cards, name);
        if (!card) { warnings.push(`冲突里的「${name}」没有对应的卡片，已跳过`); continue; }
        const key = factFields[card.kind].includes(field) ? field : noteFieldOf[card.kind];
        conflict({ cardId: card.id, name: card.name, kind: card.kind, field: key, current: card.fields[key] || '', says });
    }
    const reflectionBefore = { ...facts.reflection };
    const incomingReflection = parsed?.reflection && typeof parsed.reflection === 'object' ? parsed.reflection : {};
    let reflectionChanged = false;
    for (const key of ['mainline', 'threads', 'arcs', 'tensions']) {
        const rawValue = incomingReflection[key];
        if (rawValue === null || clearMarker.test(text(rawValue))) {
            if (facts.reflection[key]) { facts.reflection[key] = ''; reflectionChanged = true; }
            continue;
        }
        const value = text(rawValue);
        if (value && value !== facts.reflection[key]) { facts.reflection[key] = value; reflectionChanged = true; }
    }
    if (reflectionChanged) facts.reflection.updatedAt = now;
    if (stageHash && !facts.doneStages.includes(stageHash)) facts.doneStages.push(stageHash);
    const sweptStages = (Array.isArray(deepStages) ? deepStages : []).filter(hash => typeof hash === 'string' && hash);
    if (sweptStages.length) {
        facts.deepDoneStages = [...new Set([...(Array.isArray(facts.deepDoneStages) ? facts.deepDoneStages : []), ...sweptStages])];
        if (facts.deepStageCursor && !deepChunkProgress?.hash) {
            for (const hash of sweptStages) delete facts.deepStageCursor[hash];
            if (!Object.keys(facts.deepStageCursor).length) delete facts.deepStageCursor;
        }
    }
    let deepChunkCursor = null;
    if (deepChunkProgress && typeof deepChunkProgress.hash === 'string' && deepChunkProgress.hash) {
        const hash = deepChunkProgress.hash;
        const prev = facts.deepStageCursor?.[hash] ? { ...facts.deepStageCursor[hash] } : null;
        let next = null;
        if (deepChunkProgress.done) {
            if (facts.deepStageCursor && hash in facts.deepStageCursor) {
                delete facts.deepStageCursor[hash];
                if (!Object.keys(facts.deepStageCursor).length) delete facts.deepStageCursor;
            }
        } else if (Number.isInteger(deepChunkProgress.nextReadChars) && deepChunkProgress.nextReadChars > 0) {
            next = {
                revision: String(deepChunkProgress.revision || ''),
                readChars: deepChunkProgress.nextReadChars,
                ...(Number.isInteger(deepChunkProgress.totalChars) && deepChunkProgress.totalChars > 0 ? { totalChars: deepChunkProgress.totalChars } : {}),
            };
            facts.deepStageCursor = { ...(facts.deepStageCursor || {}), [hash]: next };
        }
        deepChunkCursor = { hash, prev, next };
    }
    if (Number.isInteger(floorTo) && floorTo > floorBefore) facts.lastIntegratedFloor = floorTo;
    const read = (Array.isArray(sources) ? sources : []).filter(source => source && typeof source.hash === 'string' && source.hash)
        .map(source => ({ hash: source.hash, revision: String(source.revision ?? ''), floorEnd: Number.isInteger(source.floorEnd) ? source.floorEnd : null }));
    if (read.length) {
        facts.integrated ||= {};
        for (const source of read) facts.integrated[source.hash] = source.revision;
    }
    facts.lastRunAt = now;
    if (!changes.length && !reflectionChanged && !read.length && !stageHash && !sweptStages.length && !deepChunkCursor && !conflictIds.length && !resolvedConflicts.length && !pastIds.size) {
        if (!warnings.length) return null;
        return {
            id: entryId, at: now, trigger, stageHash, taskId, changes: [],
            floorBefore, floorFrom: from, floorTo: Number.isInteger(floorTo) ? floorTo : null,
            sources: [], conflicts: [], reflectionBefore, reflectionAfter: null, warnings, undone: false, noOp: true,
        };
    }
    facts.revision += 1;
    for (const change of changes) {
        const card = facts.cards.find(item => item.id === change.cardId);
        if (!card) continue;
        let floors = [];
        try { floors = floorList(mentionFloors?.(card) || []); } catch { floors = []; }
        if (floors.length) {
            // What this 整理 added (and what the cap pushed out), so an undo takes exactly that back.
            const before = card.floors || [];
            card.floors = floorList([...before, ...floors]);
            const added = card.floors.filter(floor => !before.includes(floor)), dropped = before.filter(floor => !card.floors.includes(floor));
            if (added.length) change.floorsAdded = added;
            if (dropped.length) change.floorsDropped = dropped;
        }
        recordChangeTransitions(card, change, { floor: Number.isInteger(floorTo) ? floorTo : null, at: now, entryId, floors });
        capturePreTxMilestones(card);
        archiveChangeMilestones(card, change, {
            floor: Number.isInteger(floorTo) ? floorTo : null,
            at: now,
            entryId,
            trigger,
            fingerprintForFloor,
            verifiedEvidenceList,
            allCards: facts.cards,
            ...makeMilestoneTxCallbacks(change),
        });
        finalizeMilestoneTxDiff(card, change);
        // The undo record keeps only what this change moved (aliases, state floors, who set the status, stage).
        const meta = change.metaBefore;
        if (meta) for (const key of ['aliases', 'triggers', 'triggersBy', 'relations', 'causalFloors', 'pinned', 'confidence', 'fieldConfidence', 'fieldEvidence', 'asOf', 'statusBy', 'sourceStage', 'floors']) if (JSON.stringify((meta[key] === '' ? null : meta[key]) ?? null) === JSON.stringify((card[key] === '' ? null : card[key]) ?? null)) delete meta[key];
    }
    const entry = { id: entryId, at: now, trigger, stageHash, ...(sweptStages.length ? { deepStages: sweptStages } : {}), ...(deepChunkCursor ? { deepChunkCursor } : {}), taskId, changes,
        floorBefore, floorFrom: from, floorTo: Number.isInteger(floorTo) ? floorTo : null, sources: read, conflicts: conflictIds,
        ...(resolvedConflicts.length ? { resolvedConflicts } : {}),
        reflectionBefore, reflectionAfter: reflectionChanged ? { ...facts.reflection } : null, warnings, undone: false };
    facts.history.push(entry);
    facts.history = facts.history.slice(-60);
    return entry;
}

// Puts the cards back the way they were before one entry (the latest by default). Cards created by it are removed.
// Only the fields that entry changed go back, and a field the user edited since keeps the user's value; the
// summaries it read are pending again.
export function undoFactsUpdate(facts, entryId = null, now = new Date().toISOString()) {
    const entry = entryId ? facts.history.find(item => item.id === entryId) : [...facts.history].reverse().find(item => !item.undone);
    if (!entry || entry.undone) return null;
    for (const change of [...entry.changes].reverse()) {
        if (Array.isArray(change.mergedFrom)) {
            for (const removed of change.mergedFrom) if (removed?.id && !facts.cards.some(item => item.id === removed.id)) facts.cards.push(structuredClone(removed));
        }
        if (Array.isArray(change.reboundConflicts)) {
            for (const rec of change.reboundConflicts) {
                const item = (facts.conflicts || []).find(c => c.id === rec.id);
                if (!item) continue;
                item.cardId = rec.prevCardId;
                item.name = rec.prevName;
            }
        }
        const index = facts.cards.findIndex(card => card.id === change.cardId);
        if (index < 0) continue;
        const card = facts.cards[index];
        if (change.created) {
            const userTouched = card.updatedBy === 'user'
                || (Array.isArray(card.userFields) && card.userFields.length > 0)
                || card.statusBy === 'user'
                || card.triggersBy === 'user'
                || !!card.pinned;
            if (!userTouched) {
                facts.cards.splice(index, 1);
                continue;
            }
            // Keep cards edited by the user after auto-creation; revert only untouched auto-generated fields/metadata.
            const protectedFields = new Set(Array.isArray(card.userFields) ? card.userFields : []);
            for (const key of factFields[card.kind]) {
                const after = change.after?.[key] ?? '';
                if (!after || protectedFields.has(key)) continue;
                if ((card.fields[key] ?? '') === after) {
                    card.fields[key] = '';
                    if (card.asOf) delete card.asOf[key];
                    if (card.fieldConfidence) delete card.fieldConfidence[key];
                    if (card.fieldEvidence) delete card.fieldEvidence[key];
                }
            }
            if (Array.isArray(change.relationsAfter) && change.relationsAfter.length && Array.isArray(card.relations)) {
                const createdRels = new Set(change.relationsAfter.map(r => `${normalizeName(r.target)}|${r.rel}`));
                const remaining = card.relations.filter(r => !createdRels.has(`${normalizeName(r.target)}|${r.rel}`));
                if (remaining.length) card.relations = remaining;
                else delete card.relations;
            }
            if (change.floorsAdded?.length) {
                card.floors = floorList((card.floors || []).filter(floor => !change.floorsAdded.includes(floor)));
            }
            if (card.fieldConfidence && !Object.keys(card.fieldConfidence).length) delete card.fieldConfidence;
            if (card.fieldEvidence && !Object.keys(card.fieldEvidence).length) delete card.fieldEvidence;
            continue;
        }
        const editedSince = card.updatedBy === 'user';
        for (const key of factFields[card.kind]) {
            const before = change.before?.[key] ?? '', after = change.after?.[key] ?? '';
            if (before === after) continue;
            if (card.userFields?.includes(key) && card.fields[key] !== after) continue;
            card.fields[key] = before;
        }
        if (change.statusBefore && change.statusBefore !== change.statusAfter && !(card.statusBy === 'user' && card.status !== change.statusAfter)) {
            card.status = change.statusBefore;
        }
        if (change.metaBefore && !editedSince) {
            const keepUserStatusBy = card.statusBy === 'user' && change.statusBefore === change.statusAfter;
            const prevUserStatusBy = card.statusBy;
            Object.assign(card, change.metaBefore, {
                ...(change.metaBefore.aliases ? { aliases: [...change.metaBefore.aliases] } : {}),
                ...(change.metaBefore.triggers ? { triggers: [...change.metaBefore.triggers] } : {}),
                ...(change.metaBefore.relations ? { relations: change.metaBefore.relations.map(item => ({ ...item })) } : {}),
                ...(change.metaBefore.causalFloors ? { causalFloors: [...change.metaBefore.causalFloors] } : {}),
                ...(change.metaBefore.fieldConfidence ? { fieldConfidence: { ...change.metaBefore.fieldConfidence } } : {}),
                ...(change.metaBefore.fieldEvidence ? { fieldEvidence: structuredClone(change.metaBefore.fieldEvidence) } : {}),
                ...(change.metaBefore.asOf ? { asOf: { ...change.metaBefore.asOf } } : {}),
                ...(change.metaBefore.floors ? { floors: [...change.metaBefore.floors] } : {}),
                ...('pinned' in change.metaBefore ? { pinned: !!change.metaBefore.pinned } : {}),
            });
            if (keepUserStatusBy) card.statusBy = prevUserStatusBy;
            if ('causalFloors' in change.metaBefore && !change.metaBefore.causalFloors?.length) delete card.causalFloors;
            if ('relations' in change.metaBefore && !change.metaBefore.relations?.length) delete card.relations;
            else if (change.relationsAfter && !('relations' in change.metaBefore)) delete card.relations;
            if ('confidence' in change.metaBefore && !change.metaBefore.confidence) delete card.confidence;
            if ('fieldConfidence' in change.metaBefore && !change.metaBefore.fieldConfidence) delete card.fieldConfidence;
            if ('fieldEvidence' in change.metaBefore && !change.metaBefore.fieldEvidence) delete card.fieldEvidence;
        }
        else if (!editedSince) card.updatedAt = now;
        else {
            if (change.metaBefore?.asOf) card.asOf = { ...change.metaBefore.asOf };
            if (change.mergedPinnedAdded && card.pinned) card.pinned = false;
            if ('causalFloors' in (change.metaBefore || {})) {
                if (change.metaBefore.causalFloors?.length) card.causalFloors = [...change.metaBefore.causalFloors];
                else delete card.causalFloors;
            }
        }
        if (!change.metaBefore?.floors && (change.floorsAdded || change.floorsDropped)) card.floors = floorList([...(card.floors || []).filter(floor => !(change.floorsAdded || []).includes(floor)), ...(change.floorsDropped || [])]);
    }
    for (const card of facts.cards) {
        if (card.timeline?.some(item => item.entryId === entry.id || item.mergedByEntryId === entry.id)) {
            card.timeline = card.timeline.filter(item => item.entryId !== entry.id && item.mergedByEntryId !== entry.id);
        }
        if (card.milestones?.some(item => item.entryId === entry.id || item.mergedByEntryId === entry.id)) {
            const keptMilestones = card.milestones.filter(item => item.entryId !== entry.id && item.mergedByEntryId !== entry.id);
            if (keptMilestones.length) card.milestones = keptMilestones;
            else delete card.milestones;
            cardMilestonesCache.delete(card);
        }
        if (card.milestoneArchive?.some(item => item.entryId === entry.id || item.mergedByEntryId === entry.id)) {
            const keptArchive = card.milestoneArchive.filter(item => item.entryId !== entry.id && item.mergedByEntryId !== entry.id);
            if (keptArchive.length) card.milestoneArchive = keptArchive;
            else delete card.milestoneArchive;
            cardMilestonesCache.delete(card);
        }
    }
    // Restore any pre-existing milestones mutated in-place, evicted, demoted, or cold-archive evicted by this entry.
    // Never resurrect records created by this same entry (entryId / mergedByEntryId === entry.id).
    const belongsToThisEntry = item => !!item && (item.entryId === entry.id || item.mergedByEntryId === entry.id);
    for (const change of [...entry.changes].reverse()) {
        if (!change.milestonesEvicted?.length && !change.milestonesDemoted?.length && !change.milestonesArchiveEvicted?.length && !change.milestonesMutated?.length) continue;
        const card = facts.cards.find(item => item.id === change.cardId);
        if (!card || card.kind === 'note') continue;
        let hot = Array.isArray(card.milestones) ? [...card.milestones] : [];
        let archive = Array.isArray(card.milestoneArchive) ? [...card.milestoneArchive] : [];
        if (Array.isArray(change.milestonesMutated) && change.milestonesMutated.length) {
            for (const rec of change.milestonesMutated) {
                const restored = normalizeMilestone(rec?.before);
                if (!restored || belongsToThisEntry(restored)) continue;
                hot = hot.filter(item => item.id !== restored.id);
                archive = archive.filter(item => item.id !== restored.id);
                if (rec.bucket === 'archive') archive.push(restored);
                else hot.push(restored);
            }
        }
        if (Array.isArray(change.milestonesDemoted) && change.milestonesDemoted.length && archive.length) {
            const restoreIds = new Set(change.milestonesDemoted);
            const promoted = archive.filter(item => restoreIds.has(item.id) && !belongsToThisEntry(item));
            archive = archive.filter(item => !restoreIds.has(item.id));
            for (const item of promoted) {
                if (!hot.some(existing => existing.id === item.id)) hot.push(item);
            }
        }
        if (Array.isArray(change.milestonesEvicted) && change.milestonesEvicted.length) {
            for (const rawEvicted of change.milestonesEvicted) {
                const restored = normalizeMilestone(rawEvicted);
                if (!restored || belongsToThisEntry(restored)) continue;
                if (!hot.some(existing => existing.id === restored.id)) hot.push(restored);
            }
        }
        if (Array.isArray(change.milestonesArchiveEvicted) && change.milestonesArchiveEvicted.length) {
            for (const rawArchEvicted of change.milestonesArchiveEvicted) {
                const restored = normalizeMilestone(rawArchEvicted);
                if (!restored || belongsToThisEntry(restored)) continue;
                if (!archive.some(existing => existing.id === restored.id) && !hot.some(existing => existing.id === restored.id)) {
                    archive.push(restored);
                }
            }
        }
        hot = hot.sort((a, b) => (a.floor ?? Infinity) - (b.floor ?? Infinity));
        archive = archive.sort((a, b) => (a.floor ?? Infinity) - (b.floor ?? Infinity));
        if (hot.length) card.milestones = hot;
        else delete card.milestones;
        if (archive.length) card.milestoneArchive = archive;
        else delete card.milestoneArchive;
        cardMilestonesCache.delete(card);
    }
    if (entry.reflectionAfter) facts.reflection = { ...entry.reflectionBefore };
    if (entry.stageHash) facts.doneStages = facts.doneStages.filter(hash => hash !== entry.stageHash);
    if (entry.deepStages?.length && Array.isArray(facts.deepDoneStages)) {
        const drop = new Set(entry.deepStages);
        facts.deepDoneStages = facts.deepDoneStages.filter(hash => !drop.has(hash));
    }
    if (entry.deepChunkCursor?.hash) {
        const { hash, prev } = entry.deepChunkCursor;
        if (prev && Number.isInteger(prev.readChars) && prev.readChars > 0) {
            facts.deepStageCursor = { ...(facts.deepStageCursor || {}), [hash]: { ...prev } };
        } else if (facts.deepStageCursor && hash in facts.deepStageCursor) {
            delete facts.deepStageCursor[hash];
            if (!Object.keys(facts.deepStageCursor).length) delete facts.deepStageCursor;
        }
    }
    if (Number.isInteger(entry.floorBefore) && entry.floorTo != null) facts.lastIntegratedFloor = entry.floorBefore;
    if (facts.integrated) for (const source of entry.sources || []) delete facts.integrated[source.hash];
    if (entry.conflicts?.length) facts.conflicts = (facts.conflicts || []).filter(item => !entry.conflicts.includes(item.id));
    if (Array.isArray(entry.resolvedConflicts) && entry.resolvedConflicts.length) {
        for (const rec of entry.resolvedConflicts) {
            const item = (facts.conflicts || []).find(c => c.id === rec.id);
            if (!item) continue;
            item.status = rec.prevStatus || 'open';
            if (rec.prevResolvedAt) item.resolvedAt = rec.prevResolvedAt; else delete item.resolvedAt;
            if (rec.prevResolvedBy) item.resolvedBy = rec.prevResolvedBy; else delete item.resolvedBy;
            if (rec.prevReason) item.resolutionReason = rec.prevReason; else delete item.resolutionReason;
        }
    }
    entry.undone = true;
    entry.undoneAt = now;
    facts.revision += 1;
    return entry;
}

// The user settles a conflict: `accept` writes what the material said into the field (protected like an edit);
// `dismiss` keeps the card. An identity conflict (field 身份) has nothing to write and is only closed.
export function resolveConflict(facts, conflictId, choice, now = new Date().toISOString()) {
    const conflict = (facts.conflicts || []).find(item => item.id === conflictId);
    if (!conflict || conflict.status !== 'open') return null;
    const card = facts.cards.find(item => item.id === conflict.cardId) || findCard(facts.cards, conflict.name, conflict.kind);
    if (card && conflict.cardId !== card.id) {
        conflict.cardId = card.id;
        conflict.name = card.name;
    }
    if (choice === 'accept' && !card && conflict.field !== '身份') return null;
    if (choice === 'accept' && card && factFields[card.kind].includes(conflict.field)) {
        const from = card.fields[conflict.field] || '';
        editCard(facts, card.id, { fields: { [conflict.field]: conflict.says } }, now);
        // What the user accepted is a change in the story, not a correction: it counts as a transition.
        if (transitionFields(card.kind).includes(conflict.field) && from !== card.fields[conflict.field]) {
            recordTransition(card, { field: conflict.field, from, to: card.fields[conflict.field], floor: conflict.floorTo ?? null, at: now, entryId: facts.history.at(-1)?.id || null });
        }
        if ((IMMUTABLE_TRANSITION_FIELDS[card.kind] || []).includes(conflict.field) && from !== card.fields[conflict.field]) {
            const toVal = card.fields[conflict.field] || '';
            if (!(card.kind === 'thread' && conflict.field === '状态' && !SETTLED_THREAD_RE.test(toVal))) {
                const resolvedMs = {
                    field: conflict.field,
                    text: from ? `${conflict.field}：${from} → ${toVal || '（清空）'}` : `${conflict.field}：${toVal}`,
                    from,
                    to: toVal,
                    floor: conflict.floorTo ?? null,
                    confidence: 'fact',
                    verified: true,
                    immutable: true,
                    archivedAt: now,
                    entryId: null,
                };
                resolvedMs.importance = inferMilestoneImportance(resolvedMs, card.kind);
                appendCardMilestone(card, resolvedMs);
            }
        }
    }
    if (choice === 'accept' && card && (conflict.field === '恢复' || conflict.field === '结束')) {
        editCard(facts, card.id, { status: conflict.field === '恢复' ? 'active' : 'retired' }, now);
        recordTransition(card, { field: conflict.field === '恢复' ? '恢复' : '已结束', floor: conflict.floorTo ?? null, at: now, entryId: facts.history.at(-1)?.id || null });
    }
    conflict.status = choice === 'accept' ? 'accepted' : 'dismissed';
    conflict.resolvedAt = now;
    facts.revision += 1;
    return conflict;
}

// A user edit of one card: fields are the new values; a changed field is protected from later 整理.
export function editCard(facts, cardId, { name, aliases, triggers, relations, confidence, fieldConfidence, fieldEvidence, fields = {}, status, pinned } = {}, now = new Date().toISOString()) {
    const card = facts.cards.find(item => item.id === cardId);
    if (!card) return null;
    const before = { ...card.fields }, statusBefore = card.status;
    if (typeof name === 'string' && text(name, 200)) card.name = text(name, 200);
    if (Array.isArray(aliases)) card.aliases = [...new Set(aliases.map(alias => text(alias, 200)).filter(alias => alias && normalizeName(alias) !== normalizeName(card.name)))];
    if (Array.isArray(triggers) && card.kind !== 'note') {
        const next = normalizeTriggers(triggers, card.name, card.aliases);
        if (JSON.stringify(next) !== JSON.stringify(card.triggers || [])) { card.triggers = next; card.triggersBy = 'user'; }
    }
    if (Array.isArray(relations) && card.kind !== 'note') {
        const nextRel = normalizeRelations(relations, card.name, card.aliases);
        if (nextRel.length) card.relations = nextRel;
        else delete card.relations;
    }
    if (confidence !== undefined) {
        const cleanConf = normalizeConfidence(confidence);
        if (cleanConf) card.confidence = cleanConf;
        else delete card.confidence;
    }
    if (fieldConfidence && typeof fieldConfidence === 'object') {
        const cleanFc = normalizeFieldConfidence(fieldConfidence, card.kind);
        if (Object.keys(cleanFc).length) card.fieldConfidence = cleanFc;
        else delete card.fieldConfidence;
    }
    if (fieldEvidence && typeof fieldEvidence === 'object') {
        const cleanFe = normalizeFieldEvidence(fieldEvidence, card.kind);
        if (Object.keys(cleanFe).length) card.fieldEvidence = cleanFe;
        else delete card.fieldEvidence;
    }
    for (const key of factFields[card.kind]) {
        if (!(key in fields)) continue;
        const value = text(fields[key]);
        if (value === card.fields[key]) continue;
        card.fields[key] = value;
        if (!card.userFields.includes(key)) card.userFields.push(key);
        if (card.fieldConfidence?.[key] && card.fieldConfidence[key] !== 'fact') {
            card.fieldConfidence = { ...card.fieldConfidence, [key]: 'fact' };
        }
    }
    if ((status === 'active' || status === 'retired') && status !== card.status) { card.status = status; card.statusBy = 'user'; }
    if (typeof pinned === 'boolean') card.pinned = pinned;
    card.updatedAt = now;
    card.updatedBy = 'user';
    facts.revision += 1;
    const entry = { id: `facts-${getHash(`${now}|${facts.revision}|${cardId}`)}`, at: now, trigger: 'user', stageHash: null, taskId: null,
        changes: [{ cardId, kind: card.kind, name: card.name, created: false, before, after: { ...card.fields }, statusBefore, statusAfter: card.status, kept: [] }],
        reflectionBefore: { ...facts.reflection }, reflectionAfter: null, warnings: [], undone: false };
    facts.history.push(entry);
    facts.history = facts.history.slice(-60);
    return card;
}

export function createCard(facts, { kind, name, aliases = [], triggers = [], relations = [], fields = {}, pinned = false }, now = new Date().toISOString()) {
    const card = normalizeCard({ kind, name, aliases, triggers, triggersBy: triggers?.length ? 'user' : 'facts', relations, fields, pinned, updatedAt: now, updatedBy: 'user' }, facts.cards.length);
    if (!card) return null;
    card.id = `fact-${getHash(`${kind}|${name}|${now}|${facts.cards.length}`)}`;
    card.userFields = Object.keys(card.fields).filter(key => card.fields[key]);
    facts.cards.push(card);
    facts.revision += 1;
    facts.history.push({ id: `facts-${getHash(`${now}|${facts.revision}|${card.id}`)}`, at: now, trigger: 'user', stageHash: null, taskId: null,
        changes: [{ cardId: card.id, kind: card.kind, name: card.name, created: true, before: null, after: { ...card.fields }, statusBefore: null, statusAfter: 'active', kept: [] }],
        reflectionBefore: { ...facts.reflection }, reflectionAfter: null, warnings: [], undone: false });
    facts.history = facts.history.slice(-60);
    return card;
}

// Two cards were one thing: the kept card gains the other's names, empty fields, provenance, user field protection,
// timeline, and pending conflicts; the other is removed.
export function mergeCards(facts, keepId, removeId, now = new Date().toISOString()) {
    const keep = facts.cards.find(card => card.id === keepId), remove = facts.cards.find(card => card.id === removeId);
    if (!keep || !remove || keep === remove || keep.kind !== remove.kind) return null;
    keep.aliases = [...new Set([...keep.aliases, remove.name, ...remove.aliases])].filter(alias => normalizeName(alias) !== normalizeName(keep.name));
    keep.triggers = normalizeTriggers([...(keep.triggers || []), ...(remove.triggers || [])], keep.name, keep.aliases);
    if (remove.triggersBy === 'user') keep.triggersBy = 'user';
    const mergedRelations = mergeRelations(keep.relations || [], remove.relations || [], keep.name, keep.aliases);
    if (mergedRelations.length) keep.relations = mergedRelations;
    keep.userFields = Array.isArray(keep.userFields) ? [...keep.userFields] : [];
    const removedUserFields = new Set(Array.isArray(remove.userFields) ? remove.userFields : []);
    for (const key of factFields[keep.kind]) {
        if (!keep.fields[key] && remove.fields[key]) {
            keep.fields[key] = remove.fields[key];
            if (removedUserFields.has(key) && !keep.userFields.includes(key)) keep.userFields.push(key);
            if (remove.fieldConfidence?.[key] && !keep.fieldConfidence?.[key]) keep.fieldConfidence = { ...(keep.fieldConfidence || {}), [key]: remove.fieldConfidence[key] };
            if (remove.fieldEvidence?.[key] && !keep.fieldEvidence?.[key]) keep.fieldEvidence = { ...(keep.fieldEvidence || {}), [key]: structuredClone(remove.fieldEvidence[key]) };
            if (Number.isInteger(remove.asOf?.[key]) && !Number.isInteger(keep.asOf?.[key])) keep.asOf = { ...(keep.asOf || {}), [key]: remove.asOf[key] };
        } else if (keep.fields[key] && keep.fields[key] === remove.fields[key] && removedUserFields.has(key) && !keep.userFields.includes(key)) {
            keep.userFields.push(key);
        }
    }
    keep.floors = floorList([...(keep.floors || []), ...(remove.floors || [])]);
    const mergedCauses = floorList([...(keep.causalFloors || []), ...(remove.causalFloors || [])], 16);
    if (mergedCauses.length) keep.causalFloors = mergedCauses;
    if (Array.isArray(remove.timeline) && remove.timeline.length) {
        const seenTl = new Set((keep.timeline || []).map(t => `${t.field}|${t.from || ''}|${t.to || ''}|${t.floor ?? ''}`));
        const mergedTl = [...(keep.timeline || [])];
        for (const item of remove.timeline) {
            const sig = `${item.field}|${item.from || ''}|${item.to || ''}|${item.floor ?? ''}`;
            if (seenTl.has(sig)) continue;
            seenTl.add(sig);
            mergedTl.push(structuredClone(item));
        }
        keep.timeline = mergedTl.sort((a, b) => (a.floor ?? -1) - (b.floor ?? -1)).slice(-24);
    }
    for (const item of allCardMilestones(remove)) {
        appendCardMilestone(keep, structuredClone(item));
    }
    if (Array.isArray(facts.conflicts) && facts.conflicts.length) {
        const existingOpenKeys = new Set(
            facts.conflicts
                .filter(c => c && c.status === 'open' && c.cardId === keep.id)
                .map(c => `${c.field}|${normalizeName(c.says)}`),
        );
        const nextConflicts = [];
        for (const item of facts.conflicts) {
            if (item && item.cardId === remove.id) {
                const openKey = `${item.field}|${normalizeName(item.says)}`;
                if (item.status === 'open' && existingOpenKeys.has(openKey)) continue;
                item.cardId = keep.id;
                item.name = keep.name;
                if (item.status === 'open') existingOpenKeys.add(openKey);
            }
            nextConflicts.push(item);
        }
        facts.conflicts = nextConflicts;
    }
    keep.pinned = keep.pinned || remove.pinned;
    keep.updatedAt = now;
    keep.updatedBy = 'user';
    facts.cards = facts.cards.filter(card => card.id !== removeId);
    facts.revision += 1;
    return keep;
}

export function removeCard(facts, cardId) {
    const before = facts.cards.length;
    facts.cards = facts.cards.filter(card => card.id !== cardId);
    if (facts.cards.length === before) return false;
    facts.revision += 1;
    return true;
}

export function describeCard(card, { separator = '；', includeEmpty = false } = {}) {
    return factFields[card.kind].filter(key => includeEmpty || card.fields[key]).map(key => `${key} ${card.fields[key]}`).join(separator);
}

export function countCardsByKind(cards) {
    const counts = Object.fromEntries(factKinds.map(kind => [kind, 0]));
    for (const card of cards) if (card.status === 'active') counts[card.kind] += 1;
    return counts;
}

const PLACE_SEP_RE = /\s*(?:→|->|›|>|\/|／|—|–|·|－|-)\s*/;

/** Splits a place's `所属` parent path into an ordered root-to-immediate-parent list (supports arbitrary depth). */
export function parsePlaceParentChain(raw) {
    const source = String(raw || '').trim();
    if (!source || /^(?:无|暂无|顶级|根节点|未知)$/.test(source)) return [];
    const seen = new Set();
    const out = [];
    for (const part of source.split(PLACE_SEP_RE)) {
        const clean = text(part, 80);
        const key = normalizeName(clean);
        if (!clean || !key || seen.has(key)) continue;
        seen.add(key);
        out.push(clean);
    }
    return out;
}

/**
 * Resolves the full ancestor hierarchy for a `place` card across arbitrary nesting depth.
 * Follows both explicit path segments (`大梁 → 青丘城 → 城西街`) and chained card-to-card `所属` links,
 * safely breaking cycles.
 */
export function resolvePlaceHierarchy(card, allCards = []) {
    if (!card || card.kind !== 'place') return { ancestors: [], ancestorCards: [], chain: [], pathText: '', parentPathText: '', depth: 0 };
    const placeCards = (allCards || []).filter(item => item && item.kind === 'place');
    const findPlace = name => placeCards.find(item => cardMatchesName(item, name)) || null;
    const selfKey = normalizeName(card.name);
    const visited = new Set([selfKey, ...(card.aliases || []).map(normalizeName).filter(Boolean)]);

    const walk = targetCard => {
        const rawSegments = parsePlaceParentChain(targetCard?.fields?.所属);
        if (!rawSegments.length) return [];
        const resolved = [];
        for (let i = 0; i < rawSegments.length; i++) {
            const seg = rawSegments[i];
            const segKey = normalizeName(seg);
            if (!segKey || visited.has(segKey)) continue;
            const matched = findPlace(seg);
            if (i === 0 && matched && !visited.has(normalizeName(matched.name))) {
                visited.add(normalizeName(matched.name));
                for (const al of matched.aliases || []) { const ak = normalizeName(al); if (ak) visited.add(ak); }
                const higher = walk(matched);
                resolved.push(...higher, { name: matched.name, card: matched });
            } else {
                visited.add(segKey);
                if (matched) {
                    visited.add(normalizeName(matched.name));
                    resolved.push({ name: matched.name, card: matched });
                } else {
                    resolved.push({ name: seg, card: null });
                }
            }
        }
        return resolved;
    };

    const items = walk(card);
    const dedup = [];
    const seenKeys = new Set();
    for (const item of items) {
        const k = normalizeName(item.name);
        if (!k || k === selfKey || seenKeys.has(k)) continue;
        seenKeys.add(k);
        dedup.push(item);
    }
    const ancestors = dedup.map(item => item.name);
    const ancestorCards = dedup.map(item => item.card).filter(Boolean);
    const chain = [...ancestors, card.name];
    return {
        ancestors,
        ancestorCards,
        chain,
        pathText: chain.join(' › '),
        parentPathText: ancestors.join(' › '),
        depth: ancestors.length,
    };
}

/**
 * Builds an arbitrary-depth recursive location forest from `place` fact cards.
 * Missing intermediate ancestors are represented as lightweight virtual folder nodes (`virtual: true`)
 * so deeply nested places stay neatly grouped even before every parent gets its own card.
 */
export function buildPlaceTree(cards = []) {
    const placeCards = (cards || []).filter(item => item && item.kind === 'place');
    const roots = [];
    const rootByKey = new Map();

    const ensureChild = (list, map, name, depth, parentPath) => {
        const key = normalizeName(name);
        let node = map.get(key);
        if (!node) {
            const path = [...parentPath, name];
            node = { key, name, card: null, virtual: true, depth, path, pathText: path.join(' › '), children: [], childMap: new Map(), totalCards: 0 };
            map.set(key, node);
            list.push(node);
        }
        return node;
    };

    // Place shallow cards first so canonical card names populate before deeper virtual nodes.
    const enriched = placeCards.map(card => ({ card, hierarchy: resolvePlaceHierarchy(card, placeCards) }))
        .sort((a, b) => a.hierarchy.depth - b.hierarchy.depth);

    for (const { card, hierarchy } of enriched) {
        let list = roots, map = rootByKey, parentPath = [];
        for (let d = 0; d < hierarchy.ancestors.length; d++) {
            const ancName = hierarchy.ancestors[d];
            const folder = ensureChild(list, map, ancName, d, parentPath);
            list = folder.children;
            map = folder.childMap;
            parentPath = folder.path;
        }
        const leaf = ensureChild(list, map, card.name, hierarchy.ancestors.length, parentPath);
        leaf.name = card.name;
        leaf.card = card;
        leaf.virtual = false;
    }

    const finalize = nodes => {
        for (const node of nodes) {
            finalize(node.children);
            node.totalCards = (node.card ? 1 : 0) + node.children.reduce((sum, ch) => sum + ch.totalCards, 0);
            delete node.childMap;
        }
        nodes.sort((a, b) => {
            const aPin = a.card?.pinned ? 1 : 0, bPin = b.card?.pinned ? 1 : 0;
            if (aPin !== bPin) return bPin - aPin;
            const aRet = a.card?.status === 'retired' ? 1 : 0, bRet = b.card?.status === 'retired' ? 1 : 0;
            if (aRet !== bRet) return aRet - bRet;
            const aBranch = a.children.length > 0 ? 1 : 0, bBranch = b.children.length > 0 ? 1 : 0;
            if (aBranch !== bBranch) return bBranch - aBranch;
            return b.totalCards - a.totalCards;
        });
    };
    finalize(roots);
    return roots;
}

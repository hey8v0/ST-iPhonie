// Core schema constants, settings, and pure name/trigger/relation/floor/mention primitives for fact cards.
// Layer 0 leaf module: zero imports from other facts/* modules.
import { getHash, normalizeChineseWeekdays } from '../shared/text.js';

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
export const factSettingKeys = Object.freeze(['version', 'enabled', 'auto', 'deepAuto', 'review', 'autoPreferNewer', 'stageOnly', 'everySummaries', 'idleMinutes', 'budgetAuto', 'budgetRatio', 'budgetChars', 'maxCards', 'recentFloors', 'materialChars', 'injectReflection', 'injectAutoDepth', 'injectDepth']);

// settings.version 2: on by default (v1.32.0). Settings saved before that carry no version and get the new default once.
// settings.version 3: the injection budget follows the model's context (v1.40.0).
export const factSettingsVersion = 3;
export function createDefaultFactSettings() {
    // everySummaries: 整理 runs once this many new 剧情摘要 have gathered; idleMinutes: retired (kept 0 for schema compat).
    // deepAuto: run a global 深度整理 sweep after a 阶段总结 is saved (+1 request).
    // budgetAuto: inject up to budgetRatio % of the model's context; off: up to budgetChars characters.
    // injectAutoDepth: place the section right before the unconsolidated sent messages (capped at maxAutoInjectDepth); off: fixed injectDepth.
    // injectDepth: minimum/fallback messages before the latest one (0 = after the last, 999 = before the whole chat).
    return { version: factSettingsVersion, enabled: true, auto: true, deepAuto: true, review: false, autoPreferNewer: false, everySummaries: 6, idleMinutes: 0, budgetAuto: true, budgetRatio: 6, budgetChars: 6000,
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
export const pastLimit = (kind, key, value) => { const limit = factFieldLimits[kind]?.[key]; return !!limit && String(value || '').length > limit * 1.3; };

export function createDefaultFacts() {
    return { version: 1, revision: 0, cards: [], reflection: { mainline: '', threads: '', arcs: '', tensions: '', updatedAt: null },
        history: [], doneStages: [], deepDoneStages: [], settings: createDefaultFactSettings(), lastRunAt: null, lastIntegratedFloor: -1, integrated: {}, lastActivityAt: null, conflicts: [], timelineVersion: 1 };
}

export const text = (value, max = 4000) => String(value ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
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
        autoPreferNewer: !!source.autoPreferNewer,
        stageOnly: !!source.stageOnly, everySummaries: number('everySummaries', 1, 50), idleMinutes: 0,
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
export function mergeRelations(existing, incoming, name = '', aliases = []) {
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


export const MAX_ACTIVE_FIELD_SEGMENTS = 32;
export const REFLECTION_FIELD_KEYS = Object.freeze(['mainline', 'threads', 'arcs', 'tensions']);
export const CONFIDENCE_RANK = Object.freeze({ '': 0, guess: 1, claim: 2, fact: 3 });
export const IMMUTABLE_TRANSITION_FIELDS = Object.freeze({
    item: ['持有者'],
    relationship: ['当前关系', '基础关系'],
    thread: ['状态'],
});
export const KEY_TRANSITION_FIELD_SET = new Set(['持有者', '当前关系', '基础关系', '状态']);
export const cardMilestonesCache = new WeakMap();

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
export const kindGroup = { person: 'person', relationship: 'relationship', place: 'place', item: 'item', thread: 'thread', rule: 'thread', note: 'note' };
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
export const currentStateFields = Object.freeze({ person: ['处境', '心境', '目标', '认知', '持有'], item: ['持有者'], relationship: ['当前关系'], thread: ['状态', '内容', '期限'], place: ['常在此处'] });
export const noteFieldOf = Object.freeze({ person: '备注', item: '描述', relationship: '态度', thread: '内容', place: '描述', rule: '说明', note: '内容' });
export const hearsayMarker = /【(?:声称|猜测|推测|传闻|已推翻|秘密)】|【[^】\n]{1,12}(?:认为|知道)】/;
export const escapeRegExp = value => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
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
export const clearMarker = /^【?清除】?$/;
// Added text joins the field on one line: an injected card is one line.
export const appendText = (base, piece) => !piece ? base : String(base || '').includes(piece) ? base : base ? `${base}；${piece}` : piece;


const ASCII_WORD_NEEDLE_RE = /^[a-z0-9_]+$/i;
const ASCII_WORD_CHAR_RE = /[a-z0-9_]/i;
const occurrences = (haystack, needle) => {
    if (!needle || needle.length < 2) return 0;
    const asciiWord = ASCII_WORD_NEEDLE_RE.test(needle);
    let count = 0, index = 0;
    while ((index = haystack.indexOf(needle, index)) >= 0) {
        if (!asciiWord
            || ((index === 0 || !ASCII_WORD_CHAR_RE.test(haystack[index - 1]))
                && (index + needle.length >= haystack.length || !ASCII_WORD_CHAR_RE.test(haystack[index + needle.length])))) {
            count += 1;
        }
        index += needle.length;
    }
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

export { getHash, normalizeChineseWeekdays };

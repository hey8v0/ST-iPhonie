/**
 * Single source of truth for the 整理事实 / 深度对账 structured output protocol.
 * Shared by prompt generation, deterministic output adaptation, operation validation, and tests
 * so prompt examples, aliases, read-only metadata guards, and validators never drift apart.
 */
import { factConfidenceLevels, factFields, factKindLabels, factKinds } from './model.js';

export const FACTS_PROTOCOL_VERSION = 2;
export const COMPAT_MODES = Object.freeze(['smart', 'compat', 'strict']);

export const TOP_LEVEL_KEYS = Object.freeze([
    'cards',
    'merge',
    'retired',
    'revived',
    'conflicts',
    'resolveConflicts',
    'reflection',
    'reflectionEvidence',
    'noChange',
]);

export const ARRAY_TOP_LEVEL_KEYS = Object.freeze([
    'cards',
    'merge',
    'retired',
    'revived',
    'conflicts',
    'resolveConflicts',
]);

export const REFLECTION_KEYS = Object.freeze(['mainline', 'threads', 'arcs', 'tensions']);

// Metadata shown to the model as read-only input context or persisted internally on cards.
// Must never be accepted as ordinary business fields or as valid conflict target fields.
export const CARD_READONLY_METADATA_DISPLAY = Object.freeze([
    '最后提及',
    '最后更新',
    '经过',
    '请精简',
    '用户填写',
    '已结束',
]);

export const CARD_READONLY_METADATA_KEYS = new Set([
    ...CARD_READONLY_METADATA_DISPLAY,
    '最后提及楼层',
    '最近提及',
    '更新时间',
    'id',
    'cardId',
    'updatedAt',
    'updatedBy',
    'sourceStage',
    'floors',
    'evidenceFloors',
    'lastMentioned',
    'lastMentionedFloor',
    'lastUpdated',
    'milestones',
    'milestoneArchive',
    'status',
    'statusBy',
    'pinned',
    'carriedOver',
    'injected',
    'kindLabel',
    'asOf',
    'timeline',
    'userFields',
    'triggersBy',
]);

export const CARD_COMPAT_TOP_KEYS = new Set(['type', 'title', 'set']);

export const CARD_ALLOWED_TOP_KEYS = new Set([
    'kind',
    'name',
    'aliases',
    'triggers',
    'relations',
    'fields',
    'add',
    'confidence',
    'fieldConfidence',
    'evidence',
    'fieldEvidence',
    'causes',
    'causalFloors',
    ...CARD_READONLY_METADATA_KEYS,
]);

// Non-semantic wrapper metadata that models occasionally attach alongside valid protocol keys.
export const TOP_LEVEL_IGNORABLE_META_KEYS = new Set([
    'meta',
    'metadata',
    'comment',
    'comments',
    'explanation',
    'remarks',
    'version',
    'schemaVersion',
    'timestamp',
    'generatedAt',
    'model',
]);

export const REFLECTION_IGNORABLE_META_KEYS = new Set([
    'updatedAt',
    'asOf',
]);

export const KIND_GROUP = Object.freeze({
    person: 'person',
    relationship: 'relationship',
    place: 'place',
    item: 'item',
    thread: 'thread',
    rule: 'thread',
    note: 'note',
});

export const KIND_ALIASES = Object.freeze({
    person: 'person',
    人物: 'person',
    角色: 'person',
    character: 'person',
    npc: 'person',
    relationship: 'relationship',
    关系: 'relationship',
    relation: 'relationship',
    place: 'place',
    地点: 'place',
    场景: 'place',
    location: 'place',
    item: 'item',
    物品: 'item',
    道具: 'item',
    object: 'item',
    thread: 'thread',
    线索: 'thread',
    伏笔: 'thread',
    任务: 'thread',
    约定: 'thread',
    clue: 'thread',
    quest: 'thread',
    rule: 'rule',
    设定: 'rule',
    规则: 'rule',
    世界观: 'rule',
    setting: 'rule',
    note: 'note',
    便签: 'note',
});

export const CONFLICT_SPECIAL_FIELDS = Object.freeze(['身份', '结束', '恢复']);
export const CONFLICT_NAME_ALIASES = Object.freeze(['name', 'card', 'cardName', 'target']);
// Only valid inside `conflicts` items; never promoted to factual assertions on cards.
export const CONFLICT_SAYS_ALIASES = Object.freeze([
    'says',
    'note',
    'description',
    'reason',
    'statement',
    'detail',
    'content',
    'claim',
]);

export const RESOLVE_VERDICT_ALIASES = Object.freeze({
    accept: 'accept',
    采用: 'accept',
    采纳: 'accept',
    确认: 'accept',
    通过: 'accept',
    approve: 'accept',
    confirm: 'accept',
    dismiss: 'dismiss',
    keep: 'dismiss',
    保留: 'dismiss',
    保留现状: 'dismiss',
    驳回: 'dismiss',
    拒绝: 'dismiss',
    忽略: 'dismiss',
    reject: 'dismiss',
    ignore: 'dismiss',
});

export const RESOLVE_REASON_ALIASES = Object.freeze(['reason', 'note', 'evidence', 'basis']);
export const MERGE_INTO_ALIASES = Object.freeze(['into', 'keep', 'target']);
export const MERGE_FROM_ALIASES = Object.freeze(['from', 'remove', 'source']);
export const RELATION_TARGET_ALIASES = Object.freeze(['target', 'to', 'name']);
export const RELATION_REL_ALIASES = Object.freeze(['rel', 'relation', 'label', 'type']);

export const THREAD_STATUS_ALIASES = Object.freeze({
    open: '未了',
    pending: '未了',
    ongoing: '未了',
    active: '未了',
    closed: '已了',
    done: '已了',
    completed: '已了',
    resolved: '已了',
    finished: '已了',
    expired: '失效',
    invalid: '失效',
    cancelled: '失效',
    canceled: '失效',
    void: '失效',
});

export const PLACEHOLDER_CARD_NAME_RE = /^(?:\{\{?[^}]{1,28}\}?\}|<[^>]{1,28}>|名字|姓名|名称|角色名|人物名|卡名|对方卡名|保留名|旧名|物品名|地点名|线索名|关系名|未知|暂无|无)$/i;

export const VALID_CONFIDENCE_SET = new Set(factConfidenceLevels);

export function normalizeCompatMode(mode) {
    const s = String(mode || 'smart').trim().toLowerCase();
    return COMPAT_MODES.includes(s) ? s : 'smart';
}

export function isCardReadonlyMetadataKey(key) {
    return CARD_READONLY_METADATA_KEYS.has(String(key || '').trim());
}

export function isValidFieldForKind(kind, field) {
    return Boolean(kind && Object.hasOwn(factFields, kind) && factFields[kind].includes(field));
}

export function normalizeKind(raw, { strict = false } = {}) {
    if (raw == null || raw === '') return null;
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (factKinds.includes(trimmed)) {
        return { kind: trimmed, coerced: trimmed !== raw, from: raw };
    }
    if (strict) return null;
    const mapped = KIND_ALIASES[trimmed.toLowerCase()] || KIND_ALIASES[trimmed];
    if (!mapped) return null;
    return { kind: mapped, coerced: true, from: raw };
}

export function normalizeVerdict(raw, { strict = false } = {}) {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed === 'accept' || trimmed === 'dismiss') {
        return { verdict: trimmed, coerced: trimmed !== raw, from: raw };
    }
    const lower = trimmed.toLowerCase();
    if (strict) {
        if (lower === 'accept' || lower === 'dismiss') {
            return { verdict: lower, coerced: true, from: raw };
        }
        return null;
    }
    const mapped = RESOLVE_VERDICT_ALIASES[lower] || RESOLVE_VERDICT_ALIASES[trimmed];
    if (!mapped) return null;
    return { verdict: mapped, coerced: mapped !== raw, from: raw };
}

/**
 * Unambiguously converts an integer floor or string floor ("62", "第62楼", "#62") into a non-negative integer.
 * Rejects decimals, negative numbers, and arbitrary prose so floors are never guessed.
 */
export function parseStrictFloorInt(raw, { strict = false } = {}) {
    if (typeof raw === 'number') {
        if (Number.isInteger(raw) && raw >= 0 && raw < Number.MAX_SAFE_INTEGER) {
            return { value: raw, coerced: false };
        }
        return null;
    }
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^\d{1,7}$/.test(trimmed)) {
        const n = Number(trimmed);
        if (Number.isInteger(n) && n >= 0) return { value: n, coerced: true };
    }
    if (strict) return null;
    const zh = /^第\s*(\d{1,7})\s*楼$/.exec(trimmed);
    if (zh) return { value: Number(zh[1]), coerced: true };
    const hash = /^#\s*(\d{1,7})$/.exec(trimmed);
    if (hash) return { value: Number(hash[1]), coerced: true };
    return null;
}

export function normalizeThreadStatusValue(raw, { strict = false } = {}) {
    if (typeof raw !== 'string') return { value: raw, coerced: false };
    if (strict) return { value: raw, coerced: false };
    const trimmed = raw.trim();
    const mapped = THREAD_STATUS_ALIASES[trimmed.toLowerCase()];
    if (mapped && mapped !== trimmed) {
        return { value: mapped, coerced: true, from: raw };
    }
    return { value: raw, coerced: false };
}

export function buildProtocolExample({ deep = false, compat = false } = {}) {
    if (compat) {
        return JSON.stringify({
            cards: [{ kind: 'person', name: '变动角色名', fields: { 处境: '最新状态' } }],
            reflection: { mainline: '' },
            reflectionEvidence: { mainline: { floor: 12 } },
        });
    }
    if (deep) {
        return JSON.stringify({
            cards: [{ kind: 'person', name: '变动卡名', fields: { 处境: '修正后的现状', 心境: '提纯后的心境' }, confidence: 'fact', triggers: ['场景词'] }],
            merge: [{ into: '保留名', from: '旧卡名' }],
            resolveConflicts: [{ name: '卡名', field: '业务字段', verdict: 'accept', value: '原文核实新值', reason: '第N楼依据' }],
            conflicts: [{ name: '存疑卡名', field: '业务字段', says: '待确认的新说法' }],
            reflection: { mainline: '', arcs: '', tensions: '' },
            reflectionEvidence: { mainline: { floor: 12 } },
        });
    }
    return JSON.stringify({
        cards: [{ kind: 'person', name: '变动角色名', fields: { 处境: '变了的字段', 心境: '当下情绪走向' }, add: { 备注: '补一句' }, evidence: { 心境: '第N楼关键原句' } }],
        conflicts: [{ name: '存疑卡名', field: '业务字段', says: '待确认的说法' }],
        reflection: { mainline: '', arcs: '', tensions: '' },
        reflectionEvidence: { mainline: { floor: 12 } },
    });
}

export function describeProtocolRules({ deep = false, compat = false } = {}) {
    const readonlyList = CARD_READONLY_METADATA_DISPLAY.join('、');
    const kindsList = factKinds.filter(k => k !== 'note').join('|');
    if (compat) {
        return `输出协议（精简）：只输出有变化的顶层键（cards / conflicts / reflection / reflectionEvidence），无变化写 {"cards":[],"noChange":true}。cards 每项必需 name（新卡需 kind:${kindsList}），写 null 清空、省略或空串不变；reflectionEvidence 必须放顶层勿嵌进 reflection；勿回写只读元数据（${readonlyList}）；勿抄示例。`;
    }
    const optionalKeys = deep
        ? 'cards、merge、resolveConflicts、retired、revived、conflicts、reflection、reflectionEvidence'
        : 'cards、merge、retired、revived、conflicts、reflection、reflectionEvidence';
    return `顶层协议（均可选，无变化键和空数组可省略；全无变化写 {"cards":[],"noChange":true}）：可含 ${optionalKeys}。cards 项必需 name（新卡必需 kind:${kindsList}）；conflicts 项必需 name、says（勿用 note）与业务字段 field（或“身份”）；reflection 仅含 mainline/arcs/tensions，reflectionEvidence 必须独立放顶层切勿嵌套进 reflection。字段省略或空串表示不变，null 表示清空；输入中的只读元数据（${readonlyList}）由程序维护切勿回写；勿照抄示例卡。`;
}

export { factConfidenceLevels, factFields, factKindLabels, factKinds };

/**
 * Phase D — Story Economy & Inventory Ledger Schema, Safe Integer Arithmetic, and Normalization.
 *
 * Pure module: zero DOM, zero network, zero side effects.
 * Strictly separates:
 *   - confirmed zero (`0`) vs unknown (`null`)
 *   - per-field primary authority (`'mvu' | 'story' | 'manual'`)
 *   - owner vs holder vs active loan on unique item instances
 *   - safe integer money/quantity bounds (no floating-point drift, no integer overflow)
 */

export const ECONOMY_SCHEMA_VERSION = 1;
export const MAX_SAFE_ECON_INT = 9_000_000_000_000; // safe so count * unitPrice stays well inside Number.MAX_SAFE_INTEGER when bounded
export const DEFAULT_CONTAINER = 'bag';
export const DEFAULT_ACTOR = 'me';

export const QUEST_ACTIONS = Object.freeze([
    'quest_accept',
    'quest_progress',
    'quest_submit',
    'quest_claim',
    'quest_fail',
    'quest_cancel',
]);

export const QUEST_STATUSES = Object.freeze([
    'accepted',
    'in_progress',
    'completable',
    'submitted',
    'claimed',
    'failed',
    'cancelled',
    'expired',
]);

export const EQUIPMENT_ACTIONS = Object.freeze([
    'actor_stats_init',
    'actor_stats_set',
    'equip_item',
    'unequip_item',
]);

export const SKILL_CLOCK_ACTIONS = Object.freeze([
    'clock_init',
    'clock_set',
    'clock_advance',
    'resource_init',
    'resource_set',
    'resource_adjust',
    'skill_learn',
    'skill_use',
    'skill_forget',
    'status_apply',
    'status_remove',
]);

export const TEMPLATE_SCHEMA_VERSION = 1;

export const CUSTOM_TEMPLATE_ACTIONS = Object.freeze([
    'template_apply',
    'custom_entity_rename',
    'custom_field_set',
    'custom_field_adjust',
    'field_lock_set',
]);

export const ALLOWED_CUSTOM_ENTITY_KINDS = Object.freeze([
    'party',
    'character',
    'location',
    'warehouse',
    'faction',
    'reputation',
    'custom',
]);

export const ALLOWED_CUSTOM_FIELD_TYPES = Object.freeze([
    'int',
    'number',
    'string',
    'boolean',
    'enum',
]);

export const ALLOWED_CUSTOM_VISIBILITIES = Object.freeze([
    'public',
    'party',
    'private',
    'omniscient',
]);

export const ALLOWED_ACTIONS = Object.freeze([
    'wallet_init',
    'wallet_set',
    'wallet_adjust',
    'item_init',
    'item_set',
    'purchase',
    'sell',
    'consume',
    'acquire',
    'transfer',
    'lend',
    'return_item',
    'gift',
    'rebind_baseline',
    ...QUEST_ACTIONS,
    ...EQUIPMENT_ACTIONS,
    ...SKILL_CLOCK_ACTIONS,
    ...CUSTOM_TEMPLATE_ACTIONS,
]);

export const ALLOWED_AUTHORITIES = Object.freeze(['story', 'manual', 'mvu']);

export const ALLOWED_NARRATIVE_CONTEXTS = Object.freeze([
    'current',
    'dream',
    'hypothetical',
    'quote',
    'cancelled',
    'question',
    'flashback',
    'ooc',
]);

export const DANGEROUS_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

export function hasOwn(obj, key) {
    return Boolean(obj && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key));
}

export function isDangerousToken(raw) {
    if (raw === null || raw === undefined) return false;
    const text = String(raw).trim();
    if (!text) return false;
    if (DANGEROUS_KEYS.has(text) || DANGEROUS_KEYS.has(text.toLowerCase())) return true;
    const segments = text.split(/[:.]/);
    for (let i = 0; i < segments.length; i += 1) {
        const seg = segments[i].trim();
        if (DANGEROUS_KEYS.has(seg) || DANGEROUS_KEYS.has(seg.toLowerCase())) return true;
    }
    return false;
}

export function hasDangerousKeys(value, depth = 0) {
    if (depth > 24 || !value || typeof value !== 'object') return false;
    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i += 1) {
            if (hasDangerousKeys(value[i], depth + 1)) return true;
        }
        return false;
    }
    const keys = Object.keys(value);
    for (let i = 0; i < keys.length; i += 1) {
        if (DANGEROUS_KEYS.has(keys[i])) return true;
        if (hasDangerousKeys(value[keys[i]], depth + 1)) return true;
    }
    return false;
}

export function sanitizePlainObject(value, depth = 0) {
    if (depth > 24 || value === null || value === undefined) return value;
    if (typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(item => sanitizePlainObject(item, depth + 1));
    const out = {};
    for (const [k, v] of Object.entries(value)) {
        if (DANGEROUS_KEYS.has(k)) continue;
        out[k] = sanitizePlainObject(v, depth + 1);
    }
    return out;
}

export function normalizeEntityToken(raw, fallback = '') {
    const text = String(raw ?? '').replace(/\s+/g, ' ').trim();
    if (!text) return fallback;
    return text.slice(0, 80);
}

export function normalizeEntityKey(raw, fallback = '') {
    const text = normalizeEntityToken(raw, fallback);
    if (!text) return fallback;
    return text.toLowerCase().replace(/[\s「」『』“”"'·・•‧,，。.、()（）【】[\]:：]+/g, '');
}

export function normalizeActorToken(raw, userName = '') {
    const clean = normalizeEntityToken(raw, DEFAULT_ACTOR);
    const key = normalizeEntityKey(clean, DEFAULT_ACTOR);
    if (!key || key === 'me' || key === 'self' || key === '我' || key === '主角' || key === '玩家' || key === 'hero' || key === 'player') {
        return { id: DEFAULT_ACTOR, label: normalizeEntityToken(userName, '主角') || '主角' };
    }
    if (userName && key === normalizeEntityKey(userName)) {
        return { id: DEFAULT_ACTOR, label: normalizeEntityToken(userName, '主角') };
    }
    return { id: key, label: clean };
}

export function normalizeContainerToken(raw) {
    const clean = normalizeEntityToken(raw, DEFAULT_CONTAINER);
    const key = normalizeEntityKey(clean, DEFAULT_CONTAINER);
    if (!key || key === 'bag' || key === 'inventory' || key === '背包' || key === '随身' || key === '随身背包' || key === '默认') {
        return { id: DEFAULT_CONTAINER, label: '背包' };
    }
    return { id: key, label: clean };
}

export function normalizeCurrencyToken(raw) {
    const clean = normalizeEntityToken(raw, '');
    const key = normalizeEntityKey(clean, '');
    if (!key) return { id: '', label: '' };
    if (key === 'gold' || key === 'g' || key === 'gp' || key === '金' || key === '金币' || key === '金钱') {
        return { id: 'gold', label: clean === 'gold' || clean === 'g' || clean === 'gp' ? '金币' : clean };
    }
    if (key === 'silver' || key === 'sp' || key === '银' || key === '银币') {
        return { id: 'silver', label: clean === 'silver' || clean === 'sp' ? '银币' : clean };
    }
    if (key === 'copper' || key === 'cp' || key === '铜' || key === '铜币') {
        return { id: 'copper', label: clean === 'copper' || clean === 'cp' ? '铜币' : clean };
    }
    return { id: key, label: clean };
}

export function makeWalletFieldKey(holderId, currencyId) {
    return `wallet:${normalizeEntityKey(holderId, DEFAULT_ACTOR)}:${normalizeEntityKey(currencyId)}`;
}

export function makeStackFieldKey(holderId, containerId, itemKey) {
    return `item:${normalizeEntityKey(holderId, DEFAULT_ACTOR)}:${normalizeEntityKey(containerId, DEFAULT_CONTAINER)}:${normalizeEntityKey(itemKey)}`;
}

export function makeInstanceFieldKey(instanceId) {
    return `instance:${normalizeEntityToken(instanceId)}`;
}

export function parseSafeNonNegInt(value) {
    if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
    const num = typeof value === 'number' ? value : Number(String(value).trim());
    if (!Number.isSafeInteger(num) || num < 0 || num > MAX_SAFE_ECON_INT) return null;
    return num;
}

export function parseSafePositiveInt(value) {
    const n = parseSafeNonNegInt(value);
    return n !== null && n > 0 ? n : null;
}

export function parseSafeSignedInt(value) {
    if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
    const num = typeof value === 'number' ? value : Number(String(value).trim());
    if (!Number.isSafeInteger(num) || Math.abs(num) > MAX_SAFE_ECON_INT) return null;
    return num;
}

export function safeMultiplyInt(a, b) {
    if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a < 0 || b < 0) return null;
    if (a === 0 || b === 0) return 0;
    if (a > Math.floor(MAX_SAFE_ECON_INT / b)) return null;
    const product = a * b;
    return Number.isSafeInteger(product) && product <= MAX_SAFE_ECON_INT ? product : null;
}

export function safeAddInt(a, b) {
    if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b)) return null;
    const sum = a + b;
    if (!Number.isSafeInteger(sum) || Math.abs(sum) > MAX_SAFE_ECON_INT) return null;
    return sum;
}

export function normalizeQuestRewards(rawRewards) {
    const wallets = [];
    const items = [];
    if (!rawRewards || typeof rawRewards !== 'object') return { wallets, items };
    for (const w of Array.isArray(rawRewards.wallets) ? rawRewards.wallets : []) {
        if (!w || typeof w !== 'object') continue;
        const cur = normalizeCurrencyToken(w.currency || w.currencyLabel || w.currencyId);
        const amount = parseSafePositiveInt(w.amount);
        if (!cur.id || amount === null) continue;
        wallets.push({ currencyId: cur.id, currencyLabel: cur.label, amount });
    }
    if (rawRewards.currency && rawRewards.amount !== undefined) {
        const cur = normalizeCurrencyToken(rawRewards.currency);
        const amount = parseSafePositiveInt(rawRewards.amount);
        if (cur.id && amount !== null) wallets.push({ currencyId: cur.id, currencyLabel: cur.label, amount });
    }
    for (const it of Array.isArray(rawRewards.items) ? rawRewards.items : []) {
        if (!it || typeof it !== 'object') continue;
        const name = normalizeEntityToken(it.item || it.name);
        const itemKey = normalizeEntityKey(name);
        const count = parseSafePositiveInt(it.count ?? 1);
        const container = normalizeContainerToken(it.container || it.containerId);
        if (!itemKey || count === null) continue;
        items.push({
            itemKey,
            name,
            count,
            containerId: container.id,
            containerLabel: container.label,
        });
    }
    return { wallets, items };
}

export function normalizeQuestSnapshotMap(rawQuests) {
    const out = {};
    if (!rawQuests || typeof rawQuests !== 'object' || Array.isArray(rawQuests)) return out;
    for (const [k, q] of Object.entries(rawQuests)) {
        if (isDangerousToken(k) || !q || typeof q !== 'object' || Array.isArray(q)) continue;
        const id = normalizeEntityToken(q.id || k);
        if (!id || isDangerousToken(id)) continue;
        const steps = Array.isArray(q.steps)
            ? q.steps
                .filter(s => s && typeof s === 'object' && !isDangerousToken(s.id))
                .map((s, idx) => {
                    const req = parseSafePositiveInt(s.requiredCount) || 1;
                    const cur = parseSafeNonNegInt(s.currentCount) ?? 0;
                    return {
                        id: normalizeEntityToken(s.id || `step-${idx + 1}`),
                        label: normalizeEntityToken(s.label || s.name || `步骤 ${idx + 1}`),
                        requiredCount: req,
                        currentCount: cur,
                        itemKey: normalizeEntityKey(s.itemKey || s.itemName || ''),
                        itemName: normalizeEntityToken(s.itemName || '', ''),
                        containerId: normalizeEntityKey(s.containerId || DEFAULT_CONTAINER, DEFAULT_CONTAINER),
                        consumeOnSubmit: s.consumeOnSubmit === true,
                        completed: cur >= req,
                    };
                })
            : [];
        const rewards = normalizeQuestRewards(q.rewards);
        const status = QUEST_STATUSES.includes(q.status) ? q.status : 'accepted';
        out[id] = {
            id,
            title: normalizeEntityToken(q.title, id),
            actorId: String(q.actorId || DEFAULT_ACTOR),
            actorLabel: normalizeEntityToken(q.actorLabel, '主角'),
            status,
            steps,
            rewards,
            deadline: q.deadline && typeof q.deadline === 'object'
                ? {
                    clockId: normalizeEntityToken(q.deadline.clockId, ''),
                    expireAtTick: q.deadline.expireAtTick === null || q.deadline.expireAtTick === undefined
                        ? null
                        : parseSafeNonNegInt(q.deadline.expireAtTick),
                    storyDate: normalizeEntityToken(q.deadline.storyDate, ''),
                    description: normalizeEntityToken(q.deadline.description, ''),
                }
                : null,
            readyToSubmit: status === 'completable',
            claimable: status === 'submitted' && q.claimed !== true,
            claimed: status === 'claimed' || q.claimed === true,
            claimReceipt: q.claimReceipt && typeof q.claimReceipt === 'object' ? sanitizePlainObject(q.claimReceipt) : null,
            deliveries: Array.isArray(q.deliveries) ? q.deliveries.map(d => sanitizePlainObject(d)) : [],
            endReason: normalizeEntityToken(q.endReason, ''),
            locked: q.locked === true,
            lastSource: q.lastSource && typeof q.lastSource === 'object' ? sanitizePlainObject(q.lastSource) : null,
            updatedAt: String(q.updatedAt || ''),
        };
    }
    return out;
}

export function normalizeActorSnapshotMap(rawActors) {
    const out = {};
    if (!rawActors || typeof rawActors !== 'object' || Array.isArray(rawActors)) return out;
    for (const [k, a] of Object.entries(rawActors)) {
        if (isDangerousToken(k) || !a || typeof a !== 'object' || Array.isArray(a)) continue;
        const id = normalizeEntityToken(a.id || k);
        if (!id || isDangerousToken(id)) continue;
        const cleanIntMap = obj => {
            const res = {};
            if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return res;
            for (const [mk, mv] of Object.entries(obj)) {
                const key = normalizeEntityToken(mk, '');
                const num = parseSafeSignedInt(mv);
                if (key && !isDangerousToken(key) && num !== null) res[key] = num;
            }
            return res;
        };
        const equipped = {};
        if (a.equipped && typeof a.equipped === 'object' && !Array.isArray(a.equipped)) {
            for (const [slot, instId] of Object.entries(a.equipped)) {
                const sKey = normalizeEntityToken(slot, '');
                const iVal = normalizeEntityToken(instId, '');
                if (sKey && iVal && !isDangerousToken(sKey) && !isDangerousToken(iVal)) {
                    equipped[sKey] = iVal;
                }
            }
        }
        out[id] = {
            id,
            label: normalizeEntityToken(a.label, id === DEFAULT_ACTOR ? '主角' : id),
            baseAttributes: cleanIntMap(a.baseAttributes),
            derivedAttributes: cleanIntMap(a.derivedAttributes),
            constraints: {
                min: cleanIntMap(a.constraints?.min),
                max: cleanIntMap(a.constraints?.max),
            },
            equipped,
            equipWeight: parseSafeNonNegInt(a.equipWeight) ?? 0,
            resources: a.resources && typeof a.resources === 'object' && !Array.isArray(a.resources) ? sanitizePlainObject(a.resources) : {},
            skills: a.skills && typeof a.skills === 'object' && !Array.isArray(a.skills) ? sanitizePlainObject(a.skills) : {},
            statuses: a.statuses && typeof a.statuses === 'object' && !Array.isArray(a.statuses) ? sanitizePlainObject(a.statuses) : {},
            lastSource: a.lastSource && typeof a.lastSource === 'object' ? sanitizePlainObject(a.lastSource) : null,
            updatedAt: String(a.updatedAt || ''),
        };
    }
    return out;
}

export function normalizeClockSnapshotMap(rawClocks) {
    const out = {};
    if (!rawClocks || typeof rawClocks !== 'object' || Array.isArray(rawClocks)) return out;
    for (const [k, c] of Object.entries(rawClocks)) {
        if (isDangerousToken(k) || !c || typeof c !== 'object' || Array.isArray(c)) continue;
        const id = normalizeEntityToken(c.id || k);
        if (!id || isDangerousToken(id)) continue;
        out[id] = {
            id,
            label: normalizeEntityToken(c.label, id),
            unit: normalizeEntityToken(c.unit, '回合'),
            tick: parseSafeNonNegInt(c.tick) ?? 0,
            lastSource: c.lastSource && typeof c.lastSource === 'object' ? sanitizePlainObject(c.lastSource) : null,
            updatedAt: String(c.updatedAt || ''),
        };
    }
    return out;
}

export function createEmptySnapshot() {
    return {
        wallets: {},
        stacks: {},
        instances: {},
        loans: {},
        quests: {},
        actors: {},
        clocks: {},
        templates: {},
        customEntities: {},
        locks: {},
        unknownPreserved: {},
    };
}

export function createEmptyEconomyLedger(chatScope = '') {
    return {
        schemaVersion: ECONOMY_SCHEMA_VERSION,
        revision: 0,
        nextSequence: 1,
        chatScope: String(chatScope || ''),
        baseline: {
            floor: 0,
            revision: 0,
            inheritedFromSnapshot: false,
            inheritedTailMaxFloor: -1,
            baselineSourceId: '',
            snapshot: createEmptySnapshot(),
        },
        bindings: {},
        events: [],
        decisions: [],
        pending: [],
        auditLog: [],
        settings: {
            autoSettleInline: true,
            autoExtractProse: false,
        },
    };
}

export function makeOperationIdempotencyKey({ chatScope = '', messageId = '', swipeKey = '0', revision = '', operation = '' } = {}) {
    const scopePart = String(chatScope || '').trim();
    const msgPart = String(messageId || '').trim();
    const swipePart = String(swipeKey ?? '0').trim() || '0';
    const revPart = String(revision || '').trim();
    const opPart = String(operation || '').trim();
    return `${scopePart}|${msgPart}|${swipePart}|${revPart}|${opPart}`;
}

export function makeOperationSlotKey({ chatScope = '', messageId = '', swipeKey = '0', operation = '' } = {}) {
    const scopePart = String(chatScope || '').trim();
    const msgPart = String(messageId || '').trim();
    const swipePart = String(swipeKey ?? '0').trim() || '0';
    const opPart = String(operation || '').trim();
    return `${scopePart}|${msgPart}|${swipePart}|${opPart}`;
}

function normalizeSnapshot(raw) {
    const base = createEmptySnapshot();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
    if (raw.wallets && typeof raw.wallets === 'object') {
        for (const [k, v] of Object.entries(raw.wallets)) {
            if (DANGEROUS_KEYS.has(k) || !v || typeof v !== 'object') continue;
            const amount = v.amount === null ? null : parseSafeNonNegInt(v.amount);
            base.wallets[k] = {
                fieldKey: String(v.fieldKey || k),
                holderId: String(v.holderId || DEFAULT_ACTOR),
                holderLabel: normalizeEntityToken(v.holderLabel, v.holderId || '主角'),
                currencyId: String(v.currencyId || 'gold'),
                currencyLabel: normalizeEntityToken(v.currencyLabel, '金币'),
                unit: normalizeEntityToken(v.unit, ''),
                scale: parseSafePositiveInt(v.scale) || 1,
                amount,
                authority: ALLOWED_AUTHORITIES.includes(v.authority) ? v.authority : 'story',
                lastSource: v.lastSource && typeof v.lastSource === 'object' ? sanitizePlainObject(v.lastSource) : null,
                updatedAt: String(v.updatedAt || ''),
            };
        }
    }
    if (raw.stacks && typeof raw.stacks === 'object') {
        for (const [k, v] of Object.entries(raw.stacks)) {
            if (DANGEROUS_KEYS.has(k) || !v || typeof v !== 'object') continue;
            const count = v.count === null ? null : parseSafeNonNegInt(v.count);
            base.stacks[k] = {
                fieldKey: String(v.fieldKey || k),
                holderId: String(v.holderId || DEFAULT_ACTOR),
                holderLabel: normalizeEntityToken(v.holderLabel, v.holderId || '主角'),
                containerId: String(v.containerId || DEFAULT_CONTAINER),
                containerLabel: normalizeEntityToken(v.containerLabel, '背包'),
                itemKey: String(v.itemKey || ''),
                name: normalizeEntityToken(v.name, ''),
                unit: normalizeEntityToken(v.unit, ''),
                count,
                authority: ALLOWED_AUTHORITIES.includes(v.authority) ? v.authority : 'story',
                lastSource: v.lastSource && typeof v.lastSource === 'object' ? sanitizePlainObject(v.lastSource) : null,
                updatedAt: String(v.updatedAt || ''),
            };
        }
    }
    if (raw.instances && typeof raw.instances === 'object') {
        for (const [k, v] of Object.entries(raw.instances)) {
            if (DANGEROUS_KEYS.has(k) || !v || typeof v !== 'object') continue;
            const id = normalizeEntityToken(v.id || k);
            if (!id) continue;
            const modifiers = {};
            if (v.modifiers && typeof v.modifiers === 'object' && !Array.isArray(v.modifiers)) {
                for (const [mk, mv] of Object.entries(v.modifiers)) {
                    const mKey = normalizeEntityToken(mk, '');
                    const mVal = parseSafeSignedInt(mv);
                    if (mKey && !isDangerousToken(mKey) && mVal !== null) modifiers[mKey] = mVal;
                }
            }
            base.instances[id] = {
                id,
                fieldKey: makeInstanceFieldKey(id),
                name: normalizeEntityToken(v.name, id),
                ownerId: String(v.ownerId || DEFAULT_ACTOR),
                ownerLabel: normalizeEntityToken(v.ownerLabel, v.ownerId || '主角'),
                holderId: String(v.holderId || v.ownerId || DEFAULT_ACTOR),
                holderLabel: normalizeEntityToken(v.holderLabel, v.holderId || v.ownerLabel || '主角'),
                containerId: String(v.containerId || DEFAULT_CONTAINER),
                containerLabel: normalizeEntityToken(v.containerLabel, '背包'),
                status: ['available', 'damaged', 'destroyed'].includes(v.status) ? v.status : 'available',
                equipSlot: normalizeEntityToken(v.equipSlot, ''),
                weight: parseSafeNonNegInt(v.weight) ?? 0,
                modifiers,
                equippedBy: normalizeEntityToken(v.equippedBy, ''),
                equippedSlot: normalizeEntityToken(v.equippedSlot, ''),
                loan: v.loan && typeof v.loan === 'object' && v.loan.id
                    ? {
                        id: normalizeEntityToken(v.loan.id),
                        fromId: String(v.loan.fromId || ''),
                        fromLabel: normalizeEntityToken(v.loan.fromLabel, v.loan.fromId || ''),
                        toId: String(v.loan.toId || ''),
                        toLabel: normalizeEntityToken(v.loan.toLabel, v.loan.toId || ''),
                        floor: Number.isInteger(v.loan.floor) ? v.loan.floor : null,
                        eventId: String(v.loan.eventId || ''),
                    }
                    : null,
                lastSource: v.lastSource && typeof v.lastSource === 'object' ? sanitizePlainObject(v.lastSource) : null,
                updatedAt: String(v.updatedAt || ''),
            };
        }
    }
    if (raw.loans && typeof raw.loans === 'object') {
        for (const [k, v] of Object.entries(raw.loans)) {
            if (DANGEROUS_KEYS.has(k) || !v || typeof v !== 'object') continue;
            base.loans[k] = sanitizePlainObject(v);
        }
    }
    base.quests = normalizeQuestSnapshotMap(raw.quests);
    base.actors = normalizeActorSnapshotMap(raw.actors);
    base.clocks = normalizeClockSnapshotMap(raw.clocks);
    if (raw.templates && typeof raw.templates === 'object' && !Array.isArray(raw.templates)) {
        for (const [k, v] of Object.entries(raw.templates)) {
            if (!isDangerousToken(k) && v && typeof v === 'object' && !Array.isArray(v)) {
                base.templates[k] = sanitizePlainObject(v);
            }
        }
    }
    if (raw.customEntities && typeof raw.customEntities === 'object' && !Array.isArray(raw.customEntities)) {
        for (const [k, v] of Object.entries(raw.customEntities)) {
            if (!isDangerousToken(k) && v && typeof v === 'object' && !Array.isArray(v)) {
                base.customEntities[k] = sanitizePlainObject(v);
            }
        }
    }
    if (raw.locks && typeof raw.locks === 'object' && !Array.isArray(raw.locks)) {
        for (const [k, v] of Object.entries(raw.locks)) {
            if (!isDangerousToken(k) && v && typeof v === 'object' && !Array.isArray(v)) {
                base.locks[k] = {
                    fieldKey: String(v.fieldKey || k),
                    locked: v.locked === true,
                    reason: normalizeEntityToken(v.reason, ''),
                    lockedBy: normalizeEntityToken(v.lockedBy, '主角'),
                    lastSource: v.lastSource && typeof v.lastSource === 'object' ? sanitizePlainObject(v.lastSource) : null,
                    updatedAt: String(v.updatedAt || ''),
                };
            }
        }
    }
    if (raw.unknownPreserved && typeof raw.unknownPreserved === 'object' && !Array.isArray(raw.unknownPreserved)) {
        base.unknownPreserved = sanitizePlainObject(raw.unknownPreserved);
    }
    const knownSnapshotKeys = new Set([
        'wallets', 'stacks', 'instances', 'loans', 'quests', 'actors', 'clocks',
        'templates', 'customEntities', 'locks', 'unknownPreserved',
    ]);
    for (const [k, v] of Object.entries(raw)) {
        if (!knownSnapshotKeys.has(k) && !isDangerousToken(k)) {
            base.unknownPreserved[k] = sanitizePlainObject(v);
        }
    }
    return base;
}

export function normalizeEconomyLedger(raw, { chatScope = '' } = {}) {
    const base = createEmptyEconomyLedger(chatScope);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
    base.schemaVersion = ECONOMY_SCHEMA_VERSION;
    base.revision = parseSafeNonNegInt(raw.revision) ?? 0;
    base.chatScope = String(raw.chatScope || chatScope || '');

    if (raw.baseline && typeof raw.baseline === 'object') {
        const rawTailMax = raw.baseline.inheritedTailMaxFloor;
        const tailMax = Number.isInteger(rawTailMax) && rawTailMax >= -1 ? rawTailMax : -1;
        base.baseline = {
            floor: parseSafeNonNegInt(raw.baseline.floor) ?? 0,
            revision: parseSafeNonNegInt(raw.baseline.revision) ?? 0,
            inheritedFromSnapshot: raw.baseline.inheritedFromSnapshot === true,
            inheritedTailMaxFloor: tailMax,
            baselineSourceId: String(raw.baseline.baselineSourceId || ''),
            snapshot: normalizeSnapshot(raw.baseline.snapshot),
        };
    }

    if (raw.bindings && typeof raw.bindings === 'object' && !Array.isArray(raw.bindings)) {
        for (const [fieldKey, b] of Object.entries(raw.bindings)) {
            if (DANGEROUS_KEYS.has(fieldKey) || !b || typeof b !== 'object') continue;
            const authority = ALLOWED_AUTHORITIES.includes(b.authority) ? b.authority : 'story';
            const lastConfirmedValue = b.lastConfirmedValue === null || b.lastConfirmedValue === undefined
                ? null
                : parseSafeNonNegInt(b.lastConfirmedValue);
            base.bindings[fieldKey] = {
                fieldKey: String(b.fieldKey || fieldKey),
                kind: ['wallet', 'stack', 'instance'].includes(b.kind) ? b.kind : (fieldKey.startsWith('wallet:') ? 'wallet' : fieldKey.startsWith('instance:') ? 'instance' : 'stack'),
                authority,
                mvuPath: String(b.mvuPath || '').trim(),
                holderId: String(b.holderId || DEFAULT_ACTOR),
                holderLabel: normalizeEntityToken(b.holderLabel, ''),
                containerId: String(b.containerId || DEFAULT_CONTAINER),
                containerLabel: normalizeEntityToken(b.containerLabel, '背包'),
                itemKey: String(b.itemKey || ''),
                name: normalizeEntityToken(b.name, ''),
                currencyId: String(b.currencyId || ''),
                currencyLabel: normalizeEntityToken(b.currencyLabel, ''),
                lastConfirmedValue,
                lastConfirmedAt: String(b.lastConfirmedAt || ''),
                lastConfirmedSource: b.lastConfirmedSource && typeof b.lastConfirmedSource === 'object'
                    ? sanitizePlainObject(b.lastConfirmedSource)
                    : null,
                status: ['active', 'disconnected_pending_sync', 'rebound'].includes(b.status) ? b.status : 'active',
                alignedBaselineRevision: parseSafeNonNegInt(b.alignedBaselineRevision) ?? 0,
            };
        }
    }

    if (Array.isArray(raw.events)) {
        let maxSeq = 0;
        for (const ev of raw.events) {
            if (!ev || typeof ev !== 'object' || hasDangerousKeys(ev)) continue;
            const seq = parseSafePositiveInt(ev.sequence);
            if (!seq || !ALLOWED_ACTIONS.includes(ev.action)) continue;
            maxSeq = Math.max(maxSeq, seq);
            base.events.push({
                id: String(ev.id || `eco-${seq}`),
                sequence: seq,
                opKey: String(ev.opKey || ''),
                slotKey: String(ev.slotKey || ''),
                scope: {
                    chat: String(ev.scope?.chat || base.chatScope || ''),
                    branch: String(ev.scope?.branch || 'main'),
                },
                source: {
                    floor: Number.isInteger(ev.source?.floor) ? ev.source.floor : -1,
                    messageId: String(ev.source?.messageId || ''),
                    swipeKey: String(ev.source?.swipeKey ?? '0'),
                    revision: String(ev.source?.revision || ''),
                    operation: String(ev.source?.operation || ''),
                    ...(ev.source?.spanHash ? { spanHash: String(ev.source.spanHash) } : {}),
                    ...(ev.source?.excerpt ? { excerpt: String(ev.source.excerpt).slice(0, 200) } : {}),
                },
                origin: String(ev.origin || 'story'),
                actor: String(ev.actor || DEFAULT_ACTOR),
                actorLabel: normalizeEntityToken(ev.actorLabel, ev.actor || '主角'),
                action: ev.action,
                args: sanitizePlainObject(ev.args || {}),
                authority: ALLOWED_AUTHORITIES.includes(ev.authority) ? ev.authority : 'story',
                status: ['confirmed', 'retracted', 'superseded'].includes(ev.status) ? ev.status : 'confirmed',
                narrativeContext: ALLOWED_NARRATIVE_CONTEXTS.includes(ev.narrativeContext) ? ev.narrativeContext : 'current',
                recordedAt: String(ev.recordedAt || ''),
            });
        }
        base.nextSequence = Math.max(parseSafePositiveInt(raw.nextSequence) || 1, maxSeq + 1);
    }

    if (Array.isArray(raw.decisions)) {
        for (const d of raw.decisions) {
            if (!d || typeof d !== 'object' || hasDangerousKeys(d)) continue;
            const seq = parseSafePositiveInt(d.sequence);
            if (!seq) continue;
            base.decisions.push({
                sequence: seq,
                floor: Number.isInteger(d.floor) ? d.floor : -1,
                eventId: String(d.eventId || ''),
                action: ['retract', 'supersede', 'approve', 'reject'].includes(d.action) ? d.action : 'retract',
                reason: String(d.reason || '').slice(0, 240),
                recordedAt: String(d.recordedAt || ''),
            });
            base.nextSequence = Math.max(base.nextSequence, seq + 1);
        }
    }

    if (Array.isArray(raw.pending)) {
        base.pending = raw.pending
            .filter(p => p && typeof p === 'object' && !hasDangerousKeys(p) && p.id)
            .slice(-120)
            .map(p => ({
                id: String(p.id),
                code: String(p.code || 'PENDING_VERIFICATION'),
                reason: String(p.reason || '').slice(0, 300),
                suggestion: String(p.suggestion || '').slice(0, 240),
                status: ['pending', 'ignored', 'resolved'].includes(p.status) ? p.status : 'pending',
                narrativeContext: ALLOWED_NARRATIVE_CONTEXTS.includes(p.narrativeContext) ? p.narrativeContext : 'current',
                action: String(p.action || ''),
                args: sanitizePlainObject(p.args || {}),
                source: sanitizePlainObject(p.source || {}),
                createdAt: String(p.createdAt || ''),
                resolvedAt: String(p.resolvedAt || ''),
            }));
    }

    if (Array.isArray(raw.auditLog)) {
        base.auditLog = raw.auditLog
            .filter(a => a && typeof a === 'object' && !hasDangerousKeys(a))
            .slice(-80)
            .map(a => sanitizePlainObject(a));
    }

    if (raw.settings && typeof raw.settings === 'object') {
        base.settings = {
            autoSettleInline: raw.settings.autoSettleInline !== false,
            autoExtractProse: raw.settings.autoExtractProse === true,
        };
    }

    return base;
}

export function hasActiveEconomyState(ledger) {
    if (!ledger || typeof ledger !== 'object') return false;
    const snap = ledger.baseline?.snapshot;
    const hasBaseline = Boolean(
        snap && (
            Object.keys(snap.wallets || {}).length
            || Object.keys(snap.stacks || {}).length
            || Object.keys(snap.instances || {}).length
            || Object.keys(snap.quests || {}).length
            || Object.keys(snap.actors || {}).length
            || Object.keys(snap.clocks || {}).length
            || Object.keys(snap.templates || {}).length
            || Object.keys(snap.customEntities || {}).length
            || Object.keys(snap.locks || {}).length
        ),
    );
    const hasBindings = Object.keys(ledger.bindings || {}).length > 0;
    const hasEvents = Array.isArray(ledger.events) && ledger.events.length > 0;
    const hasPending = Array.isArray(ledger.pending) && ledger.pending.some(p => p?.status === 'pending');
    return hasBaseline || hasBindings || hasEvents || hasPending;
}

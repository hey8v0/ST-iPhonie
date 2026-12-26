/**
 * Phase D — Pure Deterministic Economy & Inventory Settlement Engine.
 *
 * Guarantees:
 * - Strict allowlisted actions (zero script execution, zero arbitrary queries).
 * - Safe integer money/quantity arithmetic (no float drift, no overflow, no negative inventory).
 * - Exact separation of `0` (confirmed empty) vs `null` (unknown — never guessed).
 * - Atomic compound transactions (purchase/sell validate AND mutate both wallet and inventory on a clone).
 * - Per-operation idempotency keyed by local `(chatScope, messageId, swipeKey, revision, operationId)` — never by prose text!
 * - Per-field primary authority (`mvu` vs `story` vs `manual`): MVU-bound fields never double-deduct from prose,
 *   never mutate external MVU state, retain lastConfirmedValue + disconnected_pending_sync when MVU drops,
 *   and require explicit baseline alignment when switching authority source.
 * - Branch/swipe/rollback/truncation-safe deterministic replay from common prefix or inherited snapshot baseline.
 */

import {
    ALLOWED_ACTIONS,
    ALLOWED_AUTHORITIES,
    ALLOWED_NARRATIVE_CONTEXTS,
    CUSTOM_TEMPLATE_ACTIONS,
    DEFAULT_ACTOR,
    DEFAULT_CONTAINER,
    EQUIPMENT_ACTIONS,
    QUEST_ACTIONS,
    SKILL_CLOCK_ACTIONS,
    hasDangerousKeys,
    hasOwn,
    isDangerousToken,
    makeInstanceFieldKey,
    makeOperationIdempotencyKey,
    makeOperationSlotKey,
    makeStackFieldKey,
    makeWalletFieldKey,
    normalizeActorToken,
    normalizeContainerToken,
    normalizeCurrencyToken,
    normalizeEconomyLedger,
    normalizeEntityKey,
    normalizeEntityToken,
    parseSafeNonNegInt,
    parseSafePositiveInt,
    parseSafeSignedInt,
    safeAddInt,
    safeMultiplyInt,
    sanitizePlainObject,
} from './schema.js';
import {
    applyQuestEventToProjection,
    describeQuestChange,
    validateQuestActionInput,
} from './quests.js';
import {
    applyEquipmentEventToProjection,
    describeEquipmentChange,
    recomputeActorDerivedAttributes,
    validateEquipmentActionInput,
} from './equipment.js';
import {
    applySkillClockEventToProjection,
    describeSkillClockChange,
    validateSkillClockActionInput,
} from './skills-clock.js';
import {
    applyCustomTemplateEventToProjection,
    describeCustomTemplateChange,
    validateCustomTemplateActionInput,
} from './custom-templates.js';
import { getHash, stripPostReplyTags } from '../shared/text.js';
import { normalizeVariantKey } from '../memory/source-validity.js';

function clone(value) {
    return typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));
}

function makePendingId(code, source, seq) {
    const base = `${code}|${source?.floor ?? ''}|${source?.messageId || ''}|${source?.swipeKey ?? ''}|${source?.operation || ''}|${seq}`;
    return `ep-${getHash(base)}`;
}

/**
 * Resolves a numeric leaf value from a raw MVU stat_data tree without mutating the source tree.
 * Supports dot-paths (e.g. `背包.药水`, `主角.金钱`), `[value, note]` tuples, and `{ value|count|数量 }` leaves.
 */
export function readMvuPathValue(statData, mvuPath = '', fallbackHint = null) {
    if (!statData || typeof statData !== 'object') return { found: false, value: null };
    const extractNumeric = raw => {
        if (raw === null || raw === undefined) return { found: false, value: null };
        if (Array.isArray(raw) && raw.length >= 1) {
            return extractNumeric(raw[0]);
        }
        if (typeof raw === 'number') {
            if (!Number.isFinite(raw) || raw < 0) return { found: false, value: null, invalid: true };
            return Number.isSafeInteger(raw)
                ? { found: true, value: raw }
                : { found: false, value: null, invalid: true };
        }
        if (typeof raw === 'string') {
            const trimmed = raw.trim();
            if (/^\d+$/.test(trimmed)) {
                const n = parseSafeNonNegInt(trimmed);
                if (n !== null) return { found: true, value: n };
            }
            const m = trimmed.match(/^(\d+)\s*(?:瓶|个|件|枚|块|金|金币|银币|铜币|元)?$/);
            if (m) {
                const n = parseSafeNonNegInt(m[1]);
                if (n !== null) return { found: true, value: n };
            }
            return { found: false, value: null };
        }
        if (typeof raw === 'object') {
            for (const k of ['count', '数量', 'value', 'val', 'current', 'now', 'amount', 'qty', 'num']) {
                if (Object.prototype.hasOwnProperty.call(raw, k)) {
                    return extractNumeric(raw[k]);
                }
            }
        }
        return { found: false, value: null };
    };

    const pathStr = String(mvuPath || '').trim();
    if (pathStr) {
        const segments = pathStr.split('.').map(s => s.trim()).filter(Boolean);
        let cursor = statData;
        let ok = segments.length > 0;
        for (const seg of segments) {
            if (!cursor || typeof cursor !== 'object' || !Object.prototype.hasOwnProperty.call(cursor, seg)) {
                ok = false;
                break;
            }
            cursor = cursor[seg];
        }
        if (ok) {
            const res = extractNumeric(cursor);
            if (res.found) return res;
        }
    }

    // Optional fallback match inside raw statData item/currency containers (preserving confirmed 0!)
    // and parsed MVU items when explicit dot-path is absent.
    if (fallbackHint && typeof fallbackHint === 'object') {
        const targetItemKey = normalizeEntityKey(fallbackHint.name || fallbackHint.itemKey);
        const searchObj = (obj, depth = 0) => {
            if (!obj || typeof obj !== 'object' || Array.isArray(obj) || depth > 3) return null;
            for (const [k, v] of Object.entries(obj)) {
                if (normalizeEntityKey(k) === targetItemKey) {
                    const r = extractNumeric(v);
                    if (r.found) return r;
                }
                if (v && typeof v === 'object' && !Array.isArray(v)) {
                    const nested = searchObj(v, depth + 1);
                    if (nested?.found) return nested;
                }
            }
            return null;
        };
        if (targetItemKey) {
            const directHit = searchObj(statData, 0);
            if (directHit?.found) return directHit;
        }
        if (Array.isArray(fallbackHint.parsedItems)) {
            const targetHolderKey = normalizeEntityKey(fallbackHint.holderId, DEFAULT_ACTOR);
            const matched = fallbackHint.parsedItems.find(it => {
                if (!it) return false;
                const ik = normalizeEntityKey(it.name);
                if (ik !== targetItemKey) return false;
                const okOwner = !it.owner || normalizeEntityKey(it.owner, DEFAULT_ACTOR) === targetHolderKey
                    || (targetHolderKey === DEFAULT_ACTOR && ['me', '主角', '玩家', '我'].includes(normalizeEntityKey(it.owner)));
                return okOwner;
            });
            if (matched && parseSafeNonNegInt(matched.count) !== null) {
                return { found: true, value: parseSafeNonNegInt(matched.count) };
            }
        }
    }
    return { found: false, value: null };
}

/**
 * Builds a live floor identity map from `chat` and `chronicle.sources` so replay can verify
 * whether each floor-bound event still belongs to the active branch/swipe/revision.
 */
export function buildLiveFloorSnapshotMap(chat = [], chronicleSources = null) {
    const map = new Map();
    const list = Array.isArray(chat) ? chat : [];
    const srcs = Array.isArray(chronicleSources) ? chronicleSources : [];
    for (let i = 0; i < list.length; i += 1) {
        const msg = list[i];
        if (!msg) continue;
        const swipeKey = normalizeVariantKey(msg);
        const stripped = stripPostReplyTags(String(msg.mes || '')).trim();
        const rawRevision = getHash(`${String(msg.mes || '')}|${swipeKey}|${!!msg.is_user}`);
        const cleanRevision = getHash(`${stripped}|${swipeKey}|${!!msg.is_user}`);
        const chr = srcs[i]?.floor === i ? srcs[i] : srcs.find(s => s?.floor === i);
        map.set(i, {
            floor: i,
            messageId: String(chr?.id || msg.id || `floor:${i}`),
            swipeKey,
            rawRevision,
            cleanRevision,
            chronicleRevision: String(chr?.revision || ''),
            chronicleMemoryRevision: String(chr?.memoryRevision || ''),
            isUser: Boolean(msg.is_user),
            isSystem: Boolean(msg.is_system),
        });
    }
    return map;
}

export function isEventSourceActiveInLiveChat(event, liveFloorMap, { asOfFloor = Infinity, validFloorsSet = null } = {}) {
    const floor = Number(event?.source?.floor);
    if (!Number.isInteger(floor) || floor < 0) {
        // Manual / floorless events (e.g. opening setup at floor -1 or baseline rebind) stay active unless asOfFloor < 0.
        return asOfFloor >= 0;
    }
    if (floor > asOfFloor) return false;
    if (validFloorsSet instanceof Set && !validFloorsSet.has(floor)) return false;
    if (!liveFloorMap || !(liveFloorMap instanceof Map) || liveFloorMap.size === 0) return true;
    const live = liveFloorMap.get(floor);
    if (!live) return false;
    // Manual opening/rebind calibrations anchored to a floor do not depend on assistant prose hash/swipe,
    // only on that floor still existing within the active branch (floor <= asOfFloor && live exists).
    if (event.origin === 'rebind_baseline' || event.source?.messageId === 'rebind') return true;
    const evSwipe = String(event.source?.swipeKey ?? '');
    if (evSwipe && live.swipeKey && evSwipe !== live.swipeKey) return false;
    const evRev = String(event.source?.revision || '');
    if (evRev) {
        if (event.origin === 'inline_proposal') {
            // Inline structured settlement blocks MUST match rawRevision (including <economyEvents>/<storySettlement>)
            // so editing only the structured tag cleanly invalidates the superseded revision (P0-1).
            if (evRev !== live.rawRevision) return false;
        } else {
            const revMatches = evRev === live.rawRevision
                || evRev === live.cleanRevision
                || (live.chronicleRevision && evRev === live.chronicleRevision)
                || (live.chronicleMemoryRevision && evRev === live.chronicleMemoryRevision);
            if (!revMatches) return false;
        }
    }
    return true;
}

export function validateEconomyActionInput(input, { userName = '' } = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        return { ok: false, status: 'pending', code: 'MALFORMED_PAYLOAD', reason: '结算事件不是合法对象', suggestion: '检查结构化事件格式后重试。' };
    }
    if (hasDangerousKeys(input)) {
        return { ok: false, status: 'rejected', code: 'UNSAFE_PAYLOAD', reason: '拒绝包含危险原型键的事件对象', suggestion: '移除非法字段后重试。' };
    }
    const narrativeContext = ALLOWED_NARRATIVE_CONTEXTS.includes(input.narrativeContext)
        ? input.narrativeContext
        : 'current';
    if (narrativeContext !== 'current') {
        const labels = {
            dream: '梦境/幻觉内容',
            hypothetical: '假设/意向/愿望',
            quote: '报价/询问价格（未成交）',
            cancelled: '已取消/放弃的动作',
            question: '玩家提问（未发生结算）',
            flashback: '回忆/闪回片段',
            ooc: '场外讨论（OOC，不推进时钟也不结算）',
        };
        return {
            ok: false,
            status: 'ignored',
            code: 'NON_FACTUAL_CONTEXT',
            narrativeContext,
            reason: `该输入属于${labels[narrativeContext] || narrativeContext}，不会自动结算资产或库存`,
            suggestion: '仅在正文确认实际成交或消耗后再结算。',
        };
    }

    const action = String(input.action || '').trim();
    if (!ALLOWED_ACTIONS.includes(action)) {
        return {
            ok: false,
            status: 'rejected',
            code: 'UNSUPPORTED_ACTION',
            reason: `不支持的结算动作：${action || '(空)'}（仅允许已声明的白名单动作）`,
            suggestion: '请使用支持的资产/物品动作类型。',
        };
    }

    const rawArgs = input.args && typeof input.args === 'object' && !Array.isArray(input.args)
        ? sanitizePlainObject(input.args)
        : {};
    const identifierCandidates = [
        input.actor,
        rawArgs.actor,
        rawArgs.holder,
        rawArgs.holderId,
        rawArgs.owner,
        rawArgs.ownerId,
        rawArgs.from,
        rawArgs.to,
        rawArgs.container,
        rawArgs.fromContainer,
        rawArgs.toContainer,
        rawArgs.currency,
        rawArgs.currencyId,
        rawArgs.item,
        rawArgs.name,
        rawArgs.instanceId,
        rawArgs.loanId,
        rawArgs.fieldKey,
        rawArgs.mvuPath,
        rawArgs.questId,
        rawArgs.stepId,
        rawArgs.id,
        rawArgs.clockId,
        rawArgs.slot,
        rawArgs.equipSlot,
        rawArgs.skillId,
        rawArgs.statusId,
        rawArgs.resourceId,
        rawArgs.templateId,
        rawArgs.entityId,
        rawArgs.fieldId,
    ];
    if (identifierCandidates.some(val => isDangerousToken(val))) {
        return {
            ok: false,
            status: 'rejected',
            code: 'UNSAFE_PAYLOAD',
            reason: '拒绝将危险原型键（__proto__/prototype/constructor）作为字段或对象标识值',
            suggestion: '请更换普通标识名称后重试。',
        };
    }
    if (QUEST_ACTIONS.includes(action)) {
        return validateQuestActionInput(action, input, rawArgs, { userName });
    }
    if (EQUIPMENT_ACTIONS.includes(action)) {
        return validateEquipmentActionInput(action, input, rawArgs, { userName });
    }
    if (SKILL_CLOCK_ACTIONS.includes(action)) {
        return validateSkillClockActionInput(action, input, rawArgs, { userName });
    }
    if (CUSTOM_TEMPLATE_ACTIONS.includes(action)) {
        return validateCustomTemplateActionInput(action, input, rawArgs, { userName });
    }
    const actorInfo = normalizeActorToken(input.actor ?? rawArgs.actor ?? rawArgs.holder ?? DEFAULT_ACTOR, userName);

    if (action === 'wallet_init' || action === 'wallet_set') {
        const holder = normalizeActorToken(rawArgs.holder ?? actorInfo.label, userName);
        const cur = normalizeCurrencyToken(rawArgs.currency);
        const amount = parseSafeNonNegInt(rawArgs.amount);
        if (!cur.id) return { ok: false, status: 'pending', code: 'INVALID_ARGS', reason: '缺少有效货币名称', suggestion: '请指定货币类型（如金币）与安全整数金额。' };
        if (amount === null) return { ok: false, status: 'pending', code: 'INVALID_AMOUNT', reason: '金额必须是合法非负安全整数', suggestion: '请输入非负整数金额。' };
        return {
            ok: true,
            action,
            actor: holder.id,
            actorLabel: holder.label,
            args: {
                holderId: holder.id,
                holderLabel: holder.label,
                currencyId: cur.id,
                currencyLabel: cur.label,
                amount,
                unit: normalizeEntityToken(rawArgs.unit, cur.label),
                scale: parseSafePositiveInt(rawArgs.scale) || 1,
            },
            targetFieldKeys: [makeWalletFieldKey(holder.id, cur.id)],
        };
    }

    if (action === 'wallet_adjust') {
        const holder = normalizeActorToken(rawArgs.holder ?? actorInfo.label, userName);
        const cur = normalizeCurrencyToken(rawArgs.currency);
        const delta = parseSafeSignedInt(rawArgs.delta);
        if (!cur.id) return { ok: false, status: 'pending', code: 'INVALID_ARGS', reason: '缺少有效货币名称', suggestion: '请指定货币类型。' };
        if (delta === null || delta === 0) return { ok: false, status: 'pending', code: 'INVALID_AMOUNT', reason: '金额变动必须为非零安全整数', suggestion: '请填写有效的整数增减值。' };
        return {
            ok: true,
            action,
            actor: holder.id,
            actorLabel: holder.label,
            args: {
                holderId: holder.id,
                holderLabel: holder.label,
                currencyId: cur.id,
                currencyLabel: cur.label,
                delta,
                reason: normalizeEntityToken(rawArgs.reason, ''),
            },
            targetFieldKeys: [makeWalletFieldKey(holder.id, cur.id)],
        };
    }

    if (action === 'item_init' || action === 'item_set') {
        const holder = normalizeActorToken(rawArgs.holder ?? actorInfo.label, userName);
        const container = normalizeContainerToken(rawArgs.container);
        const name = normalizeEntityToken(rawArgs.item ?? rawArgs.name);
        const itemKey = normalizeEntityKey(name);
        if (!itemKey) return { ok: false, status: 'pending', code: 'INVALID_ARGS', reason: '缺少有效物品名称', suggestion: '请指定物品名称。' };
        const kind = rawArgs.kind === 'instance' || rawArgs.instanceId ? 'instance' : 'stack';
        if (kind === 'instance') {
            const instanceId = normalizeEntityToken(rawArgs.instanceId || `${itemKey}-${holder.id}`);
            const owner = normalizeActorToken(rawArgs.owner ?? holder.label, userName);
            const equipSlot = normalizeEntityToken(rawArgs.equipSlot ?? rawArgs.slot ?? '', '');
            const weight = rawArgs.weight !== undefined && rawArgs.weight !== null ? parseSafeNonNegInt(rawArgs.weight) : 0;
            if (weight === null) {
                return { ok: false, status: 'pending', code: 'INVALID_AMOUNT', reason: '装备负重必须为非负安全整数', suggestion: '' };
            }
            const modifiers = {};
            if (rawArgs.modifiers !== undefined && rawArgs.modifiers !== null) {
                if (typeof rawArgs.modifiers !== 'object' || Array.isArray(rawArgs.modifiers) || hasDangerousKeys(rawArgs.modifiers)) {
                    return { ok: false, status: 'rejected', code: 'UNSAFE_PAYLOAD', reason: '装备属性修正（modifiers）格式非法', suggestion: '' };
                }
                for (const [mk, mv] of Object.entries(rawArgs.modifiers)) {
                    const key = normalizeEntityToken(mk, '');
                    const val = parseSafeSignedInt(mv);
                    if (!key || isDangerousToken(key) || val === null) {
                        return { ok: false, status: 'pending', code: 'INVALID_AMOUNT', reason: `装备属性修正 ${mk} 必须为安全整数`, suggestion: '' };
                    }
                    modifiers[key] = val;
                }
            }
            return {
                ok: true,
                action,
                actor: holder.id,
                actorLabel: holder.label,
                args: {
                    kind: 'instance',
                    instanceId,
                    name,
                    itemKey,
                    ownerId: owner.id,
                    ownerLabel: owner.label,
                    holderId: holder.id,
                    holderLabel: holder.label,
                    containerId: container.id,
                    containerLabel: container.label,
                    equipSlot,
                    weight,
                    modifiers,
                },
                targetFieldKeys: [makeInstanceFieldKey(instanceId)],
            };
        }
        const count = parseSafeNonNegInt(rawArgs.count);
        if (count === null) return { ok: false, status: 'pending', code: 'INVALID_QUANTITY', reason: '物品初始数量必须是合法非负整数', suggestion: '请填写 0 或正整数。' };
        return {
            ok: true,
            action,
            actor: holder.id,
            actorLabel: holder.label,
            args: {
                kind: 'stack',
                holderId: holder.id,
                holderLabel: holder.label,
                containerId: container.id,
                containerLabel: container.label,
                itemKey,
                name,
                count,
                unit: normalizeEntityToken(rawArgs.unit, ''),
            },
            targetFieldKeys: [makeStackFieldKey(holder.id, container.id, itemKey)],
        };
    }

    if (action === 'purchase' || action === 'sell') {
        const actor = normalizeActorToken(rawArgs.actor ?? actorInfo.label, userName);
        const container = normalizeContainerToken(rawArgs.container);
        const name = normalizeEntityToken(rawArgs.item ?? rawArgs.name);
        const itemKey = normalizeEntityKey(name);
        const count = parseSafePositiveInt(rawArgs.count);
        const unitPrice = parseSafeNonNegInt(rawArgs.unitPrice);
        const cur = normalizeCurrencyToken(rawArgs.currency);
        if (!itemKey) return { ok: false, status: 'pending', code: 'INVALID_ARGS', reason: '缺少交易物品名称', suggestion: '请补全物品名称。' };
        if (count === null) return { ok: false, status: 'pending', code: 'INVALID_QUANTITY', reason: '交易数量必须为正整数', suggestion: '请确认购买/出售数量。' };
        if (unitPrice === null) return { ok: false, status: 'pending', code: 'INVALID_AMOUNT', reason: '单价必须为非负安全整数', suggestion: '请确认单价后再结算。' };
        if (!cur.id) return { ok: false, status: 'pending', code: 'INVALID_ARGS', reason: '缺少货币类型', suggestion: '请指定结算货币。' };
        const totalCost = safeMultiplyInt(count, unitPrice);
        if (totalCost === null) return { ok: false, status: 'rejected', code: 'INTEGER_OVERFLOW', reason: '交易总额超出安全整数范围', suggestion: '请核对数量与单价，防止数值溢出。' };
        return {
            ok: true,
            action,
            actor: actor.id,
            actorLabel: actor.label,
            args: {
                holderId: actor.id,
                holderLabel: actor.label,
                containerId: container.id,
                containerLabel: container.label,
                itemKey,
                name,
                count,
                unitPrice,
                totalCost,
                currencyId: cur.id,
                currencyLabel: cur.label,
                unit: normalizeEntityToken(rawArgs.unit, ''),
            },
            targetFieldKeys: [
                makeWalletFieldKey(actor.id, cur.id),
                makeStackFieldKey(actor.id, container.id, itemKey),
            ],
        };
    }

    if (action === 'consume' || action === 'acquire') {
        const actor = normalizeActorToken(rawArgs.actor ?? rawArgs.holder ?? actorInfo.label, userName);
        const container = normalizeContainerToken(rawArgs.container);
        const name = normalizeEntityToken(rawArgs.item ?? rawArgs.name);
        const itemKey = normalizeEntityKey(name);
        if (!itemKey) return { ok: false, status: 'pending', code: 'INVALID_ARGS', reason: '缺少物品名称', suggestion: '请指定物品名称。' };
        if (action === 'acquire' && (rawArgs.kind === 'instance' || rawArgs.instanceId)) {
            const instanceId = normalizeEntityToken(rawArgs.instanceId || `${itemKey}-${actor.id}`);
            const owner = normalizeActorToken(rawArgs.owner ?? actor.label, userName);
            const equipSlot = normalizeEntityToken(rawArgs.equipSlot ?? rawArgs.slot ?? '', '');
            const weight = rawArgs.weight !== undefined && rawArgs.weight !== null ? parseSafeNonNegInt(rawArgs.weight) : 0;
            if (weight === null) {
                return { ok: false, status: 'pending', code: 'INVALID_AMOUNT', reason: '装备负重必须为非负安全整数', suggestion: '' };
            }
            const modifiers = {};
            if (rawArgs.modifiers !== undefined && rawArgs.modifiers !== null) {
                if (typeof rawArgs.modifiers !== 'object' || Array.isArray(rawArgs.modifiers) || hasDangerousKeys(rawArgs.modifiers)) {
                    return { ok: false, status: 'rejected', code: 'UNSAFE_PAYLOAD', reason: '装备属性修正（modifiers）格式非法', suggestion: '' };
                }
                for (const [mk, mv] of Object.entries(rawArgs.modifiers)) {
                    const key = normalizeEntityToken(mk, '');
                    const val = parseSafeSignedInt(mv);
                    if (!key || isDangerousToken(key) || val === null) {
                        return { ok: false, status: 'pending', code: 'INVALID_AMOUNT', reason: `装备属性修正 ${mk} 必须为安全整数`, suggestion: '' };
                    }
                    modifiers[key] = val;
                }
            }
            return {
                ok: true,
                action,
                actor: actor.id,
                actorLabel: actor.label,
                args: {
                    kind: 'instance',
                    instanceId,
                    name,
                    itemKey,
                    ownerId: owner.id,
                    ownerLabel: owner.label,
                    holderId: actor.id,
                    holderLabel: actor.label,
                    containerId: container.id,
                    containerLabel: container.label,
                    equipSlot,
                    weight,
                    modifiers,
                },
                targetFieldKeys: [makeInstanceFieldKey(instanceId)],
            };
        }
        const count = parseSafePositiveInt(rawArgs.count ?? 1);
        if (count === null) return { ok: false, status: 'pending', code: 'INVALID_QUANTITY', reason: '物品变动数量必须为正整数', suggestion: '请输入正整数数量。' };
        return {
            ok: true,
            action,
            actor: actor.id,
            actorLabel: actor.label,
            args: {
                kind: 'stack',
                holderId: actor.id,
                holderLabel: actor.label,
                containerId: container.id,
                containerLabel: container.label,
                itemKey,
                name,
                count,
                unit: normalizeEntityToken(rawArgs.unit, ''),
            },
            targetFieldKeys: [makeStackFieldKey(actor.id, container.id, itemKey)],
        };
    }

    if (action === 'transfer') {
        const from = normalizeActorToken(rawArgs.from ?? actorInfo.label, userName);
        const to = normalizeActorToken(rawArgs.to, userName);
        const fromContainer = normalizeContainerToken(rawArgs.fromContainer ?? rawArgs.container);
        const toContainer = normalizeContainerToken(rawArgs.toContainer ?? rawArgs.container);
        if (!rawArgs.to) return { ok: false, status: 'pending', code: 'INVALID_ARGS', reason: '缺少接收方', suggestion: '请指定物品转移接收方。' };
        if (from.id === to.id && fromContainer.id === toContainer.id) {
            return { ok: false, status: 'rejected', code: 'NOOP_TRANSFER', reason: '来源与目标持有人和容器完全相同', suggestion: '请核对转移目标。' };
        }
        const instanceId = normalizeEntityToken(rawArgs.instanceId, '');
        if (instanceId) {
            return {
                ok: true,
                action,
                actor: from.id,
                actorLabel: from.label,
                args: {
                    kind: 'instance',
                    instanceId,
                    fromId: from.id,
                    fromLabel: from.label,
                    toId: to.id,
                    toLabel: to.label,
                    fromContainerId: fromContainer.id,
                    toContainerId: toContainer.id,
                    toContainerLabel: toContainer.label,
                    mode: rawArgs.mode === 'move' ? 'move' : 'give',
                },
                targetFieldKeys: [makeInstanceFieldKey(instanceId)],
            };
        }
        const name = normalizeEntityToken(rawArgs.item ?? rawArgs.name);
        const itemKey = normalizeEntityKey(name);
        const count = parseSafePositiveInt(rawArgs.count ?? 1);
        if (!itemKey || count === null) return { ok: false, status: 'pending', code: 'INVALID_ARGS', reason: '转移物品名称或数量无效', suggestion: '请补全物品名称与正整数数量。' };
        return {
            ok: true,
            action,
            actor: from.id,
            actorLabel: from.label,
            args: {
                kind: 'stack',
                itemKey,
                name,
                count,
                fromId: from.id,
                fromLabel: from.label,
                toId: to.id,
                toLabel: to.label,
                fromContainerId: fromContainer.id,
                fromContainerLabel: fromContainer.label,
                toContainerId: toContainer.id,
                toContainerLabel: toContainer.label,
            },
            targetFieldKeys: [
                makeStackFieldKey(from.id, fromContainer.id, itemKey),
                makeStackFieldKey(to.id, toContainer.id, itemKey),
            ],
        };
    }

    if (action === 'lend') {
        const from = normalizeActorToken(rawArgs.from ?? actorInfo.label, userName);
        const to = normalizeActorToken(rawArgs.to, userName);
        const instanceId = normalizeEntityToken(rawArgs.instanceId, '');
        const name = normalizeEntityToken(rawArgs.item ?? rawArgs.name, '');
        const loanId = normalizeEntityToken(rawArgs.loanId, '');
        if (!rawArgs.to || from.id === to.id) return { ok: false, status: 'rejected', code: 'INVALID_LOAN', reason: '借出双方必须为不同人物', suggestion: '请指定借出人与借入人。' };
        if (!instanceId && !name) return { ok: false, status: 'pending', code: 'INVALID_ARGS', reason: '缺少借出物品标识', suggestion: '请指定唯一物品 ID 或名称。' };
        if (!loanId) return { ok: false, status: 'pending', code: 'INVALID_LOAN', reason: '借出必须提供借条编号 loanId', suggestion: '请提供稳定的借条编号。' };
        return {
            ok: true,
            action,
            actor: from.id,
            actorLabel: from.label,
            args: {
                instanceId,
                itemKey: normalizeEntityKey(name),
                name,
                fromId: from.id,
                fromLabel: from.label,
                toId: to.id,
                toLabel: to.label,
                loanId,
            },
            targetFieldKeys: instanceId ? [makeInstanceFieldKey(instanceId)] : [],
        };
    }

    if (action === 'return_item') {
        const instanceId = normalizeEntityToken(rawArgs.instanceId, '');
        const name = normalizeEntityToken(rawArgs.item ?? rawArgs.name, '');
        const loanId = normalizeEntityToken(rawArgs.loanId, '');
        if (!instanceId && !name) return { ok: false, status: 'pending', code: 'INVALID_ARGS', reason: '缺少归还物品标识', suggestion: '请指定唯一物品 ID 或名称。' };
        if (!loanId) return { ok: false, status: 'pending', code: 'INVALID_LOAN', reason: '归还必须核对借条编号 loanId', suggestion: '请提供对应的借条编号。' };
        const from = rawArgs.from ? normalizeActorToken(rawArgs.from, userName) : null;
        return {
            ok: true,
            action,
            actor: from?.id || actorInfo.id,
            actorLabel: from?.label || actorInfo.label,
            args: {
                instanceId,
                itemKey: normalizeEntityKey(name),
                name,
                loanId,
                ...(from ? { fromId: from.id, fromLabel: from.label } : {}),
            },
            targetFieldKeys: instanceId ? [makeInstanceFieldKey(instanceId)] : [],
        };
    }

    if (action === 'gift') {
        const from = normalizeActorToken(rawArgs.from ?? actorInfo.label, userName);
        const to = normalizeActorToken(rawArgs.to, userName);
        if (!rawArgs.to || from.id === to.id) return { ok: false, status: 'rejected', code: 'INVALID_GIFT', reason: '赠与双方必须为不同人物', suggestion: '请指定赠与人与受赠人。' };
        const instanceId = normalizeEntityToken(rawArgs.instanceId, '');
        const name = normalizeEntityToken(rawArgs.item ?? rawArgs.name, '');
        if (!instanceId && !name) return { ok: false, status: 'pending', code: 'INVALID_ARGS', reason: '缺少赠与物品标识', suggestion: '请指定物品名称或实例 ID。' };
        return {
            ok: true,
            action,
            actor: from.id,
            actorLabel: from.label,
            args: {
                instanceId,
                itemKey: normalizeEntityKey(name),
                name,
                fromId: from.id,
                fromLabel: from.label,
                toId: to.id,
                toLabel: to.label,
                count: rawArgs.count !== undefined ? parseSafePositiveInt(rawArgs.count) : null,
            },
            targetFieldKeys: instanceId ? [makeInstanceFieldKey(instanceId)] : [],
        };
    }

    if (action === 'rebind_baseline') {
        const fieldKey = String(rawArgs.fieldKey || '').trim();
        const newAuthority = ALLOWED_AUTHORITIES.includes(rawArgs.newAuthority) ? rawArgs.newAuthority : '';
        const value = rawArgs.value === null ? null : parseSafeNonNegInt(rawArgs.value);
        if (!fieldKey || !newAuthority) {
            return { ok: false, status: 'rejected', code: 'INVALID_BINDING', reason: '切换主来源需要明确的 fieldKey 与新来源类型', suggestion: '请指定目标字段与来源。' };
        }
        return {
            ok: true,
            action,
            actor: actorInfo.id,
            actorLabel: actorInfo.label,
            args: {
                fieldKey,
                newAuthority,
                prevAuthority: ALLOWED_AUTHORITIES.includes(rawArgs.prevAuthority) ? rawArgs.prevAuthority : '',
                value,
                mvuPath: String(rawArgs.mvuPath || '').trim(),
                holderId: String(rawArgs.holderId || DEFAULT_ACTOR),
                holderLabel: normalizeEntityToken(rawArgs.holderLabel, '主角'),
                containerId: String(rawArgs.containerId || DEFAULT_CONTAINER),
                containerLabel: normalizeEntityToken(rawArgs.containerLabel, '背包'),
                itemKey: String(rawArgs.itemKey || ''),
                name: normalizeEntityToken(rawArgs.name, ''),
                currencyId: String(rawArgs.currencyId || ''),
                currencyLabel: normalizeEntityToken(rawArgs.currencyLabel, ''),
            },
            targetFieldKeys: [fieldKey],
        };
    }

    return { ok: false, status: 'rejected', code: 'UNSUPPORTED_ACTION', reason: '未知动作', suggestion: '' };
}

function findUniqueInstance(projection, { instanceId = '', itemKey = '', holderId = '' } = {}) {
    if (instanceId && hasOwn(projection.instances, instanceId)) {
        return { ok: true, instance: projection.instances[instanceId] };
    }
    if (!itemKey) return { ok: false, code: 'INSTANCE_NOT_FOUND', reason: `未找到唯一物品实例：${instanceId || '(空)'}` };
    const matches = Object.values(projection.instances).filter(inst => normalizeEntityKey(inst.name) === itemKey);
    if (matches.length === 1) return { ok: true, instance: matches[0] };
    if (matches.length > 1 && holderId) {
        const byHolder = matches.filter(inst => inst.holderId === holderId);
        if (byHolder.length === 1) return { ok: true, instance: byHolder[0] };
    }
    if (matches.length > 1) return { ok: false, code: 'AMBIGUOUS_INSTANCE', reason: `存在多个同名唯一物品，请通过 instanceId 指定` };
    return { ok: false, code: 'INSTANCE_NOT_FOUND', reason: `未找到唯一物品：${itemKey}` };
}

function makeChangeSummary(event) {
    if (QUEST_ACTIONS.includes(event?.action)) {
        return describeQuestChange(event);
    }
    if (EQUIPMENT_ACTIONS.includes(event?.action)) {
        return describeEquipmentChange(event);
    }
    if (SKILL_CLOCK_ACTIONS.includes(event?.action)) {
        return describeSkillClockChange(event);
    }
    if (CUSTOM_TEMPLATE_ACTIONS.includes(event?.action)) {
        return describeCustomTemplateChange(event);
    }
    const a = event.args || {};
    const fl = Number.isInteger(event.source?.floor) && event.source.floor >= 0 ? `第 ${event.source.floor} 楼` : '手动/初始化';

    switch (event.action) {
        case 'wallet_init':
        case 'wallet_set':
            return `${a.holderLabel || '主角'}的${a.currencyLabel || '金币'}设为 ${a.amount}（${fl}）`;
        case 'wallet_adjust':
            return `${a.holderLabel || '主角'}的${a.currencyLabel || '金币'} ${a.delta >= 0 ? '+' : ''}${a.delta}（${fl}）`;
        case 'item_init':
        case 'item_set':
            return a.kind === 'instance'
                ? `登记唯一物品「${a.name}」（归属 ${a.ownerLabel}，持有 ${a.holderLabel}，${fl}）`
                : `${a.holderLabel || '主角'}的「${a.name}」设为 ${a.count}（${fl}）`;
        case 'purchase':
            return `${a.holderLabel || '主角'}花费 ${a.totalCost} ${a.currencyLabel}购买 ${a.count} ${a.name}（${fl}）`;
        case 'sell':
            return `${a.holderLabel || '主角'}出售 ${a.count} ${a.name}获得 ${a.totalCost} ${a.currencyLabel}（${fl}）`;
        case 'consume':
            return `${a.holderLabel || '主角'}消耗 ${a.count} ${a.name}（${fl}）`;
        case 'acquire':
            return a.kind === 'instance'
                ? `${a.holderLabel || '主角'}获得唯一物品「${a.name}」（${fl}）`
                : `${a.holderLabel || '主角'}获得 ${a.count} ${a.name}（${fl}）`;
        case 'transfer':
            return a.kind === 'instance'
                ? `${a.fromLabel}将唯一物品「${a.instanceId}」转移给${a.toLabel}（${fl}）`
                : `${a.fromLabel}向${a.toLabel}转移 ${a.count} ${a.name}（${fl}）`;
        case 'lend':
            return `${a.fromLabel}将「${a.name || a.instanceId}」借给${a.toLabel}（借条 ${a.loanId}，${fl}）`;
        case 'return_item':
            return `归还「${a.name || a.instanceId}」（核销借条 ${a.loanId}，${fl}）`;
        case 'gift':
            return `${a.fromLabel}将「${a.name || a.instanceId}」赠与${a.toLabel}（所有权变更，${fl}）`;
        case 'rebind_baseline':
            return `字段 ${a.fieldKey} 主来源切换为 ${a.newAuthority}，基线对齐为 ${a.value === null ? '未知' : a.value}`;
        default:
            return `${event.action}（${fl}）`;
    }
}

/**
 * Pure step transition on a cloned projection.
 * Throws structured error `{ code, reason, suggestion }` on ANY invariant violation (atomicity guaranteed).
 */
export function applyEconomyEventToProjection(projection, event, bindings = {}) {
    const a = event.args || {};
    const src = event.source ? sanitizePlainObject(event.source) : null;
    const now = event.recordedAt || '';

    const fail = (code, reason, suggestion = '') => {
        const err = new Error(reason);
        err.code = code;
        err.suggestion = suggestion;
        throw err;
    };

    const isMvuBound = fieldKey => {
        const b = hasOwn(bindings, fieldKey) ? bindings[fieldKey] : null;
        if (!b || event.action === 'rebind_baseline') return false;
        if (b.authority === 'mvu' && event.authority !== 'mvu') return true;
        if (b.alignedBaselineRevision > 0 && Number(event.sequence || 0) > 0 && Number(event.sequence) < b.alignedBaselineRevision) {
            return true;
        }
        return false;
    };

    const isManual = event.origin === 'manual' || event.authority === 'manual';
    const isLocked = fieldKey => Boolean(
        projection.locks
        && hasOwn(projection.locks, fieldKey)
        && projection.locks[fieldKey]?.locked === true,
    );
    const guardCoreLock = fieldKey => {
        if (isLocked(fieldKey) && !isManual) {
            fail('FIELD_LOCKED', `字段 ${fieldKey} 已手动锁定，自动事件不能覆盖`, '请先解锁或在剧情 App 手动更正。');
        }
    };

    if (QUEST_ACTIONS.includes(event.action)) {
        return applyQuestEventToProjection(projection, event, { fail, isMvuBound, isLocked });
    }
    if (EQUIPMENT_ACTIONS.includes(event.action)) {
        return applyEquipmentEventToProjection(projection, event, { fail, isLocked });
    }
    if (SKILL_CLOCK_ACTIONS.includes(event.action)) {
        return applySkillClockEventToProjection(projection, event, { fail, isLocked });
    }
    if (CUSTOM_TEMPLATE_ACTIONS.includes(event.action)) {
        return applyCustomTemplateEventToProjection(projection, event, { fail, isLocked });
    }

    switch (event.action) {
        case 'wallet_init':
        case 'wallet_set': {
            const key = makeWalletFieldKey(a.holderId, a.currencyId);
            if (isMvuBound(key)) return { skippedByAuthority: true, fieldKey: key };
            guardCoreLock(key);
            projection.wallets[key] = {
                fieldKey: key,
                holderId: a.holderId,
                holderLabel: a.holderLabel,
                currencyId: a.currencyId,
                currencyLabel: a.currencyLabel,
                unit: a.unit || a.currencyLabel,
                scale: a.scale || 1,
                amount: a.amount,
                authority: event.authority || 'story',
                lastSource: src,
                updatedAt: now,
            };
            return { skippedByAuthority: false };
        }

        case 'wallet_adjust': {
            const key = makeWalletFieldKey(a.holderId, a.currencyId);
            if (isMvuBound(key)) return { skippedByAuthority: true, fieldKey: key };
            guardCoreLock(key);
            const wallet = hasOwn(projection.wallets, key) ? projection.wallets[key] : null;
            if (!wallet || wallet.amount === null || wallet.amount === undefined) {
                fail('UNKNOWN_INITIAL_VALUE', `${a.holderLabel || '主角'}的${a.currencyLabel}余额未知，无法直接增减`, '请先确认开局余额后再重试。');
            }
            const next = safeAddInt(wallet.amount, a.delta);
            if (next === null) fail('INTEGER_OVERFLOW', '余额计算超出安全整数范围', '请检查金额输入。');
            if (next < 0) fail('INSUFFICIENT_FUNDS', `${a.holderLabel || '主角'}的${a.currencyLabel}不足（当前 ${wallet.amount}，需扣 ${Math.abs(a.delta)}）`, '请确认余额或调整扣款金额。');
            wallet.amount = next;
            wallet.lastSource = src;
            wallet.updatedAt = now;
            return { skippedByAuthority: false };
        }

        case 'item_init':
        case 'item_set': {
            if (a.kind === 'instance') {
                const instKey = makeInstanceFieldKey(a.instanceId);
                if (isMvuBound(instKey)) return { skippedByAuthority: true, fieldKey: instKey };
                guardCoreLock(instKey);
                projection.instances[a.instanceId] = {
                    id: a.instanceId,
                    fieldKey: instKey,
                    name: a.name,
                    ownerId: a.ownerId,
                    ownerLabel: a.ownerLabel,
                    holderId: a.holderId,
                    holderLabel: a.holderLabel,
                    containerId: a.containerId || DEFAULT_CONTAINER,
                    containerLabel: a.containerLabel || '背包',
                    status: 'available',
                    equipSlot: a.equipSlot || '',
                    weight: parseSafeNonNegInt(a.weight) ?? 0,
                    modifiers: a.modifiers && typeof a.modifiers === 'object' ? { ...a.modifiers } : {},
                    equippedBy: '',
                    equippedSlot: '',
                    loan: null,
                    lastSource: src,
                    updatedAt: now,
                };
                return { skippedByAuthority: false };
            }
            const key = makeStackFieldKey(a.holderId, a.containerId, a.itemKey);
            if (isMvuBound(key)) return { skippedByAuthority: true, fieldKey: key };
            guardCoreLock(key);
            projection.stacks[key] = {
                fieldKey: key,
                holderId: a.holderId,
                holderLabel: a.holderLabel,
                containerId: a.containerId,
                containerLabel: a.containerLabel,
                itemKey: a.itemKey,
                name: a.name,
                unit: a.unit || '',
                count: a.count,
                authority: event.authority || 'story',
                lastSource: src,
                updatedAt: now,
            };
            return { skippedByAuthority: false };
        }

        case 'purchase': {
            const wKey = makeWalletFieldKey(a.holderId, a.currencyId);
            const sKey = makeStackFieldKey(a.holderId, a.containerId, a.itemKey);
            const walletBound = isMvuBound(wKey);
            const stackBound = isMvuBound(sKey);
            if (walletBound && stackBound) return { skippedByAuthority: true, fieldKey: wKey };
            if (!walletBound) guardCoreLock(wKey);
            if (!stackBound) guardCoreLock(sKey);
            // Validate BOTH sides BEFORE mutating EITHER side (strict atomic transaction!)
            let nextWalletAmount = null;
            if (!walletBound) {
                const wallet = hasOwn(projection.wallets, wKey) ? projection.wallets[wKey] : null;
                if (!wallet || wallet.amount === null || wallet.amount === undefined) {
                    fail('UNKNOWN_INITIAL_VALUE', `${a.holderLabel || '主角'}的${a.currencyLabel}余额未知，无法自动扣除 ${a.totalCost}`, '请先设定初始余额或人工确认此笔购买。');
                }
                if (wallet.amount < a.totalCost) {
                    fail('INSUFFICIENT_FUNDS', `${a.currencyLabel}余额不足：当前 ${wallet.amount}，购买 ${a.count} ${a.name}需 ${a.totalCost}`, '请核对余额或价格，本次交易未扣款也未入包。');
                }
                nextWalletAmount = safeAddInt(wallet.amount, -a.totalCost);
                if (nextWalletAmount === null || nextWalletAmount < 0) {
                    fail('INSUFFICIENT_FUNDS', '余额计算异常或不足', '本次交易未生效。');
                }
            }
            let nextStackCount = null;
            const existingStack = hasOwn(projection.stacks, sKey) ? projection.stacks[sKey] : null;
            if (!stackBound) {
                if (existingStack && existingStack.count === null) {
                    fail('UNKNOWN_INITIAL_VALUE', `「${a.name}」当前库存未知，无法自动累加`, '请先确认初始库存。');
                }
                const baseCount = existingStack ? existingStack.count : 0;
                nextStackCount = safeAddInt(baseCount, a.count);
                if (nextStackCount === null) fail('INTEGER_OVERFLOW', '物品数量超出安全整数范围', '请核对数量。');
            }
            // Commit both mutations atomically on the transaction clone
            if (!walletBound) {
                projection.wallets[wKey].amount = nextWalletAmount;
                projection.wallets[wKey].lastSource = src;
                projection.wallets[wKey].updatedAt = now;
            }
            if (!stackBound) {
                projection.stacks[sKey] = {
                    ...(existingStack || {}),
                    fieldKey: sKey,
                    holderId: a.holderId,
                    holderLabel: a.holderLabel,
                    containerId: a.containerId,
                    containerLabel: a.containerLabel,
                    itemKey: a.itemKey,
                    name: a.name,
                    unit: a.unit || existingStack?.unit || '',
                    count: nextStackCount,
                    authority: event.authority || 'story',
                    lastSource: src,
                    updatedAt: now,
                };
            }
            return { skippedByAuthority: false };
        }

        case 'sell': {
            const wKey = makeWalletFieldKey(a.holderId, a.currencyId);
            const sKey = makeStackFieldKey(a.holderId, a.containerId, a.itemKey);
            const walletBound = isMvuBound(wKey);
            const stackBound = isMvuBound(sKey);
            if (walletBound && stackBound) return { skippedByAuthority: true, fieldKey: sKey };
            if (!walletBound) guardCoreLock(wKey);
            if (!stackBound) guardCoreLock(sKey);
            let nextStackCount = null;
            if (!stackBound) {
                const stack = hasOwn(projection.stacks, sKey) ? projection.stacks[sKey] : null;
                if (!stack || stack.count === null || stack.count === undefined) {
                    fail('UNKNOWN_INITIAL_VALUE', `「${a.name}」当前库存未知，无法出售`, '请先确认当前持有数量。');
                }
                if (stack.count < a.count) {
                    fail('INSUFFICIENT_STOCK', `「${a.name}」库存不足：当前 ${stack.count}，尝试出售 ${a.count}`, '本次出售未生效。');
                }
                nextStackCount = stack.count - a.count;
            }
            let nextWalletAmount = null;
            if (!walletBound) {
                const wallet = hasOwn(projection.wallets, wKey) ? projection.wallets[wKey] : null;
                if (!wallet || wallet.amount === null || wallet.amount === undefined) {
                    fail('UNKNOWN_INITIAL_VALUE', `${a.currencyLabel}余额未知，无法自动入账`, '请先确认初始余额。');
                }
                nextWalletAmount = safeAddInt(wallet.amount, a.totalCost);
                if (nextWalletAmount === null) fail('INTEGER_OVERFLOW', '余额超出安全整数上限', '请检查金额。');
            }
            if (!stackBound) {
                projection.stacks[sKey].count = nextStackCount;
                projection.stacks[sKey].lastSource = src;
                projection.stacks[sKey].updatedAt = now;
            }
            if (!walletBound) {
                projection.wallets[wKey].amount = nextWalletAmount;
                projection.wallets[wKey].lastSource = src;
                projection.wallets[wKey].updatedAt = now;
            }
            return { skippedByAuthority: false };
        }

        case 'consume': {
            const sKey = makeStackFieldKey(a.holderId, a.containerId, a.itemKey);
            if (isMvuBound(sKey)) return { skippedByAuthority: true, fieldKey: sKey };
            guardCoreLock(sKey);
            const stack = hasOwn(projection.stacks, sKey) ? projection.stacks[sKey] : null;
            if (!stack || stack.count === null || stack.count === undefined) {
                fail('UNKNOWN_INITIAL_VALUE', `${a.holderLabel || '主角'}的「${a.name}」数量未知，无法自动扣除`, '请先确认初始存量。');
            }
            if (stack.count < a.count) {
                fail('INSUFFICIENT_STOCK', `${a.holderLabel || '主角'}的「${a.name}」不足：当前 ${stack.count}，尝试消耗 ${a.count}`, '无法形成负库存，请核对来源或库存。');
            }
            stack.count -= a.count;
            stack.lastSource = src;
            stack.updatedAt = now;
            return { skippedByAuthority: false };
        }

        case 'acquire': {
            if (a.kind === 'instance') {
                const instKey = makeInstanceFieldKey(a.instanceId);
                if (isMvuBound(instKey)) return { skippedByAuthority: true, fieldKey: instKey };
                guardCoreLock(instKey);
                if (hasOwn(projection.instances, a.instanceId)) {
                    fail('DUPLICATE_INSTANCE', `唯一物品「${a.name}」（${a.instanceId}）已存在`, '若要转移请使用 transfer / lend / gift。');
                }
                projection.instances[a.instanceId] = {
                    id: a.instanceId,
                    fieldKey: instKey,
                    name: a.name,
                    ownerId: a.ownerId,
                    ownerLabel: a.ownerLabel,
                    holderId: a.holderId,
                    holderLabel: a.holderLabel,
                    containerId: a.containerId || DEFAULT_CONTAINER,
                    containerLabel: a.containerLabel || '背包',
                    status: 'available',
                    equipSlot: a.equipSlot || '',
                    weight: parseSafeNonNegInt(a.weight) ?? 0,
                    modifiers: a.modifiers && typeof a.modifiers === 'object' ? { ...a.modifiers } : {},
                    equippedBy: '',
                    equippedSlot: '',
                    loan: null,
                    lastSource: src,
                    updatedAt: now,
                };
                return { skippedByAuthority: false };
            }
            const sKey = makeStackFieldKey(a.holderId, a.containerId, a.itemKey);
            if (isMvuBound(sKey)) return { skippedByAuthority: true, fieldKey: sKey };
            guardCoreLock(sKey);
            const existing = hasOwn(projection.stacks, sKey) ? projection.stacks[sKey] : null;
            if (existing && existing.count === null) {
                fail('UNKNOWN_INITIAL_VALUE', `「${a.name}」当前库存未知，无法自动累加`, '请先确认初始库存。');
            }
            const nextCount = safeAddInt(existing ? existing.count : 0, a.count);
            if (nextCount === null) fail('INTEGER_OVERFLOW', '物品数量超出安全上限', '');
            projection.stacks[sKey] = {
                ...(existing || {}),
                fieldKey: sKey,
                holderId: a.holderId,
                holderLabel: a.holderLabel,
                containerId: a.containerId,
                containerLabel: a.containerLabel,
                itemKey: a.itemKey,
                name: a.name,
                unit: a.unit || existing?.unit || '',
                count: nextCount,
                authority: event.authority || 'story',
                lastSource: src,
                updatedAt: now,
            };
            return { skippedByAuthority: false };
        }

        case 'transfer': {
            if (a.kind === 'instance') {
                const found = findUniqueInstance(projection, { instanceId: a.instanceId });
                if (!found.ok) fail(found.code, found.reason, '请确认唯一物品是否存在。');
                const inst = found.instance;
                if (isMvuBound(inst.fieldKey)) return { skippedByAuthority: true, fieldKey: inst.fieldKey };
                guardCoreLock(inst.fieldKey);
                if (inst.status === 'destroyed') fail('ITEM_DESTROYED', `「${inst.name}」已销毁`, '');
                if (inst.equippedBy) fail('ITEM_EQUIPPED_BLOCKS_TRANSFER', `「${inst.name}」当前已装备在 ${inst.equippedSlot} 槽位，请先卸下后再转移`, '请先执行卸下装备后再转移。');
                if (inst.holderId !== a.fromId) fail('HOLDER_MISMATCH', `「${inst.name}」当前持有人为 ${inst.holderLabel}，非 ${a.fromLabel}`, '');
                if (inst.loan) fail('ACTIVE_LOAN_BLOCKS_TRANSFER', `「${inst.name}」处于借用状态（借条 ${inst.loan.id}），请先归还`, '借用期间不得直接转移。');
                if (a.mode !== 'move' && a.fromId !== a.toId && inst.ownerId !== a.fromId) {
                    fail('OWNERSHIP_REQUIRED', `${a.fromLabel}不是「${inst.name}」的所有者（所有者：${inst.ownerLabel}），不能转移所有权`, '凭保管不能主张所有权。');
                }
                inst.holderId = a.toId;
                inst.holderLabel = a.toLabel;
                if (a.mode !== 'move') {
                    inst.ownerId = a.toId;
                    inst.ownerLabel = a.toLabel;
                }
                inst.containerId = a.toContainerId || inst.containerId;
                inst.containerLabel = a.toContainerLabel || inst.containerLabel;
                inst.lastSource = src;
                inst.updatedAt = now;
                return { skippedByAuthority: false };
            }
            const fromKey = makeStackFieldKey(a.fromId, a.fromContainerId, a.itemKey);
            const toKey = makeStackFieldKey(a.toId, a.toContainerId, a.itemKey);
            if (isMvuBound(fromKey) || isMvuBound(toKey)) return { skippedByAuthority: true, fieldKey: fromKey };
            guardCoreLock(fromKey);
            guardCoreLock(toKey);
            const fromStack = hasOwn(projection.stacks, fromKey) ? projection.stacks[fromKey] : null;
            if (!fromStack || fromStack.count === null || fromStack.count === undefined) {
                fail('UNKNOWN_INITIAL_VALUE', `${a.fromLabel}的「${a.name}」数量未知，无法转移`, '');
            }
            if (fromStack.count < a.count) {
                fail('INSUFFICIENT_STOCK', `${a.fromLabel}的「${a.name}」不足：当前 ${fromStack.count}，尝试转移 ${a.count}`, '');
            }
            const toStack = hasOwn(projection.stacks, toKey) ? projection.stacks[toKey] : null;
            if (toStack && toStack.count === null) {
                fail('UNKNOWN_INITIAL_VALUE', `${a.toLabel}的「${a.name}」数量未知，无法接收累加`, '');
            }
            const nextToCount = safeAddInt(toStack ? toStack.count : 0, a.count);
            if (nextToCount === null) fail('INTEGER_OVERFLOW', '目标数量溢出', '');
            fromStack.count -= a.count;
            fromStack.lastSource = src;
            fromStack.updatedAt = now;
            projection.stacks[toKey] = {
                ...(toStack || {}),
                fieldKey: toKey,
                holderId: a.toId,
                holderLabel: a.toLabel,
                containerId: a.toContainerId,
                containerLabel: a.toContainerLabel,
                itemKey: a.itemKey,
                name: a.name,
                unit: fromStack.unit || toStack?.unit || '',
                count: nextToCount,
                authority: event.authority || 'story',
                lastSource: src,
                updatedAt: now,
            };
            return { skippedByAuthority: false };
        }

        case 'lend': {
            const found = findUniqueInstance(projection, { instanceId: a.instanceId, itemKey: a.itemKey, holderId: a.fromId });
            if (!found.ok) fail(found.code, found.reason, '借用仅适用于已登记的唯一物品实例。');
            const inst = found.instance;
            if (isMvuBound(inst.fieldKey)) return { skippedByAuthority: true, fieldKey: inst.fieldKey };
            guardCoreLock(inst.fieldKey);
            if (inst.status === 'destroyed') fail('ITEM_DESTROYED', `「${inst.name}」已销毁，无法借出`, '');
            if (inst.equippedBy) fail('ITEM_EQUIPPED_BLOCKS_TRANSFER', `「${inst.name}」当前已装备在 ${inst.equippedSlot} 槽位，请先卸下后再借出`, '请先卸下装备再借出。');
            if (inst.holderId !== a.fromId) {
                fail('HOLDER_MISMATCH', `「${inst.name}」当前持有人为 ${inst.holderLabel}，${a.fromLabel}无法借出`, '');
            }
            if (inst.loan) {
                fail('ALREADY_LENT', `「${inst.name}」已在借用中（借条 ${inst.loan.id}），不可重复借出`, '');
            }
            if (hasOwn(projection.loans, a.loanId) && projection.loans[a.loanId]?.status === 'active') {
                fail('DUPLICATE_LOAN_ID', `借条编号 ${a.loanId} 已处于生效状态`, '');
            }
            // Borrow changes ONLY holder and creates loan; owner remains strictly unchanged!
            inst.holderId = a.toId;
            inst.holderLabel = a.toLabel;
            inst.loan = {
                id: a.loanId,
                fromId: a.fromId,
                fromLabel: a.fromLabel,
                toId: a.toId,
                toLabel: a.toLabel,
                floor: Number.isInteger(src?.floor) ? src.floor : null,
                eventId: event.id || '',
            };
            inst.lastSource = src;
            inst.updatedAt = now;
            projection.loans[a.loanId] = {
                id: a.loanId,
                instanceId: inst.id,
                itemName: inst.name,
                fromId: a.fromId,
                fromLabel: a.fromLabel,
                toId: a.toId,
                toLabel: a.toLabel,
                status: 'active',
                lentFloor: Number.isInteger(src?.floor) ? src.floor : null,
                returnedFloor: null,
            };
            return { skippedByAuthority: false };
        }

        case 'return_item': {
            const found = findUniqueInstance(projection, { instanceId: a.instanceId, itemKey: a.itemKey });
            if (!found.ok) fail(found.code, found.reason, '请确认唯一物品实例。');
            const inst = found.instance;
            if (isMvuBound(inst.fieldKey)) return { skippedByAuthority: true, fieldKey: inst.fieldKey };
            guardCoreLock(inst.fieldKey);
            if (!inst.loan) {
                fail('LOAN_NOT_ACTIVE', `「${inst.name}」当前没有未归还的借条，拒绝重复归还`, '请检查借条记录。');
            }
            if (inst.loan.id !== a.loanId) {
                fail('INVALID_LOAN', `借条编号不匹配：当前生效借条为 ${inst.loan.id}，收到 ${a.loanId}`, '归还必须核对正确借条。');
            }
            if (inst.holderId !== inst.loan.toId || (a.fromId && a.fromId !== inst.loan.toId)) {
                fail('HOLDER_MISMATCH', `当前持有人与借条借入方不匹配，无法核销借条`, '');
            }
            const loanRecord = hasOwn(projection.loans, a.loanId) ? projection.loans[a.loanId] : null;
            if (loanRecord) {
                loanRecord.status = 'returned';
                loanRecord.returnedFloor = Number.isInteger(src?.floor) ? src.floor : null;
            }
            inst.holderId = inst.loan.fromId;
            inst.holderLabel = inst.loan.fromLabel;
            inst.loan = null;
            inst.lastSource = src;
            inst.updatedAt = now;
            return { skippedByAuthority: false };
        }

        case 'gift': {
            const found = findUniqueInstance(projection, { instanceId: a.instanceId, itemKey: a.itemKey, holderId: a.fromId });
            if (found.ok) {
                const inst = found.instance;
                if (isMvuBound(inst.fieldKey)) return { skippedByAuthority: true, fieldKey: inst.fieldKey };
                guardCoreLock(inst.fieldKey);
                if (inst.status === 'destroyed') fail('ITEM_DESTROYED', `「${inst.name}」已销毁，无法赠与`, '');
                if (inst.equippedBy) fail('ITEM_EQUIPPED_BLOCKS_TRANSFER', `「${inst.name}」当前已装备在 ${inst.equippedSlot} 槽位，请先卸下后再赠与`, '请先卸下装备再赠与。');
                if (inst.ownerId !== a.fromId) {
                    fail('OWNERSHIP_REQUIRED', `${a.fromLabel}仅为保管人或非所有者（实际所有者：${inst.ownerLabel}），不能赠与「${inst.name}」`, '不能凭保管断言或转让所有权。');
                }
                if (inst.loan || inst.holderId !== a.fromId) {
                    fail('HOLDER_MISMATCH', `「${inst.name}」当前不在所有者 ${a.fromLabel} 手中或仍在借用中，请先归还后再赠与`, '');
                }
                inst.ownerId = a.toId;
                inst.ownerLabel = a.toLabel;
                inst.holderId = a.toId;
                inst.holderLabel = a.toLabel;
                inst.loan = null;
                inst.lastSource = src;
                inst.updatedAt = now;
                return { skippedByAuthority: false };
            }
            // Stackable gift fallback if a positive count was supplied
            if (a.itemKey && a.count) {
                const fromKey = makeStackFieldKey(a.fromId, DEFAULT_CONTAINER, a.itemKey);
                const toKey = makeStackFieldKey(a.toId, DEFAULT_CONTAINER, a.itemKey);
                if (isMvuBound(fromKey) || isMvuBound(toKey)) return { skippedByAuthority: true, fieldKey: fromKey };
                guardCoreLock(fromKey);
                guardCoreLock(toKey);
                const fromStack = hasOwn(projection.stacks, fromKey) ? projection.stacks[fromKey] : null;
                if (!fromStack || fromStack.count === null || fromStack.count < a.count) {
                    fail('INSUFFICIENT_STOCK', `${a.fromLabel}的「${a.name}」数量不足，无法赠与`, '');
                }
                const toStack = hasOwn(projection.stacks, toKey) ? projection.stacks[toKey] : null;
                const nextTo = safeAddInt(toStack ? (toStack.count ?? 0) : 0, a.count);
                if (nextTo === null) fail('INTEGER_OVERFLOW', '物品数量超出上限', '');
                fromStack.count -= a.count;
                fromStack.lastSource = src;
                fromStack.updatedAt = now;
                projection.stacks[toKey] = {
                    ...(toStack || {}),
                    fieldKey: toKey,
                    holderId: a.toId,
                    holderLabel: a.toLabel,
                    containerId: DEFAULT_CONTAINER,
                    containerLabel: '背包',
                    itemKey: a.itemKey,
                    name: a.name,
                    unit: fromStack.unit || '',
                    count: nextTo,
                    authority: event.authority || 'story',
                    lastSource: src,
                    updatedAt: now,
                };
                return { skippedByAuthority: false };
            }
            fail(found.code, found.reason, '请确认要赠与的唯一物品或堆叠数量。');
            return { skippedByAuthority: false };
        }

        case 'rebind_baseline': {
            const key = a.fieldKey;
            if (key.startsWith('wallet:')) {
                const curW = hasOwn(projection.wallets, key) ? projection.wallets[key] : null;
                projection.wallets[key] = {
                    ...(curW || {}),
                    fieldKey: key,
                    holderId: a.holderId || curW?.holderId || DEFAULT_ACTOR,
                    holderLabel: a.holderLabel || curW?.holderLabel || '主角',
                    currencyId: a.currencyId || curW?.currencyId || 'gold',
                    currencyLabel: a.currencyLabel || curW?.currencyLabel || '金币',
                    unit: curW?.unit || a.currencyLabel || '金币',
                    scale: curW?.scale || 1,
                    amount: a.value,
                    authority: a.newAuthority,
                    lastSource: src,
                    updatedAt: now,
                };
            } else if (key.startsWith('item:')) {
                const curS = hasOwn(projection.stacks, key) ? projection.stacks[key] : null;
                projection.stacks[key] = {
                    ...(curS || {}),
                    fieldKey: key,
                    holderId: a.holderId || curS?.holderId || DEFAULT_ACTOR,
                    holderLabel: a.holderLabel || curS?.holderLabel || '主角',
                    containerId: a.containerId || curS?.containerId || DEFAULT_CONTAINER,
                    containerLabel: a.containerLabel || curS?.containerLabel || '背包',
                    itemKey: a.itemKey || curS?.itemKey || normalizeEntityKey(a.name),
                    name: a.name || curS?.name || a.itemKey,
                    unit: curS?.unit || '',
                    count: a.value,
                    authority: a.newAuthority,
                    lastSource: src,
                    updatedAt: now,
                };
            }
            return { skippedByAuthority: false };
        }

        default:
            fail('UNSUPPORTED_ACTION', `未知动作：${event.action}`, '');
            return { skippedByAuthority: false };
    }
}

/**
 * Pure deterministic replay of an economy ledger up to `asOfFloor` against live chat & optional MVU snapshot.
 * Never mutates input `ledger` or external `mvuStatData`!
 */
export function replayEconomyLedger(rawLedger, options = {}) {
    const ledger = normalizeEconomyLedger(rawLedger, { chatScope: options.chatScope || rawLedger?.chatScope || '' });
    const asOfFloor = Number.isInteger(options.asOfFloor) ? options.asOfFloor : Infinity;
    const validFloorsSet = options.validFloorsSet instanceof Set ? options.validFloorsSet : null;
    const liveFloorMap = options.liveFloorMap instanceof Map
        ? options.liveFloorMap
        : (Array.isArray(options.liveChat) ? buildLiveFloorSnapshotMap(options.liveChat, options.chronicleSources) : null);
    const expectedChatScope = String(options.chatScope || '').trim();

    const projection = clone(ledger.baseline.snapshot);
    const appliedEventIds = [];
    const skippedEventIds = [];
    const brokenDependencies = [];
    const recentChanges = [];
    const bindingStatuses = {};

    const retractedIds = new Set();
    for (const d of ledger.decisions) {
        if (!d || !d.eventId) continue;
        if (d.floor >= 0 && d.floor > asOfFloor) continue;
        if (d.action === 'retract' || d.action === 'supersede') retractedIds.add(d.eventId);
    }

    // Replaying ONLY events strictly after inherited snapshot baseline revision prevents double replay!
    const minSeq = ledger.baseline.inheritedFromSnapshot ? Number(ledger.baseline.revision || 0) : 0;
    const activeBindings = clone(ledger.bindings || {});

    const orderedEvents = [...ledger.events].sort((a, b) => {
        const fa = Number.isInteger(a.source?.floor) ? a.source.floor : -1;
        const fb = Number.isInteger(b.source?.floor) ? b.source.floor : -1;
        return fa - fb || a.sequence - b.sequence;
    });

    // Historical asOfFloor binding alignment (P1-3):
    // Derive effective per-field `alignedBaselineRevision` & `authority` strictly from `rebind_baseline` events
    // that are actually visible within `<= asOfFloor`, so a future floor's rebind never masks earlier history!
    const visibleEvents = [];
    const allRebindsByField = new Map();
    const visibleRebindsByField = new Map();
    for (const ev of orderedEvents) {
        if (!ev || ev.sequence <= minSeq) continue;
        if (ev.status === 'retracted' || ev.status === 'superseded' || retractedIds.has(ev.id)) {
            skippedEventIds.push({ id: ev.id, reason: 'retracted' });
            continue;
        }
        if (expectedChatScope && ev.scope?.chat && ev.scope.chat !== expectedChatScope) {
            skippedEventIds.push({ id: ev.id, reason: 'foreign_chat_scope' });
            continue;
        }
        if (ev.action === 'rebind_baseline' && ev.args?.fieldKey) {
            const fk = ev.args.fieldKey;
            if (!allRebindsByField.has(fk)) allRebindsByField.set(fk, []);
            allRebindsByField.get(fk).push(ev);
        }
        if (!isEventSourceActiveInLiveChat(ev, liveFloorMap, { asOfFloor, validFloorsSet })) {
            skippedEventIds.push({ id: ev.id, reason: 'inactive_source' });
            continue;
        }
        if (ev.action === 'rebind_baseline' && ev.args?.fieldKey) {
            const fk = ev.args.fieldKey;
            if (!visibleRebindsByField.has(fk)) visibleRebindsByField.set(fk, []);
            visibleRebindsByField.get(fk).push(ev);
        }
        visibleEvents.push(ev);
    }

    for (const [fk, binding] of Object.entries(activeBindings)) {
        if (!binding) continue;
        const allRebinds = allRebindsByField.get(fk) || [];
        const visRebinds = visibleRebindsByField.get(fk) || [];
        if (allRebinds.length > visRebinds.length) {
            if (visRebinds.length > 0) {
                const lastVis = visRebinds[visRebinds.length - 1];
                binding.alignedBaselineRevision = lastVis.sequence;
                if (ALLOWED_AUTHORITIES.includes(lastVis.args?.newAuthority)) {
                    binding.authority = lastVis.args.newAuthority;
                }
            } else {
                const earliestFutureRebind = allRebinds.find(r => !visRebinds.includes(r));
                binding.alignedBaselineRevision = 0;
                const priorAuth = earliestFutureRebind?.args?.prevAuthority;
                if (ALLOWED_AUTHORITIES.includes(priorAuth)) {
                    binding.authority = priorAuth;
                } else if (binding.mvuPath) {
                    binding.authority = 'mvu';
                }
            }
        }
    }

    const describeChangeVisibility = (ev, proj) => {
        const a = ev.args || {};
        if (ev.action === 'template_apply' || ev.action === 'field_lock_set' || ev.action === 'rebind_baseline') {
            return { visibility: 'omniscient', visibleTo: [], actors: [] };
        }
        if (ev.action === 'clock_init' || ev.action === 'clock_set' || ev.action === 'clock_advance') {
            return { visibility: 'public', visibleTo: [], actors: [] };
        }
        if (ev.action === 'custom_field_set' || ev.action === 'custom_field_adjust') {
            const ent = hasOwn(proj.customEntities || {}, a.entityId) ? proj.customEntities[a.entityId] : null;
            const field = ent && hasOwn(ent.fields || {}, a.fieldId) ? ent.fields[a.fieldId] : null;
            return {
                visibility: field?.visibility || ent?.visibility || 'omniscient',
                visibleTo: Array.isArray(field?.visibleTo) ? field.visibleTo : (Array.isArray(ent?.visibleTo) ? ent.visibleTo : []),
                actors: [],
            };
        }
        if (ev.action === 'custom_entity_rename') {
            const ent = hasOwn(proj.customEntities || {}, a.entityId) ? proj.customEntities[a.entityId] : null;
            return {
                visibility: ent?.visibility || 'omniscient',
                visibleTo: Array.isArray(ent?.visibleTo) ? ent.visibleTo : [],
                actors: [],
            };
        }
        const actors = [];
        const addActor = (id, label) => {
            if (!id && !label) return;
            actors.push({ id: String(id || ''), label: String(label || id || '') });
        };
        addActor(ev.actor, ev.actorLabel);
        addActor(a.actorId, a.actorLabel);
        addActor(a.holderId, a.holderLabel);
        addActor(a.ownerId, a.ownerLabel);
        addActor(a.fromId, a.fromLabel);
        addActor(a.toId, a.toLabel);
        addActor(a.targetId, a.targetLabel);
        return { visibility: 'actor_scoped', visibleTo: [], actors };
    };

    for (const ev of visibleEvents) {
        const candidateProj = clone(projection);
        try {
            const stepRes = applyEconomyEventToProjection(candidateProj, ev, activeBindings);
            if (stepRes?.skippedByAuthority) {
                skippedEventIds.push({ id: ev.id, reason: 'mvu_authority_owns_field' });
                continue;
            }
            Object.assign(projection, candidateProj);
            appliedEventIds.push(ev.id);
            const visMeta = describeChangeVisibility(ev, projection);
            recentChanges.push({
                eventId: ev.id,
                sequence: ev.sequence,
                floor: ev.source?.floor ?? -1,
                action: ev.action,
                summary: makeChangeSummary(ev),
                visibility: visMeta.visibility,
                visibleTo: visMeta.visibleTo,
                actors: visMeta.actors,
                recordedAt: ev.recordedAt || '',
            });
        } catch (error) {
            brokenDependencies.push({
                id: makePendingId('BROKEN_HISTORY_DEPENDENCY', ev.source, ev.sequence),
                code: 'BROKEN_HISTORY_DEPENDENCY',
                eventId: ev.id,
                action: ev.action,
                source: ev.source,
                reason: `历史依赖断裂（${error?.code || 'REPLAY_ERROR'}）：${error?.message || String(error)}`,
                suggestion: '可能是前置入账已被回档、重掷或撤销；请核对来源后手动补正或撤销此记录，系统不会凭空补齐资产。',
                status: 'pending',
            });
        }
    }

    // Apply MVU Primary Authority Overlay (READ-ONLY: never writes back to mvuStatData!)
    const mvuStatData = options.mvuStatData && typeof options.mvuStatData === 'object' ? options.mvuStatData : null;
    const mvuParsedItems = Array.isArray(options.mvuParsedItems) ? options.mvuParsedItems : null;
    const mvuDisconnectedPending = [];

    for (const [fieldKey, binding] of Object.entries(activeBindings)) {
        if (!binding) continue;
        if (binding.authority !== 'mvu') {
            bindingStatuses[fieldKey] = {
                fieldKey,
                authority: binding.authority,
                status: binding.status || 'active',
                syncStatus: 'local_authoritative',
                mvuPath: binding.mvuPath || '',
            };
            continue;
        }

        const mvuRead = options.mvuAvailable !== false && mvuStatData
            ? readMvuPathValue(mvuStatData, binding.mvuPath, {
                name: binding.name,
                itemKey: binding.itemKey,
                holderId: binding.holderId,
                parsedItems: mvuParsedItems,
            })
            : { found: false, value: null };

        if (mvuRead.found) {
            const confirmedVal = mvuRead.value;
            bindingStatuses[fieldKey] = {
                fieldKey,
                authority: 'mvu',
                status: 'active',
                syncStatus: 'synced',
                value: confirmedVal,
                mvuPath: binding.mvuPath || '',
                mvuFloor: Number.isInteger(options.mvuFloor) ? options.mvuFloor : -1,
            };
            applyMvuOverlayValue(projection, binding, confirmedVal, 'synced', options.mvuFloor);
        } else {
            // MVU disconnected: show lastConfirmedValue + pending_sync, NEVER switch source to guess!
            const fallbackVal = binding.lastConfirmedValue !== undefined ? binding.lastConfirmedValue : null;
            bindingStatuses[fieldKey] = {
                fieldKey,
                authority: 'mvu',
                status: 'disconnected_pending_sync',
                syncStatus: 'disconnected_pending_sync',
                value: fallbackVal,
                lastConfirmedValue: fallbackVal,
                mvuPath: binding.mvuPath || '',
            };
            applyMvuOverlayValue(projection, binding, fallbackVal, 'disconnected_pending_sync', -1);
            mvuDisconnectedPending.push({
                id: makePendingId('MVU_DISCONNECTED', { operation: fieldKey }, binding.alignedBaselineRevision || 0),
                code: 'MVU_DISCONNECTED',
                fieldKey,
                status: 'pending',
                reason: `已绑定 MVU 字段「${binding.name || binding.currencyLabel || fieldKey}」（${binding.mvuPath || 'MVU'}）暂时掉线或缺失，当前保留上次确认值 ${fallbackVal === null ? '未知' : fallbackVal}（待同步），未切源猜算`,
                suggestion: '请恢复 MVU 变量或显式改绑主来源并对齐基线。',
            });
        }
    }

    const activePersistedPending = (ledger.pending || []).filter(p => {
        if (!p || p.status !== 'pending') return false;
        const fl = Number(p.source?.floor);
        if (Number.isInteger(fl) && fl >= 0 && fl > asOfFloor) return false;
        if (liveFloorMap && Number.isInteger(fl) && fl >= 0 && !isEventSourceActiveInLiveChat({ source: p.source }, liveFloorMap, { asOfFloor, validFloorsSet })) {
            return false;
        }
        return true;
    });

    // Pure recomputation of derived attributes across all actors after replay (guarantees zero reload stacking!)
    if (projection.actors && typeof projection.actors === 'object') {
        for (const actor of Object.values(projection.actors)) {
            recomputeActorDerivedAttributes(actor, projection.instances);
        }
    }

    return {
        revision: ledger.revision,
        asOfFloor,
        wallets: projection.wallets,
        stacks: projection.stacks,
        instances: projection.instances,
        loans: projection.loans,
        quests: projection.quests || {},
        actors: projection.actors || {},
        clocks: projection.clocks || {},
        templates: projection.templates || {},
        customEntities: projection.customEntities || {},
        locks: projection.locks || {},
        unknownPreserved: projection.unknownPreserved || {},
        bindings: activeBindings,
        bindingStatuses,
        appliedEventIds,
        skippedEventIds,
        recentChanges: recentChanges.slice(-20),
        pending: [...activePersistedPending, ...brokenDependencies, ...mvuDisconnectedPending],
        brokenDependencies,
        mvuDisconnectedPending,
    };
}

function applyMvuOverlayValue(projection, binding, value, syncStatus, mvuFloor) {
    const fieldKey = binding.fieldKey;
    const sourceMeta = Number.isInteger(mvuFloor) && mvuFloor >= 0
        ? { floor: mvuFloor, authority: 'mvu', mvuPath: binding.mvuPath || '' }
        : (binding.lastConfirmedSource || { floor: -1, authority: 'mvu', mvuPath: binding.mvuPath || '' });
    if (binding.kind === 'wallet' || fieldKey.startsWith('wallet:')) {
        const cur = hasOwn(projection.wallets, fieldKey) ? projection.wallets[fieldKey] : {};
        projection.wallets[fieldKey] = {
            fieldKey,
            holderId: binding.holderId || cur.holderId || DEFAULT_ACTOR,
            holderLabel: binding.holderLabel || cur.holderLabel || '主角',
            currencyId: binding.currencyId || cur.currencyId || 'gold',
            currencyLabel: binding.currencyLabel || cur.currencyLabel || '金币',
            unit: cur.unit || binding.currencyLabel || '金币',
            scale: cur.scale || 1,
            amount: value,
            authority: 'mvu',
            syncStatus,
            mvuPath: binding.mvuPath || '',
            lastSource: sourceMeta,
            updatedAt: binding.lastConfirmedAt || '',
        };
    } else if (binding.kind === 'stack' || fieldKey.startsWith('item:')) {
        const cur = hasOwn(projection.stacks, fieldKey) ? projection.stacks[fieldKey] : {};
        const itemKey = binding.itemKey || cur.itemKey || normalizeEntityKey(binding.name);
        projection.stacks[fieldKey] = {
            fieldKey,
            holderId: binding.holderId || cur.holderId || DEFAULT_ACTOR,
            holderLabel: binding.holderLabel || cur.holderLabel || '主角',
            containerId: binding.containerId || cur.containerId || DEFAULT_CONTAINER,
            containerLabel: binding.containerLabel || cur.containerLabel || '背包',
            itemKey,
            name: binding.name || cur.name || itemKey,
            unit: cur.unit || '',
            count: value,
            authority: 'mvu',
            syncStatus,
            mvuPath: binding.mvuPath || '',
            lastSource: sourceMeta,
            updatedAt: binding.lastConfirmedAt || '',
        };
    }
}

/**
 * Pure atomic transaction planner.
 * Computes the complete next ledger on a clone — NEVER mutates input `rawLedger`.
 * Caller MUST durably persist `nextLedger` before publishing it into live state!
 */
export function planAtomicEconomyCommit(rawLedger, inputEvent, context = {}) {
    const chatScope = String(context.chatScope || rawLedger?.chatScope || '').trim();
    const branch = String(context.branch || 'main').trim() || 'main';
    const userName = String(context.userName || '').trim();
    const nowIso = String(context.nowIso || new Date().toISOString());
    const ledger = normalizeEconomyLedger(rawLedger, { chatScope });

    // 1. Optimistic concurrency check on `baseRevision`
    if (inputEvent?.baseRevision !== undefined && inputEvent?.baseRevision !== null) {
        const expectedRev = Number(inputEvent.baseRevision);
        if (!Number.isSafeInteger(expectedRev) || expectedRev !== ledger.revision) {
            return {
                ok: false,
                status: 'rejected',
                code: 'REVISION_CONFLICT',
                retryable: true,
                reason: `并发修订冲突：请求基于修订 ${inputEvent.baseRevision}，当前已为修订 ${ledger.revision}`,
                suggestion: '请基于最新余额重新确认后再提交。',
                nextLedger: ledger,
                mutated: false,
            };
        }
    }

    // 2. Local authoritative source & idempotency key construction (model cannot forge source/opKey!)
    const srcInput = context.source && typeof context.source === 'object' ? context.source : (inputEvent?.source || {});
    const localSource = {
        floor: Number.isInteger(srcInput.floor) ? srcInput.floor : -1,
        messageId: String(srcInput.messageId || (Number.isInteger(srcInput.floor) && srcInput.floor >= 0 ? `floor:${srcInput.floor}` : 'manual')),
        swipeKey: String(srcInput.swipeKey ?? '0'),
        revision: String(srcInput.revision || ''),
        operation: String(srcInput.operation || inputEvent?.operation || `op-${ledger.nextSequence}`),
        ...(srcInput.spanHash ? { spanHash: String(srcInput.spanHash) } : {}),
        ...(srcInput.excerpt ? { excerpt: String(srcInput.excerpt).slice(0, 200) } : {}),
    };
    const opKey = makeOperationIdempotencyKey({
        chatScope,
        messageId: localSource.messageId,
        swipeKey: localSource.swipeKey,
        revision: localSource.revision,
        operation: localSource.operation,
    });
    const slotKey = makeOperationSlotKey({
        chatScope,
        messageId: localSource.messageId,
        swipeKey: localSource.swipeKey,
        operation: localSource.operation,
    });

    // 3. Exact idempotency check BEFORE any validation/mutation (D-02)
    const retractedSet = new Set(
        ledger.decisions
            .filter(d => d && (d.action === 'retract' || d.action === 'supersede'))
            .map(d => d.eventId),
    );
    const existingExact = ledger.events.find(ev => {
        if (ev.status !== 'confirmed' || retractedSet.has(ev.id)) return false;
        if (ev.opKey === opKey) return true;
        if (localSource.floor >= 0
            && localSource.revision
            && ev.scope?.chat === chatScope
            && Number(ev.source?.floor) === localSource.floor
            && String(ev.source?.swipeKey ?? '0') === localSource.swipeKey
            && String(ev.source?.revision || '') === localSource.revision
            && String(ev.source?.operation || '') === localSource.operation) {
            return true;
        }
        return false;
    });
    if (existingExact) {
        const currentProj = replayEconomyLedger(ledger, {
            chatScope,
            liveChat: context.liveChat,
            chronicleSources: context.chronicleSources,
            mvuStatData: context.mvuStatData,
            mvuParsedItems: context.mvuParsedItems,
            mvuAvailable: context.mvuAvailable,
            mvuFloor: context.mvuFloor,
        });
        return {
            ok: true,
            idempotent: true,
            status: 'confirmed',
            code: 'IDEMPOTENT_REPLAY',
            event: existingExact,
            projection: currentProj,
            nextLedger: ledger,
            mutated: false,
            receipt: {
                eventId: existingExact.id,
                opKey,
                revision: ledger.revision,
                status: 'idempotent_replay',
                summary: makeChangeSummary(existingExact),
            },
        };
    }

    // 4. Validate action structure, narrative modality & safe bounds
    const validated = validateEconomyActionInput(inputEvent, { userName });
    if (!validated.ok) {
        const pendingLedger = clone(ledger);
        const pendingRecord = {
            id: makePendingId(validated.code, localSource, pendingLedger.nextSequence),
            code: validated.code,
            reason: validated.reason,
            suggestion: validated.suggestion || '',
            status: validated.status === 'ignored' ? 'ignored' : (validated.status === 'rejected' ? 'rejected' : 'pending'),
            narrativeContext: validated.narrativeContext || 'current',
            action: String(inputEvent?.action || ''),
            args: sanitizePlainObject(inputEvent?.args || {}),
            source: localSource,
            createdAt: nowIso,
            resolvedAt: '',
        };
        let addedPending = false;
        if (pendingRecord.status === 'pending' && !pendingLedger.pending.some(p => p.id === pendingRecord.id)) {
            pendingLedger.pending = [...pendingLedger.pending.slice(-119), pendingRecord];
            pendingLedger.revision = ledger.revision + 1;
            addedPending = true;
        }
        pendingLedger.auditLog = [...pendingLedger.auditLog.slice(-79), {
            at: nowIso,
            status: pendingRecord.status,
            code: validated.code,
            action: pendingRecord.action,
            reason: validated.reason,
            source: localSource,
        }];
        return {
            ok: false,
            status: pendingRecord.status,
            code: validated.code,
            reason: validated.reason,
            suggestion: validated.suggestion || '',
            pendingRecord,
            nextLedger: pendingLedger,
            mutated: addedPending,
        };
    }

    const authority = ALLOWED_AUTHORITIES.includes(context.authority)
        ? context.authority
        : (ALLOWED_AUTHORITIES.includes(inputEvent?.authority) ? inputEvent.authority : 'story');
    const incomingOrigin = String(context.origin || inputEvent?.origin || 'story');

    // 4a. Privileged meta actions (`field_lock_set`, `template_apply`) require manual/host authority (P0-1)
    if ((validated.action === 'field_lock_set' || validated.action === 'template_apply')
        && incomingOrigin !== 'manual'
        && authority !== 'manual') {
        const auditLedger = clone(ledger);
        const reason = `仅允许玩家手动或宿主显式配置执行 ${validated.action}，禁止模型内联或自动事件擅自修改字段锁或规则模板`;
        auditLedger.auditLog = [...auditLedger.auditLog.slice(-79), {
            at: nowIso,
            status: 'rejected',
            code: 'MANUAL_AUTHORITY_REQUIRED',
            action: validated.action,
            reason,
            source: localSource,
        }];
        return {
            ok: false,
            status: 'rejected',
            code: 'MANUAL_AUTHORITY_REQUIRED',
            reason,
            suggestion: '请在剧情 App 或宿主配置中手动执行字段锁定或模板应用。',
            nextLedger: auditLedger,
            mutated: false,
        };
    }

    // 4b. Cross-source duplicate guard on the EXACT same (chatScope, messageId, swipeKey, revision):
    // If two DIFFERENT automatic extraction origins (`inline_proposal`, `prose_candidate`, `fact_proposal`)
    // report the exact same normalized action+actor+args on the same floor revision, treat as idempotent no-op
    // without blocking explicit manual/story commands or two same-origin distinct operations (`D-02`)!
    const EXTRACTION_ORIGINS = new Set(['inline_proposal', 'prose_candidate', 'fact_proposal']);
    const normalizedArgsSig = JSON.stringify(validated.args || {});
    const crossSourceDup = localSource.floor >= 0 && localSource.revision && EXTRACTION_ORIGINS.has(incomingOrigin)
        ? ledger.events.find(ev =>
            ev.status === 'confirmed'
            && !retractedSet.has(ev.id)
            && EXTRACTION_ORIGINS.has(ev.origin)
            && ev.origin !== incomingOrigin
            && ev.scope?.chat === chatScope
            && ev.source?.messageId === localSource.messageId
            && ev.source?.swipeKey === localSource.swipeKey
            && ev.source?.revision === localSource.revision
            && ev.action === validated.action
            && ev.actor === validated.actor
            && JSON.stringify(ev.args || {}) === normalizedArgsSig,
        )
        : null;
    if (crossSourceDup) {
        const currentProj = replayEconomyLedger(ledger, {
            chatScope,
            liveChat: context.liveChat,
            chronicleSources: context.chronicleSources,
            mvuStatData: context.mvuStatData,
            mvuParsedItems: context.mvuParsedItems,
            mvuAvailable: context.mvuAvailable,
            mvuFloor: context.mvuFloor,
        });
        return {
            ok: true,
            idempotent: true,
            crossSourceDeduped: true,
            status: 'confirmed',
            code: 'IDEMPOTENT_REPLAY',
            event: crossSourceDup,
            projection: currentProj,
            nextLedger: ledger,
            mutated: false,
            receipt: {
                eventId: crossSourceDup.id,
                opKey: crossSourceDup.opKey,
                revision: ledger.revision,
                status: 'idempotent_replay',
                summary: makeChangeSummary(crossSourceDup),
            },
        };
    }

    // 5. Check MVU field authority lock BEFORE applying story/prose mutation (D-06 / P1-3):
    // Skip the whole transaction ONLY when ALL target fields are owned by MVU;
    // half-bound compound transactions (e.g. story wallet + MVU item) proceed into per-side settlement.
    const targetKeys = Array.isArray(validated.targetFieldKeys) ? validated.targetFieldKeys : [];
    const allMvuLocked = targetKeys.length > 0 && targetKeys.every(fk => {
        const b = hasOwn(ledger.bindings, fk) ? ledger.bindings[fk] : null;
        return b && b.authority === 'mvu' && authority !== 'mvu' && validated.action !== 'rebind_baseline';
    });
    if (allMvuLocked) {
        const mvuLockedField = targetKeys[0];
        const currentProj = replayEconomyLedger(ledger, {
            chatScope,
            liveChat: context.liveChat,
            chronicleSources: context.chronicleSources,
            mvuStatData: context.mvuStatData,
            mvuParsedItems: context.mvuParsedItems,
            mvuAvailable: context.mvuAvailable,
            mvuFloor: context.mvuFloor,
        });
        const auditLedger = clone(ledger);
        auditLedger.auditLog = [...auditLedger.auditLog.slice(-79), {
            at: nowIso,
            status: 'skipped_by_authority',
            code: 'MVU_AUTHORITY_LOCKED',
            fieldKey: mvuLockedField,
            action: validated.action,
            reason: `字段 ${mvuLockedField} 已绑定 MVU 主来源，正文/剧情事件不重复扣减`,
            source: localSource,
        }];
        return {
            ok: true,
            skippedByAuthority: true,
            status: 'skipped_by_authority',
            code: 'MVU_AUTHORITY_LOCKED',
            fieldKey: mvuLockedField,
            reason: `字段 ${mvuLockedField} 已绑定 MVU 主来源，正文仅作说明不重复结算`,
            projection: currentProj,
            nextLedger: auditLedger,
            mutated: false,
        };
    }

    // 6. Transaction clone: supersede older revision for the SAME slot if the message was edited (P0-1)
    const nextLedger = clone(ledger);
    const prevSlotEvents = nextLedger.events.filter(ev => {
        if (ev.opKey === opKey || ev.status !== 'confirmed' || retractedSet.has(ev.id)) return false;
        if (ev.slotKey === slotKey) return true;
        if (localSource.floor >= 0
            && ev.scope?.chat === chatScope
            && Number(ev.source?.floor) === localSource.floor
            && String(ev.source?.swipeKey ?? '0') === localSource.swipeKey
            && String(ev.source?.operation || '') === localSource.operation) {
            return true;
        }
        return false;
    });
    for (const oldEv of prevSlotEvents) {
        const decSeq = nextLedger.nextSequence++;
        nextLedger.decisions.push({
            sequence: decSeq,
            floor: localSource.floor,
            eventId: oldEv.id,
            action: 'supersede',
            reason: '来源楼层正文已修订，撤销旧版本结算并重算',
            recordedAt: nowIso,
        });
        oldEv.status = 'superseded';
    }

    // 7. Replay up to current state on the transaction clone and test-apply the new event
    const preProjection = replayEconomyLedger(nextLedger, {
        chatScope,
        liveChat: context.liveChat,
        chronicleSources: context.chronicleSources,
        mvuStatData: context.mvuStatData,
        mvuParsedItems: context.mvuParsedItems,
        mvuAvailable: context.mvuAvailable,
        mvuFloor: context.mvuFloor,
    });

    const eventSeq = nextLedger.nextSequence++;
    const newEvent = {
        id: `eco-${eventSeq}`,
        sequence: eventSeq,
        opKey,
        slotKey,
        scope: { chat: chatScope, branch },
        source: localSource,
        origin: String(context.origin || inputEvent?.origin || 'story'),
        actor: validated.actor,
        actorLabel: validated.actorLabel,
        action: validated.action,
        args: validated.args,
        authority,
        status: 'confirmed',
        narrativeContext: 'current',
        recordedAt: nowIso,
    };

    const testProj = clone({
        wallets: preProjection.wallets,
        stacks: preProjection.stacks,
        instances: preProjection.instances,
        loans: preProjection.loans,
        quests: preProjection.quests || {},
        actors: preProjection.actors || {},
        clocks: preProjection.clocks || {},
        templates: preProjection.templates || {},
        customEntities: preProjection.customEntities || {},
        locks: preProjection.locks || {},
        unknownPreserved: preProjection.unknownPreserved || {},
    });

    try {
        applyEconomyEventToProjection(testProj, newEvent, nextLedger.bindings);
    } catch (error) {
        // ATOMIC FAILURE: neither wallet nor inventory mutates!
        const code = String(error?.code || 'BUSINESS_RULE_VIOLATION');
        const reason = String(error?.message || error || '业务校验失败');
        const suggestion = String(error?.suggestion || '请核对余额、存量或借条后再试。');
        const isPendingCode = code === 'UNKNOWN_INITIAL_VALUE';
        const failLedger = clone(ledger);
        const pendingRecord = {
            id: makePendingId(code, localSource, failLedger.nextSequence),
            code,
            reason,
            suggestion,
            status: isPendingCode ? 'pending' : 'rejected',
            narrativeContext: 'current',
            action: validated.action,
            args: validated.args,
            source: localSource,
            createdAt: nowIso,
            resolvedAt: '',
        };
        let addedPending = false;
        if (isPendingCode && !failLedger.pending.some(p => p.id === pendingRecord.id)) {
            failLedger.pending = [...failLedger.pending.slice(-119), pendingRecord];
            failLedger.revision = ledger.revision + 1;
            addedPending = true;
        }
        failLedger.auditLog = [...failLedger.auditLog.slice(-79), {
            at: nowIso,
            status: pendingRecord.status,
            code,
            action: validated.action,
            reason,
            source: localSource,
        }];
        return {
            ok: false,
            status: pendingRecord.status,
            code,
            reason,
            suggestion,
            pendingRecord,
            nextLedger: failLedger,
            mutated: addedPending,
        };
    }

    // 8. Commit validated event into the transaction clone (still unpublished until durable save!)
    nextLedger.events.push(newEvent);
    nextLedger.revision = ledger.revision + 1;

    // Update binding alignment revision if this was a rebind_baseline event
    if (validated.action === 'rebind_baseline') {
        const a = validated.args;
        const prevB = hasOwn(nextLedger.bindings, a.fieldKey) ? nextLedger.bindings[a.fieldKey] : null;
        nextLedger.bindings[a.fieldKey] = {
            ...(prevB || {}),
            fieldKey: a.fieldKey,
            kind: a.fieldKey.startsWith('wallet:') ? 'wallet' : a.fieldKey.startsWith('instance:') ? 'instance' : 'stack',
            authority: a.newAuthority,
            mvuPath: a.mvuPath || prevB?.mvuPath || '',
            holderId: a.holderId || prevB?.holderId || DEFAULT_ACTOR,
            holderLabel: a.holderLabel || prevB?.holderLabel || '主角',
            containerId: a.containerId || prevB?.containerId || DEFAULT_CONTAINER,
            containerLabel: a.containerLabel || prevB?.containerLabel || '背包',
            itemKey: a.itemKey || prevB?.itemKey || '',
            name: a.name || prevB?.name || '',
            currencyId: a.currencyId || prevB?.currencyId || '',
            currencyLabel: a.currencyLabel || prevB?.currencyLabel || '',
            lastConfirmedValue: a.value,
            lastConfirmedAt: nowIso,
            lastConfirmedSource: localSource,
            status: 'active',
            alignedBaselineRevision: eventSeq,
        };
    }

    const summary = makeChangeSummary(newEvent);
    nextLedger.auditLog = [...nextLedger.auditLog.slice(-79), {
        at: nowIso,
        status: 'confirmed',
        code: 'COMMITTED',
        eventId: newEvent.id,
        revision: nextLedger.revision,
        action: newEvent.action,
        summary,
        source: localSource,
    }];

    const finalProjection = replayEconomyLedger(nextLedger, {
        chatScope,
        liveChat: context.liveChat,
        chronicleSources: context.chronicleSources,
        mvuStatData: context.mvuStatData,
        mvuParsedItems: context.mvuParsedItems,
        mvuAvailable: context.mvuAvailable,
        mvuFloor: context.mvuFloor,
    });

    return {
        ok: true,
        idempotent: false,
        status: 'confirmed',
        code: 'COMMITTED',
        event: newEvent,
        projection: finalProjection,
        nextLedger,
        mutated: true,
        receipt: {
            eventId: newEvent.id,
            opKey,
            revision: nextLedger.revision,
            status: 'confirmed',
            summary,
        },
    };
}

/**
 * Plans a binding or rebinding of a field's primary authority (`mvu` / `story` / `manual`).
 * Switching away from `mvu` (or between authorities) requires explicit baseline alignment (`D-06`)
 * so no old pre-rebind events double-deduct or invent values.
 */
export function planEconomyAuthorityBinding(rawLedger, spec = {}, context = {}) {
    const chatScope = String(context.chatScope || rawLedger?.chatScope || '').trim();
    const nowIso = String(context.nowIso || new Date().toISOString());
    const ledger = normalizeEconomyLedger(rawLedger, { chatScope });

    const fieldKey = String(spec.fieldKey || '').trim();
    const newAuthority = ALLOWED_AUTHORITIES.includes(spec.authority) ? spec.authority : '';
    const bindingTokens = [
        fieldKey,
        spec.mvuPath,
        spec.holderId,
        spec.holderLabel,
        spec.containerId,
        spec.containerLabel,
        spec.itemKey,
        spec.name,
        spec.currencyId,
        spec.currencyLabel,
    ];
    if (!fieldKey || !newAuthority || hasDangerousKeys(spec) || bindingTokens.some(v => isDangerousToken(v))) {
        return {
            ok: false,
            code: 'INVALID_BINDING',
            reason: '必须提供安全有效的 fieldKey 和主来源类型（mvu / story / manual）',
            nextLedger: ledger,
        };
    }

    const existing = hasOwn(ledger.bindings, fieldKey) ? ledger.bindings[fieldKey] : null;
    const prevAuthority = existing?.authority || 'story';

    // Binding to MVU: read current MVU value (read-only!) to record initial `lastConfirmedValue`
    if (newAuthority === 'mvu') {
        const mvuPath = String(spec.mvuPath || existing?.mvuPath || '').trim();
        const mvuRead = context.mvuAvailable !== false && context.mvuStatData
            ? readMvuPathValue(context.mvuStatData, mvuPath, {
                name: spec.name || existing?.name || '',
                itemKey: spec.itemKey || existing?.itemKey || '',
                holderId: spec.holderId || existing?.holderId || DEFAULT_ACTOR,
                parsedItems: context.mvuParsedItems,
            })
            : { found: false, value: null };

        const nextLedger = clone(ledger);
        const seq = nextLedger.nextSequence++;
        const confirmedVal = mvuRead.found
            ? mvuRead.value
            : (spec.lastConfirmedValue !== undefined ? parseSafeNonNegInt(spec.lastConfirmedValue) : (existing?.lastConfirmedValue ?? null));
        nextLedger.bindings[fieldKey] = {
            fieldKey,
            kind: spec.kind || (fieldKey.startsWith('wallet:') ? 'wallet' : fieldKey.startsWith('instance:') ? 'instance' : 'stack'),
            authority: 'mvu',
            mvuPath,
            holderId: String(spec.holderId || existing?.holderId || DEFAULT_ACTOR),
            holderLabel: normalizeEntityToken(spec.holderLabel || existing?.holderLabel, '主角'),
            containerId: String(spec.containerId || existing?.containerId || DEFAULT_CONTAINER),
            containerLabel: normalizeEntityToken(spec.containerLabel || existing?.containerLabel, '背包'),
            itemKey: String(spec.itemKey || existing?.itemKey || normalizeEntityKey(spec.name)),
            name: normalizeEntityToken(spec.name || existing?.name, ''),
            currencyId: String(spec.currencyId || existing?.currencyId || ''),
            currencyLabel: normalizeEntityToken(spec.currencyLabel || existing?.currencyLabel, ''),
            lastConfirmedValue: confirmedVal,
            lastConfirmedAt: mvuRead.found ? nowIso : (existing?.lastConfirmedAt || ''),
            lastConfirmedSource: mvuRead.found
                ? { floor: Number.isInteger(context.mvuFloor) ? context.mvuFloor : -1, authority: 'mvu', mvuPath }
                : (existing?.lastConfirmedSource || null),
            status: mvuRead.found ? 'active' : 'disconnected_pending_sync',
            alignedBaselineRevision: seq,
        };
        nextLedger.revision = ledger.revision + 1;
        nextLedger.auditLog = [...nextLedger.auditLog.slice(-79), {
            at: nowIso,
            status: 'confirmed',
            code: 'BOUND_TO_MVU',
            fieldKey,
            mvuPath,
            confirmedValue: confirmedVal,
            summary: `字段 ${fieldKey} 已绑定 MVU 主来源（${mvuPath || '自动匹配'}），当前值 ${confirmedVal === null ? '未知' : confirmedVal}`,
        }];
        return {
            ok: true,
            code: 'BOUND_TO_MVU',
            binding: nextLedger.bindings[fieldKey],
            nextLedger,
            mutated: true,
        };
    }

    // Rebinding away from MVU (or changing authority) -> REQUIRE explicit baseline alignment!
    const hasExplicitAlign = spec.alignValue !== undefined || spec.alignToLastConfirmed === true;
    if (prevAuthority !== newAuthority && !hasExplicitAlign) {
        return {
            ok: false,
            code: 'BASELINE_ALIGNMENT_REQUIRED',
            reason: `将字段 ${fieldKey} 从 ${prevAuthority} 改绑到 ${newAuthority} 时必须显式对齐基线数值（alignValue 或 alignToLastConfirmed）`,
            suggestion: '请确认切换瞬间的基线数量，防止旧记录重算或重扣。',
            nextLedger: ledger,
        };
    }

    let alignedVal = null;
    if (spec.alignValue !== undefined) {
        alignedVal = spec.alignValue === null ? null : parseSafeNonNegInt(spec.alignValue);
        if (spec.alignValue !== null && alignedVal === null) {
            return {
                ok: false,
                code: 'INVALID_AMOUNT',
                reason: '对齐基线值必须为非负安全整数或 null（未知）',
                nextLedger: ledger,
            };
        }
    } else if (spec.alignToLastConfirmed === true) {
        const liveRead = prevAuthority === 'mvu' && context.mvuAvailable !== false && context.mvuStatData
            ? readMvuPathValue(context.mvuStatData, existing?.mvuPath || spec.mvuPath || '', {
                name: existing?.name || spec.name || '',
                itemKey: existing?.itemKey || spec.itemKey || '',
                holderId: existing?.holderId || spec.holderId || DEFAULT_ACTOR,
                parsedItems: context.mvuParsedItems,
            })
            : { found: false, value: null };
        alignedVal = liveRead.found ? liveRead.value : (existing?.lastConfirmedValue ?? null);
    }

    return planAtomicEconomyCommit(ledger, {
        action: 'rebind_baseline',
        actor: spec.holderId || existing?.holderId || DEFAULT_ACTOR,
        authority: newAuthority,
        args: {
            fieldKey,
            newAuthority,
            prevAuthority,
            value: alignedVal,
            mvuPath: spec.mvuPath ?? existing?.mvuPath ?? '',
            holderId: spec.holderId || existing?.holderId || DEFAULT_ACTOR,
            holderLabel: spec.holderLabel || existing?.holderLabel || '主角',
            containerId: spec.containerId || existing?.containerId || DEFAULT_CONTAINER,
            containerLabel: spec.containerLabel || existing?.containerLabel || '背包',
            itemKey: spec.itemKey || existing?.itemKey || normalizeEntityKey(spec.name),
            name: spec.name || existing?.name || '',
            currencyId: spec.currencyId || existing?.currencyId || '',
            currencyLabel: spec.currencyLabel || existing?.currencyLabel || '',
        },
    }, {
        ...context,
        origin: 'rebind_baseline',
        authority: newAuthority,
        source: {
            floor: Number.isInteger(context.currentFloor) ? context.currentFloor : -1,
            messageId: 'rebind',
            swipeKey: '',
            revision: '',
            operation: `rebind:${fieldKey}:${ledger.nextSequence}`,
        },
    });
}

/**
 * Syncs `lastConfirmedValue` onto active MVU bindings whenever a live MVU snapshot is observed
 * (pure function returning `{ ledger, mutated }` — never writes to external MVU!).
 */
export function syncMvuBindingSnapshots(rawLedger, { mvuStatData = null, mvuParsedItems = null, mvuFloor = -1, mvuAvailable = true, nowIso = '' } = {}) {
    const ledger = normalizeEconomyLedger(rawLedger);
    const bindings = ledger.bindings || {};
    let mutated = false;
    let nextLedger = ledger;
    const stamp = nowIso || new Date().toISOString();

    for (const [fieldKey, b] of Object.entries(bindings)) {
        if (!b || b.authority !== 'mvu') continue;
        const read = mvuAvailable && mvuStatData
            ? readMvuPathValue(mvuStatData, b.mvuPath, {
                name: b.name,
                itemKey: b.itemKey,
                holderId: b.holderId,
                parsedItems: mvuParsedItems,
            })
            : { found: false, value: null };
        if (read.found) {
            if (b.lastConfirmedValue !== read.value || b.status !== 'active' || b.lastConfirmedSource?.floor !== mvuFloor) {
                if (!mutated) { nextLedger = clone(ledger); mutated = true; }
                nextLedger.bindings[fieldKey] = {
                    ...nextLedger.bindings[fieldKey],
                    lastConfirmedValue: read.value,
                    lastConfirmedAt: stamp,
                    lastConfirmedSource: { floor: mvuFloor, authority: 'mvu', mvuPath: b.mvuPath || '' },
                    status: 'active',
                };
            }
        } else if (b.status !== 'disconnected_pending_sync') {
            if (!mutated) { nextLedger = clone(ledger); mutated = true; }
            nextLedger.bindings[fieldKey] = {
                ...nextLedger.bindings[fieldKey],
                status: 'disconnected_pending_sync',
            };
        }
    }
    return { ledger: nextLedger, mutated };
}

/**
 * Plans retraction of a previously confirmed event. Replay automatically detects any downstream
 * transactions that depended on the retracted inflow and marks them `BROKEN_HISTORY_DEPENDENCY`.
 */
export function planEconomyRetraction(rawLedger, eventId, { reason = '用户撤销', floor = -1, nowIso = '', chatScope = '', liveChat = null, chronicleSources = null } = {}) {
    const ledger = normalizeEconomyLedger(rawLedger, { chatScope: chatScope || rawLedger?.chatScope || '' });
    const target = ledger.events.find(ev => ev.id === eventId);
    if (!target) {
        return { ok: false, code: 'EVENT_NOT_FOUND', reason: `未找到结算记录：${eventId}`, nextLedger: ledger, mutated: false };
    }
    const alreadyRetracted = target.status === 'retracted' || ledger.decisions.some(d => d.eventId === eventId && d.action === 'retract');
    if (alreadyRetracted) {
        return { ok: true, idempotent: true, code: 'ALREADY_RETRACTED', nextLedger: ledger, mutated: false };
    }
    const nextLedger = clone(ledger);
    const decSeq = nextLedger.nextSequence++;
    const stamp = nowIso || new Date().toISOString();
    nextLedger.decisions.push({
        sequence: decSeq,
        floor: Number.isInteger(floor) ? floor : -1,
        eventId,
        action: 'retract',
        reason: String(reason || '用户撤销').slice(0, 240),
        recordedAt: stamp,
    });
    const evInNext = nextLedger.events.find(ev => ev.id === eventId);
    if (evInNext) evInNext.status = 'retracted';
    nextLedger.revision = ledger.revision + 1;
    nextLedger.auditLog = [...nextLedger.auditLog.slice(-79), {
        at: stamp,
        status: 'retracted',
        code: 'RETRACTED',
        eventId,
        revision: nextLedger.revision,
        reason: String(reason || '用户撤销'),
    }];
    const projection = replayEconomyLedger(nextLedger, { chatScope: nextLedger.chatScope, liveChat, chronicleSources });
    return {
        ok: true,
        code: 'RETRACTED',
        nextLedger,
        projection,
        mutated: true,
    };
}

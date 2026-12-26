/**
 * Phase E2 — Deterministic Equipment Instances, Slot Rules, Weight/Stamina Constraints,
 * and Pure Recomputed Derived Attributes.
 *
 * Pure module: zero DOM, zero network, zero regex lookbehinds.
 * Guarantees:
 * - Two same-name equipment items remain strictly distinct by `instanceId`.
 * - `baseAttributes` are strictly separated from `derivedAttributes`.
 * - `derivedAttributes` and `equipWeight` are ALWAYS recomputed from scratch
 *   (`baseAttributes + sum(equipped modifiers) + sum(active status modifiers)`),
 *   so reload / refresh / repeated equip-unequip can NEVER stack or drift.
 * - Enforces slot compatibility, slot conflict (unless explicit `replace: true`),
 *   carry-weight limit (`carryLimit`), and attribute min/max constraints (`staminaMax`, etc.)
 *   atomically on the transaction clone.
 */

import {
    DEFAULT_ACTOR,
    EQUIPMENT_ACTIONS,
    hasDangerousKeys,
    hasOwn,
    isDangerousToken,
    makeInstanceFieldKey,
    normalizeActorToken,
    normalizeEntityToken,
    parseSafeNonNegInt,
    parseSafeSignedInt,
    safeAddInt,
    sanitizePlainObject,
} from './schema.js';

export { EQUIPMENT_ACTIONS };

export function normalizeAttributeMap(raw, { allowNegative = false } = {}) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const [k, v] of Object.entries(raw)) {
        const key = normalizeEntityToken(k, '');
        if (!key || isDangerousToken(key)) continue;
        const parsed = allowNegative ? parseSafeSignedInt(v) : parseSafeNonNegInt(v);
        if (parsed !== null) out[key] = parsed;
    }
    return out;
}

export function normalizeActorConstraints(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { min: {}, max: {} };
    }
    const min = {};
    const max = {};
    if (raw.min && typeof raw.min === 'object' && !Array.isArray(raw.min)) {
        for (const [k, v] of Object.entries(raw.min)) {
            const key = normalizeEntityToken(k, '');
            const num = parseSafeSignedInt(v);
            if (key && !isDangerousToken(key) && num !== null) min[key] = num;
        }
    }
    if (raw.max && typeof raw.max === 'object' && !Array.isArray(raw.max)) {
        for (const [k, v] of Object.entries(raw.max)) {
            const key = normalizeEntityToken(k, '');
            const num = parseSafeSignedInt(v);
            if (key && !isDangerousToken(key) && num !== null) max[key] = num;
        }
    }
    if (raw.carryLimit !== undefined && raw.carryLimit !== null) {
        const lim = parseSafeNonNegInt(raw.carryLimit);
        if (lim !== null) max.equipWeight = lim;
    }
    if (raw.minStaminaMax !== undefined && raw.minStaminaMax !== null) {
        const ms = parseSafeNonNegInt(raw.minStaminaMax);
        if (ms !== null) min.staminaMax = ms;
    }
    return { min, max };
}

export function ensureActorRecord(projection, actorId, actorLabel = '主角') {
    if (!projection.actors || typeof projection.actors !== 'object') projection.actors = {};
    if (!hasOwn(projection.actors, actorId)) {
        projection.actors[actorId] = {
            id: actorId,
            label: normalizeEntityToken(actorLabel, actorId === DEFAULT_ACTOR ? '主角' : actorId),
            baseAttributes: {},
            derivedAttributes: {},
            constraints: { min: {}, max: {} },
            equipped: {},
            equipWeight: 0,
            resources: {},
            skills: {},
            statuses: {},
            lastSource: null,
            updatedAt: '',
        };
    } else if (actorLabel && projection.actors[actorId].label !== actorLabel && actorId !== DEFAULT_ACTOR) {
        projection.actors[actorId].label = normalizeEntityToken(actorLabel, projection.actors[actorId].label);
    }
    return projection.actors[actorId];
}

/**
 * Pure scratch recomputation of an actor's derived attributes and total equipped weight.
 * Never mutates `baseAttributes`; mathematically guarantees zero stacking on reload or re-equip.
 */
export function recomputeActorDerivedAttributes(actor, instances = {}) {
    if (!actor || typeof actor !== 'object') return null;
    const base = actor.baseAttributes && typeof actor.baseAttributes === 'object' ? actor.baseAttributes : {};
    const derived = {};
    for (const [k, v] of Object.entries(base)) {
        if (isDangerousToken(k)) continue;
        if (Number.isSafeInteger(v)) derived[k] = v;
    }

    let equipWeight = 0;
    const activeEquipped = {};
    for (const [slot, instanceId] of Object.entries(actor.equipped || {})) {
        if (isDangerousToken(slot) || !instanceId || !hasOwn(instances, instanceId)) continue;
        const inst = instances[instanceId];
        if (!inst || inst.status === 'destroyed' || inst.equippedBy !== actor.id || inst.equippedSlot !== slot) continue;
        activeEquipped[slot] = instanceId;
        const w = parseSafeNonNegInt(inst.weight) ?? 0;
        const nextW = safeAddInt(equipWeight, w);
        equipWeight = nextW !== null ? nextW : equipWeight;
        for (const [statKey, delta] of Object.entries(inst.modifiers || {})) {
            if (isDangerousToken(statKey) || !Number.isSafeInteger(delta)) continue;
            const prev = Number.isSafeInteger(derived[statKey]) ? derived[statKey] : 0;
            const sum = safeAddInt(prev, delta);
            if (sum !== null) derived[statKey] = sum;
        }
    }

    for (const st of Object.values(actor.statuses || {})) {
        if (!st || st.active === false) continue;
        for (const [statKey, delta] of Object.entries(st.modifiers || {})) {
            if (isDangerousToken(statKey) || !Number.isSafeInteger(delta)) continue;
            const prev = Number.isSafeInteger(derived[statKey]) ? derived[statKey] : 0;
            const sum = safeAddInt(prev, delta);
            if (sum !== null) derived[statKey] = sum;
        }
    }

    actor.equipped = activeEquipped;
    actor.derivedAttributes = derived;
    actor.equipWeight = equipWeight;
    return { derivedAttributes: derived, equipWeight };
}

export function validateActorDerivedConstraints(actor, { fail }) {
    const derived = actor.derivedAttributes || {};
    const constraints = actor.constraints || { min: {}, max: {} };
    const carryLimit = hasOwn(derived, 'carryLimit')
        ? derived.carryLimit
        : (hasOwn(constraints.max || {}, 'equipWeight') ? constraints.max.equipWeight : null);

    if (carryLimit !== null && carryLimit !== undefined && actor.equipWeight > carryLimit) {
        fail(
            'OVER_CARRY_LIMIT',
            `${actor.label}穿戴装备总负重 ${actor.equipWeight} 超过负重上限 ${carryLimit}`,
            '请先卸下部分重装或提高负重上限后再装备。',
        );
    }

    if (hasOwn(actor.baseAttributes || {}, 'staminaMax') || hasOwn(derived, 'staminaMax')) {
        const minStaminaMax = hasOwn(constraints.min || {}, 'staminaMax') ? constraints.min.staminaMax : 1;
        if (derived.staminaMax < minStaminaMax) {
            fail(
                'ATTRIBUTE_CONSTRAINT_VIOLATED',
                `${actor.label}装备后体力上限（staminaMax=${derived.staminaMax}）低于规则下限 ${minStaminaMax}`,
                '无法执行会使体力上限跌破下限的装备变动。',
            );
        }
        if (hasOwn(constraints.max || {}, 'staminaMax') && derived.staminaMax > constraints.max.staminaMax) {
            fail(
                'ATTRIBUTE_CONSTRAINT_VIOLATED',
                `${actor.label}装备后体力上限（staminaMax=${derived.staminaMax}）超过规则上限 ${constraints.max.staminaMax}`,
                '请检查装备属性或规则上限。',
            );
        }
    }

    for (const [k, minVal] of Object.entries(constraints.min || {})) {
        if (k === 'staminaMax') continue;
        if (hasOwn(derived, k) && derived[k] < minVal) {
            fail(
                'ATTRIBUTE_CONSTRAINT_VIOLATED',
                `${actor.label}属性 ${k} 变动后为 ${derived[k]}，低于规则下限 ${minVal}`,
                '该装备变动违反属性下限规则，整组未生效。',
            );
        }
    }
    for (const [k, maxVal] of Object.entries(constraints.max || {})) {
        if (k === 'equipWeight' || k === 'staminaMax') continue;
        if (hasOwn(derived, k) && derived[k] > maxVal) {
            fail(
                'ATTRIBUTE_CONSTRAINT_VIOLATED',
                `${actor.label}属性 ${k} 变动后为 ${derived[k]}，超过规则上限 ${maxVal}`,
                '该装备变动违反属性上限规则，整组未生效。',
            );
        }
    }
}

export function validateEquipmentActionInput(action, input, rawArgs, { userName = '' } = {}) {
    const actorInfo = normalizeActorToken(input.actor ?? rawArgs.actor ?? rawArgs.holder ?? DEFAULT_ACTOR, userName);

    if (action === 'actor_stats_init' || action === 'actor_stats_set') {
        const rawAttrs = rawArgs.baseAttributes ?? rawArgs.attributes ?? rawArgs.stats;
        if (!rawAttrs || typeof rawAttrs !== 'object' || Array.isArray(rawAttrs) || hasDangerousKeys(rawAttrs)) {
            return { ok: false, status: 'pending', code: 'INVALID_ARGS', reason: '缺少有效的基础属性表（baseAttributes）', suggestion: '请提供键值对形式的整数基础属性。' };
        }
        const baseAttributes = {};
        for (const [k, v] of Object.entries(rawAttrs)) {
            const key = normalizeEntityToken(k, '');
            if (!key || isDangerousToken(key)) {
                return { ok: false, status: 'rejected', code: 'UNSAFE_PAYLOAD', reason: `非法属性键名：${k}`, suggestion: '' };
            }
            const parsed = parseSafeSignedInt(v);
            if (parsed === null) {
                return { ok: false, status: 'pending', code: 'INVALID_AMOUNT', reason: `属性 ${key} 必须为安全整数`, suggestion: '' };
            }
            baseAttributes[key] = parsed;
        }
        if (!Object.keys(baseAttributes).length) {
            return { ok: false, status: 'pending', code: 'INVALID_ARGS', reason: '基础属性表为空', suggestion: '' };
        }
        const constraints = rawArgs.constraints && typeof rawArgs.constraints === 'object'
            ? normalizeActorConstraints(rawArgs.constraints)
            : null;
        return {
            ok: true,
            action,
            actor: actorInfo.id,
            actorLabel: actorInfo.label,
            args: {
                actorId: actorInfo.id,
                actorLabel: actorInfo.label,
                baseAttributes,
                ...(constraints ? { constraints } : {}),
                merge: rawArgs.merge !== false && action === 'actor_stats_set',
                overrideLock: rawArgs.overrideLock === true,
            },
            targetFieldKeys: [`actor:${actorInfo.id}:stats`],
        };
    }

    if (action === 'equip_item') {
        const instanceId = normalizeEntityToken(rawArgs.instanceId, '');
        if (!instanceId || isDangerousToken(instanceId)) {
            return { ok: false, status: 'pending', code: 'INVALID_ARGS', reason: '装备操作必须指定唯一实例 instanceId（同名装备必须按实例区分）', suggestion: '请提供具体的装备 instanceId。' };
        }
        const slot = normalizeEntityToken(rawArgs.slot ?? rawArgs.equipSlot ?? '', '');
        if (slot && isDangerousToken(slot)) {
            return { ok: false, status: 'rejected', code: 'UNSAFE_PAYLOAD', reason: '装备槽位名称包含危险键', suggestion: '' };
        }
        return {
            ok: true,
            action,
            actor: actorInfo.id,
            actorLabel: actorInfo.label,
            args: {
                actorId: actorInfo.id,
                actorLabel: actorInfo.label,
                instanceId,
                slot,
                replace: rawArgs.replace === true,
                overrideLock: rawArgs.overrideLock === true,
            },
            targetFieldKeys: [makeInstanceFieldKey(instanceId), `actor:${actorInfo.id}:equip`],
        };
    }

    if (action === 'unequip_item') {
        const instanceId = normalizeEntityToken(rawArgs.instanceId, '');
        const slot = normalizeEntityToken(rawArgs.slot ?? rawArgs.equipSlot ?? '', '');
        if (!instanceId && !slot) {
            return { ok: false, status: 'pending', code: 'INVALID_ARGS', reason: '卸下装备必须指定 instanceId 或 slot', suggestion: '' };
        }
        if ((instanceId && isDangerousToken(instanceId)) || (slot && isDangerousToken(slot))) {
            return { ok: false, status: 'rejected', code: 'UNSAFE_PAYLOAD', reason: '装备标识包含危险键', suggestion: '' };
        }
        return {
            ok: true,
            action,
            actor: actorInfo.id,
            actorLabel: actorInfo.label,
            args: {
                actorId: actorInfo.id,
                actorLabel: actorInfo.label,
                instanceId,
                slot,
                overrideLock: rawArgs.overrideLock === true,
            },
            targetFieldKeys: instanceId ? [makeInstanceFieldKey(instanceId)] : [`actor:${actorInfo.id}:equip`],
        };
    }

    return { ok: false, status: 'rejected', code: 'UNSUPPORTED_ACTION', reason: `未知装备/属性动作：${action}`, suggestion: '' };
}

export function applyEquipmentEventToProjection(projection, event, { fail, isLocked = null }) {
    const a = event.args || {};
    const src = event.source ? sanitizePlainObject(event.source) : null;
    const now = event.recordedAt || '';

    const isManual = event.origin === 'manual' || event.authority === 'manual';
    const checkLock = fieldKey => {
        if (typeof isLocked === 'function' && isLocked(fieldKey) && !isManual) {
            fail('FIELD_LOCKED', `字段 ${fieldKey} 已手动锁定，自动事件不能覆盖`, '请先解锁或手动更正。');
        }
    };

    if (event.action === 'actor_stats_init' || event.action === 'actor_stats_set') {
        checkLock(`actor:${a.actorId}:stats`);
        const actor = ensureActorRecord(projection, a.actorId, a.actorLabel);
        actor.baseAttributes = a.merge
            ? { ...actor.baseAttributes, ...a.baseAttributes }
            : { ...a.baseAttributes };
        if (a.constraints) {
            actor.constraints = {
                min: { ...(actor.constraints?.min || {}), ...(a.constraints.min || {}) },
                max: { ...(actor.constraints?.max || {}), ...(a.constraints.max || {}) },
            };
        }
        recomputeActorDerivedAttributes(actor, projection.instances);
        validateActorDerivedConstraints(actor, { fail });
        actor.lastSource = src;
        actor.updatedAt = now;
        return { skippedByAuthority: false };
    }

    if (event.action === 'equip_item') {
        checkLock(`actor:${a.actorId}:equip`);
        checkLock(makeInstanceFieldKey(a.instanceId));
        if (!hasOwn(projection.instances, a.instanceId)) {
            fail('INSTANCE_NOT_FOUND', `未找到装备实例：${a.instanceId}`, '请先登记或获取该装备实例。');
        }
        const inst = projection.instances[a.instanceId];
        if (inst.status === 'destroyed') {
            fail('ITEM_DESTROYED', `装备「${inst.name}」（${inst.id}）已损坏销毁，无法装备`, '');
        }
        if (inst.loan) {
            fail('ACTIVE_LOAN_BLOCKS_EQUIP', `装备「${inst.name}」处于借用中（借条 ${inst.loan.id}），不可直接装备`, '');
        }
        if (inst.holderId !== a.actorId) {
            fail('HOLDER_MISMATCH', `装备「${inst.name}」当前由 ${inst.holderLabel} 持有，${a.actorLabel}无法穿戴`, '');
        }
        const targetSlot = a.slot || inst.equipSlot || '';
        if (!targetSlot) {
            fail('EQUIP_SLOT_REQUIRED', `物品「${inst.name}」未声明可装备槽位（equipSlot）`, '请确认该物品属于可穿戴装备。');
        }
        if (inst.equipSlot && a.slot && inst.equipSlot !== a.slot) {
            fail('EQUIP_SLOT_MISMATCH', `装备「${inst.name}」所属槽位为 ${inst.equipSlot}，不能装备到 ${a.slot}`, '请装备到匹配的槽位。');
        }
        if (inst.equippedBy) {
            if (inst.equippedBy === a.actorId && inst.equippedSlot === targetSlot) {
                fail('ALREADY_EQUIPPED', `装备「${inst.name}」（${inst.id}）已穿戴在 ${targetSlot} 槽位，拒绝重复穿戴叠加`, '');
            }
            fail('ALREADY_EQUIPPED_ELSEWHERE', `装备「${inst.name}」（${inst.id}）当前已穿戴在 ${inst.equippedBy}/${inst.equippedSlot}`, '请先卸下后再更换槽位。');
        }

        const actor = ensureActorRecord(projection, a.actorId, a.actorLabel);
        const occupiedId = hasOwn(actor.equipped, targetSlot) ? actor.equipped[targetSlot] : '';
        if (occupiedId && occupiedId !== inst.id) {
            if (!a.replace) {
                const occInst = hasOwn(projection.instances, occupiedId) ? projection.instances[occupiedId] : null;
                fail(
                    'EQUIP_SLOT_CONFLICT',
                    `${actor.label}的 ${targetSlot} 槽位已被「${occInst?.name || occupiedId}」（${occupiedId}）占用`,
                    '请先卸下原装备或显式使用 replace: true 执行换装。',
                );
            }
            checkLock(makeInstanceFieldKey(occupiedId));
            if (hasOwn(projection.instances, occupiedId)) {
                projection.instances[occupiedId].equippedBy = '';
                projection.instances[occupiedId].equippedSlot = '';
                projection.instances[occupiedId].lastSource = src;
                projection.instances[occupiedId].updatedAt = now;
            }
        }

        inst.equippedBy = actor.id;
        inst.equippedSlot = targetSlot;
        if (!inst.equipSlot) inst.equipSlot = targetSlot;
        inst.lastSource = src;
        inst.updatedAt = now;
        actor.equipped[targetSlot] = inst.id;

        recomputeActorDerivedAttributes(actor, projection.instances);
        validateActorDerivedConstraints(actor, { fail });
        actor.lastSource = src;
        actor.updatedAt = now;
        return { skippedByAuthority: false };
    }

    if (event.action === 'unequip_item') {
        checkLock(`actor:${a.actorId}:equip`);
        const actor = ensureActorRecord(projection, a.actorId, a.actorLabel);
        let inst = null;
        let slot = a.slot || '';
        if (a.instanceId) {
            if (!hasOwn(projection.instances, a.instanceId)) {
                fail('INSTANCE_NOT_FOUND', `未找到装备实例：${a.instanceId}`, '');
            }
            inst = projection.instances[a.instanceId];
            if (inst.equippedBy !== actor.id || !inst.equippedSlot) {
                fail('NOT_EQUIPPED', `装备「${inst.name}」（${inst.id}）当前未由 ${actor.label} 穿戴`, '');
            }
            slot = inst.equippedSlot;
        } else {
            const occId = hasOwn(actor.equipped, slot) ? actor.equipped[slot] : '';
            if (!occId || !hasOwn(projection.instances, occId)) {
                fail('NOT_EQUIPPED', `${actor.label}的 ${slot} 槽位当前为空`, '');
            }
            inst = projection.instances[occId];
        }
        checkLock(makeInstanceFieldKey(inst.id));
        inst.equippedBy = '';
        inst.equippedSlot = '';
        inst.lastSource = src;
        inst.updatedAt = now;
        delete actor.equipped[slot];

        recomputeActorDerivedAttributes(actor, projection.instances);
        validateActorDerivedConstraints(actor, { fail });
        actor.lastSource = src;
        actor.updatedAt = now;
        return { skippedByAuthority: false };
    }

    fail('UNSUPPORTED_ACTION', `未知装备/属性动作：${event.action}`, '');
    return { skippedByAuthority: false };
}

export function describeEquipmentChange(event) {
    const a = event.args || {};
    const fl = Number.isInteger(event.source?.floor) && event.source.floor >= 0 ? `第 ${event.source.floor} 楼` : '手动/初始化';
    switch (event.action) {
        case 'actor_stats_init':
        case 'actor_stats_set':
            return `更新 ${a.actorLabel || '主角'} 基础属性（${fl}）`;
        case 'equip_item':
            return `${a.actorLabel || '主角'}${a.replace ? '换装' : '穿戴'}实例 ${a.instanceId}${a.slot ? `（${a.slot}）` : ''}（${fl}）`;
        case 'unequip_item':
            return `${a.actorLabel || '主角'}卸下装备 ${a.instanceId || a.slot}（${fl}）`;
        default:
            return `${event.action}（${fl}）`;
    }
}

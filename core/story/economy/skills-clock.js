/**
 * Phase E3 — Deterministic Skills, Resources, Timed Status Effects, and Explicit Game Clocks.
 *
 * Pure module: zero DOM, zero network, zero regex lookbehinds.
 * Guarantees:
 * - Game clocks advance ONLY via explicit `clock_advance` events — NEVER via wall-clock `Date.now()`,
 *   OOC messages, or chat message counts.
 * - Skill usage validates known status, cooldown == 0, clock existence, and resource sufficiency
 *   BEFORE mutating anything on the transaction clone (strict atomicity).
 * - Advancing a named clock decrements ONLY cooldowns, active statuses, and quest deadlines bound
 *   to THAT `clockId`, deactivating expired statuses and recomputing actor `derivedAttributes` from scratch.
 * - Forgetting a skill blocks further usage while remaining 100% reversible via rollback/replay.
 */

import {
    DEFAULT_ACTOR,
    SKILL_CLOCK_ACTIONS,
    hasDangerousKeys,
    hasOwn,
    isDangerousToken,
    normalizeActorToken,
    normalizeEntityKey,
    normalizeEntityToken,
    parseSafeNonNegInt,
    parseSafePositiveInt,
    parseSafeSignedInt,
    safeAddInt,
    sanitizePlainObject,
} from './schema.js';
import {
    ensureActorRecord,
    recomputeActorDerivedAttributes,
    validateActorDerivedConstraints,
} from './equipment.js';

export { SKILL_CLOCK_ACTIONS };

function parseModifiersStrict(raw) {
    if (raw === undefined || raw === null) return { ok: true, modifiers: {} };
    if (typeof raw !== 'object' || Array.isArray(raw) || hasDangerousKeys(raw)) {
        return { ok: false, code: 'UNSAFE_PAYLOAD', reason: '属性修正（modifiers）格式非法' };
    }
    const modifiers = {};
    for (const [k, v] of Object.entries(raw)) {
        const key = normalizeEntityToken(k, '');
        const val = parseSafeSignedInt(v);
        if (!key || isDangerousToken(key) || val === null) {
            return { ok: false, code: 'INVALID_AMOUNT', reason: `属性修正 ${k} 必须为安全整数` };
        }
        modifiers[key] = val;
    }
    return { ok: true, modifiers };
}

function parseSkillCosts(rawArgs) {
    const out = [];
    if (Array.isArray(rawArgs.costs)) {
        for (const c of rawArgs.costs) {
            if (!c || typeof c !== 'object') return null;
            const resId = normalizeEntityKey(c.resourceId ?? c.resource ?? '');
            const amount = parseSafePositiveInt(c.amount);
            if (!resId || isDangerousToken(resId) || amount === null) return null;
            out.push({ resourceId: resId, label: normalizeEntityToken(c.label || c.resource || resId), amount });
        }
        return out;
    }
    if (rawArgs.cost && typeof rawArgs.cost === 'object') {
        const resId = normalizeEntityKey(rawArgs.cost.resourceId ?? rawArgs.cost.resource ?? '');
        const amount = parseSafePositiveInt(rawArgs.cost.amount);
        if (!resId || isDangerousToken(resId) || amount === null) return null;
        return [{ resourceId: resId, label: normalizeEntityToken(rawArgs.cost.label || rawArgs.cost.resource || resId), amount }];
    }
    if (rawArgs.costResource && rawArgs.costAmount !== undefined) {
        const resId = normalizeEntityKey(rawArgs.costResource);
        const amount = parseSafePositiveInt(rawArgs.costAmount);
        if (!resId || isDangerousToken(resId) || amount === null) return null;
        return [{ resourceId: resId, label: normalizeEntityToken(rawArgs.costResource), amount }];
    }
    return out;
}

export function validateSkillClockActionInput(action, input, rawArgs, { userName = '' } = {}) {
    const actorInfo = normalizeActorToken(input.actor ?? rawArgs.actor ?? rawArgs.holder ?? DEFAULT_ACTOR, userName);

    if (action === 'clock_init' || action === 'clock_set') {
        const clockId = normalizeEntityToken(rawArgs.clockId ?? rawArgs.id, '');
        if (!clockId || isDangerousToken(clockId)) {
            return { ok: false, status: 'rejected', code: 'INVALID_ARGS', reason: '时钟操作必须提供安全有效的 clockId', suggestion: '' };
        }
        const tick = rawArgs.tick !== undefined && rawArgs.tick !== null ? parseSafeNonNegInt(rawArgs.tick) : 0;
        if (tick === null) {
            return { ok: false, status: 'pending', code: 'INVALID_AMOUNT', reason: '时钟刻数（tick）必须为非负安全整数', suggestion: '' };
        }
        return {
            ok: true,
            action,
            actor: actorInfo.id,
            actorLabel: actorInfo.label,
            args: {
                clockId,
                label: normalizeEntityToken(rawArgs.label ?? rawArgs.name ?? clockId),
                unit: normalizeEntityToken(rawArgs.unit, '回合'),
                tick,
                overrideLock: rawArgs.overrideLock === true,
            },
            targetFieldKeys: [`clock:${clockId}`],
        };
    }

    if (action === 'clock_advance') {
        const clockId = normalizeEntityToken(rawArgs.clockId ?? rawArgs.id, '');
        if (!clockId || isDangerousToken(clockId)) {
            return { ok: false, status: 'rejected', code: 'INVALID_ARGS', reason: '推进时钟必须提供安全有效的 clockId', suggestion: '' };
        }
        const delta = parseSafePositiveInt(rawArgs.delta ?? rawArgs.ticks ?? 1);
        if (delta === null) {
            return { ok: false, status: 'pending', code: 'INVALID_QUANTITY', reason: '时钟推进步长（delta）必须为正整数', suggestion: '' };
        }
        return {
            ok: true,
            action,
            actor: actorInfo.id,
            actorLabel: actorInfo.label,
            args: {
                clockId,
                delta,
                reason: normalizeEntityToken(rawArgs.reason, ''),
                overrideLock: rawArgs.overrideLock === true,
            },
            targetFieldKeys: [`clock:${clockId}`],
        };
    }

    if (action === 'resource_init' || action === 'resource_set') {
        const resourceId = normalizeEntityKey(rawArgs.resourceId ?? rawArgs.resource ?? rawArgs.id, '');
        if (!resourceId || isDangerousToken(resourceId)) {
            return { ok: false, status: 'rejected', code: 'INVALID_ARGS', reason: '资源初始化必须提供有效 resourceId', suggestion: '' };
        }
        const current = rawArgs.current === null ? null : parseSafeNonNegInt(rawArgs.current ?? rawArgs.amount);
        if (rawArgs.current !== null && current === null) {
            return { ok: false, status: 'pending', code: 'INVALID_AMOUNT', reason: '资源当前值必须为非负整数或 null（未知）', suggestion: '' };
        }
        const max = rawArgs.max === undefined || rawArgs.max === null ? null : parseSafeNonNegInt(rawArgs.max);
        if (rawArgs.max !== undefined && rawArgs.max !== null && max === null) {
            return { ok: false, status: 'pending', code: 'INVALID_AMOUNT', reason: '资源上限必须为非负安全整数', suggestion: '' };
        }
        if (current !== null && max !== null && current > max) {
            return { ok: false, status: 'rejected', code: 'EXCEEDS_RESOURCE_MAX', reason: `资源 ${resourceId} 当前值 ${current} 超过上限 ${max}`, suggestion: '' };
        }
        return {
            ok: true,
            action,
            actor: actorInfo.id,
            actorLabel: actorInfo.label,
            args: {
                actorId: actorInfo.id,
                actorLabel: actorInfo.label,
                resourceId,
                label: normalizeEntityToken(rawArgs.label ?? rawArgs.name ?? rawArgs.resource ?? resourceId),
                unit: normalizeEntityToken(rawArgs.unit, ''),
                current,
                max,
                overrideLock: rawArgs.overrideLock === true,
            },
            targetFieldKeys: [`actor:${actorInfo.id}:resource:${resourceId}`],
        };
    }

    if (action === 'resource_adjust') {
        const resourceId = normalizeEntityKey(rawArgs.resourceId ?? rawArgs.resource ?? rawArgs.id, '');
        if (!resourceId || isDangerousToken(resourceId)) {
            return { ok: false, status: 'rejected', code: 'INVALID_ARGS', reason: '资源增减必须提供有效 resourceId', suggestion: '' };
        }
        const delta = parseSafeSignedInt(rawArgs.delta);
        if (delta === null || delta === 0) {
            return { ok: false, status: 'pending', code: 'INVALID_AMOUNT', reason: '资源变动 delta 必须为非零安全整数', suggestion: '' };
        }
        return {
            ok: true,
            action,
            actor: actorInfo.id,
            actorLabel: actorInfo.label,
            args: {
                actorId: actorInfo.id,
                actorLabel: actorInfo.label,
                resourceId,
                delta,
                clampMax: rawArgs.clampMax === true,
                overrideLock: rawArgs.overrideLock === true,
            },
            targetFieldKeys: [`actor:${actorInfo.id}:resource:${resourceId}`],
        };
    }

    if (action === 'skill_learn') {
        const skillId = normalizeEntityToken(rawArgs.skillId ?? rawArgs.id, '');
        if (!skillId || isDangerousToken(skillId)) {
            return { ok: false, status: 'rejected', code: 'INVALID_ARGS', reason: '学习技能必须提供安全有效的 skillId', suggestion: '' };
        }
        const costs = parseSkillCosts(rawArgs);
        if (costs === null) {
            return { ok: false, status: 'pending', code: 'INVALID_ARGS', reason: '技能消耗（cost/costs）格式无效', suggestion: '' };
        }
        const cooldownTicks = rawArgs.cooldownTicks !== undefined && rawArgs.cooldownTicks !== null
            ? parseSafeNonNegInt(rawArgs.cooldownTicks)
            : 0;
        if (cooldownTicks === null) {
            return { ok: false, status: 'pending', code: 'INVALID_QUANTITY', reason: '技能冷却时间必须为非负整数', suggestion: '' };
        }
        const clockId = normalizeEntityToken(rawArgs.clockId, '');
        if (clockId && isDangerousToken(clockId)) {
            return { ok: false, status: 'rejected', code: 'UNSAFE_PAYLOAD', reason: '技能时钟 ID 非法', suggestion: '' };
        }
        if (cooldownTicks > 0 && !clockId) {
            return { ok: false, status: 'pending', code: 'CLOCK_REQUIRED', reason: '带冷却时间的技能必须绑定明确的规则时钟（clockId）', suggestion: '请先定义时钟并在技能上指定 clockId。' };
        }
        let appliesStatus = null;
        if (rawArgs.appliesStatus && typeof rawArgs.appliesStatus === 'object') {
            const st = rawArgs.appliesStatus;
            const statusId = normalizeEntityToken(st.statusId ?? st.id, '');
            const durationTicks = st.durationTicks === null || st.durationTicks === undefined
                ? null
                : parseSafePositiveInt(st.durationTicks);
            const stClockId = normalizeEntityToken(st.clockId || clockId, '');
            const modRes = parseModifiersStrict(st.modifiers);
            if (!statusId || isDangerousToken(statusId) || !modRes.ok) {
                return { ok: false, status: 'rejected', code: modRes.code || 'INVALID_ARGS', reason: modRes.reason || '技能附带状态定义无效', suggestion: '' };
            }
            if (durationTicks !== null && !stClockId) {
                return { ok: false, status: 'pending', code: 'CLOCK_REQUIRED', reason: '有时限的技能状态必须绑定明确的游戏时钟（clockId）', suggestion: '' };
            }
            appliesStatus = {
                statusId,
                name: normalizeEntityToken(st.name || statusId),
                durationTicks,
                clockId: stClockId,
                modifiers: modRes.modifiers,
            };
        }
        return {
            ok: true,
            action,
            actor: actorInfo.id,
            actorLabel: actorInfo.label,
            args: {
                actorId: actorInfo.id,
                actorLabel: actorInfo.label,
                skillId,
                name: normalizeEntityToken(rawArgs.name ?? skillId),
                costs,
                cooldownTicks,
                clockId,
                appliesStatus,
                overrideLock: rawArgs.overrideLock === true,
            },
            targetFieldKeys: [`actor:${actorInfo.id}:skill:${skillId}`],
        };
    }

    if (action === 'skill_use') {
        const skillId = normalizeEntityToken(rawArgs.skillId ?? rawArgs.id, '');
        if (!skillId || isDangerousToken(skillId)) {
            return { ok: false, status: 'rejected', code: 'INVALID_ARGS', reason: '施放技能必须指定有效 skillId', suggestion: '' };
        }
        const targetInfo = rawArgs.target ? normalizeActorToken(rawArgs.target, userName) : actorInfo;
        return {
            ok: true,
            action,
            actor: actorInfo.id,
            actorLabel: actorInfo.label,
            args: {
                actorId: actorInfo.id,
                actorLabel: actorInfo.label,
                targetId: targetInfo.id,
                targetLabel: targetInfo.label,
                skillId,
                overrideLock: rawArgs.overrideLock === true,
            },
            targetFieldKeys: [`actor:${actorInfo.id}:skill:${skillId}`],
        };
    }

    if (action === 'skill_forget') {
        const skillId = normalizeEntityToken(rawArgs.skillId ?? rawArgs.id, '');
        if (!skillId || isDangerousToken(skillId)) {
            return { ok: false, status: 'rejected', code: 'INVALID_ARGS', reason: '遗忘技能必须指定有效 skillId', suggestion: '' };
        }
        return {
            ok: true,
            action,
            actor: actorInfo.id,
            actorLabel: actorInfo.label,
            args: {
                actorId: actorInfo.id,
                actorLabel: actorInfo.label,
                skillId,
                reason: normalizeEntityToken(rawArgs.reason, '失去技能'),
                overrideLock: rawArgs.overrideLock === true,
            },
            targetFieldKeys: [`actor:${actorInfo.id}:skill:${skillId}`],
        };
    }

    if (action === 'status_apply') {
        const statusId = normalizeEntityToken(rawArgs.statusId ?? rawArgs.id, '');
        if (!statusId || isDangerousToken(statusId)) {
            return { ok: false, status: 'rejected', code: 'INVALID_ARGS', reason: '施加状态必须指定安全有效的 statusId', suggestion: '' };
        }
        const durationTicks = rawArgs.durationTicks === undefined || rawArgs.durationTicks === null
            ? null
            : parseSafePositiveInt(rawArgs.durationTicks);
        if (rawArgs.durationTicks !== undefined && rawArgs.durationTicks !== null && durationTicks === null) {
            return { ok: false, status: 'pending', code: 'INVALID_QUANTITY', reason: '状态持续刻数必须为正整数或 null（永久）', suggestion: '' };
        }
        const clockId = normalizeEntityToken(rawArgs.clockId, '');
        if (clockId && isDangerousToken(clockId)) {
            return { ok: false, status: 'rejected', code: 'UNSAFE_PAYLOAD', reason: '状态时钟 ID 非法', suggestion: '' };
        }
        if (durationTicks !== null && !clockId) {
            return { ok: false, status: 'pending', code: 'CLOCK_REQUIRED', reason: '有时限的状态效果必须绑定明确的游戏时钟（clockId）', suggestion: '绝不按现实时间或消息条数自动递减。' };
        }
        const modRes = parseModifiersStrict(rawArgs.modifiers);
        if (!modRes.ok) {
            return { ok: false, status: 'rejected', code: modRes.code, reason: modRes.reason, suggestion: '' };
        }
        return {
            ok: true,
            action,
            actor: actorInfo.id,
            actorLabel: actorInfo.label,
            args: {
                actorId: actorInfo.id,
                actorLabel: actorInfo.label,
                statusId,
                name: normalizeEntityToken(rawArgs.name ?? statusId),
                durationTicks,
                clockId,
                modifiers: modRes.modifiers,
                overrideLock: rawArgs.overrideLock === true,
            },
            targetFieldKeys: [`actor:${actorInfo.id}:status:${statusId}`],
        };
    }

    if (action === 'status_remove') {
        const statusId = normalizeEntityToken(rawArgs.statusId ?? rawArgs.id, '');
        if (!statusId || isDangerousToken(statusId)) {
            return { ok: false, status: 'rejected', code: 'INVALID_ARGS', reason: '移除状态必须指定有效 statusId', suggestion: '' };
        }
        return {
            ok: true,
            action,
            actor: actorInfo.id,
            actorLabel: actorInfo.label,
            args: {
                actorId: actorInfo.id,
                actorLabel: actorInfo.label,
                statusId,
                overrideLock: rawArgs.overrideLock === true,
            },
            targetFieldKeys: [`actor:${actorInfo.id}:status:${statusId}`],
        };
    }

    return { ok: false, status: 'rejected', code: 'UNSUPPORTED_ACTION', reason: `未知技能/状态/时钟动作：${action}`, suggestion: '' };
}

export function applySkillClockEventToProjection(projection, event, { fail, isLocked = null }) {
    const a = event.args || {};
    const src = event.source ? sanitizePlainObject(event.source) : null;
    const now = event.recordedAt || '';
    if (!projection.clocks || typeof projection.clocks !== 'object') projection.clocks = {};
    if (!projection.actors || typeof projection.actors !== 'object') projection.actors = {};

    const isManual = event.origin === 'manual' || event.authority === 'manual';
    const checkLock = fieldKey => {
        if (typeof isLocked === 'function' && isLocked(fieldKey) && !isManual) {
            fail('FIELD_LOCKED', `字段 ${fieldKey} 已手动锁定，自动事件不能覆盖`, '如需修改请先解锁或手动更正。');
        }
    };

    if (event.action === 'clock_init' || event.action === 'clock_set') {
        checkLock(`clock:${a.clockId}`);
        projection.clocks[a.clockId] = {
            id: a.clockId,
            label: a.label || a.clockId,
            unit: a.unit || '回合',
            tick: a.tick,
            lastSource: src,
            updatedAt: now,
        };
        return { skippedByAuthority: false };
    }

    if (event.action === 'clock_advance') {
        checkLock(`clock:${a.clockId}`);
        if (!hasOwn(projection.clocks, a.clockId)) {
            fail('CLOCK_NOT_FOUND', `未找到规则时钟：${a.clockId}`, '请先用 clock_init 定义游戏时钟。');
        }
        const clock = projection.clocks[a.clockId];
        const nextTick = safeAddInt(clock.tick, a.delta);
        if (nextTick === null) fail('INTEGER_OVERFLOW', '时钟刻数超出安全整数范围', '');
        clock.tick = nextTick;
        clock.lastSource = src;
        clock.updatedAt = now;

        // Tick ONLY cooldowns and active statuses bound to THIS exact clockId!
        for (const actor of Object.values(projection.actors)) {
            if (!actor || typeof actor !== 'object') continue;
            let statusExpired = false;
            for (const skill of Object.values(actor.skills || {})) {
                if (!skill || skill.clockId !== a.clockId) continue;
                if (Number.isSafeInteger(skill.cooldownRemaining) && skill.cooldownRemaining > 0) {
                    skill.cooldownRemaining = Math.max(0, skill.cooldownRemaining - a.delta);
                }
            }
            for (const st of Object.values(actor.statuses || {})) {
                if (!st || st.active === false || st.clockId !== a.clockId) continue;
                if (Number.isSafeInteger(st.remainingTicks)) {
                    st.remainingTicks = Math.max(0, st.remainingTicks - a.delta);
                    if (st.remainingTicks === 0) {
                        st.active = false;
                        st.expiredAtTick = nextTick;
                        statusExpired = true;
                    }
                }
            }
            if (statusExpired) {
                recomputeActorDerivedAttributes(actor, projection.instances);
            }
        }

        // Expire ONLY unlocked quests bound to THIS exact clockId whose deadline tick has been reached (P1-6)
        for (const quest of Object.values(projection.quests || {})) {
            if (!quest || !quest.deadline) continue;
            if (quest.deadline.clockId !== a.clockId) continue;
            if (!Number.isSafeInteger(quest.deadline.expireAtTick)) continue;
            if (!['accepted', 'in_progress', 'completable'].includes(quest.status)) continue;
            if (quest.locked === true || (typeof isLocked === 'function' && isLocked(`quest:${quest.id}`))) continue;
            if (nextTick >= quest.deadline.expireAtTick) {
                quest.status = 'expired';
                quest.readyToSubmit = false;
                quest.claimable = false;
                quest.endReason = `时钟「${clock.label}」推进至 ${nextTick}${clock.unit}（截止 ${quest.deadline.expireAtTick}）`;
                quest.lastSource = src;
                quest.updatedAt = now;
            }
        }

        return { skippedByAuthority: false };
    }

    if (event.action === 'resource_init' || event.action === 'resource_set') {
        checkLock(`actor:${a.actorId}:resource:${a.resourceId}`);
        const actor = ensureActorRecord(projection, a.actorId, a.actorLabel);
        actor.resources[a.resourceId] = {
            id: a.resourceId,
            label: a.label || a.resourceId,
            unit: a.unit || '',
            current: a.current,
            max: a.max,
            lastSource: src,
            updatedAt: now,
        };
        actor.lastSource = src;
        actor.updatedAt = now;
        return { skippedByAuthority: false };
    }

    if (event.action === 'resource_adjust') {
        checkLock(`actor:${a.actorId}:resource:${a.resourceId}`);
        const actor = ensureActorRecord(projection, a.actorId, a.actorLabel);
        const res = hasOwn(actor.resources, a.resourceId) ? actor.resources[a.resourceId] : null;
        if (!res || res.current === null || res.current === undefined) {
            fail('UNKNOWN_INITIAL_VALUE', `${actor.label}的资源「${a.resourceId}」当前值未知，无法直接增减`, '请先初始化该资源。');
        }
        let next = safeAddInt(res.current, a.delta);
        if (next === null) fail('INTEGER_OVERFLOW', '资源数值超出安全范围', '');
        if (next < 0) {
            fail('INSUFFICIENT_RESOURCE', `${actor.label}的${res.label}不足（当前 ${res.current}，需消耗 ${Math.abs(a.delta)}）`, '');
        }
        if (res.max !== null && res.max !== undefined && next > res.max) {
            if (a.clampMax) {
                next = res.max;
            } else {
                fail('EXCEEDS_RESOURCE_MAX', `${actor.label}的${res.label}（${next}）超过上限 ${res.max}`, '');
            }
        }
        res.current = next;
        res.lastSource = src;
        res.updatedAt = now;
        actor.lastSource = src;
        actor.updatedAt = now;
        return { skippedByAuthority: false };
    }

    if (event.action === 'skill_learn') {
        checkLock(`actor:${a.actorId}:skill:${a.skillId}`);
        if (a.clockId && !hasOwn(projection.clocks, a.clockId)) {
            fail('CLOCK_NOT_FOUND', `技能「${a.name}」绑定的时钟 ${a.clockId} 不存在`, '请先初始化对应游戏时钟。');
        }
        if (a.appliesStatus?.clockId && !hasOwn(projection.clocks, a.appliesStatus.clockId)) {
            fail('CLOCK_NOT_FOUND', `技能状态绑定的时钟 ${a.appliesStatus.clockId} 不存在`, '请先初始化对应游戏时钟。');
        }
        const actor = ensureActorRecord(projection, a.actorId, a.actorLabel);
        const existingSkill = hasOwn(actor.skills, a.skillId) ? actor.skills[a.skillId] : null;
        if (existingSkill && existingSkill.known === true) {
            if (!isManual) {
                fail(
                    'SKILL_ALREADY_KNOWN',
                    `${actor.label}已掌握技能「${existingSkill.name}」${existingSkill.cooldownRemaining > 0 ? `（当前冷却余 ${existingSkill.cooldownRemaining}）` : ''}，禁止重复学习清零冷却`,
                    '请等待冷却自然结束或通过手动操作调整技能定义。',
                );
            }
        }
        actor.skills[a.skillId] = {
            id: a.skillId,
            name: a.name,
            known: true,
            costs: a.costs.map(c => ({ ...c })),
            cooldownTicks: a.cooldownTicks,
            cooldownRemaining: existingSkill?.known ? (existingSkill.cooldownRemaining || 0) : 0,
            clockId: a.clockId || '',
            appliesStatus: a.appliesStatus ? sanitizePlainObject(a.appliesStatus) : null,
            lastUsedTick: existingSkill?.known ? (existingSkill.lastUsedTick ?? null) : null,
            lastSource: src,
            updatedAt: now,
        };
        actor.lastSource = src;
        actor.updatedAt = now;
        return { skippedByAuthority: false };
    }

    if (event.action === 'skill_use') {
        const actor = ensureActorRecord(projection, a.actorId, a.actorLabel);
        checkLock(`actor:${actor.id}:skill:${a.skillId}`);
        const skill = hasOwn(actor.skills, a.skillId) ? actor.skills[a.skillId] : null;
        if (!skill || skill.known !== true) {
            fail('SKILL_NOT_KNOWN', `${actor.label}尚未学会或已失去技能「${skill?.name || a.skillId}」，无法使用`, '');
        }
        if (skill.cooldownRemaining > 0) {
            fail('SKILL_ON_COOLDOWN', `技能「${skill.name}」仍在冷却中（剩余 ${skill.cooldownRemaining} 刻，时钟 ${skill.clockId}）`, '请等待对应游戏时钟推进后再施放。');
        }
        if (skill.cooldownTicks > 0 && (!skill.clockId || !hasOwn(projection.clocks, skill.clockId))) {
            fail('CLOCK_NOT_FOUND', `技能「${skill.name}」绑定的时钟 ${skill.clockId || '(未指定)'} 不存在`, '');
        }
        if (skill.appliesStatus?.durationTicks && (!skill.appliesStatus.clockId || !hasOwn(projection.clocks, skill.appliesStatus.clockId))) {
            fail('CLOCK_NOT_FOUND', `技能状态绑定的时钟 ${skill.appliesStatus.clockId || '(未指定)'} 不存在`, '');
        }
        if (skill.appliesStatus) {
            const targetIdForLock = a.targetId || actor.id;
            checkLock(`actor:${targetIdForLock}:status:${skill.appliesStatus.statusId}`);
        }

        // Aggregate & validate ALL resource costs per resourceId BEFORE deducting ANY resource (P1-1, P1-6)
        const costByResource = new Map();
        for (const cost of skill.costs || []) {
            checkLock(`actor:${actor.id}:resource:${cost.resourceId}`);
            const prev = costByResource.get(cost.resourceId);
            if (!prev) {
                costByResource.set(cost.resourceId, { resourceId: cost.resourceId, label: cost.label || cost.resourceId, totalAmount: cost.amount });
            } else {
                const sum = safeAddInt(prev.totalAmount, cost.amount);
                if (sum === null) fail('INTEGER_OVERFLOW', `施放技能「${skill.name}」累计资源消耗超出安全范围`, '');
                prev.totalAmount = sum;
            }
        }
        const deductions = [];
        for (const { resourceId, label, totalAmount } of costByResource.values()) {
            const res = hasOwn(actor.resources, resourceId) ? actor.resources[resourceId] : null;
            if (!res || res.current === null || res.current === undefined) {
                fail('UNKNOWN_INITIAL_VALUE', `${actor.label}的资源「${label}」未知，无法支付技能消耗`, '');
            }
            if (res.current < totalAmount) {
                fail('INSUFFICIENT_RESOURCE', `${actor.label}的${res.label}不足（当前 ${res.current}，施放「${skill.name}」累计需 ${totalAmount}）`, '资源不足，技能未发动且未进入冷却。');
            }
            deductions.push({ res, amount: totalAmount });
        }

        // Commit resource deductions + cooldown + status atomically
        for (const { res, amount } of deductions) {
            res.current -= amount;
            res.lastSource = src;
            res.updatedAt = now;
        }
        skill.cooldownRemaining = skill.cooldownTicks || 0;
        skill.lastUsedTick = skill.clockId && hasOwn(projection.clocks, skill.clockId) ? projection.clocks[skill.clockId].tick : null;
        skill.lastSource = src;
        skill.updatedAt = now;

        if (skill.appliesStatus) {
            const st = skill.appliesStatus;
            const target = ensureActorRecord(projection, a.targetId || actor.id, a.targetLabel || actor.label);
            const stClock = st.clockId && hasOwn(projection.clocks, st.clockId) ? projection.clocks[st.clockId] : null;
            target.statuses[st.statusId] = {
                id: st.statusId,
                name: st.name,
                active: true,
                clockId: st.clockId || '',
                durationTicks: st.durationTicks,
                remainingTicks: st.durationTicks,
                appliedAtTick: stClock ? stClock.tick : null,
                expiredAtTick: null,
                modifiers: { ...(st.modifiers || {}) },
                sourceSkillId: skill.id,
                lastSource: src,
                updatedAt: now,
            };
            recomputeActorDerivedAttributes(target, projection.instances);
            validateActorDerivedConstraints(target, { fail });
            target.lastSource = src;
            target.updatedAt = now;
        }
        actor.lastSource = src;
        actor.updatedAt = now;
        return { skippedByAuthority: false };
    }

    if (event.action === 'skill_forget') {
        checkLock(`actor:${a.actorId}:skill:${a.skillId}`);
        const actor = ensureActorRecord(projection, a.actorId, a.actorLabel);
        const skill = hasOwn(actor.skills, a.skillId) ? actor.skills[a.skillId] : null;
        if (!skill || skill.known !== true) {
            fail('SKILL_NOT_KNOWN', `${actor.label}当前未掌握技能 ${a.skillId}`, '');
        }
        skill.known = false;
        skill.cooldownRemaining = 0;
        skill.forgetReason = a.reason || '失去技能';
        skill.lastSource = src;
        skill.updatedAt = now;
        actor.lastSource = src;
        actor.updatedAt = now;
        return { skippedByAuthority: false };
    }

    if (event.action === 'status_apply') {
        checkLock(`actor:${a.actorId}:status:${a.statusId}`);
        if (a.durationTicks !== null && (!a.clockId || !hasOwn(projection.clocks, a.clockId))) {
            fail('CLOCK_NOT_FOUND', `状态「${a.name}」绑定的时钟 ${a.clockId || '(未指定)'} 不存在`, '请先初始化对应游戏时钟。');
        }
        const actor = ensureActorRecord(projection, a.actorId, a.actorLabel);
        const clock = a.clockId && hasOwn(projection.clocks, a.clockId) ? projection.clocks[a.clockId] : null;
        actor.statuses[a.statusId] = {
            id: a.statusId,
            name: a.name,
            active: true,
            clockId: a.clockId || '',
            durationTicks: a.durationTicks,
            remainingTicks: a.durationTicks,
            appliedAtTick: clock ? clock.tick : null,
            expiredAtTick: null,
            modifiers: { ...(a.modifiers || {}) },
            lastSource: src,
            updatedAt: now,
        };
        recomputeActorDerivedAttributes(actor, projection.instances);
        validateActorDerivedConstraints(actor, { fail });
        actor.lastSource = src;
        actor.updatedAt = now;
        return { skippedByAuthority: false };
    }

    if (event.action === 'status_remove') {
        checkLock(`actor:${a.actorId}:status:${a.statusId}`);
        const actor = ensureActorRecord(projection, a.actorId, a.actorLabel);
        const st = hasOwn(actor.statuses, a.statusId) ? actor.statuses[a.statusId] : null;
        if (!st || st.active === false) {
            fail('STATUS_NOT_ACTIVE', `${actor.label}当前没有生效状态 ${a.statusId}`, '');
        }
        st.active = false;
        st.remainingTicks = 0;
        st.lastSource = src;
        st.updatedAt = now;
        recomputeActorDerivedAttributes(actor, projection.instances);
        validateActorDerivedConstraints(actor, { fail });
        actor.lastSource = src;
        actor.updatedAt = now;
        return { skippedByAuthority: false };
    }

    fail('UNSUPPORTED_ACTION', `未知技能/状态/时钟动作：${event.action}`, '');
    return { skippedByAuthority: false };
}

export function describeSkillClockChange(event) {
    const a = event.args || {};
    const fl = Number.isInteger(event.source?.floor) && event.source.floor >= 0 ? `第 ${event.source.floor} 楼` : '手动/初始化';
    switch (event.action) {
        case 'clock_init':
        case 'clock_set':
            return `初始化时钟「${a.label || a.clockId}」为 ${a.tick}${a.unit || ''}（${fl}）`;
        case 'clock_advance':
            return `推进时钟 ${a.clockId} +${a.delta}（${fl}）`;
        case 'resource_init':
        case 'resource_set':
            return `${a.actorLabel || '主角'}的${a.label || a.resourceId}设为 ${a.current}${a.max !== null ? `/${a.max}` : ''}（${fl}）`;
        case 'resource_adjust':
            return `${a.actorLabel || '主角'}的${a.resourceId} ${a.delta >= 0 ? '+' : ''}${a.delta}（${fl}）`;
        case 'skill_learn':
            return `${a.actorLabel || '主角'}习得技能「${a.name}」（${fl}）`;
        case 'skill_use':
            return `${a.actorLabel || '主角'}施放技能 ${a.skillId}（${fl}）`;
        case 'skill_forget':
            return `${a.actorLabel || '主角'}失去技能 ${a.skillId}（${fl}）`;
        case 'status_apply':
            return `${a.actorLabel || '主角'}获得状态「${a.name}」（${a.durationTicks !== null ? `持续 ${a.durationTicks}` : '常驻'}，${fl}）`;
        case 'status_remove':
            return `${a.actorLabel || '主角'}移除状态 ${a.statusId}（${fl}）`;
        default:
            return `${event.action}（${fl}）`;
    }
}

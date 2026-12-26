/**
 * Phase E1 — Deterministic Quest Lifecycle, Step Progress, Atomic Delivery & Reward Claim.
 *
 * Pure module: zero DOM, zero network, zero regex lookbehinds.
 * Guarantees:
 * - Distinct states: accepted -> in_progress -> completable -> submitted (claimable) -> claimed | failed | cancelled | expired.
 * - Partial progress NEVER triggers completion or claimability.
 * - Delivering required items and crediting rewards validate & mutate atomically on the transaction clone.
 * - Duplicate claim receipts (even with new operation IDs) are strictly rejected (`QUEST_ALREADY_CLAIMED`).
 * - Quests NEVER auto-expire from wall-clock time or message count; expiration ONLY occurs on explicit
 *   game-clock advancement past a declared `deadline.clockId` + `deadline.expireAtTick`.
 */

import {
    DEFAULT_ACTOR,
    DEFAULT_CONTAINER,
    QUEST_ACTIONS,
    QUEST_STATUSES,
    hasOwn,
    isDangerousToken,
    makeStackFieldKey,
    makeWalletFieldKey,
    normalizeActorToken,
    normalizeContainerToken,
    normalizeEntityKey,
    normalizeEntityToken,
    normalizeQuestRewards,
    normalizeQuestSnapshotMap,
    parseSafeNonNegInt,
    parseSafePositiveInt,
    parseSafeSignedInt,
    safeAddInt,
    sanitizePlainObject,
} from './schema.js';

export { QUEST_ACTIONS, QUEST_STATUSES, normalizeQuestRewards, normalizeQuestSnapshotMap };

export function validateQuestActionInput(action, input, rawArgs, { userName = '' } = {}) {
    const actorInfo = normalizeActorToken(input.actor ?? rawArgs.actor ?? rawArgs.holder ?? DEFAULT_ACTOR, userName);
    const questId = normalizeEntityToken(rawArgs.questId ?? rawArgs.id, '');
    if (!questId || isDangerousToken(questId)) {
        return { ok: false, status: 'rejected', code: 'INVALID_ARGS', reason: '任务操作缺少安全有效的 questId', suggestion: '请提供稳定的任务 ID。' };
    }

    if (action === 'quest_accept') {
        const title = normalizeEntityToken(rawArgs.title ?? rawArgs.name ?? questId);
        const rawSteps = Array.isArray(rawArgs.steps) ? rawArgs.steps : [];
        if (!rawSteps.length) {
            return { ok: false, status: 'pending', code: 'INVALID_ARGS', reason: '接取任务必须定义至少一个明确步骤（steps）', suggestion: '请指定任务步骤与所需数量。' };
        }
        const steps = [];
        const seenStepIds = new Set();
        for (let i = 0; i < rawSteps.length; i += 1) {
            const st = rawSteps[i];
            if (!st || typeof st !== 'object') {
                return { ok: false, status: 'pending', code: 'INVALID_ARGS', reason: `任务步骤 #${i + 1} 结构无效`, suggestion: '' };
            }
            const stepId = normalizeEntityToken(st.id || `step-${i + 1}`);
            if (!stepId || isDangerousToken(stepId) || seenStepIds.has(stepId)) {
                return { ok: false, status: 'rejected', code: 'INVALID_ARGS', reason: `任务步骤 ID 无效或重复：${stepId}`, suggestion: '' };
            }
            seenStepIds.add(stepId);
            const requiredCount = parseSafePositiveInt(st.requiredCount ?? st.target ?? 1);
            if (requiredCount === null) {
                return { ok: false, status: 'pending', code: 'INVALID_QUANTITY', reason: `任务步骤 ${stepId} 的目标数量必须为正整数`, suggestion: '' };
            }
            const itemName = normalizeEntityToken(st.item ?? st.itemName ?? '', '');
            if (itemName && isDangerousToken(itemName)) {
                return { ok: false, status: 'rejected', code: 'UNSAFE_PAYLOAD', reason: '步骤物品名包含危险原型键', suggestion: '' };
            }
            const container = normalizeContainerToken(st.container);
            steps.push({
                id: stepId,
                label: normalizeEntityToken(st.label || st.name || stepId),
                requiredCount,
                currentCount: 0,
                itemKey: normalizeEntityKey(itemName),
                itemName,
                containerId: container.id,
                consumeOnSubmit: st.consumeOnSubmit === true,
                completed: false,
            });
        }
        const rewards = normalizeQuestRewards(rawArgs.rewards);
        let deadline = null;
        if (rawArgs.deadline && typeof rawArgs.deadline === 'object') {
            const clockId = normalizeEntityToken(rawArgs.deadline.clockId, '');
            if (clockId && isDangerousToken(clockId)) {
                return { ok: false, status: 'rejected', code: 'UNSAFE_PAYLOAD', reason: '任务截止时钟 ID 包含危险键', suggestion: '' };
            }
            const hasExpireTick = rawArgs.deadline.expireAtTick !== undefined && rawArgs.deadline.expireAtTick !== null;
            const expireAtTick = hasExpireTick ? parseSafeNonNegInt(rawArgs.deadline.expireAtTick) : null;
            if (hasExpireTick && expireAtTick === null) {
                return {
                    ok: false,
                    status: 'rejected',
                    code: 'INVALID_AMOUNT',
                    reason: '任务截止刻数（expireAtTick）必须为非负安全整数',
                    suggestion: '请提供 0 或正整数，或省略该字段表示无截止刻数。',
                };
            }
            deadline = {
                clockId,
                expireAtTick,
                storyDate: normalizeEntityToken(rawArgs.deadline.storyDate, ''),
                description: normalizeEntityToken(rawArgs.deadline.description, ''),
            };
        }
        return {
            ok: true,
            action,
            actor: actorInfo.id,
            actorLabel: actorInfo.label,
            args: {
                questId,
                title,
                actorId: actorInfo.id,
                actorLabel: actorInfo.label,
                steps,
                rewards,
                deadline,
            },
            targetFieldKeys: [`quest:${questId}`],
        };
    }

    if (action === 'quest_progress') {
        const stepId = normalizeEntityToken(rawArgs.stepId, '');
        if (!stepId || isDangerousToken(stepId)) {
            return { ok: false, status: 'pending', code: 'INVALID_ARGS', reason: '任务推进必须指定有效的 stepId', suggestion: '' };
        }
        const hasSet = rawArgs.setCount !== undefined && rawArgs.setCount !== null;
        const setCount = hasSet ? parseSafeNonNegInt(rawArgs.setCount) : null;
        const delta = !hasSet ? parseSafeSignedInt(rawArgs.delta ?? 1) : null;
        if (hasSet && setCount === null) {
            return { ok: false, status: 'pending', code: 'INVALID_QUANTITY', reason: 'setCount 必须为非负安全整数', suggestion: '' };
        }
        if (!hasSet && (delta === null || delta === 0)) {
            return { ok: false, status: 'pending', code: 'INVALID_QUANTITY', reason: 'delta 必须为非零安全整数', suggestion: '' };
        }
        return {
            ok: true,
            action,
            actor: actorInfo.id,
            actorLabel: actorInfo.label,
            args: {
                questId,
                stepId,
                ...(hasSet ? { setCount } : { delta }),
                overrideLock: rawArgs.overrideLock === true,
            },
            targetFieldKeys: [`quest:${questId}`],
        };
    }

    if (action === 'quest_submit') {
        return {
            ok: true,
            action,
            actor: actorInfo.id,
            actorLabel: actorInfo.label,
            args: {
                questId,
                actorId: actorInfo.id,
                actorLabel: actorInfo.label,
                autoClaim: rawArgs.autoClaim === true,
                overrideLock: rawArgs.overrideLock === true,
            },
            targetFieldKeys: [`quest:${questId}`],
        };
    }

    if (action === 'quest_claim') {
        return {
            ok: true,
            action,
            actor: actorInfo.id,
            actorLabel: actorInfo.label,
            args: {
                questId,
                actorId: actorInfo.id,
                actorLabel: actorInfo.label,
                overrideLock: rawArgs.overrideLock === true,
            },
            targetFieldKeys: [`quest:${questId}`],
        };
    }

    if (action === 'quest_fail' || action === 'quest_cancel') {
        return {
            ok: true,
            action,
            actor: actorInfo.id,
            actorLabel: actorInfo.label,
            args: {
                questId,
                reason: normalizeEntityToken(rawArgs.reason, action === 'quest_fail' ? '任务失败' : '任务取消'),
                overrideLock: rawArgs.overrideLock === true,
            },
            targetFieldKeys: [`quest:${questId}`],
        };
    }

    return { ok: false, status: 'rejected', code: 'UNSUPPORTED_ACTION', reason: `未知任务动作：${action}`, suggestion: '' };
}

function creditQuestRewardsAtomic(projection, quest, actorId, actorLabel, src, now, authority, { isMvuBound = null, isLocked = null, isManual = false } = {}) {
    // Aggregate multiple same-currency / same-item rewards before checking bounds & writing (P1-2)
    const walletAgg = new Map();
    for (const rw of quest.rewards?.wallets || []) {
        const wKey = makeWalletFieldKey(actorId, rw.currencyId);
        if (typeof isMvuBound === 'function' && isMvuBound(wKey)) continue;
        if (!isManual && typeof isLocked === 'function' && isLocked(wKey)) {
            const err = new Error(`字段 ${wKey} 已手动锁定，自动任务发奖不能覆盖`);
            err.code = 'FIELD_LOCKED';
            throw err;
        }
        const prev = walletAgg.get(wKey);
        if (!prev) {
            walletAgg.set(wKey, { wKey, rw: { ...rw }, totalAmount: rw.amount });
        } else {
            const sum = safeAddInt(prev.totalAmount, rw.amount);
            if (sum === null) {
                const err = new Error('奖励入账超出安全整数范围');
                err.code = 'INTEGER_OVERFLOW';
                throw err;
            }
            prev.totalAmount = sum;
        }
    }
    const stackAgg = new Map();
    for (const ri of quest.rewards?.items || []) {
        const sKey = makeStackFieldKey(actorId, ri.containerId || DEFAULT_CONTAINER, ri.itemKey);
        if (typeof isMvuBound === 'function' && isMvuBound(sKey)) continue;
        if (!isManual && typeof isLocked === 'function' && isLocked(sKey)) {
            const err = new Error(`字段 ${sKey} 已手动锁定，自动任务发奖不能覆盖`);
            err.code = 'FIELD_LOCKED';
            throw err;
        }
        const prev = stackAgg.get(sKey);
        if (!prev) {
            stackAgg.set(sKey, { sKey, ri: { ...ri }, totalCount: ri.count });
        } else {
            const sum = safeAddInt(prev.totalCount, ri.count);
            if (sum === null) {
                const err = new Error('奖励物品数量超出安全整数范围');
                err.code = 'INTEGER_OVERFLOW';
                throw err;
            }
            prev.totalCount = sum;
        }
    }

    const walletsToUpdate = [];
    for (const { wKey, rw, totalAmount } of walletAgg.values()) {
        const curW = hasOwn(projection.wallets, wKey) ? projection.wallets[wKey] : null;
        if (curW && curW.amount === null) {
            const err = new Error(`${actorLabel}的${rw.currencyLabel}余额未知，无法直接发放奖励`);
            err.code = 'UNKNOWN_INITIAL_VALUE';
            throw err;
        }
        const baseAmt = curW ? curW.amount : 0;
        const nextAmt = safeAddInt(baseAmt, totalAmount);
        if (nextAmt === null) {
            const err = new Error('奖励入账超出安全整数范围');
            err.code = 'INTEGER_OVERFLOW';
            throw err;
        }
        walletsToUpdate.push({ wKey, curW, rw, totalAmount, nextAmt });
    }
    const stacksToUpdate = [];
    for (const { sKey, ri, totalCount } of stackAgg.values()) {
        const curS = hasOwn(projection.stacks, sKey) ? projection.stacks[sKey] : null;
        if (curS && curS.count === null) {
            const err = new Error(`「${ri.name}」库存未知，无法发放奖励`);
            err.code = 'UNKNOWN_INITIAL_VALUE';
            throw err;
        }
        const baseCnt = curS ? curS.count : 0;
        const nextCnt = safeAddInt(baseCnt, totalCount);
        if (nextCnt === null) {
            const err = new Error('奖励物品数量超出安全整数范围');
            err.code = 'INTEGER_OVERFLOW';
            throw err;
        }
        stacksToUpdate.push({ sKey, curS, ri, totalCount, nextCnt });
    }

    // Commit validated aggregated rewards atomically
    const parts = [];
    for (const { wKey, curW, rw, totalAmount, nextAmt } of walletsToUpdate) {
        projection.wallets[wKey] = {
            ...(curW || {}),
            fieldKey: wKey,
            holderId: actorId,
            holderLabel: actorLabel,
            currencyId: rw.currencyId,
            currencyLabel: rw.currencyLabel,
            unit: curW?.unit || rw.currencyLabel,
            scale: curW?.scale || 1,
            amount: nextAmt,
            authority: curW?.authority || authority || 'story',
            lastSource: src,
            updatedAt: now,
        };
        parts.push(`+${totalAmount} ${rw.currencyLabel}`);
    }
    for (const { sKey, curS, ri, totalCount, nextCnt } of stacksToUpdate) {
        projection.stacks[sKey] = {
            ...(curS || {}),
            fieldKey: sKey,
            holderId: actorId,
            holderLabel: actorLabel,
            containerId: ri.containerId || DEFAULT_CONTAINER,
            containerLabel: ri.containerLabel || '背包',
            itemKey: ri.itemKey,
            name: ri.name,
            unit: curS?.unit || '',
            count: nextCnt,
            authority: curS?.authority || authority || 'story',
            lastSource: src,
            updatedAt: now,
        };
        parts.push(`+${totalCount} ${ri.name}`);
    }
    return parts.join('、') || '无实体奖励';
}

export function applyQuestEventToProjection(projection, event, { fail, isMvuBound = null, isLocked = null }) {
    const a = event.args || {};
    const src = event.source ? sanitizePlainObject(event.source) : null;
    const now = event.recordedAt || '';
    const isManual = event.origin === 'manual' || event.authority === 'manual';
    if (!projection.quests || typeof projection.quests !== 'object') projection.quests = {};

    const checkLock = quest => {
        const lockedByMap = typeof isLocked === 'function' && isLocked(`quest:${quest?.id || a.questId}`);
        if ((quest?.locked || lockedByMap) && !isManual) {
            fail('FIELD_LOCKED', `任务「${quest.title}」已手动锁定，自动事件不能覆盖`, '如需修改请先解锁或手动更正。');
        }
    };

    if (event.action === 'quest_accept') {
        if (hasOwn(projection.quests, a.questId) && !['failed', 'cancelled', 'expired'].includes(projection.quests[a.questId].status)) {
            fail('QUEST_ALREADY_EXISTS', `任务「${a.title}」（${a.questId}）已处于进行或已结状态`, '同一任务不可重复接取。');
        }
        projection.quests[a.questId] = {
            id: a.questId,
            title: a.title,
            actorId: a.actorId || DEFAULT_ACTOR,
            actorLabel: a.actorLabel || '主角',
            status: 'accepted',
            steps: a.steps.map(s => ({ ...s, currentCount: 0, completed: false })),
            rewards: a.rewards || { wallets: [], items: [] },
            deadline: a.deadline || null,
            readyToSubmit: false,
            claimable: false,
            claimed: false,
            claimReceipt: null,
            deliveries: [],
            locked: false,
            lastSource: src,
            updatedAt: now,
        };
        return { skippedByAuthority: false };
    }

    const quest = hasOwn(projection.quests, a.questId) ? projection.quests[a.questId] : null;
    if (!quest) {
        fail('QUEST_NOT_FOUND', `未找到任务：${a.questId}`, '请先接取任务后再推进或结算。');
    }
    checkLock(quest);

    if (event.action === 'quest_progress') {
        if (!['accepted', 'in_progress', 'completable'].includes(quest.status)) {
            fail('QUEST_NOT_ACTIVE', `任务「${quest.title}」当前状态为 ${quest.status}，无法继续推进进度`, '');
        }
        const step = quest.steps.find(s => s.id === a.stepId);
        if (!step) {
            fail('QUEST_STEP_NOT_FOUND', `任务「${quest.title}」不存在步骤 ${a.stepId}`, '');
        }
        let nextCount = step.currentCount;
        if (a.setCount !== undefined) {
            nextCount = a.setCount;
        } else {
            nextCount = safeAddInt(step.currentCount, a.delta);
            if (nextCount === null || nextCount < 0) {
                fail('INVALID_QUANTITY', `任务步骤「${step.label}」进度不能为负或溢出`, '');
            }
        }
        step.currentCount = nextCount;
        step.completed = step.currentCount >= step.requiredCount;
        const allDone = quest.steps.length > 0 && quest.steps.every(s => s.completed);
        const anyStarted = quest.steps.some(s => s.currentCount > 0);
        quest.status = allDone ? 'completable' : (anyStarted ? 'in_progress' : 'accepted');
        quest.readyToSubmit = allDone;
        quest.claimable = false;
        quest.lastSource = src;
        quest.updatedAt = now;
        return { skippedByAuthority: false };
    }

    if (event.action === 'quest_submit') {
        if (quest.status === 'submitted' || quest.status === 'claimed') {
            fail('QUEST_ALREADY_SUBMITTED', `任务「${quest.title}」已经提交，不可重复交付`, '');
        }
        if (quest.status !== 'completable' || !quest.steps.every(s => s.completed)) {
            const unfinished = quest.steps.filter(s => !s.completed).map(s => `${s.label}(${s.currentCount}/${s.requiredCount})`).join('、');
            fail('QUEST_INCOMPLETE', `任务「${quest.title}」尚未满足全部完成条件（未完成：${unfinished}），不能提交`, '请完成所有前置步骤后再交付。');
        }
        const actorId = a.actorId || quest.actorId || DEFAULT_ACTOR;
        const actorLabel = a.actorLabel || quest.actorLabel || '主角';

        // Aggregate & validate ALL consumable delivery items by stack key BEFORE mutating ANY stack (P1-1, P1-6)
        const requiredByStack = new Map();
        const deliverySteps = [];
        for (const step of quest.steps) {
            if (!step.consumeOnSubmit || !step.itemKey) continue;
            const sKey = makeStackFieldKey(actorId, step.containerId || DEFAULT_CONTAINER, step.itemKey);
            if (!isManual && typeof isLocked === 'function' && isLocked(sKey)) {
                fail('FIELD_LOCKED', `交付所需物品字段 ${sKey} 已手动锁定，自动交付不能扣减`, '如需修改请先解锁或手动更正。');
            }
            const prev = requiredByStack.get(sKey);
            if (!prev) {
                requiredByStack.set(sKey, { sKey, itemName: step.itemName, totalRequired: step.requiredCount });
            } else {
                const sum = safeAddInt(prev.totalRequired, step.requiredCount);
                if (sum === null) fail('INTEGER_OVERFLOW', `交付任务「${quest.title}」所需「${step.itemName}」总量超出安全范围`, '');
                prev.totalRequired = sum;
            }
            deliverySteps.push({ sKey, step });
        }
        for (const { sKey, itemName, totalRequired } of requiredByStack.values()) {
            const stack = hasOwn(projection.stacks, sKey) ? projection.stacks[sKey] : null;
            if (!stack || stack.count === null || stack.count === undefined) {
                fail('UNKNOWN_INITIAL_VALUE', `交付任务所需物品「${itemName}」库存未知，无法完成交付`, '请先确认背包中持有该交付道具。');
            }
            if (stack.count < totalRequired) {
                fail('INSUFFICIENT_STOCK', `交付任务「${quest.title}」所需「${itemName}」不足（当前 ${stack.count}，累计需交付 ${totalRequired}）`, '本次交付整组未生效。');
            }
        }
        for (const { sKey, totalRequired } of requiredByStack.values()) {
            projection.stacks[sKey].count -= totalRequired;
            projection.stacks[sKey].lastSource = src;
            projection.stacks[sKey].updatedAt = now;
        }
        for (const { step } of deliverySteps) {
            quest.deliveries.push({
                stepId: step.id,
                item: step.itemName,
                count: step.requiredCount,
                floor: Number.isInteger(src?.floor) ? src.floor : -1,
                eventId: event.id || '',
            });
        }

        quest.status = 'submitted';
        quest.readyToSubmit = false;
        quest.claimable = true;
        quest.lastSource = src;
        quest.updatedAt = now;

        if (a.autoClaim === true) {
            const rewardSummary = creditQuestRewardsAtomic(projection, quest, actorId, actorLabel, src, now, event.authority, { isMvuBound, isLocked, isManual });
            quest.status = 'claimed';
            quest.claimable = false;
            quest.claimed = true;
            quest.claimReceipt = {
                eventId: event.id || '',
                opKey: event.opKey || '',
                floor: Number.isInteger(src?.floor) ? src.floor : -1,
                rewardSummary,
            };
        }
        return { skippedByAuthority: false };
    }

    if (event.action === 'quest_claim') {
        if (quest.claimed || quest.status === 'claimed') {
            fail('QUEST_ALREADY_CLAIMED', `任务「${quest.title}」的奖励已经领取，禁止重复发奖`, '如需重领请先撤销原领奖记录或回档。');
        }
        if (quest.status !== 'submitted') {
            fail('QUEST_NOT_CLAIMABLE', `任务「${quest.title}」当前状态为 ${quest.status}，尚未提交验收，不可领取奖励`, '需先完成并提交任务后方可领奖。');
        }
        const actorId = a.actorId || quest.actorId || DEFAULT_ACTOR;
        const actorLabel = a.actorLabel || quest.actorLabel || '主角';
        const rewardSummary = creditQuestRewardsAtomic(projection, quest, actorId, actorLabel, src, now, event.authority, { isMvuBound, isLocked, isManual });
        quest.status = 'claimed';
        quest.claimable = false;
        quest.claimed = true;
        quest.claimReceipt = {
            eventId: event.id || '',
            opKey: event.opKey || '',
            floor: Number.isInteger(src?.floor) ? src.floor : -1,
            rewardSummary,
        };
        quest.lastSource = src;
        quest.updatedAt = now;
        return { skippedByAuthority: false };
    }

    if (event.action === 'quest_fail' || event.action === 'quest_cancel') {
        if (['claimed', 'failed', 'cancelled', 'expired'].includes(quest.status)) {
            fail('QUEST_ALREADY_ENDED', `任务「${quest.title}」已结束（${quest.status}）`, '');
        }
        quest.status = event.action === 'quest_fail' ? 'failed' : 'cancelled';
        quest.readyToSubmit = false;
        quest.claimable = false;
        quest.endReason = a.reason || '';
        quest.lastSource = src;
        quest.updatedAt = now;
        return { skippedByAuthority: false };
    }

    fail('UNSUPPORTED_ACTION', `未知任务动作：${event.action}`, '');
    return { skippedByAuthority: false };
}

export function describeQuestChange(event) {
    const a = event.args || {};
    const fl = Number.isInteger(event.source?.floor) && event.source.floor >= 0 ? `第 ${event.source.floor} 楼` : '手动/初始化';
    switch (event.action) {
        case 'quest_accept':
            return `接取任务「${a.title}」（${fl}）`;
        case 'quest_progress':
            return `推进任务 ${a.questId} 步骤 ${a.stepId}（${a.setCount !== undefined ? `设为 ${a.setCount}` : `${a.delta >= 0 ? '+' : ''}${a.delta}`}，${fl}）`;
        case 'quest_submit':
            return `提交任务 ${a.questId}${a.autoClaim ? '并领取奖励' : ''}（${fl}）`;
        case 'quest_claim':
            return `领取任务 ${a.questId} 奖励（${fl}）`;
        case 'quest_fail':
            return `任务 ${a.questId} 失败（${fl}）`;
        case 'quest_cancel':
            return `取消任务 ${a.questId}（${fl}）`;
        default:
            return `${event.action}（${fl}）`;
    }
}

/**
 * Phase D — Read-Only Projection Renderers:
 *   1. Compact prompt-injection summary for `<持续事实>` (shares existing `bakemono_memory_facts` slot & budget).
 *   2. Dedicated optional Journal View (`buildEconomyJournalView`) preserving holder/container/zero/unknown/authority.
 *   3. Compact Inspector View (`buildEconomyInspectorSummary`) showing recent changes, why items did not settle,
 *      and correction hints.
 */

import { DEFAULT_ACTOR, DEFAULT_CONTAINER, normalizeEntityKey } from './schema.js';

function isAllowedByPerspective(holderLabel, holderId, ownerLabel, ownerId, lastSource, perspective, forbiddenFloors) {
    if (!perspective || perspective.mode === 'omniscient') return true;
    const fl = Number(lastSource?.floor);
    if (forbiddenFloors instanceof Set && Number.isInteger(fl) && fl >= 0 && forbiddenFloors.has(fl)) {
        return false;
    }
    if (perspective.mode === 'public_only') return false;
    const allowedNames = new Set(
        [
            perspective.character,
            ...(Array.isArray(perspective.characters) ? perspective.characters : []),
            ...(Array.isArray(perspective.aliases) ? perspective.aliases : []),
        ]
            .map(s => normalizeEntityKey(s))
            .filter(Boolean),
    );
    if (!allowedNames.size) return true;
    const hk = normalizeEntityKey(holderLabel || holderId);
    const ok = normalizeEntityKey(ownerLabel || ownerId);
    return allowedNames.has(hk) || allowedNames.has(ok);
}

function formatSourceTag(source, authority = 'story', syncStatus = '') {
    const parts = [];
    if (authority === 'mvu') {
        parts.push(syncStatus === 'disconnected_pending_sync' ? 'MVU·待同步' : 'MVU');
    } else if (authority === 'manual') {
        parts.push('手动确认');
    }
    if (Number.isInteger(source?.floor) && source.floor >= 0) {
        parts.push(`第 ${source.floor} 楼确认`);
    }
    return parts.length ? `（${parts.join('，')}）` : '';
}

/**
 * Renders the authoritative confirmed resource/item summary for injection into `bakemono_memory_facts`.
 * Returns `''` when the ledger has zero active items/wallets/instances/pending alerts so non-RPG chats
 * pay 0 characters and 0 prompt change.
 */
export function renderEconomyFactsSummary(projection, options = {}) {
    if (!projection || typeof projection !== 'object') return '';
    const perspective = options.perspective || null;
    const forbiddenFloors = options.forbiddenFloors instanceof Set ? options.forbiddenFloors : null;
    const maxBudget = Number.isFinite(Number(options.maxChars)) && Number(options.maxChars) > 0
        ? Math.floor(Number(options.maxChars))
        : 900;

    const lines = [];

    // 1. Wallets (confirmed current balance once)
    const wallets = Object.values(projection.wallets || {}).filter(w =>
        w && isAllowedByPerspective(w.holderLabel, w.holderId, w.holderLabel, w.holderId, w.lastSource, perspective, forbiddenFloors),
    );
    for (const w of wallets) {
        const valText = w.amount === null || w.amount === undefined
            ? '未知（待确认初值）'
            : `${w.amount} ${w.currencyLabel || '金币'}`;
        const holderPrefix = w.holderId === DEFAULT_ACTOR ? `${w.holderLabel || '主角'}` : w.holderLabel;
        lines.push(`- 资金 · ${holderPrefix}：${valText}${formatSourceTag(w.lastSource, w.authority, w.syncStatus)}`);
    }

    // 2. Stackable Items (distinct by holder + container; 0 explicitly marked exhausted, never hidden as 1!)
    const stacks = Object.values(projection.stacks || {}).filter(s =>
        s && isAllowedByPerspective(s.holderLabel, s.holderId, s.holderLabel, s.holderId, s.lastSource, perspective, forbiddenFloors),
    );
    for (const s of stacks) {
        const countText = s.count === null || s.count === undefined
            ? '未知（待确认）'
            : (s.count === 0 ? '0（已用尽/未持有）' : `${s.count}${s.unit || ''}`);
        const containerTag = s.containerId && s.containerId !== DEFAULT_CONTAINER ? `[${s.containerLabel}]` : '';
        lines.push(`- 物品 · ${s.holderLabel || '主角'}${containerTag}「${s.name}」：${countText}${formatSourceTag(s.lastSource, s.authority, s.syncStatus)}`);
    }

    // 3. Unique Instances (explicit owner, holder, and active loan)
    const instances = Object.values(projection.instances || {}).filter(inst =>
        inst && isAllowedByPerspective(inst.holderLabel, inst.holderId, inst.ownerLabel, inst.ownerId, inst.lastSource, perspective, forbiddenFloors),
    );
    const nameCounts = new Map();
    for (const inst of instances) {
        const nk = normalizeEntityKey(inst.name);
        nameCounts.set(nk, (nameCounts.get(nk) || 0) + 1);
    }
    for (const inst of instances) {
        const loanText = inst.loan
            ? `；借条 ${inst.loan.id}（${inst.loan.fromLabel}借给${inst.loan.toLabel}）`
            : '';
        const equipTag = inst.equippedBy ? `；已装备(${inst.equippedSlot})` : '';
        const dupTag = (nameCounts.get(normalizeEntityKey(inst.name)) || 0) > 1 ? `；实例 ${inst.id}` : '';
        lines.push(`- 唯一物品 · 「${inst.name}」：所有者 ${inst.ownerLabel}，当前持有 ${inst.holderLabel}${dupTag}${equipTag}${loanText}${formatSourceTag(inst.lastSource, 'story')}`);
    }

    // 3b. Quests (distinct progress, completable, claimable, claimed, expired/failed states)
    const QUEST_STATUS_LABELS = {
        accepted: '已接取',
        in_progress: '进行中',
        completable: '可提交',
        submitted: '已提交·可领奖',
        claimed: '已领奖完结',
        failed: '已失败',
        cancelled: '已取消',
        expired: '已过期',
    };
    const quests = Object.values(projection.quests || {}).filter(q =>
        q && isAllowedByPerspective(q.actorLabel, q.actorId, q.actorLabel, q.actorId, q.lastSource, perspective, forbiddenFloors),
    );
    for (const q of quests) {
        const stepStr = Array.isArray(q.steps) && q.steps.length
            ? q.steps.map(s => `${s.label} ${s.currentCount}/${s.requiredCount}`).join('，')
            : '';
        const statusLabel = QUEST_STATUS_LABELS[q.status] || q.status;
        const extra = q.status === 'submitted' && q.claimable
            ? '（待领取奖励）'
            : (q.status === 'claimed' && q.claimReceipt?.rewardSummary ? `（已发奖：${q.claimReceipt.rewardSummary}）` : '');
        lines.push(`- 任务 · 「${q.title}」[${statusLabel}]${stepStr ? `：${stepStr}` : ''}${extra}${formatSourceTag(q.lastSource, 'story')}`);
    }

    // 3c. Actors: separated base vs derived attributes, equipped slots, weight
    const actors = Object.values(projection.actors || {}).filter(ac =>
        ac && isAllowedByPerspective(ac.label, ac.id, ac.label, ac.id, ac.lastSource, perspective, forbiddenFloors),
    );
    for (const ac of actors) {
        const derivedEntries = Object.entries(ac.derivedAttributes || {}).map(([k, v]) => {
            const baseV = ac.baseAttributes?.[k];
            return baseV !== undefined && baseV !== v ? `${k}=${v}(基础${baseV})` : `${k}=${v}`;
        });
        const carryLim = ac.derivedAttributes?.carryLimit ?? ac.constraints?.max?.equipWeight;
        const weightPart = carryLim !== undefined ? `负重 ${ac.equipWeight || 0}/${carryLim}` : (ac.equipWeight ? `负重 ${ac.equipWeight}` : '');
        const eqEntries = Object.entries(ac.equipped || {}).map(([slot, iid]) => {
            const inst = projection.instances?.[iid];
            return `${slot}=${inst ? `${inst.name}(${iid})` : iid}`;
        });
        const parts = [];
        if (derivedEntries.length) parts.push(derivedEntries.join('、'));
        if (weightPart) parts.push(weightPart);
        const resEntries = Object.values(ac.resources || {}).map(r =>
            `${r.label}=${r.current === null ? '未知' : r.current}${r.max !== null && r.max !== undefined ? `/${r.max}` : ''}${r.unit || ''}`,
        );
        if (resEntries.length) parts.push(resEntries.join('、'));
        if (eqEntries.length) parts.push(`已装备：${eqEntries.join('，')}`);
        const skillEntries = Object.values(ac.skills || {})
            .filter(sk => sk && sk.known)
            .map(sk => sk.cooldownRemaining > 0 ? `${sk.name}(冷却余${sk.cooldownRemaining})` : `${sk.name}(可用)`);
        if (skillEntries.length) parts.push(`技能：${skillEntries.join('，')}`);
        const activeStatuses = Object.values(ac.statuses || {})
            .filter(st => st && st.active !== false)
            .map(st => st.remainingTicks !== null && st.remainingTicks !== undefined ? `${st.name}(余${st.remainingTicks})` : st.name);
        if (activeStatuses.length) parts.push(`状态：${activeStatuses.join('，')}`);
        if (parts.length) {
            lines.push(`- 角色状态 · ${ac.label}：${parts.join('；')}${formatSourceTag(ac.lastSource, 'story')}`);
        }
    }

    // 3d. Explicit Game Clocks (never derived from wall clock or message counts)
    const clocks = Object.values(projection.clocks || {}).filter(clk =>
        clk && (!forbiddenFloors || !Number.isInteger(clk.lastSource?.floor) || clk.lastSource.floor < 0 || !forbiddenFloors.has(clk.lastSource.floor)),
    );
    for (const clk of clocks) {
        lines.push(`- 规则时钟 · 「${clk.label}」(${clk.id})：第 ${clk.tick} ${clk.unit || '回合'}${formatSourceTag(clk.lastSource, 'story')}`);
    }

    // 3e. Declarative Custom Entities (respecting visibility, units, stable ID disambiguation, and unknown values)
    const isVisibleToPerspective = (visibleTo) => {
        const list = Array.isArray(visibleTo) ? visibleTo.map(v => normalizeEntityKey(v)).filter(Boolean) : [];
        if (!list.length) return false;
        const visSet = new Set(list);
        if (perspective?.mode === 'group_intersection' && Array.isArray(perspective.characters) && perspective.characters.length) {
            return perspective.characters.every(ch => visSet.has(normalizeEntityKey(ch)));
        }
        const candidates = [
            perspective?.character,
            ...(Array.isArray(perspective?.characters) ? perspective.characters : []),
            ...(Array.isArray(perspective?.aliases) ? perspective.aliases : []),
        ]
            .map(s => normalizeEntityKey(s))
            .filter(Boolean);
        return candidates.length > 0 && candidates.some(c => visSet.has(c));
    };
    const isCustomVisible = (visibility, visibleTo, lastSource) => {
        const fl = Number(lastSource?.floor);
        if (forbiddenFloors instanceof Set && Number.isInteger(fl) && fl >= 0 && forbiddenFloors.has(fl)) return false;
        if (!perspective || perspective.mode === 'omniscient') return true;
        if (visibility === 'omniscient') return false;
        if (visibility === 'party') {
            if (perspective.mode === 'public_only') return false;
            if (Array.isArray(visibleTo) && visibleTo.length > 0) {
                return isVisibleToPerspective(visibleTo);
            }
            return true;
        }
        if (visibility === 'private') {
            if (perspective.mode === 'public_only') return false;
            return isVisibleToPerspective(visibleTo);
        }
        return true;
    };
    const customList = Object.values(projection.customEntities || {}).filter(ent =>
        ent && isCustomVisible(ent.visibility || 'public', ent.visibleTo, ent.lastSource),
    );
    const customNameCounts = new Map();
    for (const ent of customList) {
        const nk = normalizeEntityKey(ent.name);
        customNameCounts.set(nk, (customNameCounts.get(nk) || 0) + 1);
    }
    const CUSTOM_KIND_LABELS = {
        party: '队伍',
        character: '角色',
        location: '地点',
        warehouse: '仓库',
        faction: '势力',
        reputation: '声望',
        custom: '自定义',
    };
    for (const ent of customList) {
        const fieldTexts = Object.values(ent.fields || {})
            .filter(f => f && isCustomVisible(f.visibility || ent.visibility || 'public', f.visibleTo || ent.visibleTo, f.lastSource))
            .map(f => {
                const vStr = f.value === null || f.value === undefined
                    ? '未知'
                    : (typeof f.value === 'boolean' ? (f.value ? '是' : '否') : `${f.value}${f.unit || ''}`);
                const lockMark = projection.locks?.[`custom:${ent.id}:${f.id}`]?.locked ? '[已锁]' : '';
                return `${f.label}=${vStr}${lockMark}`;
            });
        if (!fieldTexts.length) continue;
        const dupTag = (customNameCounts.get(normalizeEntityKey(ent.name)) || 0) > 1 ? `[ID:${ent.id}]` : '';
        lines.push(`- ${CUSTOM_KIND_LABELS[ent.kind] || '自定义'} · 「${ent.name}」${dupTag}：${fieldTexts.join('，')}${formatSourceTag(ent.lastSource, 'story')}`);
    }

    // 4. Latest single confirmed change (concise provenance; strictly perspective-gated under restricted POV!)
    const isChangeVisible = ch => {
        if (!ch || !ch.summary) return false;
        if (forbiddenFloors instanceof Set && Number.isInteger(ch.floor) && ch.floor >= 0 && forbiddenFloors.has(ch.floor)) {
            return false;
        }
        if (!perspective || perspective.mode === 'omniscient') return true;
        const vis = ch.visibility || '';
        if (!vis || vis === 'omniscient') return false;
        if (vis === 'public') return true;
        if (vis === 'party' || vis === 'private') {
            return isCustomVisible(vis, ch.visibleTo, { floor: ch.floor });
        }
        if (vis === 'actor_scoped') {
            if (perspective.mode === 'public_only') return false;
            const actorsList = Array.isArray(ch.actors) ? ch.actors : [];
            if (!actorsList.length) return false;
            return actorsList.some(a => isAllowedByPerspective(a.label || a, a.id || a, a.label || a, a.id || a, { floor: ch.floor }, perspective, forbiddenFloors));
        }
        return false;
    };
    if (lines.length && Array.isArray(projection.recentChanges) && projection.recentChanges.length) {
        const latest = [...projection.recentChanges].reverse().find(isChangeVisible);
        if (latest?.summary) {
            lines.push(`- 最近确认变更：${latest.summary}`);
        }
    }

    // 5. Pending verification notices (never fabricated as confirmed values; conservative under restricted POV)
    const activePending = (projection.pending || []).filter(p => {
        if (!p || p.status !== 'pending') return false;
        const fl = Number(p.source?.floor);
        if (forbiddenFloors && Number.isInteger(fl) && fl >= 0 && forbiddenFloors.has(fl)) return false;
        if (perspective && perspective.mode !== 'omniscient') {
            if (perspective.mode === 'public_only') return false;
            const holderHint = p.args?.holderLabel || p.args?.holder || p.args?.actorLabel || p.args?.actor || '';
            if (!holderHint) return false;
            return isAllowedByPerspective(holderHint, holderHint, holderHint, holderHint, p.source, perspective, forbiddenFloors);
        }
        return true;
    }).slice(-3);
    for (const p of activePending) {
        lines.push(`- 【待核实】${p.reason}`);
    }

    if (!lines.length) return '';
    const header = '## 已确认资产与物品状态（以程序核对结果为准，勿自行推算改写）';
    const out = [header];
    let used = header.length;
    for (const line of lines) {
        if (used + line.length + 1 > maxBudget && out.length > 1) break;
        out.push(line);
        used += line.length + 1;
    }
    return out.join('\n');
}

/**
 * Dedicated read-only adapter view for optional Journal HUD integration (`D-04`, `D-06`).
 * Strictly preserves:
 *   - holder vs owner vs container separation (never merges same-name items across holders!)
 *   - exact `0` (`usable: false`, `exhausted: true`) vs `null` (`unknown: true`)
 *   - primary authority (`mvu` / `story` / `manual`) and `syncStatus`
 */
export function buildEconomyJournalView(projection, options = {}) {
    if (!projection || typeof projection !== 'object') {
        return { hasData: false, revision: 0, wallets: [], items: [], instances: [], quests: [], actors: [], clocks: [], templates: [], customEntities: [], locks: {}, pending: [], recentChanges: [] };
    }
    const wallets = Object.values(projection.wallets || {}).map(w => ({
        fieldKey: w.fieldKey,
        holder: w.holderId === DEFAULT_ACTOR ? 'me' : w.holderLabel,
        holderId: w.holderId,
        holderLabel: w.holderLabel,
        currency: w.currencyLabel,
        currencyId: w.currencyId,
        amount: w.amount,
        unknown: w.amount === null || w.amount === undefined,
        authority: w.authority || 'story',
        syncStatus: w.syncStatus || (w.authority === 'mvu' ? 'synced' : 'local_authoritative'),
        sourceFloor: Number.isInteger(w.lastSource?.floor) ? w.lastSource.floor : -1,
    }));

    const items = [];
    for (const s of Object.values(projection.stacks || {})) {
        items.push({
            id: s.fieldKey,
            fieldKey: s.fieldKey,
            kind: 'stack',
            name: s.name,
            count: s.count,
            unknown: s.count === null || s.count === undefined,
            exhausted: s.count === 0,
            usable: Number.isSafeInteger(s.count) && s.count > 0,
            owner: s.holderId === DEFAULT_ACTOR ? 'me' : s.holderLabel,
            holder: s.holderId === DEFAULT_ACTOR ? 'me' : s.holderLabel,
            holderId: s.holderId,
            holderLabel: s.holderLabel || (s.holderId === DEFAULT_ACTOR ? '主角' : s.holderId),
            container: s.containerLabel || '背包',
            containerId: s.containerId || DEFAULT_CONTAINER,
            authority: s.authority || 'story',
            syncStatus: s.syncStatus || (s.authority === 'mvu' ? 'synced' : 'local_authoritative'),
            sourceFloor: Number.isInteger(s.lastSource?.floor) ? s.lastSource.floor : -1,
            evidenceFloors: Number.isInteger(s.lastSource?.floor) && s.lastSource.floor >= 0 ? [s.lastSource.floor] : [],
        });
    }
    for (const inst of Object.values(projection.instances || {})) {
        items.push({
            id: inst.id,
            fieldKey: inst.fieldKey,
            kind: 'instance',
            name: inst.name,
            count: inst.status === 'destroyed' ? 0 : 1,
            unknown: false,
            exhausted: inst.status === 'destroyed',
            usable: inst.status !== 'destroyed',
            owner: inst.ownerId === DEFAULT_ACTOR ? 'me' : inst.ownerLabel,
            ownerLabel: inst.ownerLabel,
            holder: inst.holderId === DEFAULT_ACTOR ? 'me' : inst.holderLabel,
            holderLabel: inst.holderLabel,
            container: inst.containerLabel || '背包',
            containerId: inst.containerId || DEFAULT_CONTAINER,
            equipSlot: inst.equipSlot || '',
            weight: inst.weight || 0,
            modifiers: inst.modifiers ? { ...inst.modifiers } : {},
            equippedBy: inst.equippedBy || '',
            equippedSlot: inst.equippedSlot || '',
            loan: inst.loan ? { ...inst.loan } : null,
            authority: 'story',
            syncStatus: 'local_authoritative',
            sourceFloor: Number.isInteger(inst.lastSource?.floor) ? inst.lastSource.floor : -1,
            evidenceFloors: Number.isInteger(inst.lastSource?.floor) && inst.lastSource.floor >= 0 ? [inst.lastSource.floor] : [],
        });
    }

    const quests = Object.values(projection.quests || {}).map(q => ({
        id: q.id,
        title: q.title,
        actorId: q.actorId,
        actorLabel: q.actorLabel,
        status: q.status,
        readyToSubmit: q.status === 'completable',
        claimable: q.status === 'submitted' && !q.claimed,
        claimed: Boolean(q.claimed || q.status === 'claimed'),
        steps: Array.isArray(q.steps) ? q.steps.map(s => ({ ...s })) : [],
        rewards: q.rewards || { wallets: [], items: [] },
        deadline: q.deadline || null,
        claimReceipt: q.claimReceipt || null,
        sourceFloor: Number.isInteger(q.lastSource?.floor) ? q.lastSource.floor : -1,
    }));

    const actors = Object.values(projection.actors || {}).map(ac => ({
        id: ac.id,
        label: ac.label,
        baseAttributes: { ...(ac.baseAttributes || {}) },
        derivedAttributes: { ...(ac.derivedAttributes || {}) },
        constraints: {
            min: { ...(ac.constraints?.min || {}) },
            max: { ...(ac.constraints?.max || {}) },
        },
        equipped: { ...(ac.equipped || {}) },
        equipWeight: ac.equipWeight || 0,
        resources: ac.resources ? { ...ac.resources } : {},
        skills: ac.skills ? { ...ac.skills } : {},
        statuses: ac.statuses ? { ...ac.statuses } : {},
        sourceFloor: Number.isInteger(ac.lastSource?.floor) ? ac.lastSource.floor : -1,
    }));

    const clocks = Object.values(projection.clocks || {}).map(clk => ({
        id: clk.id,
        label: clk.label,
        unit: clk.unit || '回合',
        tick: clk.tick ?? 0,
        sourceFloor: Number.isInteger(clk.lastSource?.floor) ? clk.lastSource.floor : -1,
    }));

    const templates = Object.values(projection.templates || {}).map(tpl => ({
        templateId: tpl.templateId,
        version: tpl.version,
        name: tpl.name,
        entityCount: Array.isArray(tpl.entities) ? tpl.entities.length : 0,
    }));

    const customEntities = Object.values(projection.customEntities || {}).map(ent => ({
        id: ent.id,
        templateId: ent.templateId || '',
        templateVersion: ent.templateVersion || 1,
        kind: ent.kind || 'custom',
        name: ent.name,
        visibility: ent.visibility || 'public',
        fields: Object.values(ent.fields || {}).map(f => ({
            id: f.id,
            fieldKey: `custom:${ent.id}:${f.id}`,
            label: f.label,
            type: f.type,
            value: f.value,
            unknown: f.value === null || f.value === undefined,
            unit: f.unit || '',
            min: f.min,
            max: f.max,
            enumValues: f.enumValues || null,
            visibility: f.visibility || ent.visibility || 'public',
            authority: f.authority || 'story',
            allowedActions: f.allowedActions || [],
            locked: Boolean(projection.locks?.[`custom:${ent.id}:${f.id}`]?.locked),
            sourceFloor: Number.isInteger(f.lastSource?.floor) ? f.lastSource.floor : -1,
        })),
        unknownFields: ent.unknownFields ? { ...ent.unknownFields } : {},
        sourceFloor: Number.isInteger(ent.lastSource?.floor) ? ent.lastSource.floor : -1,
    }));

    const locks = projection.locks ? { ...projection.locks } : {};

    const pending = (projection.pending || []).filter(p => p?.status === 'pending').map(p => ({
        id: p.id,
        code: p.code,
        reason: p.reason,
        suggestion: p.suggestion || '',
        floor: Number.isInteger(p.source?.floor) ? p.source.floor : -1,
    }));

    return {
        hasData: wallets.length > 0 || items.length > 0 || quests.length > 0 || actors.length > 0 || clocks.length > 0 || customEntities.length > 0 || pending.length > 0,
        revision: Number(projection.revision || 0),
        wallets,
        items,
        instances: items.filter(it => it.kind === 'instance'),
        quests,
        actors,
        clocks,
        templates,
        customEntities,
        locks,
        pending,
        recentChanges: Array.isArray(projection.recentChanges) ? projection.recentChanges.slice(-10) : [],
        bindingStatuses: projection.bindingStatuses || {},
    };
}

/**
 * Small inspection entry answering: what changed this turn, why an entry did not settle, and how to correct it.
 */
export function buildEconomyInspectorSummary(projection, ledger) {
    const view = buildEconomyJournalView(projection);
    const auditLog = Array.isArray(ledger?.auditLog) ? ledger.auditLog.slice(-16) : [];
    const unsettled = [
        ...view.pending,
        ...auditLog
            .filter(entry => entry && ['rejected', 'ignored', 'skipped_by_authority'].includes(entry.status))
            .slice(-8)
            .map(entry => ({
                code: entry.code || 'UNSETTLED',
                status: entry.status,
                action: entry.action || '',
                reason: entry.reason || '',
                floor: Number.isInteger(entry.source?.floor) ? entry.source.floor : -1,
                at: entry.at || '',
            })),
    ];
    return {
        revision: Number(ledger?.revision || projection?.revision || 0),
        wallets: view.wallets,
        items: view.items,
        quests: view.quests,
        actors: view.actors,
        clocks: view.clocks,
        templates: view.templates,
        customEntities: view.customEntities,
        locks: view.locks,
        bindings: projection?.bindingStatuses || {},
        recentChanges: view.recentChanges,
        pending: view.pending,
        unsettled,
        auditLog,
    };
}

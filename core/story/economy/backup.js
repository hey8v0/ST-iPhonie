/**
 * Phase D — Safe Economy Backup, Round-Trip Export/Import, Branch Rebase, and Carry-Over Snapshot Folding.
 *
 * Guarantees:
 * - Zero `__proto__` / `constructor` / `prototype` injection on import.
 * - Preserves source mappings (`messageId`, `swipeKey`, `revision`, `operation`) across export/import.
 * - Rebases cleanly on branch/fork/truncation from common prefix (`D-07`).
 * - Folds confirmed state into `baseline` with `inheritedFromSnapshot: true` on carry-over to new window
 *   so truncation/rebuild NEVER replays already-included historical actions twice (`D-07`).
 */

import {
    ECONOMY_SCHEMA_VERSION,
    createEmptyEconomyLedger,
    hasDangerousKeys,
    makeOperationIdempotencyKey,
    makeOperationSlotKey,
    normalizeEconomyLedger,
} from './schema.js';
import { buildLiveFloorSnapshotMap, isEventSourceActiveInLiveChat, replayEconomyLedger } from './engine.js';
import { detectForbiddenScriptContent, validateDeclarativeTemplate } from './custom-templates.js';

function clone(value) {
    return typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));
}

export function validateEconomyBackup(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('资产与物品账本备份格式无效');
    }
    if (hasDangerousKeys(raw)) {
        throw new Error('资产与物品账本备份包含非法原型键，已拒绝导入');
    }
    if (raw.schemaVersion !== ECONOMY_SCHEMA_VERSION) {
        throw new Error(`不支持的账本备份版本：${String(raw.schemaVersion)}`);
    }
    if (!raw.baseline || typeof raw.baseline !== 'object' || !raw.baseline.snapshot) {
        throw new Error('账本备份缺少 baseline.snapshot');
    }
    if (!Array.isArray(raw.events) || !Array.isArray(raw.decisions)) {
        throw new Error('账本备份缺少 events 或 decisions 列表');
    }
    // P1-3: Full anti-script scan across baseline snapshot, events, pending, and decisions!
    const snapScriptHit = detectForbiddenScriptContent(raw.baseline.snapshot);
    if (snapScriptHit) throw new Error(`账本基线安全校验失败：${snapScriptHit}`);
    const eventsScriptHit = detectForbiddenScriptContent(raw.events);
    if (eventsScriptHit) throw new Error(`账本事件安全校验失败：${eventsScriptHit}`);
    if (Array.isArray(raw.pending)) {
        const pendingScriptHit = detectForbiddenScriptContent(raw.pending, 0, { allowErrorCodeKey: true });
        if (pendingScriptHit) throw new Error(`账本待核实记录安全校验失败：${pendingScriptHit}`);
    }
    const decisionsScriptHit = detectForbiddenScriptContent(raw.decisions);
    if (decisionsScriptHit) throw new Error(`账本决策安全校验失败：${decisionsScriptHit}`);

    const snapTemplates = raw.baseline.snapshot?.templates;
    if (snapTemplates && typeof snapTemplates === 'object') {
        for (const tpl of Object.values(snapTemplates)) {
            const check = validateDeclarativeTemplate(tpl);
            if (!check.ok) throw new Error(`账本基线模板校验失败：${check.reason}`);
        }
    }
    for (const ev of raw.events) {
        if (ev?.action === 'template_apply') {
            const check = validateDeclarativeTemplate(ev.args?.template ?? ev.args);
            if (!check.ok) throw new Error(`账本事件模板校验失败：${check.reason}`);
        }
    }
    return normalizeEconomyLedger(raw, { chatScope: raw.chatScope || '' });
}

export function exportEconomyBackup(rawLedger) {
    const normalized = normalizeEconomyLedger(rawLedger);
    return clone({
        schemaVersion: ECONOMY_SCHEMA_VERSION,
        revision: normalized.revision,
        nextSequence: normalized.nextSequence,
        chatScope: normalized.chatScope,
        baseline: normalized.baseline,
        bindings: normalized.bindings,
        events: normalized.events,
        decisions: normalized.decisions,
        pending: normalized.pending,
        settings: normalized.settings,
    });
}

export function importEconomyBackup(raw, { targetChatScope = '' } = {}) {
    const validated = validateEconomyBackup(raw);
    if (targetChatScope) {
        validated.chatScope = String(targetChatScope);
        for (const ev of validated.events) {
            if (ev && ev.scope) ev.scope.chat = validated.chatScope;
        }
    }
    return validated;
}

/**
 * Rebases an economy ledger when a chat is forked into a branch or truncated to `maxFloor` (`D-07`).
 * - Prunes events, decisions, and pending records from floors `> maxFloor` or diverged swipes/messages.
 * - Updates `chatScope` and `branch` when forked so brother branches NEVER write back to parent or inherit future assets.
 * - Returns `{ ledger, prunedCount }`.
 */
export function rebaseEconomyLedgerForBranch(rawLedger, {
    maxFloor = Infinity,
    liveChat = null,
    chronicleSources = null,
    newChatScope = '',
    branchName = '',
    branchedCopy = false,
} = {}) {
    if (!rawLedger || typeof rawLedger !== 'object') {
        return { ledger: rawLedger, prunedCount: 0 };
    }
    const ledger = normalizeEconomyLedger(rawLedger, { chatScope: newChatScope || rawLedger.chatScope || '' });
    const liveFloorMap = Array.isArray(liveChat) ? buildLiveFloorSnapshotMap(liveChat, chronicleSources) : null;
    const cutoff = Number.isInteger(maxFloor) ? maxFloor : Infinity;

    let prunedCount = 0;
    const next = clone(ledger);
    if (newChatScope) next.chatScope = String(newChatScope);

    const keepEvent = ev => {
        if (!ev) return false;
        const fl = Number(ev.source?.floor);
        if (Number.isInteger(fl) && fl >= 0) {
            if (fl > cutoff) return false;
            if (branchedCopy && liveFloorMap && !isEventSourceActiveInLiveChat(ev, liveFloorMap, { asOfFloor: cutoff })) {
                return false;
            }
        }
        return true;
    };

    const prevEventCount = next.events.length;
    next.events = next.events.filter(keepEvent);
    prunedCount += prevEventCount - next.events.length;

    const keptIds = new Set(next.events.map(ev => ev.id));
    const prevDecCount = next.decisions.length;
    next.decisions = next.decisions.filter(d => {
        if (!d) return false;
        if (Number.isInteger(d.floor) && d.floor >= 0 && d.floor > cutoff) return false;
        if (d.eventId && !keptIds.has(d.eventId)) return false;
        return true;
    });
    prunedCount += prevDecCount - next.decisions.length;

    const prevPendCount = next.pending.length;
    next.pending = next.pending.filter(p => {
        if (!p) return false;
        const fl = Number(p.source?.floor);
        if (Number.isInteger(fl) && fl >= 0) {
            if (fl > cutoff) return false;
            if (branchedCopy && liveFloorMap && !isEventSourceActiveInLiveChat({ source: p.source }, liveFloorMap, { asOfFloor: cutoff })) {
                return false;
            }
        }
        return true;
    });
    prunedCount += prevPendCount - next.pending.length;

    let scopeRebound = false;
    const effectiveNewScope = String(newChatScope || '').trim();
    if (branchedCopy || (effectiveNewScope && ledger.chatScope && effectiveNewScope !== ledger.chatScope)) {
        if (effectiveNewScope && next.chatScope !== effectiveNewScope) {
            next.chatScope = effectiveNewScope;
            scopeRebound = true;
        }
        for (const ev of next.events) {
            if (effectiveNewScope && ev.scope.chat !== effectiveNewScope) {
                ev.scope.chat = effectiveNewScope;
                ev.opKey = makeOperationIdempotencyKey({
                    chatScope: effectiveNewScope,
                    messageId: ev.source?.messageId,
                    swipeKey: ev.source?.swipeKey,
                    revision: ev.source?.revision,
                    operation: ev.source?.operation,
                });
                ev.slotKey = makeOperationSlotKey({
                    chatScope: effectiveNewScope,
                    messageId: ev.source?.messageId,
                    swipeKey: ev.source?.swipeKey,
                    operation: ev.source?.operation,
                });
                scopeRebound = true;
            }
            if (branchName && ev.scope.branch !== branchName) {
                ev.scope.branch = String(branchName);
            }
        }
        if (prunedCount > 0 || scopeRebound) {
            next.auditLog = next.auditLog.filter(entry => {
                const fl = Number(entry?.source?.floor);
                return !Number.isInteger(fl) || fl < 0 || fl <= cutoff;
            });
        }
    }

    if (prunedCount > 0 || scopeRebound) {
        next.revision = Number(ledger.revision || 0) + 1;
    }

    return { ledger: next, prunedCount, scopeRebound };
}

/**
 * Remaps floor indices in an economy ledger after mid-chat floor deletions or insertions (`P1-1 / D-07`).
 * Follows the exact monotonic `shiftMap` semantics of `remapFactsFloorShifts`:
 * - Floors present in `shiftMap` move to their new index.
 * - Unmapped floors lying inside `[newFl, oldFl)` of any downward shift were deleted and their events are dropped.
 */
export function remapEconomyFloorShifts(ledger, shiftMap) {
    if (!ledger || typeof ledger !== 'object' || !(shiftMap instanceof Map) || !shiftMap.size) {
        return { mutated: false, shiftedCount: 0, droppedCount: 0 };
    }
    const downwardShifts = [];
    for (const [oldFl, newFl] of shiftMap.entries()) {
        if (Number.isInteger(oldFl) && Number.isInteger(newFl) && newFl < oldFl) {
            downwardShifts.push([oldFl, newFl]);
        }
    }
    const isFloorDeleted = fl => {
        if (!Number.isInteger(fl) || fl < 0) return false;
        if (shiftMap.has(fl)) return false;
        for (let i = 0; i < downwardShifts.length; i += 1) {
            const [oldFl, newFl] = downwardShifts[i];
            if (newFl <= fl && fl < oldFl) return true;
        }
        return false;
    };

    let shiftedCount = 0;
    let droppedCount = 0;
    const chatScope = String(ledger.chatScope || '');

    const remapSourceObj = src => {
        if (!src || typeof src !== 'object') return false;
        const fl = Number(src.floor);
        if (!Number.isInteger(fl) || fl < 0) return false;
        if (shiftMap.has(fl)) {
            const nextFl = shiftMap.get(fl);
            if (nextFl !== fl) {
                src.floor = nextFl;
                if (src.messageId === `floor:${fl}`) {
                    src.messageId = `floor:${nextFl}`;
                }
                shiftedCount += 1;
                return true;
            }
        }
        return false;
    };

    if (Array.isArray(ledger.events)) {
        const keptEvents = [];
        for (const ev of ledger.events) {
            if (!ev) continue;
            const fl = Number(ev.source?.floor);
            if (Number.isInteger(fl) && fl >= 0 && isFloorDeleted(fl)) {
                droppedCount += 1;
                continue;
            }
            if (remapSourceObj(ev.source)) {
                ev.opKey = makeOperationIdempotencyKey({
                    chatScope: ev.scope?.chat || chatScope,
                    messageId: ev.source?.messageId,
                    swipeKey: ev.source?.swipeKey,
                    revision: ev.source?.revision,
                    operation: ev.source?.operation,
                });
                ev.slotKey = makeOperationSlotKey({
                    chatScope: ev.scope?.chat || chatScope,
                    messageId: ev.source?.messageId,
                    swipeKey: ev.source?.swipeKey,
                    operation: ev.source?.operation,
                });
            }
            keptEvents.push(ev);
        }
        ledger.events = keptEvents;
    }

    const keptEventIds = new Set((ledger.events || []).map(ev => ev.id));
    if (Array.isArray(ledger.decisions)) {
        const keptDecisions = [];
        for (const d of ledger.decisions) {
            if (!d) continue;
            if (d.eventId && !keptEventIds.has(d.eventId)) { droppedCount += 1; continue; }
            const fl = Number(d.floor);
            if (Number.isInteger(fl) && fl >= 0) {
                if (isFloorDeleted(fl)) { droppedCount += 1; continue; }
                if (shiftMap.has(fl) && shiftMap.get(fl) !== fl) {
                    d.floor = shiftMap.get(fl);
                    shiftedCount += 1;
                }
            }
            keptDecisions.push(d);
        }
        ledger.decisions = keptDecisions;
    }

    if (Array.isArray(ledger.pending)) {
        const keptPending = [];
        for (const p of ledger.pending) {
            if (!p) continue;
            const fl = Number(p.source?.floor);
            if (Number.isInteger(fl) && fl >= 0 && isFloorDeleted(fl)) {
                droppedCount += 1;
                continue;
            }
            remapSourceObj(p.source);
            keptPending.push(p);
        }
        ledger.pending = keptPending;
    }

    if (Array.isArray(ledger.auditLog)) {
        const keptAudit = [];
        for (const entry of ledger.auditLog) {
            if (!entry) continue;
            const fl = Number(entry.source?.floor);
            if (Number.isInteger(fl) && fl >= 0 && isFloorDeleted(fl)) {
                droppedCount += 1;
                continue;
            }
            remapSourceObj(entry.source);
            keptAudit.push(entry);
        }
        ledger.auditLog = keptAudit;
    }

    if (ledger.baseline && typeof ledger.baseline === 'object') {
        if (Number.isInteger(ledger.baseline.floor) && shiftMap.has(ledger.baseline.floor) && shiftMap.get(ledger.baseline.floor) !== ledger.baseline.floor) {
            ledger.baseline.floor = shiftMap.get(ledger.baseline.floor);
            shiftedCount += 1;
        }
        if (Number.isInteger(ledger.baseline.inheritedTailMaxFloor) && ledger.baseline.inheritedTailMaxFloor >= 0) {
            const tf = ledger.baseline.inheritedTailMaxFloor;
            if (shiftMap.has(tf) && shiftMap.get(tf) !== tf) {
                ledger.baseline.inheritedTailMaxFloor = shiftMap.get(tf);
                shiftedCount += 1;
            } else if (isFloorDeleted(tf)) {
                ledger.baseline.inheritedTailMaxFloor = Math.max(-1, tf - 1);
                shiftedCount += 1;
            }
        }
        const snap = ledger.baseline.snapshot;
        if (snap && typeof snap === 'object') {
            for (const bucket of [snap.wallets, snap.stacks, snap.instances]) {
                if (!bucket || typeof bucket !== 'object') continue;
                for (const item of Object.values(bucket)) {
                    if (!item || typeof item !== 'object') continue;
                    remapSourceObj(item.lastSource);
                    if (item.loan && Number.isInteger(item.loan.floor) && shiftMap.has(item.loan.floor)) {
                        item.loan.floor = shiftMap.get(item.loan.floor);
                        shiftedCount += 1;
                    }
                }
            }
            if (snap.loans && typeof snap.loans === 'object') {
                for (const loan of Object.values(snap.loans)) {
                    if (!loan || typeof loan !== 'object') continue;
                    if (Number.isInteger(loan.lentFloor) && shiftMap.has(loan.lentFloor)) {
                        loan.lentFloor = shiftMap.get(loan.lentFloor);
                        shiftedCount += 1;
                    }
                    if (Number.isInteger(loan.returnedFloor) && shiftMap.has(loan.returnedFloor)) {
                        loan.returnedFloor = shiftMap.get(loan.returnedFloor);
                        shiftedCount += 1;
                    }
                }
            }
            if (snap.quests && typeof snap.quests === 'object') {
                for (const quest of Object.values(snap.quests)) {
                    if (!quest || typeof quest !== 'object') continue;
                    remapSourceObj(quest.lastSource);
                    if (quest.claimReceipt && Number.isInteger(quest.claimReceipt.floor) && shiftMap.has(quest.claimReceipt.floor)) {
                        quest.claimReceipt.floor = shiftMap.get(quest.claimReceipt.floor);
                        shiftedCount += 1;
                    }
                    if (Array.isArray(quest.deliveries)) {
                        for (const del of quest.deliveries) {
                            if (del && Number.isInteger(del.floor) && shiftMap.has(del.floor)) {
                                del.floor = shiftMap.get(del.floor);
                                shiftedCount += 1;
                            }
                        }
                    }
                }
            }
            if (snap.actors && typeof snap.actors === 'object') {
                for (const actor of Object.values(snap.actors)) {
                    if (!actor || typeof actor !== 'object') continue;
                    remapSourceObj(actor.lastSource);
                    for (const map of [actor.resources, actor.skills, actor.statuses]) {
                        if (!map || typeof map !== 'object') continue;
                        for (const entry of Object.values(map)) {
                            if (entry && typeof entry === 'object') remapSourceObj(entry.lastSource);
                        }
                    }
                }
            }
            if (snap.clocks && typeof snap.clocks === 'object') {
                for (const clk of Object.values(snap.clocks)) {
                    if (clk && typeof clk === 'object') remapSourceObj(clk.lastSource);
                }
            }
            if (snap.templates && typeof snap.templates === 'object') {
                for (const tpl of Object.values(snap.templates)) {
                    if (tpl && typeof tpl === 'object') remapSourceObj(tpl.lastSource);
                }
            }
            if (snap.customEntities && typeof snap.customEntities === 'object') {
                for (const ent of Object.values(snap.customEntities)) {
                    if (!ent || typeof ent !== 'object') continue;
                    remapSourceObj(ent.lastSource);
                    if (ent.fields && typeof ent.fields === 'object') {
                        for (const f of Object.values(ent.fields)) {
                            if (f && typeof f === 'object') remapSourceObj(f.lastSource);
                        }
                    }
                }
            }
            if (snap.locks && typeof snap.locks === 'object') {
                for (const lk of Object.values(snap.locks)) {
                    if (lk && typeof lk === 'object') remapSourceObj(lk.lastSource);
                }
            }
        }
    }

    if (ledger.bindings && typeof ledger.bindings === 'object') {
        for (const b of Object.values(ledger.bindings)) {
            if (!b || typeof b !== 'object' || !b.lastConfirmedSource) continue;
            const fl = Number(b.lastConfirmedSource.floor);
            if (Number.isInteger(fl) && fl >= 0 && isFloorDeleted(fl)) {
                b.lastConfirmedSource.floor = -1;
                shiftedCount += 1;
            } else {
                remapSourceObj(b.lastConfirmedSource);
            }
        }
    }

    const mutated = shiftedCount > 0 || droppedCount > 0;
    if (mutated) {
        ledger.revision = Number(ledger.revision || 0) + 1;
    }
    return { mutated, shiftedCount, droppedCount };
}

/**
 * Folds confirmed economy state as of `asOfFloor` into an inherited snapshot baseline
 * for carrying over into a brand-new chat window (`D-07`).
 * Because `inheritedFromSnapshot: true` and `events: []`, subsequent replays or truncations
 * inside the new chat window will NEVER replay already-included actions twice!
 */
export function buildCarriedEconomySnapshot(rawLedger, {
    asOfFloor = Infinity,
    liveChat = null,
    chronicleSources = null,
    mvuStatData = null,
    mvuParsedItems = null,
    mvuAvailable = false,
    sourceChatId = '',
} = {}) {
    if (!rawLedger || typeof rawLedger !== 'object') return null;
    const ledger = normalizeEconomyLedger(rawLedger);
    const proj = replayEconomyLedger(ledger, {
        asOfFloor,
        liveChat,
        chronicleSources,
        mvuStatData,
        mvuParsedItems,
        mvuAvailable,
        chatScope: ledger.chatScope,
    });
    const carried = createEmptyEconomyLedger('');
    carried.baseline = {
        floor: 0,
        revision: 0,
        inheritedFromSnapshot: true,
        inheritedTailMaxFloor: -1,
        baselineSourceId: String(sourceChatId || ledger.chatScope || ''),
        snapshot: {
            wallets: clone(proj.wallets || {}),
            stacks: clone(proj.stacks || {}),
            instances: clone(proj.instances || {}),
            loans: clone(proj.loans || {}),
            quests: clone(proj.quests || {}),
            actors: clone(proj.actors || {}),
            clocks: clone(proj.clocks || {}),
            templates: clone(proj.templates || {}),
            customEntities: clone(proj.customEntities || {}),
            locks: clone(proj.locks || {}),
            unknownPreserved: clone(proj.unknownPreserved || {}),
        },
    };
    // Preserve bindings with aligned baseline revision = 0 for the new window
    for (const [fk, b] of Object.entries(ledger.bindings || {})) {
        if (!b) continue;
        carried.bindings[fk] = {
            ...clone(b),
            alignedBaselineRevision: 0,
        };
    }
    carried.settings = clone(ledger.settings);
    return carried;
}

// Pure card CRUD, conflict resolution, merge & undo operations extracted from core/story/facts/model.js.
import { getHash } from '../shared/text.js';
import {
    factFields,
    factFieldLimits,
    text,
    normalizeName,
    normalizeTriggers,
    normalizeRelations,
    mergeRelations,
    normalizeConfidence,
    normalizeFieldConfidence,
    MAX_ACTIVE_FIELD_SEGMENTS,
    IMMUTABLE_TRANSITION_FIELDS,
    cardMilestonesCache,
    floorList,
    findCard,
    noteFieldOf,
    appendText,
} from './schema.js';
import {
    segmentsMatchFieldText,
    isSourceListStale,
    isSegmentStale,
    normalizeFieldEvidence,
    effectiveFieldValue,
    normalizeReflectionSource,
    normalizeReflectionSourceList,
    effectiveMilestoneText,
    isThreadStatusSettled,
    normalizeTimelineEvidence,
} from './evidence-read.js';
import {
    inferMilestoneImportance,
    normalizeMilestone,
    allCardMilestones,
    appendCardMilestone,
    transitionFields,
    recordTransition,
} from './milestones.js';
import { normalizeCard } from './normalize.js';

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
        const isUserEditEntry = entry.trigger === 'user';
        const entryIdx = facts.history.indexOf(entry);
        const laterUserEditExists = isUserEditEntry && facts.history.some((h, hi) =>
            hi > entryIdx && h && !h.undone && h.trigger === 'user'
            && Array.isArray(h.changes) && h.changes.some(c => c?.cardId === card.id),
        );
        const editedSince = isUserEditEntry ? laterUserEditExists : (card.updatedBy === 'user');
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
            const keepUserStatusBy = !isUserEditEntry && card.statusBy === 'user' && change.statusBefore === change.statusAfter;
            const prevUserStatusBy = card.statusBy;
            Object.assign(card, change.metaBefore, {
                ...(change.metaBefore.aliases ? { aliases: [...change.metaBefore.aliases] } : {}),
                ...(change.metaBefore.triggers ? { triggers: [...change.metaBefore.triggers] } : {}),
                ...(change.metaBefore.relations ? { relations: change.metaBefore.relations.map(item => ({ ...item })) } : {}),
                ...(change.metaBefore.causalFloors ? { causalFloors: [...change.metaBefore.causalFloors] } : {}),
                ...(change.metaBefore.fieldConfidence ? { fieldConfidence: { ...change.metaBefore.fieldConfidence } } : {}),
                ...(change.metaBefore.fieldEvidence ? { fieldEvidence: structuredClone(change.metaBefore.fieldEvidence) } : {}),
                ...(change.metaBefore.asOf ? { asOf: { ...change.metaBefore.asOf } } : {}),
                ...(Array.isArray(change.metaBefore.userFields) ? { userFields: [...change.metaBefore.userFields] } : {}),
                ...(change.metaBefore.userFieldFloors ? { userFieldFloors: { ...change.metaBefore.userFieldFloors } } : {}),
                ...(change.metaBefore.floors ? { floors: [...change.metaBefore.floors] } : {}),
                ...('pinned' in change.metaBefore ? { pinned: !!change.metaBefore.pinned } : {}),
            });
            if (!change.metaBefore.userFieldFloors && card.userFieldFloors) delete card.userFieldFloors;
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
            for (const key of factFields[card.kind]) {
                const beforeVal = change.before?.[key] ?? '', afterVal = change.after?.[key] ?? '';
                if (beforeVal === afterVal) continue;
                if (card.userFields?.includes(key)) continue;
                const prevEv = change.metaBefore?.fieldEvidence?.[key];
                if (prevEv) {
                    card.fieldEvidence = { ...(card.fieldEvidence || {}), [key]: structuredClone(prevEv) };
                } else if (card.fieldEvidence && key in card.fieldEvidence) {
                    delete card.fieldEvidence[key];
                }
                const prevConf = change.metaBefore?.fieldConfidence?.[key];
                if (prevConf) {
                    card.fieldConfidence = { ...(card.fieldConfidence || {}), [key]: prevConf };
                } else if (card.fieldConfidence && key in card.fieldConfidence) {
                    delete card.fieldConfidence[key];
                }
            }
            if (card.fieldEvidence && !Object.keys(card.fieldEvidence).length) delete card.fieldEvidence;
            if (card.fieldConfidence && !Object.keys(card.fieldConfidence).length) delete card.fieldConfidence;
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
    if ((entry.reflectionAfter || entry.reflectionAsOfChanged) && entry.reflectionBefore && typeof entry.reflectionBefore === 'object') {
        facts.reflection = structuredClone(entry.reflectionBefore);
    }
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
        const prevUserLocked = card.userFields?.includes(conflict.field) || false;
        const prevConf = prevUserLocked ? 'fact' : (card.fieldConfidence?.[conflict.field] || card.confidence || '');
        const prevEv = card.fieldEvidence?.[conflict.field] ? structuredClone(card.fieldEvidence[conflict.field]) : null;
        editCard(facts, card.id, { fields: { [conflict.field]: conflict.says } }, now);
        if (transitionFields(card.kind).includes(conflict.field) && from !== card.fields[conflict.field]) {
            recordTransition(card, {
                field: conflict.field, from, to: card.fields[conflict.field],
                floor: conflict.floorTo ?? null, at: now, entryId: facts.history.at(-1)?.id || null,
                fromConfidence: prevConf, fromEvidence: prevEv, fromUserLocked: prevUserLocked,
                toConfidence: 'fact', toUserLocked: true,
            });
        }
        if ((IMMUTABLE_TRANSITION_FIELDS[card.kind] || []).includes(conflict.field) && from !== card.fields[conflict.field]) {
            const toVal = card.fields[conflict.field] || '';
            if (!(card.kind === 'thread' && conflict.field === '状态' && !isThreadStatusSettled(toVal))) {
                const fromEvidence = normalizeTimelineEvidence(prevEv);
                const resolvedMs = {
                    field: conflict.field,
                    text: '',
                    ...(from ? { from } : {}),
                    to: toVal,
                    ...(prevConf ? { fromConfidence: prevConf } : {}),
                    ...(fromEvidence ? { fromEvidence } : {}),
                    ...(prevUserLocked ? { fromUserLocked: true } : {}),
                    floor: conflict.floorTo ?? null,
                    confidence: 'fact',
                    verified: true,
                    immutable: true,
                    archivedAt: now,
                    entryId: null,
                };
                resolvedMs.text = effectiveMilestoneText(resolvedMs);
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

export function editCard(facts, cardId, { name, aliases, triggers, relations, confidence, fieldConfidence, fieldEvidence, fields = {}, fieldLocks = null, lockChangedFields = true, lockFloor = null, status, pinned } = {}, now = new Date().toISOString()) {
    const card = facts.cards.find(item => item.id === cardId);
    if (!card) return null;
    const before = { ...card.fields }, statusBefore = card.status;
    const metaBefore = {
        name: card.name,
        aliases: [...(card.aliases || [])],
        triggers: [...(card.triggers || [])],
        triggersBy: card.triggersBy,
        relations: Array.isArray(card.relations) ? card.relations.map(item => ({ ...item })) : undefined,
        confidence: card.confidence,
        fieldConfidence: card.fieldConfidence ? { ...card.fieldConfidence } : undefined,
        fieldEvidence: card.fieldEvidence ? structuredClone(card.fieldEvidence) : undefined,
        userFields: [...(card.userFields || [])],
        userFieldFloors: card.userFieldFloors ? { ...card.userFieldFloors } : undefined,
        statusBy: card.statusBy,
        pinned: !!card.pinned,
        updatedBy: card.updatedBy,
        updatedAt: card.updatedAt,
    };
    const effectiveLockFloor = Number.isInteger(lockFloor) && lockFloor >= 0 ? lockFloor : null;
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
        const explicitLock = fieldLocks && typeof fieldLocks === 'object' && key in fieldLocks;
        if (lockChangedFields !== false && !explicitLock && !card.userFields.includes(key)) {
            card.userFields.push(key);
            if (effectiveLockFloor !== null) {
                card.userFieldFloors = { ...(card.userFieldFloors || {}), [key]: effectiveLockFloor };
            }
        } else if (lockChangedFields !== false && !explicitLock && card.userFields.includes(key) && effectiveLockFloor !== null) {
            card.userFieldFloors = { ...(card.userFieldFloors || {}), [key]: effectiveLockFloor };
        }
        if (card.fieldConfidence?.[key] && card.fieldConfidence[key] !== 'fact') {
            card.fieldConfidence = { ...card.fieldConfidence, [key]: 'fact' };
        }
        const explicitFieldEv = fieldEvidence && typeof fieldEvidence === 'object' && key in fieldEvidence;
        if (!explicitFieldEv && card.fieldEvidence && key in card.fieldEvidence) {
            const nextFe = { ...card.fieldEvidence };
            delete nextFe[key];
            if (Object.keys(nextFe).length) card.fieldEvidence = nextFe;
            else delete card.fieldEvidence;
        }
    }
    if (fieldLocks && typeof fieldLocks === 'object') {
        const nextLocked = new Set(Array.isArray(card.userFields) ? card.userFields : []);
        const nextLockFloors = card.userFieldFloors ? { ...card.userFieldFloors } : {};
        for (const key of factFields[card.kind]) {
            if (!(key in fieldLocks)) continue;
            if (fieldLocks[key] && card.fields[key]) {
                nextLocked.add(key);
                if (effectiveLockFloor !== null) nextLockFloors[key] = effectiveLockFloor;
            } else {
                nextLocked.delete(key);
                delete nextLockFloors[key];
            }
        }
        card.userFields = [...nextLocked];
        if (Object.keys(nextLockFloors).length) card.userFieldFloors = nextLockFloors;
        else delete card.userFieldFloors;
    }
    if ((status === 'active' || status === 'retired') && status !== card.status) { card.status = status; card.statusBy = 'user'; }
    if (typeof pinned === 'boolean') card.pinned = pinned;
    card.updatedAt = now;
    card.updatedBy = 'user';
    facts.revision += 1;
    const entry = { id: `facts-${getHash(`${now}|${facts.revision}|${cardId}`)}`, at: now, trigger: 'user', stageHash: null, taskId: null,
        ...(effectiveLockFloor !== null ? { floorAt: effectiveLockFloor } : {}),
        changes: [{ cardId, kind: card.kind, name: card.name, created: false, before, after: { ...card.fields }, statusBefore, statusAfter: card.status, metaBefore, kept: [] }],
        reflectionBefore: { ...facts.reflection }, reflectionAfter: null, warnings: [], undone: false };
    facts.history.push(entry);
    facts.history = facts.history.slice(-60);
    return card;
}

export function createCard(facts, { kind, name, aliases = [], triggers = [], relations = [], fields = {}, fieldLocks = null, lockChangedFields = true, lockFloor = null, pinned = false }, now = new Date().toISOString()) {
    const card = normalizeCard({ kind, name, aliases, triggers, triggersBy: triggers?.length ? 'user' : 'facts', relations, fields, pinned, updatedAt: now, updatedBy: 'user' }, facts.cards.length);
    if (!card) return null;
    card.id = `fact-${getHash(`${kind}|${name}|${now}|${facts.cards.length}`)}`;
    if (fieldLocks && typeof fieldLocks === 'object') {
        card.userFields = factFields[card.kind].filter(key => card.fields[key] && fieldLocks[key]);
    } else if (lockChangedFields === false) {
        card.userFields = [];
    } else {
        card.userFields = Object.keys(card.fields).filter(key => card.fields[key]);
    }
    const effectiveLockFloor = Number.isInteger(lockFloor) && lockFloor >= 0 ? lockFloor : null;
    if (effectiveLockFloor !== null && card.userFields.length) {
        card.userFieldFloors = Object.fromEntries(card.userFields.map(key => [key, effectiveLockFloor]));
    }
    facts.cards.push(card);
    facts.revision += 1;
    facts.history.push({ id: `facts-${getHash(`${now}|${facts.revision}|${card.id}`)}`, at: now, trigger: 'user', stageHash: null, taskId: null,
        ...(effectiveLockFloor !== null ? { floorAt: effectiveLockFloor } : {}),
        changes: [{ cardId: card.id, kind: card.kind, name: card.name, created: true, before: null, after: { ...card.fields }, statusBefore: null, statusAfter: 'active', kept: [] }],
        reflectionBefore: { ...facts.reflection }, reflectionAfter: null, warnings: [], undone: false });
    facts.history = facts.history.slice(-60);
    return card;
}

export function extractEvidenceSourceRefs(evObj) {
    if (!evObj || typeof evObj !== 'object') return [];
    if (Array.isArray(evObj.sources) && evObj.sources.length) return normalizeReflectionSourceList(evObj.sources);
    if (Array.isArray(evObj.segments) && evObj.segments.length) {
        return normalizeReflectionSourceList(evObj.segments.flatMap(seg =>
            Array.isArray(seg?.sources) && seg.sources.length ? seg.sources : [normalizeReflectionSource({
                ...(seg?.floor != null ? { floor: seg.floor } : {}),
                ...(seg?.sourceChatId ? { sourceChatId: seg.sourceChatId } : {}),
                ...(seg?.sourceFloor != null ? { sourceFloor: seg.sourceFloor } : {}),
                ...(seg?.textHash ? { textHash: seg.textHash } : {}),
                ...(seg?.swipeKey ? { swipeKey: seg.swipeKey } : {}),
                ...(seg?.stale ? { stale: true } : {}),
            })].filter(Boolean),
        ));
    }
    const single = normalizeReflectionSource({
        ...(evObj.floor != null ? { floor: evObj.floor } : {}),
        ...(evObj.sourceChatId ? { sourceChatId: evObj.sourceChatId } : {}),
        ...(evObj.sourceFloor != null ? { sourceFloor: evObj.sourceFloor } : {}),
        ...(evObj.textHash ? { textHash: evObj.textHash } : {}),
        ...(evObj.swipeKey ? { swipeKey: evObj.swipeKey } : {}),
        ...(evObj.stale ? { stale: true } : {}),
    });
    return single ? [single] : [];
}

export function buildSegmentsFromField(val, evObj, confVal, lockedFlag) {
    if (Array.isArray(evObj?.segments) && evObj.segments.length && segmentsMatchFieldText(val, evObj.segments)) {
        return structuredClone(evObj.segments);
    }
    return [{
        text: val,
        ...(evObj?.quote ? { quote: evObj.quote } : {}),
        ...(evObj?.floor != null ? { floor: evObj.floor } : {}),
        ...(evObj?.sourceChatId ? { sourceChatId: evObj.sourceChatId } : {}),
        ...(evObj?.sourceFloor != null ? { sourceFloor: evObj.sourceFloor } : {}),
        ...(evObj?.textHash ? { textHash: evObj.textHash } : {}),
        ...(evObj?.swipeKey ? { swipeKey: evObj.swipeKey } : {}),
        ...(Array.isArray(evObj?.sources) && evObj.sources.length ? { sources: structuredClone(evObj.sources) } : {}),
        ...(confVal ? { confidence: confVal } : {}),
        ...(evObj?.stale === true && !lockedFlag ? { stale: true } : {}),
        ...(lockedFlag ? { userLocked: true } : {}),
    }];
}

export function mergeOneCardField(keep, remove, key, { isNote = false, now = '', entryId = null, onBeforeChange = null, onAfterChange = null, onArchiveSegment = null } = {}) {
    const keepLocked = Array.isArray(keep.userFields) && keep.userFields.includes(key);
    const remLocked = Array.isArray(remove.userFields) && remove.userFields.includes(key);
    const keepRaw = String(keep.fields?.[key] || '').trim();
    const remRaw = String(remove.fields?.[key] || '').trim();
    if (!remRaw) return;
    const keepEff = effectiveFieldValue(keep, key);
    const remEff = effectiveFieldValue(remove, key);

    if (!keepRaw || (!keepLocked && !keepEff && remEff)) {
        onBeforeChange?.(key, keep.fields[key] || '');
        keep.fields[key] = remove.fields[key];
        onAfterChange?.(key, keep.fields[key]);
        if (remLocked && !keepLocked) {
            keep.userFields.push(key);
            if (Number.isInteger(remove.userFieldFloors?.[key])) {
                keep.userFieldFloors = { ...(keep.userFieldFloors || {}), [key]: remove.userFieldFloors[key] };
            }
        }
        if (remove.fieldConfidence?.[key]) {
            keep.fieldConfidence = { ...(keep.fieldConfidence || {}), [key]: remove.fieldConfidence[key] };
        } else if (keep.fieldConfidence && key in keep.fieldConfidence) {
            delete keep.fieldConfidence[key];
        }
        if (remove.fieldEvidence?.[key]) {
            keep.fieldEvidence = { ...(keep.fieldEvidence || {}), [key]: structuredClone(remove.fieldEvidence[key]) };
        } else if (keep.fieldEvidence && key in keep.fieldEvidence) {
            delete keep.fieldEvidence[key];
        }
        if (Number.isInteger(remove.asOf?.[key])) {
            keep.asOf = { ...(keep.asOf || {}), [key]: remove.asOf[key] };
        }
        return;
    }

    if (normalizeName(keepRaw) === normalizeName(remRaw)) {
        if (remLocked && !keepLocked) {
            keep.userFields.push(key);
            if (Number.isInteger(remove.userFieldFloors?.[key])) {
                keep.userFieldFloors = { ...(keep.userFieldFloors || {}), [key]: remove.userFieldFloors[key] };
            }
            if (keep.fieldEvidence && key in keep.fieldEvidence) {
                delete keep.fieldEvidence[key];
                if (!Object.keys(keep.fieldEvidence).length) delete keep.fieldEvidence;
            }
            return;
        }
        if (!keepLocked) {
            const keepEv = keep.fieldEvidence?.[key] || null;
            const remEv = remove.fieldEvidence?.[key] || null;
            if (!keepEv && remEv) {
                keep.fieldEvidence = { ...(keep.fieldEvidence || {}), [key]: structuredClone(remEv) };
            } else if (keepEv && remEv) {
                const mergedSources = normalizeReflectionSourceList([
                    ...extractEvidenceSourceRefs(keepEv),
                    ...extractEvidenceSourceRefs(remEv),
                ]);
                if (mergedSources.length) {
                    const allStale = isSourceListStale(mergedSources);
                    const latestValid = [...mergedSources].reverse().find(s => !s.stale) || mergedSources.at(-1);
                    keep.fieldEvidence = {
                        ...(keep.fieldEvidence || {}),
                        [key]: {
                            ...(keepEv.quote || remEv.quote ? { quote: keepEv.quote || remEv.quote } : {}),
                            ...(Number.isInteger(latestValid?.floor) ? { floor: latestValid.floor } : {}),
                            sources: mergedSources,
                            ...(allStale ? { stale: true } : {}),
                        },
                    };
                }
            }
        }
        return;
    }

    if (isNote && !keepLocked && !String(keep.fields[key] || '').includes(remove.fields[key])) {
        onBeforeChange?.(key, keep.fields[key] || '');
        const keepPrevVal = keep.fields[key] || '';
        const keepPrevEv = keep.fieldEvidence?.[key] || null;
        const remEv = remove.fieldEvidence?.[key] || null;
        keep.fields[key] = appendText(keepPrevVal, remove.fields[key]);
        if (keepPrevEv || remEv) {
            const mergedSegs = [
                ...buildSegmentsFromField(keepPrevVal, keepPrevEv, keep.fieldConfidence?.[key] || '', false),
                ...buildSegmentsFromField(remove.fields[key], remEv, remove.fieldConfidence?.[key] || '', remLocked),
            ];
            const fieldLim = factFieldLimits[keep.kind]?.[key] || 120;
            const charBudget = Math.max(fieldLim * 4, 480);
            let totalChars = mergedSegs.reduce((sum, s) => sum + String(s.text || '').length, 0);
            let evictedAny = false;
            while (mergedSegs.length > MAX_ACTIVE_FIELD_SEGMENTS || (mergedSegs.length > 16 && totalChars > charBudget)) {
                const evictIdx = mergedSegs.findIndex(s => !s.userLocked);
                if (evictIdx < 0) break;
                const [evicted] = mergedSegs.splice(evictIdx, 1);
                totalChars -= String(evicted.text || '').length;
                evictedAny = true;
                onArchiveSegment?.({ field: key, seg: evicted, now, entryId });
            }
            if (evictedAny) {
                keep.fields[key] = mergedSegs.map(s => s.text).filter(Boolean).join('；');
            }
            const allStale = mergedSegs.every(isSegmentStale);
            const validSeg = [...mergedSegs].reverse().find(s => !isSegmentStale(s)) || mergedSegs.at(-1);
            keep.fieldEvidence = {
                ...(keep.fieldEvidence || {}),
                [key]: {
                    ...(validSeg?.quote ? { quote: validSeg.quote } : {}),
                    ...(Number.isInteger(validSeg?.floor) ? { floor: validSeg.floor } : {}),
                    segments: mergedSegs,
                    ...(allStale ? { stale: true } : {}),
                },
            };
        }
        onAfterChange?.(key, keep.fields[key]);
    }
}

export function mergeCards(facts, keepId, removeId, now = new Date().toISOString()) {
    const keep = facts.cards.find(card => card.id === keepId), remove = facts.cards.find(card => card.id === removeId);
    if (!keep || !remove || keep === remove || keep.kind !== remove.kind) return null;
    keep.aliases = [...new Set([...keep.aliases, remove.name, ...remove.aliases])].filter(alias => normalizeName(alias) !== normalizeName(keep.name));
    keep.triggers = normalizeTriggers([...(keep.triggers || []), ...(remove.triggers || [])], keep.name, keep.aliases);
    if (remove.triggersBy === 'user') keep.triggersBy = 'user';
    const mergedRelations = mergeRelations(keep.relations || [], remove.relations || [], keep.name, keep.aliases);
    if (mergedRelations.length) keep.relations = mergedRelations;
    keep.userFields = Array.isArray(keep.userFields) ? [...keep.userFields] : [];
    const note = noteFieldOf[keep.kind];
    const archivedOverflow = [];
    for (const key of factFields[keep.kind]) {
        mergeOneCardField(keep, remove, key, {
            isNote: key === note,
            now,
            onArchiveSegment: item => archivedOverflow.push(item),
        });
    }
    for (const { field: ovField, seg: ovSeg } of archivedOverflow) {
        const ovRec = {
            field: ovField,
            text: ovSeg.text,
            floor: Number.isInteger(ovSeg.floor) ? ovSeg.floor : null,
            ...(ovSeg.sourceChatId ? { sourceChatId: ovSeg.sourceChatId } : {}),
            ...(Number.isInteger(ovSeg.sourceFloor) ? { sourceFloor: ovSeg.sourceFloor } : {}),
            ...(ovSeg.quote ? { excerpt: ovSeg.quote, excerptSource: 'model' } : {}),
            ...(ovSeg.textHash ? { textHash: ovSeg.textHash } : {}),
            ...(ovSeg.swipeKey ? { swipeKey: ovSeg.swipeKey } : {}),
            ...(Array.isArray(ovSeg.sources) && ovSeg.sources.length ? { sources: structuredClone(ovSeg.sources) } : {}),
            ...(ovSeg.confidence ? { confidence: ovSeg.confidence } : {}),
            ...(isSegmentStale(ovSeg) ? { stale: true } : {}),
            immutable: false,
            archivedAt: now,
        };
        ovRec.importance = inferMilestoneImportance(ovRec, keep.kind);
        appendCardMilestone(keep, ovRec);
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

/**
 * 剧情事实 (fact cards): the chat's semantic memory. Cards hold free-text fields per kind; 整理事实 rewrites the
 * cards a stage summary touched and records the diff so it can be undone. Pure: no DOM, no host, no persistence.
 */
import { getHash, normalizeChineseWeekdays } from '../shared/text.js';
import { parsePlaceParentChain, resolvePlaceHierarchyWith, buildPlaceTreeWith } from './place-hierarchy.js';
import { EVIDENCE_VERIFICATION_LEVELS, verifyFieldEvidenceContent } from './evidence-verify.js';
import {
    factKinds,
    factKindLabels,
    factFields,
    factFieldHints,
    factConfidenceLevels,
    factConfidenceLabels,
    factSettingKeys,
    factSettingsVersion,
    createDefaultFactSettings,
    budgetLimits,
    maxAutoInjectDepth,
    isSentChatMessage,
    resolveFactsInjectDepth,
    injectionBudget,
    factFieldLimits,
    pastLimit,
    createDefaultFacts,
    text,
    clip,
    normalizeName,
    normalizeFactSettings,
    triggerCap,
    normalizeTriggers,
    relationCap,
    normalizeRelations,
    mergeRelations,
    normalizeConfidence,
    normalizeFieldConfidence,
    MAX_ACTIVE_FIELD_SEGMENTS,
    REFLECTION_FIELD_KEYS,
    CONFIDENCE_RANK,
    IMMUTABLE_TRANSITION_FIELDS,
    KEY_TRANSITION_FIELD_SET,
    cardMilestonesCache,
    cardFloorCap,
    floorList,
    extractFloorRefs,
    cardMatchesName,
    isUserPersonaCard,
    kindGroup,
    findCards,
    findCard,
    currentStateFields,
    noteFieldOf,
    hearsayMarker,
    reportedSpeech,
    clearMarker,
    appendText,
    cardMentions,
    cardTriggerHits,
} from './schema.js';
import { isRelationshipContradictedInProse } from './relationship-prose.js';
import {
    normalizeSwipeVariantKey,
    sameSwipeVariant,
    segmentsMatchFieldText,
    isSourceListStale,
    isSegmentStale,
    normalizeFieldEvidenceSegment,
    normalizeEvidenceEntry,
    normalizeFieldEvidence,
    effectiveValueWithEvidence,
    isFieldEvidenceStale,
    effectiveFieldSegments,
    effectiveRelationshipState,
    effectiveFieldValue,
    effectiveFieldConfidence,
    effectiveTimelineFrom,
    effectiveTimelineTo,
    effectiveThreadStatus,
    normalizeReflectionSource,
    normalizeReflectionSourceList,
    normalizeReflectionEvidence,
    isReflectionFieldStale,
    effectiveReflectionValue,
    effectiveMilestoneText,
    effectiveMilestoneExcerpt,
    isThreadStatusSettled,
    classifyThreadLifecycleStatus,
    normalizeTimelineEvidence,
    cardCausalFloors,
    cardEffectFloors,
    storyOrder,
    describeTransition,
    isOpenThread,
    isTimelineItemActive,
    latestFloor,
    overlongFields,
    cardTextLength,
    cardInvolvesPerson,
    selectRelevantCards,
} from './evidence-read.js';
import {
    auditStaleFieldEvidence,
    remapFactsFloorShifts,
} from './maintenance.js';
import {
    NEGATION_EVIDENCE_RE,
    REALITY_CONTRAST_RE,
    extractCitedFloors,
    normalizeEvidenceList,
    conflictRelatedFloors,
    matchConflictEvidence,
    evidenceGroundingTokens,
    cardNameList,
    verifySnippetGrounding,
    verifyOwnershipTransferGrounding,
    cardsLookDistinctEntities,
    verifyConflictResolution,
} from './conflict-grounding.js';
import {
    milestoneCap,
    milestoneArchiveCap,
    inferMilestoneImportance,
    normalizeMilestone,
    partitionMilestones,
    normalizeMilestones,
    snapshotMilestoneRefs,
    matchesMilestoneRefs,
    allCardMilestones,
    appendCardMilestone,
    archiveChangeMilestones,
    timelineCap,
    transitionFields,
    recordTransition,
    recordChangeTransitions,
    stateFloor,
    seedTimelines,
} from './milestones.js';
import { applyReflectionUpdates } from './reflection-provenance.js';

export {
    parsePlaceParentChain,
    factKinds,
    factKindLabels,
    factFields,
    factFieldHints,
    factConfidenceLevels,
    factConfidenceLabels,
    factSettingKeys,
    factSettingsVersion,
    createDefaultFactSettings,
    budgetLimits,
    maxAutoInjectDepth,
    isSentChatMessage,
    resolveFactsInjectDepth,
    injectionBudget,
    factFieldLimits,
    overlongFields,
    cardTextLength,
    createDefaultFacts,
    clip,
    normalizeName,
    normalizeFactSettings,
    triggerCap,
    normalizeTriggers,
    relationCap,
    normalizeRelations,
    normalizeConfidence,
    normalizeFieldConfidence,
    normalizeSwipeVariantKey,
    sameSwipeVariant,
    segmentsMatchFieldText,
    normalizeEvidenceEntry,
    isFieldEvidenceStale,
    effectiveFieldSegments,
    isRelationshipContradictedInProse,
    effectiveRelationshipState,
    effectiveFieldValue,
    effectiveFieldConfidence,
    effectiveTimelineFrom,
    effectiveTimelineTo,
    effectiveThreadStatus,
    normalizeReflectionEvidence,
    isReflectionFieldStale,
    effectiveReflectionValue,
    effectiveMilestoneText,
    effectiveMilestoneExcerpt,
    auditStaleFieldEvidence,
    remapFactsFloorShifts,
    normalizeFieldEvidence,
    milestoneCap,
    milestoneArchiveCap,
    isThreadStatusSettled,
    classifyThreadLifecycleStatus,
    inferMilestoneImportance,
    normalizeMilestone,
    partitionMilestones,
    normalizeMilestones,
    allCardMilestones,
    appendCardMilestone,
    cardFloorCap,
    floorList,
    extractFloorRefs,
    cardCausalFloors,
    cardEffectFloors,
    timelineCap,
    recordTransition,
    stateFloor,
    seedTimelines,
    storyOrder,
    describeTransition,
    isOpenThread,
    isTimelineItemActive,
    latestFloor,
    cardMatchesName,
    isUserPersonaCard,
    findCards,
    findCard,
    currentStateFields,
    noteFieldOf,
    hearsayMarker,
    reportedSpeech,
    cardMentions,
    cardTriggerHits,
    cardInvolvesPerson,
    extractCitedFloors,
    normalizeEvidenceList,
    conflictRelatedFloors,
    matchConflictEvidence,
    cardsLookDistinctEntities,
    verifyConflictResolution,
    selectRelevantCards,
};

export function normalizeCard(value, index = 0) {
    if (!value || typeof value !== 'object') return null;
    const kind = factKinds.includes(value.kind) ? value.kind : null;
    const name = text(value.name, 200);
    if (!kind || !name) return null;
    const fields = {};
    for (const key of factFields[kind]) fields[key] = text(value.fields?.[key]);
    const aliases = [...new Set((Array.isArray(value.aliases) ? value.aliases : []).map(alias => text(alias, 200)).filter(alias => alias && normalizeName(alias) !== normalizeName(name)))];
    const userFields = [...new Set((Array.isArray(value.userFields) ? value.userFields : []).filter(key => factFields[kind].includes(key)))];
    const rawUserFieldFloors = value.userFieldFloors && typeof value.userFieldFloors === 'object' ? value.userFieldFloors : null;
    const userFieldFloors = {};
    if (rawUserFieldFloors) {
        for (const key of userFields) {
            const fl = Number(rawUserFieldFloors[key]);
            if (Number.isInteger(fl) && fl >= 0) userFieldFloors[key] = fl;
        }
    }
    const cardConfidence = typeof value.confidence === 'string' ? normalizeConfidence(value.confidence) : '';
    const fieldConfidence = normalizeFieldConfidence(
        value.fieldConfidence || (value.confidence && typeof value.confidence === 'object' ? value.confidence : null),
        kind
    );
    const fieldEvidence = normalizeFieldEvidence(value.fieldEvidence || value.evidence, kind);
    // Self-heal pre-existing saves where a user manually edited a field (or compaction rewrote it)
    // leaving mismatched old segments attached in fieldEvidence.
    for (const key of Object.keys(fieldEvidence)) {
        const ev = fieldEvidence[key];
        const rawVal = String(fields[key] || '').trim();
        if (!rawVal) {
            delete fieldEvidence[key];
            continue;
        }
        if (Array.isArray(ev?.segments) && ev.segments.length && !segmentsMatchFieldText(rawVal, ev.segments)) {
            if (userFields.includes(key)) {
                delete fieldEvidence[key];
            } else {
                const survivingSources = normalizeReflectionSourceList(
                    ev.segments.filter(seg => seg && !isSegmentStale(seg)).flatMap(seg =>
                        Array.isArray(seg.sources) && seg.sources.length ? seg.sources : [seg]
                    ),
                );
                if (survivingSources.length) {
                    fieldEvidence[key] = { sources: survivingSources };
                } else if (ev.stale) {
                    fieldEvidence[key] = { stale: true };
                } else {
                    delete fieldEvidence[key];
                }
            }
        }
    }
    const { milestones, milestoneArchive } = kind === 'note'
        ? { milestones: [], milestoneArchive: [] }
        : partitionMilestones(value.milestones, value.milestoneArchive, milestoneCap, milestoneArchiveCap, kind);
    return {
        id: typeof value.id === 'string' && value.id ? value.id : `fact-${getHash(`${kind}|${name}|${index}`)}`,
        kind, name,
        aliases,
        // Scene trigger cues (distinct from aliases: they wake up the card for injection/recall without merging by name).
        triggers: kind === 'note' ? [] : normalizeTriggers(value.triggers, name, aliases),
        triggersBy: value.triggersBy === 'user' ? 'user' : 'facts',
        fields,
        status: value.status === 'retired' ? 'retired' : 'active',
        // Who set the status last: a status the user set is not changed by 整理 (it becomes a conflict instead).
        statusBy: value.statusBy === 'user' ? 'user' : 'facts',
        pinned: !!value.pinned,
        userFields,
        ...(Object.keys(userFieldFloors).length ? { userFieldFloors } : {}),
        updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : null,
        updatedBy: ['user', 'import', 'facts'].includes(value.updatedBy) ? value.updatedBy : 'facts',
        sourceStage: typeof value.sourceStage === 'string' ? value.sourceStage : null,
        // Key transitions of this card (see recordTransition): where it was, who held it, how the relationship stood.
        timeline: (Array.isArray(value.timeline) ? value.timeline : []).filter(item => item && typeof item === 'object' && typeof item.field === 'string')
            .map(item => {
                const fromConfidence = typeof item.fromConfidence === 'string' ? normalizeConfidence(item.fromConfidence) : '';
                const fromEvidence = normalizeTimelineEvidence(item.fromEvidence);
                const toConfidence = typeof item.toConfidence === 'string' ? normalizeConfidence(item.toConfidence) : '';
                const toEvidence = normalizeTimelineEvidence(item.toEvidence);
                return {
                    field: item.field, from: text(item.from, 400), to: text(item.to, 400), floor: Number.isInteger(item.floor) ? item.floor : null,
                    at: typeof item.at === 'string' ? item.at : null, entryId: typeof item.entryId === 'string' ? item.entryId : null, ...(item.past ? { past: true } : {}),
                    ...(Array.isArray(item.floors) && item.floors.length ? { floors: floorList(item.floors, 8) } : {}),
                    ...(fromConfidence ? { fromConfidence } : {}),
                    ...(fromEvidence ? { fromEvidence } : {}),
                    ...(item.fromUserLocked ? { fromUserLocked: true } : {}),
                    ...(toConfidence ? { toConfidence } : {}),
                    ...(toEvidence ? { toEvidence } : {}),
                    ...(item.toUserLocked ? { toUserLocked: true } : {}),
                    ...(typeof item.sourceChatId === 'string' && item.sourceChatId.trim() ? { sourceChatId: item.sourceChatId.trim().slice(0, 120) } : {}),
                    ...(Number.isInteger(item.sourceFloor) && item.sourceFloor >= 0 ? { sourceFloor: item.sourceFloor } : {}),
                    ...(Array.isArray(item.sourceFloors) && item.sourceFloors.length ? { sourceFloors: floorList(item.sourceFloors, 8) } : {}),
                };
            }).slice(-timelineCap),
        // The floors whose 剧情摘要 mention this card (when it was consolidated): where its facts come from, and where
        // recall can look for the old events. Floors only; the text stays in the summaries.
        floors: floorList(value.floors, cardFloorCap),
        // Optional explicit causal origin floors (also parsed dynamically from 起因 floor anchors via cardCausalFloors).
        ...(Array.isArray(value.causalFloors || value.causes) && floorList(value.causalFloors || value.causes, 16).length
            ? { causalFloors: floorList(value.causalFloors || value.causes, 16) }
            : {}),
        // Optional explicit cross-card relations (e.g. [{ target: '玉佩', rel: '持有' }]) for local PPR associative recall.
        ...(kind !== 'note' && normalizeRelations(value.relations, name, aliases).length
            ? { relations: normalizeRelations(value.relations, name, aliases) }
            : {}),
        ...(cardConfidence ? { confidence: cardConfidence } : {}),
        ...(Object.keys(fieldConfidence).length ? { fieldConfidence } : {}),
        ...(Object.keys(fieldEvidence).length ? { fieldEvidence } : {}),
        ...(milestones.length ? { milestones } : {}),
        ...(milestoneArchive.length ? { milestoneArchive } : {}),
        ...(value.carriedOver ? { carriedOver: true } : {}),
        // From which floor each current-state field (and `__status`) holds: the first floor of the batch that set it.
        // Material from before that floor cannot replace it (see applyFactsUpdate).
        asOf: Object.fromEntries(Object.entries(value.asOf && typeof value.asOf === 'object' ? value.asOf : {})
            .filter(([key, floor]) => (key === '__status' || factFields[kind].includes(key)) && Number.isInteger(floor))),
    };
}


export function normalizeFacts(value) {
    const defaults = createDefaultFacts();
    const source = value && typeof value === 'object' ? value : {};
    const seen = new Set();
    const cards = (Array.isArray(source.cards) ? source.cards : []).map(normalizeCard).filter(card => card && !seen.has(card.id) && seen.add(card.id));
    const reflection = source.reflection && typeof source.reflection === 'object' ? source.reflection : {};
    const reflectionAsOf = reflection.asOf && typeof reflection.asOf === 'object'
        ? Object.fromEntries(Object.entries(reflection.asOf)
            .filter(([key, fl]) => REFLECTION_FIELD_KEYS.includes(key) && Number.isInteger(fl) && fl >= 0))
        : {};
    const reflectionEvidence = normalizeReflectionEvidence(reflection.evidence);
    return {
        version: 1,
        revision: Number.isInteger(source.revision) ? source.revision : 0,
        cards,
        reflection: { mainline: text(reflection.mainline), threads: text(reflection.threads), arcs: text(reflection.arcs), tensions: text(reflection.tensions),
            updatedAt: typeof reflection.updatedAt === 'string' ? reflection.updatedAt : null,
            ...(Object.keys(reflectionAsOf).length ? { asOf: reflectionAsOf } : {}),
            ...(Object.keys(reflectionEvidence).length ? { evidence: reflectionEvidence } : {}) },
        history: (Array.isArray(source.history) ? source.history : []).filter(entry => entry && typeof entry === 'object' && typeof entry.id === 'string').slice(-60),
        doneStages: [...new Set((Array.isArray(source.doneStages) ? source.doneStages : []).filter(hash => typeof hash === 'string'))],
        // Stage summaries already swept by 深度整理; null on chats from before v1.45 so existing chapters are seeded once without triggering old sweeps.
        deepDoneStages: Array.isArray(source.deepDoneStages)
            ? [...new Set(source.deepDoneStages.filter(hash => typeof hash === 'string' && hash))]
            : null,
        ...(source.deepStageCursor && typeof source.deepStageCursor === 'object' && !Array.isArray(source.deepStageCursor)
            ? (() => {
                const entries = Object.entries(source.deepStageCursor)
                    .filter(([hash, cur]) => hash && cur && typeof cur === 'object' && typeof cur.revision === 'string' && Number.isInteger(cur.readChars) && cur.readChars > 0)
                    .map(([hash, cur]) => [hash, {
                        revision: cur.revision,
                        readChars: cur.readChars,
                        ...(Number.isInteger(cur.totalChars) && cur.totalChars > 0 ? { totalChars: cur.totalChars } : {}),
                    }]);
                return entries.length ? { deepStageCursor: Object.fromEntries(entries) } : {};
            })()
            : {}),
        settings: normalizeFactSettings(source.settings),
        lastRunAt: typeof source.lastRunAt === 'string' ? source.lastRunAt : defaults.lastRunAt,
        // How far the consolidation has read, as a floor: shown to the user, and the reference point for material
        // that arrives for older floors. Progress itself is `integrated`.
        lastIntegratedFloor: Number.isInteger(source.lastIntegratedFloor) ? source.lastIntegratedFloor : -1,
        // Every 剧情摘要 consolidated so far, by its id, with the text version that was read: an edited summary
        // (same id, new text) or one written later for an older floor is pending again. null = not yet migrated
        // from the floor cursor (chats from before v1.34.1); the controller fills it once the chat is loaded.
        integrated: source.integrated && typeof source.integrated === 'object'
            ? Object.fromEntries(Object.entries(source.integrated).filter(([hash, revision]) => hash && typeof revision === 'string'))
            : null,
        // When the last message was sent or received, for the idle check after a reload or a return to the foreground.
        lastActivityAt: typeof source.lastActivityAt === 'string' ? source.lastActivityAt : null,
        // What the model could not settle, for the user to pick (see addConflict).
        conflicts: (Array.isArray(source.conflicts) ? source.conflicts : []).filter(item => item && typeof item === 'object' && typeof item.id === 'string')
            .map(item => ({ ...item, status: ['open', 'accepted', 'dismissed'].includes(item.status) ? item.status : 'open' })).slice(-40),
        // 0 = card timelines not built yet from the history (chats from before v1.36.0); seedTimelines sets 1.
        timelineVersion: source.timelineVersion === 1 ? 1 : 0,
    };
}

// Summaries that no longer exist (deleted, or rescanned under another id) leave the record.
export function pruneIntegrated(facts, knownHashes) {
    if (!facts.integrated) return 0;
    const known = knownHashes instanceof Set ? knownHashes : new Set(knownHashes);
    let dropped = 0;
    for (const hash of Object.keys(facts.integrated)) if (!known.has(hash)) { delete facts.integrated[hash]; dropped += 1; }
    return dropped;
}


// Something the model could not settle: the material contradicts a card and it cannot tell which is right, or one
// name may be two things. Kept open until the user picks; the card is not changed meanwhile.
function addConflict(facts, data, { now, taskId = null, floorTo = null }) {
    facts.conflicts ||= [];
    const same = facts.conflicts.find(item => item.status === 'open' && item.cardId === data.cardId && item.field === data.field && item.says === data.says);
    if (same) return null;
    const conflict = { id: `conflict-${getHash(`${now}|${data.cardId}|${data.field}|${data.says}|${facts.conflicts.length}`)}`, ...data, at: now, taskId, floorTo, status: 'open' };
    facts.conflicts.push(conflict);
    facts.conflicts = facts.conflicts.slice(-40);
    return conflict;
}


// Incoming field values: a string replaces, null (or 【清除】) clears, an omitted or empty one keeps. `add` holds
// sentences to append instead, so a model that has one thing to add need not copy the field to say it.
const cleanIncoming = (kind, fields) => {
    const set = {}, clear = [];
    for (const key of factFields[kind]) {
        const raw = fields?.[key];
        if (raw === null) { clear.push(key); continue; }
        const value = text(raw);
        if (clearMarker.test(value)) clear.push(key);
        else if (value) set[key] = value;
    }
    return { set, clear };
};

// Writes one 整理事实 result into the cards. Fields the model leaves out or empties are unchanged (省略=保持);
// fields the user edited are kept unless `overrideUser`. `sources` are the summaries this result read
// ({ hash, revision }): they are recorded as integrated, and the history entry carries them so an undo reopens them.
// Returns the history entry; a result that changed nothing still leaves a light entry (changes: []) when it read
// anything, so "checked" and "changed" are both on record. Null only when there was nothing at all to record.
// Time order: `floorFrom`–`floorTo` are the floors the material covers. A current-state field (or the card's end)
// set from a later floor is not replaced by material from before it: the older value goes into 经过 as what was
// true then. A card's status changes only through `retired` / `revived`, never because the card was mentioned.
// `mentionFloors(card)`: the floors of this result's material that mention the card (the controller reads the
// summaries); they go onto the card and the changes in its 经过.
export function applyFactsUpdate(facts, parsed, { trigger = 'facts', deep = false, stageHash = null, deepStages = [], deepChunkProgress = null, taskId = null, floorFrom = null, floorTo = null, sources = [], batchSourceTexts = null, mentionFloors = null, evidence = null, evidenceFloors = null, fingerprintForFloor: rawFingerprintForFloor = null, now = new Date().toISOString(), overrideUser = false } = {}) {
    // Per-update-call floor fingerprint cache (including missing null floors) so stamping, re-confirm grounding,
    // milestone archival, conflict adjudication, and reflection provenance never re-clean or re-hash the same floor.
    const updateFpCache = typeof rawFingerprintForFloor === 'function' ? new Map() : null;
    const fingerprintForFloor = updateFpCache
        ? floor => {
            if (!Number.isInteger(floor)) return null;
            if (updateFpCache.has(floor)) return updateFpCache.get(floor);
            const fp = rawFingerprintForFloor(floor);
            updateFpCache.set(floor, fp);
            return fp;
        }
        : null;
    const floorBefore = facts.lastIntegratedFloor ?? -1;
    const from = Number.isInteger(floorFrom) ? floorFrom : Number.isInteger(floorTo) ? floorTo : null;
    // #07: Uniformly stamp live floor prose fingerprints (`textHash` / `swipeKey`) onto newly ingested evidence
    // so normal fact cards and deep-reconciled cards share the exact same live retcon/swipe staleness detection.
    const singleFloorBatch = Number.isInteger(from) && Number.isInteger(floorTo) && from === floorTo;
    const stampEvidenceFingerprint = (entry, rawEv = null) => {
        if (!entry || typeof entry !== 'object' || entry.textHash || typeof fingerprintForFloor !== 'function') return entry;
        if (!Number.isInteger(entry.floor)) return entry;
        const explicitFloor = (rawEv && typeof rawEv === 'object' && Number.isInteger(Number(rawEv.floor)) && rawEv.floor !== '' && rawEv.floor != null)
            || extractFloorRefs(typeof rawEv === 'string' ? rawEv : (rawEv?.quote || rawEv?.note || entry.quote || ''), { max: 1 }).length > 0;
        const fp = fingerprintForFloor(entry.floor);
        if (!fp?.textHash) return entry;
        if (!explicitFloor && !singleFloorBatch) {
            // In multi-floor batches, only bind the fallback batch-end floor when its cleaned prose matches a token from the quote.
            const tokens = evidenceGroundingTokens(entry.quote || '');
            const cleanLower = String(fp.cleaned || '').toLowerCase();
            if (!tokens.length || !cleanLower || !tokens.some(tok => cleanLower.includes(tok))) return entry;
        }
        return {
            ...entry,
            textHash: fp.textHash,
            ...(fp.swipeKey ? { swipeKey: fp.swipeKey } : {}),
        };
    };
    // Determine whether a normalized evidence entry carries a reliable per-field source floor
    // (explicit floor number, explicit floor ref in quote/note, single-floor batch, or prose-verified textHash)
    // so multi-floor batches record true per-field floors without blindly advancing unverified fields to batch-end.
    const inBatchFloorRange = fl => Number.isInteger(fl) && (from == null || fl >= from) && (floorTo == null || fl <= floorTo);
    const isReliableFieldEvidenceFloor = (entry, rawEv = null) => {
        if (!entry || typeof entry !== 'object' || entry.sourceChatId || !Number.isInteger(entry.floor)) return false;
        if (!inBatchFloorRange(entry.floor)) {
            // A deep check can quote newer prose than its batch cursor. Only
            // promote an out-of-range field with a matching, verified snippet.
            const quote = String(entry.quote || '').trim();
            return !!(deep && entry.textHash && quote.length >= 3 &&
                verifiedEvidenceList.some(item => item.floor === entry.floor && item.text?.includes(quote)));
        }
        if (singleFloorBatch) return true;
        if (rawEv && typeof rawEv === 'object' && Number.isInteger(Number(rawEv.floor)) && rawEv.floor !== '' && rawEv.floor != null) {
            return true;
        }
        const citeSource = typeof rawEv === 'string' ? rawEv : (rawEv?.quote || rawEv?.note || entry.quote || '');
        if (extractFloorRefs(citeSource, { max: 1 }).length > 0) return true;
        if (entry.textHash) return true;
        return false;
    };
    // Material older than what the field already says: compare the field's reliable source floor (when available)
    // or batch end floor against the recorded state floor.
    const older = (card, field, incomingFloor = null) => {
        const checkFloor = Number.isInteger(incomingFloor) ? incomingFloor : (Number.isInteger(floorTo) ? floorTo : null);
        const since = checkFloor != null ? stateFloor(facts, card, field) : null;
        return since != null && checkFloor < since ? since : null;
    };
    const markState = (card, fields, reliableFloors = null) => {
        if (from == null && !reliableFloors) return;
        card.asOf = { ...(card.asOf || {}) };
        for (const field of fields) {
            const fieldFloor = reliableFloors && Number.isInteger(reliableFloors[field]) ? reliableFloors[field] : from;
            if (Number.isInteger(fieldFloor)) card.asOf[field] = fieldFloor;
        }
    };
    const batchCardEvidenceFloors = new Set();
    const pastIds = new Set();
    // Speakers for the hearsay check: the people on record and the ones this result names.
    const people = [...facts.cards, ...(Array.isArray(parsed?.cards) ? parsed.cards : [])].filter(card => card?.kind === 'person')
        .flatMap(card => [card.name, ...(Array.isArray(card.aliases) ? card.aliases : [])]);
    const changes = [], warnings = [], conflictIds = [];
    const entryId = `facts-${getHash(`${now}|${(facts.revision || 0) + 1}|${stageHash || ''}`)}`;
    // Capture in-memory pre-transaction milestone state per touched card so undo computes an exact net diff
    // (immune to intra-transaction add-then-evict resurrection without bloating persisted history JSON).
    const preTxMilestones = new Map();
    const capturePreTxMilestones = card => {
        if (!card || card.kind === 'note' || preTxMilestones.has(card.id)) return;
        preTxMilestones.set(card.id, {
            hot: Array.isArray(card.milestones) ? structuredClone(card.milestones) : [],
            archive: Array.isArray(card.milestoneArchive) ? structuredClone(card.milestoneArchive) : [],
        });
    };
    const finalizeMilestoneTxDiff = (card, change) => {
        const pre = preTxMilestones.get(card.id);
        if (!pre) return;
        const postHot = Array.isArray(card.milestones) ? card.milestones : [];
        const postArch = Array.isArray(card.milestoneArchive) ? card.milestoneArchive : [];
        const postHotById = new Map(postHot.map(item => [item.id, item]));
        const postArchById = new Map(postArch.map(item => [item.id, item]));
        const evicted = [];
        const demoted = [];
        const archiveEvicted = [];
        const mutated = [];
        for (const preItem of pre.hot) {
            const inHot = postHotById.get(preItem.id);
            if (inHot) {
                if (JSON.stringify(preItem) !== JSON.stringify(inHot)) {
                    mutated.push({ bucket: 'hot', before: structuredClone(preItem) });
                }
                continue;
            }
            const inArch = postArchById.get(preItem.id);
            if (inArch) {
                if (JSON.stringify(preItem) === JSON.stringify(inArch)) {
                    demoted.push(preItem.id);
                } else {
                    mutated.push({ bucket: 'hot', before: structuredClone(preItem) });
                }
                continue;
            }
            evicted.push(structuredClone(preItem));
        }
        for (const preItem of pre.archive) {
            const inArch = postArchById.get(preItem.id);
            if (inArch) {
                if (JSON.stringify(preItem) !== JSON.stringify(inArch)) {
                    mutated.push({ bucket: 'archive', before: structuredClone(preItem) });
                }
                continue;
            }
            const inHot = postHotById.get(preItem.id);
            if (inHot) {
                mutated.push({ bucket: 'archive', before: structuredClone(preItem) });
                continue;
            }
            archiveEvicted.push(structuredClone(preItem));
        }
        delete change.milestonesEvicted;
        delete change.milestonesDemoted;
        delete change.milestonesArchiveEvicted;
        delete change.milestonesMutated;
        if (evicted.length) change.milestonesEvicted = evicted;
        if (demoted.length) change.milestonesDemoted = demoted;
        if (archiveEvicted.length) change.milestonesArchiveEvicted = archiveEvicted;
        if (mutated.length) change.milestonesMutated = mutated;
    };
    const makeMilestoneTxCallbacks = () => ({});
    const touched = new Set();
    const conflict = data => { const made = addConflict(facts, data, { now, taskId, floorTo }); if (made) conflictIds.push(made.id); };
    const verifiedEvidenceList = normalizeEvidenceList(evidence, evidenceFloors);
    const isDeepPass = !!deep || trigger === 'deep' || trigger === 'deep_manual' || (trigger === 'review' && (deepStages.length > 0 || verifiedEvidenceList.length > 0 || (Array.isArray(parsed?.resolveConflicts) && parsed.resolveConflicts.length > 0)));
    const hasExplicitBatchScope = !isDeepPass && Boolean(
        (batchSourceTexts instanceof Map && batchSourceTexts.size > 0)
        || (batchSourceTexts && typeof batchSourceTexts === 'object' && Object.keys(batchSourceTexts).length > 0)
        || (Array.isArray(sources) && sources.length > 0),
    );
    // Build authorized per-floor source text map (summary text + cleaned live prose) for semantic evidence verification.
    const authorizedFloorTexts = new Map();
    const appendFloorText = (fl, txt) => {
        if (!Number.isInteger(fl) || fl < 0) return;
        const clean = String(txt || '').trim();
        if (!clean) return;
        const prev = authorizedFloorTexts.get(fl) || '';
        if (!prev) authorizedFloorTexts.set(fl, clean);
        else if (!prev.includes(clean)) authorizedFloorTexts.set(fl, `${prev}\n${clean}`);
    };
    if (batchSourceTexts instanceof Map) {
        for (const [fl, txt] of batchSourceTexts.entries()) appendFloorText(Number(fl), txt);
    } else if (batchSourceTexts && typeof batchSourceTexts === 'object') {
        for (const [fl, txt] of Object.entries(batchSourceTexts)) appendFloorText(Number(fl), txt);
    }
    for (const evItem of verifiedEvidenceList) {
        if (Number.isInteger(evItem?.floor) && evItem.text) appendFloorText(evItem.floor, evItem.text);
    }
    if (typeof fingerprintForFloor === 'function') {
        const probeFloors = new Set();
        for (const src of (Array.isArray(sources) ? sources : [])) {
            if (Number.isInteger(src?.floorEnd)) probeFloors.add(src.floorEnd);
            if (Array.isArray(src?.floors)) for (const fl of src.floors) if (Number.isInteger(fl)) probeFloors.add(fl);
        }
        if (!hasExplicitBatchScope) {
            if (Number.isInteger(from) && Number.isInteger(floorTo) && floorTo >= from && (floorTo - from) <= 24) {
                for (let fl = from; fl <= floorTo; fl++) probeFloors.add(fl);
            }
            for (const incoming of (Array.isArray(parsed?.cards) ? parsed.cards : [])) {
                const rawEv = incoming?.fieldEvidence ?? incoming?.evidence;
                const collectFloor = val => {
                    if (typeof val === 'string') {
                        for (const f of extractFloorRefs(val, { max: 2 })) if (floorTo == null || f <= floorTo) probeFloors.add(f);
                    } else if (val && typeof val === 'object') {
                        const fl = Number(val.floor);
                        if (Number.isInteger(fl) && fl >= 0 && (floorTo == null || fl <= floorTo)) probeFloors.add(fl);
                    }
                };
                if (typeof rawEv === 'string') collectFloor(rawEv);
                else if (rawEv && typeof rawEv === 'object' && !Array.isArray(rawEv)) {
                    for (const v of Object.values(rawEv)) collectFloor(v);
                }
            }
        }
        for (const fl of probeFloors) {
            const fp = fingerprintForFloor(fl);
            if (fp?.cleaned) appendFloorText(fl, fp.cleaned);
        }
    }
    const authorizedBatchText = [...authorizedFloorTexts.values()].join('\n');
    const hasContentVerificationScope = !overrideUser && trigger !== 'user' && authorizedFloorTexts.size > 0;
    // Open-conflict guard: disputed fields cannot be silently overwritten or promoted to `fact` via plain `cards` writes
    // in the same reply; they must pass the evidence-gated `resolveConflicts` path below.
    const openConflictsByCardField = new Map();
    for (const item of facts.conflicts || []) {
        if (!item || item.status !== 'open') continue;
        const c = facts.cards.find(card => card.id === item.cardId) || findCard(facts.cards, item.name, item.kind);
        if (c && item.field) openConflictsByCardField.set(`${c.id}|${item.field}`, item);
    }
    const resolveTargetCardFields = new Set();
    for (const raw of Array.isArray(parsed?.resolveConflicts) ? parsed.resolveConflicts : []) {
        const targetId = text(raw?.id, 120), targetName = text(raw?.name, 200), targetField = text(raw?.field, 50);
        const match = (facts.conflicts || []).find(item => {
            if (!item || item.status !== 'open') return false;
            if (targetId && item.id === targetId) return true;
            if (!targetName) return false;
            const cCard = facts.cards.find(c => c.id === item.cardId);
            const nameMatch = normalizeName(item.name) === normalizeName(targetName) || (cCard && cardMatchesName(cCard, targetName));
            return nameMatch && (!targetField || item.field === targetField);
        });
        if (!match) continue;
        const c = facts.cards.find(card => card.id === match.cardId) || findCard(facts.cards, match.name, match.kind);
        if (c && match.field) resolveTargetCardFields.add(`${c.id}|${match.field}`);
    }
    (Array.isArray(parsed?.cards) ? parsed.cards : []).forEach((incoming, index) => {
        const name = text(incoming?.name, 200);
        const kind = factKinds.includes(incoming?.kind) ? incoming.kind : null;
        if (!name) { warnings.push(`第 ${index + 1} 张卡没有名字，已跳过`); return; }
        if (trigger !== 'user' && /^(?:\{\{?[^}]{1,28}\}?\}|<[^>]{1,28}>|名字|姓名|名称|角色名|人物名|卡名|对方卡名|保留名|旧名|物品名|地点名|线索名|关系名|未知|暂无|无)$/i.test(name)) {
            warnings.push(`第 ${index + 1} 张卡名「${name}」像模板占位词，已跳过`);
            return;
        }
        if (kind === 'note') { warnings.push(`「${name}」是便签，模型不能修改，已跳过`); return; }
        const aliases = (Array.isArray(incoming.aliases) ? incoming.aliases : []).map(alias => text(alias, 200)).filter(Boolean);
        // The model may lead with a new spelling and give the recorded name as an alias. A name (or the names
        // together) that could mean two cards is not guessed at: the cards stay and the user decides.
        const candidates = [...new Set([name, ...aliases].flatMap(value => findCards(facts.cards, value, kind)))];
        if (candidates.length > 1) {
            const names = candidates.map(item => item.name);
            warnings.push(`「${name}」可能指 ${names.join('、')} 中的哪一个不明确，没有改动`);
            conflict({ cardId: candidates[0].id, name: candidates[0].name, kind: candidates[0].kind, field: '身份', current: names.join(' / '),
                says: `材料里的「${name}」${aliases.length ? `（别名 ${aliases.join('、')}）` : ''}同时对上了 ${names.join(' 和 ')}，可能是同一个，也可能不是` });
            return;
        }
        let card = candidates[0] || null;
        if (!card && !kind) { warnings.push(`「${name}」类型不明（${String(incoming?.kind || '')}），已跳过`); return; }
        if (card?.kind === 'note') { warnings.push(`「${name}」是便签，模型不能修改，已跳过`); return; }
        if (card && touched.has(card.id)) return;
        const targetKind = card?.kind || kind;
        const { set: fields, clear } = cleanIncoming(targetKind, incoming.fields);
        const { set: added } = cleanIncoming(targetKind, incoming.add);
        // Reconcile rescheduled/cancelled thread cards that arrived under a new title without shared aliases/triggers
        // against a UNIQUE existing open thread card with matching participants & venue/time cue, avoiding duplicate competing appointments.
        if (!card && targetKind === 'thread') {
            const incText = normalizeChineseWeekdays([name, fields['内容'], fields['起因'], fields['结果'], fields['状态'], fields['期限']].filter(Boolean).join(' '));
            const hasUpdateCue = /(?:原定|原本|原来|取消|作废|改到|改在|改至|改为|改期|推迟|延期|换到|改约|旧约|新约)/.test(incText);
            const splitParts = raw => [...new Set(String(raw || '').split(/[与和跟同、,，/&+；;\s]+/).map(s => s.trim()).filter(s => s.length >= 2))];
            const incParts = splitParts(fields['参与者']);
            if (hasUpdateCue && incParts.length >= 2) {
                const incPartSet = new Set(incParts.map(normalizeName));
                const openThreads = facts.cards.filter(c => c && c.kind === 'thread' && isOpenThread(c) && !touched.has(c.id));
                const partMatches = openThreads.filter(c => {
                    const cParts = splitParts(effectiveFieldValue(c, '参与者')).map(normalizeName);
                    return cParts.length >= 2 && cParts.length === incPartSet.size && cParts.every(p => incPartSet.has(p));
                });
                const cueTokensOf = c => {
                    const raw = normalizeChineseWeekdays([c.name, effectiveFieldValue(c, '内容'), effectiveFieldValue(c, '期限'), ...(c.triggers || [])].filter(Boolean).join(' '));
                    const toks = new Set();
                    for (const wd of (raw.match(/周[一二三四五六日]/g) || [])) toks.add(wd);
                    for (const pl of (raw.match(/(?:在|于|到|去)([\u4e00-\u9fa5]{2,5}?)(?:碰头|见面|会面|喝茶|相见|相约|见)/g) || [])) {
                        const m = pl.match(/(?:在|于|到|去)([\u4e00-\u9fa5]{2,5}?)(?:碰头|见面|会面|喝茶|相见|相约|见)/);
                        if (m?.[1] && m[1].length >= 2) toks.add(m[1]);
                    }
                    for (const tr of (c.triggers || [])) if (tr && tr.length >= 2) toks.add(normalizeChineseWeekdays(tr));
                    return [...toks];
                };
                const cueMatched = partMatches.filter(c => cueTokensOf(c).some(tok => incText.includes(tok)));
                if (cueMatched.length === 1) {
                    card = cueMatched[0];
                } else if (cueMatched.length === 0 && partMatches.length === 1 && /(?:旧约|原定|取消)/.test(incText)) {
                    card = partMatches[0];
                }
            }
        }
        // Hearsay in a current-state field moves to the note field, marked as it came.
        const note = noteFieldOf[targetKind];
        for (const key of currentStateFields[targetKind] || []) {
            if (!note || key === note || key === '认知' || key === '心境') continue;
            for (const incomingFields of [fields, added]) {
                if (!incomingFields[key]) continue;
                const mark = hearsayMarker.test(incomingFields[key]) ? '' : reportedSpeech(incomingFields[key], people);
                if (!mark && !hearsayMarker.test(incomingFields[key])) continue;
                if (incomingFields === fields) fields[note] = appendText(fields[note] ?? card?.fields[note] ?? '', mark + fields[key]);
                else added[note] = appendText(added[note], mark + added[key]);
                delete incomingFields[key];
                warnings.push(`「${name}」的${key}写的是传闻或猜测，已移到${note}`);
            }
        }
        const incomingCardConf = typeof incoming.confidence === 'string' ? normalizeConfidence(incoming.confidence) : '';
        const incomingClearConf = incoming.confidence === null || (typeof incoming.confidence === 'string' && clearMarker.test(text(incoming.confidence, 20)));
        const incomingFieldConf = normalizeFieldConfidence(
            incoming.fieldConfidence || (incoming.confidence && typeof incoming.confidence === 'object' ? incoming.confidence : null),
            targetKind
        );
        const incomingEvidenceRaw = incoming.fieldEvidence ?? incoming.evidence;
        const rawNormalizedFieldEv = incomingEvidenceRaw && typeof incomingEvidenceRaw === 'object' && !Array.isArray(incomingEvidenceRaw)
            ? normalizeFieldEvidence(incomingEvidenceRaw, targetKind, floorTo)
            : {};
        const rawNormalizedScalarEv = typeof incomingEvidenceRaw === 'string'
            ? normalizeEvidenceEntry(incomingEvidenceRaw, floorTo)
            : null;
        const fieldVerifications = {};
        const incomingFieldEv = {};
        for (const [k, ev] of Object.entries(rawNormalizedFieldEv)) {
            const valForKey = fields[k] ?? added[k] ?? '';
            if (hasContentVerificationScope && valForKey) {
                const ver = verifyFieldEvidenceContent({
                    card,
                    kind: targetKind,
                    field: k,
                    value: valForKey,
                    evidenceEntry: ev,
                    rawEvidence: incomingEvidenceRaw?.[k],
                    authorizedFloorTexts,
                    authorizedBatchText,
                    strictBatchFloors: hasExplicitBatchScope,
                    maxAuthorizedFloor: floorTo,
                    allCards: facts.cards,
                });
                fieldVerifications[k] = ver;
                if (ver.status === 'verbatim' || ver.status === 'paraphrase') {
                    const stamped = stampEvidenceFingerprint(ev, incomingEvidenceRaw[k]);
                    incomingFieldEv[k] = { ...stamped, verification: ver.status };
                } else if (ver.status === 'unverified' && !hasExplicitBatchScope) {
                    // Without full batch summary texts (direct unit call / deep sweep), keep floor edit-staleness
                    // hash and caller-supplied confidence while marking verification='unverified'.
                    const stamped = stampEvidenceFingerprint(ev, incomingEvidenceRaw[k]);
                    incomingFieldEv[k] = { ...stamped, verification: ver.status };
                } else {
                    // Explicit-batch unverified or contradicted quotes MUST NOT receive a verified floor textHash fingerprint!
                    incomingFieldEv[k] = { ...ev, verification: ver.status };
                    if (ver.status === 'unverified') incomingFieldConf[k] = 'guess';
                }
            } else {
                incomingFieldEv[k] = stampEvidenceFingerprint(ev, incomingEvidenceRaw[k]);
            }
        }
        // P1-6: Semantically verify substantive fields even when the model omitted `evidence[k]`!
        if (hasContentVerificationScope) {
            const checkKeys = hasExplicitBatchScope
                ? ['持有者', '当前关系', '状态', '处境', '认知', '描述', '持有', '目标', '意义', '内容']
                : ['持有者', '当前关系', '状态'];
            for (const k of checkKeys) {
                const valForKey = fields[k];
                if (!valForKey || fieldVerifications[k]) continue;
                const ver = verifyFieldEvidenceContent({
                    card,
                    kind: targetKind,
                    field: k,
                    value: valForKey,
                    evidenceEntry: rawNormalizedScalarEv,
                    rawEvidence: incomingEvidenceRaw,
                    authorizedFloorTexts,
                    authorizedBatchText,
                    strictBatchFloors: hasExplicitBatchScope,
                    maxAuthorizedFloor: floorTo,
                    allCards: facts.cards,
                });
                fieldVerifications[k] = ver;
                if (hasExplicitBatchScope && (ver.status === 'unverified' || ver.status === 'contradicted')) {
                    incomingFieldConf[k] = 'guess';
                }
            }
        }
        let incomingScalarEv = null;
        if (rawNormalizedScalarEv) {
            const firstFieldKey = Object.keys(fields)[0] || Object.keys(added)[0] || '';
            const scalarVal = firstFieldKey ? (fields[firstFieldKey] ?? added[firstFieldKey] ?? '') : '';
            if (hasContentVerificationScope && scalarVal) {
                const ver = verifyFieldEvidenceContent({
                    card,
                    kind: targetKind,
                    field: firstFieldKey,
                    value: scalarVal,
                    evidenceEntry: rawNormalizedScalarEv,
                    rawEvidence: incomingEvidenceRaw,
                    authorizedFloorTexts,
                    authorizedBatchText,
                    strictBatchFloors: hasExplicitBatchScope,
                    maxAuthorizedFloor: floorTo,
                    allCards: facts.cards,
                });
                if (!fieldVerifications[firstFieldKey]) fieldVerifications[firstFieldKey] = ver;
                incomingScalarEv = (ver.status === 'verbatim' || ver.status === 'paraphrase' || (ver.status === 'unverified' && !hasExplicitBatchScope))
                    ? { ...stampEvidenceFingerprint(rawNormalizedScalarEv, incomingEvidenceRaw), verification: ver.status }
                    : { ...rawNormalizedScalarEv, verification: ver.status };
            } else {
                incomingScalarEv = stampEvidenceFingerprint(rawNormalizedScalarEv, incomingEvidenceRaw);
            }
        }
        const incomingReliableFloors = {};
        for (const [k, ev] of Object.entries(incomingFieldEv)) {
            if (ev?.verification === 'unverified' || ev?.verification === 'contradicted') continue;
            if (isReliableFieldEvidenceFloor(ev, incomingEvidenceRaw?.[k])) {
                incomingReliableFloors[k] = ev.floor;
                batchCardEvidenceFloors.add(ev.floor);
            }
        }
        const scalarReliableFloor = incomingScalarEv
            && incomingScalarEv.verification !== 'unverified'
            && incomingScalarEv.verification !== 'contradicted'
            && isReliableFieldEvidenceFloor(incomingScalarEv, incomingEvidenceRaw)
            ? incomingScalarEv.floor
            : null;
        if (Number.isInteger(scalarReliableFloor)) batchCardEvidenceFloors.add(scalarReliableFloor);
        if (!card) {
            for (const [key, value] of Object.entries(added)) fields[key] = appendText(fields[key], value);
            const initEvidence = { ...incomingFieldEv };
            const initReliableFloors = { ...incomingReliableFloors };
            // Block contradicted high-impact fields on brand-new cards (e.g. fabricated "第2楼 周伯收下钥匙" -> 持有者: 周伯)
            // so a fabricated citation never installs a false holder or verified floor fingerprint.
            for (const [k, ver] of Object.entries(fieldVerifications)) {
                if (ver?.status !== 'contradicted') continue;
                if (['持有者', '当前关系', '处境', '状态'].includes(k) && fields[k]) {
                    const rejectedVal = fields[k];
                    delete fields[k];
                    delete initEvidence[k];
                    delete initReliableFloors[k];
                    delete incomingFieldConf[k];
                    conflict({
                        cardId: null,
                        name,
                        kind: targetKind,
                        field: k,
                        current: '',
                        says: `${rejectedVal}（${ver.reason}）`,
                    });
                    warnings.push(`「${name}」的${k}（${rejectedVal}）与所引楼层内容矛盾，未写入并已转入待裁决`);
                }
            }
            const initRelations = normalizeRelations(incoming.relations, name, aliases);
            if (!Object.keys(fields).length && !initRelations.length) { warnings.push(`「${name}」没有任何内容，已跳过`); return; }
            if (incomingScalarEv && !Object.keys(initEvidence).length) {
                const primaryKey = factFields[targetKind].find(key => fields[key]);
                if (primaryKey) {
                    initEvidence[primaryKey] = incomingScalarEv;
                    if (Number.isInteger(scalarReliableFloor)) initReliableFloors[primaryKey] = scalarReliableFloor;
                }
            }
            card = normalizeCard({
                id: `fact-${getHash(`${kind}|${name}|${now}|${index}`)}`, kind, name, aliases, triggers: incoming.triggers, relations: initRelations,
                causes: incoming.causes || incoming.causalFloors, fields,
                ...(incomingCardConf ? { confidence: incomingCardConf } : {}),
                ...(Object.keys(incomingFieldConf).length ? { fieldConfidence: incomingFieldConf } : {}),
                ...(Object.keys(initEvidence).length ? { fieldEvidence: initEvidence } : {}),
                updatedAt: now, sourceStage: stageHash,
            }, index);
            markState(card, transitionFields(kind).filter(key => card.fields[key]), initReliableFloors);
            facts.cards.push(card);
            touched.add(card.id);
            changes.push({ cardId: card.id, kind: card.kind, name: card.name, created: true, before: null, after: { ...card.fields }, ...(card.relations?.length ? { relationsAfter: card.relations.map(item => ({ ...item })) } : {}), statusBefore: null, statusAfter: 'active', kept: [] });
            return;
        }
        const before = { ...card.fields }, kept = [];
        const metaBefore = {
            updatedAt: card.updatedAt, updatedBy: card.updatedBy, sourceStage: card.sourceStage,
            aliases: [...card.aliases], triggers: [...(card.triggers || [])], triggersBy: card.triggersBy || 'facts',
            ...(card.relations?.length ? { relations: card.relations.map(item => ({ ...item })) } : {}),
            ...(card.causalFloors ? { causalFloors: [...card.causalFloors] } : {}),
            confidence: card.confidence || '',
            fieldConfidence: card.fieldConfidence ? { ...card.fieldConfidence } : null,
            fieldEvidence: card.fieldEvidence ? structuredClone(card.fieldEvidence) : null,
            userFields: [...(card.userFields || [])],
            ...(card.userFieldFloors ? { userFieldFloors: { ...card.userFieldFloors } } : {}),
            asOf: { ...(card.asOf || {}) }, statusBy: card.statusBy,
        };
        const after = { ...card.fields };
        const stateKeys = transitionFields(card.kind);
        const stale = (key, value) => {
            if ((!stateKeys.includes(key) && !Number.isInteger(card.asOf?.[key]) && !card.fieldEvidence?.[key]?.textHash) || (card.fields[key] || '') === value) return false;
            const fieldEvFloor = Number.isInteger(incomingReliableFloors[key])
                ? incomingReliableFloors[key]
                : (Object.keys(fields).length === 1 && Number.isInteger(scalarReliableFloor) ? scalarReliableFloor : null);
            const since = older(card, key, fieldEvFloor);
            if (since == null) return false;
            const pastFloor = Number.isInteger(fieldEvFloor) ? fieldEvFloor : floorTo;
            warnings.push(`「${card.name}」的${key}来自第 ${pastFloor} 楼，早于现状（第 ${since} 楼起），保留现状${value ? '，旧的记进经过' : ''}`);
            if (value) {
                const pastConf = incomingFieldConf[key] || incomingCardConf || '';
                const pastEv = incomingFieldEv[key] || incomingScalarEv || null;
                recordTransition(card, {
                    field: key, from: value, to: card.fields[key] || '',
                    floor: pastFloor, at: now, entryId, past: true,
                    fromConfidence: pastConf,
                    fromEvidence: pastEv,
                });
                pastIds.add(card.id);
            }
            return true;
        };
        const isDisputedField = key => {
            if (overrideUser) return false;
            const cfKey = `${card.id}|${key}`;
            if (!openConflictsByCardField.has(cfKey)) return false;
            return isDeepPass || resolveTargetCardFields.has(cfKey);
        };
        // #03 & #05: Track per-field outcome (`rejectedFields`: userLocked / disputed / rejectedAsStale) so
        // confidence and evidence updates strictly obey the same atomic decision as field value writes.
        const blockedConflictFields = new Set();
        const rejectedFields = new Set();
        for (const [key, value] of Object.entries(fields)) {
            if (!overrideUser && card.userFields.includes(key) && card.fields[key] && card.fields[key] !== value) {
                kept.push(key);
                rejectedFields.add(key);
                warnings.push(`「${card.name}」的${key}已手动锁定为「${clip(card.fields[key], 32)}」，保留锁定（本批提及「${clip(value, 32)}」）`);
                const incomingEvFloor = Number.isInteger(incomingReliableFloors[key]) ? incomingReliableFloors[key] : (Number.isInteger(floorTo) ? floorTo : null);
                const lockFl = Number.isInteger(card.userFieldFloors?.[key]) ? card.userFieldFloors[key] : null;
                if (lockFl !== null && incomingEvFloor !== null && incomingEvFloor !== lockFl) {
                    conflict({
                        cardId: card.id,
                        name: card.name,
                        kind: card.kind,
                        field: key,
                        current: card.fields[key] || '',
                        says: value,
                    });
                }
                continue;
            }
            if (isDisputedField(key) && card.fields[key] !== value) { blockedConflictFields.add(key); rejectedFields.add(key); continue; }
            if (stale(key, value)) { rejectedFields.add(key); continue; }
            // Semantic evidence verification gate:
            // - Contradicted claims are always blocked into open conflicts.
            // - Unverified claims in an explicit batch OR in deep consolidation when the cited floor's live prose
            //   WAS actually read and failed grounding MUST NOT overwrite an existing reliable `fact` field!
            const ver = fieldVerifications[key];
            if (!overrideUser && trigger !== 'user' && ver && card.fields[key] !== value) {
                const existingReliable = Boolean(
                    card.fields[key]
                    && effectiveFieldConfidence(card, key) === 'fact'
                    && !isFieldEvidenceStale(card, key),
                );
                const citedFloorForKey = incomingFieldEv[key]?.floor ?? rawNormalizedFieldEv[key]?.floor ?? null;
                const deepCitedLiveUnverified = Boolean(
                    isDeepPass
                    && ver.status === 'unverified'
                    && ver.reason !== 'no_live_floor_text'
                    && ver.reason !== 'no_authorized_material'
                    && Number.isInteger(citedFloorForKey)
                    && authorizedFloorTexts.has(citedFloorForKey),
                );
                if (ver.status === 'contradicted' || ((hasExplicitBatchScope || deepCitedLiveUnverified) && ver.status === 'unverified' && existingReliable && ['持有者', '当前关系', '处境', '状态', '认知', '描述'].includes(key))) {
                    rejectedFields.add(key);
                    conflict({
                        cardId: card.id,
                        name: card.name,
                        kind: card.kind,
                        field: key,
                        current: card.fields[key] || '',
                        says: value,
                    });
                    warnings.push(`「${card.name}」的${key}变更未通过来源语义核实（${ver.reason}），已保留原现状并转入待裁决`);
                    continue;
                }
            }
            // Unified live-prose ownership gate: when changing an item's 持有者 with readable live prose on the cited
            // floor, verify ownership transfer BEFORE mutating the card so card state, milestone & prompt stay consistent.
            if (!overrideUser && trigger !== 'user' && card.kind === 'item' && key === '持有者' && card.fields[key] && card.fields[key] !== value) {
                const evCandidate = incomingFieldEv[key] || incomingScalarEv || null;
                const evFloor = Number.isInteger(evCandidate?.floor) ? evCandidate.floor : (Number.isInteger(floorTo) ? floorTo : null);
                const liveFp = (Number.isInteger(evFloor) && typeof fingerprintForFloor === 'function')
                    ? fingerprintForFloor(evFloor)
                    : null;
                const verifiedEvText = Number.isInteger(evFloor)
                    ? String(verifiedEvidenceList.find(item => item && item.floor === evFloor && item.text)?.text || '').trim()
                    : '';
                const liveProse = String(liveFp?.cleaned || verifiedEvText || '').trim();
                if (liveProse) {
                    const ownerCheck = verifyOwnershipTransferGrounding({
                        snippetText: liveProse,
                        card,
                        from: card.fields[key] || '',
                        to: value,
                        allCards: facts.cards,
                    });
                    if (ownerCheck.ok !== true) {
                        rejectedFields.add(key);
                        conflict({
                            cardId: card.id,
                            name: card.name,
                            kind: card.kind,
                            field: key,
                            current: card.fields[key] || '',
                            says: value,
                        });
                        warnings.push(`「${card.name}」的持有者变更未获第 ${evFloor ?? '?'} 楼原文支持，已保留原持有者「${card.fields[key]}」并转入待裁决`);
                        continue;
                    }
                }
            }
            after[key] = value;
        }
        for (const key of clear) {
            if (!card.fields[key]) continue;
            if (!overrideUser && card.userFields.includes(key)) { kept.push(key); rejectedFields.add(key); continue; }
            if (isDisputedField(key)) { blockedConflictFields.add(key); rejectedFields.add(key); continue; }
            if (stale(key, '')) { rejectedFields.add(key); continue; }
            after[key] = '';
        }
        const duplicateAddKeys = new Map();
        const appendedOnlyKeys = new Set();
        for (const [key, value] of Object.entries(added)) {
            if (String(after[key] || '').includes(value)) {
                if (!(key in fields)) duplicateAddKeys.set(key, value);
                continue;
            }
            if (!overrideUser && card.userFields.includes(key) && card.fields[key]) { kept.push(key); rejectedFields.add(key); continue; }
            if (isDisputedField(key)) { blockedConflictFields.add(key); rejectedFields.add(key); continue; }
            if (stale(key, value)) { rejectedFields.add(key); continue; }
            after[key] = appendText(after[key], value);
            if (!(key in fields) && before[key] && after[key] !== before[key]) appendedOnlyKeys.add(key);
        }
        for (const key of blockedConflictFields) {
            if (!resolveTargetCardFields.has(`${card.id}|${key}`)) {
                warnings.push(`「${card.name}」的${key}存在待裁决冲突，不能直接覆写，已保留待裁决`);
            }
        }
        // A new spelling the model led with becomes an alias; the recorded name stays the name.
        const newAliases = [...new Set([name, ...aliases])].filter(alias => !cardMatchesName(card, alias));
        const allAliases = [...new Set([...card.aliases, ...newAliases])];
        let nextTriggers = card.triggers || [];
        let triggersChanged = false;
        if (Array.isArray(incoming.triggers)) {
            if (!overrideUser && card.triggersBy === 'user') kept.push('触发词');
            else {
                nextTriggers = normalizeTriggers(incoming.triggers, card.name, allAliases);
                triggersChanged = JSON.stringify(nextTriggers) !== JSON.stringify(card.triggers || []);
            }
        } else if (newAliases.length && card.triggers?.length) {
            nextTriggers = normalizeTriggers(card.triggers, card.name, allAliases);
            triggersChanged = JSON.stringify(nextTriggers) !== JSON.stringify(card.triggers || []);
        }
        const incomingCauses = Array.isArray(incoming.causes || incoming.causalFloors) ? floorList(incoming.causes || incoming.causalFloors, 16) : null;
        const causesChanged = incomingCauses !== null && JSON.stringify(incomingCauses) !== JSON.stringify(card.causalFloors || []);
        const hasIncomingRelations = incoming.relations === null || Array.isArray(incoming.relations);
        const nextRelations = hasIncomingRelations
            ? mergeRelations(card.relations || [], incoming.relations, card.name, allAliases)
            : (newAliases.length && card.relations?.length ? normalizeRelations(card.relations, card.name, allAliases) : (card.relations || []));
        const relationsChanged = JSON.stringify(nextRelations) !== JSON.stringify(card.relations || []);
        const moved = Object.keys(after).filter(key => after[key] !== before[key]);
        const compacted = moved.filter(key => after[key] && pastLimit(card.kind, key, before[key]) && !pastLimit(card.kind, key, after[key]));
        const substantiveMoved = new Set(moved.filter(key => {
            if (compacted.includes(key) || clear.includes(key)) return false;
            // Pure append via `add` keeps the original prefix intact; substantive replacement invalidates old proof.
            if (key in added && !(key in fields) && before[key] && String(after[key] || '').startsWith(String(before[key]))) return false;
            return true;
        }));
        const nextConfidence = incomingClearConf ? '' : (incomingCardConf || card.confidence || '');
        const confidenceChanged = nextConfidence !== (card.confidence || '');
        const isStaleMeta = (key, evEntry = null) => {
            if (!stateKeys.includes(key)) return false;
            const since = stateFloor(facts, card, key);
            if (since == null) return false;
            if (Number.isInteger(evEntry?.floor) && evEntry.floor < since) return true;
            return older(card, key) != null;
        };
        const acceptedFieldConf = {};
        for (const [key, level] of Object.entries(incomingFieldConf)) {
            if (rejectedFields.has(key)) continue;
            if (!overrideUser && card.userFields.includes(key) && card.fields[key]) continue;
            if (isDisputedField(key)) continue;
            if (isStaleMeta(key, incomingFieldEv[key])) continue;
            acceptedFieldConf[key] = level;
        }
        const fieldEntityTokenSet = new Set(
            facts.cards.filter(c => c && c.kind !== 'note')
                .flatMap(c => cardNameList(c))
                .flatMap(n => evidenceGroundingTokens(n)),
        );
        const isFieldReconfirmGrounded = (valText, evEntry) => {
            if (!evEntry || typeof evEntry !== 'object' || evEntry.stale) return false;
            if (!Number.isInteger(evEntry.floor) || !evEntry.textHash) return false;
            const liveFp = typeof fingerprintForFloor === 'function' ? fingerprintForFloor(evEntry.floor) : null;
            if (!liveFp?.textHash) return false;
            const hasCleaned = typeof liveFp.cleaned === 'string';
            const cleaned = hasCleaned ? liveFp.cleaned.trim() : '';
            if (hasCleaned && !cleaned) return false;
            if (!hasCleaned) return true;
            const low = cleaned.toLowerCase();
            const allTokens = evidenceGroundingTokens(valText);
            const contentTokens = allTokens.filter(tok => !fieldEntityTokenSet.has(tok));
            const digitTokens = [...new Set((String(valText || '').match(/\d{2,}/g) || []).map(s => s.toLowerCase()))];
            if (digitTokens.length && !digitTokens.some(d => low.includes(d))) return false;
            if (contentTokens.length) {
                if (!contentTokens.some(tok => low.includes(tok))) return false;
            } else if (allTokens.length) {
                if (!allTokens.some(tok => low.includes(tok))) return false;
            }
            const valIsNegative = NEGATION_EVIDENCE_RE.test(valText);
            if (!valIsNegative && NEGATION_EVIDENCE_RE.test(cleaned) && !REALITY_CONTRAST_RE.test(cleaned)) return false;
            return true;
        };
        const toFieldSourceRef = evObj => {
            if (!evObj || typeof evObj !== 'object') return null;
            return normalizeReflectionSource({
                ...(evObj.floor != null ? { floor: evObj.floor } : {}),
                ...(evObj.sourceChatId ? { sourceChatId: evObj.sourceChatId } : {}),
                ...(evObj.sourceFloor != null ? { sourceFloor: evObj.sourceFloor } : {}),
                ...(evObj.textHash ? { textHash: evObj.textHash } : {}),
                ...(evObj.swipeKey ? { swipeKey: evObj.swipeKey } : {}),
                ...(evObj.stale ? { stale: true } : {}),
            });
        };
        const acceptedFieldEv = {};
        const reconfirmedDuplicateEv = {};
        const isSameValueReconfirm = (key, entry) => Boolean(
            !moved.includes(key)
            && (key in fields)
            && before[key]
            && after[key] === before[key]
            && card.fieldEvidence?.[key]
            && (isFieldEvidenceStale(card, key)
                || Array.isArray(card.fieldEvidence[key].sources)
                || Array.isArray(card.fieldEvidence[key].segments)
                || (Number.isInteger(entry?.floor) && entry.floor !== card.fieldEvidence[key].floor)),
        );
        for (const [key, entry] of Object.entries(incomingFieldEv)) {
            if (rejectedFields.has(key)) continue;
            if (duplicateAddKeys.has(key) && card.fieldEvidence?.[key]) {
                if (isFieldReconfirmGrounded(duplicateAddKeys.get(key), entry)) {
                    reconfirmedDuplicateEv[key] = { value: duplicateAddKeys.get(key), entry };
                } else {
                    warnings.push(`「${card.name}」的${key}重复追加未获第 ${entry?.floor ?? '?'} 楼原文实据，已保留原来源状态`);
                }
                continue;
            }
            if (isSameValueReconfirm(key, entry)) {
                if (!overrideUser && card.userFields.includes(key) && card.fields[key]) continue;
                if (isDisputedField(key) || isStaleMeta(key, entry)) continue;
                if (isFieldReconfirmGrounded(after[key], entry)) {
                    reconfirmedDuplicateEv[key] = { value: after[key], entry };
                } else {
                    warnings.push(`「${card.name}」的${key}重复提及未获第 ${entry?.floor ?? '?'} 楼原文实据，已保留原来源状态`);
                }
                continue;
            }
            if (!overrideUser && card.userFields.includes(key) && card.fields[key] && !moved.includes(key)) continue;
            if (isDisputedField(key)) continue;
            if (isStaleMeta(key, entry)) continue;
            acceptedFieldEv[key] = entry;
        }
        if (incomingScalarEv && !Object.keys(incomingFieldEv).length) {
            const targetKeys = moved.length && moved.length <= 2 ? moved : [moved[0] || factFields[card.kind].find(key => after[key] && !rejectedFields.has(key))].filter(Boolean);
            for (const key of targetKeys) {
                if (rejectedFields.has(key) || isDisputedField(key) || isStaleMeta(key, incomingScalarEv)) continue;
                if (duplicateAddKeys.has(key) && card.fieldEvidence?.[key]) {
                    if (isFieldReconfirmGrounded(duplicateAddKeys.get(key), incomingScalarEv)) {
                        reconfirmedDuplicateEv[key] = { value: duplicateAddKeys.get(key), entry: incomingScalarEv };
                    }
                    continue;
                }
                if (isSameValueReconfirm(key, incomingScalarEv)) {
                    if (!overrideUser && card.userFields.includes(key) && card.fields[key]) continue;
                    if (isFieldReconfirmGrounded(after[key], incomingScalarEv)) {
                        reconfirmedDuplicateEv[key] = { value: after[key], entry: incomingScalarEv };
                    }
                    continue;
                }
                if (!overrideUser && card.userFields.includes(key) && card.fields[key] && !moved.includes(key)) continue;
                acceptedFieldEv[key] = incomingScalarEv;
            }
        }
        // Atomic cleanup: when a field value changed substantively, clear stale old confidence/evidence unless a valid
        // replacement actually passed acceptance (never keep old evidence attached to a newly accepted fact).
        // When a field is extended via `add`, preserve per-segment provenance, confidence, and staleness so a newer
        // appended fact never rebinds or resurrects an earlier stale segment.
        const buildFieldSegment = (segText, evObj, confLevel, segUserLocked = false) => ({
            text: segText,
            ...(evObj?.quote ? { quote: clip(evObj.quote, 48) } : {}),
            ...(evObj?.floor != null ? { floor: evObj.floor } : {}),
            ...(evObj?.sourceChatId ? { sourceChatId: evObj.sourceChatId } : {}),
            ...(evObj?.sourceFloor != null ? { sourceFloor: evObj.sourceFloor } : {}),
            ...(evObj?.textHash ? { textHash: evObj.textHash } : {}),
            ...(evObj?.swipeKey ? { swipeKey: evObj.swipeKey } : {}),
            ...(Array.isArray(evObj?.sources) && evObj.sources.length ? { sources: structuredClone(evObj.sources) } : {}),
            ...(confLevel ? { confidence: confLevel } : {}),
            ...(evObj?.stale === true && !segUserLocked ? { stale: true } : {}),
            ...(segUserLocked ? { userLocked: true } : {}),
        });
        const rebindCompactedFieldEvidence = (compactedText, prevEv, prevConf) => {
            if (!prevEv || typeof prevEv !== 'object') return null;
            const prevSegs = Array.isArray(prevEv.segments) && prevEv.segments.length
                ? prevEv.segments.filter(seg => seg && seg.text && !isSegmentStale(seg))
                : (!prevEv.stale ? [buildFieldSegment(before[compactedText._key] || '', prevEv, prevConf, false)] : []);
            const rawCompact = String(compactedText.value || '').trim();
            if (!rawCompact) return null;
            const clauses = rawCompact.split(/[；;，,\n]+/).map(s => s.trim()).filter(Boolean);
            if (clauses.length >= 2 && prevSegs.length >= 2) {
                const segTokens = prevSegs.map(seg => {
                    const basis = `${seg.text || ''} ${seg.quote || ''}`;
                    const digits = new Set((basis.match(/\d{2,}/g) || []).map(d => d.toLowerCase()));
                    const tokens = new Set(evidenceGroundingTokens(basis).filter(tok => !fieldEntityTokenSet.has(tok)));
                    const chars = new Set([...String(seg.text || '').replace(/[\s，。、；：！？（）()【】]/g, '')]);
                    return { seg, digits, tokens, chars };
                });
                const rebound = [];
                let allMapped = true;
                for (const clause of clauses) {
                    const cDigits = (clause.match(/\d{2,}/g) || []).map(d => d.toLowerCase());
                    const cTokens = evidenceGroundingTokens(clause).filter(tok => !fieldEntityTokenSet.has(tok));
                    const cChars = [...clause.replace(/[\s，。、；：！？（）()【】]/g, '')];
                    let bestScore = 0;
                    let bestMatches = [];
                    for (const item of segTokens) {
                        let score = 0;
                        for (const d of cDigits) if (item.digits.has(d)) score += 6;
                        for (const tok of cTokens) if (item.tokens.has(tok)) score += 2;
                        if (score === 0 && cChars.length >= 2) {
                            let charHits = 0;
                            for (const ch of cChars) if (item.chars.has(ch)) charHits += 1;
                            if (charHits >= 2) score = charHits;
                        }
                        if (score > bestScore) {
                            bestScore = score;
                            bestMatches = [item.seg];
                        } else if (score > 0 && score === bestScore) {
                            bestMatches.push(item.seg);
                        }
                    }
                    if (!bestMatches.length) {
                        allMapped = false;
                        break;
                    }
                    if (bestMatches.length === 1) {
                        const m = bestMatches[0];
                        rebound.push(buildFieldSegment(clause, m, m.confidence || '', m.userLocked === true));
                    } else {
                        const mergedSources = normalizeReflectionSourceList(
                            bestMatches.flatMap(m => Array.isArray(m.sources) && m.sources.length ? m.sources : [toFieldSourceRef(m)].filter(Boolean)),
                        );
                        rebound.push({
                            text: clause,
                            ...(mergedSources.length ? { sources: mergedSources } : {}),
                        });
                    }
                }
                if (allMapped && segmentsMatchFieldText(rawCompact, rebound)) {
                    const latestValid = [...rebound].reverse().find(s => !isSegmentStale(s)) || rebound.at(-1);
                    return {
                        ...(latestValid?.quote ? { quote: latestValid.quote } : {}),
                        ...(Number.isInteger(latestValid?.floor) ? { floor: latestValid.floor } : {}),
                        segments: rebound,
                    };
                }
            }
            const validSources = normalizeReflectionSourceList(
                (Array.isArray(prevEv.segments) && prevEv.segments.length
                    ? prevEv.segments.filter(seg => seg && !isSegmentStale(seg)).flatMap(seg =>
                        Array.isArray(seg.sources) && seg.sources.length ? seg.sources : [toFieldSourceRef(seg)].filter(Boolean)
                    )
                    : (Array.isArray(prevEv.sources) && prevEv.sources.length
                        ? prevEv.sources.filter(s => s && !s.stale)
                        : (!prevEv.stale ? [toFieldSourceRef(prevEv)].filter(Boolean) : []))),
            );
            if (!validSources.length) return null;
            const latestSrc = validSources.at(-1);
            return {
                ...(Number.isInteger(latestSrc?.floor) ? { floor: latestSrc.floor } : {}),
                sources: validSources,
            };
        };
        const nextFieldConf = { ...(card.fieldConfidence || {}) };
        for (const key of clear) if (!rejectedFields.has(key)) delete nextFieldConf[key];
        for (const key of substantiveMoved) {
            if (!(key in acceptedFieldConf)) delete nextFieldConf[key];
        }
        for (const [key, level] of Object.entries(acceptedFieldConf)) {
            if (appendedOnlyKeys.has(key) && (card.fieldEvidence?.[key] || acceptedFieldEv[key])) continue;
            nextFieldConf[key] = level;
        }
        const fieldConfClean = Object.keys(nextFieldConf).length ? nextFieldConf : null;
        const fieldConfChanged = JSON.stringify(fieldConfClean) !== JSON.stringify(card.fieldConfidence || null);
        const nextFieldEv = card.fieldEvidence ? structuredClone(card.fieldEvidence) : {};
        for (const key of clear) if (!rejectedFields.has(key)) delete nextFieldEv[key];
        for (const key of substantiveMoved) {
            if (!(key in acceptedFieldEv)) delete nextFieldEv[key];
        }
        const compactedReboundKeys = new Set();
        for (const key of compacted) {
            const rebound = rebindCompactedFieldEvidence({ _key: key, value: after[key] }, card.fieldEvidence?.[key], card.fieldConfidence?.[key] || '');
            if (rebound) {
                nextFieldEv[key] = rebound;
                compactedReboundKeys.add(key);
            } else if (!(key in acceptedFieldEv)) {
                delete nextFieldEv[key];
            }
        }
        const archivedOverflowSegments = [];
        for (const key of appendedOnlyKeys) {
            const prevEv = card.fieldEvidence?.[key] || null;
            const addEv = acceptedFieldEv[key] || null;
            if (!prevEv && !addEv) continue;
            const prevLocked = card.userFields?.includes(key) || false;
            const prevSegs = Array.isArray(prevEv?.segments) && prevEv.segments.length && segmentsMatchFieldText(before[key], prevEv.segments)
                ? structuredClone(prevEv.segments)
                : [buildFieldSegment(before[key], prevEv, card.fieldConfidence?.[key] || '', prevLocked)];
            const addConf = acceptedFieldConf[key] || '';
            const addLocked = trigger === 'user' || overrideUser;
            const newSeg = buildFieldSegment(added[key], addEv, addConf, addLocked);
            const combined = [...prevSegs, newSeg];
            // Coherent active-segment budget: keep all segments while within both count & char budgets;
            // when over budget, evict oldest non-user-locked segment(s) into milestones (preserving provenance
            // for audit & recall) and trim active `after[key]` in lockstep so no unverifiable text stays in fields.
            const fieldLim = factFieldLimits[card.kind]?.[key] || 120;
            const charBudget = Math.max(fieldLim * 4, 480);
            let totalChars = combined.reduce((sum, s) => sum + String(s.text || '').length, 0);
            let evictedAny = false;
            while (combined.length > MAX_ACTIVE_FIELD_SEGMENTS || (combined.length > 16 && totalChars > charBudget)) {
                const evictIdx = combined.findIndex(s => !s.userLocked);
                if (evictIdx < 0) break;
                const [evicted] = combined.splice(evictIdx, 1);
                totalChars -= String(evicted.text || '').length;
                evictedAny = true;
                archivedOverflowSegments.push({ field: key, seg: evicted });
            }
            if (evictedAny) {
                after[key] = combined.map(s => s.text).filter(Boolean).join('；');
            }
            const allSegsStale = combined.every(isSegmentStale);
            const latestValid = [...combined].reverse().find(seg => !isSegmentStale(seg)) || combined.at(-1);
            const topQuote = latestValid?.quote || addEv?.quote || prevEv?.quote || '';
            const topFloor = Number.isInteger(latestValid?.floor) ? latestValid.floor : null;
            nextFieldEv[key] = {
                ...(topQuote ? { quote: topQuote } : {}),
                ...(topFloor != null ? { floor: topFloor } : {}),
                segments: combined,
                ...(allSegsStale ? { stale: true } : {}),
            };
        }
        for (const [key, { value: dupVal, entry: dupEv }] of Object.entries(reconfirmedDuplicateEv)) {
            const cur = nextFieldEv[key];
            const newRef = toFieldSourceRef(dupEv);
            if (!cur || !newRef) continue;
            if (Array.isArray(cur.segments) && cur.segments.length) {
                const targetSeg = cur.segments.find(seg => seg && (seg.text === dupVal || String(seg.text).includes(dupVal) || dupVal.includes(seg.text)));
                if (targetSeg) {
                    const prevRefs = Array.isArray(targetSeg.sources) && targetSeg.sources.length
                        ? targetSeg.sources
                        : [toFieldSourceRef(targetSeg)].filter(Boolean);
                    const mergedRefs = normalizeReflectionSourceList([...prevRefs, newRef]);
                    targetSeg.sources = mergedRefs;
                    delete targetSeg.stale;
                    if (dupEv.quote) targetSeg.quote = clip(dupEv.quote, 48);
                    if (Number.isInteger(dupEv.floor)) targetSeg.floor = dupEv.floor;
                    delete targetSeg.textHash;
                    delete targetSeg.swipeKey;
                    const allSegsStale = cur.segments.every(isSegmentStale);
                    if (allSegsStale) cur.stale = true;
                    else delete cur.stale;
                    if (dupEv.quote) cur.quote = clip(dupEv.quote, 48);
                    if (Number.isInteger(dupEv.floor)) cur.floor = dupEv.floor;
                }
            } else {
                const prevRefs = Array.isArray(cur.sources) && cur.sources.length
                    ? cur.sources
                    : [toFieldSourceRef(cur)].filter(Boolean);
                const mergedRefs = normalizeReflectionSourceList([...prevRefs, newRef]);
                nextFieldEv[key] = {
                    ...(dupEv.quote ? { quote: clip(dupEv.quote, 48) } : (cur.quote ? { quote: cur.quote } : {})),
                    ...(Number.isInteger(dupEv.floor) ? { floor: dupEv.floor } : {}),
                    sources: mergedRefs,
                };
            }
        }
        for (const [key, entry] of Object.entries(acceptedFieldEv)) {
            if (appendedOnlyKeys.has(key) || compactedReboundKeys.has(key)) continue;
            nextFieldEv[key] = entry;
        }
        const fieldEvClean = Object.keys(nextFieldEv).length ? nextFieldEv : null;
        const fieldEvChanged = JSON.stringify(fieldEvClean) !== JSON.stringify(card.fieldEvidence || null);
        const changed = moved.length > 0 || newAliases.length || triggersChanged || causesChanged || relationsChanged || confidenceChanged || fieldConfChanged || fieldEvChanged;
        if (!changed) return;
        const relationsBefore = (card.relations || []).map(item => ({ ...item }));
        card.fields = after;
        card.aliases = allAliases;
        if (triggersChanged) card.triggers = nextTriggers;
        if (relationsChanged) {
            if (nextRelations.length) card.relations = nextRelations;
            else delete card.relations;
        }
        if (causesChanged) {
            if (incomingCauses.length) card.causalFloors = incomingCauses;
            else delete card.causalFloors;
        }
        if (confidenceChanged) {
            if (nextConfidence) card.confidence = nextConfidence;
            else delete card.confidence;
        }
        if (fieldConfChanged) {
            if (fieldConfClean) card.fieldConfidence = fieldConfClean;
            else delete card.fieldConfidence;
        }
        if (fieldEvChanged) {
            if (fieldEvClean) card.fieldEvidence = fieldEvClean;
            else delete card.fieldEvidence;
        }
        const movedReliableFloors = { ...incomingReliableFloors };
        if (incomingScalarEv && !Object.keys(incomingFieldEv).length && Number.isInteger(scalarReliableFloor)) {
            const targetKeys = moved.length && moved.length <= 2 ? moved : [moved[0]].filter(Boolean);
            for (const key of targetKeys) {
                if (!rejectedFields.has(key) && !(key in movedReliableFloors)) movedReliableFloors[key] = scalarReliableFloor;
            }
        }
        markState(card, stateKeys.filter(key => moved.includes(key) && !compacted.includes(key)), movedReliableFloors);
        card.updatedAt = now;
        card.updatedBy = trigger === 'user' ? 'user' : 'facts';
        card.sourceStage = stageHash ?? card.sourceStage;
        touched.add(card.id);
        // Archive any segments evicted by the active-segment budget so their provenance remains auditable & recallable.
        if (archivedOverflowSegments.length) {
            capturePreTxMilestones(card);
            for (const { field: ovField, seg: ovSeg } of archivedOverflowSegments) {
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
                    entryId,
                };
                ovRec.importance = inferMilestoneImportance(ovRec, card.kind);
                appendCardMilestone(card, ovRec, makeMilestoneTxCallbacks());
            }
        }
        const changeFieldFloors = {};
        for (const key of moved) {
            if (Number.isInteger(movedReliableFloors[key])) changeFieldFloors[key] = movedReliableFloors[key];
        }
        // Only the fields that changed are kept: undo, the diff and the timeline all read just those (history is part of
        // the chat file, which is written whole on every save).
        changes.push({ cardId: card.id, kind: card.kind, name: card.name, created: false, before: Object.fromEntries(moved.map(key => [key, before[key]])),
            after: Object.fromEntries(moved.map(key => [key, after[key]])), ...(Object.keys(changeFieldFloors).length ? { fieldFloors: changeFieldFloors } : {}), ...(relationsChanged ? { relationsBefore, relationsAfter: nextRelations } : {}), statusBefore: card.status, statusAfter: card.status, kept, metaBefore, ...(compacted.length ? { compacted } : {}) });
    });
    // Confirmed merges (e.g. an early disguise card revealed to be a named character): reversible via mergedFrom.
    for (const raw of Array.isArray(parsed?.merge) ? parsed.merge : []) {
        const intoName = text(raw?.into, 200), fromName = text(raw?.from, 200);
        if (!intoName || !fromName) continue;
        const keep = findCard(facts.cards, intoName);
        const remove = keep ? findCard(facts.cards, fromName, keep.kind) : null;
        if (!keep || !remove || keep.id === remove.id || keep.kind === 'note' || remove.kind === 'note' || kindGroup[keep.kind] !== kindGroup[remove.kind]) {
            warnings.push('合并目标不明确或类型不匹配，已跳过');
            continue;
        }
        if (remove.updatedBy === 'user' || remove.statusBy === 'user' || remove.userFields?.length) {
            conflict({ cardId: keep.id, name: keep.name, kind: keep.kind, field: '身份', current: `${keep.name} / ${remove.name}`,
                says: `整理认为「${remove.name}」与「${keep.name}」是同一对象；因「${remove.name}」有你的修改，保留未并，可在卡片“⋯”里手动合并` });
            continue;
        }
        // #12: Never auto-merge two cards that already have an explicit relationship or distinct kinship/ordinal titles.
        if (cardsLookDistinctEntities(keep, remove, facts.cards)) {
            warnings.push(`「${remove.name}」与「${keep.name}」存在独立关系或称谓区分，未自动合并，已保留由你确认`);
            conflict({ cardId: keep.id, name: keep.name, kind: keep.kind, field: '身份', current: `${keep.name} / ${remove.name}`,
                says: `整理怀疑「${remove.name}」与「${keep.name}」为同一对象，但两者在剧情中已有独立关系或排行称谓，请由你确认是否手动合并` });
            continue;
        }
        const removedSnapshot = structuredClone(remove);
        const wasPinned = !!keep.pinned;
        let change = changes.find(item => item.cardId === keep.id);
        if (!change) {
            change = { cardId: keep.id, kind: keep.kind, name: keep.name, created: false, before: {}, after: {}, statusBefore: keep.status, statusAfter: keep.status, kept: [],
                metaBefore: {
                    updatedAt: keep.updatedAt, updatedBy: keep.updatedBy, sourceStage: keep.sourceStage,
                    aliases: [...keep.aliases], triggers: [...(keep.triggers || [])], triggersBy: keep.triggersBy || 'facts',
                    relations: (keep.relations || []).map(item => ({ ...item })),
                    causalFloors: [...(keep.causalFloors || [])],
                    pinned: wasPinned,
                    confidence: keep.confidence || '',
                    fieldConfidence: keep.fieldConfidence ? { ...keep.fieldConfidence } : null,
                    fieldEvidence: keep.fieldEvidence ? structuredClone(keep.fieldEvidence) : null,
                    asOf: { ...(keep.asOf || {}) }, statusBy: keep.statusBy, floors: [...(keep.floors || [])],
                } };
            changes.push(change);
        } else if (change.metaBefore) {
            if (!('floors' in change.metaBefore)) change.metaBefore.floors = [...(keep.floors || [])];
            if (!('causalFloors' in change.metaBefore)) change.metaBefore.causalFloors = [...(keep.causalFloors || [])];
            if (!('relations' in change.metaBefore)) change.metaBefore.relations = (keep.relations || []).map(item => ({ ...item }));
            if (!('pinned' in change.metaBefore)) change.metaBefore.pinned = wasPinned;
        }
        const note = noteFieldOf[keep.kind];
        const autoMergeOverflow = [];
        for (const key of factFields[keep.kind]) {
            mergeOneCardField(keep, remove, key, {
                isNote: key === note,
                now,
                entryId,
                onBeforeChange: (k, prevVal) => { if (!change.created && !(k in change.before)) change.before[k] = prevVal; },
                onAfterChange: (k, nextVal) => { change.after[k] = nextVal; },
                onArchiveSegment: item => autoMergeOverflow.push(item),
            });
        }
        if (autoMergeOverflow.length) {
            capturePreTxMilestones(keep);
            const overflowCbs = makeMilestoneTxCallbacks(change);
            for (const { field: ovField, seg: ovSeg } of autoMergeOverflow) {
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
                    entryId,
                };
                ovRec.importance = inferMilestoneImportance(ovRec, keep.kind);
                appendCardMilestone(keep, ovRec, overflowCbs);
            }
        }
        keep.aliases = [...new Set([...keep.aliases, remove.name, ...remove.aliases])].filter(alias => normalizeName(alias) !== normalizeName(keep.name));
        keep.triggers = normalizeTriggers([...(keep.triggers || []), ...(remove.triggers || [])], keep.name, keep.aliases);
        const mergedRelations = mergeRelations(keep.relations || [], remove.relations || [], keep.name, keep.aliases);
        if (mergedRelations.length) keep.relations = mergedRelations;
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
                mergedTl.push({ ...structuredClone(item), mergedByEntryId: entryId });
            }
            keep.timeline = mergedTl.sort((a, b) => (a.floor ?? -1) - (b.floor ?? -1)).slice(-24);
        }
        capturePreTxMilestones(keep);
        const mergeMilestoneCallbacks = makeMilestoneTxCallbacks(change);
        for (const item of allCardMilestones(remove)) {
            appendCardMilestone(keep, { ...structuredClone(item), mergedByEntryId: entryId }, mergeMilestoneCallbacks);
        }
        const reboundConflicts = [];
        for (const item of facts.conflicts || []) {
            if (item && item.cardId === remove.id) {
                reboundConflicts.push({ id: item.id, prevCardId: item.cardId, prevName: item.name });
                item.cardId = keep.id;
                item.name = keep.name;
            }
        }
        if (reboundConflicts.length) change.reboundConflicts = [...(change.reboundConflicts || []), ...reboundConflicts];
        keep.pinned = keep.pinned || remove.pinned;
        if (!wasPinned && keep.pinned) change.mergedPinnedAdded = true;
        keep.updatedAt = now;
        facts.cards = facts.cards.filter(card => card.id !== remove.id);
        change.mergedFrom = [...(change.mergedFrom || []), removedSnapshot];
        touched.add(keep.id);
    }
    // Status changes: an end or a return the result names, from material not older than the current status, and not
    // over a status the user set (that becomes a conflict for the user).
    const setStatus = (card, status, label) => {
        const since = older(card, '__status');
        if (since != null) { warnings.push(`「${card.name}」${label}的材料（第 ${floorTo} 楼）早于它现在的状态（第 ${since} 楼起），没有改`); return; }
        if (card.statusBy === 'user') {
            conflict({ cardId: card.id, name: card.name, kind: card.kind, field: status === 'active' ? '恢复' : '结束', current: card.status === 'retired' ? '已结束（你设的）' : '在场（你设的）',
                says: `第 ${floorTo ?? '?'} 楼的材料说「${card.name}」${label}` });
            return;
        }
        let change = changes.find(item => item.cardId === card.id);
        if (!change) {
            change = { cardId: card.id, kind: card.kind, name: card.name, created: false, before: {}, after: {}, statusBefore: card.status, statusAfter: card.status, kept: [],
                metaBefore: { updatedAt: card.updatedAt, updatedBy: card.updatedBy, sourceStage: card.sourceStage, aliases: [...card.aliases], asOf: { ...(card.asOf || {}) }, statusBy: card.statusBy } };
            changes.push(change);
            card.updatedAt = now;
        }
        card.status = status;
        card.statusBy = 'facts';
        markState(card, ['__status']);
        change.statusAfter = status;
        touched.add(card.id);
    };
    // The same result may give a card its last state and end it (a death with where it happened).
    for (const name of Array.isArray(parsed?.retired) ? parsed.retired : []) {
        const card = findCard(facts.cards, text(name, 200));
        if (!card || card.kind === 'note') { warnings.push('找不到可更新状态的事实卡，已跳过'); continue; }
        if (card.status === 'retired') continue;
        setStatus(card, 'retired', '结束');
    }
    for (const name of Array.isArray(parsed?.revived) ? parsed.revived : []) {
        const card = findCard(facts.cards, text(name, 200));
        if (!card || card.kind === 'note') { warnings.push('找不到可更新状态的事实卡，已跳过'); continue; }
        if (card.status !== 'retired') continue;
        setStatus(card, 'active', '恢复');
    }
    // Deep consolidation conflict adjudication: settles previously open conflicts ONLY when verified against
    // raw-text evidence supplied to this consolidation pass. Identity/status conflicts, user-locked fields,
    // and un-evidenced or ungrounded verdicts are rejected and left open for the user.
    const resolvedConflicts = [];
    for (const raw of Array.isArray(parsed?.resolveConflicts) ? parsed.resolveConflicts : []) {
        const verdict = raw?.verdict === 'accept' || raw?.verdict === 'dismiss' ? raw.verdict : '';
        if (!verdict) continue;
        const targetId = text(raw?.id, 120);
        const targetName = text(raw?.name, 200);
        const targetField = text(raw?.field, 50);
        const reason = text(raw?.reason, 200);
        const openItem = (facts.conflicts || []).find(item => {
            if (item.status !== 'open') return false;
            if (targetId && item.id === targetId) return true;
            if (!targetName) return false;
            const cCard = facts.cards.find(c => c.id === item.cardId);
            const nameMatch = normalizeName(item.name) === normalizeName(targetName) || (cCard && cardMatchesName(cCard, targetName));
            if (!nameMatch) return false;
            return !targetField || item.field === targetField;
        });
        if (!openItem) { warnings.push('找不到待裁决的冲突，已跳过'); continue; }
        const card = facts.cards.find(item => item.id === openItem.cardId) || findCard(facts.cards, openItem.name);
        // #06: Manual-adjudication guards apply equally to BOTH accept and dismiss verdicts.
        if (openItem.field === '身份' || openItem.field === '恢复' || openItem.field === '结束') {
            warnings.push(`冲突「${openItem.name}·${openItem.field}」需由你亲自裁决，已保留待处理`);
            continue;
        }
        if (!card || !factFields[card.kind].includes(openItem.field)) continue;
        if (!overrideUser && card.userFields?.includes(openItem.field)) {
            warnings.push(`「${card.name}」的${openItem.field}由你手动锁定，冲突保留由你裁决`);
            continue;
        }
        const nextVal = verdict === 'accept' ? (text(raw?.value) || text(openItem.says)) : '';
        if (verdict === 'accept' && !nextVal) continue;
        const verification = verifyConflictResolution({
            openItem,
            card,
            verdict,
            nextVal,
            reason,
            evidenceList: verifiedEvidenceList,
            allCards: facts.cards,
        });
        if (!verification.ok) {
            warnings.push(verification.message);
            continue;
        }
        if (verdict === 'accept') {
            const evAnchor = Number.isInteger(verification.verifiedFloor) ? verification.verifiedFloor : (openItem.floorTo ?? floorTo);
            // #04: Prevent deep auto-adjudication from rolling a current-state field back to an earlier verified floor.
            if (transitionFields(card.kind).includes(openItem.field)) {
                const since = stateFloor(facts, card, openItem.field);
                if (Number.isInteger(evAnchor) && since != null && evAnchor < since) {
                    warnings.push(`冲突「${openItem.name}·${openItem.field}」核实到的证据来自第 ${evAnchor} 楼，早于现状（第 ${since} 楼起），已保留现状${nextVal && (card.fields[openItem.field] || '') !== nextVal ? '并将旧状态记进经过' : ''}`);
                    if (nextVal && (card.fields[openItem.field] || '') !== nextVal) {
                        const verifiedEvPast = verification.verifiedEvidence || null;
                        const liveFpPast = (!verifiedEvPast?.textHash && Number.isInteger(evAnchor) && typeof fingerprintForFloor === 'function')
                            ? fingerprintForFloor(evAnchor)
                            : null;
                        recordTransition(card, {
                            field: openItem.field, from: nextVal, to: card.fields[openItem.field] || '',
                            floor: evAnchor, at: now, entryId, past: true,
                            fromConfidence: 'fact',
                            fromEvidence: {
                                floor: evAnchor,
                                ...((verifiedEvPast?.textHash || liveFpPast?.textHash) ? { textHash: verifiedEvPast?.textHash || liveFpPast.textHash } : {}),
                                ...((verifiedEvPast?.swipeKey || liveFpPast?.swipeKey) ? { swipeKey: verifiedEvPast?.swipeKey || liveFpPast.swipeKey } : {}),
                            },
                        });
                        pastIds.add(card.id);
                    }
                    continue;
                }
            }
            let change = changes.find(item => item.cardId === card.id);
            if (!change) {
                change = {
                    cardId: card.id, kind: card.kind, name: card.name, created: false, before: {}, after: {},
                    statusBefore: card.status, statusAfter: card.status, kept: [],
                    metaBefore: {
                        updatedAt: card.updatedAt, updatedBy: card.updatedBy, sourceStage: card.sourceStage,
                        aliases: [...card.aliases], triggers: [...(card.triggers || [])], triggersBy: card.triggersBy || 'facts',
                        ...(card.relations?.length ? { relations: card.relations.map(item => ({ ...item })) } : {}),
                        ...(card.causalFloors ? { causalFloors: [...card.causalFloors] } : {}),
                        confidence: card.confidence || '',
                        fieldConfidence: card.fieldConfidence ? { ...card.fieldConfidence } : null,
                        fieldEvidence: card.fieldEvidence ? structuredClone(card.fieldEvidence) : null,
                        userFields: [...(card.userFields || [])],
                        asOf: { ...(card.asOf || {}) }, statusBy: card.statusBy,
                    },
                };
                changes.push(change);
            }
            const prevVal = card.fields[openItem.field] || '';
            if (prevVal !== nextVal) {
                if (!change.created && !(openItem.field in change.before)) change.before[openItem.field] = prevVal;
                card.fields[openItem.field] = nextVal;
                change.after[openItem.field] = nextVal;
                if (Number.isInteger(evAnchor)) {
                    change.fieldFloors = { ...(change.fieldFloors || {}), [openItem.field]: evAnchor };
                }
                if (transitionFields(card.kind).includes(openItem.field)) {
                    if (Number.isInteger(evAnchor)) {
                        card.asOf = { ...(card.asOf || {}), [openItem.field]: evAnchor };
                    } else {
                        markState(card, [openItem.field]);
                    }
                }
            }
            card.fieldConfidence = { ...(card.fieldConfidence || {}), [openItem.field]: 'fact' };
            const verifiedEv = verification.verifiedEvidence || null;
            const excerpt = text(verification.matchedClause || '', 64);
            const liveFp = (!verifiedEv?.textHash && Number.isInteger(evAnchor) && typeof fingerprintForFloor === 'function')
                ? fingerprintForFloor(evAnchor)
                : null;
            const provExtras = {
                ...((verifiedEv?.textHash || liveFp?.textHash) ? { textHash: verifiedEv?.textHash || liveFp.textHash } : {}),
                ...((verifiedEv?.swipeKey || liveFp?.swipeKey) ? { swipeKey: verifiedEv?.swipeKey || liveFp.swipeKey } : {}),
            };
            const displayQuote = excerpt || reason || (Number.isInteger(verification.verifiedFloor) ? `第${verification.verifiedFloor}楼原文核实` : '');
            if (displayQuote) {
                const ev = normalizeEvidenceEntry({
                    quote: displayQuote,
                    ...(excerpt ? { excerpt } : {}),
                    ...(reason && reason !== displayQuote ? { note: reason } : {}),
                    floor: evAnchor,
                    ...provExtras,
                }, evAnchor);
                if (ev) {
                    if (Number.isInteger(verification.verifiedFloor)) ev.floor = verification.verifiedFloor;
                    card.fieldEvidence = { ...(card.fieldEvidence || {}), [openItem.field]: ev };
                }
            }
            // Evidence-verified deep adjudication always seals an immutable milestone so future passes cannot wash it away.
            if (prevVal !== nextVal) {
                capturePreTxMilestones(card);
                const deepMs = {
                    field: openItem.field,
                    text: prevVal ? `${openItem.field}：${prevVal} → ${nextVal}` : `${openItem.field}：${nextVal}`,
                    from: prevVal,
                    to: nextVal,
                    floor: Number.isInteger(verification.verifiedFloor) ? verification.verifiedFloor : evAnchor,
                    excerpt: excerpt || displayQuote,
                    excerptSource: excerpt ? 'prose' : 'model',
                    ...(provExtras.textHash ? { textHash: provExtras.textHash } : {}),
                    ...(provExtras.swipeKey ? { swipeKey: provExtras.swipeKey } : {}),
                    confidence: 'fact',
                    verified: true,
                    immutable: true,
                    archivedAt: now,
                    entryId,
                };
                deepMs.importance = inferMilestoneImportance(deepMs, card.kind);
                appendCardMilestone(card, deepMs, makeMilestoneTxCallbacks(change));
            }
            card.updatedAt = now;
            touched.add(card.id);
        }
        resolvedConflicts.push({
            id: openItem.id, cardId: openItem.cardId, name: openItem.name, field: openItem.field,
            verdict, reason, verifiedFloor: verification.verifiedFloor ?? null,
            prevStatus: openItem.status, prevResolvedAt: openItem.resolvedAt ?? null,
            prevResolvedBy: openItem.resolvedBy ?? null, prevReason: openItem.resolutionReason ?? '',
        });
        openItem.status = verdict === 'accept' ? 'accepted' : 'dismissed';
        openItem.resolvedAt = now;
        openItem.resolvedBy = 'deep';
        if (reason) openItem.resolutionReason = reason;
    }
    for (const raw of Array.isArray(parsed?.conflicts) ? parsed.conflicts : []) {
        const name = text(raw?.name, 200), field = text(raw?.field, 50), says = text(raw?.says, 1000);
        if (!name || !says) continue;
        const card = findCard(facts.cards, name);
        if (!card) { warnings.push(`冲突里的「${name}」没有对应的卡片，已跳过`); continue; }
        const key = factFields[card.kind].includes(field) ? field : noteFieldOf[card.kind];
        conflict({ cardId: card.id, name: card.name, kind: card.kind, field: key, current: card.fields[key] || '', says });
    }
    const { reflectionBefore, reflectionChanged, reflectionAsOfChanged } = applyReflectionUpdates({
        facts,
        parsed,
        trigger,
        overrideUser,
        from,
        floorTo,
        sources,
        batchCardEvidenceFloors,
        verifiedEvidenceList,
        fingerprintForFloor,
        inBatchFloorRange,
        now,
        warnings,
    });
    if (stageHash && !facts.doneStages.includes(stageHash)) facts.doneStages.push(stageHash);
    const sweptStages = (Array.isArray(deepStages) ? deepStages : []).filter(hash => typeof hash === 'string' && hash);
    if (sweptStages.length) {
        facts.deepDoneStages = [...new Set([...(Array.isArray(facts.deepDoneStages) ? facts.deepDoneStages : []), ...sweptStages])];
        if (facts.deepStageCursor && !deepChunkProgress?.hash) {
            for (const hash of sweptStages) delete facts.deepStageCursor[hash];
            if (!Object.keys(facts.deepStageCursor).length) delete facts.deepStageCursor;
        }
    }
    let deepChunkCursor = null;
    if (deepChunkProgress && typeof deepChunkProgress.hash === 'string' && deepChunkProgress.hash) {
        const hash = deepChunkProgress.hash;
        const prev = facts.deepStageCursor?.[hash] ? { ...facts.deepStageCursor[hash] } : null;
        let next = null;
        if (deepChunkProgress.done) {
            if (facts.deepStageCursor && hash in facts.deepStageCursor) {
                delete facts.deepStageCursor[hash];
                if (!Object.keys(facts.deepStageCursor).length) delete facts.deepStageCursor;
            }
        } else if (Number.isInteger(deepChunkProgress.nextReadChars) && deepChunkProgress.nextReadChars > 0) {
            next = {
                revision: String(deepChunkProgress.revision || ''),
                readChars: deepChunkProgress.nextReadChars,
                ...(Number.isInteger(deepChunkProgress.totalChars) && deepChunkProgress.totalChars > 0 ? { totalChars: deepChunkProgress.totalChars } : {}),
            };
            facts.deepStageCursor = { ...(facts.deepStageCursor || {}), [hash]: next };
        }
        deepChunkCursor = { hash, prev, next };
    }
    if (!deep && Number.isInteger(floorTo) && floorTo > floorBefore) facts.lastIntegratedFloor = floorTo;
    const read = (Array.isArray(sources) ? sources : []).filter(source => source && typeof source.hash === 'string' && source.hash)
        .map(source => ({ hash: source.hash, revision: String(source.revision ?? ''), floorEnd: Number.isInteger(source.floorEnd) ? source.floorEnd : null }));
    if (read.length) {
        facts.integrated ||= {};
        for (const source of read) facts.integrated[source.hash] = source.revision;
    }
    facts.lastRunAt = now;
    if (!changes.length && !reflectionChanged && !reflectionAsOfChanged && !read.length && !stageHash && !sweptStages.length && !deepChunkCursor && !conflictIds.length && !resolvedConflicts.length && !pastIds.size) {
        if (!warnings.length) return null;
        return {
            id: entryId, at: now, trigger, stageHash, taskId, changes: [],
            floorBefore, floorFrom: from, floorTo: Number.isInteger(floorTo) ? floorTo : null,
            sources: [], conflicts: [], reflectionBefore, reflectionAfter: null, warnings, undone: false, noOp: true,
        };
    }
    facts.revision += 1;
    for (const change of changes) {
        const card = facts.cards.find(item => item.id === change.cardId);
        if (!card) continue;
        let floors = [];
        try { floors = floorList(mentionFloors?.(card) || []); } catch { floors = []; }
        if (!floors.length && card.kind === 'thread' && batchSourceTexts instanceof Map && batchSourceTexts.size) {
            const cParts = String(card.fields?.['参与者'] || '').split(/[与和跟同、,，/&+；;\s]+/).map(s => s.trim()).filter(s => s.length >= 2);
            const cBody = [card.fields?.['内容'], card.fields?.['期限'], ...(card.timeline || []).flatMap(t => [t.from, t.to])].filter(Boolean).join(' ');
            const cCues = [...new Set([
                ...(cBody.match(/(?:周|星期|礼拜)[一二三四五六日天]/g) || []),
                ...[...cBody.matchAll(/(?:在|于|到|去)([\u4e00-\u9fa5]{2,5}?)(?:碰头|见面|会面|喝茶|相见|相约|见)/g)].map(m => m[1]),
            ].filter(s => s && s.length >= 2))];
            const matchedBatchFloors = [];
            for (const [bFl, bTxt] of batchSourceTexts.entries()) {
                if (!Number.isInteger(bFl) || !bTxt) continue;
                const partHits = cParts.filter(p => bTxt.includes(p)).length;
                const cueHits = cCues.filter(c => bTxt.includes(c)).length;
                if ((cParts.length >= 2 && partHits >= 2) || (cueHits >= 1 && (partHits >= 1 || /(?:约|碰头|会面|见面|取消|改)/.test(bTxt)))) {
                    matchedBatchFloors.push(bFl);
                }
            }
            if (matchedBatchFloors.length) floors = floorList(matchedBatchFloors);
        }
        if (!floors.length && singleFloorBatch && Number.isInteger(floorTo) && floorTo >= 0 && (change.created || Object.keys(change.after || {}).length > 0)) {
            floors = [floorTo];
        }
        if (floors.length) {
            // What this 整理 added (and what the cap pushed out), so an undo takes exactly that back.
            const before = card.floors || [];
            card.floors = floorList([...before, ...floors]);
            const added = card.floors.filter(floor => !before.includes(floor)), dropped = before.filter(floor => !card.floors.includes(floor));
            if (added.length) change.floorsAdded = added;
            if (dropped.length) change.floorsDropped = dropped;
        }
        recordChangeTransitions(card, change, { floor: Number.isInteger(floorTo) ? floorTo : null, at: now, entryId, floors });
        capturePreTxMilestones(card);
        archiveChangeMilestones(card, change, {
            floor: Number.isInteger(floorTo) ? floorTo : null,
            at: now,
            entryId,
            trigger,
            fingerprintForFloor,
            verifiedEvidenceList,
            allCards: facts.cards,
            ...makeMilestoneTxCallbacks(change),
        });
        finalizeMilestoneTxDiff(card, change);
        // The undo record keeps only what this change moved (aliases, state floors, who set the status, stage).
        const meta = change.metaBefore;
        if (meta) for (const key of ['aliases', 'triggers', 'triggersBy', 'relations', 'causalFloors', 'pinned', 'confidence', 'fieldConfidence', 'fieldEvidence', 'userFields', 'asOf', 'statusBy', 'sourceStage', 'floors']) if (JSON.stringify((meta[key] === '' ? null : meta[key]) ?? null) === JSON.stringify((card[key] === '' ? null : card[key]) ?? null)) delete meta[key];
    }
    const entry = { id: entryId, at: now, trigger, stageHash, ...(sweptStages.length ? { deepStages: sweptStages } : {}), ...(deepChunkCursor ? { deepChunkCursor } : {}), taskId, changes,
        floorBefore, floorFrom: from, floorTo: Number.isInteger(floorTo) ? floorTo : null, sources: read, conflicts: conflictIds,
        ...(resolvedConflicts.length ? { resolvedConflicts } : {}),
        reflectionBefore, reflectionAfter: reflectionChanged ? structuredClone(facts.reflection) : null,
        ...(reflectionAsOfChanged ? { reflectionAsOfChanged: true } : {}),
        warnings, undone: false };
    facts.history.push(entry);
    facts.history = facts.history.slice(-60);
    return entry;
}

// Puts the cards back the way they were before one entry (the latest by default). Cards created by it are removed.
// Only the fields that entry changed go back, and a field the user edited since keeps the user's value; the
// summaries it read are pending again.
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
            // Keep cards edited by the user after auto-creation; revert only untouched auto-generated fields/metadata.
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
            // Restore fieldEvidence and fieldConfidence for non-user-locked fields that were reverted above.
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
    // Restore any pre-existing milestones mutated in-place, evicted, demoted, or cold-archive evicted by this entry.
    // Never resurrect records created by this same entry (entryId / mergedByEntryId === entry.id).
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

// The user settles a conflict: `accept` writes what the material said into the field (protected like an edit);
// `dismiss` keeps the card. An identity conflict (field 身份) has nothing to write and is only closed.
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
        // What the user accepted is a change in the story, not a correction: it counts as a transition.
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

// A user edit of one card: fields are the new values.
// By default (legacy callers / conflict resolution), changed fields are locked in userFields;
// callers passing lockChangedFields: false or explicit fieldLocks control lock state directly.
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
        // User manually overwrote this field: never keep stale or mismatched prior auto-evidence / segments bound to it
        // unless the caller explicitly supplied fresh fieldEvidence for this field in the same edit call.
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

// Shared field-evidence merger used by both auto-merge (applyFactsUpdate) and manual merge (mergeCards)
// so provenance, corroborating sources, stale-replacement, and coherent segment budgets behave identically.
function extractEvidenceSourceRefs(evObj) {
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

function buildSegmentsFromField(val, evObj, confVal, lockedFlag) {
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

function mergeOneCardField(keep, remove, key, { isNote = false, now = '', entryId = null, onBeforeChange = null, onAfterChange = null, onArchiveSegment = null } = {}) {
    const keepLocked = Array.isArray(keep.userFields) && keep.userFields.includes(key);
    const remLocked = Array.isArray(remove.userFields) && remove.userFields.includes(key);
    const keepRaw = String(keep.fields?.[key] || '').trim();
    const remRaw = String(remove.fields?.[key] || '').trim();
    if (!remRaw) return;
    const keepEff = effectiveFieldValue(keep, key);
    const remEff = effectiveFieldValue(remove, key);

    // 1. Empty or stale (non-user-locked) keep field adopts remove's valid value + provenance.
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

    // 2. Identical fact on both cards: union corroborating provenance sources & user-lock protection.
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

    // 3. Note field (`备注`): append non-duplicate remove note with per-segment provenance & coherent budget eviction.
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

// Two cards were one thing: the kept card gains the other's names, empty/stale fields, provenance, user field protection,
// timeline, and pending conflicts; the other is removed.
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

export function describeCard(card, { separator = '；', includeEmpty = false } = {}) {
    return (factFields[card?.kind] || [])
        .map(key => [key, effectiveFieldValue(card, key)])
        .filter(([, val]) => includeEmpty || val)
        .map(([key, val]) => `${key} ${val}`)
        .join(separator);
}

export function countCardsByKind(cards) {
    const counts = Object.fromEntries(factKinds.map(kind => [kind, 0]));
    for (const card of cards) if (card.status === 'active') counts[card.kind] += 1;
    return counts;
}

export function resolvePlaceHierarchy(card, allCards = []) {
    return resolvePlaceHierarchyWith(card, allCards, { cardMatchesName, effectiveFieldValue });
}

export function buildPlaceTree(cards = []) {
    return buildPlaceTreeWith(cards, { cardMatchesName, effectiveFieldValue });
}

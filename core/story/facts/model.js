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
import { normalizeCard, normalizeFacts, pruneIntegrated } from './normalize.js';
import {
    undoFactsUpdate,
    resolveConflict,
    editCard,
    createCard,
    extractEvidenceSourceRefs,
    buildSegmentsFromField,
    mergeOneCardField,
    mergeCards,
    removeCard,
} from './card-ops.js';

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
    normalizeCard,
    normalizeFacts,
    pruneIntegrated,
    undoFactsUpdate,
    resolveConflict,
    editCard,
    createCard,
    mergeCards,
    removeCard,
};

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
        if (facts.settings?.autoPreferNewer === true && key !== '身份' && !card.userFields.includes(key)) {
            const prevVal = card.fields[key] || '';
            if (prevVal !== says) {
                if (prevVal) {
                    recordTransition(card, { field: key, from: prevVal, to: says, floor: floorTo, at: now, entryId });
                }
                card.fields[key] = says;
                card.updatedAt = now;
                if (Number.isInteger(floorTo)) {
                    card.asOf ||= {};
                    card.asOf[key] = floorTo;
                }
                touched.add(card.id);
                const existingChange = changes.find(item => item.cardId === card.id);
                if (existingChange) {
                    if (!existingChange.created && !(key in (existingChange.before || {}))) {
                        existingChange.before ||= {};
                        existingChange.before[key] = prevVal;
                    }
                    existingChange.after ||= {};
                    existingChange.after[key] = says;
                } else {
                    changes.push({
                        cardId: card.id, kind: card.kind, name: card.name, created: false,
                        before: { [key]: prevVal }, after: { [key]: says },
                        statusBefore: card.status, statusAfter: card.status, kept: [],
                    });
                }
                warnings.push(`已按新剧情自动更新「${card.name}」的${key}`);
            }
            continue;
        }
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

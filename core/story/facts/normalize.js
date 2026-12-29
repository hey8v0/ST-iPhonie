// Pure fact-card & facts-store normalization and pruning extracted from core/story/facts/model.js.
import { getHash } from '../shared/text.js';
import {
    factKinds,
    factFields,
    createDefaultFacts,
    text,
    normalizeName,
    normalizeFactSettings,
    normalizeTriggers,
    normalizeRelations,
    normalizeConfidence,
    normalizeFieldConfidence,
    REFLECTION_FIELD_KEYS,
    cardFloorCap,
    floorList,
} from './schema.js';
import {
    segmentsMatchFieldText,
    isSegmentStale,
    normalizeFieldEvidence,
    normalizeReflectionSourceList,
    normalizeReflectionEvidence,
    normalizeTimelineEvidence,
} from './evidence-read.js';
import {
    milestoneCap,
    milestoneArchiveCap,
    partitionMilestones,
    timelineCap,
} from './milestones.js';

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
        triggers: kind === 'note' ? [] : normalizeTriggers(value.triggers, name, aliases),
        triggersBy: value.triggersBy === 'user' ? 'user' : 'facts',
        fields,
        status: value.status === 'retired' ? 'retired' : 'active',
        statusBy: value.statusBy === 'user' ? 'user' : 'facts',
        pinned: !!value.pinned,
        userFields,
        ...(Object.keys(userFieldFloors).length ? { userFieldFloors } : {}),
        updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : null,
        updatedBy: ['user', 'import', 'facts'].includes(value.updatedBy) ? value.updatedBy : 'facts',
        sourceStage: typeof value.sourceStage === 'string' ? value.sourceStage : null,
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
        floors: floorList(value.floors, cardFloorCap),
        ...(Array.isArray(value.causalFloors || value.causes) && floorList(value.causalFloors || value.causes, 16).length
            ? { causalFloors: floorList(value.causalFloors || value.causes, 16) }
            : {}),
        ...(kind !== 'note' && normalizeRelations(value.relations, name, aliases).length
            ? { relations: normalizeRelations(value.relations, name, aliases) }
            : {}),
        ...(cardConfidence ? { confidence: cardConfidence } : {}),
        ...(Object.keys(fieldConfidence).length ? { fieldConfidence } : {}),
        ...(Object.keys(fieldEvidence).length ? { fieldEvidence } : {}),
        ...(milestones.length ? { milestones } : {}),
        ...(milestoneArchive.length ? { milestoneArchive } : {}),
        ...(value.carriedOver ? { carriedOver: true } : {}),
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
        lastIntegratedFloor: Number.isInteger(source.lastIntegratedFloor) ? source.lastIntegratedFloor : -1,
        integrated: source.integrated && typeof source.integrated === 'object'
            ? Object.fromEntries(Object.entries(source.integrated).filter(([hash, revision]) => hash && typeof revision === 'string'))
            : null,
        lastActivityAt: typeof source.lastActivityAt === 'string' ? source.lastActivityAt : null,
        conflicts: (Array.isArray(source.conflicts) ? source.conflicts : []).filter(item => item && typeof item === 'object' && typeof item.id === 'string')
            .map(item => ({ ...item, status: ['open', 'accepted', 'dismissed'].includes(item.status) ? item.status : 'open' })).slice(-40),
        timelineVersion: source.timelineVersion === 1 ? 1 : 0,
    };
}

export function pruneIntegrated(facts, knownHashes) {
    if (!facts.integrated) return 0;
    const known = knownHashes instanceof Set ? knownHashes : new Set(knownHashes);
    let dropped = 0;
    for (const hash of Object.keys(facts.integrated)) if (!known.has(hash)) { delete facts.integrated[hash]; dropped += 1; }
    return dropped;
}

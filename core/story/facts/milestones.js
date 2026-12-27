// Milestone importance, normalization, deduplication, hot/archive partitioning, archival,
// and card timeline transition recording/seeding.
import { getHash } from '../shared/text.js';
import {
    factFields,
    text,
    clip,
    normalizeName,
    normalizeConfidence,
    floorList,
    extractFloorRefs,
    currentStateFields,
    MAX_ACTIVE_FIELD_SEGMENTS,
    CONFIDENCE_RANK,
    IMMUTABLE_TRANSITION_FIELDS,
    KEY_TRANSITION_FIELD_SET,
    cardMilestonesCache,
} from './schema.js';
import {
    normalizeSwipeVariantKey,
    sameSwipeVariant,
    segmentsMatchFieldText,
    isSourceListStale,
    isSegmentStale,
    normalizeFieldEvidenceSegment,
    normalizeReflectionSourceList,
    normalizeTimelineEvidence,
    effectiveFieldValue,
    effectiveMilestoneText,
    effectiveThreadStatus,
    isThreadStatusSettled,
    latestFloor,
} from './evidence-read.js';
import {
    NEGATION_EVIDENCE_RE,
    UNCERTAIN_EVIDENCE_RE,
    verifyMilestoneGrounding,
} from './conflict-grounding.js';

export const milestoneCap = 24;
export const milestoneArchiveCap = 200;
const HIGH_IMPORTANCE_ARCHIVE_THRESHOLD = 80;
const milestoneTextChars = 160;

const NON_NEGATING_DISCOURSE_RE = /(?:不仅|不止|不但|不过|不久|不料|不禁|不由|不得不|无论|不管|非常|非凡|无意间|无疑)/g;
const MILESTONE_NEGATION_RE = /(?:不原谅|不接受|不再|不会|不能|不想|不愿|不信|不爱|不去|不在|不留|不给|不认|不敢|拒绝|否定|反悔|反对|尚未|未曾|未能|无法|无意|没原谅|没接受|没去|没在|没给|没拿|没搬|\b(?:not|never|no\s+longer|refuse|refused|deny|denied|reject|rejected)\b)/i;
const IMPORTANCE_LIFE_IDENTITY_RE = /(?:出生|诞下|降生|身死|死亡|殉职|牺牲|阵亡|复活|重生|死而复生|真实身份|身世揭晓|揭开身份|真身|血脉|救回)/;
const IMPORTANCE_RELATION_TURN_RE = /(?:相救|救命|婚约|成婚|结婚|告白|决裂|背叛|原谅|和好|解除误会|反目|生死之交|定情|相认)/;
const IMPORTANCE_VOW_SECRET_RE = /(?:誓约|立誓|承诺|约定|红绳|秘密|真相|水落石出|已了|兑现|破案)/;

export function inferMilestoneImportance(ms = {}, cardKind = '') {
    const explicit = Number(ms?.importance);
    if (Number.isFinite(explicit) && explicit >= 1 && explicit <= 100) {
        return Math.round(explicit);
    }
    const body = `${ms?.text || ''} ${ms?.excerpt || ''}`;
    let score = 50;
    if (IMPORTANCE_LIFE_IDENTITY_RE.test(body)) score = 100;
    else if (IMPORTANCE_RELATION_TURN_RE.test(body)) score = 95;
    else if (IMPORTANCE_VOW_SECRET_RE.test(body)) score = 90;
    else if (ms?.field === '持有者' || cardKind === 'item') score = (ms?.verified || ms?.immutable) ? 85 : 60;
    else if (ms?.field === '当前关系' || ms?.field === '基础关系') score = (ms?.verified || ms?.immutable) ? 85 : 65;
    else if (ms?.field === '状态') score = (ms?.verified || ms?.immutable) ? 85 : 55;
    else if (ms?.field === '经历') score = 65;
    else if (ms?.field === '心境') score = 40;
    if (ms?.verified || ms?.immutable) score = Math.max(score, 80);
    if (ms?.confidence === 'guess') score = Math.min(score, 35);
    else if (ms?.confidence === 'claim') score = Math.min(score, 55);
    return Math.max(10, Math.min(100, Math.round(score)));
}

function milestoneHasNegation(value) {
    const raw = String(value || '');
    if (!raw) return false;
    if (NEGATION_EVIDENCE_RE.test(raw) || MILESTONE_NEGATION_RE.test(raw)) return true;
    const stripped = raw.replace(NON_NEGATING_DISCOURSE_RE, '');
    return /[不没未无非否拒]/.test(stripped);
}

function milestoneNormalizedBody(value) {
    return normalizeName(String(value || '').replace(/第\s*\d+\s*楼/g, ''));
}

function milestoneTokens(value) {
    const clean = normalizeName(String(value || '').replace(/第\s*\d+\s*楼/g, '').replace(/[\s，。、；：！？（）()【】《》“”"'·—\-→]/g, ''));
    const set = new Set();
    if (!clean) return set;
    for (const word of clean.match(/[a-z0-9]{2,}/g) || []) set.add(word);
    const cjk = clean.replace(/[a-z0-9]/g, '');
    if (cjk.length === 1) set.add(cjk);
    for (let i = 0; i + 1 < cjk.length; i++) set.add(cjk.slice(i, i + 2));
    return set;
}

function milestonesLookNearDuplicate(a, b) {
    if (!a || !b || a.field !== b.field) return false;
    if ((a.floor ?? null) !== (b.floor ?? null)) return false;
    if ((a.sourceChatId || '') !== (b.sourceChatId || '')) return false;
    if ((a.sourceFloor ?? null) !== (b.sourceFloor ?? null)) return false;
    // Different provenance versions of the same floor must never collapse into one record.
    if (a.textHash && b.textHash && a.textHash !== b.textHash) return false;
    if (a.swipeKey && b.swipeKey && !sameSwipeVariant(a.swipeKey, b.swipeKey)) return false;
    // Structured transition endpoints must match exactly when present.
    if ((a.from || b.from) && normalizeName(a.from) !== normalizeName(b.from)) return false;
    if ((a.to || b.to) && normalizeName(a.to) !== normalizeName(b.to)) return false;
    // Opposite polarity (affirmative vs negated) or certainty (hearsay/conditional vs stated) must never merge.
    if (milestoneHasNegation(a.text) !== milestoneHasNegation(b.text)) return false;
    if (UNCERTAIN_EVIDENCE_RE.test(String(a.text || '')) !== UNCERTAIN_EVIDENCE_RE.test(String(b.text || ''))) return false;
    const na = normalizeName(a.text), nb = normalizeName(b.text);
    if (!na || !nb) return false;
    if (na === nb) return true;
    const nBodyA = milestoneNormalizedBody(a.text), nBodyB = milestoneNormalizedBody(b.text);
    if (nBodyA && nBodyA === nBodyB) return true;
    // Key-fact transitions and sealed immutable records require exact normalized text equivalence (no fuzzy Jaccard).
    if (a.immutable || b.immutable || KEY_TRANSITION_FIELD_SET.has(a.field)) return false;
    const ta = milestoneTokens(a.text), tb = milestoneTokens(b.text);
    if (ta.size < 3 || tb.size < 3) return false;
    let inter = 0;
    for (const tok of ta) if (tb.has(tok)) inter++;
    const union = ta.size + tb.size - inter;
    return union > 0 && (inter / union) >= 0.75;
}

function mergeMilestoneRecord(prev, incoming) {
    const prevRank = CONFIDENCE_RANK[prev.confidence || ''] || 0;
    const nextRank = CONFIDENCE_RANK[incoming.confidence || ''] || 0;
    const confidence = nextRank > prevRank ? incoming.confidence : (prev.confidence || incoming.confidence || '');
    const prevImp = Number.isFinite(Number(prev.importance)) ? Number(prev.importance) : 0;
    const nextImp = Number.isFinite(Number(incoming.importance)) ? Number(incoming.importance) : 0;
    const importance = Math.max(prevImp, nextImp);
    const preferIncomingExcerpt = incoming.excerpt && (
        !prev.excerpt
        || (incoming.excerptSource === 'prose' && prev.excerptSource !== 'prose')
    );
    const excerptSource = (prev.excerptSource === 'prose' || incoming.excerptSource === 'prose')
        ? 'prose'
        : (prev.excerptSource || incoming.excerptSource || '');
    return {
        ...prev,
        ...(incoming.immutable ? { immutable: true } : {}),
        ...(incoming.verified ? { verified: true } : {}),
        ...(confidence ? { confidence } : {}),
        ...(importance > 0 ? { importance } : {}),
        ...(preferIncomingExcerpt ? { excerpt: incoming.excerpt } : {}),
        ...(excerptSource ? { excerptSource } : {}),
        ...(!prev.sourceChatId && incoming.sourceChatId ? { sourceChatId: incoming.sourceChatId } : {}),
        ...(prev.sourceFloor == null && Number.isInteger(incoming.sourceFloor) ? { sourceFloor: incoming.sourceFloor } : {}),
        ...(!prev.storyTime && incoming.storyTime ? { storyTime: incoming.storyTime } : {}),
        ...(!prev.textHash && incoming.textHash ? { textHash: incoming.textHash } : {}),
        ...(!prev.swipeKey && incoming.swipeKey ? { swipeKey: incoming.swipeKey } : {}),
        ...(!prev.fromConfidence && incoming.fromConfidence ? { fromConfidence: incoming.fromConfidence } : {}),
        ...(!prev.fromEvidence && incoming.fromEvidence ? { fromEvidence: structuredClone(incoming.fromEvidence) } : {}),
        ...(incoming.fromUserLocked ? { fromUserLocked: true } : {}),
        ...(!prev.segments && incoming.segments ? { segments: structuredClone(incoming.segments) } : {}),
        ...(!prev.sources && incoming.sources ? { sources: structuredClone(incoming.sources) } : {}),
        ...(incoming.stale ? { stale: true } : (prev.stale && incoming.stale === false ? {} : (prev.stale ? { stale: true } : {}))),
    };
}

export function normalizeMilestone(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const field = text(raw.field, 40);
    const segments = Array.isArray(raw.segments)
        ? raw.segments.map(normalizeFieldEvidenceSegment).filter(Boolean).slice(0, MAX_ACTIVE_FIELD_SEGMENTS)
        : [];
    const sources = normalizeReflectionSourceList(raw.sources);
    const body = clip(text(raw.text, 240), milestoneTextChars) || (segments.length ? clip(segments.map(s => s.text).join('；'), milestoneTextChars) : '');
    if (!field || !body) return null;
    const floor = Number.isInteger(Number(raw.floor)) && raw.floor !== '' && raw.floor != null ? Number(raw.floor) : null;
    const sourceChatId = typeof raw.sourceChatId === 'string' && raw.sourceChatId.trim() ? raw.sourceChatId.trim().slice(0, 120) : '';
    const sourceFloor = Number.isInteger(Number(raw.sourceFloor)) && raw.sourceFloor !== '' && raw.sourceFloor != null && Number(raw.sourceFloor) >= 0
        ? Number(raw.sourceFloor)
        : null;
    const storyTime = typeof raw.storyTime === 'string' && raw.storyTime.trim() ? clip(text(raw.storyTime, 60), 48) : '';
    const from = raw.from ? clip(text(raw.from, 160), 80) : '';
    const to = raw.to ? clip(text(raw.to, 160), 80) : '';
    const fromConfidence = typeof raw.fromConfidence === 'string' ? normalizeConfidence(raw.fromConfidence) : '';
    const fromEvidence = normalizeTimelineEvidence(raw.fromEvidence);
    const fromUserLocked = raw.fromUserLocked === true;
    const excerpt = raw.excerpt ? clip(text(raw.excerpt, 160), 80) : '';
    const excerptSource = raw.excerptSource === 'prose' || raw.excerptSource === 'model' ? raw.excerptSource : '';
    const textHash = typeof raw.textHash === 'string' && raw.textHash.trim() ? raw.textHash.trim().slice(0, 32) : '';
    const swipeKey = typeof raw.swipeKey === 'string' && raw.swipeKey.trim()
        ? normalizeSwipeVariantKey(raw.swipeKey.trim()).slice(0, 32)
        : '';
    const confidence = typeof raw.confidence === 'string' ? normalizeConfidence(raw.confidence) : '';
    const rawImp = Number(raw.importance);
    const importance = Number.isFinite(rawImp) && rawImp >= 1 && rawImp <= 100 ? Math.round(rawImp) : null;
    const id = typeof raw.id === 'string' && raw.id.trim()
        ? raw.id.trim().slice(0, 48)
        : `ms-${getHash(`${field}|${sourceChatId}|${floor ?? sourceFloor ?? ''}|${normalizeName(body)}`)}`;
    const stale = segments.length
        ? segments.every(isSegmentStale)
        : (sources.length ? isSourceListStale(sources) : raw.stale === true);
    const normalized = {
        id,
        field,
        text: body,
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
        ...(fromConfidence ? { fromConfidence } : {}),
        ...(fromEvidence ? { fromEvidence } : {}),
        ...(fromUserLocked ? { fromUserLocked: true } : {}),
        floor,
        ...(sourceChatId ? { sourceChatId } : {}),
        ...(sourceFloor != null ? { sourceFloor } : {}),
        ...(storyTime ? { storyTime } : {}),
        ...(excerpt ? { excerpt } : {}),
        ...(excerptSource ? { excerptSource } : {}),
        ...(textHash ? { textHash } : {}),
        ...(swipeKey ? { swipeKey } : {}),
        ...(sources.length ? { sources } : {}),
        ...(segments.length ? { segments } : {}),
        ...(confidence ? { confidence } : {}),
        ...(importance != null ? { importance } : {}),
        ...(raw.verified ? { verified: true } : {}),
        ...(raw.immutable ? { immutable: true } : {}),
        ...(stale ? { stale: true } : {}),
        archivedAt: typeof raw.archivedAt === 'string' ? raw.archivedAt : null,
        entryId: typeof raw.entryId === 'string' ? raw.entryId : null,
        ...(typeof raw.mergedByEntryId === 'string' && raw.mergedByEntryId ? { mergedByEntryId: raw.mergedByEntryId } : {}),
    };
    if (segments.length) {
        const effBody = effectiveMilestoneText(normalized);
        if (effBody) normalized.text = effBody;
    } else if (fromEvidence?.stale && !fromUserLocked && KEY_TRANSITION_FIELD_SET.has(field)) {
        normalized.text = effectiveMilestoneText(normalized) || body;
    }
    return normalized;
}

function milestonesConflictOnProvenance(a, b) {
    if (!a || !b) return false;
    if ((a.sourceChatId || '') !== (b.sourceChatId || '')) return true;
    if ((a.sourceFloor ?? null) !== (b.sourceFloor ?? null)) return true;
    if (a.textHash && b.textHash && a.textHash !== b.textHash) return true;
    if (a.swipeKey && b.swipeKey && !sameSwipeVariant(a.swipeKey, b.swipeKey)) return true;
    return false;
}

function milestonesSameOrNearDuplicate(a, b) {
    if (!a || !b) return false;
    if (milestonesConflictOnProvenance(a, b)) return false;
    return a.id === b.id || milestonesLookNearDuplicate(a, b);
}

function dedupeMilestoneList(rawList) {
    const out = [];
    const byId = new Map();
    const byBucket = new Map();
    const indexPush = (map, key, idx) => {
        let arr = map.get(key);
        if (!arr) {
            arr = [];
            map.set(key, arr);
        }
        arr.push(idx);
    };
    for (const raw of Array.isArray(rawList) ? rawList : []) {
        const item = normalizeMilestone(raw);
        if (!item) continue;
        const bucketKey = `${item.field}|${item.sourceChatId || ''}|${item.floor ?? ''}|${item.sourceFloor ?? ''}`;
        const idCandidates = byId.get(item.id) || [];
        const bucketCandidates = byBucket.get(bucketKey) || [];
        let matchIdx = -1;
        for (const idx of idCandidates) {
            if (milestonesSameOrNearDuplicate(out[idx], item)) {
                matchIdx = idx;
                break;
            }
        }
        for (const idx of bucketCandidates) {
            if (matchIdx >= 0 && idx >= matchIdx) break;
            if (milestonesSameOrNearDuplicate(out[idx], item)) {
                matchIdx = idx;
                break;
            }
        }
        if (matchIdx < 0) {
            if (idCandidates.length) {
                const verSuffix = getHash(`${item.sourceChatId || ''}|${item.sourceFloor ?? ''}|${item.textHash || ''}|${normalizeSwipeVariantKey(item.swipeKey)}|${out.length}`).slice(0, 6);
                item.id = `${item.id.slice(0, 41)}-${verSuffix}`;
            }
            const nextIdx = out.length;
            out.push(item);
            indexPush(byId, item.id, nextIdx);
            indexPush(byBucket, bucketKey, nextIdx);
        } else {
            out[matchIdx] = mergeMilestoneRecord(out[matchIdx], item);
        }
    }
    return out.sort((a, b) => (a.floor ?? Infinity) - (b.floor ?? Infinity));
}

function pickLowestPriorityMilestoneIndex(list, cardKind = '') {
    let bestIdx = 0;
    let bestImp = inferMilestoneImportance(list[0], cardKind);
    let bestImm = list[0]?.immutable ? 1 : 0;
    let bestFloor = list[0]?.floor ?? Infinity;
    for (let i = 1; i < list.length; i++) {
        const cur = list[i];
        const imp = inferMilestoneImportance(cur, cardKind);
        const imm = cur?.immutable ? 1 : 0;
        const fl = cur?.floor ?? Infinity;
        if (imp < bestImp
            || (imp === bestImp && imm < bestImm)
            || (imp === bestImp && imm === bestImm && fl < bestFloor)) {
            bestIdx = i;
            bestImp = imp;
            bestImm = imm;
            bestFloor = fl;
        }
    }
    return bestIdx;
}

export function partitionMilestones(hotRaw, archiveRaw = [], hotCap = milestoneCap, archiveCap = milestoneArchiveCap, cardKind = '') {
    const hot = dedupeMilestoneList(hotRaw);
    const archive = dedupeMilestoneList(archiveRaw).filter(item => !hot.some(h => milestonesSameOrNearDuplicate(h, item)));
    const evicted = [];
    const demotedToArchive = [];
    while (hot.length > hotCap) {
        // Importance-aware hot window eviction: drop lowest-importance (non-immutable, oldest tie-break) records first.
        // High-importance (>= 80) or immutable records demote to cold archive while preserving their exact verified/immutable flags.
        const idx = pickLowestPriorityMilestoneIndex(hot, cardKind);
        const [candidate] = hot.splice(idx, 1);
        const importance = inferMilestoneImportance(candidate, cardKind);
        if (candidate.immutable || importance >= HIGH_IMPORTANCE_ARCHIVE_THRESHOLD) {
            archive.push(candidate);
            demotedToArchive.push(candidate);
        } else {
            evicted.push(candidate);
        }
    }
    const cleanArchive = dedupeMilestoneList(archive);
    const archiveEvicted = [];
    while (cleanArchive.length > archiveCap) {
        // Importance-protected eviction: drop lowest-importance (oldest tie-break) cold records first,
        // and record every evicted record so undoFactsUpdate() can restore it losslessly.
        const evictIdx = pickLowestPriorityMilestoneIndex(cleanArchive, cardKind);
        const [removed] = cleanArchive.splice(evictIdx, 1);
        archiveEvicted.push(removed);
    }
    return { milestones: hot, milestoneArchive: cleanArchive, evicted, demotedToArchive, archiveEvicted };
}

export function normalizeMilestones(rawList, cap = milestoneCap, cardKind = '') {
    if (!Array.isArray(rawList) || !rawList.length) return [];
    const list = dedupeMilestoneList(rawList);
    if (list.length <= cap) return list;
    while (list.length > cap) {
        const idx = pickLowestPriorityMilestoneIndex(list, cardKind);
        list.splice(idx, 1);
    }
    return list;
}

export function snapshotMilestoneRefs(list) {
    return list.map(m => ({
        ref: m,
        id: m?.id,
        text: m?.text,
        stale: !!m?.stale,
        fromStale: !!m?.fromEvidence?.stale,
        segMask: Array.isArray(m?.segments) ? m.segments.map(s => (isSegmentStale(s) ? '1' : '0')).join('') : '',
        fromSegMask: Array.isArray(m?.fromEvidence?.segments) ? m.fromEvidence.segments.map(s => (isSegmentStale(s) ? '1' : '0')).join('') : '',
        confidence: m?.confidence || '',
        verified: !!m?.verified,
        immutable: !!m?.immutable,
        importance: m?.importance ?? null,
        excerptSource: m?.excerptSource || '',
        sourceChatId: m?.sourceChatId || '',
        sourceFloor: m?.sourceFloor ?? null,
    }));
}

export function matchesMilestoneRefs(list, snap) {
    if (!Array.isArray(snap) || list.length !== snap.length) return false;
    for (let i = 0; i < list.length; i++) {
        const a = list[i];
        const b = snap[i];
        const aSegMask = Array.isArray(a?.segments) ? a.segments.map(s => (isSegmentStale(s) ? '1' : '0')).join('') : '';
        const aFromSegMask = Array.isArray(a?.fromEvidence?.segments) ? a.fromEvidence.segments.map(s => (isSegmentStale(s) ? '1' : '0')).join('') : '';
        if (a !== b.ref
            || a?.id !== b.id
            || a?.text !== b.text
            || !!a?.stale !== b.stale
            || !!a?.fromEvidence?.stale !== b.fromStale
            || aSegMask !== b.segMask
            || aFromSegMask !== b.fromSegMask
            || (a?.confidence || '') !== b.confidence
            || !!a?.verified !== b.verified
            || !!a?.immutable !== b.immutable
            || (a?.importance ?? null) !== b.importance
            || (a?.excerptSource || '') !== b.excerptSource
            || (a?.sourceChatId || '') !== b.sourceChatId
            || (a?.sourceFloor ?? null) !== b.sourceFloor) {
            return false;
        }
    }
    return true;
}

export function allCardMilestones(card) {
    if (!card || card.kind === 'note') return [];
    const archive = Array.isArray(card.milestoneArchive) ? card.milestoneArchive : [];
    const hot = Array.isArray(card.milestones) ? card.milestones : [];
    if (!archive.length) return hot;
    if (!hot.length) return archive;
    const cached = cardMilestonesCache.get(card);
    if (cached && matchesMilestoneRefs(hot, cached.hotSnap) && matchesMilestoneRefs(archive, cached.archSnap)) {
        return cached.merged;
    }
    const merged = dedupeMilestoneList([...archive, ...hot]);
    cardMilestonesCache.set(card, {
        hotSnap: snapshotMilestoneRefs(hot),
        archSnap: snapshotMilestoneRefs(archive),
        merged,
    });
    return merged;
}

export function appendCardMilestone(card, raw, { onEvict, onMutate } = {}) {
    if (!card || card.kind === 'note') return null;
    const item = normalizeMilestone(raw);
    if (!item) return null;
    const existingHot = Array.isArray(card.milestones) ? [...card.milestones] : [];
    const existingArchive = Array.isArray(card.milestoneArchive) ? [...card.milestoneArchive] : [];
    // If an identical/near-duplicate record is already in hot list, enrich it in place and record pre-merge state for undo.
    const hotMatch = existingHot.findIndex(prev => milestonesSameOrNearDuplicate(prev, item));
    if (hotMatch >= 0) {
        const before = structuredClone(existingHot[hotMatch]);
        const merged = mergeMilestoneRecord(existingHot[hotMatch], item);
        existingHot[hotMatch] = merged;
        card.milestones = existingHot;
        cardMilestonesCache.delete(card);
        if (typeof onMutate === 'function' && JSON.stringify(before) !== JSON.stringify(merged)) {
            onMutate({ bucket: 'hot', before, afterId: merged.id });
        }
        return merged;
    }
    // If an identical/near-duplicate record is already in cold archive, enrich it in place and record pre-merge state for undo.
    const archMatch = existingArchive.findIndex(prev => milestonesSameOrNearDuplicate(prev, item));
    if (archMatch >= 0) {
        const before = structuredClone(existingArchive[archMatch]);
        const merged = mergeMilestoneRecord(existingArchive[archMatch], item);
        existingArchive[archMatch] = merged;
        card.milestoneArchive = existingArchive;
        cardMilestonesCache.delete(card);
        if (typeof onMutate === 'function' && JSON.stringify(before) !== JSON.stringify(merged)) {
            onMutate({ bucket: 'archive', before, afterId: merged.id });
        }
        return merged;
    }
    if (existingHot.some(prev => prev.id === item.id) || existingArchive.some(prev => prev.id === item.id)) {
        const verSuffix = getHash(`${item.textHash || ''}|${item.swipeKey || ''}|${existingHot.length + existingArchive.length}`).slice(0, 6);
        item.id = `${item.id.slice(0, 41)}-${verSuffix}`;
    }
    const { milestones, milestoneArchive, evicted, demotedToArchive, archiveEvicted } = partitionMilestones(
        [...existingHot, item],
        existingArchive,
        milestoneCap,
        milestoneArchiveCap,
        card.kind,
    );
    if (milestones.length) card.milestones = milestones;
    else delete card.milestones;
    if (milestoneArchive.length) card.milestoneArchive = milestoneArchive;
    else delete card.milestoneArchive;
    cardMilestonesCache.delete(card);
    if ((evicted.length || demotedToArchive.length || archiveEvicted.length) && typeof onEvict === 'function') {
        onEvict({ evicted, demotedToArchive, archiveEvicted });
    }
    return milestones.find(m => milestonesSameOrNearDuplicate(m, item))
        || milestoneArchive.find(m => milestonesSameOrNearDuplicate(m, item))
        || item;
}

function splitMilestoneSegments(value) {
    return String(value || '')
        .split(/[；;\n]+/)
        .map(s => text(s, milestoneTextChars))
        .filter(s => s.length >= 4);
}

function segmentStillPresent(seg, nextSegments, nextFullLower) {
    const segNorm = normalizeName(seg);
    if (!segNorm) return true;
    const segNoFloor = normalizeName(seg.replace(/第\s*\d+\s*楼/g, ''));
    if (nextFullLower.includes(segNorm)) return true;
    if (segNoFloor.length >= 4 && nextFullLower.includes(segNoFloor)) return true;
    for (const candidate of nextSegments) {
        const candNorm = normalizeName(candidate);
        if (!candNorm) continue;
        if (candNorm.includes(segNorm) || segNorm.includes(candNorm)) return true;
        if (segNoFloor.length >= 5) {
            const candNoFloor = normalizeName(candidate.replace(/第\s*\d+\s*楼/g, ''));
            if (candNoFloor.length >= 4 && (candNoFloor.includes(segNoFloor) || segNoFloor.includes(candNoFloor))) return true;
        }
    }
    return false;
}


export function archiveChangeMilestones(card, change, { floor, at, entryId, trigger = 'facts', fingerprintForFloor = null, verifiedEvidenceList = [], allCards = [], onEvict = null, onMutate = null }) {
    if (!card || card.kind === 'note' || change.created) return;
    const metaEv = change.metaBefore?.fieldEvidence || {};
    const metaConf = change.metaBefore?.fieldConfidence || {};
    const metaCardConf = change.metaBefore?.confidence || '';
    const metaAsOf = change.metaBefore?.asOf || {};
    const curEv = card.fieldEvidence || {};
    const curConf = card.fieldConfidence || {};

    const resolveFloorProvenance = (targetFloor, sourceEv) => {
        const liveFp = (Number.isInteger(targetFloor) && typeof fingerprintForFloor === 'function')
            ? fingerprintForFloor(targetFloor)
            : null;
        const verifiedEvText = (Number.isInteger(targetFloor) && Array.isArray(verifiedEvidenceList))
            ? String(verifiedEvidenceList.find(item => item && item.floor === targetFloor && item.text)?.text || '').trim()
            : '';
        const cleaned = String(liveFp?.cleaned || verifiedEvText || '').trim();
        const sameFloorAsEv = Number.isInteger(targetFloor) && Number.isInteger(sourceEv?.floor) && targetFloor === sourceEv.floor;
        if (sameFloorAsEv) {
            return {
                excerpt: sourceEv?.excerpt || sourceEv?.quote || '',
                textHash: sourceEv?.textHash || liveFp?.textHash || '',
                swipeKey: sourceEv?.swipeKey || liveFp?.swipeKey || '',
                cleaned,
                stale: !!sourceEv?.stale,
            };
        }
        // Never borrow another floor's textHash/swipeKey/excerpt; resolve this floor's own live fingerprint if available.
        return {
            excerpt: '',
            textHash: liveFp?.textHash || '',
            swipeKey: liveFp?.swipeKey || '',
            cleaned,
            stale: false,
        };
    };

    // 1. Relationship `经历`: archive any earlier milestone segments dropped/compressed out of the 5-item active window.
    if (card.kind === 'relationship' && '经历' in (change.before || {})) {
        const beforeVal = change.before['经历'] || '';
        const afterVal = change.after?.['经历'] ?? card.fields?.['经历'] ?? '';
        if (beforeVal && beforeVal !== afterVal) {
            const prevSegs = splitMilestoneSegments(beforeVal);
            const nextSegs = splitMilestoneSegments(afterVal);
            const nextFullLower = normalizeName(afterVal);
            const prevEv = metaEv['经历'] || null;
            const prevEvSegments = Array.isArray(prevEv?.segments) && prevEv.segments.length ? prevEv.segments : [];
            const prevConf = metaConf['经历'] || metaCardConf || '';
            const fallbackFloor = Number.isInteger(metaAsOf['经历']) ? metaAsOf['经历'] : (card.floors?.[0] ?? null);
            for (const seg of prevSegs) {
                if (segmentStillPresent(seg, nextSegs, nextFullLower)) continue;
                const matchedEvSeg = prevEvSegments.find(s => s && normalizeName(s.text) === normalizeName(seg)) || null;
                const segSourceEv = matchedEvSeg || (prevEvSegments.length ? null : prevEv);
                const segFloor = Number.isInteger(matchedEvSeg?.floor)
                    ? matchedEvSeg.floor
                    : (extractFloorRefs(seg, { max: 1 })[0] ?? fallbackFloor);
                const prov = resolveFloorProvenance(segFloor, segSourceEv);
                const excerptMatchesProse = !!(prov.excerpt && prov.cleaned && normalizeName(prov.cleaned).includes(normalizeName(prov.excerpt)));
                const rec = {
                    field: '经历',
                    text: seg,
                    floor: segFloor,
                    excerpt: prov.excerpt,
                    ...(prov.excerpt ? { excerptSource: excerptMatchesProse ? 'prose' : 'model' } : {}),
                    textHash: prov.textHash,
                    swipeKey: prov.swipeKey,
                    ...(Array.isArray(matchedEvSeg?.sources) && matchedEvSeg.sources.length ? { sources: structuredClone(matchedEvSeg.sources) } : {}),
                    ...(matchedEvSeg?.confidence || prevConf ? { confidence: matchedEvSeg?.confidence || prevConf } : {}),
                    ...(prov.stale || matchedEvSeg?.stale ? { stale: true } : {}),
                    immutable: false,
                    archivedAt: at,
                    entryId,
                };
                rec.importance = inferMilestoneImportance(rec, card.kind);
                appendCardMilestone(card, rec, { onEvict, onMutate });
            }
        }
    }

    // 2. Person `心境`: archive superseded emotional arc states when substantively replaced (non-compacted).
    // When the previous mood was built via multi-segment `add`, preserve per-segment provenance on the archived
    // milestone instead of stamping the last segment's floor hash onto the whole combined text.
    if (card.kind === 'person' && '心境' in (change.before || {}) && !change.compacted?.includes('心境')) {
        const prevMood = text(change.before['心境'] || '', milestoneTextChars);
        const nextMood = text(change.after?.['心境'] ?? card.fields?.['心境'] ?? '', milestoneTextChars);
        if (prevMood.length >= 4 && prevMood !== nextMood && !normalizeName(nextMood).includes(normalizeName(prevMood))) {
            const prevEv = metaEv['心境'] || null;
            const prevConf = metaConf['心境'] || metaCardConf || '';
            const hasSegmentedPrev = Boolean(
                Array.isArray(prevEv?.segments)
                && prevEv.segments.length
                && segmentsMatchFieldText(change.before['心境'], prevEv.segments),
            );
            const moodFloor = Number.isInteger(prevEv?.floor) ? prevEv.floor : (Number.isInteger(metaAsOf['心境']) ? metaAsOf['心境'] : (card.floors?.at(-1) ?? null));
            if (hasSegmentedPrev) {
                const segsCopy = structuredClone(prevEv.segments);
                const allStale = segsCopy.every(isSegmentStale);
                const rec = {
                    field: '心境',
                    text: prevMood,
                    from: prevMood,
                    to: nextMood,
                    floor: moodFloor,
                    segments: segsCopy,
                    ...(prevConf ? { confidence: prevConf } : {}),
                    ...(allStale ? { stale: true } : {}),
                    immutable: false,
                    archivedAt: at,
                    entryId,
                };
                rec.text = effectiveMilestoneText(rec) || prevMood;
                rec.importance = inferMilestoneImportance(rec, card.kind);
                appendCardMilestone(card, rec, { onEvict, onMutate });
            } else {
                const prov = resolveFloorProvenance(moodFloor, prevEv);
                const excerptMatchesProse = !!(prov.excerpt && prov.cleaned && normalizeName(prov.cleaned).includes(normalizeName(prov.excerpt)));
                const rec = {
                    field: '心境',
                    text: prevMood,
                    from: prevMood,
                    to: nextMood,
                    floor: moodFloor,
                    excerpt: prov.excerpt,
                    ...(prov.excerpt ? { excerptSource: excerptMatchesProse ? 'prose' : 'model' } : {}),
                    ...(Array.isArray(prevEv?.sources) && prevEv.sources.length
                        ? { sources: structuredClone(prevEv.sources) }
                        : { textHash: prov.textHash, swipeKey: prov.swipeKey }),
                    ...(prevConf ? { confidence: prevConf } : {}),
                    ...(prov.stale ? { stale: true } : {}),
                    immutable: false,
                    archivedAt: at,
                    entryId,
                };
                rec.importance = inferMilestoneImportance(rec, card.kind);
                appendCardMilestone(card, rec, { onEvict, onMutate });
            }
        }
    }

    // 3. Key-fact transition milestones: strictly separate confidence (model belief), textHash (version fingerprint),
    // verified (source text actually grounds the new value or user confirmed), and immutable (protected history).
    const immutableKeys = IMMUTABLE_TRANSITION_FIELDS[card.kind] || [];
    for (const field of immutableKeys) {
        if (!(field in (change.before || {})) || change.compacted?.includes(field)) continue;
        const from = text(change.before[field] || '', 80);
        const to = text(change.after?.[field] ?? card.fields?.[field] ?? '', 80);
        if (from === to) continue;
        if (card.kind === 'thread' && field === '状态' && !isThreadStatusSettled(to)) continue;
        if (!from && !to) continue;
        const ev = curEv[field] || null;
        const fieldConf = curConf[field] || card.confidence || '';
        const evFloor = Number.isInteger(change.fieldFloors?.[field])
            ? change.fieldFloors[field]
            : (Number.isInteger(ev?.floor) ? ev.floor : (Number.isInteger(floor) ? floor : null));
        const prov = resolveFloorProvenance(evFloor, ev);
        const hasLiveEvidence = !!(ev && !ev.stale && Number.isInteger(ev.floor) && prov.cleaned);
        let isVerified = trigger === 'user';
        let groundedExcerpt = prov.excerpt;
        let excerptSource = prov.excerpt
            ? ((prov.cleaned && normalizeName(prov.cleaned).includes(normalizeName(prov.excerpt))) ? 'prose' : 'model')
            : '';
        if (!isVerified && fieldConf === 'fact' && hasLiveEvidence) {
            const grounding = verifyMilestoneGrounding({
                card,
                field,
                from,
                to,
                ev,
                liveFloorText: prov.cleaned,
                allCards,
            });
            isVerified = grounding.ok === true;
            if (isVerified && grounding.matchedClause) {
                groundedExcerpt = grounding.matchedClause;
                excerptSource = 'prose';
            }
        }
        const metaUserFields = new Set(Array.isArray(change.metaBefore?.userFields) ? change.metaBefore.userFields : []);
        const fromUserLocked = metaUserFields.has(field);
        const fromEvidence = normalizeTimelineEvidence(metaEv[field]);
        const fromConfidence = fromUserLocked ? 'fact' : (metaConf[field] || metaCardConf || '');
        const rec = {
            field,
            text: '',
            ...(from ? { from } : {}),
            to,
            ...(fromConfidence ? { fromConfidence } : {}),
            ...(fromEvidence ? { fromEvidence } : {}),
            ...(fromUserLocked ? { fromUserLocked: true } : {}),
            floor: evFloor,
            excerpt: groundedExcerpt,
            ...(groundedExcerpt ? { excerptSource: excerptSource || 'model' } : {}),
            textHash: prov.textHash,
            swipeKey: prov.swipeKey,
            confidence: isVerified ? 'fact' : (fieldConf || ''),
            ...(isVerified ? { verified: true, immutable: true } : { immutable: false }),
            ...(prov.stale ? { stale: true } : {}),
            archivedAt: at,
            entryId,
        };
        rec.text = effectiveMilestoneText(rec);
        rec.importance = inferMilestoneImportance(rec, card.kind);
        appendCardMilestone(card, rec, { onEvict, onMutate });
    }
}


export const timelineCap = 12;
const transitionChars = 80;
export function recordTransition(card, { field, from = '', to = '', floor = null, at = null, entryId = null, past = false, floors = [], fromConfidence = '', fromEvidence = null, fromUserLocked = false, toConfidence = '', toEvidence = null, toUserLocked = false }) {
    if (field !== '已结束' && field !== '恢复' && !from) return null;
    const cleanConf = typeof fromConfidence === 'string' ? normalizeConfidence(fromConfidence) : '';
    const cleanEv = normalizeTimelineEvidence(fromEvidence);
    const cleanToConf = typeof toConfidence === 'string' ? normalizeConfidence(toConfidence) : '';
    const cleanToEv = normalizeTimelineEvidence(toEvidence);
    const item = {
        field, from: clip(text(from), transitionChars), to: clip(text(to), transitionChars),
        floor: Number.isInteger(floor) ? floor : null, at, entryId, ...(past ? { past: true } : {}),
        ...(floors.length ? { floors: floorList(floors, 8) } : {}),
        ...(cleanConf ? { fromConfidence: cleanConf } : {}),
        ...(cleanEv ? { fromEvidence: cleanEv } : {}),
        ...(fromUserLocked ? { fromUserLocked: true } : {}),
        ...(cleanToConf ? { toConfidence: cleanToConf } : {}),
        ...(cleanToEv ? { toEvidence: cleanToEv } : {}),
        ...(toUserLocked ? { toUserLocked: true } : {}),
    };
    card.timeline = [...(card.timeline || []), item].slice(-timelineCap);
    return item;
}
export const transitionFields = kind => currentStateFields[kind] || [];
export function recordChangeTransitions(card, change, { floor, at, entryId, floors = [] }) {
    if (change.created) return;
    const metaConf = change.metaBefore?.fieldConfidence || {};
    const metaCardConf = change.metaBefore?.confidence || '';
    const metaEv = change.metaBefore?.fieldEvidence || {};
    const metaUserFields = new Set(Array.isArray(change.metaBefore?.userFields) ? change.metaBefore.userFields : []);
    const curEv = card.fieldEvidence || {};
    const curConf = card.fieldConfidence || {};
    const curUserFields = new Set(Array.isArray(card.userFields) ? card.userFields : []);
    for (const field of transitionFields(card.kind)) {
        // A long value rewritten short (请精简) says the same thing: nothing happened in the story.
        if (change.compacted?.includes(field)) continue;
        const from = change.before?.[field] || '';
        const to = change.after?.[field] || '';
        if (from !== to) {
            const fromUserLocked = metaUserFields.has(field);
            const fromEvidence = metaEv[field] ? structuredClone(metaEv[field]) : null;
            const fromConfidence = fromUserLocked ? 'fact' : (metaConf[field] || metaCardConf || '');
            const toUserLocked = curUserFields.has(field);
            const toEvidence = curEv[field] ? structuredClone(curEv[field]) : null;
            const toConfidence = toUserLocked ? 'fact' : (curConf[field] || card.confidence || '');
            const fieldFloor = Number.isInteger(change.fieldFloors?.[field]) ? change.fieldFloors[field] : floor;
            const fieldFloors = Number.isInteger(change.fieldFloors?.[field]) ? [change.fieldFloors[field]] : floors;
            recordTransition(card, {
                field, from, to, floor: fieldFloor, at, entryId, floors: fieldFloors,
                fromConfidence, fromEvidence, fromUserLocked,
                toConfidence, toEvidence, toUserLocked,
            });
        }
    }
    if (change.statusAfter === 'retired' && change.statusBefore !== 'retired') recordTransition(card, { field: '已结束', floor, at, entryId, floors });
    if (change.statusAfter === 'active' && change.statusBefore === 'retired') recordTransition(card, { field: '恢复', floor, at, entryId, floors });
}

// The floor from which a card's field (or `__status`) holds. Cards from before v1.38.1 have no asOf: the latest
// 整理 that changed it tells, as the first floor after what had been consolidated before it.
export function stateFloor(facts, card, field) {
    const asOfFloor = Number.isInteger(card.asOf?.[field]) ? card.asOf[field] : null;
    const ev = field !== '__status' ? card.fieldEvidence?.[field] : null;
    // Promote fieldEvidence floor when prose-verified (textHash present) or when legacy card lacks asOf,
    // without blindly promoting unverified multi-floor batch fallbacks over card.asOf.
    const evFloor = (ev && !ev.stale && !ev.sourceChatId && Number.isInteger(ev.floor) && (ev.textHash || asOfFloor == null))
        ? ev.floor
        : null;
    if (asOfFloor != null || evFloor != null) {
        return asOfFloor != null && evFloor != null ? Math.max(asOfFloor, evFloor) : (asOfFloor ?? evFloor);
    }
    const history = Array.isArray(facts?.history) ? facts.history : [];
    for (let i = history.length - 1; i >= 0; i--) {
        const entry = history[i];
        if (!entry || entry.undone || entry.trigger === 'user') continue;
        const change = entry.changes?.find(item => item.cardId === card.id);
        if (!change) continue;
        const moved = field === '__status' ? change.statusBefore !== change.statusAfter
            : (change.before?.[field] || '') !== (change.after?.[field] || '');
        if (!moved) continue;
        if (Number.isInteger(entry.floorFrom)) return entry.floorFrom;
        if (Number.isInteger(entry.floorBefore) && Number.isInteger(entry.floorTo)) return Math.min(entry.floorTo, entry.floorBefore + 1);
        return null;
    }
    return null;
}
// Chats from before v1.36.0 have the diffs in their history but no timelines: build them once from what is there.
export function seedTimelines(facts) {
    if (facts.timelineVersion === 1) return 0;
    let count = 0;
    for (const entry of facts.history || []) {
        if (entry.undone || entry.trigger === 'user') continue;
        for (const change of entry.changes || []) {
            const card = facts.cards.find(item => item.id === change.cardId);
            if (!card) continue;
            const before = card.timeline?.length || 0;
            recordChangeTransitions(card, change, { floor: entry.floorTo ?? null, at: entry.at, entryId: entry.id });
            count += (card.timeline?.length || 0) - before;
        }
    }
    facts.timelineVersion = 1;
    return count;
}
// The timeline in story order (a value recorded later from backfilled floors sits where it happened), and how one
// item reads: a change (from → to), a value that held at an older floor (past), an end or a return.

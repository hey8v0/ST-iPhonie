// Candidate scoring, PPR signature hashing, causal lookup pool, and API rerank blending stages
// extracted from core/story/features/vector-memory-service.js (`retrieveVectorMemoryHits`).
import { fnvMixInt } from './source-collector.js';

function recordMatchesFloorSet(record, floorSet) {
    if (!floorSet) return false;
    const mid = Number(record.messageId);
    if (Number.isInteger(mid) && floorSet.has(mid)) return true;
    const list = record.sourceMessageIds;
    if (Array.isArray(list)) {
        for (let j = 0; j < list.length; j++) {
            const fl = Number(list[j]);
            if (Number.isInteger(fl) && floorSet.has(fl)) return true;
        }
    }
    return false;
}

/**
 * Computes initial dense cosine scores and attaches `factsHint` / `causalHit` flags.
 */
export function scoreCandidatesWithEmbeddings({
    recallRecords,
    queryEmbeddings,
    weighted,
    useRemoteSemantic,
    factsFloors,
    factsCausalFloors,
    cosineSimilarity,
}) {
    const factsFloorSet = factsFloors.length ? new Set(factsFloors) : null;
    const factsCausalFloorSet = factsCausalFloors.length ? new Set(factsCausalFloors) : null;
    const qEmbedCount = useRemoteSemantic ? queryEmbeddings.length : 0;
    const scored = new Array(recallRecords.length);
    for (let i = 0; i < recallRecords.length; i++) {
        const record = recallRecords[i];
        let similarity = 0;
        if (qEmbedCount > 0) {
            const recEmb = record.embedding || [];
            for (let qi = 0; qi < qEmbedCount; qi++) {
                const sim = cosineSimilarity(queryEmbeddings[qi], recEmb) * weighted[qi].weight;
                if (qi === 0 || sim > similarity) similarity = sim;
            }
        }
        const factsHint = recordMatchesFloorSet(record, factsFloorSet);
        const causalHit = recordMatchesFloorSet(record, factsCausalFloorSet);
        const item = {
            ...record,
            embeddingScore: similarity,
            score: similarity,
            similarity,
            keywordHits: 0,
        };
        if (factsHint) item.factsHint = true;
        if (causalHit) item.causalHit = true;
        scored[i] = item;
    }
    return scored;
}

/**
 * Computes FNV-1a cache signature across lexically scored records for Story PPR memoization.
 */
export function computePprRecordsSignature(lexicallyScored, useRemoteSemantic) {
    let recSetHash = 0x811c9dc5;
    for (let i = 0; i < lexicallyScored.length; i++) {
        const rec = lexicallyScored[i];
        const mid = Number(rec.messageId);
        const idStr = String(rec.id || '');
        const txt = String(rec.text || '');
        const sum = String(rec.summary || '');
        recSetHash = fnvMixInt(recSetHash, Number.isInteger(mid) ? mid : -1);
        recSetHash = fnvMixInt(recSetHash, txt.length);
        recSetHash = fnvMixInt(recSetHash, sum.length);
        recSetHash = fnvMixInt(recSetHash, idStr.length);
        for (let ci = 0; ci < idStr.length; ci++) {
            recSetHash = fnvMixInt(recSetHash, idStr.charCodeAt(ci));
        }
        if (txt.length) {
            recSetHash = fnvMixInt(recSetHash, txt.charCodeAt(0));
            recSetHash = fnvMixInt(recSetHash, txt.charCodeAt(txt.length >> 1));
            recSetHash = fnvMixInt(recSetHash, txt.charCodeAt(txt.length - 1));
        }
    }
    const firstRecId = lexicallyScored.length ? String(lexicallyScored[0].id || '') : '';
    const lastRecId = lexicallyScored.length ? String(lexicallyScored[lexicallyScored.length - 1].id || '') : '';
    return `${useRemoteSemantic ? 'rem' : 'loc'}|n${lexicallyScored.length}|f${firstRecId}|l${lastRecId}|h${recSetHash.toString(36)}`;
}

/**
 * Blends Stage-B cross-encoder /v1/rerank API scores with Stage-A local scores and applies stable ordering.
 */
export function blendApiRerankGroups({ groups, apiScores, threshold }) {
    const blend = 0.72;
    const isWeakItem = item => !!(item?.guaranteed || item?.factsHint || item?.causalHit || Number(item?.graphScore || 0) > 0)
        && !item?.graphRelation && !item?.hierarchyRelation && !item?.lexicalEvidence && !item?.vectorEvidence;
    return groups.map((group, index) => {
        if (!apiScores.has(index)) return group;
        const apiScore = apiScores.get(index);
        const localScore = Number(group.rerankScore ?? group.score ?? 0);
        const combined = Math.max(0, Math.min(1, apiScore * blend + localScore * (1 - blend)));
        const vetoedByApi = apiScore < Math.min(0.25, threshold * 0.55) && combined < threshold;
        return {
            ...group,
            localRerankScore: Number(localScore.toFixed(4)),
            apiRerankScore: Number(apiScore.toFixed(4)),
            rerankScore: combined,
            score: combined,
            hybridScore: combined,
            ...(vetoedByApi ? { hierarchyRelation: false } : {}),
        };
    }).sort((a, b) => Number(isWeakItem(a)) - Number(isWeakItem(b))
        || Number(!!b.guaranteed) - Number(!!a.guaranteed)
        || Number(b.rerankScore || 0) - Number(a.rerankScore || 0)
        || Number(b.embeddingScore ?? b.similarity ?? 0) - Number(a.embeddingScore ?? a.similarity ?? 0)
        || Number(b.messageId || 0) - Number(a.messageId || 0));
}

/**
 * Builds causal floor lookup pool from real floor records only (never mixes saved summaries or fact milestones).
 */
export function buildCausalLookupPool({ factsCausalLinks, scored, turnScope, savedFloorSummaries, bodies }) {
    const causalPool = new Map();
    if (!factsCausalLinks.length) return causalPool;
    const neededCausalFloors = new Set();
    for (const link of factsCausalLinks) {
        for (const fl of link.originFloors || []) {
            if (Number.isInteger(fl)) neededCausalFloors.add(fl);
        }
    }
    for (let i = 0; i < scored.length; i++) {
        const record = scored[i];
        if (record.isSavedSummary || record.memoryHash || record.isFactMilestone) continue;
        const floorNo = Number(record.messageId);
        if (!neededCausalFloors.has(floorNo)) continue;
        if (!turnScope.isFloorAllowedForRecall(floorNo) || turnScope.isFloorRecentVisible(floorNo)) continue;
        if (!turnScope.validateRecallRecord(record, { allowRecent: false }).valid) continue;
        const savedFloorSum = savedFloorSummaries.get(floorNo);
        const existing = causalPool.get(floorNo) || {
            id: record.id,
            messageId: floorNo,
            role: record.role,
            isHidden: !!record.isHidden,
            sourceGroup: `floor:${floorNo}`,
            summaryText: String(savedFloorSum?.text || '').trim(),
            summaryTitle: savedFloorSum?.title || `${record.role === 'user' ? '用户摘要' : record.isHidden ? '隐藏摘要' : '助手摘要'} #${floorNo}`,
            bodyText: String(bodies.get(floorNo) || '').trim(),
            bodyTitle: `${record.role === 'user' ? '用户' : record.isHidden ? '隐藏楼层' : '助手'} #${floorNo}`,
            rerankScore: Number(record.score || 0),
            score: Number(record.score || 0),
            embeddingScore: Number(record.embeddingScore || 0),
            similarity: Number(record.similarity || 0),
            matchedText: record.text || '',
        };
        if (record.kind === 'summary' && record.text) {
            existing.summaryText = String(record.text).trim();
            existing.id = record.id;
        }
        existing.rerankScore = Math.max(existing.rerankScore, Number(record.score || 0));
        existing.score = existing.rerankScore;
        existing.embeddingScore = Math.max(existing.embeddingScore, Number(record.embeddingScore || 0));
        existing.similarity = existing.embeddingScore;
        causalPool.set(floorNo, existing);
    }
    return causalPool;
}

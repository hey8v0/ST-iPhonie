/**
 * Phase 2: Orthogonalized Multi-Channel Joint Fusion (BM25 + Vector + PPR + Hierarchical Directory).
 *
 * Merges hierarchical directory candidates into ST-iPhonie's existing hybrid candidate pool while
 * explicitly guarding against all six multi-channel fusion hazards:
 *   1. Duplicate-channel over-weighting: capped diminishing corroboration bonus (`<= +0.08`) when a
 *      record already ranks strongly in BM25/vector, plus calibrated RRF tie-breaking (`k = 60`).
 *   2. Protagonist / super-long-chapter monopoly: strict per-stage diversity cap (`maxPerStage = 2`)
 *      and bounded directory quota (`maxDirectoryQuota = 6`).
 *   3. Directory nodes crowding out exact raw prose: directory ONLY attaches to verified raw floor
 *      records (or independent imports when no local floor exists); NEVER injects directory summaries
 *      over raw prose.
 *   4. Summary overriding real details: drill-down binds directly to `kind === 'message'` raw records.
 *   5. PPR <-> Directory feedback amplification: strictly acyclic sub-additive combination
 *      (`max(graphBonus, dirBonus) + 0.25 * min(graphBonus, dirBonus)`), never linear stacking.
 *   6. Weak chapters flooding unrelated prose: ungrounded low-score directory entries never receive
 *      guaranteed promotion or artificial lexicalEvidence.
 */

export const DEFAULT_DIRECTORY_WEIGHT = 0.22;
export const DEFAULT_MAX_DIRECTORY_QUOTA = 6;
export const DEFAULT_MAX_PER_STAGE_QUOTA = 2;
const CORROBORATION_CAP = 0.08;
const RRF_K = 60;

function recordLookupKey(record) {
    if (!record) return '';
    if (record.isFactMilestone) return `milestone:${record.id || ''}`;
    if (record.isSavedSummary || record.memoryHash) return `memory:${record.memoryHash || record.id || ''}`;
    if (Number.isInteger(Number(record.messageId))) return `floor:${Number(record.messageId)}`;
    return '';
}

/**
 * Computes sub-additive combined structural bonus from PPR graph + Hierarchical Directory
 * so the two structural channels NEVER mutually amplify each other.
 */
export function computeSubAdditiveStructuralBonus(graphBonus = 0, directoryBonus = 0) {
    const g = Math.max(0, Number(graphBonus || 0));
    const d = Math.max(0, Number(directoryBonus || 0));
    if (g === 0) return d;
    if (d === 0) return g;
    return Math.max(g, d) + 0.25 * Math.min(g, d);
}

/**
 * Fuses `directoryCandidates` (from `searchHierarchyDirectory`) into the ranked `baseCandidates`
 * produced by `selectHybridCandidates`, referencing `allRecallRecords` strictly within `scope`.
 *
 * Pure function: does NOT mutate `baseCandidates` or `allRecallRecords` in place.
 */
export function fuseDirectoryWithHybridCandidates({
    baseCandidates = [],
    allRecallRecords = [],
    directoryCandidates = [],
    scope = null,
    candidateLimit = 20,
    directoryWeight = DEFAULT_DIRECTORY_WEIGHT,
    graphWeight = 0.24,
    maxDirectoryQuota = DEFAULT_MAX_DIRECTORY_QUOTA,
    maxPerStage = DEFAULT_MAX_PER_STAGE_QUOTA,
    hasRemoteEmbedding = true,
} = {}) {
    const base = Array.isArray(baseCandidates) ? baseCandidates : [];
    const dirList = Array.isArray(directoryCandidates) ? directoryCandidates : [];
    if (!dirList.length) {
        return {
            candidates: base,
            stats: {
                directoryInputCount: 0,
                corroboratedCount: 0,
                injectedNewCandidateCount: 0,
                droppedByStageCap: 0,
                droppedByScope: 0,
                droppedUnmatched: 0,
            },
        };
    }

    // Index existing `baseCandidates` by source key (floor:N / memory:hash) and `allRecallRecords` for injecting new candidates.
    const baseByKey = new Map();
    for (let i = 0; i < base.length; i++) {
        const key = recordLookupKey(base[i]);
        if (!key) continue;
        if (!baseByKey.has(key)) baseByKey.set(key, []);
        baseByKey.get(key).push(i);
    }

    // Prefer raw `kind === 'message'` record when mapping a directory floor hit (so summaries NEVER override raw details!).
    // Filter to ONLY the ~10-30 wanted keys from `dirList` instead of building a 20,000-entry Map over all records!
    const wantedKeys = new Set();
    const wantedFloors = new Set();
    for (let i = 0; i < dirList.length; i++) {
        const k = dirList[i]?.key;
        if (!k) continue;
        wantedKeys.add(k);
        if (k.startsWith('floor:')) {
            const fl = Number(k.slice(6));
            if (Number.isInteger(fl)) wantedFloors.add(fl);
        }
    }
    const recordByKey = new Map();
    for (let i = 0; i < allRecallRecords.length; i++) {
        const rec = allRecallRecords[i];
        if (!rec) continue;
        if (!rec.isSavedSummary && !rec.memoryHash && !rec.isFactMilestone) {
            const fl = Number(rec.messageId);
            if (!wantedFloors.has(fl)) continue;
        }
        const key = recordLookupKey(rec);
        if (!key || !wantedKeys.has(key)) continue;
        const existing = recordByKey.get(key);
        if (!existing || (existing.kind === 'summary' && rec.kind === 'message')) {
            recordByKey.set(key, rec);
        }
    }

    const cloned = base.map(item => ({ ...item }));
    const added = [];
    const stageCounts = new Map();
    let corroboratedCount = 0;
    let injectedNewCandidateCount = 0;
    let droppedByStageCap = 0;
    let droppedByScope = 0;
    let droppedUnmatched = 0;

    for (let dirRank = 0; dirRank < dirList.length; dirRank++) {
        const dir = dirList[dirRank];
        const key = dir.key;
        if (!key) continue;
        const stageKey = dir.stageId || '';
        if (stageKey && (stageCounts.get(stageKey) || 0) >= maxPerStage) {
            droppedByStageCap += 1;
            continue;
        }

        const dirRrf = 1 / (RRF_K + dirRank + 1);
        const dirNormScore = Math.max(0, Math.min(1, Number(dir.hierarchyScore || 0)));

        // Case 1: Candidate ALREADY exists in `baseCandidates`.
        // Smooth, cliff-free fusion:
        // - If already strong in BM25/Vector (`prevHybrid >= dirTarget`), apply strictly capped diminishing corroboration (`<= +0.08`)
        //   sub-additively with PPR so strong hits are NEVER double-counted.
        // - If weak/buried in global BM25/Vector (`prevHybrid < dirTarget`) yet genuinely grounded by directory drill-down,
        //   smoothly lift to the same calibrated floor as Case 2 so rank #19 never suffers a discontinuity cliff vs rank #21!
        if (baseByKey.has(key)) {
            if (stageKey) stageCounts.set(stageKey, (stageCounts.get(stageKey) || 0) + 1);
            corroboratedCount += 1;
            for (const idx of baseByKey.get(key)) {
                const item = cloned[idx];
                const prevHybrid = Number(item.hybridScore ?? item.score ?? 0);
                const prevGraphBonus = Number(item.graphScore || 0) * graphWeight;
                const rawCorrobBonus = dir.hierarchyGrounded
                    ? Math.min(CORROBORATION_CAP, dirNormScore * directoryWeight * 0.45)
                    : 0;
                // Sub-additive corroboration delta with PPR
                const combinedCorrob = computeSubAdditiveStructuralBonus(prevGraphBonus, rawCorrobBonus);
                const corrobDelta = Math.max(0, combinedCorrob - prevGraphBonus);
                const dampenedDelta = prevHybrid >= 0.72 ? corrobDelta * 0.4 : corrobDelta;
                let nextHybrid = Math.min(1, prevHybrid + dampenedDelta);

                if (dir.hierarchyGrounded) {
                    const floorDirectBonus = Number(dir.hierarchyFloorDirect || 0) * 0.24;
                    const effectiveDirScale = hasRemoteEmbedding ? (directoryWeight + 0.30) : (directoryWeight + 0.42);
                    const dirCap = hasRemoteEmbedding ? 0.56 : 0.62;
                    const dirBonus = Math.min(dirCap, dirNormScore * effectiveDirScale + floorDirectBonus);
                    const structuralBonus = computeSubAdditiveStructuralBonus(prevGraphBonus, dirBonus);
                    const baseLex = Number(item.lexicalScore || 0) * (hasRemoteEmbedding ? 0.34 : 0.52);
                    const baseEmb = hasRemoteEmbedding ? Number(item.embeddingScore || 0) * 0.35 : 0;
                    // Keep ceiling at 0.96 with bounded structuralBonus (<= 0.68) so intra-scene floors with
                    // 2x higher lexical evidence strictly outrank bare place-header floors (prevents flat 0.88 ties!).
                    const dirTargetScore = Math.min(0.96, baseLex + baseEmb + structuralBonus);
                    if (dirTargetScore > nextHybrid) {
                        nextHybrid = dirTargetScore;
                    }
                    // Require genuine directory strength before setting `hierarchyRelation = true` so a weak
                    // directory hit (e.g. dirNormScore = 0.16) never inherits permanent grounding from BM25 alone!
                    if (dirTargetScore >= 0.42 && (dirNormScore >= 0.35 || Number(dir.hierarchyFloorDirect || 0) >= 0.32)) {
                        item.hierarchyRelation = true;
                    }
                }

                item.hybridScore = Number(nextHybrid.toFixed(4));
                item.reciprocalRankScore = Number(((item.reciprocalRankScore || 0) + dirRrf * 0.5).toFixed(6));
                item.hierarchyRank = dirRank + 1;
                item.hierarchyScore = dirNormScore;
                item.hierarchyPaths = dir.hierarchyPaths;
                item.hierarchyPathText = dir.hierarchyPathText;
                item.hierarchyReason = dir.hierarchyReason;
                item.hierarchyGrounded = Boolean(dir.hierarchyGrounded);
                item.hierarchyExclusive = false;
            }
            continue;
        }

        // Case 2: NEW candidate discovered EXCLUSIVELY by Hierarchical Directory (missed by global BM25/Vector/PPR top-K!).
        if (injectedNewCandidateCount >= maxDirectoryQuota) continue;
        const rawRec = recordByKey.get(key);
        if (!rawRec) {
            droppedUnmatched += 1;
            continue;
        }
        if (scope && !scope.validateRecallRecord(rawRec, { allowRecent: false }).valid) {
            droppedByScope += 1;
            continue;
        }
        if (stageKey) stageCounts.set(stageKey, (stageCounts.get(stageKey) || 0) + 1);

        const prevGraphBonus = Number(rawRec.graphScore || 0) * graphWeight;
        const floorDirectBonus = dir.hierarchyGrounded ? Number(dir.hierarchyFloorDirect || 0) * 0.24 : 0;
        const effectiveDirScale = hasRemoteEmbedding ? (directoryWeight + 0.30) : (directoryWeight + 0.42);
        const dirCap = hasRemoteEmbedding ? 0.56 : 0.62;
        const dirBonus = Math.min(dirCap, dirNormScore * effectiveDirScale + floorDirectBonus);
        const structuralBonus = computeSubAdditiveStructuralBonus(prevGraphBonus, dirBonus);
        const baseLex = Number(rawRec.lexicalScore || 0) * (hasRemoteEmbedding ? 0.34 : 0.52);
        const baseEmb = hasRemoteEmbedding ? Number(rawRec.embeddingScore || 0) * 0.35 : 0;
        const calibratedScore = Number(Math.min(0.96, baseLex + baseEmb + structuralBonus).toFixed(4));

        const fusedRec = {
            ...rawRec,
            hybridScore: calibratedScore,
            reciprocalRankScore: Number(((rawRec.reciprocalRankScore || 0) + dirRrf).toFixed(6)),
            hierarchyRank: dirRank + 1,
            hierarchyScore: dirNormScore,
            hierarchyPaths: dir.hierarchyPaths,
            hierarchyPathText: dir.hierarchyPathText,
            hierarchyReason: dir.hierarchyReason,
            hierarchyGrounded: Boolean(dir.hierarchyGrounded),
            hierarchyExclusive: true,
            // Only mark grounded evidence if directory drill-down confirmed strong floor-level / causal / high-IDF grounding!
            ...(dir.hierarchyGrounded && calibratedScore >= 0.40 && (dirNormScore >= 0.35 || Number(dir.hierarchyFloorDirect || 0) >= 0.32) ? { hierarchyRelation: true } : {}),
            matchedTerms: [...new Set([...(rawRec.matchedTerms || []), ...(dir.matchedTerms || [])])].slice(0, 8),
        };
        added.push(fusedRec);
        injectedNewCandidateCount += 1;
    }

    const merged = [...cloned, ...added].sort((a, b) =>
        Number(b.hybridScore || 0) - Number(a.hybridScore || 0)
        || Number(b.lexicalScore || 0) - Number(a.lexicalScore || 0)
        || Number(!!b.guaranteed) - Number(!!a.guaranteed)
        || Number(b.reciprocalRankScore || 0) - Number(a.reciprocalRankScore || 0)
        || Number(b.embeddingScore || 0) - Number(a.embeddingScore || 0)
        || Number(b.messageId || 0) - Number(a.messageId || 0),
    );

    const maxOut = Math.max(candidateLimit * 2, base.length + added.length);
    return {
        candidates: merged.slice(0, maxOut),
        stats: {
            directoryInputCount: dirList.length,
            corroboratedCount,
            injectedNewCandidateCount,
            droppedByStageCap,
            droppedByScope,
            droppedUnmatched,
        },
    };
}

import { createBm25Index, normalizeLexicalText, tokenizeBm25Text } from './bm25-index.js';
import { getMatchedPhrases } from './matched-phrases.js';

function unique(values = []) {
    return [...new Set(values.filter(Boolean))];
}

function tokenizeHybridText(value = '', options = {}) {
    const isShort = String(value || '').trim().length <= 12;
    return unique(tokenizeBm25Text(value, { scrub: true, includeShortUnigrams: isShort }))
        .slice(0, Math.max(1, Number(options.maxTerms || 180)));
}

export function createHybridQueryTerms(queries = [], keywordTerms = [], options = {}) {
    const explicitKeywords = unique((Array.isArray(keywordTerms) ? keywordTerms : [])
        .map(term => normalizeLexicalText(term))
        .filter(term => term.length >= 2));
    const generatedTerms = (Array.isArray(queries) ? queries : [])
        .flatMap(query => tokenizeHybridText(typeof query === 'string' ? query : query?.text, options));
    return {
        terms: unique([...explicitKeywords, ...explicitKeywords.flatMap(term => tokenizeHybridText(term, options)), ...generatedTerms])
            .slice(0, Math.max(1, Number(options.maxTerms || 180))),
        explicitKeywords,
    };
}

const EMPTY_MATCHED = Object.freeze([]);

/**
 * Exact bounded Top-K selection (`O(N * log K)` / `O(N * K)` for small K <= 64) producing the exact
 * same ordered slice as `items.filter(pred).sort(cmp).slice(0, k)` without O(N log N) full sorts on 20k records!
 */
function selectTopK(items, k, predicate, compare) {
    if (!k || k <= 0 || !items.length) return [];
    const top = [];
    for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (predicate && !predicate(item)) continue;
        if (top.length < k) {
            // Insert sorted into `top` (descending by `compare`: compare(a, b) < 0 means `a` ranks ahead of `b`)
            let pos = top.length;
            while (pos > 0 && compare(item, top[pos - 1]) < 0) pos--;
            top.splice(pos, 0, item);
        } else if (compare(item, top[k - 1]) < 0) {
            let pos = k - 1;
            while (pos > 0 && compare(item, top[pos - 1]) < 0) pos--;
            top.splice(pos, 0, item);
            top.length = k;
        }
    }
    return top;
}

export function enrichHybridLexicalScores(records = [], queries = [], keywordTerms = [], options = {}) {
    const source = Array.isArray(records) ? records : [];
    const weightedQueries = Array.isArray(options?.weightedQueries) && options.weightedQueries.length
        ? options.weightedQueries
        : null;
    const plainQueries = (Array.isArray(queries) ? queries : [])
        .map(q => (typeof q === 'string' ? q : String(q?.text || ''))).filter(Boolean);
    const { terms, explicitKeywords } = createHybridQueryTerms(plainQueries, keywordTerms, options);
    const index = options.lexicalIndex || createBm25Index();
    const maxMatchedTerms = Math.max(1, Number(options.maxMatchedTerms || 8));
    const deferPhrases = Boolean(options.deferMatchedPhrases);

    // Sparse fast-path when caller accepts zero-allocation mutation on fresh `scored` records or sparse hits.
    if (options.mutateInPlace === true) {
        const sparse = index.score(source, terms, explicitKeywords, {
            ...(weightedQueries ? { weightedQueries } : {}),
            ...(options?.disableIdfDampening ? { disableIdfDampening: true } : {}),
            sparse: true,
        });
        for (let i = 0; i < source.length; i++) {
            const rec = source[i];
            const hit = sparse.get(i);
            if (hit) {
                rec.bm25Score = hit.bm25Score;
                rec.lexicalScore = hit.lexicalScore;
                rec.matchedKeywords = hit.matchedKeywords;
                rec.keywordHits = hit.keywordHits;
                rec.matchedTerms = hit.matchedTerms.length > 1
                    ? hit.matchedTerms.slice().sort((a, b) => b.length - a.length || a.localeCompare(b)).slice(0, maxMatchedTerms)
                    : hit.matchedTerms;
                rec.matchedPhrases = deferPhrases ? EMPTY_MATCHED : getMatchedPhrases(rec, plainQueries, explicitKeywords);
            } else {
                rec.bm25Score = 0;
                rec.lexicalScore = 0;
                rec.matchedKeywords = EMPTY_MATCHED;
                rec.keywordHits = 0;
                rec.matchedTerms = EMPTY_MATCHED;
                rec.matchedPhrases = EMPTY_MATCHED;
            }
        }
        return source;
    }

    const sparse = index.score(source, terms, explicitKeywords, {
        ...(weightedQueries ? { weightedQueries } : {}),
        ...(options?.disableIdfDampening ? { disableIdfDampening: true } : {}),
        sparse: true,
    });
    return source.map((record, i) => {
        const hit = sparse.get(i);
        if (!hit) {
            return {
                ...record,
                bm25Score: 0,
                lexicalScore: 0,
                matchedKeywords: EMPTY_MATCHED,
                keywordHits: 0,
                matchedPhrases: EMPTY_MATCHED,
                matchedTerms: EMPTY_MATCHED,
            };
        }
        return {
            ...record,
            bm25Score: hit.bm25Score,
            lexicalScore: hit.lexicalScore,
            matchedKeywords: hit.matchedKeywords,
            keywordHits: hit.keywordHits,
            matchedPhrases: deferPhrases ? EMPTY_MATCHED : getMatchedPhrases(record, plainQueries, explicitKeywords),
            matchedTerms: hit.matchedTerms.length > 1
                ? hit.matchedTerms.slice().sort((a, b) => b.length - a.length || a.localeCompare(b)).slice(0, maxMatchedTerms)
                : hit.matchedTerms,
        };
    });
}

export function computeHybridRerankScore(record = {}, options = {}) {
    const localPseudo = options.isLocalPseudoVector === true;
    const semanticWeight = localPseudo ? 0 : Math.max(0, Number(options.semanticWeight ?? 0.68));
    const lexicalWeight = localPseudo ? 1 : Math.max(0, Number(options.lexicalWeight ?? 0.32));
    const keywordBoost = Math.max(0, Number(options.keywordBoost ?? 0.18));
    const graphWeight = Math.max(0, Number(options.graphWeight ?? 0.24));
    const embeddingScore = localPseudo ? 0 : Math.max(0, Math.min(1, Number(record.embeddingScore ?? record.similarity ?? 0)));
    const lexicalScore = Math.max(0, Math.min(1, Number(record.lexicalScore || 0)));
    const graphScore = Math.max(0, Math.min(1, Number(record.graphScore || 0)));
    // A record 剧情事实 points at (factsHint) counts as one more keyword match.
    const keywordCount = (Array.isArray(record.matchedKeywords)
        ? record.matchedKeywords.length
        : Math.max(0, Number(record.keywordHits || 0))) + (record.factsHint ? 1 : 0);
    const totalKeywords = Math.max(1, Number(options.explicitKeywordCount || keywordCount || 1));
    const keywordScore = Math.min(1, keywordCount / totalKeywords);
    const base = embeddingScore * semanticWeight
        + lexicalScore * lexicalWeight
        + keywordScore * keywordBoost;
    const graphBonus = graphScore * graphWeight;
    const causalBonus = record.causalHit ? Math.max(0, Number(options.causalBoost ?? 0.08)) : 0;
    const sceneBonus = (base + graphBonus) > 0.08 && Number(record.sceneEntityHits) > 0
        ? Math.min(0.06, Number(record.sceneEntityHits) * 0.03)
        : 0;
    return Math.max(0, Math.min(1, base + graphBonus + causalBonus + sceneBonus));
}

function rankOf(records = []) {
    return new Map(records.map((record, index) => [record.id, index + 1]));
}

export function selectHybridCandidates(records = [], queries = [], keywordTerms = [], options = {}) {
    const localPseudo = options.isLocalPseudoVector === true;
    const ignoreGraph = options.ignoreGraph === true;
    const candidateCount = Math.max(1, Number(options.candidateCount || 20));
    const embeddingThreshold = localPseudo ? Infinity : Math.max(0, Number(options.embeddingThreshold || 0));
    const explicitKeywordCount = createHybridQueryTerms([], keywordTerms, options).explicitKeywords.length;
    const enriched = options.precomputedLexical && Array.isArray(records) && (!records.length || typeof records[0]?.lexicalScore === 'number')
        ? records
        : enrichHybridLexicalScores(records, queries, keywordTerms, { ...options, deferMatchedPhrases: true });
    const vectorRanked = Number.isFinite(embeddingThreshold)
        ? selectTopK(
            enriched,
            candidateCount,
            record => Number(record.embeddingScore || 0) >= embeddingThreshold,
            (a, b) => Number(b.embeddingScore || 0) - Number(a.embeddingScore || 0),
        )
        : [];
    const lexicalCmp = (a, b) => Number(b.lexicalScore || 0) - Number(a.lexicalScore || 0)
        || Number(b.keywordHits || 0) - Number(a.keywordHits || 0)
        || Number(b.messageId || 0) - Number(a.messageId || 0);
    const keywordCmp = (a, b) => Number(b.keywordHits || 0) - Number(a.keywordHits || 0)
        || Number(b.lexicalScore || 0) - Number(a.lexicalScore || 0);
    // Keep separate milestone vs non-milestone Top-K lanes so dense 40-char fact milestones in long-term saves
    // NEVER crowd floor summaries / original story prose out of the pre-group candidate pool.
    const milestoneQuota = Math.max(4, Math.ceil(candidateCount * 0.45));
    const lexicalNonMs = selectTopK(enriched, candidateCount, record => !record.isFactMilestone && Number(record.lexicalScore || 0) > 0, lexicalCmp);
    const lexicalMs = selectTopK(enriched, milestoneQuota, record => !!record.isFactMilestone && Number(record.lexicalScore || 0) > 0, lexicalCmp);
    const lexicalRanked = [...lexicalNonMs, ...lexicalMs].sort(lexicalCmp);
    const keywordNonMs = selectTopK(enriched, candidateCount, record => !record.isFactMilestone && (Number(record.keywordHits || 0) > 0 || Boolean(record.factsHint)), keywordCmp);
    const keywordMs = selectTopK(enriched, milestoneQuota, record => !!record.isFactMilestone && (Number(record.keywordHits || 0) > 0 || Boolean(record.factsHint)), keywordCmp);
    const keywordRanked = [...keywordNonMs, ...keywordMs].sort(keywordCmp);
    const graphThreshold = Math.max(0, Number(options.graphThreshold ?? 0.14));
    const graphRanked = ignoreGraph
        ? []
        : selectTopK(
            enriched,
            Math.min(candidateCount, 12),
            record => Number(record.graphScore || 0) >= graphThreshold,
            (a, b) => Number(b.graphScore || 0) - Number(a.graphScore || 0)
                || Number(b.lexicalScore || 0) - Number(a.lexicalScore || 0)
                || Number(b.embeddingScore || 0) - Number(a.embeddingScore || 0)
                || Number(b.messageId || 0) - Number(a.messageId || 0),
        );
    const vectorRanks = rankOf(vectorRanked);
    const lexicalRanks = rankOf(lexicalRanked);
    const keywordRanks = rankOf(keywordRanked);
    const graphRanks = rankOf(graphRanked);
    // A record the line names (see markNamedRecords) is a candidate however little it looks like the query.
    const candidateById = new Map();
    const addCandidate = record => { if (record && !candidateById.has(record.id)) candidateById.set(record.id, record); };
    for (const r of vectorRanked) addCandidate(r);
    for (const r of lexicalRanked) addCandidate(r);
    for (const r of keywordRanked) addCandidate(r);
    for (const r of graphRanked) addCandidate(r);
    for (let i = 0; i < enriched.length; i++) {
        if (enriched[i]?.guaranteed) addCandidate(enriched[i]);
    }
    const plainQueries = (Array.isArray(queries) ? queries : [])
        .map(q => (typeof q === 'string' ? q : String(q?.text || ''))).filter(Boolean);
    const effectiveGraphWeight = ignoreGraph ? 0 : options.graphWeight;
    return [...candidateById.values()]
        .map(rawRec => {
            const record = ignoreGraph && (rawRec.graphScore || rawRec.graphRelation)
                ? { ...rawRec, graphScore: 0, graphRelation: false, graphHops: 0, graphPath: [], graphPathText: '' }
                : rawRec;
            const hybridScore = computeHybridRerankScore(record, {
                isLocalPseudoVector: localPseudo,
                semanticWeight: options.semanticWeight,
                lexicalWeight: options.lexicalWeight,
                keywordBoost: options.keywordBoost,
                graphWeight: effectiveGraphWeight,
                explicitKeywordCount,
            });
            const reciprocalRankScore = [
                vectorRanks.get(record.id),
                lexicalRanks.get(record.id),
                keywordRanks.get(record.id),
                graphRanks.get(record.id),
            ].filter(Boolean).reduce((sum, rank) => sum + 1 / (60 + rank), 0);
            return {
                ...record,
                hybridScore,
                reciprocalRankScore,
                vectorRank: vectorRanks.get(record.id) || 0,
                lexicalRank: lexicalRanks.get(record.id) || 0,
                graphRank: graphRanks.get(record.id) || 0,
            };
        })
        .sort((a, b) => Number(!!b.guaranteed) - Number(!!a.guaranteed)
            || Number(b.hybridScore || 0) - Number(a.hybridScore || 0)
            || Number(b.reciprocalRankScore || 0) - Number(a.reciprocalRankScore || 0)
            || Number(b.lexicalScore || 0) - Number(a.lexicalScore || 0)
            || Number(b.embeddingScore || 0) - Number(a.embeddingScore || 0)
            || Number(b.messageId || 0) - Number(a.messageId || 0))
        .slice(0, candidateCount * 2)
        .map(record => ({ ...record, matchedPhrases: getMatchedPhrases(record, plainQueries, keywordTerms) }));
}

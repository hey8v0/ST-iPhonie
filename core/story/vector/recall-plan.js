import { getMatchedPhrases } from './matched-phrases.js';
import { normalizeLexicalText, scrubLexicalNoise, tokenizeBm25Text } from './bm25-index.js';
import { coversSummaryFloors, summaryFloorCoverage } from '../summary/source-metadata.js';
import { buildSceneReadbackVariants, scoreSceneCorroboration, selectSceneReadbackCandidate } from './scene-readback.js';
import {
    AMBIGUITY_GUARD_LINE,
    legacyRecallHitHeader,
    legacyRecallHitTemporalPrefix,
    renderSingleRecallHit,
    renderStructuredRecallPlan,
    resolveExpressionMode,
} from '../delivery/memory-expression.js';

const score = item => Number(item.hybridScore ?? item.rerankScore ?? item.score ?? 0);
const compare = (a, b) => Number(!!b.guaranteed) - Number(!!a.guaranteed) || score(b) - score(a)
    || Number(b.embeddingScore ?? b.similarity ?? 0) - Number(a.embeddingScore ?? a.similarity ?? 0)
    || Number(b.messageId || 0) - Number(a.messageId || 0) || String(a.id).localeCompare(String(b.id));
const temporalBucket = item => Number(item?.temporalPriorityBucket || 0);
const relevanceSortKey = item => {
    const sc = score(item);
    const tb = temporalBucket(item);
    const hasMeasuredLex = item?.lexicalScore !== undefined && item?.lexicalScore !== null;
    const lex = Number(item?.lexicalScore || 0);
    const vec = Boolean(item?.vectorEvidence);
    const weakLexOnly = hasMeasuredLex && lex < 0.15 && !vec;
    const neg = tb < 0 ? 1 : 0;
    const bonus = (tb >= 2 && !weakLexOnly) ? (0.22 + Math.min(0.12, (tb - 2) * 0.04)) : 0;
    return {
        neg,
        effScore: sc + bonus,
        sc,
        lexEmb: lex + Number(item?.embeddingScore ?? item?.similarity ?? 0),
        guaranteed: item?.guaranteed ? 0 : 1,
        msgId: Number(item?.messageId || 0),
        id: String(item?.id || ''),
    };
};
const compareRelevanceKeys = (ka, kb) => (ka.neg - kb.neg)
    || (kb.effScore - ka.effScore)
    || (kb.sc - ka.sc)
    || (kb.lexEmb - ka.lexEmb)
    || (ka.guaranteed - kb.guaranteed)
    || (kb.msgId - ka.msgId)
    || ka.id.localeCompare(kb.id);
const compareByRelevance = (a, b) => compareRelevanceKeys(relevanceSortKey(a), relevanceSortKey(b));
function countDistinctMatchedTerms(terms = []) {
    if (!Array.isArray(terms) || !terms.length) return 0;
    const unique = [...new Set(terms.map(t => String(t || '').trim()).filter(t => t.length >= 2))]
        .sort((a, b) => b.length - a.length);
    const roots = [];
    for (const term of unique) {
        // Collapse overlapping CJK n-grams from the same single entity name (e.g. "库洛哈", "库洛", "洛哈" -> 1 root).
        const overlapsExisting = roots.some(r => r.includes(term) || term.includes(r)
            || (r.length >= 2 && term.length >= 2 && (r.endsWith(term[0]) || term.endsWith(r[0]))));
        if (!overlapsExisting) roots.push(term);
    }
    return roots.length;
}

function isWeakOnlyGroup(group, requireEvidence = false, threshold = 0.45) {
    const fromHints = !!(group?.guaranteed || group?.factsHint || group?.causalHit || Number(group?.graphScore || 0) > 0);
    // Allow a high-coverage multi-concept lexical match (e.g. matching >=2 distinct entities/terms with lexicalScore >= 0.75)
    // to stand on its own when recallTextEvidence stripped all query entities down to generic fillers, while STILL rejecting
    // single-entity false matches like matching only "库洛哈" on "库洛哈那晚为什么胃痛".
    const distinctRoots = countDistinctMatchedTerms(group?.matchedTerms);
    const distinctKeywords = Array.isArray(group?.matchedKeywords) ? new Set(group.matchedKeywords).size : 0;
    const strongLexicalMatch = Number(group?.lexicalScore || 0) >= Math.max(0.75, threshold + 0.25)
        && (distinctRoots >= 2 || distinctKeywords >= 2)
        && !group?.falsePremiseDowngraded;
    const textSupported = !!(group?.lexicalEvidence || group?.vectorEvidence || strongLexicalMatch);
    const apiVetoed = group?.apiRerankScore !== undefined && group?.apiRerankScore !== null
        && Number(group.apiRerankScore) < Math.min(0.25, threshold * 0.55)
        && Number(group.rerankScore ?? group.score ?? 0) < threshold;
    const temporalGrounded = Boolean(group?.temporalGrounded && !apiVetoed);
    const explicitlyUngrounded = group?.lexicalEvidence === false
        && group?.vectorEvidence === false
        && !(Number(group?.apiRerankScore || 0) >= threshold);
    return (fromHints || requireEvidence || explicitlyUngrounded) && !group?.graphRelation && !group?.hierarchyRelation && !temporalGrounded && !textSupported;
}
function groupEvidenceRank(group, threshold = 0.45, requireEvidence = false) {
    if (isWeakOnlyGroup(group, requireEvidence, threshold)) return 2;
    if (group?.graphRelation || group?.hierarchyRelation || group?.temporalGrounded || group?.lexicalEvidence || group?.vectorEvidence || score(group) >= threshold) return 0;
    return 1;
}
const sourceKey = item => item.isFactMilestone
    ? `milestone:${item.id}`
    : (item.isEventProjection && item.eventId
        ? `event:${item.summaryKey || ''}:${item.eventId}`
        : (item.isSavedSummary || item.memoryHash ? `memory:${item.memoryHash || item.id}` : `floor:${item.messageId}`));
const normalText = text => String(text || '').normalize('NFKC').replace(/\s+/g, ' ').trim();

// A matched name, alias, or trigger (including its CJK bigrams) is still the same clue.
const weakQueryPhrases = '那天 那晚 那夜 那次 当时 当初 上次 以前 曾经 为什么 是什么 什么 怎么 突然 记得吗 还记得 时候 什么时候 多久 多长 多少 里面 内侧 背面 上面 下面 这里 那里'.split(' ');
const ORPHAN_MORPHEME_STOP = new Set('人东西事天夜次年时地方面话句字个点下上里外前后这那什怎为谁哪吗呢吧啊的了着过在把被给对与和跟就都也还又却再你我他她它');
export function recallTextEvidence(query, hints = []) {
    const scrubbed = scrubLexicalNoise(query);
    let topic = normalizeLexicalText(scrubbed);
    const weak = [...new Set([...weakQueryPhrases, ...hints.map(normalizeLexicalText)])]
        .filter(phrase => phrase.length >= 2 && topic.includes(phrase))
        .sort((a, b) => b.length - a.length);
    for (const phrase of weak) topic = topic.replaceAll(phrase, ' ');
    const cleanedForOrphan = topic
        .replace(/[的了着过吗呢吧啊呀你我他她它要想会能\s\p{P}\p{S}]+/gu, ' ')
        .trim();
    const orphanMorphemes = [...new Set(
        cleanedForOrphan
            .split(/\s+/)
            .filter(seg => seg.length === 1 && /^[\u3400-\u9fff]$/.test(seg) && !ORPHAN_MORPHEME_STOP.has(seg)),
    )];
    const isShortTopic = topic.replace(/\s+/g, '').length <= 12;
    const terms = new Set(tokenizeBm25Text(topic, { scrub: false, includeShortUnigrams: isShortTopic }));
    return {
        hasTopic: terms.size > 0 || orphanMorphemes.length > 0,
        matches: record => {
            if (record.matchedTerms?.some(term => terms.has(term))) return true;
            if (!orphanMorphemes.length) return false;
            const hasEntityOrLexAnchor = (record.matchedTerms?.length || 0) > 0 || Number(record.keywordHits || 0) > 0 || !!record.factsHint;
            if (!hasEntityOrLexAnchor) return false;
            const hay = `${record.bodyText || ''} ${record.text || ''} ${record.summary || ''}`;
            return orphanMorphemes.some(ch => hay.includes(ch) || record.matchedTerms?.some(t => t.includes(ch)));
        },
    };
}

// The closest sources for a named card enter the candidate list even with low similarity. Keep that boost bounded.
export function markNamedRecords(records, named, { perCard = 2, total = 3 } = {}) {
    let left = Math.max(0, total);
    const taken = new Set();
    for (const { name, floors } of named || []) {
        const wanted = new Set(floors);
        const onCard = records.filter(record => [record.messageId, ...(record.sourceMessageIds || [])].some(floor => wanted.has(Number(floor))))
            .sort((a, b) => Number(b.embeddingScore || 0) - Number(a.embeddingScore || 0));
        let picked = 0;
        for (const record of onCard) {
            if (left <= 0 || picked >= perCard) break;
            const key = sourceKey(record);
            if (taken.has(key)) continue;
            taken.add(key);
            record.guaranteed = name;
            picked++;
            left--;
        }
    }
    return records;
}

// One group per floor (or per saved summary): the floor's inline summary and its cleaned body travel together.
export function groupRecallCandidates(candidates, records, bodies, limit, config = {}, queries = [], options = {}) {
    const savedFloorSummaries = options?.savedFloorSummaries instanceof Map ? options.savedFloorSummaries : null;
    // Build `groups` FIRST (~20 keys), then collect siblings from `records` ONLY for those active candidate keys
    // (avoids allocating a 20,000-entry Map + 20,000 sibling arrays 3x per turn on 20k-floor chats!).
    const groups = new Map();
    for (const item of candidates) {
        const key = sourceKey(item);
        let arr = groups.get(key);
        if (!arr) { arr = []; groups.set(key, arr); }
        arr.push(item);
    }
    const related = new Map();
    if (groups.size > 0 && Array.isArray(records)) {
        for (let i = 0; i < records.length; i++) {
            const record = records[i];
            const key = sourceKey(record);
            if (!groups.has(key)) continue;
            let arr = related.get(key);
            if (!arr) { arr = []; related.set(key, arr); }
            arr.push(record);
        }
    }
    const threshold = Math.max(0, Number(config?.rerankThreshold ?? 0.45));
    return [...groups.entries()].map(([key, matches]) => {
        const best = matches.slice().sort(compare)[0];
        const siblings = related.get(sourceKey(best)) || [];
        const independent = !!(best.isSavedSummary || best.memoryHash || best.isFactMilestone);
        const summary = matches.filter(r => r.kind === 'summary').sort(compare)[0]
            || siblings.find(r => r.kind === 'summary');
        const floorNo = Number(best.messageId);
        const savedFloorSummary = !independent && savedFloorSummaries && Number.isInteger(floorNo)
            ? savedFloorSummaries.get(floorNo)
            : null;
        const inlineSummaryText = String(summary?.text || best.summary || '').trim();
        const resolvedSummaryText = inlineSummaryText || String(savedFloorSummary?.text || '').trim();
        const bodyText = !independent && siblings.some(r => r.kind !== 'summary') ? String(bodies.get(floorNo) || '').trim() : '';
        const label = best.role === 'user' ? '用户' : best.isHidden ? '隐藏楼层' : '助手';
        const defaultFloorSummaryTitle = `${best.role === 'user' ? '用户摘要' : best.isHidden ? '隐藏摘要' : '助手摘要'} #${best.messageId}`;
        // A shared score for the floor must not promote unrelated prose over the
        // summary which actually contained the search clue.
        const bodyPhrases = bodyText ? getMatchedPhrases({ text: bodyText }, queries, []) : [];
        const direct = normalizeLexicalText(options.directQuery || '');
        const literalSummary = direct.length >= 2 && normalizeLexicalText(resolvedSummaryText).includes(direct)
            && !normalizeLexicalText(bodyText).includes(direct);
        const summaryOnlyMatch = !!(bodyText && resolvedSummaryText && (literalSummary ||
            (best.kind === 'summary' && !bodyPhrases.length && getMatchedPhrases({ text: resolvedSummaryText }, queries, []).length)));
        const bestHierarchy = matches
            .filter(r => Number(r.hierarchyScore || 0) > 0 || r.hierarchyRelation === true)
            .sort((a, b) => Number(b.hierarchyScore || 0) - Number(a.hierarchyScore || 0))[0] || null;
        return { ...best, sourceGroup: key, rerankScore: score(best), score: score(best), matchedText: best.text,
            matchedChunks: matches.length,
            graphRelation: matches.some(record => record.graphRelation === true),
            hierarchyRelation: matches.some(record => record.hierarchyRelation === true),
            hierarchyGrounded: matches.some(record => record.hierarchyGrounded === true),
            hierarchyExclusive: matches.length > 0 && matches.every(record => record.hierarchyExclusive === true),
            ...(bestHierarchy ? {
                hierarchyRank: bestHierarchy.hierarchyRank,
                hierarchyScore: bestHierarchy.hierarchyScore,
                hierarchyPaths: bestHierarchy.hierarchyPaths,
                hierarchyPathText: bestHierarchy.hierarchyPathText,
                hierarchyReason: bestHierarchy.hierarchyReason,
            } : {}),
            lexicalEvidence: matches.some(record => record.lexicalEvidence === true),
            vectorEvidence: matches.some(record => record.vectorEvidence === true),
            bodyText, bodyTitle: `${label} #${best.messageId}`,
            bodyPhrases, summaryOnlyMatch,
            summaryText: resolvedSummaryText,
            summaryTitle: independent
                ? best.title
                : (inlineSummaryText ? defaultFloorSummaryTitle : (savedFloorSummary?.title || defaultFloorSummaryTitle)),
        };
    }).sort((a, b) => {
        const ra = groupEvidenceRank(a, threshold, false);
        const rb = groupEvidenceRank(b, threshold, false);
        if (ra !== rb) return ra - rb;
        return ra === 0 ? compareByRelevance(a, b) : compare(a, b);
    }).slice(0, limit);
}

// Companion summary is for inspection only. Only hit.text participates in injection.
export function recallDisplayDetails(hit) {
    if (hit.recallTier !== 'full') return {};
    const summary = String(hit.companionSummary || hit.summaryText || '').trim();
    return summary && summary !== hit.text ? { companionSummary: summary.slice(0, 1800) } : {};
}

const heading = '## 向量召回记忆\n';
export function recallHitHeader(hit, options = {}) {
    if (resolveExpressionMode(options) === 'legacy') {
        return legacyRecallHitHeader(hit);
    }
    const rendered = renderSingleRecallHit(hit, options);
    const nl = rendered.indexOf('\n');
    return nl >= 0 ? rendered.slice(0, nl + 1) : rendered;
}
export function recallHitTemporalPrefix(hit, options = {}) {
    if (resolveExpressionMode(options) === 'legacy') {
        return legacyRecallHitTemporalPrefix(hit);
    }
    return '';
}
export function renderRecallPlan(hits, options = {}) {
    return renderStructuredRecallPlan(hits, options);
}

export function recallLimits(config = {}) {
    const count = (value, fallback) => Math.max(0, Math.floor(Number(value ?? fallback)) || 0);
    const hasExplicitTopK = Number.isFinite(Number(config.topK)) && Number(config.topK) > 0;
    const topK = hasExplicitTopK ? Math.max(1, Math.min(20, Math.floor(Number(config.topK)))) : 0;
    const hasExplicitSummary = config.maxSummaryRecall !== undefined && config.maxSummaryRecall !== null;
    const hasExplicitFull = config.fullRecallCount !== undefined && config.fullRecallCount !== null;
    const explicitMode = hasExplicitSummary || hasExplicitFull;
    const baseMaxSummary = hasExplicitSummary
        ? count(config.maxSummaryRecall, 4)
        : (topK || 4);
    const baseMaxFull = hasExplicitFull
        ? count(config.fullRecallCount, 2)
        : (topK ? (topK >= 10 ? 3 : Math.min(2, topK)) : 2);
    const adaptiveMaxSummary = config.adaptiveMaxSummary !== undefined && config.adaptiveMaxSummary !== null
        ? Math.min(baseMaxSummary, count(config.adaptiveMaxSummary, baseMaxSummary))
        : baseMaxSummary;
    const adaptiveMaxFull = config.adaptiveMaxFull !== undefined && config.adaptiveMaxFull !== null
        ? Math.min(baseMaxFull, count(config.adaptiveMaxFull, baseMaxFull))
        : baseMaxFull;
    const recallStrategy = config.recallStrategy === 'summary_first' ? 'summary_first' : 'balanced';
    const summaryFirstBreadth = config.summaryFirstBreadth === true;
    const sceneSuppressHeavyDump = config.sceneSuppressHeavyDump === true;
    const maxSummary = sceneSuppressHeavyDump ? Math.min(adaptiveMaxSummary, 1) : adaptiveMaxSummary;
    const maxFull = sceneSuppressHeavyDump
        ? 0
        : (summaryFirstBreadth ? Math.min(adaptiveMaxFull, 1) : adaptiveMaxFull);
    const maxTotal = (!explicitMode && hasExplicitTopK) ? topK : Infinity;
    // Floor summaries are multi-hundred-char blocks: cap stricter than total Top-K, yet higher than full prose.
    // Historical milestones are ultra-short (~30-60 chars): allow a wider quota without crowding out floor summaries.
    const maxFloorSummary = explicitMode
        ? maxSummary
        : Math.min(maxSummary, topK ? (summaryFirstBreadth ? Math.max(4, Math.min(maxSummary, topK - Math.min(1, maxFull))) : (topK >= 14 ? 6 : topK >= 10 ? 5 : topK >= 6 ? 4 : Math.min(3, topK))) : maxSummary);
    const maxMilestone = explicitMode
        ? maxSummary
        : Math.min(maxSummary, topK ? (topK >= 12 ? 8 : topK >= 8 ? 5 : topK) : maxSummary);
    const rawMax = config.maxInjectChars ?? config.recallSafetyChars;
    const unlimited = rawMax === 0 || rawMax === '0';
    const maxCharsRaw = Number(rawMax ?? 26000);
    return {
        topK: topK || (maxSummary + maxFull),
        explicitMode,
        recallStrategy,
        summaryFirstBreadth,
        maxTotal,
        maxSummary,
        maxFloorSummary,
        maxMilestone,
        maxFull,
        threshold: Math.max(0, Number(config.rerankThreshold ?? .45)),
        cap: unlimited ? Infinity : Math.max(200, Number.isFinite(maxCharsRaw) && maxCharsRaw > 0 ? maxCharsRaw : 26000),
        maxEvents: count(config.eventRecallCount, 2),
    };
}

// Search chapters with explicit membership first, then legacy ranges. Prefer the narrowest match within each group.
function chaptersBySpecificity(events) {
    return events.map(event => ({ event, coverage: summaryFloorCoverage(event) }))
        .filter(chapter => chapter.coverage)
        .sort(({ coverage: a }, { coverage: b }) => Number(!!b.floors) - Number(!!a.floors)
            || (a.end - a.start) - (b.end - b.start));
}

// Summaries and full texts have their own counts. Nothing is cut: an item that would push the injection over the
// safety cap is left out whole (a full text first falls back to the floor's summary). A saved chapter (阶段或多次总结) is
// long, so it comes only when it matches well, with a count of its own. `events`: the saved chapters not injected every
// round; a floor that matches well, or that the line names, brings its chapter once.
export function selectRecallPlan(groups, config = {}, { isCurrent = () => true, events = [], causalLinks = [], causalPool = null, requireEvidence = false, sceneReadback = null, preserveAdaptiveOrder = false } = {}) {
    const rawLimits = recallLimits(config);
    const hasAnySummaryCandidate = (groups || []).some(g => g && !g.isFactMilestone && Boolean(g.summaryText) && !['stage', 'epic'].includes(g.summaryType));
    // Under `summary_first` on prose-only worlds (0 summary candidates in `groups`), never needlessly halve `maxFull` to 1!
    const maxFull = (rawLimits.summaryFirstBreadth && !hasAnySummaryCandidate && config?.sceneSuppressHeavyDump !== true)
        ? recallLimits({ ...config, summaryFirstBreadth: false }).maxFull
        : rawLimits.maxFull;
    const { explicitMode, summaryFirstBreadth, maxTotal, maxSummary, maxFloorSummary, maxMilestone, threshold, cap, maxEvents } = rawLimits;
    const renderOpts = {
        expressionMode: resolveExpressionMode(config),
        wantsVerbatimQuote: Boolean(config?.wantsVerbatimQuote),
        wantsOriginTiming: Boolean(config?.wantsOriginTiming),
        ambiguityStatus: String(config?.ambiguityStatus || ''),
    };
    const isLegacyExpr = renderOpts.expressionMode === 'legacy';
    const hits = [], seen = new Set();
    const currentRenderedLen = () => (hits.length ? renderRecallPlan(hits, renderOpts).length : 0);
    const measureHitCost = item => isLegacyExpr
        ? (hits.length ? 2 : 0) + renderSingleRecallHit(item, renderOpts).length
        : Math.max(0, renderRecallPlan([...hits, item], renderOpts).length - currentRenderedLen());
    const sceneCoveredFloors = new Set();
    const expansionSeeds = new Set();
    const summaryFloor = Math.min(threshold * 0.58, 0.26);
    const maxWeak = Math.min(2, maxSummary);
    let summaries = 0, floorSummaries = 0, milestones = 0, fulls = 0, totalCore = 0, weakPicked = 0, chapters = 0, causalExpanded = 0;
    let topSummaryScore = 0, topMilestoneScore = 0, topFullScore = 0, topFullLex = 0, used = isLegacyExpr ? heading.length : 0;
    const coveredFullTerms = new Set();
    const recordFullCoverage = item => {
        const sc = Number(item?.rerankScore ?? item?.score ?? 0);
        if (sc > topFullScore) topFullScore = sc;
        topFullLex = Math.max(topFullLex, Number(item?.lexicalScore || 0));
        for (const t of item?.matchedTerms || []) {
            if (t) coveredFullTerms.add(t);
        }
    };

    const entries = (groups || []).map(group => {
        const weakOnly = isWeakOnlyGroup(group, requireEvidence, threshold);
        return {
            group,
            weakOnly,
            rank: groupEvidenceRank(group, threshold, requireEvidence),
            decision: { ...group, recallTier: 'dropped', decisionReason: '' },
        };
    });
    const decisions = entries.map(entry => entry.decision);

    // Optional Phase C bounded local scene read-back: runs after ranking and before spending budget,
    // strictly requires strong original-text prose evidence, counts `maxFull` BY FLOOR, and steps
    // down along contiguous complete-floor variants (never slicing mid-sentence).
    let sceneReadbackSummary = null;
    let reservedComplementaryEntries = [];
    // A confirmed change of plans is a direct answer. Don't spend its slot on neighbouring prose.
    if (sceneReadback?.enabled === true && sceneReadback.scope && maxFull > 0 && !entries.some(entry => entry.group.revisedPlan)) {
        const sceneLiteralQuoteRe = /[「『“"][^「」『』“”"]{2,}[」』”"]/;
        const rankedPrimaryCandidates = entries
            .filter(entry => !entry.weakOnly && !entry.group?.dedupeSuppressFull && !entry.group?.isEchoQuestion && !entry.group?.multiEventVerbatimIsolated);
        const sceneSortKeyByEntry = new Map();
        for (const entry of rankedPrimaryCandidates) {
            const g = entry.group;
            const isLit = Boolean(
                renderOpts.wantsVerbatimQuote
                && g?.bodyText
                && sceneLiteralQuoteRe.test(g.bodyText)
                && !g.falsePremiseDowngraded
                && (g.lexicalEvidence || g.vectorEvidence)
                && Number(g.rerankScore ?? g.score ?? 0) >= summaryFloor,
            );
            sceneSortKeyByEntry.set(entry, {
                verbatimKey: isLit ? 0 : 1,
                rank: entry.rank,
                adaptiveOrder: (preserveAdaptiveOrder && Number.isInteger(g?.adaptiveOrder)) ? g.adaptiveOrder : Number.MAX_SAFE_INTEGER,
                rel: relevanceSortKey(g),
            });
        }
        const rankedPrimaryEntries = rankedPrimaryCandidates
            .sort((a, b) => {
                const ka = sceneSortKeyByEntry.get(a);
                const kb = sceneSortKeyByEntry.get(b);
                return (ka.verbatimKey - kb.verbatimKey)
                    || (ka.rank - kb.rank)
                    || (ka.adaptiveOrder - kb.adaptiveOrder)
                    || compareRelevanceKeys(ka.rel, kb.rel);
            });
        const rankedPrimaryGroups = rankedPrimaryEntries.map(entry => entry.group);
        const pickedScene = selectSceneReadbackCandidate({
            groups: rankedPrimaryGroups,
            scope: sceneReadback.scope,
            queryText: sceneReadback.queryText || '',
            recentContext: sceneReadback.recentContext || '',
            chapterEvents: sceneReadback.chapterEvents || events || [],
            explicitBounds: sceneReadback.explicitBounds || null,
            fixedAnchorFloor: Number.isInteger(sceneReadback.fixedAnchorFloor) ? sceneReadback.fixedAnchorFloor : null,
            threshold,
            hasTopic: sceneReadback.hasTopic !== false,
            maxLeft: sceneReadback.maxLeft,
            maxRight: sceneReadback.maxRight,
            isFloorAllowed: sceneReadback.isFloorAllowed || null,
            transformFloorText: sceneReadback.transformFloorText || null,
        });
        if (pickedScene?.scene && pickedScene.anchorGroup) {
            const anchorGroup = pickedScene.anchorGroup;
            const anchorEntry = entries.find(entry => entry.group === anchorGroup) || null;
            const sceneFloorSet = new Set(pickedScene.scene.sourceFloors);
            const sceneMatchedTerms = pickedScene.corroboration?.matchedQueryTerms || new Set();
            // Reserve full-text slot(s) for OTHER strong independent prose hits outside this scene:
            //   1) higher-priority structural PPR `graphRelation` or substantially stronger independent hits
            //      (even with zero lexical query overlap), AND
            //   2) complementary distinct-scene strong hits contributing new query terms not covered by this scene.
            const complementaryStrongEntries = [];
            if (maxFull >= 2) {
                const anchorScore = Number(anchorGroup.rerankScore ?? anchorGroup.score ?? 0);
                const anchorFloorId = Number(pickedScene.scene.anchorFloor);
                for (const entry of entries) {
                    if (entry === anchorEntry || entry.weakOnly) continue;
                    const g = entry.group;
                    if (!g?.bodyText || g.isSavedSummary || g.memoryHash || g.isFactMilestone || g.dedupeSuppressFull || g.isEchoQuestion) continue;
                    const gFloor = Number(g.messageId);
                    if (sceneFloorSet.has(gFloor)) continue;
                    // Immediately adjacent floor (distance 1) of the same cluster belongs to scene read-back, not distinct-scene reservation.
                    if (Number.isInteger(anchorFloorId) && Number.isInteger(gFloor) && Math.abs(gFloor - anchorFloorId) <= 1) continue;
                    const gScore = Number(g.rerankScore ?? g.score ?? 0);
                    const gApiVetoed = g.apiRerankScore !== undefined && g.apiRerankScore !== null
                        && Number(g.apiRerankScore) < Math.min(0.25, threshold * 0.55)
                        && gScore < threshold;
                    const gValidHierarchy = Boolean(g.hierarchyRelation === true && !gApiVetoed);
                    const gValidTemporal = Boolean(g.temporalGrounded === true && !gApiVetoed);
                    const hasIndependentScore = Boolean(g.guaranteed || g.graphRelation || gValidTemporal || (gValidHierarchy && gScore >= Math.min(threshold, 0.40)) || gScore >= threshold);
                    let newQueryTerms = 0;
                    if (sceneReadback.queryText) {
                        const gCorr = scoreSceneCorroboration([{ speaker: '', text: g.bodyText }], { queryText: sceneReadback.queryText });
                        for (const t of gCorr.matchedQueryTerms || []) {
                            if (!sceneMatchedTerms.has(t)) newQueryTerms += 1;
                        }
                    }
                    const strongComplementaryLexical = Boolean(
                        g.lexicalEvidence
                        && gScore >= Math.min(summaryFloor, threshold * 0.60)
                        && (newQueryTerms >= 2 || (newQueryTerms >= 1 && gScore >= threshold * 0.65)),
                    );
                    const hasComplementaryCoverage = !sceneReadback.queryText || newQueryTerms > 0 || gScore > anchorScore + 0.05;
                    const strongPeerScene = Boolean(
                        gValidHierarchy
                        && gScore >= Math.max(threshold, 0.55)
                        && gScore >= anchorScore - 0.18
                        && hasComplementaryCoverage
                        && (newQueryTerms > 0 || g.lexicalEvidence === true || Number(g.hierarchyScore || 0) >= 0.55),
                    );
                    const tempBucket = Number(g.temporalPriorityBucket || 0);
                    const gLex = Number(g.lexicalScore || 0);
                    const hasRealQueryRelevance = Boolean(gLex >= 0.18 || g.vectorEvidence === true || gScore >= threshold + 0.18);
                    const protectsExactStrongLex = Boolean(!g.summaryOnlyMatch && !gApiVetoed && gScore >= 0.85 && gLex >= 0.50 && hasComplementaryCoverage);
                    const protectsPrimaryTemporal = Boolean(tempBucket >= 2 && hasRealQueryRelevance && !g.summaryOnlyMatch && !gApiVetoed);
                    const protectsTemporalTarget = Boolean(tempBucket >= 1 && hasRealQueryRelevance && !g.summaryOnlyMatch && !gApiVetoed);
                    const protectsGraphOrStronger = Boolean(
                        !g.summaryOnlyMatch && !gApiVetoed && (
                            protectsTemporalTarget
                            || g.graphRelation === true
                            || (gValidHierarchy && gScore >= threshold && (newQueryTerms > 0 || gScore > anchorScore + 0.05))
                            || strongPeerScene
                            || (hasIndependentScore && gScore > anchorScore + 0.18)
                        ),
                    );
                    const protectsSubQuestion = Boolean(g.subQuestionCovered === true && !g.summaryOnlyMatch && !gApiVetoed);
                    const protectsDistinctScene = Boolean(newQueryTerms > 0 && (hasIndependentScore || strongComplementaryLexical));
                    if (protectsSubQuestion || protectsExactStrongLex || protectsGraphOrStronger || protectsDistinctScene) {
                        complementaryStrongEntries.push({
                            entry,
                            priorityTier: protectsSubQuestion ? 3 : ((protectsPrimaryTemporal || protectsExactStrongLex) ? 2 : (protectsGraphOrStronger ? 1 : 0)),
                            newQueryTerms,
                            score: gScore,
                        });
                    }
                }
                complementaryStrongEntries.sort((a, b) =>
                    (b.priorityTier - a.priorityTier)
                    || (b.score - a.score)
                    || (b.newQueryTerms - a.newQueryTerms),
                );
            }
            const reserveSlots = Math.min(complementaryStrongEntries.length, Math.max(0, maxFull - 1));
            const rawAllowedFloors = Math.min(
                Math.max(1, maxFull - fulls - reserveSlots),
                Number.isFinite(maxTotal) ? Math.max(1, maxTotal - totalCore - reserveSlots) : Math.max(1, maxFull - fulls - reserveSlots),
            );
            const maxFloorsCap = Number.isInteger(sceneReadback?.maxFloorsCap) && sceneReadback.maxFloorsCap >= 0
                ? sceneReadback.maxFloorsCap
                : rawAllowedFloors;
            const maxAllowedFloors = Math.min(rawAllowedFloors, maxFloorsCap);
            const variants = maxAllowedFloors > 0 ? buildSceneReadbackVariants({
                scene: pickedScene.scene,
                anchorGroup,
                maxFloorsAllowed: maxAllowedFloors,
                queryText: sceneReadback.queryText || '',
                recentContext: sceneReadback.recentContext || '',
                scope: sceneReadback.scope,
                selectionReason: pickedScene.selectionReason || '',
            }) : [];
            const topPrimary = rankedPrimaryEntries[0] || null;
            const topPrimaryScore = Number(topPrimary?.group?.rerankScore ?? topPrimary?.group?.score ?? 0);
            const anchorPrimaryScore = Number(anchorGroup?.rerankScore ?? anchorGroup?.score ?? 0);
            const topPrimaryCloseEnough = Boolean(
                topPrimary?.group?.bodyText
                && !topPrimary.group.summaryOnlyMatch
                && (topPrimaryScore >= threshold || topPrimary.group.graphRelation || topPrimary.group.hierarchyRelation || topPrimary.group.temporalGrounded),
            );
            let placedScene = false;
            let deferredSceneToPrimary = false;
            for (let vi = 0; vi < variants.length; vi++) {
                const variant = variants[vi];
                // Never let an unexpanded 1-floor "scene" (0 neighbor floors added) hijack slot #1 ahead of
                // a genuinely stronger full-eligible primary anchor OUTSIDE this scene!
                if (variant.sourceFloors.length <= 1
                    && topPrimary
                    && anchorEntry !== topPrimary
                    && topPrimaryCloseEnough
                    && topPrimaryScore > anchorPrimaryScore + 0.02
                    && !sceneFloorSet.has(Number(topPrimary.group?.messageId))) {
                    deferredSceneToPrimary = true;
                    continue;
                }
                const norm = normalText(variant.text);
                const textIdentity = `text:${norm}`;
                if (seen.has(textIdentity)) continue;
                const hasDistinctSummary = !!anchorGroup.summaryText && normalText(anchorGroup.summaryText) !== norm;
                const summaryFallbackAllowed = maxSummary > 0 && hasDistinctSummary;
                const hit = {
                    ...anchorGroup,
                    ...variant,
                    kind: 'message',
                    recallTier: 'full',
                    truncated: false,
                    summaryText: summaryFallbackAllowed ? anchorGroup.summaryText : '',
                    summaryTitle: summaryFallbackAllowed ? (anchorGroup.summaryTitle || anchorGroup.title || `摘要 #${anchorGroup.messageId}`) : '',
                    summaryFallbackAllowed,
                    maxSummaryRecall: maxSummary,
                    score: Number((anchorGroup.rerankScore ?? anchorGroup.score ?? 0).toFixed(4)),
                    rerankScore: Number((anchorGroup.rerankScore ?? anchorGroup.score ?? 0).toFixed(4)),
                    similarity: Number(Number(anchorGroup.embeddingScore ?? anchorGroup.similarity ?? 0).toFixed(4)),
                    sceneFallbackVariants: variants.slice(vi + 1),
                };
                if (!isCurrent(hit)) continue;
                const cost = measureHitCost(hit);
                if (used + cost > cap) continue;
                seen.add(textIdentity);
                if (anchorGroup.summaryText) seen.add(`text:${normalText(anchorGroup.summaryText)}`);
                for (const line of pickedScene.scene.lines) {
                    if (hit.sourceFloors.includes(line.floor)) {
                        seen.add(`text:${normalText(line.text)}`);
                        sceneCoveredFloors.add(line.floor);
                    }
                }
                used += cost;
                const floorCount = Math.max(1, hit.sourceFloors.length);
                fulls += floorCount;
                totalCore += floorCount;
                hits.push(hit);
                recordFullCoverage(anchorGroup);
                expansionSeeds.add(hit);
                if (anchorEntry) {
                    Object.assign(anchorEntry.decision, {
                        recallTier: 'full',
                        decisionReason: hit.decisionReason,
                        truncated: false,
                        isSceneReadback: true,
                        anchorFloor: hit.anchorFloor,
                        sourceFloors: hit.sourceFloors,
                        sceneComplete: hit.sceneComplete,
                        sceneReadback: hit.sceneReadback,
                    });
                }
                sceneReadbackSummary = {
                    anchorFloor: hit.anchorFloor,
                    sourceFloors: hit.sourceFloors,
                    expandedNeighborCount: Math.max(0, hit.sourceFloors.length - 1),
                    complete: hit.sceneComplete,
                    degradedFromFullScene: hit.degradedFromFullScene,
                };
                placedScene = true;
                break;
            }
            if (placedScene && reserveSlots > 0 && complementaryStrongEntries.length > 0) {
                reservedComplementaryEntries = complementaryStrongEntries.slice(0, reserveSlots).map(x => x.entry);
            }
            // Place reserved complementary strong independent anchor(s) from other scenes or higher-priority PPR hits.
            if (placedScene) {
                for (let ci = 0; ci < Math.min(reserveSlots, complementaryStrongEntries.length); ci++) {
                    if (fulls >= maxFull || totalCore >= maxTotal) break;
                    const compItem = complementaryStrongEntries[ci];
                    const compEntry = compItem.entry;
                    const cg = compEntry.group;
                    if (compEntry.decision.recallTier !== 'dropped' || !isCurrent(cg)) continue;
                    const cText = String(cg.bodyText || '').trim();
                    const cNorm = normalText(cText);
                    if (!cText || seen.has(`text:${cNorm}`)) continue;
                    const cHasDistinctSummary = !!cg.summaryText && normalText(cg.summaryText) !== cNorm;
                    const cSummaryFallbackAllowed = maxSummary > 0 && cHasDistinctSummary;
                    const cHit = {
                        ...cg,
                        kind: 'message',
                        recallTier: 'full',
                        title: cg.bodyTitle || cg.title || `助手 #${cg.messageId}`,
                        text: cText,
                        preview: cText.slice(0, 220),
                        truncated: false,
                        summaryText: cSummaryFallbackAllowed ? cg.summaryText : '',
                        summaryTitle: cSummaryFallbackAllowed ? (cg.summaryTitle || cg.title || `摘要 #${cg.messageId}`) : '',
                        summaryFallbackAllowed: cSummaryFallbackAllowed,
                        maxSummaryRecall: maxSummary,
                        score: Number((cg.rerankScore ?? cg.score ?? 0).toFixed(4)),
                        rerankScore: Number((cg.rerankScore ?? cg.score ?? 0).toFixed(4)),
                        similarity: Number(Number(cg.embeddingScore ?? cg.similarity ?? 0).toFixed(4)),
                        decisionReason: compItem.priorityTier > 0
                            ? (cg.graphRelation ? '明确关系路径支持，保留独立强证据正文' : '高相关独立强证据正文')
                            : '补充另一幕独立强证据正文',
                    };
                    const cCost = measureHitCost(cHit);
                    if (used + cCost > cap) continue;
                    seen.add(`text:${cNorm}`);
                    if (cg.summaryText) seen.add(`text:${normalText(cg.summaryText)}`);
                    used += cCost;
                    fulls += 1;
                    totalCore += 1;
                    hits.push(cHit);
                    recordFullCoverage(cg);
                    expansionSeeds.add(cHit);
                    compEntry.decision.recallTier = 'full';
                    compEntry.decision.decisionReason = cHit.decisionReason;
                    compEntry.decision.truncated = false;
                }
            }
            if (!placedScene && anchorEntry && !deferredSceneToPrimary) {
                // Step down to anchor's verified same-floor summary if full anchor could not fit `cap`.
                const anchorSum = String(anchorGroup.summaryText || '').trim();
                const canUseSummary = anchorSum && summaries < maxSummary && floorSummaries < maxFloorSummary
                    && isCurrent({ ...anchorGroup, kind: 'summary', text: anchorSum });
                let usedFallbackSum = false;
                if (canUseSummary) {
                    const normSum = normalText(anchorSum);
                    const sumHit = {
                        ...anchorGroup,
                        kind: 'summary',
                        recallTier: 'summary',
                        title: anchorGroup.summaryTitle || `摘要 #${anchorGroup.messageId}`,
                        text: anchorSum,
                        preview: anchorSum.slice(0, 220),
                        truncated: false,
                        budgetFallbackFromFull: true,
                        maxSummaryRecall: maxSummary,
                        score: Number((anchorGroup.rerankScore ?? anchorGroup.score ?? 0).toFixed(4)),
                        rerankScore: Number((anchorGroup.rerankScore ?? anchorGroup.score ?? 0).toFixed(4)),
                        similarity: Number(Number(anchorGroup.embeddingScore ?? anchorGroup.similarity ?? 0).toFixed(4)),
                        decisionReason: `场景回读与锚点正文均超过保险上限 ${cap} 字，回退到同楼有效摘要`,
                    };
                    const sumCost = measureHitCost(sumHit);
                    if (!seen.has(`text:${normSum}`) && used + sumCost <= cap) {
                        seen.add(`text:${normSum}`);
                        sceneCoveredFloors.add(Number(anchorGroup.messageId));
                        used += sumCost;
                        summaries += 1;
                        floorSummaries += 1;
                        totalCore += 1;
                        hits.push(sumHit);
                        expansionSeeds.add(sumHit);
                        anchorEntry.decision.recallTier = 'summary';
                        anchorEntry.decision.decisionReason = sumHit.decisionReason;
                        anchorEntry.decision.truncated = false;
                        usedFallbackSum = true;
                    }
                }
                if (!usedFallbackSum) {
                    anchorEntry.decision.recallTier = 'dropped';
                    anchorEntry.decision.decisionReason = `放不下：场景回读与最小锚点均超出保险上限 ${cap} 字`;
                    anchorEntry.sceneSkipped = true;
                }
            }
        }
    }

    // Phase 1: strong evidence & grounded candidates claim slots first (by evidence rank then relevance, never input order)
    // and seed causal/chapter expansion.
    // Phase 3: name/trigger-only weak hints fill only the remaining summary slots and safety cap.
    const QUOTE_CUE_IN_BODY_RE = /[「『“"][^「」『』“”"]{2,}[」』”"]|(?:原话|刻着|刻了|刻在|逐字|写道|写着|写了|落款|印着|印有|嘱咐|叮嘱|说道?|低声道|沉声道)/;
    const LITERAL_QUOTE_RE = /[「『“"][^「」『』“”"]{2,}[」』”"]/;
    const ORIGIN_TEMPORAL_CUE_RE = /(?:深秋|初秋|早春|初春|仲夏|盛夏|初冬|深冬|寒冬|春天|夏天|秋天|冬天|去年|前年|半年前|几个月前|数月前|几周前|数日前|第[0-9一二三四五六七八九十]+[天日周月年]|[0-9一二三四五六七八九十]+月[0-9一二三四五六七八九十]+[日号])/;
    const singleFloorOfSummary = g => {
        if (!g?.isSavedSummary || g.summaryType !== 'story' || g.externalImport || g.carriedOver) return null;
        if (Array.isArray(g.sourceMessageIds) && g.sourceMessageIds.length === 1 && Number.isInteger(Number(g.sourceMessageIds[0]))) {
            return Number(g.sourceMessageIds[0]);
        }
        if (g.sourceStart != null && g.sourceEnd != null && Number(g.sourceStart) === Number(g.sourceEnd) && Number.isInteger(Number(g.sourceStart))) {
            return Number(g.sourceStart);
        }
        return Number.isInteger(Number(g.messageId)) ? Number(g.messageId) : null;
    };
    const isFloorProseGroup = g => Boolean(g && g.bodyText && !g.isSavedSummary && !g.memoryHash && !g.isFactMilestone && !g.isDerivedStateChain);
    const bodyHasVerbatimAdvantage = g => Boolean(
        isFloorProseGroup(g)
        && QUOTE_CUE_IN_BODY_RE.test(g.bodyText)
        && (!g.summaryText || !LITERAL_QUOTE_RE.test(g.summaryText)),
    );
    const bodyHasOriginTimingAdvantage = g => Boolean(
        isFloorProseGroup(g)
        && ORIGIN_TEMPORAL_CUE_RE.test(g.bodyText)
        && (!g.summaryText || !ORIGIN_TEMPORAL_CUE_RE.test(g.summaryText)),
    );
    const primaryCandidates = entries.filter(entry => !entry.weakOnly);
    // Precompute strictly unary sort keys per entry so `primaryEntries.sort()` defines a mathematical
    // strict weak ordering (transitive & permutation-invariant across all inputs).
    const bestSingleFloorSummaryByFloor = new Map();
    for (const entry of primaryCandidates) {
        const sumFl = singleFloorOfSummary(entry.group);
        if (sumFl === null) continue;
        const rel = relevanceSortKey(entry.group);
        const ao = (preserveAdaptiveOrder && Number.isInteger(entry.group?.adaptiveOrder))
            ? entry.group.adaptiveOrder
            : Number.MAX_SAFE_INTEGER;
        const prev = bestSingleFloorSummaryByFloor.get(sumFl);
        if (!prev) {
            bestSingleFloorSummaryByFloor.set(sumFl, {
                rank: entry.rank,
                adaptiveOrder: ao,
                neg: rel.neg,
                effScore: rel.effScore,
                sc: rel.sc,
            });
        } else {
            bestSingleFloorSummaryByFloor.set(sumFl, {
                rank: Math.min(prev.rank, entry.rank),
                adaptiveOrder: Math.min(prev.adaptiveOrder, ao),
                neg: Math.min(prev.neg, rel.neg),
                effScore: Math.max(prev.effScore, rel.effScore),
                sc: Math.max(prev.sc, rel.sc),
            });
        }
    }
    const isProseEligibleOverSummary = (g, peerSum) => {
        if (!peerSum) return false;
        const ownSc = score(g);
        return ownSc >= Math.min(summaryFloor, peerSum.sc * 0.72)
            || (renderOpts.wantsVerbatimQuote && bodyHasVerbatimAdvantage(g))
            || (renderOpts.wantsOriginTiming && bodyHasOriginTimingAdvantage(g));
    };
    const eligibleProseFloors = new Set();
    for (const entry of primaryCandidates) {
        const g = entry.group;
        const proseFl = isFloorProseGroup(g) && Number.isInteger(Number(g.messageId)) ? Number(g.messageId) : null;
        if (proseFl === null) continue;
        const peerSum = bestSingleFloorSummaryByFloor.get(proseFl);
        if (isProseEligibleOverSummary(g, peerSum)) {
            eligibleProseFloors.add(proseFl);
        }
    }
    const primarySortKeyByEntry = new Map();
    for (const entry of primaryCandidates) {
        const g = entry.group;
        const rel = relevanceSortKey(g);
        const verbatimKey = (
            renderOpts.wantsVerbatimQuote
            && isFloorProseGroup(g)
            && LITERAL_QUOTE_RE.test(g.bodyText)
            && !g.falsePremiseDowngraded
            && Number(g.rerankScore ?? g.score ?? 0) >= summaryFloor
            && Boolean(g.lexicalEvidence || g.vectorEvidence)
        ) ? 0 : 1;
        const proseFl = isFloorProseGroup(g) && Number.isInteger(Number(g.messageId)) ? Number(g.messageId) : null;
        const sumFl = singleFloorOfSummary(g);
        const peerSum = proseFl !== null ? bestSingleFloorSummaryByFloor.get(proseFl) : null;
        const promoteProse = proseFl !== null && isProseEligibleOverSummary(g, peerSum);
        const ownAo = (preserveAdaptiveOrder && Number.isInteger(g?.adaptiveOrder))
            ? g.adaptiveOrder
            : Number.MAX_SAFE_INTEGER;
        const effectiveRank = promoteProse ? Math.min(entry.rank, peerSum.rank) : entry.rank;
        const effAo = promoteProse ? Math.min(ownAo, peerSum.adaptiveOrder) : ownAo;
        const effNeg = promoteProse ? Math.min(rel.neg, peerSum.neg) : rel.neg;
        const effScore = promoteProse ? Math.max(rel.effScore, peerSum.effScore) : rel.effScore;
        const sameFloorProseTie = (sumFl !== null && eligibleProseFloors.has(sumFl)) ? 1 : 0;
        const adaptiveProseTie = effAo < Number.MAX_SAFE_INTEGER ? sameFloorProseTie : 0;
        primarySortKeyByEntry.set(entry, {
            verbatimKey,
            effectiveRank,
            effAo,
            adaptiveProseTie,
            effNeg,
            effScore,
            sameFloorProseTie,
            sc: rel.sc,
            lexEmb: rel.lexEmb,
            guaranteed: rel.guaranteed,
            msgId: rel.msgId,
            id: rel.id,
        });
    }
    const primaryEntries = primaryCandidates
        .sort((a, b) => {
            const ka = primarySortKeyByEntry.get(a);
            const kb = primarySortKeyByEntry.get(b);
            return (ka.verbatimKey - kb.verbatimKey)
                || (ka.effectiveRank - kb.effectiveRank)
                || (ka.effAo - kb.effAo)
                || (ka.adaptiveProseTie - kb.adaptiveProseTie)
                || (ka.effNeg - kb.effNeg)
                || (kb.effScore - ka.effScore)
                || (ka.sameFloorProseTie - kb.sameFloorProseTie)
                || (kb.sc - ka.sc)
                || (kb.lexEmb - ka.lexEmb)
                || (ka.guaranteed - kb.guaranteed)
                || (kb.msgId - ka.msgId)
                || ka.id.localeCompare(kb.id);
        });
    const weakEntries = entries
        .filter(entry => entry.weakOnly)
        .sort((a, b) => compare(a.group, b.group));
    const coveredFullFloors = new Set();
    const placedSingleFloorSummaries = new Map(); // floorNo -> { hit, entry, cost }

    const evaluateEntry = (entry, { floorSummaryCap = maxFloorSummary, milestoneCap = maxMilestone, deferAdjacentLastFull = false, fullEligibleFloors = null } = {}) => {
        const { group, weakOnly, decision } = entry;
        if (decision.recallTier !== 'dropped' || entry.sceneSkipped) return;
        const drop = reason => { decision.decisionReason = reason; };
        if (!group.isDerivedStateChain && !isCurrent(group)) { drop('来源已变化'); return; }
        // Deduplicate against floors already injected verbatim by an expanded local scene OR an earlier full prose hit.
        const sumFloorId = singleFloorOfSummary(group);
        if (sumFloorId !== null && coveredFullFloors.has(sumFloorId)) {
            drop('对应楼层正文已带入，避免摘要与正文重复');
            return;
        }
        if (sceneCoveredFloors.size > 0) {
            if (!group.isSavedSummary && !group.memoryHash && !group.isFactMilestone && !group.isDerivedStateChain && sceneCoveredFloors.has(Number(group.messageId))) {
                drop('已由场景回读覆盖，避免重复注入');
                return;
            }
            if (group.isSavedSummary && group.summaryType === 'story' && !group.externalImport && !group.carriedOver) {
                let sIds = Array.isArray(group.sourceMessageIds)
                    ? group.sourceMessageIds.map(Number).filter(Number.isInteger)
                    : [];
                if (!sIds.length && group.sourceStart !== null && group.sourceStart !== undefined && group.sourceEnd !== null && group.sourceEnd !== undefined) {
                    const st = Number(group.sourceStart), en = Number(group.sourceEnd);
                    if (Number.isInteger(st) && Number.isInteger(en) && st >= 0 && en >= st && en - st <= 6) {
                        sIds = Array.from({ length: en - st + 1 }, (_, i) => st + i);
                    }
                }
                if (sIds.length && sIds.every(fl => sceneCoveredFloors.has(fl))) {
                    drop('对应楼层已由场景回读覆盖');
                    return;
                }
            }
        }
        const fromHints = !!(group.guaranteed || group.factsHint || group.causalHit || group.graphScore > 0);
        const textSupported = group.lexicalEvidence || group.vectorEvidence;
        const apiVetoed = group.apiRerankScore !== undefined && group.apiRerankScore !== null
            && Number(group.apiRerankScore) < Math.min(0.25, threshold * 0.55)
            && Number(group.rerankScore ?? group.score ?? 0) < threshold;
        const apiRerankSupported = group.apiRerankScore !== undefined && group.apiRerankScore !== null
            && Number(group.apiRerankScore) >= threshold;
        const effectiveHierarchyRelation = Boolean(group.hierarchyRelation && !apiVetoed);
        const effectiveTemporalGrounded = Boolean(group.temporalGrounded && !apiVetoed);
        // Submodular coverage drop-off: when a strong full prose hit already exists, do not promote a
        // significantly weaker partial lexical decoy whose matched terms are strictly subsumed by existing full hits.
        const gFullScore = Number(group.rerankScore ?? group.score ?? 0);
        const groupMatchedTerms = Array.isArray(group.matchedTerms) ? group.matchedTerms : [];
        const hasNewLexCoverage = !coveredFullTerms.size || !groupMatchedTerms.length
            || groupMatchedTerms.some(t => !coveredFullTerms.has(t));
        const strictLexicalSubset = Boolean(
            groupMatchedTerms.length > 0
            && !hasNewLexCoverage
            && coveredFullTerms.size > groupMatchedTerms.length
            && topFullLex >= 0.85
            && Number(group.lexicalScore || 0) > 0
            && Number(group.lexicalScore || 0) < topFullLex * 0.72,
        );
        const subsumedPartialDecoy = fulls > 0
            && topFullScore > 0
            && !hasNewLexCoverage
            && (
                (gFullScore < topFullScore * 0.78 && !group.hierarchyExclusive)
                || strictLexicalSubset
            )
            && !group.graphRelation
            && !effectiveTemporalGrounded
            && !group.guaranteed
            && !group.vectorEvidence
            && !apiRerankSupported
            && !(Number(group.temporalPriorityBucket || 0) >= 1);
        const bodyHasQuoteCue = Boolean(
            group.bodyText && QUOTE_CUE_IN_BODY_RE.test(group.bodyText),
        );
        const bodyNeedsOriginProse = Boolean(
            renderOpts.wantsOriginTiming
            && bodyHasOriginTimingAdvantage(group)
            && !weakOnly
            && !apiVetoed
            && gFullScore >= summaryFloor,
        );
        const allowVerbatimOverrideSummaryOnly = Boolean(
            (renderOpts.wantsVerbatimQuote && bodyHasQuoteCue && !weakOnly && !apiVetoed && gFullScore >= summaryFloor)
            || bodyNeedsOriginProse,
        );
        const closeEnough = !!group.bodyText && !weakOnly && !apiVetoed && !subsumedPartialDecoy
            && (group.rerankScore >= threshold || group.graphRelation || effectiveHierarchyRelation || effectiveTemporalGrounded || group.directLocationEvidence
                || (fromHints && textSupported && !group.summaryText)
                || (renderOpts.wantsVerbatimQuote && (textSupported || bodyHasQuoteCue) && gFullScore >= summaryFloor)
                || bodyNeedsOriginProse);
        const isChapter = !!group.isSavedSummary && ['stage', 'epic'].includes(group.summaryType);
        const strongChapter = isChapter && !weakOnly && !apiVetoed && (group.rerankScore >= threshold || !!group.guaranteed || effectiveHierarchyRelation);
        const isMilestone = !!group.isFactMilestone;
        if (!isChapter && totalCore >= maxTotal) {
            drop(`已达最多召回条数上限 ${maxTotal} 条`);
            return;
        }
        if (weakOnly && (weakPicked >= maxWeak || hits.length >= 4)) {
            drop(hits.length >= 4 ? '已有足够明确命中，弱线索未再补充' : `弱线索摘要已满 ${maxWeak} 条`);
            return;
        }
        const bucketCount = isMilestone ? milestones : floorSummaries;
        const bucketCap = isMilestone ? milestoneCap : floorSummaryCap;
        let summaryCutoffReason = '';
        const explicitlyUngroundedNoHint = group.lexicalEvidence === false
            && group.vectorEvidence === false
            && !apiRerankSupported
            && !group.graphRelation
            && !effectiveHierarchyRelation
            && !effectiveTemporalGrounded
            && !fromHints;
        let summaryEligible = !!group.summaryText && summaries < maxSummary && bucketCount < bucketCap && !explicitlyUngroundedNoHint;
        if (explicitlyUngroundedNoHint && !!group.summaryText) {
            summaryCutoffReason = '与当前问题缺乏直接依据，摘要未带入';
        }
        // Submodular single-facet distractor filter: when strong full prose already covers every term
        // matched by a single-root homonym/generic-noun summary distractor (e.g. matching ONLY "戒指" or
        // ONLY "陈朗" with significantly lower score and zero new query facets), avoid polluting recall!
        const singleFacetSubsumedDistractor = Boolean(
            summaryEligible
            && !isChapter
            && !isMilestone
            && !group.isDerivedStateChain
            && fulls > 0
            && topFullScore > 0
            && !hasNewLexCoverage
            && countDistinctMatchedTerms(group.matchedTerms) <= 1
            && gFullScore < Math.max(threshold, topFullScore * 0.72)
            && !group.graphRelation
            && !effectiveHierarchyRelation
            && !effectiveTemporalGrounded
            && !group.vectorEvidence
            && !apiRerankSupported
            && !group.guaranteed,
        );
        if (singleFacetSubsumedDistractor) {
            summaryEligible = false;
            summaryCutoffReason = '仅命中已覆盖单一词面且得分偏低，避免同名干扰';
        }
        if (!isChapter && !weakOnly && summaryEligible && !group.guaranteed && !group.graphRelation && !effectiveHierarchyRelation && !effectiveTemporalGrounded) {
            const gScore = Number(group.rerankScore ?? group.score ?? 0);
            // A high-scoring full body must not set the drop-off baseline for medium summaries.
            // Keep the low-score grace limited to the first two grounded floor hits.
            const earlyHit = (isMilestone ? milestones : fulls + floorSummaries) < 2;
            const categoryTopScore = isMilestone ? topMilestoneScore : topSummaryScore;
            const breadthPeerMatch = Boolean(
                summaryFirstBreadth
                && !isMilestone
                && textSupported
                && gScore >= summaryFloor * 0.65
                && topSummaryScore > 0
                && gScore >= topSummaryScore * 0.85,
            );
            const lowScoreGraceAllowed = earlyHit && textSupported && gScore >= summaryFloor * 0.65
                && !(topFullScore >= threshold && gScore < topFullScore * 0.30);
            if (gScore < summaryFloor && !lowScoreGraceAllowed && !breadthPeerMatch) {
                summaryEligible = false;
                summaryCutoffReason = '相关度偏低，未带入';
            } else if (bucketCount >= 2 && categoryTopScore > 0 && gScore < threshold) {
                const dropOffFloor = Math.min(threshold, categoryTopScore * 0.58);
                if (gScore < dropOffFloor) {
                    summaryEligible = false;
                    summaryCutoffReason = '与高分命中差距较大，已截停';
                }
            }
        }
        const options = [];
        if (isChapter) { if (strongChapter && chapters < maxEvents) options.push('event'); }
        else {
            const groupFloorNo = Number(group.messageId);
            const placedFullFloors = deferAdjacentLastFull && fulls > 0 && fulls + 1 >= maxFull
                ? hits.filter(h => h.recallTier === 'full' && !h.isSavedSummary && !h.memoryHash && !h.isFactMilestone && Number.isInteger(Number(h.messageId)))
                    .map(h => Number(h.messageId))
                : [];
            const isImmediatelyAdjacentToPlacedFull = placedFullFloors.length > 0
                && !group.isSavedSummary && !group.memoryHash && !group.isFactMilestone
                && Number.isInteger(groupFloorNo)
                && placedFullFloors.some(pf => Math.abs(pf - groupFloorNo) <= 1);
            const hasDistantFullWaiting = isImmediatelyAdjacentToPlacedFull
                && Array.isArray(fullEligibleFloors)
                && fullEligibleFloors.some(fl => placedFullFloors.every(pf => Math.abs(fl - pf) > 4));
            const deferThisFull = isImmediatelyAdjacentToPlacedFull && hasDistantFullWaiting;
            const preferSummaryForTightBreadth = Boolean(
                summaryFirstBreadth
                && summaryEligible
                && group.bodyText
                && group.summaryText
                && !group.multiEventVerbatimIsolated
                && (fulls >= 1 || (Number.isFinite(cap) && group.bodyText.length > cap * 0.52 && group.summaryText.length < group.bodyText.length * 0.72)),
            );
            if (group.dedupeSuppressFull || group.supersededPlan) {
                if (summaryEligible && !deferThisFull) options.push('summary');
            } else if ((group.dedupePreferSummary || preferSummaryForTightBreadth) && summaryEligible && !deferThisFull) {
                options.push('summary');
                if ((!group.summaryOnlyMatch || allowVerbatimOverrideSummaryOnly) && closeEnough && fulls < maxFull) options.push('full');
            } else {
                if ((!group.summaryOnlyMatch || allowVerbatimOverrideSummaryOnly) && closeEnough && fulls < maxFull && !deferThisFull) options.push('full');
                if (summaryEligible && !deferThisFull) options.push('summary');
            }
        }
        if (!options.length) {
            drop(isChapter ? (strongChapter ? `整段已满 ${maxEvents} 段` : '这段总结不够像')
                : group.supersededPlan ? '同一约定已有后续变更，优先带入改约记录'
                : group.dedupeSuppressFull ? '近期已完整呈现该原文，避免连续回合重复注入'
                : !group.summaryText && !group.bodyText ? '没有可用内容'
                : !group.summaryText && seen.has(`text:${normalText(group.bodyText)}`) ? '相同内容已经带上'
                : summaryCutoffReason ? summaryCutoffReason
                : group.summaryText ? (isMilestone ? `历史里程碑已满 ${bucketCap} 条` : `摘要已满 ${Math.min(maxSummary, bucketCap)} 条`)
                : weakOnly ? '仅有名称、出场或触发等线索，正文未带入'
                : closeEnough ? `正文已满 ${maxFull} 条，这一楼没有摘要`
                : '这一楼没有摘要，正文又不够像');
            return;
        }
        let chosen = null, reason = '';
        for (const tier of options) {
            const text = tier === 'full' ? group.bodyText : group.summaryText;
            const norm = normalText(text);
            const identity = `${group.memoryHash ? group.sourceGroup : 'text'}:${norm}`;
            const textIdentity = `text:${norm}`;
            if (seen.has(identity) || seen.has(textIdentity)) { reason = '相同内容已经带上'; continue; }
            const hasDistinctSummary = !!group.summaryText && normalText(group.summaryText) !== norm;
            const summaryFallbackAllowed = tier === 'full' && maxSummary > 0 && hasDistinctSummary;
            const hit = { ...group, text, kind: tier === 'full' ? 'message' : 'summary', recallTier: tier,
                title: tier === 'full' ? group.bodyTitle : group.summaryTitle, truncated: false,
                ...(tier === 'full' ? {
                    summaryText: summaryFallbackAllowed ? group.summaryText : '',
                    summaryTitle: summaryFallbackAllowed ? (group.summaryTitle || group.title || `摘要 #${group.messageId}`) : '',
                    summaryFallbackAllowed,
                    maxSummaryRecall: maxSummary,
                } : {
                    maxSummaryRecall: maxSummary,
                }),
                ...(weakOnly ? { weakHintOnly: true } : {}),
                score: Number(group.rerankScore.toFixed(4)), rerankScore: Number(group.rerankScore.toFixed(4)),
                similarity: Number(Number(group.embeddingScore ?? group.similarity ?? 0).toFixed(4)),
            };
            const cost = measureHitCost(hit);
            if (used + cost > cap) { reason = `放不下：超过保险上限 ${cap} 字`; continue; }
            chosen = { hit, cost, identity, textIdentity };
            break;
        }
        if (!chosen) { drop(reason); return; }
        const { hit } = chosen;
        hit.decisionReason = hit.recallTier === 'event' ? '这段总结本身够像'
            : hit.recallTier === 'full' ? (group.graphRelation ? '明确关系路径支持，带正文' : group.hierarchyRelation ? '目录精确定位支持，带正文' : '文本匹配支持，带正文')
            : !group.bodyText ? (group.isFactMilestone ? '历史里程碑按需召回' : (group.isSavedSummary || group.memoryHash ? '已存的总结' : '带摘要'))
            : group.summaryOnlyMatch ? '线索只在摘要中，带摘要'
            : weakOnly ? '仅有名称、出场或触发等线索，带已有摘要'
            : !closeEnough ? '没到带正文的程度，带摘要'
            : fulls >= maxFull ? `正文已满 ${maxFull} 条，带摘要`
            : '正文放不下或重复，带摘要';
        if (group.guaranteed) hit.decisionReason = `点名或触发「${group.guaranteed}」，列入候选；${hit.decisionReason}`;
        else if (Number(group.graphScore || 0) >= 0.25 && Number(group.embeddingScore ?? group.similarity ?? 0) < 0.22 && Number(group.lexicalScore || 0) < 0.1 && !hit.decisionReason.startsWith('图谱联想')) {
            hit.decisionReason = `图谱联想命中；${hit.decisionReason}`;
        }
        hit.preview = hit.text.slice(0, 220);
        seen.add(chosen.identity);
        seen.add(chosen.textIdentity);
        if (hit.recallTier === 'full' && group.summaryText) {
            seen.add(`text:${normalText(group.summaryText)}`);
        }
        used += chosen.cost;
        decision.recallTier = hit.recallTier; decision.decisionReason = hit.decisionReason; decision.truncated = false;
        if (weakOnly) decision.weakHintOnly = true;
        hits.push(hit);
        if (!weakOnly) {
            expansionSeeds.add(hit);
            const gScore = Number(group.rerankScore ?? group.score ?? 0);
            if (isMilestone) topMilestoneScore = Math.max(topMilestoneScore, gScore);
            else if (hit.recallTier === 'summary') topSummaryScore = Math.max(topSummaryScore, gScore);
        } else {
            weakPicked++;
        }
        if (hit.recallTier === 'full') {
            fulls++;
            totalCore++;
            recordFullCoverage(group);
            const fullFloorNo = Number(group.messageId);
            if (!group.isSavedSummary && !group.memoryHash && !group.isFactMilestone && Number.isInteger(fullFloorNo)) {
                coveredFullFloors.add(fullFloorNo);
                // Retroactively evict any standalone saved summary for the exact same floor so
                // summary + prose of one floor never duplicate each other in the final prompt.
                const prevSum = placedSingleFloorSummaries.get(fullFloorNo);
                if (prevSum) {
                    const prevIdx = hits.indexOf(prevSum.hit);
                    if (prevIdx >= 0) {
                        hits.splice(prevIdx, 1);
                        expansionSeeds.delete(prevSum.hit);
                        summaries = Math.max(0, summaries - 1);
                        floorSummaries = Math.max(0, floorSummaries - 1);
                        totalCore = Math.max(0, totalCore - 1);
                        used = Math.max(0, used - prevSum.cost);
                        prevSum.entry.decision.recallTier = 'dropped';
                        prevSum.entry.decision.decisionReason = '对应楼层正文已带入，避免摘要与正文重复';
                    }
                    placedSingleFloorSummaries.delete(fullFloorNo);
                }
            }
        }
        else if (hit.recallTier === 'event') chapters++;
        else {
            summaries++;
            totalCore++;
            if (isMilestone) milestones++;
            else {
                floorSummaries++;
                if (sumFloorId !== null) {
                    placedSingleFloorSummaries.set(sumFloorId, { hit, entry, cost: chosen.cost });
                }
            }
        }
    };

    // Honor full-text slot(s) explicitly reserved for strong complementary distinct-scene entries
    // before evaluating remaining primary entries (prevents unexpanded stub floors of the same scene from stealing them).
    for (const entry of reservedComplementaryEntries) {
        evaluateEntry(entry);
    }

    if (!explicitMode && Number.isFinite(maxTotal)) {
        // Balanced 2-pass allocation: Pass 1a reserves fair room so high-scoring short milestones never starve
        // floor summaries (nor vice versa); Pass 1b lets either side spill into unused slots up to its hard cap.
        const nonFullRoom = Math.max(0, maxTotal - maxFull);
        const softFloorSummary = Math.min(maxFloorSummary, Math.max(2, Math.floor(nonFullRoom / 2)));
        const softMilestone = Math.min(maxMilestone, Math.max(2, Math.ceil(nonFullRoom / 2)));
        const fullEligibleFloors = primaryEntries
            .filter(e => {
                const g = e.group;
                if (!g?.bodyText || g.summaryOnlyMatch || g.isSavedSummary || g.memoryHash || g.isFactMilestone) return false;
                if (!Number.isInteger(Number(g.messageId))) return false;
                const gSc = Number(g.rerankScore ?? g.score ?? 0);
                const gApiVetoed = g.apiRerankScore !== undefined && g.apiRerankScore !== null
                    && Number(g.apiRerankScore) < Math.min(0.25, threshold * 0.55)
                    && gSc < threshold;
                if (gApiVetoed) return false;
                return gSc >= threshold || g.graphRelation || g.hierarchyRelation;
            })
            .map(e => Number(e.group.messageId));
        for (const entry of primaryEntries) {
            evaluateEntry(entry, { floorSummaryCap: softFloorSummary, milestoneCap: softMilestone, deferAdjacentLastFull: maxFull >= 2, fullEligibleFloors });
        }
        if (totalCore < maxTotal) {
            for (const entry of primaryEntries) {
                evaluateEntry(entry, { floorSummaryCap: maxFloorSummary, milestoneCap: maxMilestone, deferAdjacentLastFull: false });
            }
        }
    } else {
        for (const entry of primaryEntries) evaluateEntry(entry);
    }

    // Phase 2: 2-hop causal expansion from strong evidence seeds before weak name-only hints take remaining budget.
    if (Array.isArray(causalLinks) && causalLinks.length && causalPool instanceof Map && (maxSummary > 0 || maxFull > 0)) {
        const hitFloors = new Set([
            ...sceneCoveredFloors,
            ...hits.filter(h => expansionSeeds.has(h) && !h.memoryHash && !h.isSavedSummary)
                .flatMap(h => (Array.isArray(h.sourceFloors) && h.sourceFloors.length
                    ? h.sourceFloors.filter(Number.isInteger)
                    : (Number.isInteger(Number(h.messageId)) ? [Number(h.messageId)] : []))),
        ]);
        for (const hitFloor of [...hitFloors]) {
            if (causalExpanded >= 2) break;
            for (const link of causalLinks) {
                if (causalExpanded >= 2) break;
                if (!Array.isArray(link?.triggerFloors) || !link.triggerFloors.includes(hitFloor)) continue;
                for (const originFloor of link.originFloors || []) {
                    if (causalExpanded >= 2) break;
                    const floorNo = Number(originFloor);
                    if (!Number.isInteger(floorNo) || hitFloors.has(floorNo)) continue;
                    const candidate = causalPool.get(floorNo);
                    if (!candidate || !isCurrent(candidate)) continue;
                    const canSummary = !!candidate.summaryText && (summaries < maxSummary || (maxSummary > 0 && causalExpanded < 1));
                    const canFull = !canSummary && !!candidate.bodyText && fulls < maxFull;
                    if (!canSummary && !canFull) continue;
                    const tier = canSummary ? 'summary' : 'full';
                    const text = tier === 'full' ? candidate.bodyText : candidate.summaryText;
                    const identity = `text:${normalText(text)}`;
                    if (!text || seen.has(identity)) continue;
                    const baseScore = Number((candidate.rerankScore ?? candidate.score ?? 0.5).toFixed(4));
                    const item = {
                        ...candidate,
                        text,
                        kind: tier === 'full' ? 'message' : 'summary',
                        recallTier: tier,
                        causalExpansion: true,
                        ...(tier === 'full' ? { summaryText: '', summaryTitle: '', summaryFallbackAllowed: false } : {}),
                        maxSummaryRecall: maxSummary,
                        title: tier === 'full' ? candidate.bodyTitle : candidate.summaryTitle,
                        truncated: false,
                        score: baseScore,
                        rerankScore: baseScore,
                        similarity: Number(Number(candidate.embeddingScore ?? candidate.similarity ?? 0).toFixed(4)),
                        preview: text.slice(0, 220),
                        decisionReason: `因果扩展：「${link.name}」起因（由第 ${hitFloor} 楼追溯）`,
                    };
                    const cost = measureHitCost(item);
                    if (used + cost > cap) {
                        decisions.push({ ...item, recallTier: 'dropped', decisionReason: `放不下：超过保险上限 ${cap} 字` });
                        continue;
                    }
                    seen.add(identity);
                    hitFloors.add(floorNo);
                    used += cost;
                    causalExpanded++;
                    if (tier === 'full') fulls++; else summaries++;
                    hits.push(item);
                    const existingDecision = decisions.find(d => d.sourceGroup === item.sourceGroup);
                    if (existingDecision) Object.assign(existingDecision, item);
                    else decisions.push({ ...item });
                }
            }
        }
    }
    const chapterSources = hits.length && chapters < maxEvents ? chaptersBySpecificity(events) : [];
    for (const hit of [...hits]) {
        if (chapters >= maxEvents) break;
        if (!expansionSeeds.has(hit) || hit.memoryHash || hit.isSavedSummary || !(hit.guaranteed || hit.rerankScore >= threshold || hit.isSceneReadback)) continue;
        const anchorNo = Number.isInteger(hit.anchorFloor) ? hit.anchorFloor : Number(hit.messageId);
        const floor = summaryFloorCoverage({ sourceStart: anchorNo, sourceEnd: anchorNo });
        const matchedChapter = chapterSources.find(chapter => coversSummaryFloors(chapter.coverage, floor));
        const event = matchedChapter?.event;
        if (!event) continue;
        // Skip a mini-chapter whose ENTIRE multi-floor span is already printed verbatim in an expanded scene;
        // preserve broader chapter summaries and standard single-floor chapter attachment.
        if (sceneCoveredFloors.size > 1 && matchedChapter.coverage) {
            const cov = matchedChapter.coverage;
            const allInScene = cov.floors
                ? [...cov.floors].every(fl => sceneCoveredFloors.has(fl))
                : (Number.isInteger(cov.start) && Number.isInteger(cov.end) && cov.end - cov.start < sceneCoveredFloors.size
                    && Array.from({ length: cov.end - cov.start + 1 }, (_, i) => cov.start + i).every(fl => sceneCoveredFloors.has(fl)));
            if (allInScene) continue;
        }
        const sourceGroup = `memory:${event.hash}`, identity = `${sourceGroup}:${normalText(event.text)}`;
        if (seen.has(identity) || seen.has(`text:${normalText(event.text)}`)) continue;
        seen.add(identity);
        const item = { id: event.id, kind: 'summary', recallTier: 'event', messageId: event.messageId, memoryHash: event.hash, sourceGroup, isSavedSummary: true, summaryType: event.type,
            sourceMessageIds: event.sourceMessageIds, sourceStart: event.sourceStart, sourceEnd: event.sourceEnd, title: event.title, text: event.text, matchedText: event.text, preview: event.text.slice(0, 220),
            truncated: false, score: hit.rerankScore, rerankScore: hit.rerankScore, similarity: hit.similarity, decisionReason: `第 ${anchorNo} 楼够像，带上它所在的整段` };
        const cost = measureHitCost(item);
        if (used + cost > cap) { decisions.push({ ...item, recallTier: 'dropped', decisionReason: `放不下：超过保险上限 ${cap} 字` }); continue; }
        used += cost;
        chapters++;
        hits.push(item);
        decisions.push({ ...item });
    }

    // Phase 3: weak name/trigger-only hints fill any remaining summary slots and safety budget.
    for (const entry of weakEntries) evaluateEntry(entry);

    hits.sort((a, b) => Number(a.messageId) - Number(b.messageId) || String(a.id).localeCompare(String(b.id)));
    return { hits, decisions, text: renderRecallPlan(hits, renderOpts), sceneReadback: sceneReadbackSummary };
}

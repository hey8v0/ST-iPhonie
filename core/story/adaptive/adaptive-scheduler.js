/**
 * Phase 3C-2: Continuous Adaptive Memory Budget, Multi-Granularity Dispatch,
 * Traceable Compact State Chains & Dynamic Slot/Evidence Competition.
 *
 * Hard invariants:
 * - NEVER exceeds any user hard cap (`maxFull`, `maxSummary`, `maxTotal`, `maxInjectChars`, `memoryBudgetChars`).
 * - NEVER fabricates new facts or disguises derived state summaries as verbatim dialogue.
 * - Derived compact state chains strictly inherit source validity, branch/swipe isolation,
 *   conflict resolution, rumor suppression, and explicit character perspective limits.
 * - Solves `HO-17`, `B70`, and `H13` via scene-depth vs. history-breadth trade-off and marginal
 *   information gain competition — WITHOUT expanding `maxFull` or `memoryBudgetChars`.
 *
 * Pure module: no DOM, no host, no persistence, 0 LLM requests.
 */
import { recallLimits } from '../vector/recall-plan.js';
import { normalizeLexicalText, tokenizeBm25Text } from '../vector/bm25-index.js';
import { normalizeChineseWeekdays } from '../shared/text.js';
import { FACT_NATURES, isAllowedForPerspective, redactTextForPerspective } from '../temporal/conflict-epistemic.js';
import { extractProseParticipants } from '../temporal/state-ledger.js';
import { QUERY_INTENTS } from '../temporal/query-intent.js';
import { MEMORY_NEED_LEVELS } from './memory-need-gate.js';
import { milestoneCopy } from '../vector/milestone-time.js';

function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
}

function floorOfGroup(group) {
    if (!group || group.isSavedSummary || group.memoryHash || group.isFactMilestone || group.isDerivedStateChain) return null;
    const fl = Number(group.messageId);
    return Number.isInteger(fl) && fl >= 0 && fl < Number.MAX_SAFE_INTEGER ? fl : null;
}

/**
 * Counts distinct non-adjacent high-value evidence clusters in `groups` (separated by >= 4 floors
 * or carrying distinct temporal roles / causal pairs / sub-question terms).
 */
export function countDistinctEvidenceClusters(groups = [], threshold = 0.45, queryProfile = null) {
    const eligible = [];
    for (let i = 0; i < (groups || []).length; i++) {
        const g = groups[i];
        if (!g || !g.bodyText || g.summaryOnlyMatch || g.falsePremiseDowngraded || g.dedupedRecent) continue;
        const fl = floorOfGroup(g);
        if (fl === null) continue;
        const sc = Number(g.rerankScore ?? g.score ?? 0);
        eligible.push({ floor: fl, score: sc, bucket: Number(g.temporalPriorityBucket || 0), role: g.temporalRole || '', group: g });
    }
    if (eligible.length <= 1) return { clusterCount: eligible.length, anchors: eligible };
    const strong = eligible.filter(({ score: sc, bucket, group: g }) => (
        sc >= threshold * 0.85
        || bucket >= 1
        || g.graphRelation === true
        || g.hierarchyRelation === true
        || g.causalHit === true
        || g.temporalGrounded === true
    ));
    if (strong.length <= 1) return { clusterCount: strong.length, anchors: strong };

    // Greedy clustering by floor proximity (distance <= 3 belongs to same local scene cluster),
    // filtering out lexically subsumed weaker echoes that add zero new query-term coverage.
    strong.sort((a, b) => (b.bucket - a.bucket) || (b.score - a.score));
    const clusters = [];
    const coveredTerms = new Set();
    const recordTermsAround = floor => {
        for (const e of eligible) {
            if (Math.abs(e.floor - floor) > 2) continue;
            const list = Array.isArray(e.group?.matchedTerms) ? e.group.matchedTerms : [];
            for (const raw of list) {
                const t = String(raw || '').trim().toLowerCase();
                if (t) coveredTerms.add(t);
            }
        }
    };
    for (const item of strong) {
        const sameCluster = clusters.some(c => Math.abs(c.floor - item.floor) <= 3);
        if (sameCluster) continue;
        if (clusters.length >= 1) {
            const itemTerms = Array.isArray(item.group?.matchedTerms)
                ? item.group.matchedTerms.map(t => String(t || '').trim().toLowerCase()).filter(Boolean)
                : [];
            const hasNewTerm = !coveredTerms.size || !itemTerms.length || itemTerms.some(t => !coveredTerms.has(t));
            const isSubsumedEcho = !hasNewTerm
                && !item.group?.graphRelation
                && !item.group?.causalHit
                && !item.group?.vectorEvidence
                && item.bucket < 1
                && item.score <= clusters[0].score;
            if (isSubsumedEcho) continue;
        }
        clusters.push(item);
        recordTermsAround(item.floor);
    }

    // Also bump distinctness when a multi-question query has distinct sub-questions hitting separate clusters
    const qCount = queryProfile?.distinctQuestions?.length || 0;
    return {
        clusterCount: Math.max(clusters.length, qCount >= 2 && clusters.length >= 2 ? 2 : clusters.length),
        anchors: clusters,
    };
}

/**
 * Computes continuous adaptive budget strictly INSIDE the user's configured hard caps.
 */
export function computeAdaptiveBudget({
    needAssessment,
    queryProfile,
    groups = [],
    baseConfig = {},
    ablation = {},
} = {}) {
    // Always read user's TRUE un-throttled hard caps first (never let `summary_first` prematurely chop
    // `hard.maxFull` before we check `wantsVerbatimQuote`, `isDualQuestion`, and `needLevel`!).
    const hard = recallLimits({ ...baseConfig, recallStrategy: 'balanced', summaryFirstBreadth: false });
    const hardCapIsFinite = Number.isFinite(hard.cap);
    const hardCap = hardCapIsFinite ? hard.cap : 26000;

    if (ablation?.disableAdaptiveBudget || !needAssessment) {
        const clusterInfo = countDistinctEvidenceClusters(groups, hard.threshold, queryProfile);
        return {
            hardLimits: {
                maxFull: hard.maxFull,
                maxSummary: hard.maxSummary,
                maxTotal: Number.isFinite(hard.maxTotal) ? hard.maxTotal : (hard.maxFull + hard.maxSummary),
                capChars: hardCap,
                maxEvents: hard.maxEvents,
            },
            effectiveConfig: { ...baseConfig },
            sceneDepthCap: hard.maxFull,
            preferStateChain: false,
            granularityMode: 'standard',
            budgetRatio: 1,
            distinctClusters: clusterInfo.clusterCount,
            reason: '自适应预算已旁路，沿用用户硬上限',
        };
    }

    const level = needAssessment.level || MEMORY_NEED_LEVELS.SPECIFIC_EVENT;
    const needScore = clamp(Number(needAssessment.needScore ?? 0.6), 0, 1);
    const topScores = (groups || [])
        .filter(g => g && !g.falsePremiseDowngraded)
        .slice(0, 3)
        .map(g => Number(g.rerankScore ?? g.score ?? 0));
    const candidateQuality = topScores.length
        ? clamp(topScores.reduce((a, b) => a + b, 0) / topScores.length, 0, 1)
        : 0;
    const clusterInfo = countDistinctEvidenceClusters(groups, hard.threshold, queryProfile);
    const distinctClusters = clusterInfo.clusterCount;

    if (level === MEMORY_NEED_LEVELS.NONE) {
        return {
            hardLimits: {
                maxFull: hard.maxFull,
                maxSummary: hard.maxSummary,
                maxTotal: Number.isFinite(hard.maxTotal) ? hard.maxTotal : (hard.maxFull + hard.maxSummary),
                capChars: hardCap,
                maxEvents: hard.maxEvents,
            },
            effectiveConfig: {
                ...baseConfig,
                fullRecallCount: 0,
                maxSummaryRecall: 0,
                eventRecallCount: 0,
                maxInjectChars: 0,
            },
            sceneDepthCap: 0,
            preferStateChain: false,
            granularityMode: 'zero',
            budgetRatio: 0,
            distinctClusters: 0,
            reason: '无需额外历史召回（0 字符额外历史预算）',
        };
    }

    // Continuous budget ratio in [0.22, 1.0] driven by needLevel, needScore, candidateQuality & cluster breadth.
    let targetRatio = 0.55;
    let targetFull = hard.maxFull;
    let targetSummary = hard.maxSummary;
    let targetEvents = hard.maxEvents;
    let allowSceneReadback = true;
    let preferStateChain = false;
    let granularityMode = 'balanced';
    let reason = '';

    switch (level) {
        case MEMORY_NEED_LEVELS.RECENT_CONTINUATION:
            targetRatio = clamp(0.22 + 0.16 * candidateQuality, 0.22, 0.40);
            targetFull = Math.min(hard.maxFull, 1);
            targetSummary = Math.min(hard.maxSummary, 2);
            targetEvents = 0;
            allowSceneReadback = false;
            granularityMode = 'light_patch';
            reason = '近期剧情延续：低预算轻度补充，关闭整段与场景扩展';
            break;
        case MEMORY_NEED_LEVELS.CURRENT_STATE_PATCH:
            targetRatio = clamp(0.32 + 0.22 * needScore + 0.12 * candidateQuality, 0.30, 0.62);
            targetFull = queryProfile?.isExplicit ? hard.maxFull : Math.min(hard.maxFull, distinctClusters >= 2 ? 2 : 1);
            targetSummary = queryProfile?.isExplicit ? hard.maxSummary : Math.min(hard.maxSummary, 3);
            targetEvents = Math.min(hard.maxEvents, 1);
            allowSceneReadback = distinctClusters <= 1 && queryProfile?.temporalIntent?.primaryIntent !== QUERY_INTENTS.ORIGIN_STATE;
            preferStateChain = true;
            granularityMode = 'current_state';
            reason = '当前状态补充：优先最新有效状态与紧凑状态摘要';
            break;
        case MEMORY_NEED_LEVELS.SPECIFIC_EVENT:
            targetRatio = clamp(0.50 + 0.25 * needScore + 0.15 * candidateQuality, 0.48, 0.88);
            targetFull = Math.min(hard.maxFull, Math.max(1, Math.min(hard.maxFull, distinctClusters >= 2 ? 2 : hard.maxFull)));
            targetSummary = queryProfile?.isExplicit ? hard.maxSummary : Math.min(hard.maxSummary, 3);
            targetEvents = Math.min(hard.maxEvents, 1);
            allowSceneReadback = true;
            granularityMode = queryProfile?.wantsVerbatimQuote ? 'verbatim_quote' : 'specific_event';
            reason = queryProfile?.wantsVerbatimQuote
                ? '台词/原文回忆：优先保留精确原始正文与完整对话场景'
                : '特定历史事件：按证据聚焦度分配场景原文与辅助摘要';
            break;
        case MEMORY_NEED_LEVELS.RELATION_AND_CAUSE:
            targetRatio = clamp(0.62 + 0.22 * needScore + 0.12 * candidateQuality, 0.58, 0.94);
            targetFull = hard.maxFull;
            targetSummary = Math.min(hard.maxSummary, Math.max(3, hard.maxSummary));
            targetEvents = Math.min(hard.maxEvents, 2);
            allowSceneReadback = true;
            preferStateChain = queryProfile?.temporalIntent?.primaryIntent === QUERY_INTENTS.STATE_TRANSITION
                || queryProfile?.temporalIntent?.primaryIntent === QUERY_INTENTS.COMPARISON
                || queryProfile?.temporalIntent?.primaryIntent === QUERY_INTENTS.INTERMEDIATE_STATE;
            granularityMode = 'cause_and_relation';
            reason = '人物关系与因果：保障前因后果双端证据，防止相邻楼层占槽';
            break;
        case MEMORY_NEED_LEVELS.MULTI_STAGE_COMPARE:
            targetRatio = clamp(0.70 + 0.20 * needScore + 0.10 * candidateQuality, 0.68, 1.0);
            targetFull = hard.maxFull;
            targetSummary = hard.maxSummary;
            targetEvents = Math.min(hard.maxEvents, 2);
            allowSceneReadback = distinctClusters <= 1;
            preferStateChain = true;
            granularityMode = 'multi_stage_chain';
            reason = '多阶段对比：启用可追溯紧凑状态链 + 分散阶段原文锚点';
            break;
        case MEMORY_NEED_LEVELS.DEEP_HISTORY:
        default:
            targetRatio = clamp(0.78 + 0.22 * Math.max(needScore, candidateQuality), 0.78, 1.0);
            targetFull = hard.maxFull;
            targetSummary = hard.maxSummary;
            targetEvents = hard.maxEvents;
            allowSceneReadback = true;
            preferStateChain = true;
            granularityMode = 'deep_history';
            reason = '深度历史回忆：按用户硬上限动态调度多粒度记忆';
            break;
    }

    // Phase 4E: Multi-granularity `summary_first` vs `balanced` dispatch STRICTLY inside user hard caps.
    // - Long-range / multi-stage / overview / multi-cluster queries prioritize independent event/summary breadth
    //   (keeping full prose restrained to at most 1 anchor, freeing topK & char budget for distinct summaries).
    // - Verbatim quote queries (`wantsVerbatimQuote`) ALWAYS keep full prose priority!
    // - Daily chatter (`NONE`) already returned 0 extra history above.
    // - NEVER expands `hard.maxFull`, `hard.maxSummary`, `hard.maxTotal`, or `hardCap`, and NEVER flips `explicitMode=true`!
    const recallStrategy = baseConfig.recallStrategy === 'summary_first' ? 'summary_first' : 'balanced';
    const isDualQuestion = (queryProfile?.distinctQuestions?.length || 0) >= 2;
    let summaryFirstBreadth = false;
    if (recallStrategy === 'summary_first' && !queryProfile?.wantsVerbatimQuote && !isDualQuestion) {
        const breadthOriented = level === MEMORY_NEED_LEVELS.MULTI_STAGE_COMPARE
            || level === MEMORY_NEED_LEVELS.DEEP_HISTORY
            || level === MEMORY_NEED_LEVELS.RELATION_AND_CAUSE
            || distinctClusters >= 2;
        if (breadthOriented) {
            targetFull = Math.min(hard.maxFull, 1);
            targetSummary = hard.maxSummary;
            allowSceneReadback = false;
            summaryFirstBreadth = true;
            granularityMode = 'summary_first_breadth';
            reason = `${reason}；摘要优先策略：压缩长正文占位，优先覆盖更多独立事件摘要`;
        } else if (level === MEMORY_NEED_LEVELS.CURRENT_STATE_PATCH) {
            targetFull = Math.min(hard.maxFull, 1);
            targetSummary = Math.min(hard.maxSummary, Math.max(3, hard.maxSummary));
            preferStateChain = true;
            summaryFirstBreadth = true;
            granularityMode = 'summary_first_state';
            reason = `${reason}；摘要优先策略：结合有效时间状态链与紧凑摘要`;
        }
    }

    // Scene depth vs breadth trade-off (directly solves HO-17, B70, H13 within existing `maxFull`!):
    // When >= 2 distinct non-adjacent high-value clusters exist, reserve full slots for distinct events
    // instead of letting 1 local scene's adjacent neighbor consume every `maxFull` slot.
    let sceneDepthCap = allowSceneReadback ? targetFull : 0;
    if (allowSceneReadback && !ablation?.disableSlotCompetition && targetFull >= 2 && distinctClusters >= 2) {
        const reserveForDistinct = Math.min(targetFull - 1, distinctClusters - 1);
        sceneDepthCap = Math.max(1, targetFull - reserveForDistinct);
    }

    // Never exceed user's hard char cap, and keep a sensible minimum floor when user's hard cap allows it.
    const computedCap = hardCapIsFinite
        ? Math.min(hardCap, Math.max(Math.min(hardCap, 600), Math.round(hardCap * targetRatio)))
        : hard.cap;

    const effectiveConfig = {
        ...baseConfig,
        wantsVerbatimQuote: Boolean(queryProfile?.wantsVerbatimQuote),
        wantsOriginTiming: queryProfile?.temporalIntent?.primaryIntent === QUERY_INTENTS.ORIGIN_STATE,
        preserveDualFull: isDualQuestion,
        summaryFirstBreadth,
        ...(needAssessment?.suppressHeavyDump === true ? { sceneSuppressHeavyDump: true } : {}),
        ...(hard.explicitMode
            ? {
                fullRecallCount: Math.min(hard.maxFull, targetFull),
                maxSummaryRecall: Math.min(hard.maxSummary, targetSummary),
            }
            : {
                // Keep implicit Top-K mode intact (`explicitMode = false`) so `maxTotal = topK` and
                // balanced 2-pass milestone-vs-floor-summary reservation stay strictly enforced!
                adaptiveMaxFull: Math.min(hard.maxFull, targetFull),
                adaptiveMaxSummary: Math.min(hard.maxSummary, targetSummary),
            }),
        eventRecallCount: Math.min(hard.maxEvents, targetEvents),
        ...(hardCapIsFinite ? { maxInjectChars: computedCap } : {}),
    };

    return {
        hardLimits: {
            maxFull: hard.maxFull,
            maxSummary: hard.maxSummary,
            maxTotal: Number.isFinite(hard.maxTotal) ? hard.maxTotal : (hard.maxFull + hard.maxSummary),
            capChars: hardCap,
            maxEvents: hard.maxEvents,
        },
        targetLimits: {
            maxFull: Math.min(hard.maxFull, targetFull),
            maxSummary: Math.min(hard.maxSummary, targetSummary),
            capChars: hardCapIsFinite ? computedCap : hardCap,
            maxEvents: effectiveConfig.eventRecallCount,
        },
        effectiveConfig,
        allowSceneReadback,
        sceneDepthCap,
        preferStateChain,
        granularityMode,
        budgetRatio: Number(targetRatio.toFixed(3)),
        distinctClusters,
        reason,
    };
}

/**
 * Builds a traceable, compact, explicitly non-verbatim state evolution chain candidate
 * derived ONLY from valid, scope-verified, perspective-approved 3B ledger chains.
 */
export function buildTraceableStateChainCandidate({
    ledger = null,
    queryProfile = null,
    scope = null,
    temporalGuard = null,
    preferStateChain = false,
    ablation = {},
} = {}) {
    if (ablation?.disableStateChain || !preferStateChain || !ledger?.chains?.size || !queryProfile) {
        return null;
    }
    const rawQueryStr = String(queryProfile.evidenceQuery || queryProfile.effectivePrimaryText || '');
    const qLower = normalizeLexicalText(rawQueryStr);
    const qWeekNorm = normalizeLexicalText(normalizeChineseWeekdays(rawQueryStr));
    const activeNames = new Set((queryProfile.activeEntities || []).map(e => normalizeLexicalText(e.name)));
    const allChainPeople = new Set([
        ...(Array.isArray(ledger.knownPeople) ? ledger.knownPeople : []),
        ...(Array.isArray(temporalGuard?.knownPeople) ? temporalGuard.knownPeople : []),
    ].filter(p => p && p.length >= 2));
    for (const c of ledger.chains.values()) {
        if (c?.entityKind !== 'thread') continue;
        for (const n of c.nodes || []) {
            for (const p of n?.participants || []) if (p && p.length >= 2) allChainPeople.add(p);
        }
    }
    const queryExplicitPeople = extractProseParticipants(rawQueryStr, [...allChainPeople], { includeQueryPairs: true })
        .map(p => normalizeLexicalText(p))
        .filter(Boolean);

    let bestChain = null;
    let bestMatchScore = 0;

    for (const chain of ledger.chains.values()) {
        if (!chain || !Array.isArray(chain.nodes) || chain.nodes.length < 2) continue;
        const nameNorm = normalizeLexicalText(chain.entityName || '');
        if (!nameNorm || nameNorm.length < 2) continue;

        let matchScore = 0;
        if (activeNames.has(nameNorm) || qLower.includes(nameNorm)) {
            matchScore += 3;
        } else if (chain.entityKind === 'item' && nameNorm.length >= 4 && qLower.includes(nameNorm.slice(-3))) {
            matchScore += 2;
        } else if (chain.entityKind === 'relationship') {
            const parts = nameNorm.split(/[与和跟同、,，/&+\s]+/).filter(p => p.length >= 2);
            if (parts.length >= 2 && parts.every(p => qLower.includes(p))) matchScore += 3;
        } else if (chain.entityKind === 'thread') {
            const parts = [...new Set((chain.nodes || []).flatMap(n => Array.isArray(n?.participants) ? n.participants : []))]
                .map(p => normalizeLexicalText(p)).filter(p => p.length >= 2);
            const partSet = new Set(parts);
            const partHits = parts.filter(p => qLower.includes(p));
            const hasDisjointQueryPeople = Boolean(
                partSet.size > 0
                && partHits.length === 0
                && queryExplicitPeople.some(p => !partSet.has(p)),
            );
            if (parts.length >= 2 && parts.every(p => qLower.includes(p))) {
                matchScore += 3;
            } else if (!hasDisjointQueryPeople) {
                const cues = [...new Set((chain.nodes || []).flatMap(n => [...(n?.places || []), ...(n?.timeCues || []).map(normalizeChineseWeekdays)]))]
                    .map(c => normalizeLexicalText(c)).filter(c => c.length >= 2);
                const hits = cues.filter(c => qWeekNorm.includes(c));
                if (hits.length >= 1) matchScore += 2;
            }
        }
        if (matchScore <= 0) continue;

        // Filter nodes strictly through valid natures, scope, and character perspective guard!
        const restrictedPov = temporalGuard?.perspective?.mode === 'character' ? temporalGuard.perspective : null;
        const guardPeople = Array.isArray(temporalGuard?.knownPeople) ? temporalGuard.knownPeople : [];
        const guardAliases = Array.isArray(temporalGuard?.povAliases) ? temporalGuard.povAliases : [];
        const validNodes = [];
        for (const n of chain.nodes) {
            if (!n) continue;
            if (n.nature !== FACT_NATURES.CURRENT_STATE
                && n.nature !== FACT_NATURES.SUPERSEDED_STATE
                && n.nature !== FACT_NATURES.PERMANENT_EVENT
                && n.isTerminalCancel !== true
                && !(n.attribute === 'promise' && n.nature === FACT_NATURES.PLAN_OR_PROMISE)) {
                continue;
            }
            const fl = Number(n.sourceFloor);
            const hasFloor = Number.isInteger(fl) && n.sourceFloor !== null && n.sourceFloor !== undefined;
            const rawVal = String(n.value || n.evidenceSnippet || '').trim();
            if (hasFloor) {
                if (scope && !scope.isFloorAllowedForRecall(fl)) continue;
                if (temporalGuard?.isFloorAllowed && !temporalGuard.isFloorAllowed(fl, { text: rawVal || n.evidenceSnippet || '' })) continue;
            }
            // Enforce strict perspective filtering AND partial-disclosure redaction even on floorless (`sourceFloor === null`)
            // or mixed partial-disclosure nodes so state chains NEVER leak forbidden secrets!
            let safeVal = rawVal;
            if (restrictedPov) {
                const perm = isAllowedForPerspective(
                    { ...n, text: `${n.value || ''} ${n.evidenceSnippet || ''}`.trim() },
                    restrictedPov,
                    { knownPeople: guardPeople, povAliases: guardAliases },
                );
                if (!perm.allowed) continue;
                if (safeVal) {
                    const red = redactTextForPerspective(safeVal, restrictedPov, { knownPeople: guardPeople, povAliases: guardAliases });
                    if (!red.allowed) continue;
                    safeVal = red.text;
                }
            }
            if (!safeVal) continue;
            validNodes.push({ ...n, _safeVal: safeVal, _hasFloor: hasFloor, _floor: hasFloor ? fl : null });
        }
        if (validNodes.length < 2) continue;
        const totalScore = matchScore + Math.min(2, validNodes.length * 0.4);
        if (totalScore > bestMatchScore) {
            bestMatchScore = totalScore;
            bestChain = { chain, validNodes, restrictedPov, guardPeople, guardAliases };
        }
    }

    if (!bestChain) return null;

    const { chain, validNodes, restrictedPov, guardPeople, guardAliases } = bestChain;
    // Deduplicate consecutive identical values while keeping chronological trajectory (max 5 stages)
    const compactSteps = [];
    for (const n of validNodes) {
        const rawText = String(n._safeVal || n.value || n.evidenceSnippet || '').replace(/\s+/g, ' ').trim();
        if (!rawText) continue;
        const val = milestoneCopy(rawText, n._hasFloor ? n._floor : null)
            .replace(/^(?:【\s*)?(?:第\s*\d+\s*楼|#\d+)(?:\s*】)?[\s：:，,、-]*/g, '')
            .replace(/\s+/g, ' ')
            .trim() || rawText;
        const clipped = val.length > 52 ? `${val.slice(0, 52)}…` : val;
        if (compactSteps.length && compactSteps[compactSteps.length - 1].val === clipped) continue;
        const stageTag = n.isTerminalCancel
            ? '已取消'
            : (n.nature === FACT_NATURES.CURRENT_STATE
                ? '现状'
                : (compactSteps.length === 0 ? '最初' : '经手/变化'));
        const rawStoryTime = String(n.storyTime || '').trim();
        const cleanTime = /^(?:第\s*\d+\s*楼|#\d+)$/.test(rawStoryTime) ? '' : rawStoryTime;
        const timeLabel = cleanTime || (compactSteps.length === 0 ? '早先' : '后来');
        // NEVER embed OOC `源#N` or `第N楼` in RP prompt text; floor provenance stays on `sourceFloors` metadata.
        compactSteps.push({
            floor: n._hasFloor ? n._floor : null,
            val: clipped,
            line: `${stageTag}（${timeLabel}）：${clipped}`,
        });
    }
    if (compactSteps.length < 2) return null;

    const keptSteps = compactSteps.length <= 5
        ? compactSteps
        : [compactSteps[0], ...compactSteps.slice(-4)];
    const sourceFloors = keptSteps.map(s => s.floor).filter(Number.isInteger);
    const latestFloor = sourceFloors.length ? Math.max(...sourceFloors) : 0;
    const summaryText = `[整理摘要·可追溯状态链，非角色原话] ${chain.entityName}：${keptSteps.map((s, idx) => `${idx + 1}) ${s.line}`).join(' → ')}`;
    if (restrictedPov) {
        const finalCheck = isAllowedForPerspective({ text: summaryText }, restrictedPov, { knownPeople: guardPeople, povAliases: guardAliases });
        if (!finalCheck.allowed) return null;
    }

    return {
        id: `adaptive-state-chain:${chain.entityKey || chain.entityName}`,
        sourceGroup: `state-chain:${chain.entityKey || chain.entityName}`,
        kind: 'summary',
        isDerivedStateChain: true,
        isSavedSummary: false,
        isFactMilestone: false,
        role: 'memory',
        messageId: latestFloor,
        sourceMessageIds: sourceFloors,
        title: `状态演进链（整理摘要）：${chain.entityName}`,
        summaryTitle: `状态演进链（整理摘要）：${chain.entityName}`,
        summaryText,
        bodyText: '',
        text: summaryText,
        preview: summaryText.slice(0, 220),
        rerankScore: 0.86,
        score: 0.86,
        hybridScore: 0.86,
        embeddingScore: 0,
        similarity: 0,
        lexicalEvidence: true,
        temporalGrounded: true,
        temporalPriorityBucket: 2,
        temporalRole: 'evolution_chain',
        temporalTag: '状态链摘要',
        decisionReason: `整理自 ${sourceFloors.length} 个有效状态节点的紧凑演进链`,
    };
}

/**
 * Dynamic slot & evidence competition (3C-2.3):
 * Promotes complementary multi-stage / cause-effect / distinct-question evidence and penalizes
 * near-duplicate copies of the same fact cluster using marginal information gain and cost efficiency.
 * Never mutates input objects and never promotes false-premise or weak-only items.
 */
export function applyAdaptiveSlotCompetition({
    groups = [],
    queryProfile = null,
    needAssessment = null,
    threshold = 0.45,
    ablation = {},
} = {}) {
    if (ablation?.disableSlotCompetition || !Array.isArray(groups) || groups.length <= 1) {
        return { groups, competitionNotes: [] };
    }

    const qTerms = new Set(tokenizeBm25Text(queryProfile?.evidenceQuery || queryProfile?.effectivePrimaryText || '', { scrub: true, includeShortUnigrams: false }));
    const subQuestionTermSets = (queryProfile?.distinctQuestions || []).map(q =>
        new Set(tokenizeBm25Text(q, { scrub: true, includeShortUnigrams: false })),
    );

    const isShortEchoUserQuestion = g => {
        if (!g || g.role !== 'user' || g.isSavedSummary || g.isFactMilestone || g.isDerivedStateChain) return false;
        if (g.graphRelation || g.causalHit) return false;
        const rawBody = String(g.bodyText || g.text || '').trim();
        if (!rawBody || rawBody.length > 95) return false;
        // Pure short question or re-ask directive (no multi-sentence factual narration)
        if (/[。！!].{10,}/.test(rawBody)) return false;
        return /[?？]\s*$/.test(rawBody)
            || /(?:是多少|是什么|在哪|是谁|原话|再看一遍|再调出来|重新调出来|再确认|核实一下|核对一下|quote|exact\s+words|もう一度)/i.test(rawBody);
    };

    const remaining = groups.map((g, idx) => {
        const echoQ = isShortEchoUserQuestion(g);
        const effGroup = echoQ
            ? (() => {
                const rawSc = Number(g?.rerankScore ?? g?.score ?? 0);
                const pen = Number(Math.min(0.40, rawSc * 0.50).toFixed(4));
                return { ...g, rerankScore: pen, score: pen, hybridScore: pen, isEchoQuestion: true };
            })()
            : g;
        const text = `${effGroup?.bodyText || ''} ${effGroup?.summaryText || ''} ${effGroup?.text || ''}`;
        const toks = new Set(tokenizeBm25Text(text, { scrub: true, includeShortUnigrams: false }));
        const matchedQ = new Set();
        for (const t of qTerms) if (toks.has(t)) matchedQ.add(t);
        const subQHits = subQuestionTermSets.map(set => {
            let c = 0;
            for (const t of set) if (toks.has(t)) c++;
            return set.size ? c / set.size : 0;
        });
        const renderedLen = Math.max(80, String(effGroup?.bodyText || effGroup?.summaryText || effGroup?.text || '').length);
        return {
            idx,
            group: effGroup,
            echoQ,
            floor: floorOfGroup(effGroup),
            toks,
            matchedQ,
            subQHits,
            renderedLen,
            baseScore: Number(effGroup?.rerankScore ?? effGroup?.score ?? 0),
            bucket: Number(effGroup?.temporalPriorityBucket || 0),
        };
    });

    const ordered = [];
    const coveredQTerms = new Set();
    const coveredFloors = [];
    const coveredRoles = new Set();
    const coveredSubQs = new Set();
    const competitionNotes = [];

    // Greedy submodular selection over top candidates (bounded to first 24 groups for O(1) speed!)
    const headCount = Math.min(24, remaining.length);
    const pool = remaining.slice(0, headCount);
    const tail = remaining.slice(headCount);
    const usedMask = new Array(pool.length).fill(false);

    for (let step = 0; step < pool.length; step++) {
        let bestIdx = -1;
        let bestUtility = -Infinity;
        let bestNote = '';

        for (let i = 0; i < pool.length; i++) {
            if (usedMask[i]) continue;
            const item = pool[i];
            const g = item.group;

            // Keep false-premise downgraded, suppressed, and deduped-recent items strictly below fresh strong evidence!
            if (g?.falsePremiseDowngraded) {
                const u = item.baseScore - 2.0;
                if (u > bestUtility) { bestUtility = u; bestIdx = i; bestNote = 'false_premise_penalized'; }
                continue;
            }

            let utility = item.baseScore + (item.bucket >= 2 ? 0.35 : item.bucket === 1 ? 0.16 : item.bucket < 0 ? -0.45 : 0);
            if (g?.isDerivedStateChain) utility += 0.22;
            if (g?.dedupedRecent) utility -= 0.24;

            // Short pure echo user-questions that scrolled out of the recent window are already down-weighted
            // in `remaining` and receive an extra utility penalty so they NEVER steal Slot #1 from answer prose!
            if (item.echoQ) utility -= 0.45;

            // Marginal information gain on query terms
            let newQCount = 0;
            for (const t of item.matchedQ) if (!coveredQTerms.has(t)) newQCount++;
            const marginalGain = item.matchedQ.size > 0 ? (newQCount / item.matchedQ.size) : 0;
            utility += marginalGain * 0.14;

            // Complementarity bonus for distinct temporal roles (origin vs intermediate vs current)
            const hasDistinctRole = Boolean(g?.temporalRole && !coveredRoles.has(g.temporalRole) && item.bucket >= 1);
            if (hasDistinctRole) utility += 0.14;

            // Complementarity bonus for covering an uncovered sub-question in multi-question turns
            // (ensures dual-event questions like "A开启方式，以及B落到谁手里？" reserve a slot for BOTH independent events!)
            let coversNewSubQ = false;
            for (let sq = 0; sq < item.subQHits.length; sq++) {
                if (!coveredSubQs.has(sq) && item.subQHits[sq] >= 0.25) {
                    coversNewSubQ = true;
                    break;
                }
            }
            if (coversNewSubQ) {
                utility += item.baseScore >= threshold * 0.68 ? 0.38 : 0.18;
            }

            // Redundancy penalty for adjacent/duplicate cluster repeating already covered content
            let redundant = false;
            if (ordered.length > 0 && item.floor !== null && !hasDistinctRole && !coversNewSubQ) {
                const nearCovered = coveredFloors.some(cf => Math.abs(cf - item.floor) <= 1);
                if (nearCovered && marginalGain < 0.30 && !g?.causalHit && !g?.graphRelation) {
                    utility -= 0.22;
                    redundant = true;
                } else {
                    // Check token Jaccard overlap with already-placed hits to avoid duplicate copies of same fact
                    for (let p = 0; p < Math.min(ordered.length, 4); p++) {
                        const prevItem = ordered[p];
                        if (!prevItem.toks.size || !item.toks.size) continue;
                        let inter = 0;
                        for (const t of item.toks) if (prevItem.toks.has(t)) inter++;
                        const overlap = inter / Math.min(item.toks.size, prevItem.toks.size);
                        if (overlap >= 0.72 && !hasDistinctRole) {
                            utility -= 0.18;
                            redundant = true;
                            break;
                        }
                    }
                }
            }

            // Mild cost-efficiency adjustment for compact summaries/milestones vs sprawling low-gain prose
            if (needAssessment?.level === MEMORY_NEED_LEVELS.CURRENT_STATE_PATCH && item.renderedLen > 700 && marginalGain < 0.35) {
                utility -= 0.06;
            }

            if (utility > bestUtility) {
                bestUtility = utility;
                bestIdx = i;
                bestNote = redundant ? 'redundancy_penalized'
                    : hasDistinctRole ? `distinct_role:${g.temporalRole}`
                    : coversNewSubQ ? 'distinct_subquestion'
                    : newQCount > 0 ? `new_terms:${newQCount}` : 'base_rank';
            }
        }

        if (bestIdx < 0) break;
        usedMask[bestIdx] = true;
        const chosen = pool[bestIdx];
        if (bestNote === 'distinct_subquestion' && chosen.group) {
            chosen.group = { ...chosen.group, subQuestionCovered: true };
        }
        ordered.push(chosen);
        for (const t of chosen.matchedQ) coveredQTerms.add(t);
        if (chosen.floor !== null) coveredFloors.push(chosen.floor);
        if (chosen.group?.temporalRole) coveredRoles.add(chosen.group.temporalRole);
        for (let sq = 0; sq < chosen.subQHits.length; sq++) {
            if (chosen.subQHits[sq] >= 0.25) coveredSubQs.add(sq);
        }
        if (ordered.length <= 8) {
            competitionNotes.push({
                floor: chosen.floor,
                id: chosen.group?.id || '',
                utility: Number(bestUtility.toFixed(4)),
                note: bestNote,
            });
        }
    }

    return {
        groups: [...ordered.map(x => x.group), ...tail.map(x => x.group)],
        competitionNotes,
    };
}

// Pure orchestration stage helpers extracted from `retrieveVectorMemoryHits`
// (`core/story/features/vector-memory-service.js`) to keep the main async recall pipeline
// concise, readable, and modular with <= 9 named input fields per stage.
// Pure: no DOM, no network, no host persistence; 0 behavior drift.

import { latestUserLines } from './query-split.js';
import { groupRecallCandidates, recallLimits, recallTextEvidence } from './recall-plan.js';
import { fuseDirectoryWithHybridCandidates } from '../hierarchy/joint-fusion.js';
import { buildAdaptiveSkipDiagnostics } from './recall-query-stage.js';
import {
    analyzeMultiTurnQuery,
    applyAdaptiveSlotCompetition,
    assessPostRetrievalNeed,
    assessPreRetrievalMemoryNeed,
    computeAdaptiveBudget,
    evaluateFalsePremiseDefense,
} from '../adaptive/index.js';
import {
    buildAutoRecallCacheEntry,
    buildRecallDisplayDiagnostics,
    buildTraceableChainIfNeeded,
} from './recall-budget-stage.js';

export function createInitialRecallTimings() {
    return {
        scopeValidityMs: 0,
        indexCheckMs: 0,
        sourceFilterMs: 0,
        queryBuildMs: 0,
        bm25Ms: 0,
        pprMs: 0,
        hierarchyMs: 0,
        fusionMs: 0,
        rerankMs: 0,
        causalMs: 0,
        temporalMs: 0,
        planAndSceneMs: 0,
        totalMs: 0,
    };
}

export function createGraphFunnelBase(enabled) {
    return {
        enabled: Boolean(enabled),
        graphHitCount: 0,
        graphRelationHitCount: 0,
        candidateKeptCount: 0,
        candidateKeepRate: 0,
        groupKeptCount: 0,
        injectedCount: 0,
        droppedByBudgetCount: 0,
        droppedOtherCount: 0,
        groupInjectionRate: 0,
        injectionRate: 0,
        recordInjectionRate: 0,
        budgetDropRate: 0,
        pprExclusiveCandidateCount: 0,
        pprExclusiveInjectedCount: 0,
        pprExclusiveRate: 0,
        pprMs: 0,
    };
}

/**
 * Checks whether a cached reroll auto-recall entry is still valid under the current turn scope.
 */
export function evaluateAutoRecallCacheHit({ cached, autoInput, turnScope, hasRecords }) {
    if (!cached || !autoInput) return { hit: false };
    const cachedSceneValid = !Array.isArray(cached?.plan?.lastHits) || cached.plan.lastHits.every(h =>
        !h?.isSceneReadback || turnScope.validateRecallRecord(h, { allowRecent: false }).valid,
    );
    const cacheScopeMatches = Boolean(
        cached.inputKey === autoInput.inputKey
        && cachedSceneValid
        && (!cached.historyAnchor || cached.historyAnchor === autoInput.historyAnchor)
        && (!cached.chatIdentity || !autoInput.chatIdentity || cached.chatIdentity === autoInput.chatIdentity)
        && (!cached.cleaningKey || cached.cleaningKey === autoInput.cleaningKey),
    );
    if (!cacheScopeMatches || !(cached.skippedByGateOrWindow || hasRecords)) {
        return { hit: false };
    }
    return {
        hit: true,
        skipped: Boolean(cached.skippedByGateOrWindow),
        meta: cached.meta || {},
    };
}

/**
 * Restores cached recall metadata fields onto `state.vectorMemory`.
 */
export function restoreCachedRecallMeta(vectorMemory, meta = {}) {
    vectorMemory.lastQuery = meta.lastQuery || '';
    vectorMemory.lastQueries = Array.isArray(meta.lastQueries) ? [...meta.lastQueries] : [];
    vectorMemory.lastRewriteIntent = meta.lastRewriteIntent || '';
    vectorMemory.lastInferredKeywords = Array.isArray(meta.lastInferredKeywords) ? [...meta.lastInferredKeywords] : [];
    vectorMemory.lastFactsKeywords = Array.isArray(meta.lastFactsKeywords) ? [...meta.lastFactsKeywords] : [];
    vectorMemory.lastFactsFloors = Array.isArray(meta.lastFactsFloors) ? [...meta.lastFactsFloors] : [];
    vectorMemory.lastEmbeddingCandidates = Array.isArray(meta.lastEmbeddingCandidates) ? meta.lastEmbeddingCandidates : [];
    vectorMemory.lastRerankCandidates = Array.isArray(meta.lastRerankCandidates) ? meta.lastRerankCandidates : [];
    vectorMemory.lastHierarchyDiagnostics = meta.lastHierarchyDiagnostics ? { ...meta.lastHierarchyDiagnostics } : null;
    vectorMemory.lastTemporalDiagnostics = meta.lastTemporalDiagnostics ? { ...meta.lastTemporalDiagnostics } : null;
    vectorMemory.lastAdaptiveDiagnostics = meta.lastAdaptiveDiagnostics ? { ...meta.lastAdaptiveDiagnostics } : null;
    vectorMemory.lastRecallTimings = meta.lastRecallTimings ? { ...meta.lastRecallTimings } : null;
}

/**
 * Computes active-turn seed text and scoped fact hints (keywords, floors, causal links, named cards).
 */
export function resolveTurnFactsHints({ explicitQuery, recentSeedText, recentMessages, facts, turnScope }) {
    const out = {
        factsKeywords: [],
        factsFloors: [],
        factsCausalFloors: [],
        factsCausalLinks: [],
        factsNamed: [],
        recentUserLines: [],
        recentBeforeLines: [],
        primaryUserLine: '',
        recentSeedText: String(recentSeedText || explicitQuery || '').trim(),
    };
    const { lines, before } = latestUserLines(recentMessages);
    out.recentUserLines = lines;
    out.recentBeforeLines = before;
    const newestLine = lines.length ? String(lines[lines.length - 1] || '').trim() : '';
    out.primaryUserLine = newestLine.replace(/[\s\p{P}\p{S}]/gu, '').length >= 2
        ? newestLine
        : lines.join('\n').trim();

    const effectiveLine = String(explicitQuery || '').trim() || out.primaryUserLine;
    let effectiveSeed = String(explicitQuery || '').trim();
    if (!effectiveSeed) {
        if (out.primaryUserLine) {
            const lastBefore = before.length ? String(before[before.length - 1] || '').trim() : '';
            const isShortQ = out.primaryUserLine.replace(/[\s\p{P}\p{S}]/gu, '').length <= 14 && /[?？]$/.test(out.primaryUserLine);
            const lastBeforeIsShortWait = lastBefore.length > 0 && lastBefore.replace(/[\s\p{P}\p{S}]/gu, '').length <= 16
                && /^(?:[我她他])?(?:抬头|抬起头|低头|低下头|看着|望着|盯着|笑了笑|点点头|摇摇头|沉默|轻轻|默默|静静)/.test(lastBefore);
            const extraBefore = (isShortQ && lastBeforeIsShortWait && before.length >= 2)
                ? String(before[before.length - 2] || '').trim()
                : '';
            effectiveSeed = [extraBefore, lastBefore, out.primaryUserLine].filter(Boolean).join('\n') || out.recentSeedText;
        } else {
            effectiveSeed = out.recentSeedText;
        }
    }
    out.recentSeedText = effectiveSeed;

    const hints = facts.getHints
        ? facts.getHints(effectiveSeed, {
            line: effectiveLine,
            visible: (explicitQuery ? [...lines, ...before] : before).join('\n'),
            scopedFacts: facts.scopedFacts,
        }) || {}
        : { keywords: facts.getKeywords(effectiveSeed) };

    out.factsKeywords = facts.unique(hints.keywords || []);
    out.factsFloors = [...new Set((hints.floors || []).filter(fl => Number.isInteger(fl) && turnScope.isFloorAllowedForRecall(fl) && !turnScope.isFloorRecentVisible(fl)))];
    out.factsCausalFloors = [...new Set((hints.causalFloors || []).filter(fl => Number.isInteger(fl) && turnScope.isFloorAllowedForRecall(fl) && !turnScope.isFloorRecentVisible(fl)))];
    out.factsCausalLinks = (Array.isArray(hints.causalLinks) ? hints.causalLinks : [])
        .map(link => {
            const triggerFloors = (link?.triggerFloors || []).filter(fl => Number.isInteger(fl) && turnScope.isFloorInLiveScope(fl));
            const originFloors = (link?.originFloors || []).filter(fl => Number.isInteger(fl) && turnScope.isFloorAllowedForRecall(fl) && !turnScope.isFloorRecentVisible(fl));
            return triggerFloors.length && originFloors.length ? { ...link, triggerFloors, originFloors } : null;
        })
        .filter(Boolean);
    out.factsNamed = (Array.isArray(hints.named) ? hints.named : [])
        .map(item => {
            const floors = (item?.floors || []).filter(fl => Number.isInteger(fl) && turnScope.isFloorAllowedForRecall(fl) && !turnScope.isFloorRecentVisible(fl));
            return floors.length ? { ...item, floors } : null;
        })
        .filter(Boolean);
    return out;
}

/**
 * Selects hybrid candidates (plus optional PPR-off baseline and remote-semantic empty fallback),
 * resolves the effective evidence query/context, and annotates lexical/vector/PPR-exclusive flags.
 */
export function runHybridFusionAndEvidenceStage({
    lexicallyScored,
    queries,
    keywords,
    hybrid,
    evidenceCtx,
    recallCtx,
    graphFunnelBase,
}) {
    const {
        selectHybridCandidates,
        preparedLexicalIndex,
        useRemoteSemantic,
        embeddingThreshold,
        rerankCandidateCount,
        keywordBoost,
        effectiveGraphWeight,
        limits,
    } = hybrid;
    const hybridOptions = {
        lexicalIndex: preparedLexicalIndex,
        precomputedLexical: true,
        isLocalPseudoVector: !useRemoteSemantic,
        embeddingThreshold: useRemoteSemantic ? embeddingThreshold : Infinity,
        ...(!useRemoteSemantic ? { semanticWeight: 0, lexicalWeight: 1 } : {}),
        candidateCount: rerankCandidateCount,
        keywordBoost,
    };
    let embeddingCandidates = selectHybridCandidates(lexicallyScored, queries, keywords, {
        ...hybridOptions,
        graphWeight: effectiveGraphWeight,
    });
    let baselineCandidates = null;
    let baselineIds = null;
    if (effectiveGraphWeight > 0 && graphFunnelBase.graphHitCount > 0) {
        baselineCandidates = selectHybridCandidates(lexicallyScored, queries, keywords, {
            ...hybridOptions,
            graphWeight: 0,
            ignoreGraph: true,
        });
        baselineIds = new Set(baselineCandidates.map(item => item.id));
    }
    if (!embeddingCandidates.length && useRemoteSemantic) {
        const recentVisibleIds = recallCtx.getRecentVisibleIds();
        const fallbackCandidates = lexicallyScored.filter(item => item.isHidden || item.externalImport || item.carriedOver || !recentVisibleIds.has(Number(item.messageId)));
        if (fallbackCandidates.length) {
            embeddingCandidates = selectHybridCandidates(fallbackCandidates, queries, keywords, {
                lexicalIndex: recallCtx.getLexicalIndex(),
                precomputedLexical: true,
                isLocalPseudoVector: false,
                embeddingThreshold: 0,
                candidateCount: rerankCandidateCount,
                keywordBoost,
                graphWeight: effectiveGraphWeight,
            });
        }
    }

    const {
        factsState,
        recentUserLines,
        recentBeforeLines,
        adaptiveEnabled,
        adaptiveQueryProfile,
        explicitQuery,
        weighted,
        recentSeedText,
        factsKeywords,
        configuredTriggers,
        sceneEntities,
    } = evidenceCtx;
    const cardClues = (factsState?.cards || []).flatMap(card => [
        ...(card.kind === 'person' ? [card.name, ...(card.aliases || [])] : []),
        ...(card.triggers || []),
    ]);
    const newestUserLine = recentUserLines.length ? String(recentUserLines[recentUserLines.length - 1] || '').trim() : '';
    const primaryUserQuery = newestUserLine.replace(/[\s\p{P}\p{S}]/gu, '').length >= 2
        ? newestUserLine
        : recentUserLines.join('\n');
    const bridgedNonAdaptiveQuery = (!adaptiveEnabled && !explicitQuery && primaryUserQuery
        && primaryUserQuery.replace(/[\s\p{P}\p{S}]/gu, '').length <= 14
        && /[?？]$/.test(primaryUserQuery)
        && weighted.find(q => q && q.weight === 0.78 && q.text && q.text !== primaryUserQuery)?.text) || '';
    const evidenceQuery = (adaptiveEnabled && adaptiveQueryProfile?.evidenceQuery)
        ? adaptiveQueryProfile.evidenceQuery
        : (String(explicitQuery || '').trim() || bridgedNonAdaptiveQuery || primaryUserQuery || recentSeedText);
    const effectiveRecentContext = (adaptiveEnabled && adaptiveQueryProfile)
        ? adaptiveQueryProfile.recentContextForSelection
        : (String(explicitQuery || '').trim() ? '' : recentBeforeLines.slice(-2).join('\n'));
    const evidence = recallTextEvidence(evidenceQuery, [...factsKeywords, ...configuredTriggers, ...cardClues, ...sceneEntities]);
    const semanticMinimum = Math.max(embeddingThreshold, limits.threshold, 0.32);

    for (const candidate of embeddingCandidates) {
        candidate.lexicalEvidence = evidence.matches(candidate);
        candidate.vectorEvidence = useRemoteSemantic && evidence.hasTopic && candidate.embeddingScore >= semanticMinimum;
        if (baselineIds && (Number(candidate.graphScore || 0) > 0 || candidate.graphRelation) && !baselineIds.has(candidate.id)) {
            candidate.pprExclusive = true;
        }
    }

    return {
        embeddingCandidates,
        baselineCandidates,
        primaryUserQuery,
        evidenceQuery,
        effectiveRecentContext,
        evidence,
        semanticMinimum,
    };
}

export function buildHierarchyRebuildPendingDiag(stats) {
    return {
        enabled: true,
        ready: false,
        stats,
        buildMode: 'rebuild_in_progress',
        buildMs: 0,
        searchMs: 0,
        matchedChapters: [],
        matchedScenes: [],
        candidateFloors: [],
        filteredOutCount: 0,
        filteredReasons: {},
        skipReason: 'rebuild_in_progress',
        fusionStats: { directoryInputCount: 0, corroboratedCount: 0, injectedNewCandidateCount: 0, droppedByStageCap: 0, droppedByScope: 0, droppedUnmatched: 0 },
        plannedInjectedCount: 0,
        plannedExclusiveInjectedCount: 0,
        actualInjectedCount: 0,
        actualExclusiveInjectedCount: 0,
        droppedByBudgetCount: 0,
        droppedByLimitCount: 0,
    };
}

/**
 * Fuses hierarchical directory hits into the hybrid candidate list and constructs hierarchy diagnostics.
 */
export function fuseDirectorySearchStage({
    dirRes,
    syncRes,
    baseCandidates,
    lexicallyScored,
    turnScope,
    limits,
    evidenceCtx,
}) {
    let fusionStats = {
        directoryInputCount: dirRes.candidates.length,
        corroboratedCount: 0,
        injectedNewCandidateCount: 0,
        droppedByStageCap: 0,
        droppedByScope: 0,
        droppedUnmatched: 0,
    };
    let nextCandidates = baseCandidates;
    let preHierarchyGroups = null;
    if (dirRes.candidates.length > 0) {
        const fused = fuseDirectoryWithHybridCandidates({
            baseCandidates,
            allRecallRecords: lexicallyScored,
            directoryCandidates: dirRes.candidates,
            scope: turnScope,
            candidateLimit: limits.rerankCandidateCount,
            graphWeight: limits.effectiveGraphWeight,
            hasRemoteEmbedding: evidenceCtx.useRemoteSemantic,
        });
        fusionStats = fused.stats;
        for (const cand of fused.candidates) {
            if (cand.lexicalEvidence === undefined) cand.lexicalEvidence = evidenceCtx.evidence.matches(cand);
            if (cand.vectorEvidence === undefined) {
                cand.vectorEvidence = evidenceCtx.useRemoteSemantic && evidenceCtx.evidence.hasTopic && cand.embeddingScore >= evidenceCtx.semanticMinimum;
            }
        }
        nextCandidates = fused.candidates;
        preHierarchyGroups = baseCandidates;
    }
    const hierarchyDiagBase = {
        enabled: true,
        stats: syncRes.stats,
        buildMode: syncRes.mode,
        buildMs: syncRes.stats.lastBuildMs,
        ...dirRes.diagnostics,
        fusionStats,
        plannedInjectedCount: 0,
        plannedExclusiveInjectedCount: 0,
        actualInjectedCount: 0,
        actualExclusiveInjectedCount: 0,
        droppedByBudgetCount: 0,
        droppedByLimitCount: 0,
    };
    return { embeddingCandidates: nextCandidates, preHierarchyGroups, hierarchyDiagBase };
}

/**
 * Updates PPR funnel candidate metrics, groups main/baseline/preHierarchy candidates,
 * and prepares remote cross-encoder rerank query + document slices.
 */
export function assembleGroupedCandidatesStage({
    candidates,
    recallCtx,
    evidenceCtx,
    graphFunnelBase,
    rerankCtx,
    queries,
}) {
    const { embeddingCandidates, baselineCandidates, preHierarchyGroups } = candidates;
    const { recallRecords, bodies, savedFloorSummaries, rerankCandidateCount, vectorMemory } = recallCtx;
    const { evidence, evidenceQuery, useRemoteSemantic, semanticMinimum } = evidenceCtx;

    const graphCandidates = embeddingCandidates.filter(item => Number(item.graphScore || 0) > 0 || item.graphRelation);
    graphFunnelBase.candidateKeptCount = graphCandidates.length;
    graphFunnelBase.candidateKeepRate = graphFunnelBase.graphHitCount > 0
        ? Number((graphFunnelBase.candidateKeptCount / graphFunnelBase.graphHitCount).toFixed(3))
        : 0;
    graphFunnelBase.pprExclusiveCandidateCount = graphCandidates.filter(item => item.pprExclusive === true).length;

    const groups = groupRecallCandidates(embeddingCandidates, recallRecords, bodies, rerankCandidateCount, vectorMemory, queries, { savedFloorSummaries, directQuery: evidenceQuery });
    let baselineGroups = null;
    if (baselineCandidates) {
        for (const cand of baselineCandidates) {
            cand.lexicalEvidence = evidence.matches(cand);
            cand.vectorEvidence = useRemoteSemantic && evidence.hasTopic && cand.embeddingScore >= semanticMinimum;
        }
        baselineGroups = groupRecallCandidates(baselineCandidates, recallRecords, bodies, rerankCandidateCount, vectorMemory, queries, { savedFloorSummaries, directQuery: evidenceQuery });
    }
    let preHierarchyGrouped = null;
    if (Array.isArray(preHierarchyGroups)) {
        preHierarchyGrouped = groupRecallCandidates(preHierarchyGroups, recallRecords, bodies, rerankCandidateCount, vectorMemory, queries, { savedFloorSummaries, directQuery: evidenceQuery });
    }
    graphFunnelBase.groupKeptCount = groups.filter(group => Number(group.graphScore || 0) > 0 || group.graphRelation).length;

    const { limits, explicitQuery, primaryUserLine, recentUserLines, unique, getClippedVectorText } = rerankCtx;
    const topN = Math.min(Math.max(16, Number.isFinite(limits.maxTotal) ? limits.maxTotal : 16), groups.length);
    const currentLine = (primaryUserLine || recentUserLines.join('\n')).trim();
    const rerankQuery = String(explicitQuery || '').trim()
        || (recentUserLines.length >= 2 && currentLine
            ? currentLine.slice(0, 1200)
            : unique([currentLine, ...queries.slice(0, 2)].filter(Boolean)).join('\n').slice(0, 1200));
    const docs = groups.slice(0, topN).map(group => getClippedVectorText(group.summaryText || group.bodyText || group.matchedText || group.text || '', 1200));

    return {
        groups,
        localGroups: groups,
        baselineGroups,
        preHierarchyGrouped,
        rerankQuery,
        docs,
    };
}

/**
 * Builds the standardized adaptive-skip diagnostics object shared across pre-need,
 * post-need, and recent-prose-covered early exits.
 */
export function buildAdaptiveSkipOutcome({
    reason,
    needReasons,
    falsePremise,
    turnDedupe,
    droppedGroups,
    adaptiveCtx,
    stageTimings,
}) {
    const { adaptiveQueryProfile, adaptivePreNeed, sceneContinuityRes, defaultVectorMemory, vectorMemory } = adaptiveCtx;
    const hardCaps = recallLimits({ ...defaultVectorMemory, ...vectorMemory });
    return buildAdaptiveSkipDiagnostics({
        adaptiveQueryProfile,
        adaptivePreNeed,
        sceneContinuityRes,
        hardCaps,
        skipReason: reason,
        needReasons,
        falsePremise,
        turnDedupe,
        ...(droppedGroups !== undefined ? { droppedGroups } : {}),
        stageTimings,
    });
}

/**
 * Runs adaptive scene continuity, multi-turn query profiling, entity topic inheritance,
 * and pre-retrieval need gating. Pure orchestration with 6 cohesive input groups.
 */
export function runAdaptivePreNeedStage({
    state,
    scope,
    queryCtx,
    factsCtx,
    stores,
    adaptiveConfig,
}) {
    const { preLex, sceneContinuityStore } = stores;
    const { dedupeScopeKey, liveChatLen, startHistoryAnchor, liveChatSnapshot, turnScope, explicitPov } = scope;
    const { explicitQuery, recentUserLines, recentBeforeLines, configuredTriggers, recallRecords, previewOnly } = queryCtx;
    const { scopedFactsState, sceneEntities, participantNames, factsKeywords, factsFloors, factsCausalFloors, factsNamed } = factsCtx;
    const { sceneContinuityEnabled, adaptiveAblation } = adaptiveConfig;

    if (recallRecords.length) preLex.sync(recallRecords);
    const sceneContinuityRes = sceneContinuityStore.evaluateTurnContinuity({
        state,
        scopeKey: dedupeScopeKey,
        chatLen: liveChatLen,
        historyAnchor: startHistoryAnchor,
        liveChat: liveChatSnapshot,
        recentUserLines,
        recentBeforeLines,
        scopedFacts: scopedFactsState,
        sceneEntities,
        participantNames,
        overlay: state.summaryOverlay || null,
        turnScope,
        lexicalIndex: preLex,
        isExplicit: Boolean(String(explicitQuery || '').trim()),
        previewOnly: Boolean(previewOnly),
        enabled: sceneContinuityEnabled,
    });
    const adaptiveQueryProfile = analyzeMultiTurnQuery({
        explicitQuery,
        recentUserLines,
        recentBeforeLines,
        scopedFacts: scopedFactsState,
        sceneEntities,
        lexicalIndex: preLex,
        perspective: explicitPov,
        sceneContinuity: sceneContinuityRes,
        ablation: adaptiveAblation,
    });
    // Merge inherited entity names/floors so BM25/PPR/Hierarchy resolve pronouns cleanly.
    if (adaptiveQueryProfile.topicInheritance?.inherited && adaptiveQueryProfile.inheritedEntities?.length) {
        for (const ent of adaptiveQueryProfile.inheritedEntities) {
            if (ent.name && !factsKeywords.includes(ent.name)) factsKeywords.push(ent.name);
            for (const fl of ent.floors || []) {
                if (Number.isInteger(fl) && turnScope.isFloorAllowedForRecall(fl) && !turnScope.isFloorRecentVisible(fl) && !factsFloors.includes(fl)) {
                    factsFloors.push(fl);
                }
            }
        }
    }
    const adaptivePreNeed = assessPreRetrievalMemoryNeed({
        queryProfile: adaptiveQueryProfile,
        recentBeforeLines,
        factsHints: { keywords: factsKeywords, floors: factsFloors, causalFloors: factsCausalFloors, named: factsNamed },
        configuredTriggers,
        recallRecords,
        lexicalIndex: preLex,
        sceneContinuity: sceneContinuityRes,
        ablation: adaptiveAblation,
    });
    return { sceneContinuityRes, adaptiveQueryProfile, adaptivePreNeed };
}

/**
 * Runs post-retrieval false-premise defense, post-need gate, cross-turn deduplication,
 * continuous adaptive budget, traceable state-chain build, and dynamic slot competition.
 */
export function runAdaptivePostSelectionStage({
    state,
    scope,
    groups,
    queryCtx,
    stores,
    adaptiveCtx,
}) {
    const {
        dedupeScopeKey,
        liveChatLen,
        startHistoryAnchor,
        excludeMessageId,
        turnScope,
        explicitPov,
        liveChat,
    } = scope;
    const {
        evidenceQuery,
        recentBeforeLines,
        factsCausalLinks,
        bodies,
        factsState,
        options,
    } = queryCtx;
    const { preparedLexicalIndex, turnDedupeStore } = stores;
    const {
        adaptiveQueryProfile,
        adaptivePreNeed,
        adaptiveAblation,
        temporalDiagBase,
        temporalGuard,
        temporalLedger,
        limits,
        defaultVectorMemory,
    } = adaptiveCtx;

    const fpRes = evaluateFalsePremiseDefense({
        queryProfile: adaptiveQueryProfile,
        candidates: groups,
        lexicalIndex: preparedLexicalIndex,
        factsCausalLinks,
        recentBeforeLines,
        ablation: adaptiveAblation,
    });
    let nextGroups = fpRes.candidates;

    const postNeed = assessPostRetrievalNeed({
        preNeed: adaptivePreNeed,
        queryProfile: adaptiveQueryProfile,
        groups: nextGroups,
        falsePremise: fpRes,
        temporalDiag: temporalDiagBase,
        threshold: limits.threshold,
        ablation: adaptiveAblation,
    });
    if (!postNeed.allowInject) {
        return { skipped: true, skipKind: 'post_need', reason: postNeed.reason, fpRes, postNeed, groups: nextGroups };
    }

    const dedupeRes = turnDedupeStore.applyDeduplication({
        state,
        scopeKey: dedupeScopeKey,
        chatLen: liveChatLen,
        historyAnchor: startHistoryAnchor,
        queryProfile: adaptiveQueryProfile,
        groups: nextGroups,
        bodies,
        liveChat,
        coreChat: options.coreChat,
        contextSize: options.contextSize ?? 0,
        excludeMessageId,
        visibilityChecked: Boolean(!adaptiveAblation.legacyTurnDedupe),
        recentVisibleText: recentBeforeLines.slice(-4).join('\n'),
        contextWindowMessages: state.vectorMemory.contextWindowMessages ?? defaultVectorMemory.contextWindowMessages,
        previewOnly: Boolean(options.previewOnly),
        ablation: adaptiveAblation,
    });
    nextGroups = dedupeRes.groups;

    if (dedupeRes.diagnostics?.allCoveredByRecentProse === true
        && !adaptiveQueryProfile.hasQuestionMark
        && !adaptiveQueryProfile.wantsVerbatimQuote
        && !adaptiveQueryProfile.explicitFollowUp) {
        return {
            skipped: true,
            skipKind: 'covered',
            reason: '近期可见正文已完整覆盖相关前情，本轮无需重复注入旧事。',
            fpRes,
            postNeed,
            dedupeRes,
            groups: nextGroups,
        };
    }

    const adaptiveBudget = computeAdaptiveBudget({
        needAssessment: adaptivePreNeed,
        queryProfile: adaptiveQueryProfile,
        groups: nextGroups,
        baseConfig: { ...defaultVectorMemory, ...state.vectorMemory },
        ablation: adaptiveAblation,
    });
    const chainStage = buildTraceableChainIfNeeded({
        adaptiveBudget,
        adaptiveAblation,
        temporalLedger,
        groups: nextGroups,
        turnScope,
        factsState,
        explicitPov,
        evidenceQuery,
        adaptiveQueryProfile,
        temporalGuard,
    });
    nextGroups = chainStage.groups;
    const compRes = applyAdaptiveSlotCompetition({
        groups: nextGroups,
        queryProfile: adaptiveQueryProfile,
        needAssessment: adaptivePreNeed,
        threshold: limits.threshold,
        ablation: adaptiveAblation,
    });
    nextGroups = compRes.groups.map((g, idx) => ({ ...g, adaptiveOrder: idx }));

    return {
        skipped: false,
        groups: nextGroups,
        fpRes,
        postNeed,
        dedupeRes,
        adaptiveBudget,
        stateChainBuilt: chainStage.stateChainBuilt,
        compRes,
    };
}

/**
 * Applies the finalized recall plan, stages cross-turn dedupe/scene continuity,
 * writes timing + display diagnostics, and populates the reroll auto-recall cache.
 */
export function commitRecallTurnResultStage({
    state,
    plan,
    scope,
    stores,
    diagnosticsCtx,
    timingCtx,
    options,
}) {
    const {
        dedupeScopeKey,
        liveChatLen,
        startHistoryAnchor,
        startChatIdentity,
        startCleaningKey,
        signature,
        queryScope,
        turnScope,
    } = scope;
    const {
        recallPlans,
        applyRecallPlan,
        turnDedupeStore,
        sceneContinuityStore,
        lastAutoRecallCache,
        buildDisplayRecallSnapshot,
        buildAutoRecallInputKey,
    } = stores;
    const {
        adaptiveEnabled,
        adaptiveQueryProfile,
        sceneContinuityEnabled,
        sceneContinuityRes,
        bodies,
        explicitQuery,
        fallbackReason,
        rewriteTimeoutNote,
        rerankNote,
        queries,
        requestState,
        recallRecords,
        groups,
    } = diagnosticsCtx;
    const { stageTimings, tPlan0, tRecallStart, nowMs, roundMs } = timingCtx;

    recallPlans.set(state, plan);
    applyRecallPlan(state, plan);
    const dedupeStagePayload = (adaptiveEnabled && adaptiveQueryProfile) ? {
        scopeKey: dedupeScopeKey,
        chatLen: liveChatLen,
        historyAnchor: startHistoryAnchor,
        queryProfile: adaptiveQueryProfile,
        hits: state.vectorMemory.lastHits,
        bodies,
    } : null;
    const sceneStagePayload = (adaptiveEnabled && adaptiveQueryProfile && sceneContinuityEnabled && sceneContinuityRes) ? {
        scopeKey: dedupeScopeKey,
        chatLen: liveChatLen,
        historyAnchor: startHistoryAnchor,
        isExplicit: adaptiveQueryProfile.isExplicit,
        threads: sceneContinuityRes.nextThreads || [],
    } : null;
    if (dedupeStagePayload && !options.previewOnly) {
        turnDedupeStore.stageTurn({ ...dedupeStagePayload, state });
        if (sceneStagePayload) {
            sceneContinuityStore.stageTurn({ ...sceneStagePayload, state });
        }
    }
    stageTimings.planAndSceneMs = roundMs(nowMs() - tPlan0);
    stageTimings.totalMs = roundMs(nowMs() - tRecallStart);
    state.vectorMemory.lastRecallTimings = stageTimings;
    if (state.vectorMemory.lastAdaptiveDiagnostics) {
        state.vectorMemory.lastAdaptiveDiagnostics.timings = { ...stageTimings };
    }
    state.vectorMemory.lastRecallSkippedReason = fallbackReason
        || (state.vectorMemory.lastHits.length || state.vectorMemory.lastVerificationNotices?.verbatimNotice
            ? rewriteTimeoutNote
            : (rewriteTimeoutNote ? `${rewriteTimeoutNote}没有找到够像的内容。` : '没有找到够像的内容。'));
    state.vectorMemory.lastRecallAt = new Date().toISOString();
    state.vectorMemory.lastRecallQuery = String(explicitQuery || '').trim();
    const diagnostics = buildRecallDisplayDiagnostics({
        queries,
        requestState,
        fallbackReason,
        queryMode: state.vectorMemory.queryMode,
        rerankNote,
        recallRecords,
        groups,
        selectedCount: state.vectorMemory.lastHits.length,
    });
    state.vectorMemory.lastDisplayRecall = buildDisplayRecallSnapshot(state, state.vectorMemory.lastHits, { diagnostics });
    if (!options.previewOnly && !explicitQuery && !fallbackReason && !rerankNote && !requestState.vectorMemory._rewriteFallback) {
        const cacheKey = buildAutoRecallInputKey(state, { ...queryScope, validityScope: turnScope, prefixSignature: signature });
        lastAutoRecallCache.set(state, buildAutoRecallCacheEntry({
            inputKey: cacheKey.inputKey,
            startHistoryAnchor,
            startChatIdentity,
            startCleaningKey,
            plan,
            state,
            dedupeStagePayload,
            sceneStagePayload,
            diagnostics,
        }));
    }
    return state.vectorMemory.lastHits;
}

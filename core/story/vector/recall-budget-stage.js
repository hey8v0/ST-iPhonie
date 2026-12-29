// Adaptive state-chain builder, plan payload assembly, and recall finalization helpers
// extracted from core/story/features/vector-memory-service.js (`retrieveVectorMemoryHits`).
import { buildTemporalStateLedger } from '../temporal/index.js';
import { buildTraceableStateChainCandidate } from '../adaptive/index.js';
import { perspectiveCacheKey } from '../shared/entity-match.js';

/**
 * Optionally builds a traceable compact state-chain candidate when adaptive budget prefers it.
 */
export function buildTraceableChainIfNeeded({
    adaptiveBudget,
    adaptiveAblation,
    temporalLedger,
    groups,
    turnScope,
    factsState,
    explicitPov,
    evidenceQuery,
    adaptiveQueryProfile,
    temporalGuard,
}) {
    if (!adaptiveBudget?.preferStateChain || adaptiveAblation?.disableStateChain) {
        return { groups, stateChainBuilt: false };
    }
    let effectiveLedger = temporalLedger;
    if (!effectiveLedger && groups.length) {
        try {
            const ledgerCandidates = groups.slice(0, 24).map(g => {
                if (!g || g.swipeKey) return g;
                const fl = Number(g.messageId);
                if (!Number.isInteger(fl) || fl < 0) return g;
                const info = turnScope?.sourceMessagesByFloor instanceof Map
                    ? turnScope.sourceMessagesByFloor.get(fl)
                    : (typeof turnScope?.getFloorInfo === 'function' ? turnScope.getFloorInfo(fl) : null);
                const liveVariant = String(info?.variantKey || '');
                return liveVariant ? { ...g, swipeKey: liveVariant } : g;
            });
            effectiveLedger = buildTemporalStateLedger({
                scopedFacts: factsState,
                candidateRecords: ledgerCandidates,
                perspective: explicitPov,
                queryText: evidenceQuery,
            });
        } catch { effectiveLedger = null; }
    }
    const chainCandidate = buildTraceableStateChainCandidate({
        ledger: effectiveLedger,
        queryProfile: adaptiveQueryProfile,
        scope: turnScope,
        temporalGuard,
        preferStateChain: true,
        ablation: adaptiveAblation,
    });
    if (chainCandidate) {
        return { groups: [chainCandidate, ...groups], stateChainBuilt: true };
    }
    return { groups, stateChainBuilt: false };
}

/**
 * Builds the active adaptive diagnostics base payload before `applyRecallPlan` finalizes injection counts.
 */
export function buildAdaptiveActiveDiagnostics({
    adaptiveQueryProfile,
    adaptivePreNeed,
    fpRes,
    postNeed,
    recallStrategy,
    modelSelectorDiag,
    sceneContinuityRes,
    dedupeRes,
    adaptiveBudget,
    stateChainBuilt,
    compRes,
}) {
    return {
        enabled: true,
        intent: adaptiveQueryProfile.temporalIntent?.primaryIntent || 'normal_rp',
        needLevel: adaptivePreNeed?.level || 'specific_event',
        needLabel: adaptivePreNeed?.label || '特定历史事件',
        needScore: adaptivePreNeed?.needScore ?? 0.6,
        shouldRecall: true,
        skipReason: '',
        needReasons: adaptivePreNeed?.reasons || [],
        primaryClues: adaptiveQueryProfile.primaryClues,
        weakClues: adaptiveQueryProfile.weakClues,
        topicInheritance: adaptiveQueryProfile.topicInheritance,
        falsePremise: { detected: fpRes.detected, reason: fpRes.reason, unseenTerms: fpRes.unseenTerms, downgradedCount: fpRes.downgradedCount },
        ambiguityStatus: postNeed.ambiguityStatus || 'clear',
        wantsVerbatimQuote: Boolean(adaptiveQueryProfile.wantsVerbatimQuote),
        recallStrategy: recallStrategy === 'summary_first' ? 'summary_first' : 'balanced',
        ...(modelSelectorDiag ? { modelSelector: modelSelectorDiag } : {}),
        sceneContinuity: sceneContinuityRes ? {
            enabled: sceneContinuityRes.enabled,
            active: sceneContinuityRes.active,
            discourseType: sceneContinuityRes.discourseType,
            threadCount: (sceneContinuityRes.nextThreads || []).length,
            suppressHeavyDump: Boolean(sceneContinuityRes.suppressHeavyDump),
            releasedReason: sceneContinuityRes.releasedReason || '',
        } : null,
        turnDedupe: dedupeRes.diagnostics,
        budget: {
            hardLimits: adaptiveBudget.hardLimits,
            targetLimits: adaptiveBudget.targetLimits || adaptiveBudget.hardLimits,
            granularityMode: adaptiveBudget.granularityMode,
            budgetRatio: adaptiveBudget.budgetRatio,
            sceneDepthCap: adaptiveBudget.sceneDepthCap,
            distinctClusters: adaptiveBudget.distinctClusters,
            reason: adaptiveBudget.reason,
        },
        stateChainBuilt,
        competitionNotes: compRes.competitionNotes,
    };
}

/**
 * Assembles the full recall plan object handed to `applyRecallPlan`.
 * Accepts 7 cohesive domain groups (candidates, diagnostics, controls, scope, query, causal, context).
 */
export function buildRecallPlanPayload({
    candidates = {},
    diagnostics = {},
    controls = {},
    scope = {},
    query = {},
    causal = {},
    context = {},
} = {}) {
    const { groups, localGroups, usedApiRerank, baselineGroups, preHierarchyGroups } = candidates;
    const { hierarchyDiagBase, temporalDiagBase, adaptiveDiagBase, graphFunnelBase } = diagnostics;
    const { temporalGuard, adaptiveEnabled, adaptiveAblation, adaptiveBudget, fallbackReason } = controls;
    const { signature, excludeMessageId, startHistoryAnchor, startChatIdentity, startCleaningKey, explicitPov, turnScope } = scope;
    const { evidenceQuery, effectiveRecentContext, sceneHasTopic, wantsOriginTiming, adaptiveQueryProfile } = query;
    const { factsCausalLinks, causalPool } = causal;
    const { rawScopedFacts, prePovPeople, options, state, liveChat, recallRecords, factsState } = context;
    return {
        groups,
        localGroups,
        usedApiRerank,
        baselineGroups,
        preHierarchyGroups,
        hierarchyDiagBase,
        temporalDiagBase,
        temporalGuard,
        adaptiveEnabled,
        adaptiveAblation,
        adaptiveBudget,
        adaptiveDiagBase,
        signature,
        allowedExcludeMessageId: excludeMessageId,
        historyAnchor: startHistoryAnchor,
        chatIdentity: startChatIdentity,
        cleaningKey: startCleaningKey,
        perspectiveKey: perspectiveCacheKey(explicitPov),
        validityScope: turnScope,
        fallback: !!fallbackReason,
        causalLinks: factsCausalLinks,
        causalPool,
        graphFunnelBase,
        sceneQueryText: evidenceQuery,
        sceneRecentContext: effectiveRecentContext,
        sceneHasTopic,
        wantsOriginTiming,
        quotedSnippets: Array.isArray(adaptiveQueryProfile?.quotedSnippets) ? [...adaptiveQueryProfile.quotedSnippets] : [],
        knownPeopleForVerify: [...new Set([
            ...(Array.isArray(rawScopedFacts?.cards) ? rawScopedFacts.cards.filter(c => c?.kind === 'person' && c?.name).map(c => c.name) : []),
            ...(Array.isArray(prePovPeople) ? prePovPeople : []),
        ])],
        nonPersonNamesForVerify: Array.isArray(rawScopedFacts?.cards)
            ? rawScopedFacts.cards.filter(c => c && c.kind !== 'person' && c.name).map(c => c.name)
            : [],
        includePlaintextTrace: options?.includePlaintextTrace === true,
        traceMeta: {
            requestId: `recall-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            observationLayer: options?.observationLayer || 'plugin_injection_payload',
            userFloorPolicy: {
                includeUser: state.vectorMemory?.includeUser === true,
                skippedUserFloorsCount: state.vectorMemory?.includeUser === true
                    ? 0
                    : liveChat.filter((m, idx) => m?.is_user && idx !== excludeMessageId && !turnScope.isFloorRecentVisible(idx)).length,
                note: state.vectorMemory?.includeUser === true
                    ? '已开启用户楼索引，历史用户消息纳入检索与状态追踪'
                    : '默认未开启用户楼索引（includeUser=false），历史用户楼不参与检索，如需采纳用户楼状态声明请显式开启',
            },
            sourcePresence: {
                totalIndexed: recallRecords.length,
                factCardsCount: Array.isArray(factsState?.cards) ? factsState.cards.length : 0,
                summariesCount: recallRecords.filter(r => r.kind === 'summary' && !r.isFactMilestone).length,
            },
            filteredBy: [
                ...(temporalGuard?.forbiddenFloors ? [...temporalGuard.forbiddenFloors].map(fl => ({ floor: fl, stage: 'perspective', reason: '受限视角过滤' })) : []),
                ...(temporalGuard?.suppressedFloors ? [...temporalGuard.suppressedFloors].map(fl => ({ floor: fl, stage: 'suppressed_rumor', reason: '已反驳传闻抑权' })) : []),
            ],
        },
        lastHits: null,
    };
}

/**
 * Builds the UI display diagnostics summary and reusable reroll cache snapshot after `applyRecallPlan`.
 */
export function buildRecallDisplayDiagnostics({ queries, requestState, fallbackReason, queryMode, rerankNote, recallRecords, groups, selectedCount }) {
    return {
        queries: queries.map(q => q.slice(0, 260)),
        rewrite: requestState.vectorMemory._rewriteFallback ? '原话与近况'
            : fallbackReason && !requestState.vectorMemory._modelUsed ? '本地检索'
            : queryMode === 'llm' ? '模型改写'
            : queryMode === 'local' ? '本地扩展' : '原话检索',
        ranking: rerankNote,
        indexedSummaries: recallRecords.filter(r => r.kind === 'summary' && !r.isFactMilestone && !['stage', 'epic'].includes(r.summaryType)).length,
        candidates: groups.filter(g => !g.isFactMilestone && !['stage', 'epic'].includes(g.summaryType) && g.summaryText).length,
        selected: selectedCount,
    };
}

export function buildAutoRecallCacheEntry({
    inputKey,
    startHistoryAnchor,
    startChatIdentity,
    startCleaningKey,
    plan,
    state,
    dedupeStagePayload,
    sceneStagePayload,
    diagnostics,
}) {
    return {
        inputKey,
        historyAnchor: startHistoryAnchor,
        chatIdentity: startChatIdentity,
        cleaningKey: startCleaningKey,
        plan: { ...plan, lastHits: state.vectorMemory.lastHits, allowedExcludeMessageId: null, validityScope: null },
        dedupeStage: dedupeStagePayload,
        sceneStage: sceneStagePayload,
        skippedByGateOrWindow: false,
        skippedReason: state.vectorMemory.lastRecallSkippedReason || '',
        meta: {
            diagnostics,
            lastQuery: state.vectorMemory.lastQuery,
            lastQueries: [...(state.vectorMemory.lastQueries || [])],
            lastRewriteIntent: state.vectorMemory.lastRewriteIntent,
            lastInferredKeywords: [...(state.vectorMemory.lastInferredKeywords || [])],
            lastFactsKeywords: [...(state.vectorMemory.lastFactsKeywords || [])],
            lastFactsFloors: [...(state.vectorMemory.lastFactsFloors || [])],
            lastEmbeddingCandidates: state.vectorMemory.lastEmbeddingCandidates || [],
            lastRerankCandidates: state.vectorMemory.lastRerankCandidates || [],
            lastHierarchyDiagnostics: state.vectorMemory.lastHierarchyDiagnostics ? { ...state.vectorMemory.lastHierarchyDiagnostics } : null,
            lastTemporalDiagnostics: state.vectorMemory.lastTemporalDiagnostics ? { ...state.vectorMemory.lastTemporalDiagnostics } : null,
            lastAdaptiveDiagnostics: state.vectorMemory.lastAdaptiveDiagnostics ? { ...state.vectorMemory.lastAdaptiveDiagnostics } : null,
            lastRecallTimings: state.vectorMemory.lastRecallTimings ? { ...state.vectorMemory.lastRecallTimings } : null,
        },
    };
}

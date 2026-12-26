import { resolveSearchEndpoint } from '../vector/search-endpoint.js';
import { embedSpaceKey, embedTexts, normalizeEmbedLimits } from '../../embed.js';
import { latestUserLines, splitRecallQueries } from '../vector/query-split.js';
import { shouldSkipRoutineRecall } from '../vector/recall-gate.js';
import { planStageInjection } from '../memory/stage-on-demand.js';
import { planMemoryBudget } from '../memory/injection-plan.js';
import { createEmbeddingCache, getEmbeddingCacheKey } from '../vector/embedding-cache.js';
import { runApiRequest } from '../shared/request-policy.js';
import { createBm25Index } from '../vector/bm25-index.js';
import { enrichHybridLexicalScores } from '../vector/hybrid-retrieval.js';
import { groupRecallCandidates, markNamedRecords, recallLimits, recallTextEvidence, selectRecallPlan } from '../vector/recall-plan.js';
import { buildCardSemanticText, runStoryPpr } from '../vector/ppr-graph.js';
import { allCardMilestones, effectiveFieldValue, effectiveMilestoneExcerpt, effectiveMilestoneText, factFields, isTimelineItemActive } from '../facts/model.js';
import { resolveFloorStoryTime, extractStoryTimeFromText } from '../facts/scene-frame.js';
import { milestoneCopy, milestoneTime, displayMilestoneHit } from '../vector/milestone-time.js';
import { recallStep } from '../vector/recall-step.js';
import { recallDisplayDetails } from '../vector/recall-plan.js';
import { vectorRuntimeFieldNames } from '../core/config-sync.js';
import { isMemoryCurrent, activeStoryCoverage, summaryItems, storyTimeContext } from '../memory/story-state.js';
import { resolveSummaryGraph, summarySourceFloors } from '../memory/summary-provenance.js';
import { buildSourceValidityScope, computeScopeStamp, isHiddenAllowed, resolveExcludedRerollFloorId } from '../memory/source-validity.js';
import { isRpVectorRecord, removeRpVectorCache } from '../vector/source-policy.js';
import { POST_REPLY_TAGS, stripPostReplyTags } from '../shared/text.js';
import {
    createEmptyDirectoryRuntime,
    markDirectoryFloorsDirty,
    summarizeDirectoryStats,
    syncHierarchyDirectory,
} from '../hierarchy/directory-index.js';
import { searchHierarchyDirectory } from '../hierarchy/directory-search.js';
import { fuseDirectoryWithHybridCandidates } from '../hierarchy/joint-fusion.js';
import {
    applyTemporalSelectionToGroups,
    buildGranularEpistemicState,
    buildTemporalStateLedger,
    computeForbiddenFloorsForPerspective,
    filterFactsForPerspective,
    filterSummariesForPerspective,
    HOST_LEAK_RISK_CHANNELS,
    isAllowedForPerspective,
    redactTextForPerspective,
} from '../temporal/index.js';
import { isRestrictedPerspective, perspectiveCacheKey, resolveExplicitPerspective, resolvePerspectivePeople } from '../shared/entity-match.js';
import {
    VERBATIM_QUOTE_RE,
    analyzeMultiTurnQuery,
    applyAdaptiveSlotCompetition,
    assessPostRetrievalNeed,
    assessPreRetrievalMemoryNeed,
    buildTraceableStateChainCandidate,
    computeAdaptiveBudget,
    createTurnDedupeStore,
    evaluateFalsePremiseDefense,
    selectEvidenceWithModel,
} from '../adaptive/index.js';
import {
    buildEventRecallProjections,
    inheritLiveProseEpistemic,
    syncSummaryOverlay,
} from '../veins/summary-events.js';
import { syncPlotVeinLinks, syncPlotVeinLinksAsync } from '../veins/plot-links.js';
import { createSceneContinuityStore } from '../delivery/scene-continuity.js';
import {
    composeStructuredLongMemory,
    detectPremiseAttributionCorrection,
    hasDirectQuoteOrSpeech,
    matchesVerbatimAnchorText,
    verifyVerbatimQuoteEvidence,
} from '../delivery/memory-expression.js';

const nowMs = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
const roundMs = value => Number(Math.max(0, Number(value) || 0).toFixed(2));

const sourceUpdatingMessage = '正文仍在更新，待稳定后自动刷新索引。';
class VectorSourceChanged extends Error {}


export function createVectorMemoryService({
    defaultVectorMemory,
    getState: ensureState,
    normalizeLineEndings,
    stripHtml,
    parseList,
    extractConfiguredTagBlocks,
    stripConfiguredTags,
    unique,
    getContext,
    getFallbackChat,
    toPlainPreview,
    normalizeCustomApiBaseUrl,
    getCustomChatCompletionsUrl,
    extractChatCompletionText,
    rewriteWithTavern,
    rewriteWithStory,
    recordRequest = () => {},
    parseVectorQueryRewritePayload,
    getClippedVectorText,
    computeHybridRerankScore,
    getMessageVariantKey,
    getHash,
    getActiveCoveredStageHashes,
    memoryStrategies,
    getActiveEpicMemoryBlocks,
    getInjectionSummaryPlan = null,
    getFiniteMessageIds,
    getSourceStart,
    getSourceEnd,
    getBlockTitle,
    getKindLabel,
    getBlockPlainText,
    blockTypes,
    saveState,
    compactEmbedding,
    createLocalEmbedding,
    getCustomEmbeddingsUrl,
    getCustomRerankUrl = baseUrl => getCustomEmbeddingsUrl(baseUrl).replace(/\/embeddings$/, '/rerank'),
    readVectorMemoryFieldsFromUi,
    syncInjection,
    renderWorkbenchScope,
    workbenchRenderScopes,
    toastr,
    cosineSimilarity,
    countKeywordHits,
    selectHybridCandidates,
    fetchImpl = globalThis.fetch,
    requestLog,
    // 剧情事实: (state, recentConversationText) => names of the cards it mentions, joined into the recall keywords.
    getFactsKeywords = () => [],
    // Or both hints at once: { keywords, floors, causalFloors, causalLinks, named }.
    getFactsHints = null,
    getFactsState = null,
    getUserName = null,
    getSceneEntities = null,
    getStageMemoryBlocks = null,
    auditStaleEvidence = null,
    // The floors this round leaves out of what it sends (send-trim): the model does not see them, so recall may bring them.
    getSkippedFloorIds = () => new Set(),
    getChatIdentity = () => '',
    getExcludeMessageId = () => null,
    formatApiFailure = response => `嵌入向量接口请求失败：${response.status} ${response.statusText}`,
    setTimer = globalThis.setTimeout,
    vectorSidecar = null,
    clearTimer = globalThis.clearTimeout,
    embeddingCache = createEmbeddingCache(),
    phoneEmbed = null,
    yieldToUi = () => new Promise(resolve => setTimeout(resolve, 0)),
    waitForSourceSettle = () => new Promise(resolve => setTimeout(resolve, 350)),
} = {}) {
    let vectorIndexTimer = null;
    const recallPlans = new WeakMap();
    const lastAutoRecallCache = new WeakMap();
    const turnDedupeStore = createTurnDedupeStore();
    const sceneContinuityStore = createSceneContinuityStore();
    let overlayWarmController = null;
    function cancelOverlayWarmup() {
        if (overlayWarmController) {
            try { overlayWarmController.abort(); } catch {}
            overlayWarmController = null;
        }
    }
    let recallRevision = 0, recallController = null;
    const runtimeFields = new Set(vectorRuntimeFieldNames);
    const recallConfigKey = state => JSON.stringify(Object.fromEntries(Object.entries(state.vectorMemory || {})
        .filter(([key]) => !runtimeFields.has(key))));
    function cancelVectorRecall() {
        recallRevision++;
        recallController?.abort();
        recallController = null;
    }
    function invalidateRecallCache(state = ensureState()) {
        if (!state) return;
        recallPlans.delete(state);
        lastAutoRecallCache.delete(state);
        turnDedupeStore.discardPendingTurn(state);
        sceneContinuityStore.discardPendingTurn(state);
    }
    const recallOutputKey = hits => JSON.stringify(hits.map(hit => [hit.id, hit.memoryHash, hit.recallTier, hit.text]));
    let indexRun = null;
    const hierarchyRuntimes = new WeakMap();
    const activeHierarchyStates = [];
    const MAX_ACTIVE_HIERARCHY_RUNTIMES = 3;
    const hierarchyRebuildInFlight = new WeakSet();
    let hierarchyWarmTimer = null;
    let hierarchyWarmIdleId = null;
    let hierarchyWarmController = null;

    function touchHierarchyRuntime(state, rt) {
        if (!state || !rt) return;
        hierarchyRuntimes.set(state, rt);
        const existingIdx = activeHierarchyStates.indexOf(state);
        if (existingIdx >= 0) activeHierarchyStates.splice(existingIdx, 1);
        activeHierarchyStates.push(state);
        const current = ensureState();
        while (activeHierarchyStates.length > MAX_ACTIVE_HIERARCHY_RUNTIMES) {
            const evictIdx = activeHierarchyStates.findIndex(s => s !== current && s !== state);
            if (evictIdx < 0) break;
            const [evicted] = activeHierarchyStates.splice(evictIdx, 1);
            hierarchyRuntimes.delete(evicted);
        }
    }
    function getOrCreateHierarchyRuntime(state = ensureState()) {
        if (!state) return createEmptyDirectoryRuntime();
        let rt = hierarchyRuntimes.get(state);
        if (!rt) {
            rt = createEmptyDirectoryRuntime();
            touchHierarchyRuntime(state, rt);
        }
        return rt;
    }
    function markHierarchyFloorsDirty(state = ensureState(), floors = []) {
        const rt = state ? hierarchyRuntimes.get(state) : null;
        if (rt) markDirectoryFloorsDirty(rt, floors);
    }
    function getHierarchyStats(state = ensureState()) {
        const rt = state ? hierarchyRuntimes.get(state) : null;
        if (rt) return summarizeDirectoryStats(rt);
        return state?.vectorMemory?.hierarchyStats || summarizeDirectoryStats(null);
    }
    function cancelHierarchyWarmup() {
        if (hierarchyWarmController) {
            try { hierarchyWarmController.abort(); } catch {}
            hierarchyWarmController = null;
        }
        if (hierarchyWarmIdleId !== null && typeof globalThis.cancelIdleCallback === 'function') {
            try { globalThis.cancelIdleCallback(hierarchyWarmIdleId); } catch {}
            hierarchyWarmIdleId = null;
        }
        if (hierarchyWarmTimer !== null) {
            clearTimer(hierarchyWarmTimer);
            hierarchyWarmTimer = null;
        }
    }
    function clearHierarchyRuntimeCache() {
        cancelHierarchyWarmup();
        for (const st of activeHierarchyStates) {
            hierarchyRuntimes.delete(st);
        }
        activeHierarchyStates.length = 0;
    }
    function scheduleHierarchyWarmup(state = ensureState(), { delayMs = 250, timeBudgetMs = 8 } = {}) {
        cancelHierarchyWarmup();
        if (!state || state.vectorMemory?.enabled === false || state.vectorMemory?.hierarchyRecallEnabled !== true) return;
        const runWarm = async () => {
            hierarchyWarmTimer = null;
            hierarchyWarmIdleId = null;
            if (ensureState() !== state || hierarchyRebuildInFlight.has(state) || state.vectorMemory?.hierarchyRecallEnabled !== true) return;
            const ctrl = new AbortController();
            hierarchyWarmController = ctrl;
            hierarchyRebuildInFlight.add(state);
            try {
                const rawChat = getContext().chat || getFallbackChat?.() || [];
                const rt = getOrCreateHierarchyRuntime(state);
                const warmScope = createValidityScope(state, { respectActiveExclude: false });
                const rawFacts = getFactsState ? getFactsState(state) : state.facts;
                const scopedFacts = warmScope.buildScopedFactsState(rawFacts);
                const res = await syncHierarchyDirectory(rt, {
                    state,
                    chat: rawChat,
                    chatIdentity: getChatIdentity?.() || '',
                    scope: warmScope,
                    scopedFacts,
                    getCleanedBody: (raw, s) => getVectorBodyText(raw, s),
                    signal: ctrl.signal,
                    isCurrent: () => ensureState() === state && !ctrl.signal.aborted,
                    timeBudgetMs,
                    yieldToUi,
                });
                if (!res.cancelled && res.runtime && ensureState() === state) {
                    touchHierarchyRuntime(state, res.runtime);
                    state.vectorMemory.hierarchyStats = res.stats;
                }
            } catch {} finally {
                hierarchyRebuildInFlight.delete(state);
                if (hierarchyWarmController === ctrl) hierarchyWarmController = null;
            }
        };
        if (typeof globalThis.requestIdleCallback === 'function') {
            hierarchyWarmIdleId = globalThis.requestIdleCallback(() => { void runWarm(); }, { timeout: Math.max(250, delayMs * 4) });
        } else {
            hierarchyWarmTimer = setTimer(() => { void runWarm(); }, delayMs);
        }
    }
    async function rebuildHierarchyIndex(state = ensureState(), { silent = false, signal = null, timeBudgetMs = 10, forceRebuild = true, invalidateCache = true } = {}) {
        if (!state) return summarizeDirectoryStats(null);
        cancelHierarchyWarmup();
        hierarchyRebuildInFlight.add(state);
        try {
            const rawChat = getContext().chat || getFallbackChat?.() || [];
            const rt = getOrCreateHierarchyRuntime(state);
            const rebuildScope = createValidityScope(state, { respectActiveExclude: false });
            const rawFacts = getFactsState ? getFactsState(state) : state.facts;
            const scopedFacts = rebuildScope.buildScopedFactsState(rawFacts);
            const res = await syncHierarchyDirectory(rt, {
                state,
                chat: rawChat,
                chatIdentity: getChatIdentity?.() || '',
                scope: rebuildScope,
                scopedFacts,
                getCleanedBody: (raw, s) => getVectorBodyText(raw, s),
                forceRebuild: Boolean(forceRebuild),
                signal,
                isCurrent: () => ensureState() === state && !signal?.aborted,
                timeBudgetMs,
                yieldToUi,
            });
            if (res.cancelled || !res.runtime) return getHierarchyStats(state);
            touchHierarchyRuntime(state, res.runtime);
            state.vectorMemory.hierarchyStats = res.stats;
            if (invalidateCache !== false) invalidateRecallCache(state);
            renderWorkbenchScope(workbenchRenderScopes.VECTOR, silent ? '' : `目录索引已重建：${res.stats.totalNodes} 个节点（${res.stats.lastBuildMs} ms）。`);
            if (!silent) {
                toastr.success(`目录索引已安全重建：${res.stats.epicCount} 长篇 / ${res.stats.stageCount} 阶段 / ${res.stats.sceneCount} 场景。`);
            }
            return res.stats;
        } finally {
            hierarchyRebuildInFlight.delete(state);
        }
    }
    const lexicalIndex = createBm25Index();
    let lexicalState = null;
    function getLexicalIndex(state) {
        if (lexicalState !== state) {
            lexicalIndex.clear();
            lexicalState = state;
        }
        return lexicalIndex;
    }
    const pausedIndexStates = new WeakSet();
    let cachedSourceState = null, cachedSourceRules = '', sourceTextCache = [];
    let cachedSourceView = null;
    function fnv32Str(seed, text) {
        let h = seed >>> 0;
        const s = String(text ?? '');
        for (let i = 0; i < s.length; i++) {
            h ^= s.charCodeAt(i);
            h = Math.imul(h, 0x01000193) >>> 0;
        }
        return h;
    }
    function fnvMixInt(h, n) {
        h ^= (n >>> 0);
        return Math.imul(h, 0x01000193) >>> 0;
    }
    function buildSourceDigest(count, firstId, lastId, h1, h2) {
        return `src2:${count}:${firstId}:${lastId}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
    }
    function computeFloorSigHashes(messageId, variantKey, cleanedHash, summaryHash) {
        const token = `${messageId}:${variantKey}:${cleanedHash}:${summaryHash}`;
        return {
            sigH1: fnv32Str(0x811c9dc5, token),
            sigH2: fnv32Str(0x9e3779b1, token),
        };
    }
    const vectorEmbeddingRuntimeCache = new Map();
    function pruneVectorRuntimeCache(limit = 120) {
        while (vectorEmbeddingRuntimeCache.size > limit) {
            const firstKey = vectorEmbeddingRuntimeCache.keys().next().value;
            vectorEmbeddingRuntimeCache.delete(firstKey);
        }
    }
    const cardEmbeddingRuntimeCache = new Map();
    const resolvedCardEmbeddingsByState = new WeakMap();
    const MAX_STATE_CARD_EMBEDDINGS = 120;
    let cardWarmRun = null;
    function pruneCardEmbeddingCache(limit = 240) {
        while (cardEmbeddingRuntimeCache.size > limit) {
            const firstKey = cardEmbeddingRuntimeCache.keys().next().value;
            cardEmbeddingRuntimeCache.delete(firstKey);
        }
    }
    function readRuntimeCardEmbedding(cacheKey) {
        const vec = cardEmbeddingRuntimeCache.get(cacheKey);
        if (!Array.isArray(vec) || !vec.length) return null;
        // Refresh LRU order on hit
        cardEmbeddingRuntimeCache.delete(cacheKey);
        cardEmbeddingRuntimeCache.set(cacheKey, vec);
        return vec;
    }
    function writeRuntimeCardEmbedding(cacheKey, vec) {
        if (!cacheKey || !Array.isArray(vec) || !vec.length) return;
        cardEmbeddingRuntimeCache.delete(cacheKey);
        cardEmbeddingRuntimeCache.set(cacheKey, vec);
        pruneCardEmbeddingCache();
    }
    function getCardEmbeddingBucket(state, space) {
        let bucket = resolvedCardEmbeddingsByState.get(state);
        if (!bucket || bucket.space !== space) {
            bucket = { space, version: 0, byCard: new Map() };
            resolvedCardEmbeddingsByState.set(state, bucket);
        }
        return bucket;
    }
    function readBucketCardEmbedding(bucket, cardId, sig) {
        const entry = bucket?.byCard?.get(cardId);
        if (!entry || entry.sig !== sig || !Array.isArray(entry.vec) || !entry.vec.length) return null;
        bucket.byCard.delete(cardId);
        bucket.byCard.set(cardId, entry);
        return entry.vec;
    }
    function writeBucketCardEmbedding(bucket, cardId, sig, vec, limit = MAX_STATE_CARD_EMBEDDINGS) {
        if (!bucket?.byCard || !cardId || !Array.isArray(vec) || !vec.length) return;
        const prev = bucket.byCard.get(cardId);
        const changed = !prev || prev.sig !== sig || prev.vec !== vec;
        bucket.byCard.delete(cardId);
        bucket.byCard.set(cardId, { sig, vec });
        let evicted = false;
        while (bucket.byCard.size > limit) {
            const oldestId = bucket.byCard.keys().next().value;
            bucket.byCard.delete(oldestId);
            evicted = true;
        }
        if (changed || evicted) bucket.version = (bucket.version || 0) + 1;
    }
    function pruneBucketStaleCards(bucket, validCardIds) {
        if (!bucket?.byCard?.size || !validCardIds) return;
        let removed = false;
        for (const cardId of bucket.byCard.keys()) {
            if (!validCardIds.has(cardId)) {
                bucket.byCard.delete(cardId);
                removed = true;
            }
        }
        if (removed) bucket.version = (bucket.version || 0) + 1;
    }
    function fnvStep(hash, text) {
        let h = hash >>> 0;
        const s = String(text ?? '');
        for (let i = 0; i < s.length; i++) {
            h ^= s.charCodeAt(i);
            h = Math.imul(h, 0x01000193) >>> 0;
        }
        return h;
    }
    function getCardEmbeddingSignature(state, cardEmbeddings) {
        if (!cardEmbeddings || (cardEmbeddings instanceof Map ? !cardEmbeddings.size : !Object.keys(cardEmbeddings).length)) {
            return 'empty';
        }
        const bucket = state ? resolvedCardEmbeddingsByState.get(state) : null;
        if (!bucket || bucket.space !== getEmbeddingSpaceKey(state)) return '';
        const entries = cardEmbeddings instanceof Map
            ? [...cardEmbeddings.entries()]
            : Object.entries(cardEmbeddings);
        const keys = entries.map(([id, vec]) => {
            const rec = bucket.byCard?.get(id);
            return `${id}:${rec?.sig || (Array.isArray(vec) ? vec.length : 0)}`;
        }).sort();
        let h = 0x811c9dc5;
        for (const item of keys) {
            h = fnvStep(h, item);
            h = fnvStep(h, '|');
        }
        return `${bucket.space}|v${bucket.version || 0}|n${keys.length}|h${h.toString(36)}`;
    }
    function cardLatestFloor(card) {
        let maxFloor = -1;
        const consider = v => {
            const n = Number(v);
            if (Number.isInteger(n) && n > maxFloor) maxFloor = n;
        };
        for (const f of card?.floors || []) consider(f);
        for (const f of Object.values(card?.asOf || {})) consider(f);
        for (const item of card?.timeline || []) {
            if (!isTimelineItemActive(item, card)) continue;
            consider(item?.floor);
            for (const f of item?.floors || []) consider(f);
        }
        for (const f of card?.causalFloors || []) consider(f);
        return maxFloor;
    }
    function collectEmbeddableFactCards(state, cards = null, maxCards = 80, options = {}) {
        const factsState = getFactsState ? getFactsState(state) : state?.facts;
        let effectiveFacts = factsState;
        if (!Array.isArray(cards) && factsState && Array.isArray(factsState.cards)) {
            const scope = options?.validityScope || createValidityScope(state, {
                excludeMessageId: options?.excludeMessageId,
                respectActiveExclude: options?.respectActiveExclude ?? true,
                applyRecentWindow: false,
                preloadSources: false,
            });
            effectiveFacts = scope.buildScopedFactsState(factsState);
        }
        const rawCards = Array.isArray(cards) ? cards : (Array.isArray(effectiveFacts?.cards) ? effectiveFacts.cards : []);
        const openConflictCardIds = new Set(
            (Array.isArray(effectiveFacts?.conflicts) ? effectiveFacts.conflicts : [])
                .filter(c => c?.status === 'open' && c.cardId)
                .map(c => c.cardId),
        );
        const sceneNames = new Set();
        try {
            const activeEntities = getSceneEntities ? (getSceneEntities(state) || []) : [];
            for (const name of activeEntities) {
                const clean = String(name || '').trim().toLowerCase();
                if (clean.length >= 2) sceneNames.add(clean);
            }
        } catch {}

        const staged = [];
        let maxFloor = 0;
        for (let idx = 0; idx < rawCards.length; idx++) {
            const card = rawCards[idx];
            if (!card || card.status === 'retired' || card.kind === 'note' || !card.name) continue;
            const text = buildCardSemanticText(card);
            if (!text) continue;
            const latestFloor = cardLatestFloor(card);
            if (latestFloor > maxFloor) maxFloor = latestFloor;
            staged.push({ card, text, latestFloor, idx });
        }

        const candidates = staged.map(({ card, text, latestFloor, idx }) => {
            const names = [card.name, ...(Array.isArray(card.aliases) ? card.aliases : [])]
                .map(v => String(v || '').trim().toLowerCase())
                .filter(Boolean);
            const inScene = sceneNames.size > 0 && names.some(n => sceneNames.has(n));
            const hasConflict = openConflictCardIds.has(card.id);
            const isActiveThread = card.kind === 'thread' && card.status === 'active';
            // Bounded relative recency in [0, 1500] so high floor numbers in 1000+ floor stories
            // can never drown pinned characters, open conflicts, active threads, or scene entities.
            const floorGap = latestFloor >= 0 ? Math.max(0, maxFloor - latestFloor) : 99999;
            const recencyBonus = latestFloor >= 0 ? Math.round(1500 / (1 + floorGap / 80)) : 0;
            const kindBonus = (card.kind === 'person' || card.kind === 'relationship' || card.kind === 'item') ? 120
                : (card.kind === 'place' ? 80 : 60);
            const richness = (Array.isArray(card.relations) ? card.relations.length : 0) * 40
                + (factFields[card.kind] || []).filter(k => Boolean(effectiveFieldValue(card, k))).length * 15;
            const priority = (card.pinned ? 10000 : 0)
                + (hasConflict ? 3500 : 0)
                + (isActiveThread ? 2500 : 0)
                + (inScene ? 2000 : 0)
                + recencyBonus
                + kindBonus
                + richness;
            const updatedMs = Date.parse(card.updatedAt || '') || 0;
            return {
                id: card.id,
                text,
                sig: `${card.id}|${getHash(text)}`,
                priority,
                pinned: !!card.pinned,
                hasConflict,
                inScene,
                isActiveThread,
                updatedMs,
                idx,
            };
        });
        const byScore = (a, b) => (b.priority - a.priority) || (b.updatedMs - a.updatedMs) || (a.idx - b.idx);
        candidates.sort(byScore);
        if (candidates.length <= maxCards) {
            return candidates.map(({ id, text, sig }) => ({ id, text, sig }));
        }
        // Reserve guaranteed quotas for core long-term categories before filling remaining slots by score.
        const picked = [];
        const pickedIds = new Set();
        const takeQuota = (predicate, quota) => {
            if (quota <= 0) return;
            let added = 0;
            for (const item of candidates) {
                if (picked.length >= maxCards || added >= quota) break;
                if (pickedIds.has(item.id) || !predicate(item)) continue;
                pickedIds.add(item.id);
                picked.push(item);
                added++;
            }
        };
        takeQuota(item => item.pinned, Math.min(20, Math.floor(maxCards * 0.25)));
        takeQuota(item => item.hasConflict, Math.min(15, Math.floor(maxCards * 0.2)));
        takeQuota(item => item.inScene, Math.min(15, Math.floor(maxCards * 0.2)));
        takeQuota(item => item.isActiveThread, Math.min(10, Math.floor(maxCards * 0.125)));
        for (const item of candidates) {
            if (picked.length >= maxCards) break;
            if (pickedIds.has(item.id)) continue;
            pickedIds.add(item.id);
            picked.push(item);
        }
        picked.sort(byScore);
        return picked.map(({ id, text, sig }) => ({ id, text, sig }));
    }
    function getCardEmbeddingCacheStats(state = ensureState()) {
        const bucket = state ? resolvedCardEmbeddingsByState.get(state) : null;
        return {
            stateEntries: bucket?.byCard?.size || 0,
            runtimeEntries: cardEmbeddingRuntimeCache.size,
            warming: Boolean(cardWarmRun && (!state || cardWarmRun.state === state)),
        };
    }
    function getCachedFactCardEmbeddingsSync(state = ensureState(), cards = null) {
        if (!state || !usesRemoteEmbedding(state)) return null;
        const space = getEmbeddingSpaceKey(state);
        const bucket = resolvedCardEmbeddingsByState.get(state);
        if (!bucket || bucket.space !== space || !bucket.byCard.size) return null;
        const items = collectEmbeddableFactCards(state, cards);
        if (!items.length) return null;
        const out = new Map();
        for (const item of items) {
            const vec = readBucketCardEmbedding(bucket, item.id, item.sig);
            if (vec) out.set(item.id, vec);
        }
        return out.size ? out : null;
    }
    async function loadCachedFactCardEmbeddings(state = ensureState(), cards = null) {
        if (!state || !usesRemoteEmbedding(state)) return null;
        const items = collectEmbeddableFactCards(state, cards);
        if (!items.length) return null;
        const space = getEmbeddingSpaceKey(state);
        const bucket = getCardEmbeddingBucket(state, space);
        if (!cards) pruneBucketStaleCards(bucket, new Set(items.map(i => i.id)));
        const out = new Map();
        for (const item of items) {
            let vec = readBucketCardEmbedding(bucket, item.id, item.sig);
            if (!vec) {
                const cacheKey = await getEmbeddingCacheKey(space, item.text);
                vec = readRuntimeCardEmbedding(cacheKey);
                if (!vec) {
                    try { vec = await embeddingCache.get(cacheKey); } catch { vec = null; }
                }
                if (Array.isArray(vec) && vec.length) {
                    writeRuntimeCardEmbedding(cacheKey, vec);
                    writeBucketCardEmbedding(bucket, item.id, item.sig, vec);
                }
            }
            if (Array.isArray(vec) && vec.length) out.set(item.id, vec);
        }
        pruneCardEmbeddingCache();
        return out.size ? out : null;
    }
    function cancelFactCardEmbeddingWarm() {
        if (!cardWarmRun) return;
        try { cardWarmRun.controller.abort(); } catch {}
        cardWarmRun = null;
    }
    async function warmFactCardEmbeddings(state = ensureState(), { cards = null, signal } = {}) {
        if (!state || !usesRemoteEmbedding(state)) return null;
        const items = collectEmbeddableFactCards(state, cards);
        if (!items.length) return null;
        const space = getEmbeddingSpaceKey(state);
        const bucket = getCardEmbeddingBucket(state, space);
        if (!cards) pruneBucketStaleCards(bucket, new Set(items.map(i => i.id)));
        const out = new Map();
        const missing = [];
        for (const item of items) {
            let vec = readBucketCardEmbedding(bucket, item.id, item.sig);
            if (vec) {
                out.set(item.id, vec);
                continue;
            }
            const cacheKey = await getEmbeddingCacheKey(space, item.text);
            vec = readRuntimeCardEmbedding(cacheKey);
            if (!vec) {
                try { vec = await embeddingCache.get(cacheKey); } catch { vec = null; }
            }
            if (Array.isArray(vec) && vec.length) {
                writeRuntimeCardEmbedding(cacheKey, vec);
                writeBucketCardEmbedding(bucket, item.id, item.sig, vec);
                out.set(item.id, vec);
            } else {
                missing.push({ id: item.id, sig: item.sig, key: cacheKey, text: item.text });
            }
        }
        if (missing.length && !signal?.aborted && ensureState() === state && space === getEmbeddingSpaceKey(state)) {
            const reusable = new Map();
            try {
                await embedMissing(missing, state, {
                    signal,
                    reusable,
                    requestKind: 'cardEmbedding',
                    cacheToVectorRuntime: false,
                    onBatch: async () => {},
                    expectedDimension: state.vectorMemory.records?.[0]?.embedding?.length || out.values().next().value?.length,
                    check: () => {
                        if (signal?.aborted || ensureState() !== state || space !== getEmbeddingSpaceKey(state)) {
                            throw new Error('事实卡向量预热已中止。');
                        }
                    },
                });
            } catch (error) {
                if (!signal?.aborted) {
                    console.warn('[BakemonoMemory] fact card embedding warm incomplete', error);
                }
            }
            if (!signal?.aborted && ensureState() === state && space === getEmbeddingSpaceKey(state)) {
                for (const item of missing) {
                    const vec = item.embedding || reusable.get(item.key);
                    if (Array.isArray(vec) && vec.length) {
                        writeRuntimeCardEmbedding(item.key, vec);
                        writeBucketCardEmbedding(bucket, item.id, item.sig, vec);
                        out.set(item.id, vec);
                    }
                }
            }
        }
        pruneCardEmbeddingCache();
        return out.size ? out : null;
    }
    function scheduleFactCardEmbeddingWarm(state = ensureState()) {
        cancelFactCardEmbeddingWarm();
        if (!state || !usesRemoteEmbedding(state) || ensureState() !== state) return null;
        const controller = new AbortController();
        const space = getEmbeddingSpaceKey(state);
        const run = { controller, state, space, promise: null };
        cardWarmRun = run;
        run.promise = Promise.resolve().then(async () => {
            if (controller.signal.aborted || ensureState() !== state || space !== getEmbeddingSpaceKey(state)) return null;
            return await warmFactCardEmbeddings(state, { signal: controller.signal });
        }).catch(error => {
            if (!controller.signal.aborted) {
                console.warn('[BakemonoMemory] background fact card embedding warm skipped', error);
            }
            return null;
        }).finally(() => {
            if (cardWarmRun === run) cardWarmRun = null;
        });
        return run.promise;
    }
    async function waitFactCardEmbeddingWarm(state = ensureState()) {
        const run = cardWarmRun;
        if (!run) return null;
        if (state && run.state !== state) return null;
        return await run.promise;
    }
    
    function splitTextIntoChunks(text, chunkSize = defaultVectorMemory.chunkSize, overlap = defaultVectorMemory.overlap) {
        const clean = normalizeLineEndings(stripHtml(text)).replace(/\n{3,}/g, '\n\n').trim();
        if (!clean) {
            return [];
        }
        const safeChunk = Math.max(240, Number(chunkSize || defaultVectorMemory.chunkSize));
        const safeOverlap = Math.min(Math.max(0, Number(overlap || 0)), Math.floor(safeChunk / 2));
        const chunks = [];
        let start = 0;
        while (start < clean.length) {
            let end = Math.min(clean.length, start + safeChunk);
            if (end < clean.length) {
                const naturalBreak = Math.max(clean.lastIndexOf('\n', end), clean.lastIndexOf('。', end), clean.lastIndexOf('！', end), clean.lastIndexOf('？', end));
                if (naturalBreak > start + safeChunk * 0.55) {
                    end = naturalBreak + 1;
                }
            }
            const chunk = clean.slice(start, end).trim();
            if (chunk) {
                chunks.push({ text: chunk, start, end });
            }
            if (end >= clean.length) {
                break;
            }
            start = Math.max(end - safeOverlap, start + 1);
        }
        return chunks;
    }
    
    function getVectorSummaryTags(state = ensureState()) {
        const reserved = /^(content|thinking|think|reasoning|tableedit|tablethink|rpevents|rpstate)$/i;
        return unique([...parseList(state.scanRules?.includeTags || ''), ...parseList(state.vectorMemory.summaryTags || defaultVectorMemory.summaryTags)].filter(tag => !reserved.test(tag)));
    }
    
    function extractVectorSummaryText(text, state = ensureState()) {
        const summaryTags = getVectorSummaryTags(state);
        text = stripConfiguredTags(stripPostReplyTags(text), unique([...parseList(state.scanRules?.excludeTags || ''), ...parseList(state.vectorMemory.excludeTags || defaultVectorMemory.excludeTags), ...POST_REPLY_TAGS]), { unpaired: true });
        const source = /<rpEvents\b/i.test(String(text || '')) ? stripConfiguredTags(text, ['rpEvents']) : text;
        const blocks = extractConfiguredTagBlocks(source, summaryTags.length ? summaryTags : ['bakemono', 'summaryDraft'])
            .map(block => block.content)
            .filter(Boolean);
        if (!blocks.length) {
            return '';
        }
        return normalizeLineEndings(blocks.join('\n\n')).replace(/\n{3,}/g, '\n\n').trim();
    }
    
    function getVectorBodyText(text, state = ensureState()) {
        const excludeTags = unique([
            ...parseList(state.scanRules?.excludeTags || ''),
            ...parseList(state.vectorMemory.excludeTags || defaultVectorMemory.excludeTags),
            ...POST_REPLY_TAGS,
        ]);
        const summaryTags = getVectorSummaryTags(state);
        return normalizeLineEndings(stripHtml(stripConfiguredTags(stripPostReplyTags(text), unique([...excludeTags, ...summaryTags, 'script', 'style', 'rpEvents']), { unpaired: true }))).trim();
    }
    
    function resolveOutgoingRerollFloorId(coreChat, generationType = '') {
        const context = getContext();
        const sourceChat = context.chat || getFallbackChat?.() || [];
        return resolveExcludedRerollFloorId(sourceChat, coreChat, generationType);
    }

    function createValidityScope(state = ensureState(), options = {}) {
        const excludeMessageId = Number.isInteger(options?.excludeMessageId)
            ? options.excludeMessageId
            : (options?.respectActiveExclude === false ? null : (getExcludeMessageId?.() ?? null));
        const context = getContext();
        const sourceChat = context.chat || getFallbackChat?.() || [];
        const contextWindowMessages = Math.max(0, Number(state.vectorMemory?.contextWindowMessages ?? defaultVectorMemory.contextWindowMessages));
        const recentVisibleIds = options?.recentVisibleIds instanceof Set
            ? options.recentVisibleIds
            : (options?.applyRecentWindow !== false && state.vectorMemory?.skipIfAllInContext !== false && contextWindowMessages > 0
                ? getRecentVisibleConversationMessageIds(contextWindowMessages, { excludeMessageId })
                : new Set());
        let sourceMessagesByFloor = options?.sourceMessagesByFloor instanceof Map ? options.sourceMessagesByFloor : null;
        if (!sourceMessagesByFloor && options?.preloadSources !== false) {
            sourceMessagesByFloor = getVectorSourceSnapshot(state, { excludeMessageId }).byFloor;
        }
        return buildSourceValidityScope({
            state,
            chat: sourceChat,
            chatIdentity: getChatIdentity?.() || '',
            excludeMessageId,
            recentVisibleIds,
            sourceMessagesByFloor,
            summaryGraph: options?.summaryGraph || null,
            getCleanedBody: (raw, s) => getVectorBodyText(raw, s),
        });
    }

    function getVectorSourceSnapshot(state = ensureState(), options = {}) {
        const excludeMessageId = Number.isInteger(options?.excludeMessageId) ? options.excludeMessageId : null;
        const context = getContext();
        const sourceChat = context.chat || getFallbackChat?.() || [];
        const maxIndexedMessages = Math.max(0, Number(state.vectorMemory.maxIndexedMessages ?? defaultVectorMemory.maxIndexedMessages));
        const includeHidden = isHiddenAllowed(state);
        const includeUser = state.vectorMemory.includeUser === true;
        const rules = JSON.stringify([state.scanRules?.includeTags, state.scanRules?.excludeTags, state.vectorMemory.excludeTags, state.vectorMemory.summaryTags]);
        let cacheReset = false;
        if (cachedSourceState !== state || cachedSourceRules !== rules) {
            cachedSourceState = state;
            cachedSourceRules = rules;
            sourceTextCache = [];
            cachedSourceView = null;
            cacheReset = true;
        }
        const prevLen = sourceTextCache.length;
        const chatLen = sourceChat.length;
        let mutatedPrefix = cacheReset || chatLen < prevLen;
        let tailAdded = chatLen > prevLen;
        if (chatLen < prevLen) sourceTextCache.length = chatLen;

        for (let messageId = 0; messageId < chatLen; messageId++) {
            const message = sourceChat[messageId];
            const raw = message?.mes || '';
            const swipeId = message?.swipe_id;
            const swipeIdAlt = message?.swipeId;
            const isSystem = Boolean(message?.is_system);
            const isUser = Boolean(message?.is_user);
            let cached = sourceTextCache[messageId];
            const canSkipVariantKey = Boolean(
                cached
                && cached.message === message
                && cached.raw === raw
                && cached.swipeId === swipeId
                && cached.swipeIdAlt === swipeIdAlt
                && (swipeId !== undefined && swipeId !== null && swipeId !== ''
                    || swipeIdAlt !== undefined && swipeIdAlt !== null && swipeIdAlt !== ''
                    || !Array.isArray(message?.swipes)),
            );
            if (canSkipVariantKey) {
                if (cached.isSystem !== isSystem || cached.isUser !== isUser) {
                    cached.isSystem = isSystem;
                    cached.isUser = isUser;
                    if (messageId < prevLen) mutatedPrefix = true;
                }
                continue;
            }
            const variantKey = getMessageVariantKey(message);
            if (cached && cached.raw === raw && cached.variantKey === variantKey) {
                cached.message = message;
                cached.swipeId = swipeId;
                cached.swipeIdAlt = swipeIdAlt;
                if (cached.isSystem !== isSystem || cached.isUser !== isUser) {
                    cached.isSystem = isSystem;
                    cached.isUser = isUser;
                    if (messageId < prevLen) mutatedPrefix = true;
                }
                if (cached.item.message !== message) {
                    cached.item = { ...cached.item, message };
                    if (messageId < prevLen) mutatedPrefix = true;
                }
                continue;
            }
            const hadPrevCached = Boolean(cached);
            const cleanedText = getVectorBodyText(raw, state);
            const summaryText = extractVectorSummaryText(raw, state);
            const fullTrim = String(cleanedText || '').trim();
            const sumTrim = String(summaryText || '').trim();
            const cleanedHash = getHash(cleanedText || '');
            const summaryHash = getHash(summaryText || '');
            const { sigH1, sigH2 } = computeFloorSigHashes(messageId, variantKey, cleanedHash, summaryHash);
            const item = {
                message,
                messageId,
                variantKey,
                cleanedText,
                summaryText,
                cleanedHash,
                summaryHash,
                msgRecordId: fullTrim ? `vec-${getHash(`${messageId}|${variantKey}|message|${fullTrim}`)}` : '',
                sumRecordId: sumTrim ? `vec-${getHash(`${messageId}|${variantKey}|summary|${sumTrim}`)}` : '',
                sigH1,
                sigH2,
            };
            sourceTextCache[messageId] = {
                message,
                raw,
                swipeId,
                swipeIdAlt,
                isSystem,
                isUser,
                variantKey,
                cleanedText,
                summaryText,
                cleanedHash,
                summaryHash,
                msgRecordId: item.msgRecordId,
                sumRecordId: item.sumRecordId,
                sigH1,
                sigH2,
                item,
            };
            if (hadPrevCached) markHierarchyFloorsDirty(state, [messageId]);
            if (messageId < prevLen) mutatedPrefix = true;
        }

        const viewMatches = Boolean(
            cachedSourceView
            && cachedSourceView.state === state
            && cachedSourceView.rules === rules
            && cachedSourceView.includeHidden === includeHidden
            && cachedSourceView.includeUser === includeUser
            && cachedSourceView.maxIndexedMessages === maxIndexedMessages
            && cachedSourceView.excludeMessageId === excludeMessageId,
        );

        if (viewMatches && !mutatedPrefix) {
            if (!tailAdded && cachedSourceView.chatLen === chatLen) {
                return cachedSourceView;
            }
            if (maxIndexedMessages === 0 && excludeMessageId === null && chatLen >= cachedSourceView.chatLen) {
                let h1 = cachedSourceView.h1;
                let h2 = cachedSourceView.h2;
                const list = cachedSourceView.list;
                const byFloor = cachedSourceView.byFloor;
                const bodies = cachedSourceView.bodies;
                for (let messageId = cachedSourceView.chatLen; messageId < chatLen; messageId++) {
                    const entry = sourceTextCache[messageId];
                    if (!entry || !entry.raw || (!includeHidden && entry.isSystem) || (!includeUser && entry.isUser)) continue;
                    list.push(entry.item);
                    byFloor.set(messageId, entry.item);
                    bodies.set(messageId, entry.cleanedText);
                    h1 = fnvMixInt(h1, entry.sigH1);
                    h2 = fnvMixInt(h2, entry.sigH2);
                }
                cachedSourceView.chatLen = chatLen;
                cachedSourceView.h1 = h1;
                cachedSourceView.h2 = h2;
                cachedSourceView.digest = buildSourceDigest(
                    list.length,
                    list.length ? list[0].messageId : -1,
                    list.length ? list[list.length - 1].messageId : -1,
                    h1,
                    h2,
                );
                return cachedSourceView;
            }
        }

        const matched = [];
        for (let messageId = 0; messageId < chatLen; messageId++) {
            if (excludeMessageId !== null && messageId === excludeMessageId) continue;
            const entry = sourceTextCache[messageId];
            if (!entry || !entry.raw || (!includeHidden && entry.isSystem) || (!includeUser && entry.isUser)) continue;
            matched.push(entry.item);
        }
        const list = maxIndexedMessages > 0 && matched.length > maxIndexedMessages
            ? matched.slice(-maxIndexedMessages)
            : matched;
        const byFloor = new Map();
        const bodies = new Map();
        let h1 = 0x811c9dc5;
        let h2 = 0x9e3779b1;
        for (let i = 0; i < list.length; i++) {
            const item = list[i];
            byFloor.set(item.messageId, item);
            bodies.set(item.messageId, item.cleanedText);
            h1 = fnvMixInt(h1, item.sigH1);
            h2 = fnvMixInt(h2, item.sigH2);
        }
        const view = {
            state,
            rules,
            includeHidden,
            includeUser,
            maxIndexedMessages,
            excludeMessageId,
            chatLen,
            list,
            byFloor,
            bodies,
            h1,
            h2,
            digest: buildSourceDigest(
                list.length,
                list.length ? list[0].messageId : -1,
                list.length ? list[list.length - 1].messageId : -1,
                h1,
                h2,
            ),
        };
        // Cache default full view (or matching view) so consecutive scope/signature/recall reads hit O(1).
        if (excludeMessageId === null || !cachedSourceView || cachedSourceView.state !== state) {
            cachedSourceView = view;
        }
        return view;
    }

    function getVectorSourceMessages(state = ensureState(), options = {}) {
        return getVectorSourceSnapshot(state, options).list.slice();
    }
    
    function getVectorCleanedMessageText(messageId, state = ensureState()) {
        const cleaned = getVectorSourceSnapshot(state).bodies.get(Number(messageId));
        return String(cleaned || '').trim();
    }
    
    function collectRecentVisibleEntries(limit, excludeMessageId) {
        const max = Math.max(1, Number(limit || 8));
        const context = getContext();
        const sourceChat = context.chat || getFallbackChat?.() || [];
        const picked = [];
        for (let messageId = sourceChat.length - 1; messageId >= 0 && picked.length < max; messageId--) {
            if (excludeMessageId !== null && messageId === excludeMessageId) continue;
            const message = sourceChat[messageId];
            if (!message?.mes || message.is_system) continue;
            picked.push({ message, messageId });
        }
        picked.reverse();
        return picked;
    }

    function getRecentConversationQuery(maxMessages = 8, options = {}) {
        const state = ensureState();
        const excludeMessageId = Number.isInteger(options?.excludeMessageId) ? options.excludeMessageId : null;
        return collectRecentVisibleEntries(maxMessages || 8, excludeMessageId)
            .map(({ message, messageId }) => {
                const summary = extractVectorSummaryText(message.mes, state);
                const body = getVectorBodyText(message.mes, state);
                const excerpt = body.length > 900 ? `${body.slice(0, 300)}…${body.slice(-600)}` : body;
                return `${message.is_user ? '用户' : '助手'} #${messageId}: ${excerpt}${summary ? `\n摘要：${stripHtml(summary).slice(0, 360)}` : ''}`;
            })
            .join('\n')
            .trim();
    }
    
    function getRecentRecallMessages(state = ensureState(), maxMessages = 8, options = {}) {
        const excludeMessageId = Number.isInteger(options?.excludeMessageId) ? options.excludeMessageId : null;
        return collectRecentVisibleEntries(maxMessages || 8, excludeMessageId)
            .map(({ message }) => ({ isUser: !!message.is_user, text: getVectorBodyText(message.mes, state) }));
    }

    function getRecentRewriteQuery(maxMessages = 5, options = {}) {
        const state = ensureState();
        const excludeMessageId = Number.isInteger(options?.excludeMessageId) ? options.excludeMessageId : null;
        const list = collectRecentVisibleEntries(maxMessages || 5, excludeMessageId);
        return list
            .map(({ message, messageId }, idx) => {
                const isRecent = idx >= list.length - 2;
                const bodyLimit = isRecent ? 650 : 280;
                const sumLimit = isRecent ? 220 : 160;
                const summary = extractVectorSummaryText(message.mes, state);
                const body = getVectorBodyText(message.mes, state);
                const head = Math.floor(bodyLimit / 3);
                const tail = bodyLimit - head;
                const excerpt = body.length > bodyLimit ? `${body.slice(0, head)}…${body.slice(-tail)}` : body;
                return `${message.is_user ? '用户' : '助手'} #${messageId}: ${excerpt}${summary ? `\n摘要：${stripHtml(summary).slice(0, sumLimit)}` : ''}`;
            })
            .join('\n')
            .trim();
    }

    function getVectorQueryText(state = ensureState(), explicitQuery = '', options = {}) {
        const current = String(explicitQuery || '').trim() || getRecentConversationQuery(8, options);
        const keywords = parseList(state.vectorMemory.keywordTriggers).join(' ');
        return [current, keywords].filter(Boolean).join('\n\n关键词提示：');
    }
    
    function getVectorRewriteIntentText(baseQuery = '') {
        const clean = String(baseQuery || '')
            .split(/\n\n关键词提示：/)[0]
            .split(/\r?\n/)
            .map(line => line.trim())
            .filter(Boolean);
        const userLine = [...clean].reverse().find(line => /^用户\s*#?\d*\s*[:：]/.test(line));
        const lastLine = userLine || clean.at(-1) || '';
        return toPlainPreview(lastLine.replace(/^(?:用户|助手)\s*#?\d*\s*[:：]\s*/, '').trim(), 220);
    }
    
    async function callVectorQueryRewriteModel(prompt, systemPrompt, state = ensureState(), options = {}) {
        const provider = String(state.vectorMemory.queryRewriteProvider || defaultVectorMemory.queryRewriteProvider);
        if (provider === 'story' && rewriteWithStory) return rewriteWithStory({ prompt, systemPrompt, signal: options.signal });
        if (provider === 'custom') {
            const queryConfig = state.vectorMemory.queryCustomApi || {};
            const { baseUrl, apiKey } = resolveSearchEndpoint(state.vectorMemory, queryConfig, phoneEmbed?.endpoint?.());
            const model = String(queryConfig.model || '').trim();
            if (!baseUrl || !model) {
                throw new Error('查询重写需要聊天模型。请填写改写模型；接口地址和密钥可留空复用向量接口。');
            }
            const needsNoThinking = /qwen|qianwen|tongyi|dashscope|siliconflow/i.test(`${baseUrl} ${model}`);
            const data = await runApiRequest({ url: getCustomChatCompletionsUrl(baseUrl), fetchImpl: requestLog?.fetch?.(fetchImpl, "剧情 · 查询改写", {extra:[apiKey], trace:{kind:"rewrite"}}) || fetchImpl, timeoutMs: 120000, signal: options.signal,
                onDispatch: () => recordRequest(state, 'rewrite'),
                formatError: response => formatApiFailure(response, '查询重写请求失败'), init: {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
                },
                body: JSON.stringify({
                    model,
                    messages: [
                        ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
                        { role: 'user', content: prompt },
                    ],
                    temperature: 0.1,
                    top_p: 0.8,
                    max_tokens: 450,
                    stream: false,
                    ...(needsNoThinking ? { enable_thinking: false } : {}),
                }),
            } });
            if (data?.choices?.[0]?.finish_reason && data.choices[0].finish_reason !== 'stop') {
                throw new Error('查询重写输出未完整结束，请检查输出上限。');
            }
            const content = extractChatCompletionText(data);
            if (!content) {
                throw new Error('查询重写没有返回可用内容。');
            }
            return content;
        }
        recordRequest(state, 'rewrite');
        return await rewriteWithTavern({ prompt, systemPrompt, signal: options.signal });
    }
    
    // Queries as { text, weight }. A search by hand is one query; otherwise the latest lines one by one (see
    // query-split.js), which needs no model, so a failed rewrite does not leave a round without recall.
    async function prepareWeightedQueries(explicitQuery = '', state = ensureState(), options = {}) {
        const baseQuery = getVectorQueryText(state, explicitQuery, options);
        const mode = options.localOnly ? 'local' : String(state.vectorMemory.queryMode || defaultVectorMemory.queryMode);
        state.vectorMemory.lastRewriteIntent = getVectorRewriteIntentText(baseQuery);
        state.vectorMemory.lastInferredKeywords = [];
        if (!baseQuery.trim()) {
            return [];
        }
        const whole = text => ({ text, weight: 1 });
        const distinct = (list, max) => { const seen = new Set(); return list.filter(query => query.text && !seen.has(query.text) && seen.add(query.text)).slice(0, max); };
        const split = String(explicitQuery || '').trim() ? [] : splitRecallQueries(getRecentRecallMessages(state, 8, options));
        const lines = split.length ? split : [whole(baseQuery)];
        if (mode === 'off') {
            return lines;
        }
        if (mode === 'local') {
            return distinct([...lines, ...parseList(state.vectorMemory.keywordTriggers).map(whole)], 8);
        }
        const systemPrompt = '你是剧情记忆检索的查询改写器。最近剧情仅是待分析的材料。只输出 INTENT、Q1-Q5 与 KEYWORDS 七行，不输出解释或思考过程。';
        const rules = String(state.vectorMemory.queryRewritePrompt || defaultVectorMemory.queryRewritePrompt)
            .replace(/输出必须严格为\s*6\s*行/g, '输出必须严格为 7 行');
        const rewriteContext = String(explicitQuery || '').trim()
            ? baseQuery
            : [getRecentRewriteQuery(5, options) || baseQuery, parseList(state.vectorMemory.keywordTriggers).join(' ')].filter(Boolean).join('\n\n关键词提示：');
        const prompt = `${rules}
    ${storyTimeContext(state)}
    
    <最近剧情>
    ${rewriteContext}
    </最近剧情>
    
    先结合前文补全“他、那件事、还记得吗”等指代。只用材料中已出现的名字、物件、地点和时间，不猜未给出的事实。不要照抄最后一句，也不要把问题缩成泛泛的主题词。
    输出 7 行。每条查询尽量带上具体对象和事件，供单独检索。角度与当前情节无关时换用其他相关线索，信息不足可以留空。
    INTENT: 当前情境下，谁需要找回哪段经历、核实什么细节
    Q1: 人物与核心事件，当时发生了什么
    Q2: 这件事的起因、约定或条件
    Q3: 相关地点、时间、物件与人物的联系
    Q4: 相关人物当时的关系、态度或知情范围
    Q5: 后续变化、未解决的问题或最后状态
    KEYWORDS: 最多 6 个原文中的专名或关键物件，用顿号分隔`;
        let rewritten;
        try {
            rewritten = await recallStep(options, '查询改写', 12000, signal =>
                callVectorQueryRewriteModel(prompt, systemPrompt, state, { ...options, signal }));
        } catch (error) {
            if (options.signal?.aborted) throw error;
            state.vectorMemory._rewriteFallback = true;
            state.vectorMemory._rewriteTimeout = !!error.recallTimeout;
            state.vectorMemory.lastRewriteIntent = `${error.recallTimeout ? '改写超时' : '改写失败'}，本轮按原话与近况检索`;
            return lines;
        }
        const payload = parseVectorQueryRewritePayload(rewritten);
        state.vectorMemory._modelUsed = true;
        // A keyword only counts if it really appears in the recent conversation, so a guessed name cannot steer recall.
        const recentText = String(baseQuery).split(/\n\n关键词提示：/)[0].toLowerCase();
        const own = new Set(parseList(state.vectorMemory.keywordTriggers).map(word => word.toLowerCase()));
        state.vectorMemory.lastInferredKeywords = unique(payload.keywords || [])
            .filter(word => recentText.includes(word.toLowerCase()) && !own.has(word.toLowerCase()))
            .slice(0, 6);
        const key = text => String(text || '').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
        const original = key(state.vectorMemory.lastRewriteIntent);
        const queries = unique(payload.queries).map(text => text.slice(0, 260)).filter(text => key(text) && key(text) !== original).slice(0, 5);
        const intent = key(payload.intent) !== original ? payload.intent : '';
        if (!queries.length && !intent) {
            state.vectorMemory._rewriteFallback = true;
            state.vectorMemory.lastRewriteIntent = '改写未提供新线索，按原话与近况检索';
            return lines;
        }
        state.vectorMemory.lastRewriteIntent = intent || queries[0];
        const weak = queries.length < 2 || queries.every(text => key(text).length < 8);
        const context = weak ? lines.filter(q => q.weight < 1).slice(0, 1) : [];
        return distinct([...queries.map(whole), ...(intent && weak ? [whole(intent)] : []),
            ...lines.filter(q => q.weight === 1).slice(0, 2), ...context], 8);
    }

    async function prepareVectorQueries(explicitQuery = '', state = ensureState(), options = {}) {
        return (await prepareWeightedQueries(explicitQuery, state, options)).map(query => query.text);
    }

    // The queries of a round go in one request where the endpoint allows it; what was asked before costs nothing.
    async function getQueryEmbeddings(queries, state, { signal } = {}) {
        if (!usesRemoteEmbedding(state) || queries.length < 2) {
            const embeddings = [];
            for (const query of queries) embeddings.push(await getEmbeddingForText(query, state, { signal }));
            return embeddings;
        }
        const space = querySpaceKey(state);
        const assertCurrent = () => {
            if (ensureState() !== state || querySpaceKey(state) !== space) throw new Error('聊天或向量配置已变化，请在当前聊天重试。');
        };
        const items = [];
        for (const text of queries) {
            const key = await getEmbeddingCacheKey(space, text);
            let embedding = vectorEmbeddingRuntimeCache.get(key);
            if (!Array.isArray(embedding)) { try { embedding = await embeddingCache.get(key); } catch {} }
            items.push({ key, text, embedding: Array.isArray(embedding) ? embedding : null });
        }
        await embedMissing(items.filter(item => !item.embedding), state, { signal, onBatch: async () => {}, check: assertCurrent });
        assertCurrent();
        for (const item of items) vectorEmbeddingRuntimeCache.set(item.key, item.embedding);
        pruneVectorRuntimeCache();
        return items.map(item => item.embedding);
    }
    
    function getAssistantMessageCount() {
        const context = getContext();
        const sourceChat = context.chat || getFallbackChat?.() || [];
        let count = 0;
        for (let i = 0; i < sourceChat.length; i++) {
            const message = sourceChat[i];
            if (message?.mes && !message.is_user && !message.is_system) count++;
        }
        return count;
    }
    
    function getVisibleConversationMessageCount() {
        const context = getContext();
        const sourceChat = context.chat || getFallbackChat?.() || [];
        let count = 0;
        for (let i = 0; i < sourceChat.length; i++) {
            const message = sourceChat[i];
            if (message?.mes && !message.is_system) count++;
        }
        return count;
    }
    
    function getRecentVisibleConversationMessageIds(limit = defaultVectorMemory.contextWindowMessages, options = {}) {
        const max = Math.max(0, Number(limit || 0));
        if (!max) {
            return new Set();
        }
        const excludeMessageId = Number.isInteger(options?.excludeMessageId) ? options.excludeMessageId : null;
        const context = getContext();
        const sourceChat = context.chat || getFallbackChat?.() || [];
        const skipped = getSkippedFloorIds() || new Set();
        const recent = new Set();
        let seenVisible = 0;
        for (let messageId = sourceChat.length - 1; messageId >= 0 && seenVisible < max; messageId--) {
            if (excludeMessageId !== null && messageId === excludeMessageId) continue;
            const message = sourceChat[messageId];
            if (!message?.mes || message.is_system) continue;
            seenVisible++;
            if (!skipped.has(messageId)) recent.add(messageId);
        }
        return recent;
    }
    
    function getVectorRecallSourceRecords(state = ensureState(), records = state.vectorMemory.records || [], options = {}) {
        removeRpVectorCache(state.vectorMemory);
        const scope = options?.validityScope || createValidityScope(state, {
            ...options,
            respectActiveExclude: options?.respectActiveExclude ?? false,
        });
        const allowRecent = options?.allowRecent === true;
        return (Array.isArray(records) ? records : []).filter(record =>
            scope.validateRecallRecord(record, { allowRecent }).valid,
        );
    }
    
    function shouldSkipVectorRecallForRecentWindow(state = ensureState(), options = {}) {
        const contextWindowMessages = Math.max(0, Number(state.vectorMemory.contextWindowMessages ?? defaultVectorMemory.contextWindowMessages));
        if (state.vectorMemory.skipIfAllInContext === false || contextWindowMessages <= 0) {
            return false;
        }
        const records = Array.isArray(state.vectorMemory.records) ? state.vectorMemory.records : [];
        if (!records.length) {
            return false;
        }
        const recentVisibleIds = getRecentVisibleConversationMessageIds(contextWindowMessages, options);
        if (!recentVisibleIds.size) {
            return false;
        }
        removeRpVectorCache(state.vectorMemory);
        const scope = options?.validityScope || createValidityScope(state, {
            ...options,
            respectActiveExclude: options?.respectActiveExclude ?? false,
        });
        // Short-circuit: as soon as ONE valid non-recent record exists, recall must not skip!
        for (let i = 0; i < records.length; i++) {
            if (scope.validateRecallRecord(records[i], { allowRecent: false }).valid) {
                return false;
            }
        }
        return true;
    }
    
    function makeVectorRecordSummary(text, maxChars = defaultVectorMemory.summaryMaxChars) {
        const clean = normalizeLineEndings(stripHtml(text)).replace(/\n{3,}/g, '\n\n').trim();
        if (!clean) {
            return '';
        }
    
        const hasSummaryEnvelope = /<bakemono\b|<summary\b|剧情摘要|阶段总结|多次总结|剧集终了|长期总览|纪元回溯|正文摘要/i.test(text);
        const sectionLines = clean
            .split(/\n+/)
            .map(line => line.trim())
            .filter(line => line.length >= 12)
            .filter(line => (
                /摘要|总结|事件|关系|线索|伏笔|暗线|第四面墙|角色|地点|时间/.test(line)
                && (/[:：]|[【】\[\]]|^[-*➤]/.test(line) || /摘要|总结/.test(line))
            ));
    
        if (sectionLines.length) {
            return getClippedVectorText(sectionLines.slice(0, 8).join('\n'), Math.max(120, Number(maxChars || defaultVectorMemory.summaryMaxChars)));
        }
    
        if (!hasSummaryEnvelope) {
            return '';
        }
    
        return getClippedVectorText(clean, Math.max(120, Number(maxChars || defaultVectorMemory.summaryMaxChars)));
    }
    
    function computeVectorRerankScore(item, queries = [], state = ensureState()) {
        return computeHybridRerankScore(item, {
            keywordBoost: state.vectorMemory.keywordBoost ?? defaultVectorMemory.keywordBoost,
            explicitKeywordCount: parseList(state.vectorMemory.keywordTriggers).length,
        });
    }
    
    function buildDisplayRecallSnapshot(state, hits = [], extra = {}) {
        const list = Array.isArray(hits) ? hits : [];
        return {
            hits: list.map(hit => ({
                id: hit.id,
                title: hit.title || `楼层 #${hit.messageId}`,
                messageId: hit.messageId,
                score: hit.rerankScore ?? hit.score ?? 0,
                rerankScore: hit.rerankScore ?? hit.score ?? 0,
                similarity: hit.similarity ?? 0,
                lexicalScore: hit.lexicalScore ?? 0,
                graphScore: hit.graphScore ?? 0,
                graphHops: hit.graphHops ?? 0,
                graphPath: Array.isArray(hit.graphPath) ? hit.graphPath.slice(0, 6) : [],
                graphPathText: typeof hit.graphPathText === 'string' ? hit.graphPathText : '',
                ...(Number(hit.hierarchyScore || 0) > 0 || hit.hierarchyPathText ? {
                    hierarchyScore: Number(Number(hit.hierarchyScore || 0).toFixed(4)),
                    hierarchyPathText: String(hit.hierarchyPathText || ''),
                    hierarchyReason: String(hit.hierarchyReason || ''),
                    ...(hit.hierarchyExclusive === true ? { hierarchyExclusive: true } : {}),
                } : {}),
                ...(hit.temporalRole || hit.temporalTag || hit.temporalNote ? {
                    ...(hit.temporalRole ? { temporalRole: String(hit.temporalRole) } : {}),
                    ...(hit.temporalTag ? { temporalTag: String(hit.temporalTag) } : {}),
                    ...(hit.temporalNote ? { temporalNote: String(hit.temporalNote) } : {}),
                } : {}),
                preview: hit.preview || toPlainPreview(hit.text || '', 200),
                text: hit.text || '',
                ...recallDisplayDetails(hit),
                matchedTerms: Array.isArray(hit.matchedTerms) ? hit.matchedTerms.slice(0, 8) : [],
                matchedKeywords: Array.isArray(hit.matchedKeywords) ? hit.matchedKeywords.slice(0, 8) : [],
                decisionReason: hit.decisionReason || '',
                recallTier: hit.recallTier || '',
                ...(hit.budgetFallbackFromFull ? { budgetFallbackFromFull: true } : {}),
                ...(hit.isFactMilestone ? { isFactMilestone: true, immutable: !!hit.immutable } : {}),
                ...(hit.isDerivedStateChain ? { isDerivedStateChain: true } : {}),
                ...(hit.isSceneReadback ? {
                    isSceneReadback: true,
                    anchorFloor: hit.anchorFloor,
                    sourceFloors: Array.isArray(hit.sourceFloors) ? [...hit.sourceFloors] : [],
                    sceneComplete: !!hit.sceneComplete,
                    ...(hit.degradedFromFullScene ? { degradedFromFullScene: true } : {}),
                    ...(hit.sceneReadback ? { sceneReadback: hit.sceneReadback } : {}),
                } : {}),
            })),
            query: String(state.vectorMemory?.lastRecallQuery || ''),
            rewriteIntent: String(state.vectorMemory?.lastRewriteIntent || ''),
            diagnostics: extra.diagnostics || null,
            graphFunnel: state.vectorMemory?.lastGraphFunnel ? { ...state.vectorMemory.lastGraphFunnel } : null,
            hierarchyDiagnostics: state.vectorMemory?.lastHierarchyDiagnostics ? { ...state.vectorMemory.lastHierarchyDiagnostics } : null,
            temporalDiagnostics: state.vectorMemory?.lastTemporalDiagnostics ? { ...state.vectorMemory.lastTemporalDiagnostics } : null,
            adaptiveDiagnostics: state.vectorMemory?.lastAdaptiveDiagnostics ? { ...state.vectorMemory.lastAdaptiveDiagnostics } : null,
            recallTrace: state.vectorMemory?.lastRecallTrace ? { ...state.vectorMemory.lastRecallTrace } : null,
            timings: state.vectorMemory?.lastRecallTimings ? { ...state.vectorMemory.lastRecallTimings } : null,
            skippedReason: extra.skippedReason !== undefined
                ? String(extra.skippedReason || '')
                : String(state.vectorMemory?.lastRecallSkippedReason || ''),
            at: String(extra.at || state.vectorMemory?.lastRecallAt || new Date().toISOString()),
            ...(extra.reused ? { reused: true } : {}),
        };
    }

    function clearVectorRecall(reason = '', state = ensureState(), options = {}) {
        recallPlans.delete(state);
        if (options.clearCache || !state.vectorMemory?.enabled) {
            lastAutoRecallCache.delete(state);
            turnDedupeStore.clearState(state);
            sceneContinuityStore.clearState(state);
        }
        if (!options.preserveDisplay) {
            state.vectorMemory.lastDisplayRecall = null;
        }
        if (lexicalState !== state || !state.vectorMemory.records?.length) {
            lexicalIndex.clear();
            lexicalState = state;
        }
        state.vectorMemory.lastHits = [];
        state.vectorMemory.lastQueries = [];
        state.vectorMemory.lastRewriteIntent = '';
        state.vectorMemory.lastInferredKeywords = [];
        state.vectorMemory.lastFactsKeywords = [];
        state.vectorMemory.lastFactsFloors = [];
        state.vectorMemory.lastEmbeddingCandidates = [];
        state.vectorMemory.lastRerankCandidates = [];
        state.vectorMemory.lastGraphFunnel = null;
        state.vectorMemory.lastHierarchyDiagnostics = null;
        state.vectorMemory.lastTemporalDiagnostics = null;
        state.vectorMemory.lastRecallTrace = null;
        if (!options.preserveAdaptiveDiagnostics) {
            state.vectorMemory.lastAdaptiveDiagnostics = null;
        }
        if (!options.preserveVerificationNotices) {
            state.vectorMemory.lastVerificationNotices = null;
        }
        state.vectorMemory.lastQuery = '';
        state.vectorMemory.estimatedChars = 0;
        state.vectorMemory.trimmedHitCount = 0;
        state.vectorMemory.lastRecallSkippedReason = reason;
        return [];
    }
    
    function serializeVectorRecallItem(item, options = {}) {
        const score = Number((item.rerankScore ?? item.score ?? 0).toFixed(4));
        const similarity = Number((item.embeddingScore ?? item.similarity ?? 0).toFixed(4));
        return {
            id: item.id,
            kind: item.kind || 'message',
            recallTier: options.recallTier || item.recallTier || '',
            messageId: item.messageId,
            chunkIndex: item.chunkIndex,
            sourceTextStart: item.sourceTextStart,
            sourceTextEnd: item.sourceTextEnd,
            role: item.role,
            isHidden: !!item.isHidden,
            isSavedSummary: !!item.isSavedSummary,
            ...(item.isEventProjection ? {
                isEventProjection: true,
                eventId: item.eventId || '',
                summaryKey: item.summaryKey || '',
                ...(item.sourceRevision ? { sourceRevision: item.sourceRevision } : {}),
                ...(item.privacyRestricted ? { privacyRestricted: true } : {}),
            } : {}),
            ...(item.isFactMilestone ? { isFactMilestone: true, cardId: item.cardId || '', milestoneId: item.milestoneId || '', ...(item.milestoneBodyHash ? { milestoneBodyHash: item.milestoneBodyHash } : {}), ...(item.immutable ? { immutable: true } : {}) } : {}),
            ...(item.isDerivedStateChain ? { isDerivedStateChain: true } : {}),
            ...(item.isOpenMatter ? { isOpenMatter: true } : {}),
            summaryType: item.summaryType || '',
            guaranteed: item.guaranteed || '',
            factsHint: !!item.factsHint,
            causalHit: !!item.causalHit,
            ...(item.causalExpansion ? { causalExpansion: true } : {}),
            graphRelation: item.graphRelation === true,
            ...(item.hierarchyRelation === true ? { hierarchyRelation: true } : {}),
            ...(item.hierarchyGrounded === true ? { hierarchyGrounded: true } : {}),
            ...(item.hierarchyExclusive === true ? { hierarchyExclusive: true } : {}),
            ...(Number(item.hierarchyScore || 0) > 0 || item.hierarchyPathText ? {
                hierarchyRank: Number(item.hierarchyRank || 0),
                hierarchyScore: Number(Number(item.hierarchyScore || 0).toFixed(4)),
                hierarchyPaths: Array.isArray(item.hierarchyPaths) ? item.hierarchyPaths.slice(0, 6) : [],
                hierarchyPathText: String(item.hierarchyPathText || ''),
                hierarchyReason: String(item.hierarchyReason || ''),
            } : {}),
            ...(item.temporalRole || item.temporalTag || item.temporalNote ? {
                ...(item.temporalRole ? { temporalRole: String(item.temporalRole) } : {}),
                ...(item.temporalTag ? { temporalTag: String(item.temporalTag) } : {}),
                ...(item.temporalNote ? { temporalNote: String(item.temporalNote) } : {}),
            } : {}),
            lexicalEvidence: item.lexicalEvidence === true,
            vectorEvidence: item.vectorEvidence === true,
            ...(item.weakHintOnly ? { weakHintOnly: true } : {}),
            ...(item.summaryText ? { summaryText: options.summaryTextLimit ? getClippedVectorText(item.summaryText, Number(options.summaryTextLimit)) : String(item.summaryText) } : {}),
            ...(item.summaryTitle ? { summaryTitle: String(item.summaryTitle) } : {}),
            ...(typeof item.summaryFallbackAllowed === 'boolean' ? { summaryFallbackAllowed: item.summaryFallbackAllowed } : {}),
            ...(Number.isInteger(item.maxSummaryRecall) && item.maxSummaryRecall >= 0 ? { maxSummaryRecall: item.maxSummaryRecall } : {}),
            ...(item.budgetFallbackFromFull ? { budgetFallbackFromFull: true } : {}),
            ...(item.isSceneReadback ? {
                isSceneReadback: true,
                anchorFloor: item.anchorFloor,
                sourceFloors: Array.isArray(item.sourceFloors) ? [...item.sourceFloors] : [],
                sceneComplete: !!item.sceneComplete,
                ...(item.degradedFromFullScene ? { degradedFromFullScene: true } : {}),
                ...(item.sceneReadback ? { sceneReadback: item.sceneReadback } : {}),
                ...(item.floorFingerprints ? { floorFingerprints: item.floorFingerprints } : {}),
                ...(item.cleaningKey ? { cleaningKey: item.cleaningKey } : {}),
                ...(item.historyAnchor ? { historyAnchor: item.historyAnchor } : {}),
                ...(item.sourceChatIdentity ? { sourceChatIdentity: item.sourceChatIdentity } : {}),
            } : {}),
            title: item.title || `楼层 ${item.messageId}`,
            text: getClippedVectorText(item.text || item.summary || '', Number(options.textLimit || 480)),
            preview: toPlainPreview(item.preview || item.text || item.summary || '', Number(options.previewLimit || 220)),
            matchedText: getClippedVectorText(item.matchedText || item.text || '', 360),
            matchedChunks: item.matchedChunks || 1,
            keywordHits: item.keywordHitsTotal || item.keywordHits || 0,
            lexicalScore: Number((item.lexicalScore || 0).toFixed(4)),
            graphScore: Number((item.graphScore || 0).toFixed(4)),
            graphHops: Number.isInteger(item.graphHops) ? item.graphHops : 0,
            graphPath: Array.isArray(item.graphPath) ? item.graphPath.slice(0, 6) : [],
            graphPathText: typeof item.graphPathText === 'string' ? item.graphPathText : '',
            matchedTerms: Array.isArray(item.matchedTerms) ? item.matchedTerms.slice(0, 8) : [],
            matchedPhrases: Array.isArray(item.matchedPhrases) ? item.matchedPhrases.slice(0, 8) : [],
            matchedKeywords: Array.isArray(item.matchedKeywords) ? item.matchedKeywords.slice(0, 8) : [],
            decisionReason: item.decisionReason || '',
            truncated: !!item.truncated,
            score,
            similarity,
            rerankScore: Number((item.rerankScore ?? score).toFixed(4)),
            ...(item.apiRerankScore != null ? { apiRerankScore: Number(Number(item.apiRerankScore).toFixed(4)) } : {}),
        };
    }
    
    function getVectorFactMilestoneSources(state = ensureState(), options = {}) {
        const factsState = getFactsState ? getFactsState(state) : state?.facts;
        if (!factsState || factsState?.settings?.enabled === false) return [];
        const scope = options?.validityScope || createValidityScope(state, {
            ...options,
            respectActiveExclude: false,
            applyRecentWindow: false,
            preloadSources: false,
        });
        const cards = Array.isArray(factsState.cards) ? factsState.cards : [];
        const context = getContext();
        const sourceChat = context.chat || getFallbackChat?.() || [];
        const floorTimeCache = new Map();
        const storyTimeForFloor = fl => {
            if (!Number.isInteger(fl) || fl < 0) return '';
            if (floorTimeCache.has(fl)) return floorTimeCache.get(fl);
            const t = resolveFloorStoryTime(state, fl, sourceChat);
            floorTimeCache.set(fl, t);
            return t;
        };
        const sources = [];
        for (const card of cards) {
            // Historical memories stay recallable on-demand even after a character/entity is retired;
            // only notes, deleted cards, and evidence-stale/out-of-scope milestones are excluded.
            if (!card || card.kind === 'note' || !card.name) continue;
            const list = allCardMilestones(card);
            for (const ms of list) {
                const scopedMs = scope.scopeMilestoneForUse ? scope.scopeMilestoneForUse(card, ms) : (scope.isMilestoneValidForUse(card, ms) ? ms : null);
                if (!scopedMs) continue;
                const rawBody = effectiveMilestoneText(scopedMs);
                if (!rawBody) continue;
                const fromStale = !!(ms.fromEvidence?.stale === true && !ms.fromUserLocked);
                const floor = Number.isInteger(ms.floor) ? ms.floor : null;
                const sourceFloor = Number.isInteger(ms.sourceFloor) ? ms.sourceFloor : null;
                const isCarried = floor == null && sourceFloor != null;
                const storyTime = milestoneTime(ms, storyTimeForFloor);
                const lookup = isCarried ? () => '' : storyTimeForFloor;
                const copy = value => milestoneCopy(value, floor ?? sourceFloor, lookup);
                const body = copy(rawBody);
                if (!body) continue;
                const timeTag = storyTime
                    ? (isCarried ? ` · 前情 ${storyTime}` : ` · ${storyTime}`)
                    : (isCarried ? ' · 前情记忆' : (floor != null ? ' · 早先' : ''));
                const titleTime = storyTime
                    ? `（${isCarried ? `前情 ${storyTime}` : storyTime}）`
                    : (isCarried ? '（前情）' : '');
                const confTag = ms.confidence === 'guess' ? '【推测】' : (ms.confidence === 'claim' ? '【自述】' : '');
                const isVerifiedProse = ms.excerptSource === 'prose' || (!ms.excerptSource && ms.verified === true);
                const rawExcerpt = effectiveMilestoneExcerpt(ms);
                const hideUnverifiedStaleFromExcerpt = fromStale && !isVerifiedProse && ms.from && String(rawExcerpt || '').includes(ms.from);
                const effExcerpt = hideUnverifiedStaleFromExcerpt ? '' : copy(rawExcerpt);
                const excerptTag = effExcerpt && !body.includes(effExcerpt)
                    ? (isVerifiedProse ? `（原句：${effExcerpt}）` : `（整理时的说法，待核对：${effExcerpt}）`)
                    : '';
                const text = `${card.name}（${ms.field || '历程'}${timeTag}）：${confTag}${body}${excerptTag}`;
                sources.push({
                    id: `vec-ms-${card.id}-${ms.id}`,
                    kind: 'summary',
                    isFactMilestone: true,
                    cardId: card.id,
                    milestoneId: ms.id,
                    milestoneBodyHash: getHash(rawBody),
                    fromStale,
                    immutable: !!ms.immutable,
                    verified: !!ms.verified,
                    confidence: ms.confidence || '',
                    excerptSource: ms.excerptSource || '',
                    ...(storyTime ? { storyTime } : {}),
                    ...(ms.sourceChatId ? { sourceChatId: ms.sourceChatId } : {}),
                    ...(sourceFloor != null ? { sourceFloor } : {}),
                    cardRetired: card.status === 'retired',
                    messageId: floor != null ? floor : -1,
                    sourceMessageIds: floor != null ? [floor] : [],
                    role: 'memory',
                    isHidden: false,
                    isSavedSummary: false,
                    title: `历史里程碑：${card.name}·${ms.field || '历程'}${titleTime}`,
                    text,
                    summary: text,
                    embedText: text,
                    preview: toPlainPreview(text, 180),
                    createdAt: ms.archivedAt || '',
                });
            }
        }
        return sources;
    }

    function formatRecallHits(state, hits) {
        const chat = getContext().chat || getFallbackChat?.() || [];
        const times = new Map();
        const resolve = floor => {
            if (!times.has(floor)) times.set(floor, resolveFloorStoryTime(state, floor, chat));
            return times.get(floor);
        };
        return hits.map(hit => displayMilestoneHit(hit, resolve));
    }

    const eventProjectionMemo = new WeakMap();

    function computeEventProjectionMemoKey(state, rawChat, explicitPov) {
        const stories = Array.isArray(state?.storySummaries) ? state.storySummaries : [];
        const blocks = Array.isArray(state?.blocks) ? state.blocks : [];
        let h = 0x811c9dc5;
        h = fnvMixInt(h, stories.length);
        for (let i = 0; i < stories.length; i++) {
            const s = stories[i];
            const c = String(s?.content || '');
            h = fnvMixInt(h, c.length);
            if (c.length) {
                h = fnvMixInt(h, c.charCodeAt(0));
                h = fnvMixInt(h, c.charCodeAt(c.length >> 1));
                h = fnvMixInt(h, c.charCodeAt(c.length - 1));
            }
            const fl = Array.isArray(s?.sourceMessageIds) ? s.sourceMessageIds.length : 0;
            h = fnvMixInt(h, fl);
        }
        h = fnvMixInt(h, blocks.length);
        for (let i = 0; i < blocks.length; i++) {
            const b = blocks[i];
            if (b?.isGeneratedSummary) continue;
            const c = String(b?.content || '');
            h = fnvMixInt(h, c.length);
            if (c.length) h = fnvMixInt(h, c.charCodeAt(c.length >> 1));
        }
        const chatLen = Array.isArray(rawChat) ? rawChat.length : 0;
        const factsRev = Number(state?.facts?.revision || 0);
        const factsCardLen = Array.isArray(state?.facts?.cards) ? state.facts.cards.length : 0;
        const overlayRev = Number(state?.summaryOverlay?.lastSyncRevision || 0);
        return `${getChatIdentity?.() || ''}|${h.toString(36)}|c${chatLen}|f${factsRev}:${factsCardLen}|o${overlayRev}|p${perspectiveCacheKey(explicitPov)}`;
    }

    function getVectorEventProjectionSources(state = ensureState(), options = {}) {
        if (state?.vectorMemory?.summaryVeinsEnabled !== true) return [];
        const rawChat = getContext().chat || getFallbackChat?.() || [];
        const explicitPov = resolveExplicitPerspective(state);
        const memoKey = options?.excludeMessageId == null ? computeEventProjectionMemoKey(state, rawChat, explicitPov) : '';
        if (memoKey) {
            const cached = eventProjectionMemo.get(state);
            if (cached && cached.key === memoKey) return cached.projections;
        }
        const scope = options?.validityScope || createValidityScope(state, {
            ...options,
            respectActiveExclude: false,
            applyRecentWindow: false,
            preloadSources: false,
        });
        syncPlotVeinLinks(state, {
            chat: rawChat,
            chatId: getChatIdentity?.() || '',
            getSwipeKey: msg => (typeof getMessageVariantKey === 'function' ? getMessageVariantKey(msg) : ''),
            scope,
        });
        const povPeople = explicitPov ? resolvePerspectivePeople(state.facts, explicitPov) : { knownPeople: [], povAliases: [] };
        const projections = buildEventRecallProjections(state, {
            perspective: explicitPov,
            knownPeople: povPeople.knownPeople,
            povAliases: povPeople.povAliases,
        });
        if (memoKey) {
            eventProjectionMemo.set(state, { key: computeEventProjectionMemoKey(state, rawChat, explicitPov), projections });
        }
        return projections;
    }

    function getVectorSourceSignature(state = ensureState(), options = {}) {
        const sigScope = options?.validityScope || createValidityScope(state, {
            ...options,
            respectActiveExclude: false,
            applyRecentWindow: false,
            preloadSources: false,
        });
        const milestoneParts = getVectorFactMilestoneSources(state, { ...options, validityScope: sigScope })
            .map(item => `ms:${item.cardId}:${item.milestoneId}:${item.messageId}:${item.sourceFloor ?? ''}:${item.storyTime || ''}:${item.cardRetired ? 1 : 0}:${item.immutable ? 1 : 0}:${item.verified ? 1 : 0}:${item.fromStale ? 1 : 0}:${item.confidence || ''}:${item.excerptSource || ''}:${item.milestoneBodyHash}:${getHash(item.text || '')}`);
        const requestedExclude = Number.isInteger(options?.excludeMessageId) ? options.excludeMessageId : null;
        const hasPreloadedSources = options?.freshSources !== true
            && options?.validityScope?.sourceMessagesByFloor instanceof Map
            && requestedExclude === (options.validityScope.excludeMessageId ?? null);
        let sourceDigest = '';
        if (hasPreloadedSources) {
            const preMap = options.validityScope.sourceMessagesByFloor;
            if (cachedSourceView && cachedSourceView.byFloor === preMap) {
                sourceDigest = cachedSourceView.digest;
            } else {
                let h1 = 0x811c9dc5;
                let h2 = 0x9e3779b1;
                let count = 0;
                let firstId = -1;
                let lastId = -1;
                for (const item of preMap.values()) {
                    if (count === 0) firstId = Number(item.messageId);
                    lastId = Number(item.messageId);
                    count++;
                    const sh = Number.isInteger(item.sigH1) && Number.isInteger(item.sigH2)
                        ? item
                        : computeFloorSigHashes(item.messageId, item.variantKey, item.cleanedHash, item.summaryHash);
                    h1 = fnvMixInt(h1, sh.sigH1);
                    h2 = fnvMixInt(h2, sh.sigH2);
                }
                sourceDigest = buildSourceDigest(count, firstId, lastId, h1, h2);
            }
        } else {
            sourceDigest = getVectorSourceSnapshot(state, options).digest;
        }
        return [
            getEmbeddingSpaceKey(state),
            JSON.stringify(['index-v5', state.vectorMemory.summaryMaxChars ?? defaultVectorMemory.summaryMaxChars]),
            sourceDigest,
            ...getVectorSavedSummarySources(state, { ...options, validityScope: sigScope })
                .map(source => `saved:${source.type}:${source.hash}:${source.sourceMessageIds.join(',')}:${source.sourceStart}-${source.sourceEnd}:${getHash(source.text || '')}`),
            ...(state.vectorMemory?.summaryVeinsEnabled === true
                ? getVectorEventProjectionSources(state, { ...options, validityScope: sigScope })
                    .map(ev => `ev:${ev.summaryKey}:${ev.eventId}:${ev.sourceRevision}:${getHash(ev.embedText || '')}`)
                : []),
            ...milestoneParts,
        ].join('|');
    }
    
    function getInjectedSummaryHashesForVector(state = ensureState(), options = {}) {
        if (typeof getInjectionSummaryPlan === 'function') {
            const plan = getInjectionSummaryPlan(state, { forVectorIndex: true, excludeMessageId: options?.excludeMessageId ?? null });
            if (plan) return plan.enabled ? new Set(plan.keptSummaryHashes) : new Set();
        }
        const coveredStoryHashes = activeStoryCoverage(state);
        const coveredStageHashes = getActiveCoveredStageHashes(state);
        const graph = resolveSummaryGraph(state);
        const scope = options?.validityScope || createValidityScope(state, {
            ...options,
            respectActiveExclude: false,
            applyRecentWindow: false,
            preloadSources: false,
            summaryGraph: graph,
        });
        // What may go on demand or be omitted by memoryBudgetChars has to be in the index so it stays recallable.
        const stageBlocks = (getStageMemoryBlocks ? getStageMemoryBlocks(state) : state.stageSummaries || [])
            .filter(summary => !coveredStageHashes.has(summary.hash) && scope.isSummaryValidForUse(summary));
        const stagePlan = planStageInjection(state, stageBlocks);
        const epicBlocks = (getActiveEpicMemoryBlocks(state) || []).filter(summary => scope.isSummaryValidForUse(summary));
        const storyBlocks = (state.storySummaries || [])
            .filter(summary => (state.memoryStrategy === memoryStrategies.GENERIC || summary?.carriedOver || summary?.metadata?.carriedOver || summary?.externalImport || summary?.metadata?.externalImport)
                && summary.hash && isMemoryCurrent(state, summary, graph) && scope.isSummaryValidForUse(summary) && !coveredStoryHashes.has(summary.hash));
        const activeStageBlocks = stagePlan.always.filter(summary => summary.hash && isMemoryCurrent(state, summary, graph) && scope.isSummaryValidForUse(summary));
        const memoryBudget = Number(state.injection?.memoryBudgetChars) > 0 ? Number(state.injection.memoryBudgetChars) : 0;
        if (memoryBudget > 0 && state.injection?.enabled !== false) {
            const factsChars = Math.max(0, Number(state.facts?.lastInjection?.chars || 0));
            const planned = planMemoryBudget({
                enabled: true,
                memoryBudget,
                template: String(state.injection?.template || '{{memory}}'),
                fallbackTemplate: '{{memory}}',
                epicBlocks,
                stageBlocks: activeStageBlocks,
                storyBlocks,
                timeText: '',
                factsText: factsChars > 0 ? 'x'.repeat(factsChars) : '',
                vectorText: '',
            });
            if (state.vectorMemory?.enabled && (storyBlocks.length > 0 || activeStageBlocks.length > 1)) {
                const configuredMaxVec = Number(state.vectorMemory?.maxInjectChars);
                const vectorReserveChars = Math.max(
                    400,
                    Number.isFinite(configuredMaxVec) && configuredMaxVec > 0 ? Math.floor(configuredMaxVec) : 2200,
                );
                const remainingAfterVector = memoryBudget - vectorReserveChars;
                let keptStories = new Set();
                let keptStages = new Set();
                if (remainingAfterVector > 80) {
                    const reserved = planMemoryBudget({
                        enabled: true,
                        memoryBudget: remainingAfterVector,
                        template: String(state.injection?.template || '{{memory}}'),
                        fallbackTemplate: '{{memory}}',
                        epicBlocks,
                        stageBlocks: activeStageBlocks,
                        storyBlocks,
                        timeText: '',
                        factsText: factsChars > 0 ? 'x'.repeat(factsChars) : '',
                        vectorText: '',
                    });
                    keptStories = new Set(reserved.plan.keptStoryHashes);
                    keptStages = new Set(reserved.plan.keptStageHashes);
                }
                const newestStageHash = activeStageBlocks.length ? activeStageBlocks[activeStageBlocks.length - 1]?.hash : null;
                if (newestStageHash && planned.plan.keptStageHashes.has(newestStageHash)) {
                    keptStages.add(newestStageHash);
                }
                return new Set([
                    ...planned.plan.keptEpicHashes,
                    ...keptStages,
                    ...keptStories,
                ]);
            }
            return new Set(planned.plan.keptSummaryHashes);
        }
        if (state.injection?.enabled === false) return new Set();
        return new Set([
            ...storyBlocks.map(summary => summary.hash),
            ...activeStageBlocks.map(summary => summary.hash),
            ...epicBlocks.map(summary => summary.hash).filter(Boolean),
        ]);
    }
    
    function getVectorSavedSummarySources(state = ensureState(), options = {}) {
        const summaryMax = Math.max(120, Number(state.vectorMemory.summaryMaxChars || defaultVectorMemory.summaryMaxChars));
        const sources = [];
        const summaryGraph = options?.validityScope?.summaryGraph || resolveSummaryGraph(state);
        const scope = options?.validityScope || createValidityScope(state, {
            ...options,
            respectActiveExclude: false,
            applyRecentWindow: false,
            preloadSources: false,
            summaryGraph,
        });
        const injectedSummaryHashes = getInjectedSummaryHashesForVector(state, { ...options, validityScope: scope });
        const addSummary = (summary, type) => {
            if (!isMemoryCurrent(state, summary, summaryGraph) || !scope.isSummaryValidForUse(summary)) return;
            const raw = stripConfiguredTags(String(summary?.content || ''), ['rpEvents']).trim();
            if (!summary?.hash || !raw) {
                return;
            }
            if (injectedSummaryHashes.has(summary.hash)) {
                return;
            }
            // Prefer live floor links over historical positions. Never attach an unresolved link to an old floor.
            const ids = getFiniteMessageIds(summary.sourceMessageIds || []);
            const hasRange = Number.isFinite(summary.sourceStart) && Number.isFinite(summary.sourceEnd);
            // Legacy links can point only to the first floor of a longer summary.
            const preserveRange = hasRange && !summary.provenance && (!ids.length || summary.sourceEnd - summary.sourceStart > 1);
            const useFloors = type === blockTypes.STORY && !preserveRange
                && (summary.provenance || state.chronicle?.links?.[summary.hash] || !ids.length);
            const sourceMessageIds = useFloors ? summarySourceFloors(state, summary, summaryGraph) : [...new Set(ids)];
            const sourceStart = !useFloors && Number.isFinite(summary.sourceStart)
                ? Number(summary.sourceStart)
                : getSourceStart(sourceMessageIds);
            const sourceEnd = !useFloors && Number.isFinite(summary.sourceEnd)
                ? Number(summary.sourceEnd)
                : getSourceEnd(sourceMessageIds);
            const title = summary.title || getBlockTitle(raw, getKindLabel(type));
            const text = getBlockPlainText(raw) || normalizeLineEndings(stripHtml(raw)).trim();
            if (!text) {
                return;
            }
            sources.push({
                id: `vec-saved-${type}-${summary.hash}`,
                hash: summary.hash,
                type,
                externalImport: Boolean(summary.externalImport || summary.metadata?.externalImport),
                carriedOver: Boolean(summary.carriedOver || summary.metadata?.carriedOver),
                messageId: Number.isFinite(sourceStart) && sourceStart < Number.MAX_SAFE_INTEGER ? sourceStart : Number.MAX_SAFE_INTEGER,
                sourceStart,
                sourceEnd,
                sourceMessageIds,
                title: `${getKindLabel(type)}：${title}`,
                text,
                embedText: getClippedVectorText(text, summaryMax),
                preview: toPlainPreview(text, 180),
                createdAt: summary.createdAt || '',
            });
        };
        (state.storySummaries || [])
            .filter(summary => String(summary?.sourceKind || summary?.metadata?.sourceKind || '') !== 'raw')
            .forEach(summary => addSummary(summary, blockTypes.STORY));
        (state.stageSummaries || []).forEach(summary => addSummary(summary, blockTypes.STAGE));
        (state.epicSummaries || []).forEach(summary => addSummary(summary, blockTypes.EPIC));
        return sources;
    }

    function getSavedFloorSummaryMap(state = ensureState(), options = {}) {
        const map = new Map();
        const context = getContext();
        const sourceChat = context.chat || getFallbackChat?.() || [];
        for (const source of getVectorSavedSummarySources(state, options)) {
            if (source.type !== blockTypes.STORY || !source.text || source.sourceEnd - source.sourceStart > 1) continue;
            const ids = Array.isArray(source.sourceMessageIds)
                ? source.sourceMessageIds.map(Number).filter(n => Number.isInteger(n) && n >= 0)
                : [];
            let floorId = null;
            if (ids.length === 1) {
                floorId = ids[0];
            } else if (ids.length === 2) {
                // Single-turn summary covering [userFloor, aiFloor]: bind to the assistant floor.
                const aiIds = ids.filter(id => sourceChat[id] && !sourceChat[id].is_user);
                if (aiIds.length === 1) {
                    floorId = aiIds[0];
                } else if (!sourceChat[ids[0]] && !sourceChat[ids[1]] && ids[1] - ids[0] === 1) {
                    floorId = ids[1];
                }
            } else if (Number.isInteger(source.sourceStart) && source.sourceStart < Number.MAX_SAFE_INTEGER) {
                if (source.sourceStart === source.sourceEnd) {
                    floorId = Number(source.sourceStart);
                } else if (Number.isInteger(source.sourceEnd) && source.sourceEnd - source.sourceStart === 1) {
                    const a = Number(source.sourceStart), b = Number(source.sourceEnd);
                    if (sourceChat[a]?.is_user && sourceChat[b] && !sourceChat[b].is_user) floorId = b;
                }
            }
            if (Number.isInteger(floorId) && !map.has(floorId)) {
                map.set(floorId, { text: source.text, title: source.title, hash: source.hash });
            }
        }
        return map;
    }

    function buildAutoRecallInputKey(state = ensureState(), options = {}) {
        const excludeMessageId = Number.isInteger(options?.excludeMessageId) ? options.excludeMessageId : null;
        const scope = options?.validityScope || createValidityScope(state, {
            excludeMessageId,
            respectActiveExclude: false,
            applyRecentWindow: false,
            preloadSources: false,
        });
        const factsState = getFactsState ? getFactsState(state) : state.facts;
        const factsSig = factsState?.settings?.enabled === false
            ? 'facts:off'
            : `facts:${Number(factsState?.revision ?? 0)}:${(factsState?.cards || []).map(c => `${c?.id || ''}:${c?.updatedAt || ''}:${c?.status || ''}`).join(',')}`;
        const skipped = [...(getSkippedFloorIds?.(state) || [])].sort((a, b) => a - b).join(',');
        const visibleCount = Math.max(8, Number(state.vectorMemory.contextWindowMessages ?? defaultVectorMemory.contextWindowMessages) + 3);
        const recentQuery = getRecentConversationQuery(visibleCount, { excludeMessageId });
        const prefixSignature = options?.prefixSignature || getVectorSourceSignature(state, { excludeMessageId, validityScope: scope });
        return {
            prefixSignature,
            historyAnchor: scope.historyAnchor,
            chatIdentity: scope.chatIdentity,
            cleaningKey: scope.cleaningKey,
            inputKey: getHash(JSON.stringify([
                recallConfigKey(state),
                perspectiveCacheKey(resolveExplicitPerspective(state, options)),
                state.vectorMemory?.adaptiveSchedulingEnabled === true ? 'ad1' : 'ad0',
                scope.chatIdentity,
                scope.historyAnchor,
                scope.cleaningKey,
                factsSig,
                skipped,
                prefixSignature,
                recentQuery,
            ])),
        };
    }
    
    // The index may still be on its way from local IndexedDB or server sidecar files; nothing decides "missing" before that has been tried once.
    const sidecarTried = new WeakSet();
    const hasRemoteSidecarData = pointer => Boolean(pointer?.path || (pointer?.parts && Object.keys(pointer.parts).length > 0));
    const hasLocalSidecarData = pointer => Boolean(pointer?.signature && pointer?.key);
    const waitsForSidecar = state => !!vectorSidecar && !state.vectorMemory.records?.length
        && (hasRemoteSidecarData(state.vectorMemory.sidecar) || hasLocalSidecarData(state.vectorMemory.localSidecar));
    async function whenRecordsReady(state = ensureState()) {
        if (!vectorSidecar) return false;
        sidecarTried.add(state.vectorMemory);
        return await vectorSidecar.load(state.vectorMemory);
    }
    let sidecarSaveTimer = null;
    let sidecarDeferredTimer = null;
    function cancelVectorTimers() {
        if (indexRun && !indexRun.finished) indexRun.controller.abort();
        clearTimer(vectorIndexTimer);
        vectorIndexTimer = null;
        clearTimer(sidecarSaveTimer);
        sidecarSaveTimer = null;
        clearTimer(sidecarDeferredTimer);
        sidecarDeferredTimer = null;
        cancelFactCardEmbeddingWarm();
        cancelHierarchyWarmup();
    }
    async function runSidecarSave(state, { forceRemote = false, allowEmptyCleanup = false } = {}) {
        if (!vectorSidecar || !state || ensureState() !== state) return null;
        if (waitsForSidecar(state)) {
            // Migrate legacy local-mode server files into IndexedDB once records finish loading, then clean up server files.
            if (!usesRemoteEmbedding(state) && hasRemoteSidecarData(state.vectorMemory.sidecar) && !sidecarTried.has(state.vectorMemory)) {
                void whenRecordsReady(state).then(() => {
                    if (ensureState() === state) scheduleSidecarSave(state, { forceRemote, allowEmptyCleanup });
                });
            }
            return null;
        }
        try {
            const remoteEnabled = usesRemoteEmbedding(state);
            const result = await vectorSidecar.save(state.vectorMemory, { remoteEnabled, forceRemote, allowEmptyCleanup });
            if (ensureState() !== state) return result;
            if (result?.changed) saveState();
            if (result?.deferred && result.waitMs > 0 && remoteEnabled) {
                clearTimer(sidecarDeferredTimer);
                const delay = Math.min(Math.max(result.waitMs, 5000), 60 * 60 * 1000);
                sidecarDeferredTimer = setTimer(() => {
                    sidecarDeferredTimer = null;
                    void runSidecarSave(state, { forceRemote: false });
                }, delay);
            }
            return result;
        } catch (error) {
            // The records stay safe in local IndexedDB (or chat metadata fallback) until a later sync succeeds.
            console.warn('[BakemonoMemory] vector index file could not be written', error);
            return null;
        }
    }
    function scheduleSidecarSave(state, { forceRemote = false, allowEmptyCleanup = false, delayMs = 2000 } = {}) {
        if (!vectorSidecar || !state) return;
        clearTimer(sidecarSaveTimer);
        sidecarSaveTimer = setTimer(() => {
            sidecarSaveTimer = null;
            void runSidecarSave(state, { forceRemote, allowEmptyCleanup });
        }, delayMs);
    }
    function flushSidecarSave(state = ensureState()) {
        if (!vectorSidecar || !state || ensureState() !== state || waitsForSidecar(state)) return Promise.resolve(null);
        if (!usesRemoteEmbedding(state)) return Promise.resolve(null);
        const status = vectorSidecar.getPendingRemoteStatus?.(state.vectorMemory);
        if (!status?.pending) return Promise.resolve(null);
        clearTimer(sidecarSaveTimer);
        sidecarSaveTimer = null;
        clearTimer(sidecarDeferredTimer);
        sidecarDeferredTimer = null;
        return runSidecarSave(state, { forceRemote: true });
    }

    function markVectorIndexDirty(reason = 'changed', state = ensureState()) {
        if (waitsForSidecar(state) && !sidecarTried.has(state.vectorMemory)) {
            void whenRecordsReady(state).then(() => { if (ensureState() === state) markVectorIndexDirty(reason, state); });
            return;
        }
        // Any chat/source mutation closes an active reroll exclusion window so stale hits never inject later.
        const activePlan = recallPlans.get(state);
        if (activePlan && activePlan.allowedExcludeMessageId != null) {
            activePlan.allowedExcludeMessageId = null;
        }
        // Migrate inline or legacy local-mode server vectors silently (no-op once up to date).
        scheduleSidecarSave(state);
        if (state.vectorMemory.records?.length && state.vectorMemory.lastIndexedSignature === getVectorSourceSignature(state)) {
            if (state.vectorMemory.dirty) {
                state.vectorMemory.dirty = false;
                state.vectorMemory.dirtyReason = '';
                if (String(state.vectorMemory.lastRecallSkippedReason || '').startsWith('索引待刷新：')) state.vectorMemory.lastRecallSkippedReason = '';
                saveState();
            }
            return;
        }
        state.vectorMemory.dirty = true;
        state.vectorMemory.dirtyReason = reason;
        clearVectorRecall(`索引待刷新：${reason}`, state, { preserveDisplay: true });
        saveState();
        scheduleVectorAutoIndex(reason);
    }
    
    function scheduleVectorAutoIndex(reason = 'auto') {
        const state = ensureState();
        if (!state.vectorMemory.enabled || state.vectorMemory.autoIndex === false || pausedIndexStates.has(state) || state.vectorMemory.lastIndexError) {
            return;
        }
        clearTimer(vectorIndexTimer);
        vectorIndexTimer = setTimer(async () => {
            if (ensureState() !== state || pausedIndexStates.has(state) || state.vectorMemory.lastIndexError || indexRun?.state === state
                || !state.vectorMemory.enabled || state.vectorMemory.autoIndex === false) return;
            const configuration = indexConfigurationKey(state);
            try {
                await buildVectorMemoryIndex({ silent: true, reason });
            } catch (error) {
                if (ensureState() !== state || pausedIndexStates.has(state) || configuration !== indexConfigurationKey(state)) return;
                if (error.kind === 'dimension' && error.actualDimension) forceVectorRebuild.set(state, error.actualDimension);
                state.vectorMemory.lastIndexError = '自动索引已暂停：上次请求未完成。请检查已保存配置后，点击“建立 / 刷新索引”重试。';
                saveState();
                renderWorkbenchScope(workbenchRenderScopes.VECTOR, state.vectorMemory.lastIndexError);
                toastr.warning(`向量自动索引失败：${error?.message || error} 自动索引已暂停，请手动重试。`);
            }
        }, 1200);
    }

    function deferSourceUpdate(state) {
        state.vectorMemory.dirty = true;
        state.vectorMemory.dirtyReason = '正文仍在更新';
        clearVectorRecall(sourceUpdatingMessage, state, { preserveDisplay: true });
        saveState();
        renderWorkbenchScope(workbenchRenderScopes.VECTOR, sourceUpdatingMessage);
        scheduleVectorAutoIndex('正文稳定后刷新');
        return [];
    }
    
    function usesPhoneEmbedding(state) {
        return state?.vectorMemory?.embeddingProvider === 'phone' && !!phoneEmbed?.isReady?.();
    }

    function usesRemoteEmbedding(state) {
        return state?.vectorMemory?.embeddingProvider === 'custom-openai' || usesPhoneEmbedding(state);
    }

    function getEmbeddingSpaceKey(state) {
        const config = state.vectorMemory;
        if (usesPhoneEmbedding(state)) {
            return JSON.stringify(['embedding-native-v2', 'phone', phoneEmbed.spaceKey?.() || 'default',
                'native' + (maxDimensions(config) ? ':' + maxDimensions(config) : '')]);
        }
        const effectiveProvider = config.embeddingProvider === 'phone' ? 'local' : (config.embeddingProvider || 'local');
        if (effectiveProvider === 'custom-openai') {
            return JSON.stringify(['embedding-native-v2', effectiveProvider, embedSpaceKey(customEmbeddingConfig(config)), maxDimensions(config)]);
        }
        // Versioned pure-local lexical index space key: skips dead local pseudo-vector computation & storage
        // while keeping `'embedding-local-v2'` lineage intact and leaving remote ('custom-openai' / 'phone') spaces untouched.
        return JSON.stringify(['embedding-local-v2-lexical', effectiveProvider, '', '', 0]);
    }

    const querySpaceKey = state => usesRemoteEmbedding(state)
        ? JSON.stringify([getEmbeddingSpaceKey(state), 'query', state.vectorMemory.records?.[0]?.embedding?.length || 0])
        : getEmbeddingSpaceKey(state);
    const maxDimensions = config => Math.max(0, Math.floor(Number(config?.embeddingMaxDimensions) || 0));
    // Keeps the first N values (the model's own shorter vector for Matryoshka-trained models); compactEmbedding
    // then normalises it again.
    function capDimensions(vector, config) {
        const cap = maxDimensions(config);
        return cap && vector.length > cap ? vector.slice(0, cap) : vector;
    }

    async function getEmbeddingForText(text, state = ensureState(), options = {}) {
        const source = String(text || '');
        const space = getEmbeddingSpaceKey(state);
        const noCache = options.noCache === true;
        const cacheKey = noCache ? '' : (options.key || await getEmbeddingCacheKey(querySpaceKey(state), source));
        const assertCurrent = () => {
            if (options.signal?.aborted) throw new Error('索引已暂停，已完成片段可在下次继续使用。');
            if (options.skipCurrentCheck) return;
            if (ensureState() !== state || getEmbeddingSpaceKey(state) !== space || (options.space && options.space !== space)) throw new Error('聊天或向量配置已变化，请在当前聊天重试。');
        };
        assertCurrent();
        if (!noCache && Array.isArray(vectorEmbeddingRuntimeCache.get(cacheKey))) {
            return vectorEmbeddingRuntimeCache.get(cacheKey);
        }
        const dimensions = Math.max(32, Number(state.vectorMemory.embeddingDimensions || defaultVectorMemory.embeddingDimensions));
        if (usesRemoteEmbedding(state)) {
            let embedding;
            if (!noCache) {
                try { embedding = await embeddingCache.get(cacheKey); } catch {}
                assertCurrent();
            }
            if (!embedding) {
                const rawVec = usesPhoneEmbedding(state)
                    ? (recordRequest(state, 'embedding'), validEmbedding((await phoneEmbed.embed([source], { signal: options.signal }))?.[0]))
                    : validEmbedding((await fetchCustomEmbeddings([source], state, options))?.[0]);
                embedding = compactEmbedding(capDimensions(rawVec, state.vectorMemory), dimensions);
                assertCurrent();
                if (!noCache) {
                    try { await embeddingCache.put(cacheKey, embedding); } catch {}
                }
            }
            assertCurrent();
            if (!noCache) {
                vectorEmbeddingRuntimeCache.set(cacheKey, embedding);
                pruneVectorRuntimeCache();
            }
            return embedding;
        }
        const embedding = compactEmbedding(createLocalEmbedding(source, dimensions), dimensions);
        if (!noCache) {
            vectorEmbeddingRuntimeCache.set(cacheKey, embedding);
            pruneVectorRuntimeCache();
        }
        return embedding;
    }
    
    function customEmbeddingConfig(config) {
        const api = config.customApi || {};
        const limits = normalizeEmbedLimits(api.limits);
        const base = String(api.baseUrl || '').trim();
        let url = base;
        if (base && limits.protocol !== 'ollama') {
            try { url = getCustomEmbeddingsUrl(base); } catch { /* invalid draft is validated before sending */ }
        }
        return { url, model: String(api.model || '').trim(), limits };
    }

    function fetchCustomEmbeddings(texts, state, options) {
        return embedTexts({ ...options, embed: customEmbeddingConfig(state.vectorMemory),
            key: String(state.vectorMemory.customApi?.apiKey || '').trim(), texts, fetch: requestLog?.fetch?.(fetchImpl, options?.requestKind === 'cardEmbedding' ? '剧情 · 实体向量' : '剧情 · 向量', {extra:[state.vectorMemory.customApi?.apiKey], compact:true}) || fetchImpl,
            onDispatch: options?.onDispatch || (() => recordRequest(state, 'embedding')), onDiagnostic: requestLog ? undefined : phoneEmbed?.logFailure });
    }

    function validEmbedding(embedding) {
        if (!Array.isArray(embedding) || !embedding.length || embedding.length > 16384 || !embedding.some(value => value !== 0) || !embedding.every(value => typeof value === 'number' && Number.isFinite(value))) {
            throw new Error('嵌入向量接口没有返回有效数值向量，请确认模型支持 embeddings。');
        }
        return embedding.map(Number);
    }

    function normalizeRerankScore(raw) {
        const value = Number(raw);
        if (!Number.isFinite(value)) return null;
        if (value >= 0 && value <= 1) return value;
        return 1 / (1 + Math.exp(-Math.max(-20, Math.min(20, value))));
    }

    async function fetchCustomRerank(queryText, documents, state = ensureState(), options = {}) {
        const rerankConfig = state.vectorMemory.rerankCustomApi || {};
        const { baseUrl, apiKey } = resolveSearchEndpoint(state.vectorMemory, rerankConfig, phoneEmbed?.endpoint?.());
        const model = String(rerankConfig.model || '').trim();
        if (!baseUrl || !model) {
            throw new Error('重排接口需要填写精排模型；接口地址和密钥可留空复用嵌入接口。');
        }
        const docs = (Array.isArray(documents) ? documents : []).map(doc => String(doc || ''));
        if (!docs.length) return new Map();
        const data = await runApiRequest({
            url: getCustomRerankUrl(baseUrl),
            fetchImpl: requestLog?.fetch?.(fetchImpl, '剧情 · 精排', {extra:[apiKey], trace:{kind:'rerank'}}) || fetchImpl,
            onDispatch: () => recordRequest(state, 'rerank'),
            signal: options.signal,
            timeoutMs: 25000,
            formatError: response => formatApiFailure(response, '向量精排接口请求失败'),
            init: {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
                },
                body: JSON.stringify({ model, query: String(queryText || ''), documents: docs, top_n: docs.length }),
            },
        });
        const rows = Array.isArray(data?.results) ? data.results : Array.isArray(data?.data) ? data.data : null;
        if (!rows || !rows.length) {
            throw new Error('向量精排接口没有返回有效的 results 列表，请确认模型支持 /v1/rerank。');
        }
        const scores = new Map();
        for (const row of rows) {
            const idx = Number(row?.index);
            const norm = normalizeRerankScore(row?.relevance_score ?? row?.score);
            if (Number.isInteger(idx) && idx >= 0 && idx < docs.length && norm !== null) {
                scores.set(idx, norm);
            }
        }
        if (!scores.size) {
            throw new Error('向量精排接口返回中没有可读取的相关度分数。');
        }
        return scores;
    }

    async function embedMissing(items, state, { signal, onBatch, check, reusable, expectedDimension, requestKind = 'embedding', cacheToVectorRuntime = true }) {
        if (!items.length) return;
        const dimensions = Math.max(32, Number(state.vectorMemory.embeddingDimensions || defaultVectorMemory.embeddingDimensions));
        let completed = 0, failed = 0, firstFailure;
        const accept = async (index, row) => {
            check();
            const item = items[index];
            const embedding = compactEmbedding(capDimensions(validEmbedding(row), state.vectorMemory), dimensions);
            if (expectedDimension && expectedDimension !== embedding.length)
                throw Object.assign(new Error('向量维度已变化，请重建索引。'), { kind: 'dimension', actualDimension: embedding.length });
            expectedDimension ||= embedding.length;
            item.embedding = embedding;
            reusable?.set(item.key, embedding);
            if (cacheToVectorRuntime) {
                vectorEmbeddingRuntimeCache.set(item.key, embedding);
                pruneVectorRuntimeCache();
            }
            try { await embeddingCache.put(item.key, embedding); } catch {}
            if (++completed % 8 === 0) await onBatch(8);
        };
        const options = { signal, requestKind, collect: false, onItem: accept, onDispatch: () => recordRequest(state, requestKind), ...(reusable ? { onRejected: (_index, error) => {
            failed++;
            firstFailure ||= error;
        } } : {}) };
        const texts = items.map(item => item.text);
        const rows = usesPhoneEmbedding(state)
            ? await phoneEmbed.embed(texts, options)
            : await fetchCustomEmbeddings(texts, state, options);
        if (rows?.length && !completed && !failed) {
            recordRequest(state, requestKind);
            for (let i = 0; i < items.length; i++) await accept(i, rows[i]);
        }
        if (completed % 8) await onBatch(completed % 8);
        if (failed) throw new Error(`有 ${failed} 段未能向量化。已保留剧情和原索引，成功片段可复用。${firstFailure.message}`);
    }

    const forceVectorRebuild = new WeakMap();
    async function buildVectorMemoryIndex({ silent = false, rebuild = false, excludeMessageId = null } = {}) {
        const state = ensureState();
        const normalizedExclude = Number.isInteger(excludeMessageId) && excludeMessageId >= 0 ? excludeMessageId : null;
        if (waitsForSidecar(state)) {
            await whenRecordsReady(state);
            if (ensureState() !== state) return state.vectorMemory.records || [];
        }
        try {
            if (auditStaleEvidence?.(state)?.mutated) saveState();
        } catch {}
        removeRpVectorCache(state.vectorMemory);
        if (silent && (pausedIndexStates.has(state) || state.vectorMemory.lastIndexError)) return state.vectorMemory.records || [];
        if (!silent) {
            pausedIndexStates.delete(state);
            state.vectorMemory.lastIndexError = '';
            if (rebuild) lastAutoRecallCache.delete(state);
        }
        if (indexRun && (indexRun.state !== state || indexRun.excludeMessageId !== normalizedExclude)) {
            indexRun.controller.abort();
            indexRun = null;
        }
        if (indexRun) return indexRun.promise;
        const controller = new AbortController();
        const run = { controller, state, excludeMessageId: normalizedExclude };
        const configuration = indexConfigurationKey(state);
        indexRun = run;
        run.promise = (async () => {
            // Keep this build's completed embeddings across source-only retries.
            const reusable = new Map();
            for (let attempt = 0; attempt < 3; attempt++) {
                try {
                    if (configuration !== indexConfigurationKey(state)) throw new Error('向量配置已变化，本次索引未覆盖原索引。');
                    return await performIndexBuild({ silent, signal: controller.signal, reusable, configuration, excludeMessageId: normalizedExclude });
                }
                catch (error) {
                    if (!(error instanceof VectorSourceChanged) || ensureState() !== state || controller.signal.aborted) throw error;
                    if (attempt < 2) {
                        await waitForSourceSettle();
                        if (ensureState() !== state || controller.signal.aborted) throw new Error('索引已暂停或聊天已切换。');
                        continue;
                    }
                    deferSourceUpdate(state);
                    return false;
                }
            }
        })().catch(error => {
            if (controller.signal.aborted && pausedIndexStates.has(state) && ensureState() === state) return false;
            if (ensureState() === state && configuration === indexConfigurationKey(state) && !controller.signal.aborted) {
                if (error.kind === 'dimension' && error.actualDimension) forceVectorRebuild.set(state, error.actualDimension);
                state.vectorMemory.lastIndexError = '自动索引已暂停：上次请求未完成。请检查已保存配置后，点击“建立 / 刷新索引”重试。';
                saveState();
            }
            throw error;
        }).finally(() => {
            if (indexRun === run) indexRun = null;
        });
        return run.promise;
    }

    function pauseVectorIndex() {
        const state = ensureState();
        pausedIndexStates.add(state);
        clearTimer(vectorIndexTimer);
        indexRun?.controller.abort();
        cancelFactCardEmbeddingWarm();
        renderWorkbenchScope(workbenchRenderScopes.VECTOR, '索引已暂停；点击建立 / 刷新索引继续。已完成片段会尽可能复用。');
    }

    function indexConfigurationKey(state) {
        return JSON.stringify([getEmbeddingSpaceKey(state), state.scanRules?.includeTags, state.scanRules?.excludeTags, state.scanRules?.includeHidden !== false,
            ...['enabled', 'summaryMaxChars', 'maxIndexedMessages', 'includeHidden', 'includeUser', 'excludeTags', 'summaryTags']
                .map(key => state.vectorMemory[key] ?? defaultVectorMemory[key])]);
    }

    function collectVectorRecords(state, options = {}) {
        const records = [];
        const isRemote = usesRemoteEmbedding(state);
        const summaryMax = Math.max(120, Number(state.vectorMemory.summaryMaxChars || defaultVectorMemory.summaryMaxChars));
        const nowIso = new Date().toISOString();
        const sourceList = getVectorSourceSnapshot(state, options).list;

        for (let i = 0; i < sourceList.length; i++) {
            const { message, messageId, variantKey, cleanedText, summaryText, msgRecordId, sumRecordId } = sourceList[i];
            const fullText = String(cleanedText || '').trim();
            const summaryContent = String(summaryText || '').trim();
            if (!fullText && !summaryContent) {
                continue;
            }
            const role = message.is_user ? 'user' : message.is_system ? 'hidden' : 'assistant';
            if (summaryContent) {
                // The whole summary is what gets injected; only the embedding input is bounded.
                const embedText = isRemote ? summaryContent : getClippedVectorText(summaryContent, summaryMax);
                records.push({
                    id: sumRecordId || `vec-${getHash(`${messageId}|${variantKey}|summary|${summaryContent}`)}`,
                    kind: 'summary',
                    messageId,
                    chunkIndex: 0,
                    role,
                    isHidden: !!message.is_system,
                    title: `${message.is_user ? '用户摘要' : message.is_system ? '隐藏摘要' : '助手摘要'} #${messageId}`,
                    text: summaryContent,
                    summary: summaryContent,
                    preview: toPlainPreview(summaryContent, 180),
                    embedText: String(embedText || ''),
                    createdAt: nowIso,
                });
            }
            if (fullText) records.push({
                id: msgRecordId || `vec-${getHash(`${messageId}|${variantKey}|message|${fullText}`)}`,
                kind: 'message',
                messageId,
                chunkIndex: 0,
                role,
                isHidden: !!message.is_system,
                title: `${message.is_user ? '用户' : message.is_system ? '隐藏楼层' : '助手'} #${messageId}`,
                text: fullText,
                summary: '',
                preview: toPlainPreview(fullText, 180),
                embedText: fullText,
                createdAt: nowIso,
            });
        }
    
        for (const source of getVectorSavedSummarySources(state, options)) {
            records.push({
                id: source.id,
                kind: 'summary',
                messageId: source.messageId,
                memoryHash: source.hash,
                chunkIndex: 0,
                role: 'memory',
                isHidden: false,
                isSavedSummary: true,
                ...(source.externalImport ? { externalImport: true } : {}),
                ...(source.carriedOver ? { carriedOver: true } : {}),
                summaryType: source.type,
                sourceStart: source.sourceStart,
                sourceEnd: source.sourceEnd,
                sourceMessageIds: source.sourceMessageIds,
                title: source.title,
                text: source.text,
                summary: source.text,
                preview: source.preview,
                embedText: String((isRemote ? source.text : source.embedText) || ''),
                createdAt: source.createdAt || nowIso,
            });
        }

        // Archived emotional/relationship & immutable key-fact milestones join the on-demand recall layer (0 constant tokens).
        for (const evProj of getVectorEventProjectionSources(state, options)) {
            records.push({
                ...evProj,
                chunkIndex: 0,
                embedText: String(evProj.embedText || ''),
            });
        }
        for (const ms of getVectorFactMilestoneSources(state, options)) {
            records.push({
                ...ms,
                chunkIndex: 0,
                embedText: String(ms.embedText || ''),
            });
        }
    
        return records;
    }

    async function performIndexBuild({ silent = false, signal, reusable = new Map(), configuration, excludeMessageId = null } = {}) {
        const state = ensureState();
        const indexScopeOpts = Number.isInteger(excludeMessageId) && excludeMessageId >= 0 ? { excludeMessageId } : {};
        const signature = getVectorSourceSignature(state, indexScopeOpts);
        const space = getEmbeddingSpaceKey(state);
        if (silent && !state.vectorMemory.dirty && state.vectorMemory.lastIndexedSignature === signature) {
            return state.vectorMemory.records || [];
        }
        const isRemote = usesRemoteEmbedding(state);
        const targetDimension = isRemote ? forceVectorRebuild.get(state) : 0;
        const prevRecords = Array.isArray(state.vectorMemory.records) ? state.vectorMemory.records : [];
        const canIncrementalReuse = !targetDimension && state.vectorMemory.lastIndexedSpace === space && prevRecords.length > 0;
        let prevById = null;
        let reusablePopulated = false;
        const ensurePrevById = () => {
            if (prevById) return prevById;
            prevById = new Map();
            for (let i = 0; i < prevRecords.length; i++) {
                const prev = prevRecords[i];
                if (!isRemote) {
                    if (prev?.embeddingFormat === 'lexical-v1' && canIncrementalReuse && prev.id && !prevById.has(prev.id)) {
                        prevById.set(prev.id, prev);
                    }
                } else if (prev?.embeddingFormat === 'native-v1' && prev.embeddingKey && Array.isArray(prev.embedding) && prev.embedding.length) {
                    reusable.set(prev.embeddingKey, prev.embedding);
                    if (canIncrementalReuse && prev.id && !prevById.has(prev.id)) prevById.set(prev.id, prev);
                }
            }
            reusablePopulated = true;
            return prevById;
        };
        const ensureRemoteReusable = () => {
            if (!isRemote || reusablePopulated) return;
            for (let i = 0; i < prevRecords.length; i++) {
                const prev = prevRecords[i];
                if (prev?.embeddingFormat === 'native-v1' && prev.embeddingKey && Array.isArray(prev.embedding) && prev.embedding.length) {
                    reusable.set(prev.embeddingKey, prev.embedding);
                }
            }
            reusablePopulated = true;
        };
        let reused = 0;
        const progress = { done: 0, total: 0 };
        if (indexRun?.state === state) indexRun.progress = progress;
        const current = message => { if (signal.aborted || ensureState() !== state || space !== getEmbeddingSpaceKey(state)) throw new Error(message); };
        const report = async count => {
            progress.done += count;
            renderWorkbenchScope(workbenchRenderScopes.VECTOR, `索引处理中：${progress.done} / ${progress.total} 段，复用 ${reused} 段。`);
            await yieldToUi();
        };

        // Direct streaming incremental assembly: avoids allocating 20k throwaway record objects,
        // 20k `toPlainPreview()` calls, 20k `Date.toISOString()` calls, and a 20k `prevById` Map
        // whenever prefix records match positionally (e.g., normal append-only turns).
        const finalRecords = [];
        const dirtyRecords = [];
        const dirtySlots = [];
        let dimensions = 0;
        let prevCursor = 0;
        const summaryMax = Math.max(120, Number(state.vectorMemory.summaryMaxChars || defaultVectorMemory.summaryMaxChars));
        const nowIso = new Date().toISOString();
        const expectedFormat = isRemote ? 'native-v1' : 'lexical-v1';

        const tryReuseMessageRecord = (id, kind, messageId, title, text, summary, isHidden) => {
            if (!canIncrementalReuse) return null;
            let prev = prevCursor < prevRecords.length ? prevRecords[prevCursor] : null;
            if (prev && prev.id === id) {
                prevCursor++;
            } else {
                prev = ensurePrevById().get(id) || null;
            }
            if (!prev || prev.embeddingFormat !== expectedFormat) return null;
            if (prev.text !== text || (prev.summary || '') !== summary || prev.title !== title
                || prev.kind !== kind || prev.messageId !== messageId || !!prev.isHidden !== isHidden) {
                return null;
            }
            if (isRemote) {
                if (!Array.isArray(prev.embedding) || !prev.embedding.length || !prev.embeddingKey) return null;
                if (dimensions && dimensions !== prev.embedding.length) return null;
                dimensions = prev.embedding.length;
                vectorEmbeddingRuntimeCache.set(prev.embeddingKey, prev.embedding);
            }
            reused++;
            return prev;
        };

        const sourceList = getVectorSourceSnapshot(state, indexScopeOpts).list;
        for (let i = 0; i < sourceList.length; i++) {
            const { message, messageId, variantKey, cleanedText, summaryText, msgRecordId, sumRecordId } = sourceList[i];
            const fullText = String(cleanedText || '').trim();
            const summaryContent = String(summaryText || '').trim();
            if (!fullText && !summaryContent) continue;
            const role = message.is_user ? 'user' : message.is_system ? 'hidden' : 'assistant';
            const isHidden = !!message.is_system;
            if (summaryContent) {
                const id = sumRecordId || `vec-${getHash(`${messageId}|${variantKey}|summary|${summaryContent}`)}`;
                const title = `${message.is_user ? '用户摘要' : message.is_system ? '隐藏摘要' : '助手摘要'} #${messageId}`;
                const reusedRec = tryReuseMessageRecord(id, 'summary', messageId, title, summaryContent, summaryContent, isHidden);
                if (reusedRec) {
                    finalRecords.push(reusedRec);
                } else {
                    const embedText = isRemote ? summaryContent : getClippedVectorText(summaryContent, summaryMax);
                    const rec = {
                        id,
                        kind: 'summary',
                        messageId,
                        chunkIndex: 0,
                        role,
                        isHidden,
                        title,
                        text: summaryContent,
                        summary: summaryContent,
                        preview: toPlainPreview(summaryContent, 180),
                        embedText: String(embedText || ''),
                        createdAt: nowIso,
                    };
                    dirtySlots.push(finalRecords.length);
                    dirtyRecords.push(rec);
                    finalRecords.push(rec);
                }
            }
            if (fullText) {
                const id = msgRecordId || `vec-${getHash(`${messageId}|${variantKey}|message|${fullText}`)}`;
                const title = `${message.is_user ? '用户' : message.is_system ? '隐藏楼层' : '助手'} #${messageId}`;
                const reusedRec = tryReuseMessageRecord(id, 'message', messageId, title, fullText, '', isHidden);
                if (reusedRec) {
                    finalRecords.push(reusedRec);
                } else {
                    const rec = {
                        id,
                        kind: 'message',
                        messageId,
                        chunkIndex: 0,
                        role,
                        isHidden,
                        title,
                        text: fullText,
                        summary: '',
                        preview: toPlainPreview(fullText, 180),
                        embedText: fullText,
                        createdAt: nowIso,
                    };
                    dirtySlots.push(finalRecords.length);
                    dirtyRecords.push(rec);
                    finalRecords.push(rec);
                }
            }
        }

        const extraCollected = [];
        for (const source of getVectorSavedSummarySources(state, indexScopeOpts)) {
            extraCollected.push({
                id: source.id,
                kind: 'summary',
                messageId: source.messageId,
                memoryHash: source.hash,
                chunkIndex: 0,
                role: 'memory',
                isHidden: false,
                isSavedSummary: true,
                ...(source.externalImport ? { externalImport: true } : {}),
                ...(source.carriedOver ? { carriedOver: true } : {}),
                summaryType: source.type,
                sourceStart: source.sourceStart,
                sourceEnd: source.sourceEnd,
                sourceMessageIds: source.sourceMessageIds,
                title: source.title,
                text: source.text,
                summary: source.text,
                preview: source.preview,
                embedText: String((isRemote ? source.text : source.embedText) || ''),
                createdAt: source.createdAt || nowIso,
            });
        }
        if (state.vectorMemory?.summaryVeinsEnabled === true
            && state.vectorMemory?.chunkedColdBuildEnabled !== false
            && !Number.isFinite(Number(state.summaryOverlay?.linksSyncedRevision))
            && ((state.storySummaries?.length || 0) + (state.blocks?.length || 0)) >= 64) {
            await syncPlotVeinLinksAsync(state, {
                chat: getContext().chat || getFallbackChat?.() || [],
                chatId: getChatIdentity?.() || '',
                getSwipeKey: msg => (typeof getMessageVariantKey === 'function' ? getMessageVariantKey(msg) : ''),
                scope: indexScopeOpts.validityScope,
                signal,
                isCurrent: () => !signal?.aborted && ensureState() === state && configuration === indexConfigurationKey(state),
                timeBudgetMs: 12,
                yieldToUi,
            });
            current('索引已暂停或聊天配置已切换，已完成片段会在继续时复用。');
        }
        for (const evProj of getVectorEventProjectionSources(state, indexScopeOpts)) {
            extraCollected.push({
                ...evProj,
                chunkIndex: 0,
                embedText: String(evProj.embedText || ''),
            });
        }
        for (const ms of getVectorFactMilestoneSources(state, indexScopeOpts)) {
            extraCollected.push({
                ...ms,
                chunkIndex: 0,
                embedText: String(ms.embedText || ''),
            });
        }
        for (let i = 0; i < extraCollected.length; i++) {
            const rec = extraCollected[i];
            let prev = null;
            if (canIncrementalReuse) {
                const cand = prevCursor < prevRecords.length ? prevRecords[prevCursor] : null;
                if (cand && cand.id === rec.id) {
                    prev = cand;
                    prevCursor++;
                } else {
                    prev = ensurePrevById().get(rec.id) || null;
                }
            }
            if (prev
                && prev.embeddingFormat === expectedFormat
                && prev.text === rec.text
                && (prev.summary || '') === (rec.summary || '')
                && prev.title === rec.title
                && prev.kind === rec.kind
                && prev.messageId === rec.messageId
                && !!prev.isHidden === !!rec.isHidden
                && (prev.milestoneBodyHash || '') === (rec.milestoneBodyHash || '')
                && !!prev.immutable === !!rec.immutable
                && !!prev.cardRetired === !!rec.cardRetired) {
                if (!isRemote) {
                    reused++;
                    finalRecords.push(rec.isSavedSummary
                        ? { ...prev, sourceStart: rec.sourceStart, sourceEnd: rec.sourceEnd, sourceMessageIds: rec.sourceMessageIds, ...(rec.externalImport ? { externalImport: true } : {}), ...(rec.carriedOver ? { carriedOver: true } : {}) }
                        : prev);
                } else if (Array.isArray(prev.embedding) && prev.embedding.length && (!dimensions || dimensions === prev.embedding.length)) {
                    dimensions = prev.embedding.length;
                    reused++;
                    vectorEmbeddingRuntimeCache.set(prev.embeddingKey, prev.embedding);
                    finalRecords.push(rec.isSavedSummary
                        ? { ...prev, sourceStart: rec.sourceStart, sourceEnd: rec.sourceEnd, sourceMessageIds: rec.sourceMessageIds, ...(rec.externalImport ? { externalImport: true } : {}), ...(rec.carriedOver ? { carriedOver: true } : {}) }
                        : prev);
                } else {
                    dirtySlots.push(finalRecords.length);
                    dirtyRecords.push(rec);
                    finalRecords.push(rec);
                }
            } else {
                dirtySlots.push(finalRecords.length);
                dirtyRecords.push(rec);
                finalRecords.push(rec);
            }
        }
        current('索引已暂停或聊天配置已切换，已完成片段会在继续时复用。');

        if (!isRemote) {
            for (let di = 0; di < dirtySlots.length; di++) {
                const slot = dirtySlots[di];
                const record = dirtyRecords[di];
                const key = `lex:${getHash(record.embedText || '')}`;
                delete record.embedText;
                delete record.embedding;
                Object.assign(record, { embeddingKey: key, embeddingFormat: 'lexical-v1' });
                finalRecords[slot] = record;
                if (di % 256 === 255) {
                    current('聊天或向量配置已变化，本次索引未替换原数据。');
                }
            }
            if (dirtySlots.length) current('聊天或向量配置已变化，本次索引未替换原数据。');
            progress.total = finalRecords.length;
            progress.done = finalRecords.length;
        } else {
            if (dirtySlots.length) ensureRemoteReusable();
            const keys = new Map();
            for (let di = 0; di < dirtySlots.length; di++) {
                const record = dirtyRecords[di];
                if (!keys.has(record.embedText)) keys.set(record.embedText, await getEmbeddingCacheKey(space, record.embedText));
                if (di % 64 === 63 || di === dirtySlots.length - 1) {
                    current('聊天或向量配置已变化，本次索引未替换原数据。');
                }
            }
            const found = new Map(), missing = [];
            for (const [text, key] of keys) {
                let embedding = reusable.get(key);
                if (embedding && (!targetDimension || embedding.length === targetDimension)) { reused++; found.set(key, embedding); continue; }
                embedding = vectorEmbeddingRuntimeCache.get(key);
                if (!Array.isArray(embedding) || (targetDimension && embedding.length !== targetDimension)) { try { embedding = await embeddingCache.get(key); } catch {} }
                if (Array.isArray(embedding) && (!targetDimension || embedding.length === targetDimension)) found.set(key, embedding);
                else missing.push({ key, text });
            }
            if (dirtySlots.length) current('聊天或向量配置已变化，本次索引未替换原数据。');
            progress.total = reused + keys.size;
            progress.done = progress.total - missing.length;
            await embedMissing(missing, state, { signal, onBatch: report, reusable,
                expectedDimension: targetDimension || dimensions || found.values().next().value?.length,
                check: () => current('聊天或向量配置已变化，本次索引未替换原数据。') });
            for (const item of missing) found.set(item.key, item.embedding);
            for (let di = 0; di < dirtySlots.length; di++) {
                const slot = dirtySlots[di];
                const record = dirtyRecords[di];
                const key = keys.get(record.embedText), embedding = found.get(key);
                if (dimensions && dimensions !== embedding.length) throw Object.assign(new Error('接口返回的向量维度发生变化，本次未替换原索引。'), { kind: 'dimension' });
                dimensions = embedding.length;
                reusable.set(key, embedding);
                vectorEmbeddingRuntimeCache.set(key, embedding);
                delete record.embedText;
                Object.assign(record, { embedding, embeddingKey: key, embeddingFormat: 'native-v1' });
                finalRecords[slot] = record;
            }
        }
        const records = finalRecords;
        pruneVectorRuntimeCache();

        if (signal.aborted || ensureState() !== state || configuration !== indexConfigurationKey(state)) {
            throw new Error('聊天或向量配置已变化，本次索引未覆盖原索引。');
        }
        if (signature !== getVectorSourceSignature(state, indexScopeOpts)) throw new VectorSourceChanged('正文或索引参数已变化');
        state.vectorMemory.records = records;
        state.vectorMemory.lastIndexedSpace = space;
        forceVectorRebuild.delete(state);
        if (indexRun?.state === state) indexRun.finished = true;
        state.vectorMemory.embeddingCache = {};
        state.vectorMemory.lastIndexAt = new Date().toISOString();
        state.vectorMemory.lastIndexedSignature = signature;
        // Prefix-only build during swipe/reroll must never claim the full chat is cleanly indexed.
        state.vectorMemory.dirty = indexScopeOpts.excludeMessageId !== undefined;
        state.vectorMemory.dirtyReason = indexScopeOpts.excludeMessageId !== undefined ? '待补建完整索引' : '';
        if (String(state.vectorMemory.lastRecallSkippedReason || '').startsWith('索引待刷新：')
            || state.vectorMemory.lastRecallSkippedReason === sourceUpdatingMessage) state.vectorMemory.lastRecallSkippedReason = '';
        if (vectorSidecar?.saveLocal) {
            try {
                if (records.length) await vectorSidecar.saveLocal(state.vectorMemory);
                else if (vectorSidecar.clear) await vectorSidecar.clear(state.vectorMemory);
            } catch (error) {
                console.warn('[BakemonoMemory] local vector cache could not be written', error);
            }
        }
        saveState();
        scheduleSidecarSave(state, { forceRemote: !silent, allowEmptyCleanup: !records.length });
        syncInjection();
        renderWorkbenchScope(workbenchRenderScopes.VECTOR, silent ? '' : `向量索引完成：${records.length} 个片段，复用 ${reused} 个。`);
        if (!silent) {
            toastr.success(`已建立 ${records.length} 个向量片段。`);
        }
        // Decoupled, cancellable low-priority background warm so memory indexing finishes & notifies immediately.
        // Never warm remote fact-card embeddings during a temporary prefix-only swipe/reroll index build.
        if (usesRemoteEmbedding(state) && indexScopeOpts.excludeMessageId === undefined && !signal?.aborted && ensureState() === state) {
            scheduleFactCardEmbeddingWarm(state);
        }
        return records;
    }
    
    // UI test searches must not replace the last automatic prompt or the reroll cache.
    async function previewVectorSearch(query, state) {
        if (recallController) throw new Error('正在召回剧情，请稍后再试。');
        const vector = state.vectorMemory;
        const fields = ['lastHits', 'lastQuery', 'lastQueries', 'lastRewriteIntent', 'lastInferredKeywords',
            'lastFactsKeywords', 'lastFactsFloors', 'lastEmbeddingCandidates', 'lastRerankCandidates',
            'lastGraphFunnel', 'lastHierarchyDiagnostics', 'hierarchyStats', 'lastTemporalDiagnostics', 'lastRecallTrace',
            'lastRecallTimings', 'lastAdaptiveDiagnostics', 'lastVerificationNotices', 'lastRecallSkippedReason', 'lastRecallAt', 'lastRecallQuery',
            'lastDisplayRecall', 'estimatedChars', 'trimmedHitCount'];
        const saved = Object.fromEntries(fields.map(key => [key, vector[key]]));
        const plan = recallPlans.get(state), cached = lastAutoRecallCache.get(state);
        let owns = () => false;
        try {
            const hits = await retrieveVectorMemoryHits(query, state, { previewOnly: true, onStart: check => { owns = check; } });
            if (!owns() || state.vectorMemory !== vector) throw new Error('聊天或检索设置已变化，请重新试搜。');
            return {
                ...vector.lastDisplayRecall,
                hits,
                skippedReason: vector.lastRecallSkippedReason || '',
                hierarchyDiagnostics: vector.lastHierarchyDiagnostics || null,
                hierarchyStats: getHierarchyStats(state),
                temporalDiagnostics: vector.lastTemporalDiagnostics || null,
                adaptiveDiagnostics: vector.lastAdaptiveDiagnostics || null,
                timings: vector.lastRecallTimings || null,
            };
        } finally {
            if (owns() && state.vectorMemory === vector) {
                Object.assign(vector, saved);
                if (plan) recallPlans.set(state, plan); else recallPlans.delete(state);
                if (cached) lastAutoRecallCache.set(state, cached); else lastAutoRecallCache.delete(state);
            }
        }
    }

    async function retrieveVectorMemoryHits(explicitQuery = '', state = ensureState(), options = {}) {
        let fallbackReason = options.localOnly ? `${options.fallbackReason || '远程检索未完成'}，本轮使用本地关键词和关系召回。` : '';
        const startingRevision = recallRevision;
        if (!fallbackReason && waitsForSidecar(state)) {
            try { await recallStep(options, '读取索引', 1800, () => whenRecordsReady(state)); }
            catch (error) { fallbackReason = `读取索引${error.recallTimeout ? '超时' : '失败'}，本轮使用本地关键词和关系召回。`; }
        }
        if (startingRevision !== recallRevision || options.signal?.aborted || ensureState() !== state) return [];
        try {
            if (auditStaleEvidence?.(state)?.mutated) saveState();
        } catch {}
        removeRpVectorCache(state.vectorMemory);
        cancelVectorRecall();
        const requestRevision = recallRevision, configKey = recallConfigKey(state);
        const controller = new AbortController();
        recallController = controller;
        const abort = () => controller.abort();
        if (options.signal?.aborted) abort();
        options.signal?.addEventListener('abort', abort, { once: true });
        const ownsRequest = () => requestRevision === recallRevision && ensureState() === state && configKey === recallConfigKey(state);
        const isCurrent = () => ownsRequest() && !controller.signal.aborted;
        options.onStart?.(ownsRequest);
        const step = { ...options, signal: controller.signal };
        try {
        if (!isCurrent()) return [];
        if (!state.vectorMemory?.enabled) {
            return clearVectorRecall('', state, { clearCache: true });
        }
        const tRecallStart = nowMs();
        const stageTimings = {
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
        const tScope0 = nowMs();
        const generationType = String(options.generationType || '');
        const isReroll = !explicitQuery && (generationType === 'swipe' || generationType === 'regenerate');
        const excludeMessageId = options.excludeResolved === true
            ? (Number.isInteger(options.excludeMessageId) ? options.excludeMessageId : null)
            : (isReroll
                ? resolveOutgoingRerollFloorId(options.coreChat, generationType)
                : (Number.isInteger(options.excludeMessageId) ? options.excludeMessageId : null));
        const queryScope = excludeMessageId != null ? { excludeMessageId } : {};
        const turnScope = createValidityScope(state, { ...queryScope, respectActiveExclude: false });
        stageTimings.scopeValidityMs = roundMs(nowMs() - tScope0);
        const startHistoryAnchor = turnScope.historyAnchor;
        const startChatIdentity = turnScope.chatIdentity;
        const startCleaningKey = turnScope.cleaningKey;
        const isScopeUnchanged = () => {
            if (!isCurrent()) return false;
            const liveChat = getContext().chat || getFallbackChat?.() || [];
            const stamp = computeScopeStamp({
                state,
                chat: liveChat,
                chatIdentity: getChatIdentity?.() || '',
                excludeMessageId,
            });
            return stamp.chatIdentity === startChatIdentity
                && stamp.historyAnchor === startHistoryAnchor
                && stamp.cleaningKey === startCleaningKey;
        };
        const tIndexCheck0 = nowMs();
        const autoInput = !explicitQuery ? buildAutoRecallInputKey(state, { ...queryScope, validityScope: turnScope }) : null;
        if (!fallbackReason && isReroll && autoInput) {
            const cached = lastAutoRecallCache.get(state);
            const cachedSceneValid = !Array.isArray(cached?.plan?.lastHits) || cached.plan.lastHits.every(h =>
                !h?.isSceneReadback || turnScope.validateRecallRecord(h, { allowRecent: false }).valid,
            );
            const cacheScopeMatches = Boolean(
                cached
                && cached.inputKey === autoInput.inputKey
                && cachedSceneValid
                && (!cached.historyAnchor || cached.historyAnchor === autoInput.historyAnchor)
                && (!cached.chatIdentity || !autoInput.chatIdentity || cached.chatIdentity === autoInput.chatIdentity)
                && (!cached.cleaningKey || cached.cleaningKey === autoInput.cleaningKey),
            );
            if (cacheScopeMatches && (cached.skippedByGateOrWindow || state.vectorMemory.records?.length > 0)) {
                clearTimer(vectorIndexTimer);
                vectorIndexTimer = null;
                if (cached.skippedByGateOrWindow) {
                    clearVectorRecall(cached.skippedReason || '', state);
                    state.vectorMemory.lastRecallAt = new Date().toISOString();
                    state.vectorMemory.lastRecallQuery = '';
                    state.vectorMemory.lastDisplayRecall = buildDisplayRecallSnapshot(state, [], {
                        skippedReason: cached.skippedReason || '',
                        reused: true,
                    });
                    return [];
                }
                const meta = cached.meta || {};
                state.vectorMemory.lastQuery = meta.lastQuery || '';
                state.vectorMemory.lastQueries = Array.isArray(meta.lastQueries) ? [...meta.lastQueries] : [];
                state.vectorMemory.lastRewriteIntent = meta.lastRewriteIntent || '';
                state.vectorMemory.lastInferredKeywords = Array.isArray(meta.lastInferredKeywords) ? [...meta.lastInferredKeywords] : [];
                state.vectorMemory.lastFactsKeywords = Array.isArray(meta.lastFactsKeywords) ? [...meta.lastFactsKeywords] : [];
                state.vectorMemory.lastFactsFloors = Array.isArray(meta.lastFactsFloors) ? [...meta.lastFactsFloors] : [];
                state.vectorMemory.lastEmbeddingCandidates = Array.isArray(meta.lastEmbeddingCandidates) ? meta.lastEmbeddingCandidates : [];
                state.vectorMemory.lastRerankCandidates = Array.isArray(meta.lastRerankCandidates) ? meta.lastRerankCandidates : [];
                state.vectorMemory.lastHierarchyDiagnostics = meta.lastHierarchyDiagnostics ? { ...meta.lastHierarchyDiagnostics } : null;
                state.vectorMemory.lastTemporalDiagnostics = meta.lastTemporalDiagnostics ? { ...meta.lastTemporalDiagnostics } : null;
                state.vectorMemory.lastAdaptiveDiagnostics = meta.lastAdaptiveDiagnostics ? { ...meta.lastAdaptiveDiagnostics } : null;
                state.vectorMemory.lastRecallTimings = meta.lastRecallTimings ? { ...meta.lastRecallTimings } : null;
                const reusedPlan = {
                    ...cached.plan,
                    signature: autoInput.prefixSignature,
                    allowedExcludeMessageId: excludeMessageId,
                    historyAnchor: startHistoryAnchor,
                    chatIdentity: startChatIdentity,
                    cleaningKey: startCleaningKey,
                    validityScope: turnScope,
                };
                recallPlans.set(state, reusedPlan);
                applyRecallPlan(state, reusedPlan);
                if (!options.previewOnly && cached.dedupeStage) {
                    turnDedupeStore.stageTurn({
                        ...cached.dedupeStage,
                        state,
                        hits: state.vectorMemory.lastHits,
                    });
                }
                if (!options.previewOnly && cached.sceneStage) {
                    sceneContinuityStore.stageTurn({
                        ...cached.sceneStage,
                        state,
                    });
                }
                state.vectorMemory.lastRecallSkippedReason = state.vectorMemory.lastHits.length
                    ? ''
                    : (cached.skippedReason || '没有找到够像的内容。');
                state.vectorMemory.lastRecallAt = new Date().toISOString();
                state.vectorMemory.lastRecallQuery = '';
                state.vectorMemory.lastDisplayRecall = buildDisplayRecallSnapshot(state, state.vectorMemory.lastHits, { reused: true, diagnostics: meta.diagnostics });
                return state.vectorMemory.lastHits;
            }
        }
        const prePrefixSignature = autoInput?.prefixSignature || getVectorSourceSignature(state, { ...queryScope, validityScope: turnScope });
        const preFullSignature = excludeMessageId != null ? getVectorSourceSignature(state) : prePrefixSignature;
        const preIndexMatches = state.vectorMemory.lastIndexedSignature === preFullSignature
            || (excludeMessageId != null && state.vectorMemory.lastIndexedSignature === prePrefixSignature);
        let ranIndexBuild = false;
        if (!fallbackReason && !preIndexMatches
            && !state.vectorMemory.lastIndexError && state.vectorMemory.autoIndex !== false && !pausedIndexStates.has(state)) {
            clearTimer(vectorIndexTimer);
            try {
                ranIndexBuild = true;
                await recallStep(step, '刷新索引', 3000, () => buildVectorMemoryIndex({ silent: true, excludeMessageId }));
                if (!isScopeUnchanged()) return [];
            } catch (error) {
                if (!isCurrent()) return [];
                    fallbackReason = `刷新索引${error.recallTimeout ? '超时' : '失败'}，本轮使用本地关键词和关系召回。`;
            }
        } else if (excludeMessageId != null && preIndexMatches) {
            clearTimer(vectorIndexTimer);
            vectorIndexTimer = null;
        }
        const signature = ranIndexBuild ? getVectorSourceSignature(state, { ...queryScope, validityScope: turnScope, freshSources: true }) : prePrefixSignature;
        const fullSignature = ranIndexBuild ? (excludeMessageId != null ? getVectorSourceSignature(state) : signature) : preFullSignature;
        const postIndexMatches = state.vectorMemory.lastIndexedSignature === fullSignature
            || (excludeMessageId != null && state.vectorMemory.lastIndexedSignature === signature);
        if (!postIndexMatches) {
            if (!fallbackReason && state.vectorMemory.lastRecallSkippedReason === sourceUpdatingMessage) return [];
            // Pure-local recall does not read stored pseudo-vectors (`useRemoteSemantic === false`); when `autoIndex`
            // is off (or a legacy v1 save upgraded to `embedding-local-v2`), seamlessly fall back to live scoped
            // `collectVectorRecords` + BM25F/PPR/Directory with 0 API calls instead of hard-failing recall!
            fallbackReason ||= !usesRemoteEmbedding(state)
                ? '本地索引待刷新，本轮使用实时正文关键词与关系召回。'
                : '向量索引待刷新，本轮使用本地关键词和关系召回。';
        }
        // The index matches what is there: a mark left over from before says nothing any more.
        if (!fallbackReason && state.vectorMemory.dirty && state.vectorMemory.lastIndexedSignature === fullSignature) {
            state.vectorMemory.dirty = false;
            state.vectorMemory.dirtyReason = '';
        }
        const configuration = indexConfigurationKey(state);
        const minAiMessages = Math.max(0, Number(state.vectorMemory.startAfterAiMessages || 0));
        if (minAiMessages > 0 && getAssistantMessageCount() < minAiMessages) {
            return clearVectorRecall(`当前 AI 楼数少于 ${minAiMessages}，已跳过召回。`, state);
        }
        if (!explicitQuery && !fallbackReason && shouldSkipVectorRecallForRecentWindow(state, { ...queryScope, validityScope: turnScope })) {
            const contextWindowMessages = Math.max(0, Number(state.vectorMemory.contextWindowMessages ?? defaultVectorMemory.contextWindowMessages));
            const reason = `已索引内容都还在可见最近 ${contextWindowMessages} 楼内，已跳过向量召回。`;
            if (autoInput) {
                lastAutoRecallCache.set(state, {
                    inputKey: autoInput.inputKey,
                    historyAnchor: startHistoryAnchor,
                    chatIdentity: startChatIdentity,
                    cleaningKey: startCleaningKey,
                    skippedByGateOrWindow: true,
                    skippedReason: reason,
                });
            }
            return clearVectorRecall(reason, state);
        }
        stageTimings.indexCheckMs = roundMs(nowMs() - tIndexCheck0);
        const tSourceFilter0 = nowMs();
        const rawFactsState = getFactsState ? getFactsState(state) : state.facts;
        const explicitPov = resolveExplicitPerspective(state, options);
        const rawScopedFacts = turnScope.buildScopedFactsState(rawFactsState);
        const liveChatForPov = getContext().chat || getFallbackChat?.() || [];
        const povPeopleInfo = isRestrictedPerspective(explicitPov) ? resolvePerspectivePeople(rawScopedFacts, explicitPov) : null;
        const prePovPeople = povPeopleInfo?.knownPeople || [];
        const prePovAliases = povPeopleInfo?.povAliases || [];
        const liveForbiddenInfo = isRestrictedPerspective(explicitPov)
            ? computeForbiddenFloorsForPerspective(liveChatForPov, explicitPov, {
                knownPeople: prePovPeople,
                povAliases: prePovAliases,
                scopedFacts: rawScopedFacts,
                scope: turnScope,
            })
            : { forbiddenFloors: new Set(), redactedFloors: new Map() };
        const liveForbiddenFloors = liveForbiddenInfo.forbiddenFloors;
        const liveRedactedFloors = liveForbiddenInfo.redactedFloors || new Map();
        const liveEpistemicState = isRestrictedPerspective(explicitPov)
            ? buildGranularEpistemicState({
                chat: liveChatForPov,
                scope: turnScope,
                scopedFacts: rawScopedFacts,
                summaryOverlay: state.summaryOverlay || null,
                knownPeople: prePovPeople,
            })
            : null;
        const scopedFactsState = isRestrictedPerspective(explicitPov)
            ? filterFactsForPerspective(rawScopedFacts, explicitPov, {
                forbiddenFloors: liveForbiddenFloors,
                epistemicState: liveEpistemicState,
                chat: liveChatForPov,
                scope: turnScope,
            })
            : rawScopedFacts;
        let recallRecords = getVectorRecallSourceRecords(state, fallbackReason ? collectVectorRecords(state, { ...queryScope, validityScope: turnScope }) : undefined, { ...queryScope, validityScope: turnScope });
        let prePovFilteredCount = 0;
        // Phase 5C + Phase B hard pre-ranking epistemic isolation:
        // Drop unauthorized floors/records (including synonym-paraphrased summaries/milestones backed by
        // `liveForbiddenFloors` or uncorroborated `liveRedactedFloors`) BEFORE BM25 / PPR / Directory / Causal / Rerank!
        if (isRestrictedPerspective(explicitPov) && recallRecords.length) {
            const filteredRecords = [];
            for (let i = 0; i < recallRecords.length; i++) {
                const rec = recallRecords[i];
                if (!rec) continue;
                const flNo = Number(rec.messageId);
                const srcFls = Array.isArray(rec.sourceMessageIds) && rec.sourceMessageIds.length
                    ? rec.sourceMessageIds.map(Number).filter(Number.isInteger)
                    : (Number.isInteger(flNo) ? [flNo] : []);
                if (!rec.externalImport && !rec.carriedOver && liveForbiddenFloors.size > 0) {
                    if ((Number.isInteger(flNo) && liveForbiddenFloors.has(flNo))
                        || (srcFls.length > 0 && srcFls.every(f => liveForbiddenFloors.has(f)))) {
                        prePovFilteredCount += 1;
                        continue;
                    }
                }
                // For saved summaries / milestones / event projections backed ONLY by partially-redacted floors,
                // delegate through `filterSummariesForPerspective` against live chat so synonym paraphrases of
                // stripped secret clauses are caught BEFORE ranking!
                if ((rec.isSavedSummary || rec.kind === 'summary' || rec.isFactMilestone || rec.isEventProjection)
                    && !rec.externalImport && !rec.carriedOver && liveRedactedFloors.size > 0
                    && srcFls.length > 0 && srcFls.every(f => liveForbiddenFloors.has(f) || liveRedactedFloors.has(f))) {
                    const checked = filterSummariesForPerspective([rec], explicitPov, {
                        knownPeople: prePovPeople,
                        povAliases: prePovAliases,
                        chat: liveChatForPov,
                        forbiddenFloors: liveForbiddenFloors,
                        scopedFacts: rawScopedFacts,
                    });
                    if (!checked.length) {
                        prePovFilteredCount += 1;
                        continue;
                    }
                }
                const recText = String(rec.text || rec.summary || '');
                let extraKnown = Array.isArray(rec.knownBy) ? rec.knownBy : [];
                let extraHidden = Array.isArray(rec.hiddenFrom) ? rec.hiddenFrom : [];
                let extraSecret = Boolean(rec.privacyRestricted);
                if ((rec.isSavedSummary || rec.kind === 'summary' || rec.isEventProjection)
                    && !rec.externalImport && !rec.carriedOver
                    && Number.isInteger(flNo) && flNo >= 0 && flNo < liveChatForPov.length && liveChatForPov[flNo]?.mes) {
                    const proseEp = inheritLiveProseEpistemic(recText, String(liveChatForPov[flNo].mes || ''), prePovPeople);
                    if (proseEp.isSecret) {
                        extraSecret = true;
                        extraKnown = [...new Set([...extraKnown, ...proseEp.knownBy])];
                        extraHidden = [...new Set([...extraHidden, ...proseEp.hiddenFrom])];
                    }
                }
                const perm = isAllowedForPerspective(
                    {
                        text: recText,
                        speaker: rec.speaker || '',
                        knownBy: extraKnown,
                        uninformedBy: extraHidden,
                        povRestriction: extraSecret
                            ? { secret: true, restrictedTo: extraKnown, hiddenFrom: extraHidden }
                            : null,
                    },
                    explicitPov,
                    { knownPeople: prePovPeople, povAliases: prePovAliases, scopedFacts: rawScopedFacts },
                );
                if (!perm.allowed) {
                    prePovFilteredCount += 1;
                    continue;
                }
                let nextRec = rec;
                if (perm.redacted && perm.redactedText) {
                    nextRec = {
                        ...nextRec,
                        text: perm.redactedText,
                        ...(nextRec.summary ? { summary: perm.redactedText } : {}),
                    };
                }
                if (nextRec.title) {
                    const tPerm = isAllowedForPerspective({ text: String(nextRec.title) }, explicitPov, {
                        knownPeople: prePovPeople,
                        povAliases: prePovAliases,
                        scopedFacts: rawScopedFacts,
                    });
                    if (!tPerm.allowed) {
                        nextRec = { ...nextRec, title: Number.isInteger(flNo) ? `此前记录 #${flNo}` : '此前记录' };
                    } else if (tPerm.redacted && tPerm.redactedText) {
                        nextRec = { ...nextRec, title: tPerm.redactedText };
                    }
                }
                filteredRecords.push(nextRec);
            }
            recallRecords = filteredRecords;
        }
        stageTimings.sourceFilterMs = roundMs(nowMs() - tSourceFilter0);
        if (!recallRecords.length) {
            const contextWindowMessages = Math.max(0, Number(state.vectorMemory.contextWindowMessages ?? defaultVectorMemory.contextWindowMessages));
            const reason = `可召回内容都还在可见最近 ${contextWindowMessages} 楼内，已跳过向量召回。`;
            if (!explicitQuery && !fallbackReason && autoInput) {
                lastAutoRecallCache.set(state, {
                    inputKey: autoInput.inputKey,
                    historyAnchor: startHistoryAnchor,
                    chatIdentity: startChatIdentity,
                    cleaningKey: startCleaningKey,
                    skippedByGateOrWindow: true,
                    skippedReason: reason,
                });
            }
            return clearVectorRecall(reason, state);
        }
            options.onPhase?.('本地筛选');
        const tQueryBuild0 = nowMs();
        // 剧情事实 hints & on-demand recall gate run locally before any query-rewrite / embedding / rerank API request.
        let factsKeywords = [], factsFloors = [], factsCausalFloors = [], factsCausalLinks = [], factsNamed = [];
        let recentUserLines = [];
        let recentBeforeLines = [];
        let primaryUserLine = '';
        let recentSeedText = String(explicitQuery || '').trim();
        try {
            const recent = getVectorQueryText(state, explicitQuery, queryScope).split(/\n\n关键词提示：/)[0];
            if (recent) recentSeedText = recent;
            const visibleCount = Math.max(0, Number(state.vectorMemory.contextWindowMessages ?? defaultVectorMemory.contextWindowMessages));
            const { lines, before } = latestUserLines(getRecentRecallMessages(state, visibleCount + 3, queryScope));
            recentUserLines = lines;
            recentBeforeLines = before;
            const newestLine = lines.length ? String(lines[lines.length - 1] || '').trim() : '';
            primaryUserLine = newestLine.replace(/[\s\p{P}\p{S}]/gu, '').length >= 2
                ? newestLine
                : lines.join('\n').trim();
            // Scope facts hints strictly to the active turn (newest user line + immediately preceding turn,
            // walking back 1 extra turn ONLY if the user asks a short question after a pure waiting cue) so
            // unrelated older history turns (e.g. floor N-2) cannot leak cards into a fresh scene reaction!
            const effectiveLine = String(explicitQuery || '').trim() || primaryUserLine;
            let effectiveSeed = String(explicitQuery || '').trim();
            if (!effectiveSeed) {
                if (primaryUserLine) {
                    const lastBefore = before.length ? String(before[before.length - 1] || '').trim() : '';
                    const isShortQ = primaryUserLine.replace(/[\s\p{P}\p{S}]/gu, '').length <= 14 && /[?？]$/.test(primaryUserLine);
                    const lastBeforeIsShortWait = lastBefore.length > 0 && lastBefore.replace(/[\s\p{P}\p{S}]/gu, '').length <= 16
                        && /^(?:[我她他])?(?:抬头|抬起头|低头|低下头|看着|望着|盯着|笑了笑|点点头|摇摇头|沉默|轻轻|默默|静静)/.test(lastBefore);
                    const extraBefore = (isShortQ && lastBeforeIsShortWait && before.length >= 2)
                        ? String(before[before.length - 2] || '').trim()
                        : '';
                    effectiveSeed = [extraBefore, lastBefore, primaryUserLine].filter(Boolean).join('\n') || recentSeedText;
                } else {
                    effectiveSeed = recentSeedText;
                }
            }
            recentSeedText = effectiveSeed;
            const hints = getFactsHints
                ? getFactsHints(state, effectiveSeed, {
                    line: effectiveLine,
                    visible: (explicitQuery ? [...lines, ...before] : before).join('\n'),
                    scopedFacts: scopedFactsState,
                }) || {}
                : { keywords: getFactsKeywords(state, effectiveSeed) };
            factsKeywords = unique(hints.keywords || []);
            factsFloors = [...new Set((hints.floors || []).filter(fl => Number.isInteger(fl) && turnScope.isFloorAllowedForRecall(fl) && !turnScope.isFloorRecentVisible(fl)))];
            factsCausalFloors = [...new Set((hints.causalFloors || []).filter(fl => Number.isInteger(fl) && turnScope.isFloorAllowedForRecall(fl) && !turnScope.isFloorRecentVisible(fl)))];
            factsCausalLinks = (Array.isArray(hints.causalLinks) ? hints.causalLinks : [])
                .map(link => {
                    const triggerFloors = (link?.triggerFloors || []).filter(fl => Number.isInteger(fl) && turnScope.isFloorInLiveScope(fl));
                    const originFloors = (link?.originFloors || []).filter(fl => Number.isInteger(fl) && turnScope.isFloorAllowedForRecall(fl) && !turnScope.isFloorRecentVisible(fl));
                    return triggerFloors.length && originFloors.length ? { ...link, triggerFloors, originFloors } : null;
                })
                .filter(Boolean);
            factsNamed = (Array.isArray(hints.named) ? hints.named : [])
                .map(item => {
                    const floors = (item?.floors || []).filter(fl => Number.isInteger(fl) && turnScope.isFloorAllowedForRecall(fl) && !turnScope.isFloorRecentVisible(fl));
                    return floors.length ? { ...item, floors } : null;
                })
                .filter(Boolean);
        } catch (error) { console.warn('[BakemonoMemory] facts keywords failed', error); }

        const configuredTriggers = parseList(state.vectorMemory.keywordTriggers);
        let sceneEntities = [];
        try { sceneEntities = unique((getSceneEntities?.(state) || []).filter(name => String(name || '').trim().length >= 2)); } catch { sceneEntities = []; }
        const adaptiveEnabled = state.vectorMemory?.adaptiveSchedulingEnabled === true;
        const adaptiveAblation = state.vectorMemory?.adaptiveAblation && typeof state.vectorMemory.adaptiveAblation === 'object'
            ? state.vectorMemory.adaptiveAblation
            : {};
        const sceneContinuityEnabled = Boolean(
            adaptiveEnabled
            && state.vectorMemory?.sceneContinuityEnabled !== false
            && !adaptiveAblation.disableSceneContinuity,
        );
        const dedupeScopeKey = `${startChatIdentity}|${perspectiveCacheKey(explicitPov)}`;
        const liveChatSnapshot = getContext().chat || getFallbackChat?.() || [];
        const liveChatLen = liveChatSnapshot.length;
        let adaptiveQueryProfile = null;
        let adaptivePreNeed = null;
        let sceneContinuityRes = null;

        if (adaptiveEnabled) {
            const preLex = getLexicalIndex(state);
            if (recallRecords.length) preLex.sync(recallRecords);
            const liveCtx = getContext?.() || {};
            const participantNames = [
                getUserName ? getUserName(state) : liveCtx.name1,
                liveCtx.name2,
            ].map(n => String(n || '').trim()).filter(n => n.length >= 2);
            sceneContinuityRes = sceneContinuityStore.evaluateTurnContinuity({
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
                previewOnly: Boolean(options.previewOnly),
                enabled: sceneContinuityEnabled,
            });
            adaptiveQueryProfile = analyzeMultiTurnQuery({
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
            // Merge any inherited entity names into factsKeywords/factsFloors so BM25/PPR/Hierarchy resolve pronouns cleanly!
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
            adaptivePreNeed = assessPreRetrievalMemoryNeed({
                queryProfile: adaptiveQueryProfile,
                recentBeforeLines,
                factsHints: { keywords: factsKeywords, floors: factsFloors, causalFloors: factsCausalFloors, named: factsNamed },
                configuredTriggers,
                recallRecords,
                lexicalIndex: preLex,
                sceneContinuity: sceneContinuityRes,
                ablation: adaptiveAblation,
            });
            if (!adaptivePreNeed.shouldRecall) {
                if (sceneContinuityEnabled && sceneContinuityRes && !options.previewOnly) {
                    sceneContinuityStore.stageTurn({
                        state,
                        scopeKey: dedupeScopeKey,
                        chatLen: liveChatLen,
                        historyAnchor: startHistoryAnchor,
                        isExplicit: adaptiveQueryProfile.isExplicit,
                        threads: sceneContinuityRes.nextThreads || [],
                    });
                }
                stageTimings.queryBuildMs = roundMs(nowMs() - tQueryBuild0);
                stageTimings.totalMs = roundMs(nowMs() - tRecallStart);
                state.vectorMemory.lastRecallTimings = stageTimings;
                const hardCaps = recallLimits({ ...defaultVectorMemory, ...state.vectorMemory });
                state.vectorMemory.lastAdaptiveDiagnostics = {
                    enabled: true,
                    intent: adaptiveQueryProfile.temporalIntent?.primaryIntent || 'normal_rp',
                    needLevel: adaptivePreNeed.level,
                    needLabel: adaptivePreNeed.label,
                    needScore: adaptivePreNeed.needScore,
                    shouldRecall: false,
                    skipReason: adaptivePreNeed.skipReason,
                    needReasons: adaptivePreNeed.reasons,
                    primaryClues: adaptiveQueryProfile.primaryClues,
                    weakClues: adaptiveQueryProfile.weakClues,
                    topicInheritance: adaptiveQueryProfile.topicInheritance,
                    sceneContinuity: sceneContinuityRes ? {
                        enabled: sceneContinuityRes.enabled,
                        active: sceneContinuityRes.active,
                        discourseType: sceneContinuityRes.discourseType,
                        threadCount: (sceneContinuityRes.nextThreads || []).length,
                        suppressHeavyDump: Boolean(sceneContinuityRes.suppressHeavyDump),
                        releasedReason: sceneContinuityRes.releasedReason || '',
                    } : null,
                    falsePremise: { detected: false, reason: '', unseenTerms: [], downgradedCount: 0 },
                    turnDedupe: { enabled: !adaptiveAblation.disableTurnDedupe, dedupedCount: 0, bypassedCount: 0, dedupedItems: [], bypassedItems: [] },
                    budget: {
                        hardLimits: { maxFull: hardCaps.maxFull, maxSummary: hardCaps.maxSummary, capChars: Number.isFinite(hardCaps.cap) ? hardCaps.cap : 26000 },
                        targetLimits: { maxFull: 0, maxSummary: 0, capChars: 0 },
                        granularityMode: 'zero',
                        budgetRatio: 0,
                        reason: adaptivePreNeed.skipReason,
                    },
                    channelContributions: { bm25: 0, vector: 0, ppr: 0, hierarchy: 0, temporal: 0, stateChain: 0, sceneReadback: 0 },
                    selectedCount: 0,
                    actualInjectedCount: 0,
                    actualInjectedChars: 0,
                    droppedCandidates: [],
                    timings: { ...stageTimings },
                };
                if (!explicitQuery && !fallbackReason && autoInput) {
                    lastAutoRecallCache.set(state, {
                        inputKey: autoInput.inputKey,
                        historyAnchor: startHistoryAnchor,
                        chatIdentity: startChatIdentity,
                        cleaningKey: startCleaningKey,
                        skippedByGateOrWindow: true,
                        skippedReason: adaptivePreNeed.skipReason,
                    });
                }
                clearVectorRecall(adaptivePreNeed.skipReason, state, { preserveAdaptiveDiagnostics: true });
                state.vectorMemory.lastRecallAt = new Date().toISOString();
                state.vectorMemory.lastRecallQuery = String(explicitQuery || '').trim();
                state.vectorMemory.lastDisplayRecall = buildDisplayRecallSnapshot(state, [], { skippedReason: adaptivePreNeed.skipReason });
                return [];
            }
        } else {
            state.vectorMemory.lastAdaptiveDiagnostics = null;
        }

        const gate = adaptiveEnabled && !adaptiveAblation.disableNeedGate
            ? { skip: false, reason: '' }
            : shouldSkipRoutineRecall({
                explicitQuery,
                gateEnabled: state.vectorMemory.recallGateEnabled !== false,
                userLines: recentUserLines,
                factsHints: { keywords: factsKeywords, floors: factsFloors, causalFloors: factsCausalFloors, named: factsNamed },
                keywordTriggers: configuredTriggers,
                recallRecords,
                lexicalIndex: getLexicalIndex(state),
            });
        if (gate.skip) {
            if (!explicitQuery && !fallbackReason && autoInput) {
                lastAutoRecallCache.set(state, {
                    inputKey: autoInput.inputKey,
                    historyAnchor: startHistoryAnchor,
                    chatIdentity: startChatIdentity,
                    cleaningKey: startCleaningKey,
                    skippedByGateOrWindow: true,
                    skippedReason: gate.reason,
                });
            }
            return clearVectorRecall(gate.reason, state);
        }

        let weighted = [];
        // Query preparation writes its diagnostics only into this request's draft.
        const requestState = { ...state, vectorMemory: JSON.parse(configKey) };
        const effectiveQueryMode = fallbackReason ? 'local' : String(state.vectorMemory.queryMode || defaultVectorMemory.queryMode);
        if (adaptiveEnabled && !adaptiveAblation.disableQuerySeparation && adaptiveQueryProfile?.weightedQueries?.length && effectiveQueryMode !== 'llm') {
            const baseList = adaptiveQueryProfile.weightedQueries.map(q => ({ text: q.text, weight: q.weight }));
            if (effectiveQueryMode === 'local' && configuredTriggers.length) {
                const seenT = new Set(baseList.map(q => q.text));
                for (const trig of configuredTriggers) {
                    if (trig && !seenT.has(trig) && baseList.length < 8) {
                        seenT.add(trig);
                        baseList.push({ text: trig, weight: 1 });
                    }
                }
            }
            weighted = baseList;
            requestState.vectorMemory.lastRewriteIntent = adaptiveQueryProfile.evidenceQuery.slice(0, 220);
        } else {
            try {
                weighted = await prepareWeightedQueries(explicitQuery, requestState, { ...step, ...queryScope, localOnly: !!fallbackReason });
            } catch (error) {
                if (!isCurrent()) return [];
                console.warn('[BakemonoMemory] vector query rewrite failed', error);
                return clearVectorRecall(`查询重写失败，本轮不召回：${error?.message || error}`, state);
            }
            // Pure-local non-adaptive corpus morpheme bridge for single-char CJK verbs ("刻的是什么", "什么时候种的")
            // so retrieval/four modes also ground 1-char predicates cleanly without any extra API call.
            if (effectiveQueryMode === 'local' && weighted.length && primaryUserLine) {
                const preLexLocal = getLexicalIndex(state);
                if (recallRecords.length) preLexLocal.sync(recallRecords);
                if (typeof preLexLocal.findRareBigramsContainingChar === 'function') {
                    const morphStop = new Set('人东西事天夜次年时地方面话句字个点下上里外前后这那什怎为谁哪吗呢吧啊样好没算罢');
                    const orphans = [];
                    const addOrphan = ch => {
                        if (ch && ch.length === 1 && !morphStop.has(ch) && !orphans.includes(ch)) orphans.push(ch);
                    };
                    for (const m of primaryUserLine.matchAll(/([\u4e00-\u9fff])(?:的|着|了|过)(?:是什么|什么|原话|字|话|内容)/g)) {
                        addOrphan(m[1]);
                    }
                    for (const m of primaryUserLine.matchAll(/(?:什么时候|何时)([\u4e00-\u9fff])(?:的|了|过)/g)) {
                        addOrphan(m[1]);
                    }
                    if (orphans.length) {
                        const expanded = [];
                        for (const ch of orphans.slice(0, 2)) {
                            for (const bg of preLexLocal.findRareBigramsContainingChar(ch, { maxResults: 3 })) {
                                if (!expanded.includes(bg)) expanded.push(bg);
                            }
                        }
                        if (expanded.length) {
                            const entityPrefix = factsKeywords.slice(0, 2).join(' ');
                            const mq = [entityPrefix, ...expanded.slice(0, 4)].filter(Boolean).join(' ');
                            if (mq && !weighted.some(q => q.text === mq)) {
                                weighted = [...weighted.slice(0, 6), { text: mq, weight: 0.92 }];
                            }
                        }
                    }
                }
            }
        }
        if (!isCurrent()) return [];
        const rewriteTimeoutNote = requestState.vectorMemory._rewriteTimeout
            ? (usesRemoteEmbedding(state) ? '查询改写超时，本轮按原话继续向量召回。' : '查询改写超时，本轮按原话检索。')
            : '';
        const queries = weighted.map(query => query.text);
        if (!queries.length) {
            return clearVectorRecall('查询重写没有生成有效检索句，本轮不召回。', state);
        }

        const isRemoteEmbed = usesRemoteEmbedding(state);
        let queryEmbeddings = [];
        try {
                // Only request dense embeddings when backed by a real remote semantic embedding model;
                // pure-local mode uses Weighted BM25F + PPR + Directory + Causal without local pseudo-vector noise.
                if (isRemoteEmbed && !fallbackReason) {
                    queryEmbeddings = await recallStep(step, '查询向量', 6000, signal => getQueryEmbeddings(queries, state, { signal }));
                }
        } catch (error) {
            if (!isCurrent()) return [];
            if (error.kind === 'dimension' && error.actualDimension) forceVectorRebuild.set(state, error.actualDimension);
                fallbackReason = error.recallTimeout ? '查询向量超时，本轮使用本地关键词和关系召回。' : '向量接口请求失败，本轮使用本地关键词和关系召回。';
        }
        if (!isScopeUnchanged()) return [];
        if (signature !== getVectorSourceSignature(state, queryScope)) {
            if (configuration === indexConfigurationKey(state)) return deferSourceUpdate(state);
            return clearVectorRecall('召回期间正文或配置发生变化，请刷新索引后重试。', state);
        }
        if (isRemoteEmbed && queryEmbeddings.length && recallRecords.some(record => !Array.isArray(record.embedding) || queryEmbeddings.some(vector => vector.length !== record.embedding.length))) {
            const newDimension = queryEmbeddings[0].length;
            if (queryEmbeddings.every(vector => vector.length === newDimension)) forceVectorRebuild.set(state, newDimension);
            queryEmbeddings = [];
            fallbackReason = '向量维度不一致，请刷新索引。本轮使用本地关键词和关系召回。';
        }
        const useRemoteSemantic = isRemoteEmbed && !fallbackReason && queryEmbeddings.length > 0;
        const inferredKeywords = requestState.vectorMemory.lastInferredKeywords || [];
        const keywords = unique([...configuredTriggers, ...inferredKeywords, ...factsKeywords]);
        const embeddingThreshold = Math.max(0, Number(state.vectorMemory.embeddingThreshold ?? state.vectorMemory.minScore ?? defaultVectorMemory.embeddingThreshold));
        const limits = recallLimits({ ...defaultVectorMemory, ...state.vectorMemory });
        const rerankCandidateCount = Math.max(1, Number(state.vectorMemory.rerankCandidateCount || state.vectorMemory.topK || defaultVectorMemory.rerankCandidateCount),
            (limits.maxSummary + limits.maxFull) * 3);
        stageTimings.queryBuildMs = roundMs(nowMs() - tQueryBuild0);

        const tBm250 = nowMs();
        const factsFloorSet = factsFloors.length ? new Set(factsFloors) : null;
        const factsCausalFloorSet = factsCausalFloors.length ? new Set(factsCausalFloors) : null;
        const recordMatchesFloorSet = (record, floorSet) => {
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
        };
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
            // A floor 剧情事实 points at (where a promise the line reaches for was told) counts as one keyword match.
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

            options.onPhase?.('本地匹配');
        markNamedRecords(scored, factsNamed);
        const preparedLexicalIndex = getLexicalIndex(state);
        const prepared = await preparedLexicalIndex.prepare(scored, {
            yieldToUi, isCurrent: () => isCurrent() && lexicalState === state,
        });
        if (!prepared || !isCurrent()) return [];
        if (signature !== getVectorSourceSignature(state, queryScope)) {
            if (configuration === indexConfigurationKey(state)) return deferSourceUpdate(state);
            return clearVectorRecall('词索引准备期间正文或配置发生变化，请刷新后重试。', state);
        }
        if (sceneEntities.length) {
            const sceneHitsByIdx = preparedLexicalIndex.countPhraseMatches(scored, sceneEntities);
            for (const [idx, count] of sceneHitsByIdx) {
                if (count > 0 && scored[idx]) scored[idx].sceneEntityHits = count;
            }
        }
        // Run Weighted BM25F lexical scoring BEFORE PPR so high-confidence lexical matches also act as PPR memory seeds,
        // while respecting `weighted[i].weight` (context decay + earlier consecutive user turn decay).
        const lexicallyScored = enrichHybridLexicalScores(scored, queries, keywords, {
            lexicalIndex: preparedLexicalIndex,
            weightedQueries: weighted,
            deferMatchedPhrases: true,
            mutateInPlace: true,
        });
        stageTimings.bm25Ms = roundMs(nowMs() - tBm250);
        const factsState = scopedFactsState;
        const graphFunnelBase = {
            enabled: state.vectorMemory.graphRecallEnabled !== false,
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
        const tPpr0 = nowMs();
        if (state.vectorMemory.graphRecallEnabled !== false) {
            try {
                if (factsState?.settings?.enabled !== false && Array.isArray(factsState?.cards) && factsState.cards.length) {
                    const userName = String((getUserName ? getUserName(state) : getContext?.()?.name1) || '').trim();
                    let cardEmbeddings = null;
                    try { cardEmbeddings = fallbackReason ? getCachedFactCardEmbeddingsSync(state, factsState.cards) : await recallStep(step, '读取事实索引', 800, () => loadCachedFactCardEmbeddings(state, factsState.cards)); } catch { cardEmbeddings = null; }
                    if (!isScopeUnchanged()) return [];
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
                    const t0 = nowMs();
                    const pprMap = runStoryPpr({
                        facts: factsState,
                        records: lexicallyScored,
                        seedText: recentSeedText || queries.join('\n'),
                        seedKeywords: keywords,
                        causalLinks: factsCausalLinks,
                        userName,
                        cardEmbeddings,
                        allowEmbeddingSeeds: useRemoteSemantic,
                        recordsSignature: `${useRemoteSemantic ? 'rem' : 'loc'}|n${lexicallyScored.length}|f${firstRecId}|l${lastRecId}|h${recSetHash.toString(36)}`,
                        cardEmbeddingsSignature: getCardEmbeddingSignature(state, cardEmbeddings),
                    });
                    const t1 = nowMs();
                    graphFunnelBase.pprMs = roundMs(t1 - t0);
                    if (pprMap.size) {
                        graphFunnelBase.graphHitCount = pprMap.size;
                        for (let i = 0; i < lexicallyScored.length; i++) {
                            const item = lexicallyScored[i];
                            const hit = pprMap.get(item.id);
                            if (!hit) continue;
                            item.graphScore = hit.graphScore;
                            item.graphHops = hit.graphHops;
                            item.graphPath = hit.graphPath;
                            item.graphPathText = hit.graphPathText;
                            item.graphRelation = hit.graphRelation;
                            if (hit.graphRelation) graphFunnelBase.graphRelationHitCount++;
                        }
                    }
                }
            } catch (error) { console.warn('[BakemonoMemory] story PPR graph recall failed', error); }
        }
        stageTimings.pprMs = roundMs(nowMs() - tPpr0);
        const tFusion0 = nowMs();
        const effectiveGraphWeight = state.vectorMemory.graphRecallEnabled === false
            ? 0
            : (state.vectorMemory.graphWeight ?? defaultVectorMemory.graphWeight ?? 0.24);
        const hybridOptions = {
            lexicalIndex: preparedLexicalIndex,
            precomputedLexical: true,
            isLocalPseudoVector: !useRemoteSemantic,
            embeddingThreshold: useRemoteSemantic ? embeddingThreshold : Infinity,
            ...(!useRemoteSemantic ? { semanticWeight: 0, lexicalWeight: 1 } : {}),
            candidateCount: rerankCandidateCount,
            keywordBoost: state.vectorMemory.keywordBoost ?? defaultVectorMemory.keywordBoost,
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
            const contextWindowMessages = Math.max(0, Number(state.vectorMemory.contextWindowMessages ?? defaultVectorMemory.contextWindowMessages));
            const recentVisibleIds = getRecentVisibleConversationMessageIds(contextWindowMessages, queryScope);
            const fallbackCandidates = lexicallyScored.filter(item => item.isHidden || item.externalImport || item.carriedOver || !recentVisibleIds.has(Number(item.messageId)));
            if (fallbackCandidates.length) {
                embeddingCandidates = selectHybridCandidates(fallbackCandidates, queries, keywords, {
                    lexicalIndex: getLexicalIndex(state),
                    precomputedLexical: true,
                    isLocalPseudoVector: false,
                    embeddingThreshold: 0,
                    candidateCount: rerankCandidateCount,
                    keywordBoost: state.vectorMemory.keywordBoost ?? defaultVectorMemory.keywordBoost,
                    graphWeight: effectiveGraphWeight,
                });
            }
        }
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
        stageTimings.fusionMs = roundMs(nowMs() - tFusion0);
        // Phase 2 (experimental, default OFF): Incremental Hierarchical Directory Search & Joint Fusion.
        // Runs independently in parallel with PPR (never fed PPR outputs to prevent mutual feedback amplification),
        // strictly scoped by `turnScope`, with 0 extra LLM/embedding requests.
        // If an explicit rebuild is in-flight, base retrieval proceeds immediately without blocking.
        let hierarchyDiagBase = null;
        let preHierarchyGroups = null;
        const tHier0 = nowMs();
        if (state.vectorMemory?.hierarchyRecallEnabled === true) {
            // Cancel any idle warmup on this state before live recall syncs the shared runtime,
            // guaranteeing warmup and recall can never mutate `rt` concurrently!
            if (hierarchyWarmController) cancelHierarchyWarmup();
            if (hierarchyRebuildInFlight.has(state)) {
                hierarchyDiagBase = {
                    enabled: true,
                    ready: false,
                    stats: getHierarchyStats(state),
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
            } else try {
                const rawChat = getContext().chat || getFallbackChat?.() || [];
                const chatForDirectory = excludeMessageId != null
                    ? (excludeMessageId === rawChat.length - 1
                        ? rawChat.slice(0, excludeMessageId)
                        : rawChat.map((m, idx) => (idx === excludeMessageId ? null : m)))
                    : rawChat;
                const rt = getOrCreateHierarchyRuntime(state);
                const syncRes = await syncHierarchyDirectory(rt, {
                    state,
                    chat: chatForDirectory,
                    chatIdentity: startChatIdentity,
                    excludeMessageId,
                    scope: turnScope,
                    scopedFacts: factsState,
                    getCleanedBody: (raw, s) => getVectorBodyText(raw, s),
                    signal: step.signal,
                    isCurrent: isScopeUnchanged,
                    timeBudgetMs: 10,
                    yieldToUi,
                });
                if (!isScopeUnchanged()) return [];
                if (!syncRes.cancelled && syncRes.runtime) {
                    touchHierarchyRuntime(state, syncRes.runtime);
                    state.vectorMemory.hierarchyStats = syncRes.stats;
                    const dirRes = searchHierarchyDirectory(syncRes.runtime, {
                        state,
                        scope: turnScope,
                        queryText: evidenceQuery,
                        recentContext: effectiveRecentContext,
                        factsKeywords,
                        scopedFacts: factsState,
                        hasTopic: evidence.hasTopic,
                    });
                    let fusionStats = {
                        directoryInputCount: dirRes.candidates.length,
                        corroboratedCount: 0,
                        injectedNewCandidateCount: 0,
                        droppedByStageCap: 0,
                        droppedByScope: 0,
                        droppedUnmatched: 0,
                    };
                    if (dirRes.candidates.length > 0) {
                        const preHierarchyCandidates = embeddingCandidates;
                        const fused = fuseDirectoryWithHybridCandidates({
                            baseCandidates: preHierarchyCandidates,
                            allRecallRecords: lexicallyScored,
                            directoryCandidates: dirRes.candidates,
                            scope: turnScope,
                            candidateLimit: rerankCandidateCount,
                            graphWeight: effectiveGraphWeight,
                            hasRemoteEmbedding: useRemoteSemantic,
                        });
                        fusionStats = fused.stats;
                        for (const cand of fused.candidates) {
                            if (cand.lexicalEvidence === undefined) cand.lexicalEvidence = evidence.matches(cand);
                            if (cand.vectorEvidence === undefined) cand.vectorEvidence = useRemoteSemantic && evidence.hasTopic && cand.embeddingScore >= semanticMinimum;
                        }
                        embeddingCandidates = fused.candidates;
                        preHierarchyGroups = preHierarchyCandidates;
                    }
                    hierarchyDiagBase = {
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
                }
            } catch (error) {
                if (!isCurrent()) return [];
                console.warn('[BakemonoMemory] hierarchical directory recall failed', error);
            }
        } else {
            state.vectorMemory.lastHierarchyDiagnostics = null;
        }
        stageTimings.hierarchyMs = roundMs(nowMs() - tHier0);
        const tRerank0 = nowMs();
        state.vectorMemory.lastEmbeddingCandidates = embeddingCandidates
            .slice(0, rerankCandidateCount)
            .map(item => serializeVectorRecallItem(item, { previewLimit: 240, textLimit: 480 }));
        const graphCandidates = embeddingCandidates.filter(item => Number(item.graphScore || 0) > 0 || item.graphRelation);
        graphFunnelBase.candidateKeptCount = graphCandidates.length;
        graphFunnelBase.candidateKeepRate = graphFunnelBase.graphHitCount > 0
            ? Number((graphFunnelBase.candidateKeptCount / graphFunnelBase.graphHitCount).toFixed(3))
            : 0;
        graphFunnelBase.pprExclusiveCandidateCount = graphCandidates.filter(item => item.pprExclusive === true).length;
        const sourceSnapForBodies = getVectorSourceSnapshot(state, queryScope);
        const bodies = turnScope.sourceMessagesByFloor === sourceSnapForBodies.byFloor
            ? sourceSnapForBodies.bodies
            : (turnScope.sourceMessagesByFloor instanceof Map
                ? new Map([...turnScope.sourceMessagesByFloor.entries()].map(([id, item]) => [id, item.cleanedText]))
                : sourceSnapForBodies.bodies);
        const savedFloorSummaries = getSavedFloorSummaryMap(state, { ...queryScope, validityScope: turnScope });
        let groups = groupRecallCandidates(embeddingCandidates, recallRecords, bodies, rerankCandidateCount, state.vectorMemory, queries, { savedFloorSummaries, directQuery: evidenceQuery });
        let baselineGroups = null;
        if (baselineCandidates) {
            for (const cand of baselineCandidates) {
                cand.lexicalEvidence = evidence.matches(cand);
                cand.vectorEvidence = useRemoteSemantic && evidence.hasTopic && cand.embeddingScore >= semanticMinimum;
            }
            baselineGroups = groupRecallCandidates(baselineCandidates, recallRecords, bodies, rerankCandidateCount, state.vectorMemory, queries, { savedFloorSummaries, directQuery: evidenceQuery });
        }
        let preHierarchyGrouped = null;
        if (Array.isArray(preHierarchyGroups)) {
            preHierarchyGrouped = groupRecallCandidates(preHierarchyGroups, recallRecords, bodies, rerankCandidateCount, state.vectorMemory, queries, { savedFloorSummaries, directQuery: evidenceQuery });
        }
        graphFunnelBase.groupKeptCount = groups.filter(group => Number(group.graphScore || 0) > 0 || group.graphRelation).length;
        // Preserve pre-API-rerank local groups so PPR ablation stays apples-to-apples when external /v1/rerank runs.
        const localGroups = groups;
        let usedApiRerank = false;
            let rerankNote = '';

        // Stage B (optional): Cross-encoder /v1/rerank API over top grouped candidates; falls back to Stage A on failure/timeout.
        const useApiRerank = state.vectorMemory.rerankEnabled === true || (state.vectorMemory.rerankEnabled !== false && state.vectorMemory.rerankMode === 'api');
        if (!fallbackReason && useApiRerank && groups.length > 0) {
            const topN = Math.min(Math.max(16, Number.isFinite(limits.maxTotal) ? limits.maxTotal : 16), groups.length);
            // Send only the newest substantive user question (+ sub-queries from newest turn when not consecutive-user)
            // so earlier routine consecutive user turns never pollute remote cross-encoder /v1/rerank scoring!
            const currentLine = (primaryUserLine || recentUserLines.join('\n')).trim();
            const rerankQuery = String(explicitQuery || '').trim()
                || (recentUserLines.length >= 2 && currentLine
                    ? currentLine.slice(0, 1200)
                    : unique([currentLine, ...queries.slice(0, 2)].filter(Boolean)).join('\n').slice(0, 1200));
            const docs = groups.slice(0, topN).map(group => getClippedVectorText(group.summaryText || group.bodyText || group.matchedText || group.text || '', 1200));
            try {
                    const apiScores = await recallStep(step, '记忆重排', 3500, signal => fetchCustomRerank(rerankQuery, docs, state, { signal }));
                if (!isScopeUnchanged()) return [];
                if (signature !== getVectorSourceSignature(state, queryScope)) {
                    if (configuration === indexConfigurationKey(state)) return deferSourceUpdate(state);
                    return clearVectorRecall('精排期间正文或配置发生变化，请刷新索引后重试。', state);
                }
                if (apiScores.size > 0) {
                    usedApiRerank = true;
                    const blend = 0.72;
                    const isWeakItem = item => !!(item?.guaranteed || item?.factsHint || item?.causalHit || Number(item?.graphScore || 0) > 0)
                        && !item?.graphRelation && !item?.hierarchyRelation && !item?.lexicalEvidence && !item?.vectorEvidence;
                    groups = groups.map((group, index) => {
                        if (!apiScores.has(index)) return group;
                        const apiScore = apiScores.get(index);
                        const localScore = Number(group.rerankScore ?? group.score ?? 0);
                        const combined = Math.max(0, Math.min(1, apiScore * blend + localScore * (1 - blend)));
                        const vetoedByApi = apiScore < Math.min(0.25, limits.threshold * 0.55) && combined < limits.threshold;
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
            } catch (error) {
                if (!isCurrent()) return [];
                    rerankNote = error.recallTimeout ? '记忆重排超时，沿用本地排序。' : '记忆重排失败，沿用本地排序。';
            }
        }

        stageTimings.rerankMs = roundMs(nowMs() - tRerank0);
            options.onPhase?.('选择记忆');
        if (!isScopeUnchanged()) return [];
        const tCausal0 = nowMs();
        // Build causal floor lookup pool from real floor records only (never mix saved summaries or fact milestones into floor-keyed pool).
        const causalPool = new Map();
        if (factsCausalLinks.length) {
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
        }
        stageTimings.causalMs = roundMs(nowMs() - tCausal0);

        const tTemporal0 = nowMs();
        // Phase 3B (experimental, default OFF): Traceable Temporal State Evolution, Fact Conflict Resolution & Character Epistemic Selection.
        // Phase 3C-0: Explicit restricted character perspective isolation (`perspective.mode === 'character'`) is DECOUPLED from
        // `temporalResolutionEnabled` so turning off 3B temporal sorting/tags NEVER breaks explicit character POV secret isolation,
        // while omniscient / unset RP remains 100% unrestricted.
        let temporalDiagBase = null;
        let temporalGuard = null;
        let temporalLedger = null;
        if (state.vectorMemory?.temporalResolutionEnabled === true) {
            try {
                const temporalRes = applyTemporalSelectionToGroups({
                    groups,
                    allRecords: recallRecords,
                    bodies,
                    scopedFacts: factsState,
                    scope: turnScope,
                    queryText: evidenceQuery,
                    recentContext: effectiveRecentContext,
                    perspective: explicitPov,
                    chat: liveChatForPov,
                    forbiddenFloors: liveForbiddenFloors,
                    epistemicState: liveEpistemicState,
                    config: { ...defaultVectorMemory, ...state.vectorMemory },
                });
                groups = temporalRes.groups;
                temporalLedger = temporalRes.ledger || null;
                temporalDiagBase = temporalRes.diagnostics
                    ? {
                        ...temporalRes.diagnostics,
                        perspectiveFilteredCount: Number(temporalRes.diagnostics.perspectiveFilteredCount || 0) + prePovFilteredCount,
                    }
                    : null;
                const activePov = temporalRes.perspective || null;
                const forbiddenFloors = new Set([...liveForbiddenFloors, ...(temporalRes.forbiddenFloors || [])]);
                const suppressedFloors = temporalRes.suppressedFloors || new Set();
                const guardKnownPeople = [...new Set([...(temporalRes.knownPeople || []), ...(prePovPeople || [])])];
                const guardPovAliases = temporalRes.povAliases?.length ? temporalRes.povAliases : (prePovAliases || []);
                // Enforce HARD perspective & suppressed-rumor guard on causalPool so causal expansion
                // can NEVER resurrect a forbidden secret floor or a suppressed refuted rumor!
                if (causalPool.size && (activePov || forbiddenFloors.size || suppressedFloors.size)) {
                    for (const [flNo, cand] of [...causalPool.entries()]) {
                        if (forbiddenFloors.has(flNo) || suppressedFloors.has(flNo)) {
                            causalPool.delete(flNo);
                            continue;
                        }
                        if (activePov) {
                            const perm = isAllowedForPerspective(
                                { text: cand.bodyText || cand.summaryText || cand.matchedText || '', speaker: cand.speaker || '' },
                                activePov,
                                { knownPeople: guardKnownPeople, povAliases: guardPovAliases, scopedFacts: rawScopedFacts },
                            );
                            if (!perm.allowed) {
                                causalPool.delete(flNo);
                                forbiddenFloors.add(flNo);
                            } else if (perm.redacted && perm.redactedText) {
                                causalPool.set(flNo, { ...cand, bodyText: perm.redactedText, ...(cand.summaryText ? { summaryText: perm.redactedText } : {}) });
                            }
                        }
                    }
                }
                if (activePov || forbiddenFloors.size || suppressedFloors.size) {
                    temporalGuard = {
                        perspective: activePov,
                        forbiddenFloors,
                        suppressedFloors,
                        knownPeople: guardKnownPeople,
                        povAliases: guardPovAliases,
                        scopedFacts: rawScopedFacts,
                        isFloorAllowed: (flId, meta) => {
                            if (forbiddenFloors.has(flId) || suppressedFloors.has(flId)) return false;
                            if (!activePov) return true;
                            const perm = isAllowedForPerspective(
                                { text: meta?.text || '', speaker: meta?.speaker || '' },
                                activePov,
                                { knownPeople: guardKnownPeople, povAliases: guardPovAliases, scopedFacts: rawScopedFacts },
                            );
                            if (!perm.allowed) {
                                forbiddenFloors.add(flId);
                                return false;
                            }
                            return true;
                        },
                        transformFloorText: activePov
                            ? (flId, rawText, meta) => {
                                if (forbiddenFloors.has(flId)) return '';
                                const red = redactTextForPerspective(rawText, activePov, {
                                    knownPeople: guardKnownPeople,
                                    speaker: meta?.speaker || '',
                                    povAliases: guardPovAliases,
                                    scopedFacts: rawScopedFacts,
                                });
                                if (!red.allowed) {
                                    forbiddenFloors.add(flId);
                                    return '';
                                }
                                return red.text;
                            }
                            : null,
                    };
                }
            } catch (error) {
                console.warn('[BakemonoMemory] temporal state resolution failed', error);
            }
        } else {
            state.vectorMemory.lastTemporalDiagnostics = null;
            state.vectorMemory.lastRecallTrace = null;
            if (isRestrictedPerspective(explicitPov)) {
                const guardKnownPeople = prePovPeople;
                const guardPovAliases = prePovAliases;
                const forbiddenFloors = new Set(liveForbiddenFloors);
                const filteredGroups = [];
                for (let i = 0; i < groups.length; i++) {
                    const g = groups[i];
                    const fl = Number(g.messageId);
                    const srcFls = Array.isArray(g.sourceMessageIds) && g.sourceMessageIds.length
                        ? g.sourceMessageIds.map(Number).filter(Number.isInteger)
                        : (Number.isInteger(fl) ? [fl] : []);
                    if ((Number.isInteger(fl) && forbiddenFloors.has(fl))
                        || (srcFls.length > 0 && srcFls.every(f => forbiddenFloors.has(f)))) {
                        continue;
                    }
                    const perm = isAllowedForPerspective(
                        { text: g.bodyText || g.summaryText || g.matchedText || g.text || '', speaker: g.speaker || '' },
                        explicitPov,
                        { knownPeople: guardKnownPeople, povAliases: guardPovAliases, scopedFacts: rawScopedFacts },
                    );
                    if (!perm.allowed) {
                        if (Number.isInteger(fl) && !g.isSavedSummary && !g.isFactMilestone) forbiddenFloors.add(fl);
                        continue;
                    }
                    let nextGroup = g;
                    if (perm.redacted && perm.redactedText) {
                        nextGroup = { ...g };
                        if (nextGroup.bodyText) {
                            const r = redactTextForPerspective(nextGroup.bodyText, explicitPov, { knownPeople: guardKnownPeople, povAliases: guardPovAliases, speaker: nextGroup.speaker || '', scopedFacts: rawScopedFacts });
                            nextGroup.bodyText = r.allowed ? r.text : '';
                        }
                        if (nextGroup.summaryText) {
                            const r = redactTextForPerspective(nextGroup.summaryText, explicitPov, { knownPeople: guardKnownPeople, povAliases: guardPovAliases, speaker: nextGroup.speaker || '', scopedFacts: rawScopedFacts });
                            nextGroup.summaryText = r.allowed ? r.text : '';
                        }
                        if (nextGroup.text) {
                            const r = redactTextForPerspective(nextGroup.text, explicitPov, { knownPeople: guardKnownPeople, povAliases: guardPovAliases, speaker: nextGroup.speaker || '', scopedFacts: rawScopedFacts });
                            nextGroup.text = r.allowed ? r.text : '';
                        }
                        if (!nextGroup.bodyText && !nextGroup.summaryText && !nextGroup.text) {
                            if (Number.isInteger(fl) && !g.isSavedSummary && !g.isFactMilestone) forbiddenFloors.add(fl);
                            continue;
                        }
                    }
                    for (const tk of ['title', 'bodyTitle', 'summaryTitle']) {
                        const tv = String(nextGroup[tk] || '').trim();
                        if (!tv) continue;
                        const tp = isAllowedForPerspective({ text: tv }, explicitPov, { knownPeople: guardKnownPeople, povAliases: guardPovAliases, scopedFacts: rawScopedFacts });
                        if (!tp.allowed) {
                            nextGroup = { ...nextGroup, [tk]: Number.isInteger(fl) ? `此前记录 #${fl}` : '此前记录' };
                        } else if (tp.redacted && tp.redactedText) {
                            nextGroup = { ...nextGroup, [tk]: tp.redactedText };
                        }
                    }
                    filteredGroups.push(nextGroup);
                }
                groups = filteredGroups;
                if (causalPool.size) {
                    for (const [flNo, cand] of [...causalPool.entries()]) {
                        if (forbiddenFloors.has(flNo)) { causalPool.delete(flNo); continue; }
                        const perm = isAllowedForPerspective(
                            { text: cand.bodyText || cand.summaryText || cand.matchedText || '', speaker: cand.speaker || '' },
                            explicitPov,
                            { knownPeople: guardKnownPeople, povAliases: guardPovAliases, scopedFacts: rawScopedFacts },
                        );
                        if (!perm.allowed) {
                            causalPool.delete(flNo);
                            forbiddenFloors.add(flNo);
                        } else if (perm.redacted && perm.redactedText) {
                            causalPool.set(flNo, { ...cand, bodyText: perm.redactedText, ...(cand.summaryText ? { summaryText: perm.redactedText } : {}) });
                        }
                    }
                }
                temporalGuard = {
                    perspective: explicitPov,
                    forbiddenFloors,
                    suppressedFloors: new Set(),
                    knownPeople: guardKnownPeople,
                    povAliases: guardPovAliases,
                    scopedFacts: rawScopedFacts,
                    isFloorAllowed: (flId, meta) => {
                        if (forbiddenFloors.has(flId)) return false;
                        const perm = isAllowedForPerspective(
                            { text: meta?.text || '', speaker: meta?.speaker || '' },
                            explicitPov,
                            { knownPeople: guardKnownPeople, povAliases: guardPovAliases, scopedFacts: rawScopedFacts },
                        );
                        if (!perm.allowed) {
                            forbiddenFloors.add(flId);
                            return false;
                        }
                        return true;
                    },
                    transformFloorText: (flId, rawText, meta) => {
                        if (forbiddenFloors.has(flId)) return '';
                        const red = redactTextForPerspective(rawText, explicitPov, {
                            knownPeople: guardKnownPeople,
                            speaker: meta?.speaker || '',
                            povAliases: guardPovAliases,
                            scopedFacts: rawScopedFacts,
                        });
                        if (!red.allowed) {
                            forbiddenFloors.add(flId);
                            return '';
                        }
                        return red.text;
                    },
                };
            }
        }
        stageTimings.temporalMs = roundMs(nowMs() - tTemporal0);
        const tPlan0 = nowMs();

        // Phase 4B (experimental, default OFF): Multi-event floor boundary & privacy isolation guard.
        // When a floor contains multiple distinct events (e.g. 1 floor -> 3 events with private siblings) and an
        // isolated event projection on that floor matched the query:
        // - Suppress the un-split whole-floor summary candidate on that floor so recalling Event #2 NEVER leaks
        //   private text from Event #1 or Event #3.
        // - For normal queries, suppress the whole-floor prose candidate; for explicit verbatim-quote queries
        //   (`wantsVerbatimQuote`), safely isolate ONLY the prose paragraph(s)/sentence(s) matching the winning
        //   event projection while stripping all sibling & private paragraphs!
        if (state.vectorMemory?.summaryVeinsEnabled === true && state.summaryOverlay?.bySummary) {
            const wantsVerbatimLocal = Boolean(
                adaptiveQueryProfile?.wantsVerbatimQuote
                || /(?:原话|怎么说的|怎么说来着|复述|一字不差|当时说了什么|那句话|说过什么|原句|原封不动|亲口说|字字|台词|\b(?:exact\s+words|what\s+did\s+[a-z]+\s+say|who\s+said)\b)/i.test(evidenceQuery || ''),
            );
            const matchedEventFloors = new Set();
            const matchedEventSummaryHashes = new Set();
            const bestPublicEventByFloor = new Map();
            for (const g of groups) {
                if (!g?.isEventProjection) continue;
                const fls = Array.isArray(g.sourceMessageIds) && g.sourceMessageIds.length
                    ? g.sourceMessageIds.map(Number).filter(Number.isInteger)
                    : (Number.isInteger(Number(g.messageId)) ? [Number(g.messageId)] : []);
                const gSc = Number(g.rerankScore ?? g.score ?? 0);
                for (const fl of fls) {
                    matchedEventFloors.add(fl);
                    if (!g.privacyRestricted) {
                        const prevBest = bestPublicEventByFloor.get(fl);
                        if (!prevBest || gSc > Number(prevBest.rerankScore ?? prevBest.score ?? 0)) {
                            bestPublicEventByFloor.set(fl, g);
                        }
                    }
                }
                if (g.memoryHash) matchedEventSummaryHashes.add(g.memoryHash);
            }
            if (matchedEventFloors.size || matchedEventSummaryHashes.size) {
                const multiEventFloorSet = new Set();
                const multiEventHashSet = new Set();
                const multiEventEntryByFloor = new Map();
                for (const entry of Object.values(state.summaryOverlay.bySummary)) {
                    if (!entry || !Array.isArray(entry.eventIds) || entry.eventIds.length < 2) continue;
                    if (entry.summaryHash) multiEventHashSet.add(entry.summaryHash);
                    for (const fl of (entry.sourceFloors || [])) {
                        if (Number.isInteger(fl)) {
                            multiEventFloorSet.add(fl);
                            multiEventEntryByFloor.set(fl, entry);
                        }
                    }
                }

                const bigramSetOf = raw => {
                    const norm = String(raw || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
                    const s = new Set();
                    for (let i = 0; i < norm.length - 1; i += 1) s.add(norm.slice(i, i + 2));
                    return s;
                };
                const overlapScore = (setA, setB) => {
                    if (!setA.size || !setB.size) return 0;
                    let hits = 0;
                    for (const g of setA) if (setB.has(g)) hits += 1;
                    return hits / Math.min(setA.size, setB.size);
                };
                const isolateMultiEventProse = (bodyText, floorNo) => {
                    const winEv = bestPublicEventByFloor.get(floorNo);
                    const entry = multiEventEntryByFloor.get(floorNo);
                    if (!winEv || !entry || !bodyText) return '';
                    const winBi = bigramSetOf(`${winEv.title || ''} ${winEv.text || ''}`);
                    const queryBi = bigramSetOf(evidenceQuery || '');
                    const siblingEvs = [];
                    for (const evId of (entry.eventIds || [])) {
                        if (evId === winEv.eventId) continue;
                        const ev = state.summaryOverlay.events?.[evId];
                        const src = (ev?.sources || []).find(s => s.summaryKey === entry.summaryKey);
                        if (!ev || !src) continue;
                        siblingEvs.push({
                            privacyRestricted: Boolean(src.privacyRestricted),
                            bi: bigramSetOf(`${ev.title || ''} ${src.evidenceSnippet || ev.overview || ''}`),
                        });
                    }
                    const rawParas = String(bodyText).split(/\n+/).map(p => p.trim()).filter(Boolean);
                    const units = rawParas.length >= 2
                        ? rawParas
                        : (String(bodyText).match(/[^。！？!?]+[。！？!?]?/g) || []).map(p => p.trim()).filter(Boolean);
                    if (!units.length) return '';
                    const SECRET_LINE_RE = /(?:暗中|私下|偷偷|悄悄|背地里|瞒着|隐瞒|绝不告诉|绝不让|不让.{1,8}(?:知道|知晓)|第四面墙|暗格)/;
                    const kept = [];
                    for (const u of units) {
                        if (temporalGuard?.transformFloorText) {
                            const safeU = temporalGuard.transformFloorText(floorNo, u, { text: u });
                            if (!safeU) continue;
                        }
                        const uBi = bigramSetOf(u);
                        const winOv = overlapScore(uBi, winBi);
                        const qOv = overlapScore(uBi, queryBi);
                        let maxSibOv = 0;
                        let maxPrivSibOv = 0;
                        for (const sib of siblingEvs) {
                            const ov = overlapScore(uBi, sib.bi);
                            if (ov > maxSibOv) maxSibOv = ov;
                            if (sib.privacyRestricted && ov > maxPrivSibOv) maxPrivSibOv = ov;
                        }
                        if (maxPrivSibOv > 0.12 && maxPrivSibOv >= winOv * 0.7) continue;
                        if (SECRET_LINE_RE.test(u) && !SECRET_LINE_RE.test(winEv.text || '') && maxPrivSibOv > 0) continue;
                        if ((winOv >= 0.14 || qOv >= 0.18) && winOv >= maxSibOv * 0.85) {
                            kept.push(u);
                        }
                    }
                    return kept.join('\n').trim();
                };

                const nextGroups = [];
                for (const g of groups) {
                    if (g?.isEventProjection || g?.isFactMilestone || g?.isDerivedStateChain) {
                        nextGroups.push(g);
                        continue;
                    }
                    const fl = Number(g?.messageId);
                    if (g?.isSavedSummary && g?.memoryHash && multiEventHashSet.has(g.memoryHash) && matchedEventSummaryHashes.has(g.memoryHash)) {
                        continue;
                    }
                    if (!g?.isSavedSummary && Number.isInteger(fl) && multiEventFloorSet.has(fl) && matchedEventFloors.has(fl)) {
                        if (wantsVerbatimLocal && g.bodyText) {
                            const isolatedBody = isolateMultiEventProse(g.bodyText, fl);
                            if (isolatedBody) {
                                nextGroups.push({
                                    ...g,
                                    bodyText: isolatedBody,
                                    text: isolatedBody,
                                    summaryText: '',
                                    summaryOnlyMatch: false,
                                    multiEventVerbatimIsolated: true,
                                });
                            }
                        }
                        continue;
                    }
                    nextGroups.push(g);
                }
                groups = nextGroups;

                // Sibling privacy isolation within the same multi-event summary:
                // Whenever ANY non-private event on a multi-event floor matches the query, suppress privacy-restricted
                // sibling events on the SAME summary unless the secret sibling has independent non-shared topic terms
                // explicitly present in the query (outside `hiddenFrom`, public sibling terms, and shared floor location).
                const bestPublicBySummary = new Map();
                const publicTermsBySummary = new Map();
                const publicTextBySummary = new Map();
                const minPubScore = Math.min(limits.threshold * 0.7, 0.32);
                for (const g of groups) {
                    if (!g?.isEventProjection || !g.summaryKey || g.privacyRestricted) continue;
                    const sc = Number(g.rerankScore ?? g.score ?? 0);
                    const prev = bestPublicBySummary.get(g.summaryKey) || 0;
                    if (sc > prev) {
                        bestPublicBySummary.set(g.summaryKey, sc);
                        publicTextBySummary.set(g.summaryKey, `${g.title || ''} ${g.text || ''}`.toLowerCase());
                    }
                    if (sc >= minPubScore) {
                        let tSet = publicTermsBySummary.get(g.summaryKey);
                        if (!tSet) { tSet = new Set(); publicTermsBySummary.set(g.summaryKey, tSet); }
                        for (const t of [...(g.matchedTerms || []), ...(g.matchedKeywords || []), ...(g.matchedPhrases || []), ...(g.entities || [])]) {
                            const norm = String(t || '').trim().toLowerCase();
                            if (norm.length >= 2) tSet.add(norm);
                        }
                    }
                }
                if (bestPublicBySummary.size) {
                    const qNorm = String(evidenceQuery || '').toLowerCase();
                    groups = groups.filter(g => {
                        if (!g?.isEventProjection || !g.privacyRestricted || !g.summaryKey) return true;
                        const topPub = bestPublicBySummary.get(g.summaryKey) || 0;
                        if (topPub < minPubScore) return true;
                        const sc = Number(g.rerankScore ?? g.score ?? 0);
                        const coveredTerms = publicTermsBySummary.get(g.summaryKey) || new Set();
                        const pubText = publicTextBySummary.get(g.summaryKey) || '';
                        const hiddenLower = new Set((g.hiddenFrom || []).map(v => String(v || '').toLowerCase()).filter(Boolean));
                        const entry = state.summaryOverlay.bySummary[g.summaryKey];
                        const locLower = String(entry?.location || '').toLowerCase();
                        const ownTerms = [...(g.matchedTerms || []), ...(g.matchedKeywords || []), ...(g.matchedPhrases || []), ...(g.entities || [])]
                            .map(t => String(t || '').trim().toLowerCase())
                            .filter(t => t.length >= 2
                                && !coveredTerms.has(t)
                                && !pubText.includes(t)
                                && !hiddenLower.has(t)
                                && (!locLower || !locLower.includes(t)));
                        const hasIndependentCue = ownTerms.some(t => qNorm.includes(t) && ![...hiddenLower].some(h => h.includes(t) || t.includes(h)));
                        if (hasIndependentCue) return true;
                        if (sc > topPub * 1.25 && sc >= limits.threshold) return true;
                        return false;
                    });
                }
            }
        }

        // Under tight recent-context windows (e.g. contextWindowMessages <= 4), a brief unquoted setup line
        // that JUST rolled outside the visible window (`liveChatLen - floor <= 6`, < 48 chars) can get an
        // artificially inflated BM25 short-document score and crowd out distant historical answers when querying
        // past events. Gently discount such ultra-recent transitional stubs whenever genuine older candidates exist.
        const winMsgs = Number(state.vectorMemory.contextWindowMessages ?? defaultVectorMemory.contextWindowMessages);
        if (winMsgs <= 4 && liveChatLen > 14 && groups.length >= 2) {
            const hasDistantHistorical = groups.some(g => {
                const fl = Number(g?.messageId);
                return !g?.isFactMilestone && Number.isInteger(fl) && (liveChatLen - fl) > 10 && Number(g.rerankScore ?? g.score ?? 0) >= Math.min(limits.threshold * 0.72, 0.32);
            });
            if (hasDistantHistorical) {
                groups = groups.map(g => {
                    if (!g || g.isSavedSummary || g.isFactMilestone || g.isDerivedStateChain || g.isEventProjection) return g;
                    const fl = Number(g.messageId);
                    const body = String(g.bodyText || g.text || '').trim();
                    if (!Number.isInteger(fl) || (liveChatLen - fl) > 6 || body.length >= 48) return g;
                    if (/[「『“"][^「」『』“”"]{3,}[」』”"]/.test(body)) return g;
                    const baseSc = Number(g.rerankScore ?? g.score ?? 0);
                    const nextSc = Number((baseSc * 0.68).toFixed(4));
                    return { ...g, rerankScore: nextSc, score: nextSc, hybridScore: nextSc, recentSetupDiscounted: true };
                });
            }
        }

        // Duration / start-time / origin-timing evidence calibration (purely structural, 0 hardcoding):
        // When the user asks how long something took or when it began ("你准备了多久？", "什么时候种的？"),
        // prioritize earliest origin/creation floors carrying temporal anchors (e.g. season/date) ahead of
        // later completion/pickup floors or auxiliary helper floors that lack timing details, and rescue a
        // matched fact card's earliest recallable origin floor when corroborated by the active scene topic.
        const ORIGIN_TIMING_QUERY_RE = /(?:多久|多长时间|从什么时候(?:开始)?|什么时候(?:开始|做|准备|筹备|种|买|写|建|学|认识|见面|定制|制作)|何时(?:开始|种|做|准备|筹备)|准备了多久|做了多久|筹备了多久|\b(?:how\s+long|since\s+when|when\s+did\s+.*\s+(?:start|begin|make|plant|prepare))\b)/i;
        const isDurationOrPrepQuery = ORIGIN_TIMING_QUERY_RE.test(evidenceQuery || primaryUserQuery || '');
        const wantsOriginTiming = Boolean(
            adaptiveQueryProfile?.temporalIntent?.primaryIntent === 'origin_state'
            || isDurationOrPrepQuery,
        );
        if (wantsOriginTiming && groups.length) {
            const ORIGIN_TEMPORAL_CUE_RE = /(?:深秋|初秋|早春|初春|仲夏|盛夏|初冬|深冬|寒冬|春天|夏天|秋天|冬天|去年|前年|半年前|几个月前|数月前|几周前|数日前|第[0-9一二三四五六七八九十]+[天日周月年]|[0-9一二三四五六七八九十]+月[0-9一二三四五六七八九十]+[日号])/;
            const ORIGIN_ACTION_CUE_RE = /(?:亲手|制作|定制|种下|开始|动工|买下|建起|起草|初次|第一次|锻造|打造|缝制|编写)/;
            const COMPLETION_OR_AUX_RE = /(?:取回|已取回|归还|交回|完成|结束|协助|帮忙|受托)/;

            const existingFloorSet = new Set(
                groups
                    .filter(g => !g?.isSavedSummary && !g?.memoryHash && !g?.isFactMilestone && Number.isInteger(Number(g?.messageId)))
                    .map(g => Number(g.messageId)),
            );
            const strongFloorSet = new Set(
                groups
                    .filter(g => !g?.isSavedSummary && !g?.memoryHash && !g?.isFactMilestone
                        && Number.isInteger(Number(g?.messageId))
                        && Number(g.rerankScore ?? g.score ?? 0) >= Math.min(limits.threshold * 0.72, 0.32))
                    .map(g => Number(g.messageId)),
            );
            const cardOriginFloors = new Map(); // minFl -> peerScore
            const cardsList = Array.isArray(factsState?.cards) ? factsState.cards : [];
            // Only consult active query/retrieval queries (not stale multi-turn recent context when the user
            // explicitly started a fresh origin question like "第一次见面") so unrelated item cards are never
            // resurrected simply because a shared phrase appeared on one of their floors.
            const topicHay = `${evidenceQuery || ''} ${queries.join(' ')}`.toLowerCase();
            for (const card of cardsList) {
                if (!card || card.kind === 'note' || !Array.isArray(card.floors) || card.floors.length < 2) continue;
                const validFloors = [...new Set(card.floors.map(Number).filter(fl => Number.isInteger(fl) && turnScope.isFloorAllowedForRecall(fl) && !turnScope.isFloorRecentVisible(fl)))].sort((a, b) => a - b);
                if (!validFloors.length) continue;
                const hitsCardFloor = validFloors.some(fl => strongFloorSet.has(fl));
                const cardNamed = card.name && topicHay.includes(String(card.name).toLowerCase());
                if (!cardNamed && !(isDurationOrPrepQuery && hitsCardFloor)) continue;
                const minFl = validFloors[0];
                const basePeer = Math.max(
                    limits.threshold,
                    ...groups
                        .filter(g => validFloors.includes(Number(g?.messageId)))
                        .map(g => Number(g.rerankScore ?? g.score ?? 0)),
                );
                cardOriginFloors.set(minFl, Math.max(cardOriginFloors.get(minFl) || 0, basePeer));
                if (!existingFloorSet.has(minFl)) {
                    const body = String(bodies.get(minFl) || '').trim();
                    if (!body) continue;
                    if (temporalGuard?.isFloorAllowed && !temporalGuard.isFloorAllowed(minFl, { text: body })) continue;
                    const rescuedText = temporalGuard?.transformFloorText ? temporalGuard.transformFloorText(minFl, body, {}) : body;
                    if (!rescuedText) continue;
                    // Require genuine topic/entity corroboration with either the matched card or active query/context.
                    const bodyLower = rescuedText.toLowerCase();
                    const sharesAnchor = (card.name && bodyLower.includes(String(card.name).toLowerCase()))
                        || groups.some(g => validFloors.includes(Number(g?.messageId)) && Number(g.rerankScore ?? g.score ?? 0) >= Math.min(limits.threshold, 0.36));
                    if (!sharesAnchor) continue;
                    const recMatch = recallRecords.find(r => !r.isSavedSummary && !r.isFactMilestone && Number(r.messageId) === minFl);
                    const savedSum = savedFloorSummaries?.get(minFl) || null;
                    groups.push({
                        ...(recMatch || {}),
                        id: recMatch?.id || `origin-floor:${minFl}`,
                        sourceGroup: `floor:${minFl}`,
                        messageId: minFl,
                        role: recMatch?.role || 'assistant',
                        kind: 'message',
                        bodyText: rescuedText,
                        bodyTitle: `${recMatch?.role === 'user' ? '用户' : '助手'} #${minFl}`,
                        summaryText: String(savedSum?.text || recMatch?.summary || '').trim(),
                        summaryTitle: savedSum?.title || `摘要 #${minFl}`,
                        text: rescuedText,
                        matchedText: rescuedText,
                        rerankScore: Number(Math.min(0.95, basePeer).toFixed(4)),
                        score: Number(Math.min(0.95, basePeer).toFixed(4)),
                        hybridScore: Number(Math.min(0.95, basePeer).toFixed(4)),
                        lexicalEvidence: true,
                        temporalGrounded: true,
                        temporalRole: 'origin',
                    });
                    existingFloorSet.add(minFl);
                }
            }

            // Compute earliest floor among grounded floor candidates with decent score
            const groundedFloors = groups
                .filter(g => !g?.isSavedSummary && !g?.memoryHash && !g?.isFactMilestone && g?.bodyText && Number.isInteger(Number(g.messageId)) && Number(g.rerankScore ?? g.score ?? 0) >= Math.min(limits.threshold * 0.6, 0.25))
                .map(g => Number(g.messageId));
            const minGroundedFloor = groundedFloors.length ? Math.min(...groundedFloors) : null;

            groups = groups.map(g => {
                if (!g || g.isSavedSummary || g.memoryHash || g.isFactMilestone || !g.bodyText || g.falsePremiseDowngraded) return g;
                const fl = Number(g.messageId);
                if (!Number.isInteger(fl)) return g;
                const baseSc = Number(g.rerankScore ?? g.score ?? 0);
                // Strictly gate origin-timing boosts to candidates that are ALREADY grounded in this query
                // (or belong to a matched card's origin floor), so unrelated background floors carrying a
                // season/day label (e.g. "第84天" daily log or an unrelated card floor) are NEVER promoted!
                const isCardOrigin = cardOriginFloors.has(fl);
                const isGroundedOriginCandidate = isCardOrigin
                    || ((g.lexicalEvidence === true || g.vectorEvidence === true) && baseSc >= Math.min(limits.threshold * 0.65, 0.28));
                if (!isGroundedOriginCandidate) return g;
                const body = String(g.bodyText || '');
                const hasTemp = ORIGIN_TEMPORAL_CUE_RE.test(body);
                const hasOriginAct = ORIGIN_ACTION_CUE_RE.test(body);
                const isEarliest = isCardOrigin || (minGroundedFloor !== null && fl === minGroundedFloor);
                const isCompletionOrAux = COMPLETION_OR_AUX_RE.test(body) && !hasTemp && !hasOriginAct;
                const effBase = (isCardOrigin && (hasTemp || hasOriginAct))
                    ? Math.max(baseSc, cardOriginFloors.get(fl) || 0)
                    : baseSc;
                let delta = 0;
                if (hasTemp && (isEarliest || hasOriginAct)) delta += 0.22;
                else if (isEarliest && hasOriginAct) delta += 0.14;
                else if (hasTemp && isCardOrigin) delta += 0.08;
                if (isCompletionOrAux) delta -= 0.10;
                if (!delta && effBase === baseSc) return g;
                const nextSc = Number(Math.max(0.05, Math.min(0.99, effBase + delta)).toFixed(4));
                return {
                    ...g,
                    rerankScore: nextSc,
                    score: nextSc,
                    hybridScore: nextSc,
                    ...(delta > 0 ? { lexicalEvidence: true, temporalPriorityBucket: Math.max(Number(g.temporalPriorityBucket || 0), 2), temporalRole: g.temporalRole || 'origin' } : {}),
                };
            });
        }

        // Phase 3C-1.4 & 3C-2 (experimental, default OFF): False-Premise Defense, Post-Retrieval Need Gate,
        // Multi-Turn Deduplication, Continuous Adaptive Budget, Traceable Compact State Chain & Dynamic Slot Competition.
        let adaptiveBudget = null;
        let adaptiveDiagBase = null;
        if (adaptiveEnabled && adaptiveQueryProfile) {
            const fpRes = evaluateFalsePremiseDefense({
                queryProfile: adaptiveQueryProfile,
                candidates: groups,
                lexicalIndex: preparedLexicalIndex,
                factsCausalLinks,
                recentBeforeLines,
                ablation: adaptiveAblation,
            });
            groups = fpRes.candidates;

            const postNeed = assessPostRetrievalNeed({
                preNeed: adaptivePreNeed,
                queryProfile: adaptiveQueryProfile,
                groups,
                falsePremise: fpRes,
                temporalDiag: temporalDiagBase,
                threshold: limits.threshold,
                ablation: adaptiveAblation,
            });
            if (!postNeed.allowInject) {
                if (sceneContinuityEnabled && sceneContinuityRes && !options.previewOnly) {
                    sceneContinuityStore.stageTurn({
                        state,
                        scopeKey: dedupeScopeKey,
                        chatLen: liveChatLen,
                        historyAnchor: startHistoryAnchor,
                        isExplicit: adaptiveQueryProfile.isExplicit,
                        threads: sceneContinuityRes.nextThreads || [],
                    });
                }
                stageTimings.planAndSceneMs = roundMs(nowMs() - tPlan0);
                stageTimings.totalMs = roundMs(nowMs() - tRecallStart);
                state.vectorMemory.lastRecallTimings = stageTimings;
                const hardCaps = recallLimits({ ...defaultVectorMemory, ...state.vectorMemory });
                state.vectorMemory.lastAdaptiveDiagnostics = {
                    enabled: true,
                    intent: adaptiveQueryProfile.temporalIntent?.primaryIntent || 'normal_rp',
                    needLevel: adaptivePreNeed?.level || 'none',
                    needLabel: adaptivePreNeed?.label || '无需额外历史召回',
                    needScore: adaptivePreNeed?.needScore || 0,
                    shouldRecall: false,
                    skipReason: postNeed.reason,
                    needReasons: [...(adaptivePreNeed?.reasons || []), postNeed.reason],
                    primaryClues: adaptiveQueryProfile.primaryClues,
                    weakClues: adaptiveQueryProfile.weakClues,
                    topicInheritance: adaptiveQueryProfile.topicInheritance,
                    sceneContinuity: sceneContinuityRes ? {
                        enabled: sceneContinuityRes.enabled,
                        active: sceneContinuityRes.active,
                        discourseType: sceneContinuityRes.discourseType,
                        threadCount: (sceneContinuityRes.nextThreads || []).length,
                        suppressHeavyDump: Boolean(sceneContinuityRes.suppressHeavyDump),
                        releasedReason: sceneContinuityRes.releasedReason || '',
                    } : null,
                    falsePremise: { detected: fpRes.detected, reason: fpRes.reason, unseenTerms: fpRes.unseenTerms, downgradedCount: fpRes.downgradedCount },
                    turnDedupe: { enabled: !adaptiveAblation.disableTurnDedupe, dedupedCount: 0, bypassedCount: 0, dedupedItems: [], bypassedItems: [] },
                    budget: {
                        hardLimits: { maxFull: hardCaps.maxFull, maxSummary: hardCaps.maxSummary, capChars: Number.isFinite(hardCaps.cap) ? hardCaps.cap : 26000 },
                        targetLimits: { maxFull: 0, maxSummary: 0, capChars: 0 },
                        granularityMode: 'zero',
                        budgetRatio: 0,
                        reason: postNeed.reason,
                    },
                    channelContributions: { bm25: 0, vector: 0, ppr: 0, hierarchy: 0, temporal: 0, stateChain: 0, sceneReadback: 0 },
                    selectedCount: 0,
                    actualInjectedCount: 0,
                    actualInjectedChars: 0,
                    droppedCandidates: groups.slice(0, 6).map(g => ({ floor: g.messageId ?? null, title: g.title || '', reason: postNeed.reason })),
                    timings: { ...stageTimings },
                };
                const preservedEmbeddingCandidates = Array.isArray(state.vectorMemory.lastEmbeddingCandidates)
                    ? state.vectorMemory.lastEmbeddingCandidates
                    : [];
                const preservedRerankCandidates = groups.map(item => serializeVectorRecallItem({
                    ...item,
                    recallTier: 'dropped',
                    decisionReason: `${postNeed.reason}（正文未带入）`,
                }, { previewLimit: 240, textLimit: 480 }));
                // Phase C (P1-1 / C-02): If a verbatim query had its anchor/quote edited or swiped away
                // so live BM25/false-premise blocked recall, STILL run verbatim verification (including
                // checking direct summaries whose live floors lack any direct quote!) so `无可靠原句`
                // is delivered AND stale summaries cannot resurrect deleted wording!
                let earlyVerbatimNotices = null;
                if (adaptiveQueryProfile?.wantsVerbatimQuote) {
                    const earlyCheck = verifyVerbatimQuoteEvidence({
                        queryText: evidenceQuery,
                        hits: [],
                        quotedSnippets: adaptiveQueryProfile.quotedSnippets || [],
                    });
                    const earlyStaleFloors = new Set(earlyCheck.staleSummaryFloors || []);
                    const vAnc = earlyCheck.anchor || '';
                    const qProbeTerms = [
                        ...(adaptiveQueryProfile.primaryClues || []),
                        ...(adaptiveQueryProfile.predicateTerms || []),
                    ].filter(t => String(t || '').length >= 2);
                    const liveChatForCheck = getContext().chat || getFallbackChat?.() || [];
                    let foundUnquotedDirectSummary = false;
                    for (const list of [state.storySummaries, state.stageSummaries, state.epicSummaries]) {
                        for (const item of Array.isArray(list) ? list : []) {
                            if (!item) continue;
                            const content = String(item.content || item.text || '');
                            const anchorHit = Boolean(vAnc && matchesVerbatimAnchorText(content, vAnc));
                            const queryHit = !anchorHit && qProbeTerms.some(t => content.includes(t));
                            if (!anchorHit && !queryHit) continue;
                            const itemFloors = summarySourceFloors(item);
                            const st = Number(item.sourceStart), en = Number(item.sourceEnd);
                            if (!itemFloors.length && Number.isInteger(st) && Number.isInteger(en) && st >= 0 && en >= st) {
                                for (let fl = st; fl <= en && fl <= st + 24; fl += 1) itemFloors.push(fl);
                            }
                            if (anchorHit) {
                                for (const fl of itemFloors) earlyStaleFloors.add(fl);
                            } else if (queryHit && itemFloors.length) {
                                const anyLiveQuote = itemFloors.some(fl => hasDirectQuoteOrSpeech(liveChatForCheck[fl]?.mes || ''));
                                if (!anyLiveQuote) {
                                    foundUnquotedDirectSummary = true;
                                    for (const fl of itemFloors) earlyStaleFloors.add(fl);
                                }
                            }
                        }
                    }
                    const finalEarlyNotice = (earlyCheck.checked && !earlyCheck.verified && earlyCheck.notice)
                        ? earlyCheck.notice
                        : (foundUnquotedDirectSummary
                            ? '【原话核验】现存历史原文中未包含可核实的直接对话或原句引述，当前无可靠原句，请如实说明无可靠原句，切勿借用旧摘要冒充原话。'
                            : '');
                    if (finalEarlyNotice) {
                        earlyVerbatimNotices = {
                            verbatimNotice: finalEarlyNotice,
                            premiseCorrectionNotice: '',
                            verbatimAnchor: vAnc,
                            staleSummaryFloors: [...earlyStaleFloors],
                        };
                    }
                }
                clearVectorRecall(earlyVerbatimNotices ? '' : postNeed.reason, state, {
                    preserveAdaptiveDiagnostics: true,
                    preserveVerificationNotices: Boolean(earlyVerbatimNotices),
                });
                if (earlyVerbatimNotices) {
                    state.vectorMemory.lastVerificationNotices = earlyVerbatimNotices;
                    state.vectorMemory.estimatedChars = earlyVerbatimNotices.verbatimNotice.length;
                }
                state.vectorMemory.lastEmbeddingCandidates = preservedEmbeddingCandidates;
                state.vectorMemory.lastRerankCandidates = preservedRerankCandidates;
                state.vectorMemory.lastRecallAt = new Date().toISOString();
                state.vectorMemory.lastRecallQuery = String(explicitQuery || '').trim();
                state.vectorMemory.lastDisplayRecall = buildDisplayRecallSnapshot(state, [], { skippedReason: earlyVerbatimNotices ? '' : postNeed.reason });
                return [];
            }

            const dedupeRes = turnDedupeStore.applyDeduplication({
                state,
                scopeKey: dedupeScopeKey,
                chatLen: liveChatLen,
                historyAnchor: startHistoryAnchor,
                queryProfile: adaptiveQueryProfile,
                groups,
                bodies,
                liveChat: getContext().chat || getFallbackChat?.() || [],
                coreChat: options.coreChat,
                contextSize: options.contextSize ?? 0,
                excludeMessageId,
                // Live current-context visibility check must NOT depend on sceneContinuityEnabled:
                // turning off scene continuity must still preserve cross-turn visibility guarantees
                // (e.g. consecutive verbatim/follow-up questions when prior recall is no longer visible).
                visibilityChecked: Boolean(!adaptiveAblation.legacyTurnDedupe),
                recentVisibleText: recentBeforeLines.slice(-4).join('\n'),
                contextWindowMessages: state.vectorMemory.contextWindowMessages ?? defaultVectorMemory.contextWindowMessages,
                previewOnly: Boolean(options.previewOnly),
                ablation: adaptiveAblation,
            });
            groups = dedupeRes.groups;

            // Phase C (C-05): When every surviving non-downgraded candidate is ALREADY visibly covered
            // in THIS turn's recent `coreChat` on a non-question / non-verbatim turn, skip redundant injection!
            if (dedupeRes.diagnostics?.allCoveredByRecentProse === true
                && !adaptiveQueryProfile.hasQuestionMark
                && !adaptiveQueryProfile.wantsVerbatimQuote
                && !adaptiveQueryProfile.explicitFollowUp) {
                const coveredReason = '近期可见正文已完整覆盖相关前情，本轮无需重复注入旧事。';
                if (sceneContinuityEnabled && sceneContinuityRes && !options.previewOnly) {
                    sceneContinuityStore.stageTurn({
                        state,
                        scopeKey: dedupeScopeKey,
                        chatLen: liveChatLen,
                        historyAnchor: startHistoryAnchor,
                        isExplicit: adaptiveQueryProfile.isExplicit,
                        threads: sceneContinuityRes.nextThreads || [],
                    });
                }
                stageTimings.planAndSceneMs = roundMs(nowMs() - tPlan0);
                stageTimings.totalMs = roundMs(nowMs() - tRecallStart);
                state.vectorMemory.lastRecallTimings = stageTimings;
                const hardCaps = recallLimits({ ...defaultVectorMemory, ...state.vectorMemory });
                state.vectorMemory.lastAdaptiveDiagnostics = {
                    enabled: true,
                    intent: adaptiveQueryProfile.temporalIntent?.primaryIntent || 'normal_rp',
                    needLevel: adaptivePreNeed?.level || 'none',
                    needLabel: adaptivePreNeed?.label || '无需额外历史召回',
                    needScore: adaptivePreNeed?.needScore || 0,
                    shouldRecall: false,
                    skipReason: coveredReason,
                    needReasons: [...(adaptivePreNeed?.reasons || []), coveredReason],
                    primaryClues: adaptiveQueryProfile.primaryClues,
                    weakClues: adaptiveQueryProfile.weakClues,
                    topicInheritance: adaptiveQueryProfile.topicInheritance,
                    sceneContinuity: sceneContinuityRes ? {
                        enabled: sceneContinuityRes.enabled,
                        active: sceneContinuityRes.active,
                        discourseType: sceneContinuityRes.discourseType,
                        threadCount: (sceneContinuityRes.nextThreads || []).length,
                        suppressHeavyDump: Boolean(sceneContinuityRes.suppressHeavyDump),
                        releasedReason: sceneContinuityRes.releasedReason || '',
                    } : null,
                    falsePremise: { detected: fpRes.detected, reason: fpRes.reason, unseenTerms: fpRes.unseenTerms, downgradedCount: fpRes.downgradedCount },
                    turnDedupe: dedupeRes.diagnostics,
                    budget: {
                        hardLimits: { maxFull: hardCaps.maxFull, maxSummary: hardCaps.maxSummary, capChars: Number.isFinite(hardCaps.cap) ? hardCaps.cap : 26000 },
                        targetLimits: { maxFull: 0, maxSummary: 0, capChars: 0 },
                        granularityMode: 'zero',
                        budgetRatio: 0,
                        reason: coveredReason,
                    },
                    channelContributions: { bm25: 0, vector: 0, ppr: 0, hierarchy: 0, temporal: 0, stateChain: 0, sceneReadback: 0 },
                    selectedCount: 0,
                    actualInjectedCount: 0,
                    actualInjectedChars: 0,
                    droppedCandidates: groups.slice(0, 6).map(g => ({ floor: g.messageId ?? null, title: g.title || '', reason: coveredReason })),
                    timings: { ...stageTimings },
                };
                clearVectorRecall(coveredReason, state, { preserveAdaptiveDiagnostics: true });
                state.vectorMemory.lastRecallAt = new Date().toISOString();
                state.vectorMemory.lastRecallQuery = String(explicitQuery || '').trim();
                state.vectorMemory.lastDisplayRecall = buildDisplayRecallSnapshot(state, [], { skippedReason: coveredReason });
                return [];
            }

            adaptiveBudget = computeAdaptiveBudget({
                needAssessment: adaptivePreNeed,
                queryProfile: adaptiveQueryProfile,
                groups,
                baseConfig: { ...defaultVectorMemory, ...state.vectorMemory },
                ablation: adaptiveAblation,
            });

            let stateChainBuilt = false;
            if (adaptiveBudget.preferStateChain && !adaptiveAblation.disableStateChain) {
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
                    groups = [chainCandidate, ...groups];
                    stateChainBuilt = true;
                }
            }

            const compRes = applyAdaptiveSlotCompetition({
                groups,
                queryProfile: adaptiveQueryProfile,
                needAssessment: adaptivePreNeed,
                threshold: limits.threshold,
                ablation: adaptiveAblation,
            });
            groups = compRes.groups.map((g, idx) => ({ ...g, adaptiveOrder: idx }));

            // Phase C: Optional default-OFF model-assisted evidence selector.
            // Receives ONLY already permission-filtered small candidate pool; validates IDs + versions;
            // falls back cleanly on timeout/error and protects high-confidence locally-verified hits.
            let modelSelectorDiag = null;
            if (state.vectorMemory?.modelEvidenceSelectorEnabled === true && typeof options.modelSelector === 'function' && groups.length > 1) {
                const msRes = await selectEvidenceWithModel({
                    enabled: true,
                    query: evidenceQuery,
                    queryProfile: adaptiveQueryProfile,
                    candidates: groups,
                    selectFn: options.modelSelector,
                    timeoutMs: Number(state.vectorMemory?.modelEvidenceSelectorTimeoutMs) || 4000,
                    signal: controller.signal,
                });
                if (!isCurrent()) return [];
                groups = msRes.candidates;
                modelSelectorDiag = msRes.diagnostics;
            }

            adaptiveDiagBase = {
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
                recallStrategy: state.vectorMemory?.recallStrategy === 'summary_first' ? 'summary_first' : 'balanced',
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

        state.vectorMemory.lastQuery = queries.join('\n');
        state.vectorMemory.lastQueries = queries;
        state.vectorMemory.lastRewriteIntent = requestState.vectorMemory.lastRewriteIntent || '';
        state.vectorMemory.lastInferredKeywords = inferredKeywords;
        state.vectorMemory.lastFactsKeywords = factsKeywords;
        state.vectorMemory.lastFactsFloors = factsFloors;
        const plan = {
            groups,
            localGroups,
            usedApiRerank,
            baselineGroups,
            preHierarchyGroups: preHierarchyGrouped,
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
            sceneHasTopic: evidence.hasTopic,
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
                        : (getContext().chat || getFallbackChat?.() || []).filter((m, idx) => m?.is_user && idx !== excludeMessageId && !turnScope.isFloorRecentVisible(idx)).length,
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
            || (state.vectorMemory.lastHits.length || state.vectorMemory.lastVerificationNotices?.verbatimNotice ? rewriteTimeoutNote : (rewriteTimeoutNote ? `${rewriteTimeoutNote}没有找到够像的内容。` : '没有找到够像的内容。'));
        state.vectorMemory.lastRecallAt = new Date().toISOString();
        state.vectorMemory.lastRecallQuery = String(explicitQuery || '').trim();
            const diagnostics = {
                queries: queries.map(q => q.slice(0, 260)),
                rewrite: requestState.vectorMemory._rewriteFallback ? '原话与近况'
                    : fallbackReason && !requestState.vectorMemory._modelUsed ? '本地检索'
                    : state.vectorMemory.queryMode === 'llm' ? '模型改写'
                    : state.vectorMemory.queryMode === 'local' ? '本地扩展' : '原话检索',
                ranking: rerankNote,
                indexedSummaries: recallRecords.filter(r => r.kind === 'summary' && !r.isFactMilestone && !['stage', 'epic'].includes(r.summaryType)).length,
                candidates: groups.filter(g => !g.isFactMilestone && !['stage', 'epic'].includes(g.summaryType) && g.summaryText).length,
                selected: state.vectorMemory.lastHits.length,
            };
            state.vectorMemory.lastDisplayRecall = buildDisplayRecallSnapshot(state, state.vectorMemory.lastHits, { diagnostics });
            if (!options.previewOnly && !explicitQuery && !fallbackReason && !rerankNote && !requestState.vectorMemory._rewriteFallback) {
            const cacheKey = buildAutoRecallInputKey(state, { ...queryScope, validityScope: turnScope, prefixSignature: signature });
            lastAutoRecallCache.set(state, {
                inputKey: cacheKey.inputKey,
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
            });
        }
        return state.vectorMemory.lastHits;
        } finally {
            if (isCurrent()) {
                state.vectorMemory.lastRecallAt = new Date().toISOString();
                state.vectorMemory.lastRecallQuery = String(explicitQuery || '').trim();
            }
            options.signal?.removeEventListener('abort', abort);
            if (recallController === controller) recallController = null;
        }
    }

    function isRecallMemoryCurrent(hit, state, scope = null) {
        const activeScope = scope || createValidityScope(state, { applyRecentWindow: false });
        return activeScope.validateRecallRecord(hit, { allowRecent: false }).valid;
    }

    // Resolve dates from the active variant at recall time. The vector index contains
    // embeddings, not a trustworthy clock. Never assign a chapter's date to every floor.
    function labelRecallTimes(state, plan) {
        const chat = getContext().chat || getFallbackChat?.() || [];
        const byFloor = new Map();
        const excluded = unique([...parseList(state.scanRules?.excludeTags || ''), ...parseList(state.vectorMemory.excludeTags || ''), ...POST_REPLY_TAGS]);
        function label(group) {
            if (group.isFactMilestone) return;
            const floor = Number(group.messageId);
            let time = '';
            if (group.isSavedSummary || group.memoryHash) {
                time = extractStoryTimeFromText(group.summaryText || group.text);
                if (!time && group.summaryType !== blockTypes.STORY) return;
            }
            if (!time && Number.isInteger(floor) && chat[floor]?.mes) {
                if (!byFloor.has(floor)) {
                    const raw = stripConfiguredTags(stripPostReplyTags(chat[floor].mes), excluded, { unpaired: true });
                    byFloor.set(floor, extractStoryTimeFromText(raw));
                }
                time = byFloor.get(floor) || extractStoryTimeFromText(group.summaryText);
            }
            if (!time) return;
            const dated = value => {
                const title = String(value || '').replace(/\s*#\d+$/, '').trim();
                return title.includes(time) ? title : `${time} · ${title}`;
            };
            if (group.bodyTitle) group.bodyTitle = dated(group.bodyTitle);
            if (group.summaryTitle) group.summaryTitle = dated(group.summaryTitle);
        }
        for (const group of plan.groups) label(group);
        for (const link of plan.causalLinks || []) {
            for (const floor of link.originFloors || []) {
                const candidate = plan.causalPool?.get(Number(floor));
                if (candidate) label(candidate);
            }
        }
    }

    function applyRecallPlan(state, plan) {
        labelRecallTimes(state, plan);
        const planScope = plan.validityScope || createValidityScope(state, {
            excludeMessageId: plan.allowedExcludeMessageId ?? null,
            respectActiveExclude: true,
        });
        const rawStageEvents = getVectorSavedSummarySources(state, {
            excludeMessageId: planScope.excludeMessageId,
            validityScope: planScope,
        }).filter(source => source.type === blockTypes.STAGE);
        const liveChatForPlan = getContext().chat || getFallbackChat?.() || [];
        const stageEvents = plan.temporalGuard?.perspective
            ? filterSummariesForPerspective(rawStageEvents, plan.temporalGuard.perspective, {
                knownPeople: plan.temporalGuard.knownPeople,
                povAliases: plan.temporalGuard.povAliases,
                chat: liveChatForPlan,
                forbiddenFloors: plan.temporalGuard.forbiddenFloors,
                scopedFacts: plan.temporalGuard.scopedFacts || null,
            })
            : rawStageEvents;
        const queryTextForPlan = plan.sceneQueryText || state.vectorMemory.lastRecallQuery || state.vectorMemory.lastQuery || '';
        const nonAdaptiveVerbatim = VERBATIM_QUOTE_RE.test(queryTextForPlan);
        const nonAdaptiveOriginTiming = Boolean(plan.wantsOriginTiming || /(?:多久|多长时间|什么时候(?:开始|种|做|准备|筹备|买)|何时(?:开始|种|做|准备)|最初|一开始|最早|\b(?:how\s+long|since\s+when)\b)/i.test(queryTextForPlan));
        const nonAdaptiveSummaryFirst = !plan.adaptiveBudget
            && state.vectorMemory?.recallStrategy === 'summary_first'
            && !nonAdaptiveVerbatim;
        const adaptiveAllowScene = plan.adaptiveBudget
            ? (plan.adaptiveBudget.allowSceneReadback !== false && plan.adaptiveBudget.sceneDepthCap !== 0)
            : !nonAdaptiveSummaryFirst;
        const sceneReadbackEnabled = Boolean(
            state.vectorMemory?.sceneReadbackEnabled === true
            && state.vectorMemory?.enabled === true
            && state.injection?.enabled !== false
            && adaptiveAllowScene,
        );
        const sceneReadbackConfig = sceneReadbackEnabled ? {
            enabled: true,
            scope: planScope,
            queryText: queryTextForPlan,
            recentContext: plan.sceneRecentContext || '',
            chapterEvents: stageEvents,
            hasTopic: plan.sceneHasTopic !== false,
            ...(Number.isInteger(plan.adaptiveBudget?.sceneDepthCap) && plan.adaptiveBudget.sceneDepthCap > 0
                ? { maxFloorsCap: plan.adaptiveBudget.sceneDepthCap }
                : {}),
            ...(plan.temporalGuard?.isFloorAllowed ? { isFloorAllowed: plan.temporalGuard.isFloorAllowed } : {}),
            ...(plan.temporalGuard?.transformFloorText ? { transformFloorText: plan.temporalGuard.transformFloorText } : {}),
            ...(plan.sceneFixedAnchorFloor != null ? { fixedAnchorFloor: plan.sceneFixedAnchorFloor } : {}),
            ...(plan.sceneExplicitBounds ? { explicitBounds: plan.sceneExplicitBounds } : {}),
        } : null;
        const effectivePlanConfig = {
            ...(plan.adaptiveBudget?.effectiveConfig || {
                ...defaultVectorMemory,
                ...state.vectorMemory,
                wantsVerbatimQuote: nonAdaptiveVerbatim,
                wantsOriginTiming: nonAdaptiveOriginTiming,
                ...(nonAdaptiveSummaryFirst ? { summaryFirstBreadth: true } : {}),
            }),
            wantsVerbatimQuote: Boolean(plan.adaptiveBudget?.effectiveConfig?.wantsVerbatimQuote || nonAdaptiveVerbatim),
            wantsOriginTiming: Boolean(plan.adaptiveBudget?.effectiveConfig?.wantsOriginTiming || nonAdaptiveOriginTiming),
            memoryExpressionMode: state.vectorMemory?.memoryExpressionMode || defaultVectorMemory.memoryExpressionMode,
            ambiguityStatus: String(plan.adaptiveDiagBase?.ambiguityStatus || ''),
        };
        const result = selectRecallPlan(plan.groups, effectivePlanConfig, {
            isCurrent: hit => isRecallMemoryCurrent(hit, state, planScope),
            events: stageEvents,
            causalLinks: plan.causalLinks || [],
            causalPool: plan.causalPool || null,
            requireEvidence: !!plan.fallback,
            sceneReadback: sceneReadbackConfig,
            preserveAdaptiveOrder: Boolean(plan.adaptiveEnabled && !plan.adaptiveAblation?.disableSlotCompetition),
        });

        // Phase C (C-02 & C-03): Verbatim quote verification + false-attribution premise correction.
        // - Verifies verbatim quotes strictly against live unmodified prose; never lets stale summaries
        //   resurrect deleted/edited wording or masquerade as direct quotes.
        // - Detects false person-object attribution (e.g. "许晴的银哨" when evidence shows "沈桥买银哨").
        let verifiedHits = result.hits;
        let finalRenderedText = result.text;
        let verbatimNotice = '';
        let premiseCorrectionNotice = '';
        let verbatimAnchor = '';
        let staleSummaryFloors = [];
        if (effectivePlanConfig.wantsVerbatimQuote) {
            const vCheck = verifyVerbatimQuoteEvidence({
                queryText: queryTextForPlan,
                hits: verifiedHits,
                quotedSnippets: plan.quotedSnippets || [],
            });
            if (vCheck.checked && !vCheck.verified) {
                verbatimNotice = vCheck.notice || '';
                verbatimAnchor = vCheck.anchor || '';
                const staleFlSet = new Set(Array.isArray(vCheck.staleSummaryFloors) ? vCheck.staleSummaryFloors : []);
                // Also capture floors from saved summaries & fact milestones matching the anchor (including synonym abbreviations)
                if (verbatimAnchor) {
                    for (const list of [state.storySummaries, state.stageSummaries, state.epicSummaries]) {
                        for (const item of Array.isArray(list) ? list : []) {
                            if (!item || !matchesVerbatimAnchorText(item.content || item.text || '', verbatimAnchor)) continue;
                            for (const fl of (Array.isArray(item.sourceMessageIds) ? item.sourceMessageIds : [])) {
                                if (Number.isInteger(Number(fl))) staleFlSet.add(Number(fl));
                            }
                            if (Number.isInteger(Number(item.sourceStart)) && Number.isInteger(Number(item.sourceEnd))) {
                                for (let fl = Number(item.sourceStart); fl <= Number(item.sourceEnd) && fl <= Number(item.sourceStart) + 24; fl += 1) {
                                    staleFlSet.add(fl);
                                }
                            }
                        }
                    }
                    for (const card of Array.isArray(state.facts?.cards) ? state.facts.cards : []) {
                        for (const ms of allCardMilestones(card)) {
                            const msBody = `${effectiveMilestoneText(ms) || ''} ${effectiveMilestoneExcerpt(ms) || ''}`;
                            if (!matchesVerbatimAnchorText(msBody, verbatimAnchor)) continue;
                            if (Number.isInteger(Number(ms.floor))) staleFlSet.add(Number(ms.floor));
                            if (Number.isInteger(Number(ms.sourceFloor))) staleFlSet.add(Number(ms.sourceFloor));
                        }
                    }
                }
                staleSummaryFloors = [...staleFlSet];
                verifiedHits = verifiedHits.filter(h => {
                    if (!h) return false;
                    const isVerbatim = !h.isDerivedStateChain && !h.isSavedSummary && !h.isFactMilestone && !h.isEventProjection
                        && (h.recallTier === 'full' || h.isSceneReadback === true);
                    if (isVerbatim) return true;
                    const hFloors = [
                        ...(Number.isInteger(Number(h.messageId)) ? [Number(h.messageId)] : []),
                        ...(Array.isArray(h.sourceFloors) ? h.sourceFloors.map(Number).filter(Number.isInteger) : []),
                        ...(Array.isArray(h.sourceMessageIds) ? h.sourceMessageIds.map(Number).filter(Number.isInteger) : []),
                    ];
                    if (hFloors.some(fl => staleFlSet.has(fl))) return false;
                    if (verbatimAnchor && matchesVerbatimAnchorText(h.text || '', verbatimAnchor)) return false;
                    return true;
                });
            } else if (!verifiedHits.length && /(?:原话|原句|一字不差|逐字|整句话|全句|那句原话|\b(?:exact\s+words|full\s+quote)\b)/i.test(queryTextForPlan)) {
                const staleFlSet = new Set();
                const qTerms = String(queryTextForPlan || '').replace(/[\s\p{P}\p{S}]+/gu, ' ').split(/\s+/).filter(Boolean);
                const probeBigrams = [];
                for (const seg of qTerms) {
                    const clean = seg.replace(/(?:那天|当时|说的|原话|原句|是什么|怎么说|一字不差|请问)/g, '');
                    for (let i = 0; i <= clean.length - 2; i += 2) {
                        const bg = clean.slice(i, i + 2);
                        if (bg.length === 2 && !probeBigrams.includes(bg)) probeBigrams.push(bg);
                    }
                }
                for (const list of [state.storySummaries, state.stageSummaries, state.epicSummaries]) {
                    for (const item of Array.isArray(list) ? list : []) {
                        if (!item) continue;
                        const content = String(item.content || item.text || '');
                        if (!probeBigrams.some(bg => content.includes(bg))) continue;
                        const itemFloors = summarySourceFloors(item);
                        const st = Number(item.sourceStart), en = Number(item.sourceEnd);
                        if (!itemFloors.length && Number.isInteger(st) && Number.isInteger(en) && st >= 0 && en >= st) {
                            for (let fl = st; fl <= en && fl <= st + 24; fl += 1) itemFloors.push(fl);
                        }
                        if (itemFloors.length && !itemFloors.some(fl => hasDirectQuoteOrSpeech(liveChatForPlan[fl]?.mes || ''))) {
                            for (const fl of itemFloors) staleFlSet.add(fl);
                        }
                    }
                }
                if (staleFlSet.size > 0) {
                    verbatimNotice = '【原话核验】现存历史原文中未包含可核实的直接对话或原句引述，当前无可靠原句，请如实说明无可靠原句，切勿借用旧摘要冒充原话。';
                    staleSummaryFloors = [...staleFlSet];
                }
            }
        }
        if (verifiedHits.length > 0 && queryTextForPlan) {
            const pCheck = detectPremiseAttributionCorrection({
                queryText: queryTextForPlan,
                hits: verifiedHits,
                knownPeople: plan.knownPeopleForVerify || [],
                nonPersonNames: plan.nonPersonNamesForVerify || [],
            });
            if (pCheck.detected && pCheck.notice) {
                premiseCorrectionNotice = pCheck.notice;
            }
        }
        state.vectorMemory.lastVerificationNotices = (verbatimNotice || premiseCorrectionNotice)
            ? {
                verbatimNotice,
                premiseCorrectionNotice,
                verbatimAnchor,
                staleSummaryFloors,
            }
            : null;
        if (verbatimNotice || premiseCorrectionNotice || verifiedHits.length !== result.hits.length) {
            finalRenderedText = composeStructuredLongMemory({
                hits: verifiedHits,
                options: {
                    expressionMode: effectivePlanConfig.memoryExpressionMode,
                    wantsVerbatimQuote: effectivePlanConfig.wantsVerbatimQuote,
                    ambiguityStatus: effectivePlanConfig.ambiguityStatus,
                    verbatimNotice,
                    premiseCorrectionNotice,
                },
            });
        }
        result.hits = verifiedHits;
        result.text = finalRenderedText;
        state.vectorMemory.lastRerankCandidates = result.decisions.map(item => serializeVectorRecallItem(item, {
            recallTier: item.recallTier, previewLimit: 260, textLimit: 520,
        }));
        state.vectorMemory.lastHits = result.hits.map(hit => ({
            ...serializeVectorRecallItem(hit),
            memoryHash: hit.memoryHash || '',
            sourceMessageIds: hit.sourceMessageIds,
            sourceGroup: hit.sourceGroup,
            text: hit.text, preview: hit.preview,
            ...(hit.summaryText ? { summaryText: String(hit.summaryText) } : {}),
            ...(hit.summaryTitle ? { summaryTitle: String(hit.summaryTitle) } : {}),
            ...(typeof hit.summaryFallbackAllowed === 'boolean' ? { summaryFallbackAllowed: hit.summaryFallbackAllowed } : {}),
            ...(Number.isInteger(hit.maxSummaryRecall) && hit.maxSummaryRecall >= 0 ? { maxSummaryRecall: hit.maxSummaryRecall } : {}),
            ...(Array.isArray(hit.sceneFallbackVariants) && hit.sceneFallbackVariants.length ? { sceneFallbackVariants: hit.sceneFallbackVariants } : {}),
            matchedText: getClippedVectorText(hit.matchedText || '', 480),
        }));
        state.vectorMemory.estimatedChars = result.text.length;
        state.vectorMemory.trimmedHitCount = result.decisions.filter(item => item.recallTier === 'dropped').length;
        if (plan.graphFunnelBase) {
            const isGraphItem = item => Number(item?.graphScore || 0) > 0 || item?.graphRelation === true;
            const anchorIdentityOf = hit => (
                hit?.isSceneReadback && Number.isInteger(hit.anchorFloor)
                    ? `floor:${hit.anchorFloor}`
                    : (hit?.sourceGroup || hit?.id)
            );
            const sceneHits = result.hits.filter(hit => hit?.isSceneReadback);
            const sceneReadbackCount = sceneHits.length;
            const sceneExpandedFloorCount = sceneHits.reduce((sum, hit) => sum + Math.max(0, (hit.sourceFloors?.length || 1) - 1), 0);
            const sceneReadbackComplete = sceneHits.some(hit => hit.sceneComplete === true);
            const sceneReadbackFloors = sceneHits.flatMap(hit => Array.isArray(hit.sourceFloors) ? hit.sourceFloors : []);
            const injectedCount = result.hits.filter(isGraphItem).length;
            let pprExclusiveInjectedCount = 0;
            let pprExclusiveRate = 0;
            const apiRerankActive = !!plan.usedApiRerank;
            const pprExclusiveBasis = apiRerankActive ? 'local_pre_rerank' : 'final';
            if (Array.isArray(plan.baselineGroups)) {
                const planOpts = {
                    isCurrent: hit => isRecallMemoryCurrent(hit, state, planScope),
                    events: stageEvents,
                    causalLinks: plan.causalLinks || [],
                    causalPool: plan.causalPool || null,
                    requireEvidence: !!plan.fallback,
                    sceneReadback: sceneReadbackConfig,
                };
                const baselineResult = selectRecallPlan(plan.baselineGroups, { ...defaultVectorMemory, ...state.vectorMemory }, planOpts);
                const baselineInjectedKeys = new Set(baselineResult.hits.map(anchorIdentityOf));
                if (apiRerankActive && Array.isArray(plan.localGroups)) {
                    // Apples-to-apples local-stage PPR ablation (0 extra API rerank calls): compares local PPR plan
                    // against local no-PPR baseline so external /v1/rerank reordering never inflates/distorts PPR attribution.
                    const localPprResult = selectRecallPlan(plan.localGroups, { ...defaultVectorMemory, ...state.vectorMemory }, planOpts);
                    const localPprExclusiveKeys = new Set();
                    for (const hit of localPprResult.hits) {
                        const key = anchorIdentityOf(hit);
                        if (isGraphItem(hit) && !baselineInjectedKeys.has(key)) {
                            localPprExclusiveKeys.add(key);
                            pprExclusiveInjectedCount++;
                        }
                    }
                    pprExclusiveRate = localPprResult.hits.length > 0
                        ? Number((pprExclusiveInjectedCount / localPprResult.hits.length).toFixed(3))
                        : 0;
                    for (const hit of result.hits) {
                        if (localPprExclusiveKeys.has(anchorIdentityOf(hit))) hit.pprExclusive = true;
                    }
                } else {
                    for (const hit of result.hits) {
                        if (isGraphItem(hit) && !baselineInjectedKeys.has(anchorIdentityOf(hit))) {
                            hit.pprExclusive = true;
                            pprExclusiveInjectedCount++;
                        }
                    }
                    pprExclusiveRate = result.hits.length > 0
                        ? Number((pprExclusiveInjectedCount / result.hits.length).toFixed(3))
                        : 0;
                }
            }
            const droppedGraph = result.decisions.filter(item => item.recallTier === 'dropped' && isGraphItem(item));
            const droppedByBudgetCount = droppedGraph.filter(item => item.decisionReason?.startsWith('放不下')).length;
            const droppedByLimitCount = droppedGraph.filter(item => /已满|已达最多召回条数上限/.test(item.decisionReason)).length;
            const droppedOtherCount = droppedGraph.length - droppedByBudgetCount - droppedByLimitCount;
            const hitCount = plan.graphFunnelBase.graphHitCount || 0;
            const groupCount = plan.graphFunnelBase.groupKeptCount || 0;
            // Use group-level denominator for groupInjectionRate & injectionRate so chunk merging is never misread as loss.
            const groupInjectionRate = groupCount > 0 ? Number((injectedCount / groupCount).toFixed(3)) : 0;
            state.vectorMemory.lastGraphFunnel = {
                ...plan.graphFunnelBase,
                injectedCount,
                droppedByBudgetCount,
                droppedByLimitCount,
                droppedOtherCount,
                groupInjectionRate,
                injectionRate: groupInjectionRate,
                recordInjectionRate: hitCount > 0 ? Number((injectedCount / hitCount).toFixed(3)) : 0,
                budgetDropRate: groupCount > 0 ? Number((droppedByBudgetCount / groupCount).toFixed(3)) : 0,
                pprExclusiveInjectedCount,
                pprExclusiveRate,
                pprExclusiveBasis,
                apiRerankActive,
                sceneReadbackCount,
                sceneExpandedFloorCount,
                sceneReadbackComplete,
                sceneReadbackFloors,
            };
        }
        if (plan.hierarchyDiagBase) {
            const isHierarchyItem = item => Number(item?.hierarchyScore || 0) > 0 || item?.hierarchyRelation === true;
            const anchorIdentityOf = hit => (
                hit?.isSceneReadback && Number.isInteger(hit.anchorFloor)
                    ? `floor:${hit.anchorFloor}`
                    : (hit?.sourceGroup || hit?.id)
            );
            const planOpts = {
                isCurrent: hit => isRecallMemoryCurrent(hit, state, planScope),
                events: stageEvents,
                causalLinks: plan.causalLinks || [],
                causalPool: plan.causalPool || null,
                requireEvidence: !!plan.fallback,
                sceneReadback: sceneReadbackConfig,
            };
            const preHierarchyInjectedKeys = new Set();
            if (Array.isArray(plan.preHierarchyGroups)) {
                const preResult = selectRecallPlan(plan.preHierarchyGroups, { ...defaultVectorMemory, ...state.vectorMemory }, planOpts);
                for (const h of preResult.hits) preHierarchyInjectedKeys.add(anchorIdentityOf(h));
            }
            const exclusiveKeys = new Set();
            let plannedInjectedCount = 0;
            let plannedExclusiveInjectedCount = 0;
            const compareHits = (plan.usedApiRerank && Array.isArray(plan.localGroups))
                ? selectRecallPlan(plan.localGroups, { ...defaultVectorMemory, ...state.vectorMemory }, planOpts).hits
                : result.hits;
            for (const h of compareHits) {
                if (!isHierarchyItem(h)) continue;
                const key = anchorIdentityOf(h);
                if (Array.isArray(plan.preHierarchyGroups) && !preHierarchyInjectedKeys.has(key)) {
                    exclusiveKeys.add(key);
                }
            }
            for (let i = 0; i < result.hits.length; i++) {
                const h = result.hits[i];
                if (!isHierarchyItem(h)) continue;
                plannedInjectedCount += 1;
                const isExcl = exclusiveKeys.has(anchorIdentityOf(h));
                h.hierarchyExclusive = isExcl;
                if (state.vectorMemory.lastHits[i]) state.vectorMemory.lastHits[i].hierarchyExclusive = isExcl;
                if (isExcl) plannedExclusiveInjectedCount += 1;
            }
            const droppedHier = result.decisions.filter(item => item.recallTier === 'dropped' && isHierarchyItem(item));
            const droppedByBudgetCount = droppedHier.filter(item => item.decisionReason?.startsWith('放不下')).length;
            const droppedByLimitCount = droppedHier.filter(item => /已满|已达最多召回条数上限/.test(item.decisionReason)).length;
            const totalInjected = result.hits.length;
            state.vectorMemory.lastHierarchyDiagnostics = {
                ...plan.hierarchyDiagBase,
                plannedInjectedCount,
                plannedExclusiveInjectedCount,
                actualInjectedCount: plannedInjectedCount,
                actualExclusiveInjectedCount: plannedExclusiveInjectedCount,
                exclusiveContributionRate: totalInjected > 0 ? Number((plannedExclusiveInjectedCount / totalInjected).toFixed(3)) : 0,
                droppedByBudgetCount,
                droppedByLimitCount,
                droppedOtherCount: Math.max(0, droppedHier.length - droppedByBudgetCount - droppedByLimitCount),
                apiRerankActive: !!plan.usedApiRerank,
            };
        } else if (state.vectorMemory?.hierarchyRecallEnabled !== true) {
            state.vectorMemory.lastHierarchyDiagnostics = null;
        }
        if (plan.temporalDiagBase) {
            state.vectorMemory.lastTemporalDiagnostics = {
                ...plan.temporalDiagBase,
                injectedTaggedCount: result.hits.filter(h => Boolean(h?.temporalTag)).length,
                injectedRoles: result.hits.filter(h => Boolean(h?.temporalRole)).map(h => ({
                    floor: Number.isInteger(Number(h.messageId)) ? Number(h.messageId) : null,
                    role: h.temporalRole,
                    tag: h.temporalTag || '',
                })),
            };
        } else if (state.vectorMemory?.temporalResolutionEnabled !== true) {
            state.vectorMemory.lastTemporalDiagnostics = null;
        state.vectorMemory.lastRecallTrace = null;
        }
        if (plan.adaptiveDiagBase) {
            const hitsList = result.hits || [];
            const channelContributions = {
                bm25: hitsList.filter(h => Number(h?.lexicalScore || 0) > 0 || h?.lexicalEvidence === true).length,
                vector: hitsList.filter(h => h?.vectorEvidence === true).length,
                ppr: hitsList.filter(h => Number(h?.graphScore || 0) > 0 || h?.graphRelation === true).length,
                hierarchy: hitsList.filter(h => Number(h?.hierarchyScore || 0) > 0 || h?.hierarchyRelation === true).length,
                temporal: hitsList.filter(h => Boolean(h?.temporalRole || h?.temporalTag)).length,
                stateChain: hitsList.filter(h => h?.isDerivedStateChain === true).length,
                sceneReadback: hitsList.filter(h => h?.isSceneReadback === true).length,
            };
            state.vectorMemory.lastAdaptiveDiagnostics = {
                ...plan.adaptiveDiagBase,
                channelContributions,
                selectedCount: hitsList.length,
                actualInjectedCount: hitsList.length,
                actualInjectedChars: result.text.length,
                selectedSummary: hitsList.slice(0, 8).map(h => ({
                    floor: Number.isInteger(Number(h.messageId)) ? Number(h.messageId) : null,
                    tier: h.isDerivedStateChain ? 'state_chain' : (h.isSceneReadback ? 'scene' : (h.recallTier || 'summary')),
                    title: h.title || '',
                    score: Number(h.rerankScore ?? h.score ?? 0),
                    reason: h.decisionReason || '',
                })),
                droppedCandidates: (result.decisions || [])
                    .filter(d => d.recallTier === 'dropped')
                    .slice(0, 10)
                    .map(d => ({
                        floor: Number.isInteger(Number(d.messageId)) ? Number(d.messageId) : null,
                        title: d.title || '',
                        score: Number(d.rerankScore ?? d.score ?? 0),
                        reason: d.decisionReason || '',
                    })),
            };
        } else if (state.vectorMemory?.adaptiveSchedulingEnabled !== true) {
            state.vectorMemory.lastAdaptiveDiagnostics = null;
        }
        const traceHits = result.hits || [];
        const traceDropped = (result.decisions || []).filter(d => d.recallTier === 'dropped');
        const droppedByBudget = traceDropped.filter(d => String(d.decisionReason || '').startsWith('放不下') || /已满|上限/.test(String(d.decisionReason || '')));
        const droppedOther = traceDropped.filter(d => !droppedByBudget.includes(d));
        state.vectorMemory.lastRecallTrace = {
            requestId: plan.traceMeta?.requestId || `recall-${Date.now().toString(36)}`,
            observationLayer: plan.traceMeta?.observationLayer || 'plugin_injection_payload',
            userFloorPolicy: plan.traceMeta?.userFloorPolicy || {
                includeUser: state.vectorMemory?.includeUser === true,
                skippedUserFloorsCount: 0,
                note: '',
            },
            sourcePresence: plan.traceMeta?.sourcePresence || { totalIndexed: 0, factCardsCount: 0, summariesCount: 0 },
            successorLinks: Array.isArray(plan.temporalDiagBase?.successorLinks) ? plan.temporalDiagBase.successorLinks.slice(0, 12) : [],
            selected: traceHits.slice(0, 10).map(h => ({
                floor: Number.isInteger(Number(h.messageId)) ? Number(h.messageId) : null,
                sourceFloors: Array.isArray(h.sourceFloors) ? [...h.sourceFloors] : [],
                tier: h.isDerivedStateChain ? 'state_chain' : (h.isSceneReadback ? 'scene' : (h.recallTier || 'summary')),
                role: h.temporalRole || '',
                tag: h.temporalTag || '',
                chars: String(h.text || '').length,
                reason: h.decisionReason || '',
            })),
            filteredBy: Array.isArray(plan.traceMeta?.filteredBy) ? plan.traceMeta.filteredBy.slice(0, 16) : [],
            perspectiveAudit: {
                mode: plan.temporalGuard?.perspective?.mode || 'omniscient',
                isolationMode: plan.temporalGuard?.perspective?.mode === 'public_only'
                    ? 'hard_plugin_public_only'
                    : (plan.temporalGuard?.perspective?.mode === 'group_intersection'
                        ? 'hard_plugin_group_intersection'
                        : (plan.temporalGuard?.perspective?.mode === 'character'
                            ? 'hard_plugin_single_pov'
                            : 'soft_omniscient_annotated')),
                forbiddenFloors: plan.temporalGuard?.forbiddenFloors ? [...plan.temporalGuard.forbiddenFloors].sort((a, b) => a - b) : [],
                hostLeakRisks: HOST_LEAK_RISK_CHANNELS,
            },
            droppedByBudget: droppedByBudget.slice(0, 10).map(d => ({
                floor: Number.isInteger(Number(d.messageId)) ? Number(d.messageId) : null,
                title: d.title || '',
                score: Number(d.rerankScore ?? d.score ?? 0),
                reason: d.decisionReason || '',
            })),
            droppedOther: droppedOther.slice(0, 10).map(d => ({
                floor: Number.isInteger(Number(d.messageId)) ? Number(d.messageId) : null,
                title: d.title || '',
                score: Number(d.rerankScore ?? d.score ?? 0),
                reason: d.decisionReason || '',
            })),
            finalPayloadChars: result.text.length,
            ...(plan.includePlaintextTrace ? { finalPayloadPreview: result.text.slice(0, 2400) } : {}),
        };
        plan.outputKey = recallOutputKey(state.vectorMemory.lastHits);
        return result.text;
    }

    // Whether recall can stand in this round for the chapters it replaces. Finding nothing similar, gating a pure filler
    // line, or everything still being in view is recall working; anything else that stopped it is not.
    function isRecallReady(state = ensureState()) {
        const vector = state.vectorMemory;
        if (!vector?.enabled || !vector.records?.length || vector.dirty) return false;
        const reason = String(vector.lastRecallSkippedReason || '');
        return !reason || /没有找到够像|还在可见最近|无需翻找旧记忆|不含可检索词句|无需额外历史召回|无需翻找远期历史|前提核验拦截|本轮无需注入额外远期历史|按原话继续向量召回|按原话检索/.test(reason);
    }

    function renderVectorMemorySection(state = ensureState()) {
        removeRpVectorCache(state.vectorMemory);
        if (!state.vectorMemory?.enabled) return '';
        const hits = state.vectorMemory.lastHits || [];
        let plan = recallPlans.get(state);
        // Explicit clearing, chat cleanup or imported state must not resurrect a cached plan.
        if (plan && plan.outputKey !== recallOutputKey(hits)) { recallPlans.delete(state); plan = null; }
        const hasVerifyNotice = Boolean(state.vectorMemory?.lastVerificationNotices?.verbatimNotice);
        if (!hits.length && !plan && !hasVerifyNotice) return '';
        if (!plan?.fallback && !state.vectorMemory.records?.length) { clearVectorRecall('', state); return ''; }
        try {
            if (auditStaleEvidence?.(state)?.mutated) saveState();
        } catch {}
        const activeExclude = plan?.allowedExcludeMessageId ?? getExcludeMessageId?.() ?? null;
        const renderScope = createValidityScope(state, {
            excludeMessageId: activeExclude,
            respectActiveExclude: false,
        });
        const activePovKey = perspectiveCacheKey(resolveExplicitPerspective(state));
        if (plan && (
            (plan.historyAnchor && plan.historyAnchor !== renderScope.historyAnchor)
            || (plan.chatIdentity && renderScope.chatIdentity && plan.chatIdentity !== renderScope.chatIdentity)
            || (plan.cleaningKey && plan.cleaningKey !== renderScope.cleaningKey)
            || (plan.perspectiveKey && plan.perspectiveKey !== activePovKey)
            || hits.some(h => h?.isSceneReadback && !renderScope.validateRecallRecord(h, { allowRecent: false }).valid)
        )) {
            clearVectorRecall('召回来源已变化，请刷新后重新召回。', state, { preserveDisplay: true });
            return '';
        }
        const signature = activeExclude != null
            ? getVectorSourceSignature(state, { excludeMessageId: activeExclude, validityScope: renderScope })
            : getVectorSourceSignature(state, { validityScope: renderScope });
        if ((plan?.signature || state.vectorMemory.lastIndexedSignature) !== signature) {
            clearVectorRecall('召回来源已变化，请刷新后重新召回。', state, { preserveDisplay: true });
            return '';
        }
        if (!plan) {
            if (!hits.length && hasVerifyNotice) {
                return composeStructuredLongMemory({
                    hits: [],
                    options: {
                        expressionMode: state.vectorMemory?.memoryExpressionMode === 'legacy' ? 'legacy' : 'structured',
                        verbatimNotice: String(state.vectorMemory?.lastVerificationNotices?.verbatimNotice || ''),
                    },
                });
            }
            // Rebuild the saved selection against verified current sources, not
            // a previously truncated preview. No new candidates are retrieved.
            const byId = new Map(state.vectorMemory.records.map(record => [record.id, record]));
            const byFloor = new Map();
            for (const record of state.vectorMemory.records) {
                if (!record.isSavedSummary && !record.isFactMilestone && record.kind !== 'summary' && !byFloor.has(Number(record.messageId))) {
                    byFloor.set(Number(record.messageId), record);
                }
            }
            // A chapter brought by a floor comes again from that floor; it did not match on its own.
            // Persisted scene read-back hits map back to their verified live anchor record so they re-derive
            // cleanly from live cleaned floors when sceneReadbackEnabled is on, or invalidate if any floor changed.
            const candidates = [];
            let restoredAnchorFloor = null;
            let restoredExplicitBounds = null;
            for (const hit of hits) {
                if (hit.recallTier === 'event') continue;
                if (hit.isSceneReadback && Array.isArray(hit.sourceFloors) && hit.sourceFloors.length) {
                    if (!state.vectorMemory?.sceneReadbackEnabled) continue;
                    if (!renderScope.validateRecallRecord(hit, { allowRecent: false }).valid) continue;
                    const anchorRec = byFloor.get(Number(hit.anchorFloor));
                    if (!anchorRec) continue;
                    restoredAnchorFloor = Number(hit.anchorFloor);
                    restoredExplicitBounds = hit.sceneComplete === true && hit.sceneReadback?.selectionReason === 'fixed_anchor_explicit_bounds'
                        ? { start: Math.min(...hit.sourceFloors), end: Math.max(...hit.sourceFloors) }
                        : null;
                    candidates.push({
                        ...anchorRec,
                        score: hit.score,
                        rerankScore: hit.rerankScore ?? hit.score,
                        similarity: hit.similarity,
                        lexicalEvidence: hit.lexicalEvidence === true,
                        vectorEvidence: hit.vectorEvidence === true,
                        graphScore: hit.graphScore || 0,
                        graphRelation: hit.graphRelation === true,
                        ...(hit.hierarchyRelation === true ? { hierarchyRelation: true } : {}),
                        ...(hit.hierarchyGrounded === true ? { hierarchyGrounded: true } : {}),
                        ...(Number(hit.hierarchyScore || 0) > 0 ? {
                            hierarchyScore: hit.hierarchyScore,
                            hierarchyPathText: hit.hierarchyPathText || '',
                            hierarchyReason: hit.hierarchyReason || '',
                            ...(hit.hierarchyExclusive === true ? { hierarchyExclusive: true } : {}),
                        } : {}),
                        ...(hit.temporalRole || hit.temporalTag || hit.temporalNote ? {
                            ...(hit.temporalRole ? { temporalRole: String(hit.temporalRole) } : {}),
                            ...(hit.temporalTag ? { temporalTag: String(hit.temporalTag) } : {}),
                            ...(hit.temporalNote ? { temporalNote: String(hit.temporalNote) } : {}),
                        } : {}),
                    });
                    continue;
                }
                if (!byId.has(hit.id)) continue;
                const cand = {
                    ...byId.get(hit.id),
                    ...hit,
                    kind: byId.get(hit.id).kind,
                    text: byId.get(hit.id).text,
                    summary: byId.get(hit.id).summary,
                };
                if (renderScope.validateRecallRecord(cand, { allowRecent: false }).valid) {
                    candidates.push(cand);
                }
            }
            const bodies = getVectorSourceSnapshot(state, activeExclude != null ? { excludeMessageId: activeExclude } : {}).bodies;
            const savedFloorSummaries = getSavedFloorSummaryMap(state, { excludeMessageId: activeExclude, validityScope: renderScope });
            let restoredGroups = groupRecallCandidates(candidates, state.vectorMemory.records, bodies, Math.max(1, candidates.length), state.vectorMemory, state.vectorMemory.lastQueries || [], { savedFloorSummaries });
            let restoredTemporalGuard = null;
            const restoredPov = resolveExplicitPerspective(state);
            if (restoredPov) {
                const rawFacts = getFactsState ? getFactsState(state) : state.facts;
                const { knownPeople: guardKnownPeople, povAliases: guardPovAliases } = resolvePerspectivePeople(renderScope.buildScopedFactsState(rawFacts), restoredPov);
                const forbiddenFloors = new Set();
                restoredGroups = restoredGroups.filter(g => {
                    const perm = isAllowedForPerspective(
                        { text: g.bodyText || g.summaryText || g.matchedText || g.text || '', speaker: g.speaker || '' },
                        restoredPov,
                        { knownPeople: guardKnownPeople, povAliases: guardPovAliases },
                    );
                    if (!perm.allowed) {
                        const fl = Number(g.messageId);
                        if (Number.isInteger(fl) && !g.isSavedSummary && !g.isFactMilestone) forbiddenFloors.add(fl);
                        return false;
                    }
                    return true;
                });
                restoredTemporalGuard = {
                    perspective: restoredPov,
                    forbiddenFloors,
                    suppressedFloors: new Set(),
                    knownPeople: guardKnownPeople,
                    povAliases: guardPovAliases,
                    isFloorAllowed: (flId, meta) => {
                        if (forbiddenFloors.has(flId)) return false;
                        const perm = isAllowedForPerspective({ text: meta?.text || '', speaker: meta?.speaker || '' }, restoredPov, { knownPeople: guardKnownPeople, povAliases: guardPovAliases });
                        if (!perm.allowed) { forbiddenFloors.add(flId); return false; }
                        return true;
                    },
                    transformFloorText: (flId, rawText, meta) => {
                        const red = redactTextForPerspective(rawText, restoredPov, { knownPeople: guardKnownPeople, speaker: meta?.speaker || '', povAliases: guardPovAliases });
                        if (!red.allowed) { forbiddenFloors.add(flId); return ''; }
                        return red.text;
                    },
                };
            }
            plan = {
                signature,
                allowedExcludeMessageId: activeExclude,
                historyAnchor: renderScope.historyAnchor,
                chatIdentity: renderScope.chatIdentity,
                cleaningKey: renderScope.cleaningKey,
                perspectiveKey: perspectiveCacheKey(restoredPov),
                validityScope: renderScope,
                ...(restoredTemporalGuard ? { temporalGuard: restoredTemporalGuard } : {}),
                sceneQueryText: state.vectorMemory.lastRecallQuery || state.vectorMemory.lastQuery || '',
                sceneHasTopic: true,
                ...(restoredAnchorFloor !== null ? { sceneFixedAnchorFloor: restoredAnchorFloor, sceneExplicitBounds: restoredExplicitBounds } : {}),
                groups: restoredGroups,
            };
            recallPlans.set(state, plan);
        } else {
            plan.validityScope = renderScope;
        }
        return applyRecallPlan(state, plan);
    }

    return {
        formatRecallHits,
        whenRecordsReady,
        scheduleSidecarSave,
        flushSidecarSave,
        cancelVectorRecall,
        invalidateRecallCache,
        cancelVectorTimers,
        pruneVectorRuntimeCache,
        splitTextIntoChunks,
        getVectorSummaryTags,
        extractVectorSummaryText,
        getVectorBodyText,
        getVectorSourceMessages,
        getVectorCleanedMessageText,
        getRecentConversationQuery,
        getVectorQueryText,
        getVectorRewriteIntentText,
        callVectorQueryRewriteModel,
        prepareVectorQueries,
        getAssistantMessageCount,
        getVisibleConversationMessageCount,
        getRecentVisibleConversationMessageIds,
        getVectorRecallSourceRecords,
        shouldSkipVectorRecallForRecentWindow,
        makeVectorRecordSummary,
        computeVectorRerankScore,
        clearVectorRecall,
        serializeVectorRecallItem,
        getVectorSourceSignature,
        getInjectedSummaryHashesForVector,
        getVectorSavedSummarySources,
        markVectorIndexDirty,
        scheduleVectorAutoIndex,
        getEmbeddingForText,
        collectEmbeddableFactCards,
        getCardEmbeddingSignature,
        getCardEmbeddingCacheStats,
        getCachedFactCardEmbeddingsSync,
        loadCachedFactCardEmbeddings,
        warmFactCardEmbeddings,
        scheduleFactCardEmbeddingWarm,
        cancelFactCardEmbeddingWarm,
        waitFactCardEmbeddingWarm,
        fetchCustomRerank,
        buildVectorMemoryIndex,
        pauseVectorIndex,
        isVectorIndexing: () => !!indexRun && !indexRun.finished && indexRun.state === ensureState(),
        getVectorIndexProgress: () => (indexRun && !indexRun.finished && indexRun.state === ensureState() ? indexRun.progress : null) || null,
        markHierarchyFloorsDirty,
        getHierarchyStats,
        rebuildHierarchyIndex,
        scheduleHierarchyWarmup,
        cancelHierarchyWarmup,
        clearHierarchyRuntimeCache,
        retrieveVectorMemoryHits,
        previewVectorSearch,
        renderVectorMemorySection,
        isRecallReady,
        updatePendingDedupeHits: (st = ensureState(), hits = []) => turnDedupeStore.updatePendingHits(st, hits),
        commitPendingDedupeTurn: (st = ensureState()) => {
            const liveChat = getContext().chat || getFallbackChat?.() || [];
            const dOk = turnDedupeStore.commitPendingTurn(st, { liveChat });
            const sOk = sceneContinuityStore.commitPendingTurn(st, { liveChat });
            return Boolean(dOk || sOk);
        },
        discardPendingDedupeTurn: (st = ensureState()) => {
            turnDedupeStore.discardPendingTurn(st);
            sceneContinuityStore.discardPendingTurn(st);
        },
        rollbackPendingOrLastTurnForRetry: (st = ensureState(), opts = {}) => {
            const dRolled = turnDedupeStore.rollbackTurnForRetry(st, opts);
            const sRolled = sceneContinuityStore.rollbackTurnForRetry(st, opts);
            return Boolean(dRolled || sRolled);
        },
        cancelOverlayWarmup,
        scheduleOverlayWarmup: (st = ensureState(), { timeBudgetMs = 12 } = {}) => {
            cancelOverlayWarmup();
            if (!st || st.vectorMemory?.summaryVeinsEnabled !== true || st.vectorMemory?.chunkedColdBuildEnabled === false) return null;
            if (st.summaryOverlay?.linksSyncedRevision != null && Number.isFinite(Number(st.summaryOverlay.linksSyncedRevision))) return null;
            if (((st.storySummaries?.length || 0) + (st.blocks?.length || 0)) < 64) return null;
            const controller = new AbortController();
            overlayWarmController = controller;
            const targetChatId = getChatIdentity?.() || '';
            return Promise.resolve().then(async () => {
                if (controller.signal.aborted || ensureState() !== st || (getChatIdentity?.() || '') !== targetChatId) return null;
                return await syncPlotVeinLinksAsync(st, {
                    chat: getContext().chat || getFallbackChat?.() || [],
                    chatId: targetChatId,
                    getSwipeKey: msg => (typeof getMessageVariantKey === 'function' ? getMessageVariantKey(msg) : ''),
                    signal: controller.signal,
                    isCurrent: () => !controller.signal.aborted && ensureState() === st && (getChatIdentity?.() || '') === targetChatId,
                    timeBudgetMs,
                    yieldToUi,
                });
            }).catch(() => null).finally(() => {
                if (overlayWarmController === controller) overlayWarmController = null;
            });
        },
    };
}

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
import { isRpVectorRecord, removeRpVectorCache } from '../vector/source-policy.js';
import { POST_REPLY_TAGS, stripPostReplyTags } from '../shared/text.js';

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
    let recallRevision = 0, recallController = null;
    const runtimeFields = new Set(vectorRuntimeFieldNames);
    const recallConfigKey = state => JSON.stringify(Object.fromEntries(Object.entries(state.vectorMemory || {})
        .filter(([key]) => !runtimeFields.has(key))));
    function cancelVectorRecall() {
        recallRevision++;
        recallController?.abort();
        recallController = null;
    }
    const recallOutputKey = hits => JSON.stringify(hits.map(hit => [hit.id, hit.memoryHash, hit.recallTier, hit.text]));
    let indexRun = null;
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
    function collectEmbeddableFactCards(state, cards = null, maxCards = 80) {
        const factsState = getFactsState ? getFactsState(state) : state?.facts;
        const rawCards = Array.isArray(cards) ? cards : (Array.isArray(factsState?.cards) ? factsState.cards : []);
        const openConflictCardIds = new Set(
            (Array.isArray(factsState?.conflicts) ? factsState.conflicts : [])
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
        if (generationType !== 'swipe' && generationType !== 'regenerate') return null;
        const context = getContext();
        const sourceChat = context.chat || getFallbackChat?.() || [];
        let tailId = -1;
        for (let i = sourceChat.length - 1; i >= 0; i--) {
            if (sourceChat[i]?.mes && !sourceChat[i].is_system) {
                tailId = i;
                break;
            }
        }
        if (tailId < 0) return null;
        const tailMsg = sourceChat[tailId];
        if (!tailMsg || tailMsg.is_user) return null;
        if (Array.isArray(coreChat) && coreChat.length) {
            const lastCore = coreChat[coreChat.length - 1];
            const tailIncluded = !!lastCore
                && !lastCore.is_user
                && String(lastCore.mes || '') === String(tailMsg.mes || '')
                && (lastCore.send_date === tailMsg.send_date || lastCore.name === tailMsg.name);
            return tailIncluded ? null : tailId;
        }
        return generationType === 'swipe' ? tailId : null;
    }

    function getVectorSourceMessages(state = ensureState(), options = {}) {
        const excludeMessageId = Number.isInteger(options?.excludeMessageId) ? options.excludeMessageId : null;
        const context = getContext();
        const sourceChat = context.chat || getFallbackChat?.() || [];
        const maxIndexedMessages = Math.max(0, Number(state.vectorMemory.maxIndexedMessages ?? defaultVectorMemory.maxIndexedMessages));
        const rules = JSON.stringify([state.scanRules?.includeTags, state.scanRules?.excludeTags, state.vectorMemory.excludeTags, state.vectorMemory.summaryTags]);
        if (cachedSourceState !== state || cachedSourceRules !== rules) {
            cachedSourceState = state;
            cachedSourceRules = rules;
            sourceTextCache = [];
        }
        sourceTextCache.length = sourceChat.length;
        const items = sourceChat
            .map((message, messageId) => {
                const raw = message?.mes || '';
                const variantKey = getMessageVariantKey(message);
                let cached = sourceTextCache[messageId];
                if (!cached || cached.raw !== raw || cached.variantKey !== variantKey) {
                    const cleanedText = getVectorBodyText(raw, state);
                    const summaryText = extractVectorSummaryText(raw, state);
                    const fullTrim = String(cleanedText || '').trim();
                    const sumTrim = String(summaryText || '').trim();
                    cached = {
                        raw,
                        variantKey,
                        cleanedText,
                        summaryText,
                        cleanedHash: getHash(cleanedText || ''),
                        summaryHash: getHash(summaryText || ''),
                        msgRecordId: fullTrim ? `vec-${getHash(`${messageId}|${variantKey}|message|${fullTrim}`)}` : '',
                        sumRecordId: sumTrim ? `vec-${getHash(`${messageId}|${variantKey}|summary|${sumTrim}`)}` : '',
                    };
                    sourceTextCache[messageId] = cached;
                }
                return {
                    message,
                    messageId,
                    variantKey: cached.variantKey,
                    cleanedText: cached.cleanedText,
                    summaryText: cached.summaryText,
                    cleanedHash: cached.cleanedHash,
                    summaryHash: cached.summaryHash,
                    msgRecordId: cached.msgRecordId,
                    sumRecordId: cached.sumRecordId,
                };
            })
            .filter(({ messageId }) => excludeMessageId === null || messageId !== excludeMessageId)
            .filter(({ message }) => message?.mes && (state.vectorMemory.includeHidden !== false || !message.is_system))
            .filter(({ message }) => state.vectorMemory.includeUser === true || !message.is_user);
        return maxIndexedMessages > 0 ? items.slice(-maxIndexedMessages) : items;
    }
    
    function getVectorCleanedMessageText(messageId, state = ensureState()) {
        const match = getVectorSourceMessages(state).find(item => Number(item.messageId) === Number(messageId));
        return String(match?.cleanedText || '').trim();
    }
    
    function getRecentConversationQuery(maxMessages = 8, options = {}) {
        const state = ensureState();
        const excludeMessageId = Number.isInteger(options?.excludeMessageId) ? options.excludeMessageId : null;
        const context = getContext();
        const sourceChat = context.chat || getFallbackChat?.() || [];
        return sourceChat
            .map((message, messageId) => ({ message, messageId }))
            .filter(({ messageId }) => excludeMessageId === null || messageId !== excludeMessageId)
            .filter(({ message }) => message?.mes && !message.is_system)
            .slice(-Math.max(1, Number(maxMessages || 8)))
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
        const context = getContext();
        const sourceChat = context.chat || getFallbackChat?.() || [];
        return sourceChat
            .map((message, messageId) => ({ message, messageId }))
            .filter(({ messageId }) => excludeMessageId === null || messageId !== excludeMessageId)
            .filter(({ message }) => message?.mes && !message.is_system)
            .slice(-Math.max(1, Number(maxMessages || 8)))
            .map(({ message }) => ({ isUser: !!message.is_user, text: getVectorBodyText(message.mes, state) }));
    }

    function getRecentRewriteQuery(maxMessages = 5, options = {}) {
        const state = ensureState();
        const excludeMessageId = Number.isInteger(options?.excludeMessageId) ? options.excludeMessageId : null;
        const context = getContext();
        const sourceChat = context.chat || getFallbackChat?.() || [];
        const list = sourceChat
            .map((message, messageId) => ({ message, messageId }))
            .filter(({ messageId }) => excludeMessageId === null || messageId !== excludeMessageId)
            .filter(({ message }) => message?.mes && !message.is_system)
            .slice(-Math.max(1, Number(maxMessages || 5)));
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
        return sourceChat.filter(message => message?.mes && !message.is_user && !message.is_system).length;
    }
    
    function getVisibleConversationMessageCount() {
        const context = getContext();
        const sourceChat = context.chat || getFallbackChat?.() || [];
        return sourceChat.filter(message => message?.mes && !message.is_system).length;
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
        return new Set(sourceChat
            .map((message, messageId) => ({ message, messageId }))
            .filter(({ messageId }) => excludeMessageId === null || messageId !== excludeMessageId)
            .filter(({ message }) => message?.mes && !message.is_system)
            .slice(-max)
            .map(({ messageId }) => Number(messageId))
            .filter(messageId => !skipped.has(messageId)));
    }
    
    function getVectorRecallSourceRecords(state = ensureState(), records = state.vectorMemory.records || [], options = {}) {
        removeRpVectorCache(state.vectorMemory);
        const excludeMessageId = Number.isInteger(options?.excludeMessageId) ? options.excludeMessageId : null;
        const baseRecords = excludeMessageId === null
            ? records
            : records.filter(record => record.isSavedSummary || record.isFactMilestone || Number(record.messageId) !== excludeMessageId);
        const contextWindowMessages = Math.max(0, Number(state.vectorMemory.contextWindowMessages ?? defaultVectorMemory.contextWindowMessages));
        if (state.vectorMemory.skipIfAllInContext === false || contextWindowMessages <= 0) {
            return baseRecords;
        }
        const recentVisibleIds = getRecentVisibleConversationMessageIds(contextWindowMessages, options);
        if (!recentVisibleIds.size) {
            return baseRecords;
        }
        return baseRecords.filter(record => {
            // Historical milestones without a concrete floor anchor (messageId < 0) or from retired cards,
            // plus externally imported / carried-over summaries (which aren't part of live visible prose),
            // are independent long-term records and must not be dropped by the raw recent-floor window.
            if (record.externalImport || record.carriedOver) return true;
            if (record.isFactMilestone && (Number(record.messageId) < 0 || record.cardRetired)) return true;
            return !recentVisibleIds.has(Number(record.messageId));
        });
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
        return !getVectorRecallSourceRecords(state, records, options).length;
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
                preview: hit.preview || toPlainPreview(hit.text || '', 200),
                text: hit.text || '',
                ...recallDisplayDetails(hit),
                matchedTerms: Array.isArray(hit.matchedTerms) ? hit.matchedTerms.slice(0, 8) : [],
                matchedKeywords: Array.isArray(hit.matchedKeywords) ? hit.matchedKeywords.slice(0, 8) : [],
                decisionReason: hit.decisionReason || '',
                recallTier: hit.recallTier || '',
                ...(hit.budgetFallbackFromFull ? { budgetFallbackFromFull: true } : {}),
                ...(hit.isFactMilestone ? { isFactMilestone: true, immutable: !!hit.immutable } : {}),
            })),
            query: String(state.vectorMemory?.lastRecallQuery || ''),
            rewriteIntent: String(state.vectorMemory?.lastRewriteIntent || ''),
            diagnostics: extra.diagnostics || null,
            graphFunnel: state.vectorMemory?.lastGraphFunnel ? { ...state.vectorMemory.lastGraphFunnel } : null,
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
            ...(item.isFactMilestone ? { isFactMilestone: true, cardId: item.cardId || '', milestoneId: item.milestoneId || '', ...(item.milestoneBodyHash ? { milestoneBodyHash: item.milestoneBodyHash } : {}), ...(item.immutable ? { immutable: true } : {}) } : {}),
            summaryType: item.summaryType || '',
            guaranteed: item.guaranteed || '',
            factsHint: !!item.factsHint,
            causalHit: !!item.causalHit,
            ...(item.causalExpansion ? { causalExpansion: true } : {}),
            graphRelation: item.graphRelation === true,
            lexicalEvidence: item.lexicalEvidence === true,
            vectorEvidence: item.vectorEvidence === true,
            ...(item.weakHintOnly ? { weakHintOnly: true } : {}),
            ...(item.summaryText ? { summaryText: options.summaryTextLimit ? getClippedVectorText(item.summaryText, Number(options.summaryTextLimit)) : String(item.summaryText) } : {}),
            ...(item.summaryTitle ? { summaryTitle: String(item.summaryTitle) } : {}),
            ...(typeof item.summaryFallbackAllowed === 'boolean' ? { summaryFallbackAllowed: item.summaryFallbackAllowed } : {}),
            ...(Number.isInteger(item.maxSummaryRecall) && item.maxSummaryRecall >= 0 ? { maxSummaryRecall: item.maxSummaryRecall } : {}),
            ...(item.budgetFallbackFromFull ? { budgetFallbackFromFull: true } : {}),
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
    
    function getVectorFactMilestoneSources(state = ensureState()) {
        const factsState = getFactsState ? getFactsState(state) : state?.facts;
        if (!factsState || factsState?.settings?.enabled === false) return [];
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
            // only notes, deleted cards, and evidence-stale milestones are excluded.
            if (!card || card.kind === 'note' || !card.name) continue;
            const list = allCardMilestones(card);
            for (const ms of list) {
                if (!ms?.id || ms.stale) continue;
                const rawBody = effectiveMilestoneText(ms);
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

    function getVectorSourceSignature(state = ensureState(), options = {}) {
        const milestoneParts = getVectorFactMilestoneSources(state)
            .map(item => `ms:${item.cardId}:${item.milestoneId}:${item.messageId}:${item.sourceFloor ?? ''}:${item.storyTime || ''}:${item.cardRetired ? 1 : 0}:${item.immutable ? 1 : 0}:${item.verified ? 1 : 0}:${item.fromStale ? 1 : 0}:${item.confidence || ''}:${item.excerptSource || ''}:${item.milestoneBodyHash}:${getHash(item.text || '')}`);
        return [
            getEmbeddingSpaceKey(state),
            JSON.stringify(['index-v5', state.vectorMemory.summaryMaxChars ?? defaultVectorMemory.summaryMaxChars]),
            ...getVectorSourceMessages(state, options)
                .map(({ messageId, variantKey, cleanedHash, summaryHash }) => `${messageId}:${variantKey}:${cleanedHash}:${summaryHash}`),
            ...getVectorSavedSummarySources(state)
                .map(source => `saved:${source.type}:${source.hash}:${source.sourceMessageIds.join(',')}:${source.sourceStart}-${source.sourceEnd}:${getHash(source.text || '')}`),
            ...milestoneParts,
        ].join('|');
    }
    
    function getInjectedSummaryHashesForVector(state = ensureState()) {
        if (typeof getInjectionSummaryPlan === 'function') {
            const plan = getInjectionSummaryPlan(state, { forVectorIndex: true });
            if (plan) return plan.enabled ? new Set(plan.keptSummaryHashes) : new Set();
        }
        const coveredStoryHashes = activeStoryCoverage(state);
        const coveredStageHashes = getActiveCoveredStageHashes(state);
        // What may go on demand or be omitted by memoryBudgetChars has to be in the index so it stays recallable.
        const stageBlocks = (getStageMemoryBlocks ? getStageMemoryBlocks(state) : state.stageSummaries || []).filter(summary => !coveredStageHashes.has(summary.hash));
        const stagePlan = planStageInjection(state, stageBlocks);
        const epicBlocks = getActiveEpicMemoryBlocks(state) || [];
        const graph = resolveSummaryGraph(state);
        const storyBlocks = (state.storySummaries || [])
            .filter(summary => (state.memoryStrategy === memoryStrategies.GENERIC || summary?.carriedOver || summary?.metadata?.carriedOver || summary?.externalImport || summary?.metadata?.externalImport)
                && summary.hash && isMemoryCurrent(state, summary, graph) && !coveredStoryHashes.has(summary.hash));
        const activeStageBlocks = stagePlan.always.filter(summary => summary.hash && isMemoryCurrent(state, summary, graph));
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
            return new Set(planned.plan.keptSummaryHashes);
        }
        if (state.injection?.enabled === false) return new Set();
        return new Set([
            ...storyBlocks.map(summary => summary.hash),
            ...activeStageBlocks.map(summary => summary.hash),
            ...epicBlocks.map(summary => summary.hash).filter(Boolean),
        ]);
    }
    
    function getVectorSavedSummarySources(state = ensureState()) {
        const summaryMax = Math.max(120, Number(state.vectorMemory.summaryMaxChars || defaultVectorMemory.summaryMaxChars));
        const sources = [];
        const injectedSummaryHashes = getInjectedSummaryHashesForVector(state);
        const summaryGraph = resolveSummaryGraph(state);
        const addSummary = (summary, type) => {
            if (!isMemoryCurrent(state, summary, summaryGraph)) return;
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

    function getSavedFloorSummaryMap(state = ensureState()) {
        const map = new Map();
        const context = getContext();
        const sourceChat = context.chat || getFallbackChat?.() || [];
        for (const source of getVectorSavedSummarySources(state)) {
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
        const factsState = getFactsState ? getFactsState(state) : state.facts;
        const factsSig = factsState?.settings?.enabled === false
            ? 'facts:off'
            : `facts:${Number(factsState?.revision ?? 0)}:${(factsState?.cards || []).map(c => `${c?.id || ''}:${c?.updatedAt || ''}:${c?.status || ''}`).join(',')}`;
        const skipped = [...(getSkippedFloorIds?.(state) || [])].sort((a, b) => a - b).join(',');
        const visibleCount = Math.max(8, Number(state.vectorMemory.contextWindowMessages ?? defaultVectorMemory.contextWindowMessages) + 3);
        const recentQuery = getRecentConversationQuery(visibleCount, { excludeMessageId });
        const prefixSignature = getVectorSourceSignature(state, { excludeMessageId });
        return {
            prefixSignature,
            inputKey: getHash(JSON.stringify([
                recallConfigKey(state),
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
        return JSON.stringify(['embedding-native-v1', effectiveProvider, '', config.customApi?.model || '', config.embeddingDimensions || defaultVectorMemory.embeddingDimensions]);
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
    async function buildVectorMemoryIndex({ silent = false, rebuild = false } = {}) {
        const state = ensureState();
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
        if (indexRun && indexRun.state !== state) {
            indexRun.controller.abort();
            indexRun = null;
        }
        if (indexRun) return indexRun.promise;
        const controller = new AbortController();
        const run = { controller, state };
        const configuration = indexConfigurationKey(state);
        indexRun = run;
        run.promise = (async () => {
            // Keep this build's completed embeddings across source-only retries.
            const reusable = new Map();
            for (let attempt = 0; attempt < 3; attempt++) {
                try {
                    if (configuration !== indexConfigurationKey(state)) throw new Error('向量配置已变化，本次索引未覆盖原索引。');
                    return await performIndexBuild({ silent, signal: controller.signal, reusable, configuration });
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
        return JSON.stringify([getEmbeddingSpaceKey(state), state.scanRules?.includeTags, state.scanRules?.excludeTags,
            ...['enabled', 'summaryMaxChars', 'maxIndexedMessages', 'includeHidden', 'includeUser', 'excludeTags', 'summaryTags']
                .map(key => state.vectorMemory[key] ?? defaultVectorMemory[key])]);
    }

    function collectVectorRecords(state) {
        const records = [];
        // Every record names its text first; the embeddings are filled in together below.
        const embeddingForRecord = text => ({ embedText: String(text || '') });

        for (const { message, messageId, variantKey, cleanedText, summaryText, msgRecordId, sumRecordId } of getVectorSourceMessages(state)) {
            const fullText = String(cleanedText || '').trim();
            const summaryContent = String(summaryText || '').trim();
            if (!fullText && !summaryContent) {
                continue;
            }
            const role = message.is_user ? 'user' : message.is_system ? 'hidden' : 'assistant';
            if (summaryContent) {
                // The whole summary is what gets injected; only the embedding input is bounded.
                const embedText = usesRemoteEmbedding(state) ? summaryContent : getClippedVectorText(summaryContent, Math.max(120, Number(state.vectorMemory.summaryMaxChars || defaultVectorMemory.summaryMaxChars)));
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
                    ...embeddingForRecord(embedText),
                    createdAt: new Date().toISOString(),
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
                ...embeddingForRecord(fullText),
                createdAt: new Date().toISOString(),
            });
        }
    
        for (const source of getVectorSavedSummarySources(state)) {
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
                ...embeddingForRecord(usesRemoteEmbedding(state) ? source.text : source.embedText),
                createdAt: source.createdAt || new Date().toISOString(),
            });
        }

        // Archived emotional/relationship & immutable key-fact milestones join the on-demand recall layer (0 constant tokens).
        for (const ms of getVectorFactMilestoneSources(state)) {
            records.push({
                ...ms,
                chunkIndex: 0,
                ...embeddingForRecord(ms.embedText),
            });
        }
    
        return records;
    }

    async function performIndexBuild({ silent = false, signal, reusable = new Map(), configuration } = {}) {
        const state = ensureState();
        const signature = getVectorSourceSignature(state);
        const space = getEmbeddingSpaceKey(state);
        if (silent && !state.vectorMemory.dirty && state.vectorMemory.lastIndexedSignature === signature) {
            return state.vectorMemory.records || [];
        }
        const targetDimension = forceVectorRebuild.get(state);
        const prevRecords = Array.isArray(state.vectorMemory.records) ? state.vectorMemory.records : [];
        const canIncrementalReuse = !targetDimension && state.vectorMemory.lastIndexedSpace === space;
        const prevById = new Map();
        for (let i = 0; i < prevRecords.length; i++) {
            const prev = prevRecords[i];
            if (prev?.embeddingFormat === 'native-v1' && prev.embeddingKey && Array.isArray(prev.embedding) && prev.embedding.length) {
                reusable.set(prev.embeddingKey, prev.embedding);
                if (canIncrementalReuse && prev.id && !prevById.has(prev.id)) prevById.set(prev.id, prev);
            }
        }
        let reused = 0;
        const progress = { done: 0, total: 0 };
        if (indexRun?.state === state) indexRun.progress = progress;
        const current = message => { if (signal.aborted || ensureState() !== state || space !== getEmbeddingSpaceKey(state)) throw new Error(message); };
        const report = async count => {
            progress.done += count;
            renderWorkbenchScope(workbenchRenderScopes.VECTOR, `索引处理中：${progress.done} / ${progress.total} 段，复用 ${reused} 段。`);
            await yieldToUi();
        };
        const collected = collectVectorRecords(state);
        current('索引已暂停或聊天配置已切换，已完成片段会在继续时复用。');

        // Incremental fast-path: unchanged records in the same embedding space keep their verified record & embedding
        // directly without recomputing SHA-256 cache keys or re-embedding all N records on a single-floor/milestone edit.
        const finalRecords = new Array(collected.length);
        const dirtySlots = [];
        let dimensions = 0;
        for (let i = 0; i < collected.length; i++) {
            const rec = collected[i];
            const prev = canIncrementalReuse ? prevById.get(rec.id) : null;
            if (prev
                && prev.text === rec.text
                && (prev.summary || '') === (rec.summary || '')
                && prev.title === rec.title
                && prev.kind === rec.kind
                && prev.messageId === rec.messageId
                && !!prev.isHidden === !!rec.isHidden
                && (prev.milestoneBodyHash || '') === (rec.milestoneBodyHash || '')
                && !!prev.immutable === !!rec.immutable
                && !!prev.cardRetired === !!rec.cardRetired) {
                if (dimensions && dimensions !== prev.embedding.length) {
                    dirtySlots.push(i);
                } else {
                    dimensions = prev.embedding.length;
                    reused++;
                    vectorEmbeddingRuntimeCache.set(prev.embeddingKey, prev.embedding);
                    finalRecords[i] = rec.isSavedSummary
                        ? { ...prev, sourceStart: rec.sourceStart, sourceEnd: rec.sourceEnd, sourceMessageIds: rec.sourceMessageIds, ...(rec.externalImport ? { externalImport: true } : {}), ...(rec.carriedOver ? { carriedOver: true } : {}) }
                        : prev;
                }
            } else {
                dirtySlots.push(i);
            }
        }

        const keys = new Map();
        for (let di = 0; di < dirtySlots.length; di++) {
            const record = collected[dirtySlots[di]];
            if (!keys.has(record.embedText)) keys.set(record.embedText, await getEmbeddingCacheKey(space, record.embedText));
            if (di % 64 === 63 || di === dirtySlots.length - 1) {
                current('聊天或向量配置已变化，本次索引未替换原数据。');
            }
        }
        const found = new Map(), missing = [];
        let keyIdx = 0;
        for (const [text, key] of keys) {
            let embedding = reusable.get(key);
            if (embedding && (!targetDimension || embedding.length === targetDimension)) { reused++; found.set(key, embedding); continue; }
            embedding = vectorEmbeddingRuntimeCache.get(key);
            if ((!Array.isArray(embedding) || (targetDimension && embedding.length !== targetDimension)) && usesRemoteEmbedding(state)) { try { embedding = await embeddingCache.get(key); } catch {} }
            if (Array.isArray(embedding) && (!targetDimension || embedding.length === targetDimension)) found.set(key, embedding);
            else if (usesRemoteEmbedding(state)) missing.push({ key, text });
            else {
                found.set(key, await getEmbeddingForText(text, state, { key, signal, space, skipCurrentCheck: true }));
                if (++keyIdx % 64 === 0) current('聊天或向量配置已变化，本次索引未替换原数据。');
            }
        }
        if (dirtySlots.length) current('聊天或向量配置已变化，本次索引未替换原数据。');
        progress.total = reused + keys.size;
        progress.done = progress.total - missing.length;
        await embedMissing(missing, state, { signal, onBatch: report, reusable,
            expectedDimension: targetDimension || dimensions || found.values().next().value?.length,
            check: () => current('聊天或向量配置已变化，本次索引未替换原数据。') });
        for (const item of missing) found.set(item.key, item.embedding);
        for (const slot of dirtySlots) {
            const record = collected[slot];
            const key = keys.get(record.embedText), embedding = found.get(key);
            if (dimensions && dimensions !== embedding.length) throw Object.assign(new Error('接口返回的向量维度发生变化，本次未替换原索引。'), { kind: 'dimension' });
            dimensions = embedding.length;
            reusable.set(key, embedding);
            vectorEmbeddingRuntimeCache.set(key, embedding);
            delete record.embedText;
            Object.assign(record, { embedding, embeddingKey: key, embeddingFormat: 'native-v1' });
            finalRecords[slot] = record;
        }
        const records = finalRecords;
        pruneVectorRuntimeCache();

        if (signal.aborted || ensureState() !== state || configuration !== indexConfigurationKey(state)) {
            throw new Error('聊天或向量配置已变化，本次索引未覆盖原索引。');
        }
        if (signature !== getVectorSourceSignature(state)) throw new VectorSourceChanged('正文或索引参数已变化');
        state.vectorMemory.records = records;
        state.vectorMemory.lastIndexedSpace = space;
        forceVectorRebuild.delete(state);
        if (indexRun?.state === state) indexRun.finished = true;
        state.vectorMemory.embeddingCache = {};
        state.vectorMemory.lastIndexAt = new Date().toISOString();
        state.vectorMemory.lastIndexedSignature = signature;
        state.vectorMemory.dirty = false;
        state.vectorMemory.dirtyReason = '';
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
        if (usesRemoteEmbedding(state) && !signal?.aborted && ensureState() === state) {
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
            'lastGraphFunnel', 'lastRecallSkippedReason', 'lastRecallAt', 'lastRecallQuery',
            'lastDisplayRecall', 'estimatedChars', 'trimmedHitCount'];
        const saved = Object.fromEntries(fields.map(key => [key, vector[key]]));
        const plan = recallPlans.get(state), cached = lastAutoRecallCache.get(state);
        let owns = () => false;
        try {
            const hits = await retrieveVectorMemoryHits(query, state, { onStart: check => { owns = check; } });
            if (!owns() || state.vectorMemory !== vector) throw new Error('聊天或检索设置已变化，请重新试搜。');
            return { ...vector.lastDisplayRecall, hits, skippedReason: vector.lastRecallSkippedReason || '' };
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
        const generationType = String(options.generationType || '');
        const isReroll = !explicitQuery && (generationType === 'swipe' || generationType === 'regenerate');
        const excludeMessageId = isReroll ? resolveOutgoingRerollFloorId(options.coreChat, generationType) : null;
        const queryScope = excludeMessageId != null ? { excludeMessageId } : {};
        const autoInput = !explicitQuery ? buildAutoRecallInputKey(state, queryScope) : null;
        if (!fallbackReason && isReroll && autoInput) {
            const cached = lastAutoRecallCache.get(state);
            if (cached && cached.inputKey === autoInput.inputKey && (cached.skippedByGateOrWindow || state.vectorMemory.records?.length > 0)) {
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
                const reusedPlan = {
                    ...cached.plan,
                    signature: autoInput.prefixSignature,
                    allowedExcludeMessageId: excludeMessageId,
                };
                recallPlans.set(state, reusedPlan);
                applyRecallPlan(state, reusedPlan);
                state.vectorMemory.lastRecallSkippedReason = state.vectorMemory.lastHits.length
                    ? ''
                    : (cached.skippedReason || '没有找到够像的内容。');
                state.vectorMemory.lastRecallAt = new Date().toISOString();
                state.vectorMemory.lastRecallQuery = '';
                state.vectorMemory.lastDisplayRecall = buildDisplayRecallSnapshot(state, state.vectorMemory.lastHits, { reused: true, diagnostics: meta.diagnostics });
                return state.vectorMemory.lastHits;
            }
        }
        const preFullSignature = getVectorSourceSignature(state);
        const prePrefixSignature = excludeMessageId != null ? getVectorSourceSignature(state, queryScope) : preFullSignature;
        const preIndexMatches = state.vectorMemory.lastIndexedSignature === preFullSignature
            || (excludeMessageId != null && state.vectorMemory.lastIndexedSignature === prePrefixSignature);
        if (!fallbackReason && !preIndexMatches
            && !state.vectorMemory.lastIndexError && state.vectorMemory.autoIndex !== false && !pausedIndexStates.has(state)) {
            clearTimer(vectorIndexTimer);
            try {
                await recallStep(step, '刷新索引', 3000, () => buildVectorMemoryIndex({ silent: true }));
                if (!isCurrent()) return [];
            } catch (error) {
                if (!isCurrent()) return [];
                    fallbackReason = `刷新索引${error.recallTimeout ? '超时' : '失败'}，本轮使用本地关键词和关系召回。`;
            }
        } else if (excludeMessageId != null && preIndexMatches) {
            clearTimer(vectorIndexTimer);
            vectorIndexTimer = null;
        }
        const fullSignature = getVectorSourceSignature(state);
        const signature = excludeMessageId != null ? getVectorSourceSignature(state, queryScope) : fullSignature;
        const postIndexMatches = state.vectorMemory.lastIndexedSignature === fullSignature
            || (excludeMessageId != null && state.vectorMemory.lastIndexedSignature === signature);
        if (!postIndexMatches) {
            if (!fallbackReason && state.vectorMemory.lastRecallSkippedReason === sourceUpdatingMessage) return [];
            if (!fallbackReason && !usesRemoteEmbedding(state)) return clearVectorRecall('正文或向量配置已变化，请先建立/刷新索引，避免混用旧向量。', state);
            fallbackReason ||= '向量索引待刷新，本轮使用本地关键词和关系召回。';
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
        if (!explicitQuery && !fallbackReason && shouldSkipVectorRecallForRecentWindow(state, queryScope)) {
            const contextWindowMessages = Math.max(0, Number(state.vectorMemory.contextWindowMessages ?? defaultVectorMemory.contextWindowMessages));
            const reason = `已索引内容都还在可见最近 ${contextWindowMessages} 楼内，已跳过向量召回。`;
            if (autoInput) lastAutoRecallCache.set(state, { inputKey: autoInput.inputKey, skippedByGateOrWindow: true, skippedReason: reason });
            return clearVectorRecall(reason, state);
        }
        const recallRecords = getVectorRecallSourceRecords(state, fallbackReason ? collectVectorRecords(state) : undefined, queryScope);
        if (!recallRecords.length) {
            const contextWindowMessages = Math.max(0, Number(state.vectorMemory.contextWindowMessages ?? defaultVectorMemory.contextWindowMessages));
            const reason = `可召回内容都还在可见最近 ${contextWindowMessages} 楼内，已跳过向量召回。`;
            if (!explicitQuery && !fallbackReason && autoInput) {
                lastAutoRecallCache.set(state, { inputKey: autoInput.inputKey, skippedByGateOrWindow: true, skippedReason: reason });
            }
            return clearVectorRecall(reason, state);
        }
            options.onPhase?.('本地筛选');
        // 剧情事实 hints & on-demand recall gate run locally before any query-rewrite / embedding / rerank API request.
        let factsKeywords = [], factsFloors = [], factsCausalFloors = [], factsCausalLinks = [], factsNamed = [];
        let recentUserLines = [];
        let recentSeedText = String(explicitQuery || '').trim();
        try {
            const recent = getVectorQueryText(state, explicitQuery, queryScope).split(/\n\n关键词提示：/)[0];
            if (recent) recentSeedText = recent;
            const visibleCount = Math.max(0, Number(state.vectorMemory.contextWindowMessages ?? defaultVectorMemory.contextWindowMessages));
            const { lines, before } = latestUserLines(getRecentRecallMessages(state, visibleCount + 3, queryScope));
            recentUserLines = lines;
            const hints = getFactsHints
                ? getFactsHints(state, recent, { line: String(explicitQuery || '').trim() || lines.join('\n'), visible: (explicitQuery ? [...lines, ...before] : before).join('\n') }) || {}
                : { keywords: getFactsKeywords(state, recent) };
            factsKeywords = unique(hints.keywords || []);
            factsFloors = [...new Set((hints.floors || []).filter(Number.isInteger))];
            factsCausalFloors = [...new Set((hints.causalFloors || []).filter(Number.isInteger))];
            factsCausalLinks = Array.isArray(hints.causalLinks) ? hints.causalLinks : [];
            factsNamed = Array.isArray(hints.named) ? hints.named : [];
        } catch (error) { console.warn('[BakemonoMemory] facts keywords failed', error); }

        const configuredTriggers = parseList(state.vectorMemory.keywordTriggers);
        const gate = shouldSkipRoutineRecall({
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
                lastAutoRecallCache.set(state, { inputKey: autoInput.inputKey, skippedByGateOrWindow: true, skippedReason: gate.reason });
            }
            return clearVectorRecall(gate.reason, state);
        }

        let weighted = [];
        // Query preparation writes its diagnostics only into this request's draft.
        const requestState = { ...state, vectorMemory: JSON.parse(configKey) };
        try {
                weighted = await prepareWeightedQueries(explicitQuery, requestState, { ...step, ...queryScope, localOnly: !!fallbackReason });
        } catch (error) {
            if (!isCurrent()) return [];
            console.warn('[BakemonoMemory] vector query rewrite failed', error);
            return clearVectorRecall(`查询重写失败，本轮不召回：${error?.message || error}`, state);
        }
        if (!isCurrent()) return [];
        const rewriteTimeoutNote = requestState.vectorMemory._rewriteTimeout
            ? (usesRemoteEmbedding(state) ? '查询改写超时，本轮按原话继续向量召回。' : '查询改写超时，本轮按原话检索。')
            : '';
        const queries = weighted.map(query => query.text);
        if (!queries.length) {
            return clearVectorRecall('查询重写没有生成有效检索句，本轮不召回。', state);
        }

        let queryEmbeddings = [];
        try {
                if (!fallbackReason) queryEmbeddings = await recallStep(step, '查询向量', 6000, signal => getQueryEmbeddings(queries, state, { signal }));
        } catch (error) {
            if (!isCurrent()) return [];
            if (error.kind === 'dimension' && error.actualDimension) forceVectorRebuild.set(state, error.actualDimension);
                fallbackReason = error.recallTimeout ? '查询向量超时，本轮使用本地关键词和关系召回。' : '向量接口请求失败，本轮使用本地关键词和关系召回。';
        }
        if (!isCurrent()) return [];
        if (signature !== getVectorSourceSignature(state, queryScope)) {
            if (configuration === indexConfigurationKey(state)) return deferSourceUpdate(state);
            return clearVectorRecall('召回期间正文或配置发生变化，请刷新索引后重试。', state);
        }
        if (queryEmbeddings.length && recallRecords.some(record => !Array.isArray(record.embedding) || queryEmbeddings.some(vector => vector.length !== record.embedding.length))) {
            const newDimension = queryEmbeddings[0].length;
            if (queryEmbeddings.every(vector => vector.length === newDimension)) forceVectorRebuild.set(state, newDimension);
            queryEmbeddings = [];
            fallbackReason = '向量维度不一致，请刷新索引。本轮使用本地关键词和关系召回。';
        }
        const inferredKeywords = requestState.vectorMemory.lastInferredKeywords || [];
        const keywords = unique([...configuredTriggers, ...inferredKeywords, ...factsKeywords]);
        let sceneEntities = [];
        try { sceneEntities = unique((getSceneEntities?.(state) || []).filter(name => String(name || '').trim().length >= 2)); } catch { sceneEntities = []; }
        const embeddingThreshold = Math.max(0, Number(state.vectorMemory.embeddingThreshold ?? state.vectorMemory.minScore ?? defaultVectorMemory.embeddingThreshold));
        const limits = recallLimits({ ...defaultVectorMemory, ...state.vectorMemory });
        const rerankCandidateCount = Math.max(1, Number(state.vectorMemory.rerankCandidateCount || state.vectorMemory.topK || defaultVectorMemory.rerankCandidateCount),
            (limits.maxSummary + limits.maxFull) * 3);
        const scored = recallRecords.map(record => {
            const similarities = queryEmbeddings.map((embedding, index) => cosineSimilarity(embedding, record.embedding || []) * weighted[index].weight);
            const similarity = similarities.length ? Math.max(...similarities) : 0;
            const recordFloors = [record.messageId, ...(record.sourceMessageIds || [])].map(Number).filter(Number.isInteger);
            // A floor 剧情事实 points at (where a promise the line reaches for was told) counts as one keyword match.
            const factsHint = !!factsFloors.length && recordFloors.some(floor => factsFloors.includes(floor));
            const causalHit = !!factsCausalFloors.length && recordFloors.some(floor => factsCausalFloors.includes(floor));
            const docText = `${record.title}\n${record.summary || ''}\n${record.text}`;
            const keywordHits = countKeywordHits(docText, keywords);
            const sceneEntityHits = sceneEntities.length ? countKeywordHits(docText, sceneEntities) : 0;
            return {
                ...record,
                embeddingScore: similarity,
                score: similarity,
                similarity,
                keywordHits,
                ...(factsHint ? { factsHint } : {}),
                ...(causalHit ? { causalHit } : {}),
                ...(sceneEntityHits ? { sceneEntityHits } : {}),
            };
        });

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
        // Run BM25 lexical scoring BEFORE PPR so high-confidence lexical matches also act as PPR memory seeds.
        const lexicallyScored = enrichHybridLexicalScores(scored, queries, keywords, {
            lexicalIndex: preparedLexicalIndex,
            deferMatchedPhrases: true,
        });
        const factsState = getFactsState ? getFactsState(state) : state.facts;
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
        if (state.vectorMemory.graphRecallEnabled !== false) {
            try {
                if (factsState?.settings?.enabled !== false && Array.isArray(factsState?.cards) && factsState.cards.length) {
                    const userName = String((getUserName ? getUserName(state) : getContext?.()?.name1) || '').trim();
                    let cardEmbeddings = null;
                    try { cardEmbeddings = fallbackReason ? getCachedFactCardEmbeddingsSync(state, factsState.cards) : await recallStep(step, '读取事实索引', 800, () => loadCachedFactCardEmbeddings(state, factsState.cards)); } catch { cardEmbeddings = null; }
                    if (!isCurrent()) return [];
                    let recSetHash = 0x811c9dc5;
                    for (const rec of lexicallyScored) {
                        recSetHash = fnvStep(recSetHash, `${rec.id}:${rec.embeddingKey || String(rec.text || '').length}|`);
                    }
                    const t0 = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
                    const pprMap = runStoryPpr({
                        facts: factsState,
                        records: lexicallyScored,
                        seedText: recentSeedText || queries.join('\n'),
                        seedKeywords: keywords,
                        causalLinks: factsCausalLinks,
                        userName,
                        cardEmbeddings,
                        recordsSignature: `${signature}|${fallbackReason ? 'fb' : 'idx'}|n${lexicallyScored.length}|h${recSetHash.toString(36)}`,
                        cardEmbeddingsSignature: getCardEmbeddingSignature(state, cardEmbeddings),
                    });
                    const t1 = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
                    graphFunnelBase.pprMs = Number(Math.max(0, t1 - t0).toFixed(2));
                    if (pprMap.size) {
                        graphFunnelBase.graphHitCount = pprMap.size;
                        for (const item of lexicallyScored) {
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
        const effectiveGraphWeight = state.vectorMemory.graphRecallEnabled === false
            ? 0
            : (state.vectorMemory.graphWeight ?? defaultVectorMemory.graphWeight ?? 0.24);
        const hybridOptions = {
            lexicalIndex: preparedLexicalIndex,
            precomputedLexical: true,
            embeddingThreshold: fallbackReason ? Infinity : embeddingThreshold,
            ...(fallbackReason ? { semanticWeight: 0, lexicalWeight: 1 } : {}),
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
            const baselineScored = lexicallyScored.map(item => (
                (item.graphScore || item.graphRelation)
                    ? { ...item, graphScore: 0, graphRelation: false, graphHops: 0, graphPath: [], graphPathText: '' }
                    : item
            ));
            baselineCandidates = selectHybridCandidates(baselineScored, queries, keywords, {
                ...hybridOptions,
                graphWeight: 0,
            });
            baselineIds = new Set(baselineCandidates.map(item => item.id));
        }
        if (!embeddingCandidates.length && !fallbackReason) {
            const contextWindowMessages = Math.max(0, Number(state.vectorMemory.contextWindowMessages ?? defaultVectorMemory.contextWindowMessages));
            const recentVisibleIds = getRecentVisibleConversationMessageIds(contextWindowMessages, queryScope);
            const fallbackCandidates = lexicallyScored.filter(item => item.isHidden || item.externalImport || item.carriedOver || !recentVisibleIds.has(Number(item.messageId)));
            if (fallbackCandidates.length) {
                embeddingCandidates = selectHybridCandidates(fallbackCandidates, queries, keywords, {
                    lexicalIndex: getLexicalIndex(state),
                    precomputedLexical: true,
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
        const evidenceQuery = String(explicitQuery || '').trim() || recentUserLines.join('\n') || recentSeedText;
        const evidence = recallTextEvidence(evidenceQuery, [...factsKeywords, ...configuredTriggers, ...cardClues, ...sceneEntities]);
        const semanticMinimum = Math.max(embeddingThreshold, limits.threshold, 0.32);
        for (const candidate of embeddingCandidates) {
            candidate.lexicalEvidence = evidence.matches(candidate);
            candidate.vectorEvidence = !fallbackReason && evidence.hasTopic && candidate.embeddingScore >= semanticMinimum;
            if (baselineIds && (Number(candidate.graphScore || 0) > 0 || candidate.graphRelation) && !baselineIds.has(candidate.id)) {
                candidate.pprExclusive = true;
            }
        }
        state.vectorMemory.lastEmbeddingCandidates = embeddingCandidates
            .slice(0, rerankCandidateCount)
            .map(item => serializeVectorRecallItem(item, { previewLimit: 240, textLimit: 480 }));
        const graphCandidates = embeddingCandidates.filter(item => Number(item.graphScore || 0) > 0 || item.graphRelation);
        graphFunnelBase.candidateKeptCount = graphCandidates.length;
        graphFunnelBase.candidateKeepRate = graphFunnelBase.graphHitCount > 0
            ? Number((graphFunnelBase.candidateKeptCount / graphFunnelBase.graphHitCount).toFixed(3))
            : 0;
        graphFunnelBase.pprExclusiveCandidateCount = graphCandidates.filter(item => item.pprExclusive === true).length;
        const bodies = new Map(getVectorSourceMessages(state, queryScope).map(item => [Number(item.messageId), item.cleanedText]));
        const savedFloorSummaries = getSavedFloorSummaryMap(state);
        let groups = groupRecallCandidates(embeddingCandidates, recallRecords, bodies, rerankCandidateCount, state.vectorMemory, queries, { savedFloorSummaries, directQuery: evidenceQuery });
        let baselineGroups = null;
        if (baselineCandidates) {
            for (const cand of baselineCandidates) {
                cand.lexicalEvidence = evidence.matches(cand);
                cand.vectorEvidence = !fallbackReason && evidence.hasTopic && cand.embeddingScore >= semanticMinimum;
            }
            baselineGroups = groupRecallCandidates(baselineCandidates, recallRecords, bodies, rerankCandidateCount, state.vectorMemory, queries, { savedFloorSummaries, directQuery: evidenceQuery });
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
                const currentLine = recentUserLines.join('\n').trim();
                const rerankQuery = String(explicitQuery || '').trim() || unique([currentLine, ...queries.slice(0, 2)].filter(Boolean)).join('\n').slice(0, 1200);
            const docs = groups.slice(0, topN).map(group => getClippedVectorText(group.summaryText || group.bodyText || group.matchedText || group.text || '', 1200));
            try {
                    const apiScores = await recallStep(step, '记忆重排', 3500, signal => fetchCustomRerank(rerankQuery, docs, state, { signal }));
                if (!isCurrent()) return [];
                if (signature !== getVectorSourceSignature(state, queryScope)) {
                    if (configuration === indexConfigurationKey(state)) return deferSourceUpdate(state);
                    return clearVectorRecall('精排期间正文或配置发生变化，请刷新索引后重试。', state);
                }
                if (apiScores.size > 0) {
                    usedApiRerank = true;
                    const blend = 0.72;
                    const isWeakItem = item => !!(item?.guaranteed || item?.factsHint || item?.causalHit || Number(item?.graphScore || 0) > 0)
                        && !item?.graphRelation && !item?.lexicalEvidence && !item?.vectorEvidence;
                    groups = groups.map((group, index) => {
                        if (!apiScores.has(index)) return group;
                        const apiScore = apiScores.get(index);
                        const localScore = Number(group.rerankScore ?? group.score ?? 0);
                        const combined = Math.max(0, Math.min(1, apiScore * blend + localScore * (1 - blend)));
                        return { ...group, localRerankScore: Number(localScore.toFixed(4)), apiRerankScore: Number(apiScore.toFixed(4)), rerankScore: combined, score: combined, hybridScore: combined };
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

            options.onPhase?.('选择记忆');
        // Build causal floor lookup pool from real floor records only (never mix saved summaries or fact milestones into floor-keyed pool).
        const causalPool = new Map();
        if (factsCausalLinks.length) {
            for (const record of scored) {
                if (record.isSavedSummary || record.memoryHash || record.isFactMilestone) continue;
                const floorNo = Number(record.messageId);
                if (!Number.isInteger(floorNo)) continue;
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
            signature,
            allowedExcludeMessageId: excludeMessageId,
            fallback: !!fallbackReason,
            causalLinks: factsCausalLinks,
            causalPool,
            graphFunnelBase,
            lastHits: null,
        };
        recallPlans.set(state, plan);
        applyRecallPlan(state, plan);
        state.vectorMemory.lastRecallSkippedReason = fallbackReason
            || (state.vectorMemory.lastHits.length ? rewriteTimeoutNote : (rewriteTimeoutNote ? `${rewriteTimeoutNote}没有找到够像的内容。` : '没有找到够像的内容。'));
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
            if (!explicitQuery && !fallbackReason && !rerankNote && !requestState.vectorMemory._rewriteFallback) {
            const cacheKey = buildAutoRecallInputKey(state, queryScope);
            lastAutoRecallCache.set(state, {
                inputKey: cacheKey.inputKey,
                plan: { ...plan, allowedExcludeMessageId: null },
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

    function isRecallMemoryCurrent(hit, state) {
        if (isRpVectorRecord(hit)) return false;
        if (hit.isFactMilestone) {
            const factsState = getFactsState ? getFactsState(state) : state?.facts;
            // Retired cards retain their historical milestones for on-demand recall; deleted cards,
            // evidence-stale milestones, and milestones whose rendered text changed (e.g. stale `from`) are excluded.
            const card = (factsState?.cards || []).find(c => c && c.id === hit.cardId && c.kind !== 'note');
            if (!card) return false;
            const ms = allCardMilestones(card).find(item => item?.id === hit.milestoneId);
            if (!ms || ms.stale) return false;
            const effBody = effectiveMilestoneText(ms);
            if (!effBody) return false;
            if (hit.milestoneBodyHash && hit.milestoneBodyHash !== getHash(effBody)) return false;
            if (!hit.milestoneBodyHash && ms.fromEvidence?.stale && !ms.fromUserLocked && ms.from && String(hit.text || '').includes(ms.from)) return false;
            if (!hit.milestoneBodyHash && Array.isArray(ms.segments) && ms.segments.some(seg => seg?.stale && seg.text && String(hit.text || '').includes(seg.text))) return false;
            return true;
        }
        const memoryHash = hit.memoryHash || (hit.isSavedSummary ? summaryItems(state).find(item => String(hit.id || '').endsWith(`-${item.hash}`))?.hash : '');
        if (memoryHash && !isMemoryCurrent(state, { hash: memoryHash })) return false;
        return !(hit.isSavedSummary && !memoryHash && state.chronicle);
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
        const result = selectRecallPlan(plan.groups, { ...defaultVectorMemory, ...state.vectorMemory }, {
            isCurrent: hit => isRecallMemoryCurrent(hit, state),
            events: getVectorSavedSummarySources(state).filter(source => source.type === blockTypes.STAGE),
            causalLinks: plan.causalLinks || [],
            causalPool: plan.causalPool || null,
            requireEvidence: !!plan.fallback,
        });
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
            matchedText: getClippedVectorText(hit.matchedText || '', 480),
        }));
        state.vectorMemory.estimatedChars = result.text.length;
        state.vectorMemory.trimmedHitCount = result.decisions.filter(item => item.recallTier === 'dropped').length;
        if (plan.graphFunnelBase) {
            const isGraphItem = item => Number(item?.graphScore || 0) > 0 || item?.graphRelation === true;
            const injectedCount = result.hits.filter(isGraphItem).length;
            let pprExclusiveInjectedCount = 0;
            let pprExclusiveRate = 0;
            const apiRerankActive = !!plan.usedApiRerank;
            const pprExclusiveBasis = apiRerankActive ? 'local_pre_rerank' : 'final';
            if (Array.isArray(plan.baselineGroups)) {
                const planOpts = {
                    isCurrent: hit => isRecallMemoryCurrent(hit, state),
                    events: getVectorSavedSummarySources(state).filter(source => source.type === blockTypes.STAGE),
                    causalLinks: plan.causalLinks || [],
                    causalPool: plan.causalPool || null,
                    requireEvidence: !!plan.fallback,
                };
                const baselineResult = selectRecallPlan(plan.baselineGroups, { ...defaultVectorMemory, ...state.vectorMemory }, planOpts);
                const baselineInjectedKeys = new Set(baselineResult.hits.map(hit => hit.sourceGroup || hit.id));
                if (apiRerankActive && Array.isArray(plan.localGroups)) {
                    // Apples-to-apples local-stage PPR ablation (0 extra API rerank calls): compares local PPR plan
                    // against local no-PPR baseline so external /v1/rerank reordering never inflates/distorts PPR attribution.
                    const localPprResult = selectRecallPlan(plan.localGroups, { ...defaultVectorMemory, ...state.vectorMemory }, planOpts);
                    const localPprExclusiveKeys = new Set();
                    for (const hit of localPprResult.hits) {
                        const key = hit.sourceGroup || hit.id;
                        if (isGraphItem(hit) && !baselineInjectedKeys.has(key)) {
                            localPprExclusiveKeys.add(key);
                            pprExclusiveInjectedCount++;
                        }
                    }
                    pprExclusiveRate = localPprResult.hits.length > 0
                        ? Number((pprExclusiveInjectedCount / localPprResult.hits.length).toFixed(3))
                        : 0;
                    for (const hit of result.hits) {
                        if (localPprExclusiveKeys.has(hit.sourceGroup || hit.id)) hit.pprExclusive = true;
                    }
                } else {
                    for (const hit of result.hits) {
                        if (isGraphItem(hit) && !baselineInjectedKeys.has(hit.sourceGroup || hit.id)) {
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
            };
        }
        plan.outputKey = recallOutputKey(state.vectorMemory.lastHits);
        return result.text;
    }

    // Whether recall can stand in this round for the chapters it replaces. Finding nothing similar, gating a pure filler
    // line, or everything still being in view is recall working; anything else that stopped it is not.
    function isRecallReady(state = ensureState()) {
        const vector = state.vectorMemory;
        if (!vector?.enabled || !vector.records?.length || vector.dirty) return false;
        const reason = String(vector.lastRecallSkippedReason || '');
        return !reason || /没有找到够像|还在可见最近|无需翻找旧记忆|不含可检索词句|按原话继续向量召回|按原话检索/.test(reason);
    }

    function renderVectorMemorySection(state = ensureState()) {
        removeRpVectorCache(state.vectorMemory);
        if (!state.vectorMemory?.enabled) return '';
        const hits = state.vectorMemory.lastHits || [];
        let plan = recallPlans.get(state);
        // Explicit clearing, chat cleanup or imported state must not resurrect a cached plan.
        if (plan && plan.outputKey !== recallOutputKey(hits)) { recallPlans.delete(state); plan = null; }
        if (!hits.length && !plan) return '';
        if (!plan?.fallback && !state.vectorMemory.records?.length) { clearVectorRecall('', state); return ''; }
        try {
            if (auditStaleEvidence?.(state)?.mutated) saveState();
        } catch {}
        const signature = plan?.allowedExcludeMessageId != null
            ? getVectorSourceSignature(state, { excludeMessageId: plan.allowedExcludeMessageId })
            : getVectorSourceSignature(state);
        if ((plan?.signature || state.vectorMemory.lastIndexedSignature) !== signature) {
            clearVectorRecall('召回来源已变化，请刷新后重新召回。', state, { preserveDisplay: true });
            return '';
        }
        if (!plan) {
            // Rebuild the saved selection against verified current sources, not
            // a previously truncated preview. No new candidates are retrieved.
            const byId = new Map(state.vectorMemory.records.map(record => [record.id, record]));
            // A chapter brought by a floor comes again from that floor; it did not match on its own.
            const candidates = hits.filter(hit => hit.recallTier !== 'event' && byId.has(hit.id)).map(hit => ({ ...byId.get(hit.id), ...hit,
                kind: byId.get(hit.id).kind, text: byId.get(hit.id).text, summary: byId.get(hit.id).summary,
            }));
            const bodies = new Map(getVectorSourceMessages(state).map(item => [Number(item.messageId), item.cleanedText]));
            const savedFloorSummaries = getSavedFloorSummaryMap(state);
            plan = { signature, groups: groupRecallCandidates(candidates, state.vectorMemory.records, bodies, hits.length, state.vectorMemory, state.vectorMemory.lastQueries || [], { savedFloorSummaries }) };
            recallPlans.set(state, plan);
        }
        return applyRecallPlan(state, plan);
    }

    return {
        formatRecallHits,
        whenRecordsReady,
        scheduleSidecarSave,
        flushSidecarSave,
        cancelVectorRecall,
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
        retrieveVectorMemoryHits,
        previewVectorSearch,
        renderVectorMemorySection,
        isRecallReady,
    };
}

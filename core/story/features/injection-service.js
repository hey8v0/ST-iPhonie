import { isMemoryCurrent, storyTimeContext, refreshMemoryLinks, activeStoryCoverage } from '../memory/story-state.js';
import { resolveSummaryGraph, getSummaryStatus, summarySourceFloors } from '../memory/summary-provenance.js';
import { isFirstReplyTurn, openingFloors, openingNote } from '../shared/opening.js';
import { recallText } from '../facts/recall.js';
import { wrapFactsInjection } from '../facts/injection.js';
import { resolveFactsInjectDepth } from '../facts/model.js';
import { deriveSceneFrame } from '../facts/scene-frame.js';
import { planStageInjection, stagesForInjection, recentStageCount, stageIndexLine, stageOnDemandConfigured } from '../memory/stage-on-demand.js';
import { planMemoryBudget } from '../memory/injection-plan.js';
import { recallDisplayDetails } from '../vector/recall-plan.js';

export function createInjectionService({
    ensureState,
    getChat,
    getActiveEpicMemoryBlocks,
    getMultiSummaryLabel,
    getActiveCoveredStageHashes,
    getStageMemoryBlocks,
    memoryStrategies,
    renderVectorMemorySection,
    setExtensionPrompt,
    injectionKey,
    extensionPromptTypes,
    extensionPromptRoles,
    defaultState,
    defaultInlineSummaryPrompt,
    inlinePromptKeys,
    defaultInjectionTemplate,
    renderInjectionTemplate,
    renderFactsSection = () => ({ text: '' }),
    // Whether recall can stand in this round for the chapters it replaces (see stage-on-demand.js).
    isRecallReady = () => false,
    // Floors left out by send-trim so dynamic facts depth counts the exact messages sent in coreChat.
    getSkippedFloorIds = () => new Set(),
    getUserName = () => '',
} = {}) {
    const baselineFactsCache = new WeakMap();
    const lastRoundPlanCache = new WeakMap();
    const lastBudgetCache = new WeakMap();
    const lastInjectedVectorHitsCache = new WeakMap();

    function collectSummaryCandidates(state, { recallReady = null } = {}) {
        if (getChat && state.chronicle) refreshMemoryLinks(state, getChat());
        const graph = resolveSummaryGraph(state);
        const coveredStories = activeStoryCoverage(state);
        const activeEpicBlocks = getActiveEpicMemoryBlocks?.(state) || [];
        const epicCoveredStageHashes = getActiveCoveredStageHashes?.(state) || new Set();
        const stageBlocks = stagesForInjection(state, getStageMemoryBlocks?.(state, graph) || [], epicCoveredStageHashes);
        const stagePlan = planStageInjection(state, stageBlocks);
        const onDemandNow = recallReady === null
            ? (stagePlan.onDemand.length > 0)
            : (stagePlan.onDemand.length > 0 && !!recallReady);
        const activeStageBlocks = onDemandNow ? stagePlan.always : stageBlocks;
        const stageIndex = onDemandNow ? stageIndexLine(stagePlan.onDemand) : '';
        const shouldInjectStory = state.memoryStrategy === memoryStrategies?.GENERIC;
        const storyBlocks = (state.storySummaries || [])
            .filter(item => shouldInjectStory || item?.carriedOver || item?.metadata?.carriedOver || item?.externalImport || item?.metadata?.externalImport)
            .filter(item => isMemoryCurrent(state, item, graph))
            .filter(item => !coveredStories.has(item.hash));
        return {
            graph,
            coveredStories,
            activeEpicBlocks,
            stageBlocks,
            stagePlan,
            onDemandNow,
            activeStageBlocks,
            stageIndex,
            shouldInjectStory,
            storyBlocks,
        };
    }

    function buildFactsSection(state, { graph = null, coveredStories, shouldInjectStory, floorHits = [], skippedFloors = new Set(), clockTime = '', previewOnly = false, budgetCharsOverride = null } = {}) {
        if (state.injection?.enabled === false) return { text: '', factsDepth: Number(state.facts?.settings?.injectDepth ?? 2), factsResult: null };
        const recentFloors = Math.max(1, Number(state.facts?.settings?.recentFloors) || 6);
        const messages = getChat?.() || [];
        const factsDepth = resolveFactsInjectDepth(state.facts, messages, { skippedFloors });
        const join = list => list.map(message => String(message?.mes || '')).join('\n');
        const lookback = Math.max(recentFloors, Math.min(factsDepth, 16));
        const userName = String(getUserName?.() || [...messages].reverse().find(m => m?.is_user && typeof m.name === 'string' && m.name.trim())?.name || '').trim();
        const minSceneFloor = Math.max(0, messages.length - 12);
        const summaryGraph = graph || resolveSummaryGraph(state);
        const recentSceneSummaries = [...(state.storySummaries || []), ...(state.blocks || []).filter(block => !block?.isGeneratedSummary)]
            .map(item => {
                if (!item?.content || item?.carriedOver || item?.metadata?.carriedOver || item?.externalImport || item?.metadata?.externalImport) return null;
                const status = summaryGraph ? getSummaryStatus(state, item, summaryGraph) : null;
                if (status && (!status.valid || status.driftCode === 'source_missing')) return null;
                const resolvedFloors = summaryGraph ? summarySourceFloors(state, item, summaryGraph) : [];
                const rawFloors = [...(Array.isArray(item?.sourceMessageIds) ? item.sourceMessageIds : []), item?.messageId].map(Number).filter(Number.isInteger);
                const floors = resolvedFloors.length ? resolvedFloors : rawFloors;
                if (!floors.length) return null;
                const floorEnd = Math.max(...floors);
                if (floorEnd < minSceneFloor || floorEnd >= messages.length || !messages[floorEnd]) return null;
                return { floorEnd, content: item.content, drifted: Boolean(status?.drift) };
            })
            .filter(Boolean);
        const sceneFrame = state.facts?.settings?.enabled === false ? null : deriveSceneFrame({
            chat: messages,
            summaries: recentSceneSummaries,
            facts: state.facts,
            userName,
            clockTime,
            lookbackFloors: Math.min(8, Math.max(4, recentFloors)),
        });
        const recentParts = {
            scene: join(messages.slice(-2)),
            recent: join(messages.slice(-lookback)),
            recalled: recallText(floorHits),
            recalledFloors: floorHits.filter(hit => !hit.memoryHash && Number.isInteger(hit.messageId)).map(hit => hit.messageId),
            coveredHashes: coveredStories,
            genericInjected: shouldInjectStory,
            factsDepth,
            ...(previewOnly ? { previewOnly: true } : {}),
            ...(Number.isFinite(Number(budgetCharsOverride)) && Number(budgetCharsOverride) > 0
                ? { budgetCharsOverride: Math.floor(Number(budgetCharsOverride)) }
                : {}),
            ...(userName ? { userName } : {}),
            ...(sceneFrame?.hasSignal ? { sceneFrame } : {}),
        };
        const factsResult = renderFactsSection(state, recentParts);
        const hasCarriedCards = Array.isArray(state.facts?.cards) && state.facts.cards.some(card => card?.carriedOver === true);
        const wrapped = wrapFactsInjection(factsResult?.text || '', {
            asOfFloor: state.facts?.lastIntegratedFloor,
            hasBuffer: !!(factsResult?.plan?.buffered > 0),
            crossStage: Boolean(state.carriedCrossStage && hasCarriedCards),
            carriedFrom: String(state.carriedFromCardName || '').trim(),
        });
        return { text: wrapped, factsDepth, factsResult };
    }

    function getBaselineFactsInfo(state, candidates, clockTime) {
        if (state.injection?.enabled === false) return { chars: 0, wrapperOverhead: 0 };
        const messages = getChat?.() || [];
        const recentTailKey = messages.slice(-8).map(m => `${m?.swipe_id ?? ''}:${String(m?.mes || '').length}:${String(m?.mes || '').slice(0, 24)}`).join(',');
        const key = `${state.facts?.revision ?? 0}|${state.facts?.settings?.enabled !== false}|${state.facts?.cards?.length || 0}|${messages.length}|${candidates?.graph?.signature || ''}|${recentTailKey}|${clockTime}|${state.carriedCrossStage ? 1 : 0}|${state.carriedFromCardName || ''}`;
        const cached = baselineFactsCache.get(state);
        if (cached?.key === key) return cached;
        const { text, factsResult } = buildFactsSection(state, {
            graph: candidates?.graph || null,
            coveredStories: candidates.coveredStories,
            shouldInjectStory: candidates.shouldInjectStory,
            floorHits: [],
            skippedFloors: new Set(),
            clockTime,
            previewOnly: true,
        });
        const info = {
            key,
            chars: text.length,
            wrapperOverhead: Math.max(0, text.length - String(factsResult?.text || '').length),
        };
        baselineFactsCache.set(state, info);
        return info;
    }

    function syncGraphFunnelBudget(state, budget, plan) {
        const funnel = state?.vectorMemory?.lastGraphFunnel;
        if (!funnel || typeof funnel !== 'object') return;
        const isGraphItem = item => Number(item?.graphScore || 0) > 0 || item?.graphRelation === true;
        if (!Number.isInteger(funnel.preBudgetInjectedCount)) {
            funnel.preBudgetInjectedCount = Number(funnel.injectedCount || 0);
        }
        if (!Number.isInteger(funnel.preBudgetDroppedByBudgetCount)) {
            funnel.preBudgetDroppedByBudgetCount = Number(funnel.droppedByBudgetCount || 0);
        }
        const omittedHits = Array.isArray(plan?.omittedVectorHits) ? plan.omittedVectorHits : [];
        const keptHits = Array.isArray(plan?.keptVectorHits) ? plan.keptVectorHits : null;
        const budgetDroppedGraphCount = omittedHits.filter(isGraphItem).length;
        const finalInjectedGraphCount = keptHits
            ? keptHits.filter(isGraphItem).length
            : (budget.actualVectorCount === 0 ? 0 : Math.max(0, funnel.preBudgetInjectedCount - budgetDroppedGraphCount));
        const totalDroppedByBudget = funnel.preBudgetDroppedByBudgetCount + budgetDroppedGraphCount;
        const groupCount = Number(funnel.groupKeptCount || 0);
        const hitCount = Number(funnel.graphHitCount || 0);
        const groupInjectionRate = groupCount > 0 ? Number((finalInjectedGraphCount / groupCount).toFixed(3)) : 0;
        funnel.budgetDroppedVectorCount = Number(budget.omittedVectorCount || 0);
        funnel.budgetDroppedGraphCount = budgetDroppedGraphCount;
        funnel.finalInjectedVectorCount = Number(budget.actualVectorCount || 0);
        funnel.finalInjectedGraphCount = finalInjectedGraphCount;
        funnel.injectedCount = finalInjectedGraphCount;
        funnel.droppedByBudgetCount = totalDroppedByBudget;
        funnel.groupInjectionRate = groupInjectionRate;
        funnel.injectionRate = groupInjectionRate;
        funnel.recordInjectionRate = hitCount > 0 ? Number((finalInjectedGraphCount / hitCount).toFixed(3)) : 0;
        funnel.budgetDropRate = groupCount > 0 ? Number((totalDroppedByBudget / groupCount).toFixed(3)) : 0;
    }

    /**
     * Pure, acyclic summary-retention plan shared with `send-trim` and `vector-memory-service`.
     * - `forVectorIndex: true` excludes volatile per-round recall hits so running recall never mutates the index signature,
     *   while still exposing summaries omitted by `memoryBudgetChars` or `stageOnDemand` to vector indexing.
     * - `forVectorIndex: false` reuses the latest round plan when valid so `send-trim` never skips floors whose covering
     *   summary was omitted by `memoryBudgetChars`.
     */
    function getActiveSummaryPlan(state = ensureState(), { forVectorIndex = false } = {}) {
        const enabled = state.injection?.enabled !== false;
        const memoryBudget = Number(state.injection?.memoryBudgetChars) > 0 ? Number(state.injection.memoryBudgetChars) : 0;
        const template = String(state.injection?.template || defaultInjectionTemplate);
        const candidates = collectSummaryCandidates(state, { recallReady: forVectorIndex ? null : isRecallReady(state) });
        const onDemandStageHashes = new Set(candidates.stagePlan.onDemand.map(item => item.hash).filter(Boolean));
        if (!enabled) {
            return {
                enabled: false,
                keptEpicHashes: new Set(),
                keptStageHashes: new Set(),
                keptStoryHashes: new Set(),
                keptSummaryHashes: new Set(),
                omittedHashes: new Set(),
                onDemandStageHashes,
                onDemandNow: false,
                signature: `off|${candidates.graph.signature}`,
            };
        }
        const hitsKey = !forVectorIndex && state.vectorMemory?.enabled
            ? `${state.vectorMemory.lastHits?.length || 0}:${Number(state.vectorMemory.estimatedChars || 0)}`
            : 'novec';
        const cacheKey = `${candidates.graph.signature}|${memoryBudget}|${template}|${state.facts?.revision ?? 0}|${candidates.onDemandNow ? 1 : 0}|${hitsKey}`;
        if (!forVectorIndex) {
            const cachedRound = lastRoundPlanCache.get(state);
            if (cachedRound?.key === cacheKey) return cachedRound.value;
        }
        const timeText = storyTimeContext(state);
        const baselineFacts = getBaselineFactsInfo(state, candidates, timeText);
        const factsChars = baselineFacts.chars;
        const vectorPlaceholderChars = !forVectorIndex && state.vectorMemory?.enabled
            ? Math.max(0, Number(state.vectorMemory.estimatedChars || 0))
            : 0;
        const planned = planMemoryBudget({
            enabled: true,
            memoryBudget,
            template,
            fallbackTemplate: defaultInjectionTemplate,
            epicBlocks: candidates.activeEpicBlocks,
            stageBlocks: candidates.activeStageBlocks,
            storyBlocks: candidates.storyBlocks,
            stageIndex: candidates.stageIndex,
            timeText,
            factsText: factsChars > 0 ? 'x'.repeat(factsChars) : '',
            vectorText: vectorPlaceholderChars > 0 ? 'v'.repeat(vectorPlaceholderChars) : '',
            vectorHits: null,
            shrinkFacts: factsChars > 0
                ? targetWrappedChars => buildFactsSection(state, {
                    graph: candidates.graph,
                    coveredStories: candidates.coveredStories,
                    shouldInjectStory: candidates.shouldInjectStory,
                    floorHits: [],
                    skippedFloors: new Set(),
                    clockTime: timeText,
                    previewOnly: true,
                    budgetCharsOverride: Math.max(80, Math.floor(targetWrappedChars) - baselineFacts.wrapperOverhead),
                }).text
                : null,
            formatEpic: item => `## ${getMultiSummaryLabel(item)}\n${item.content}`,
        });
        const summaryPlan = {
            enabled: true,
            keptEpicHashes: planned.plan.keptEpicHashes,
            keptStageHashes: planned.plan.keptStageHashes,
            keptStoryHashes: planned.plan.keptStoryHashes,
            keptSummaryHashes: planned.plan.keptSummaryHashes,
            omittedHashes: planned.plan.omittedHashes,
            onDemandStageHashes,
            onDemandNow: candidates.onDemandNow,
            signature: `${cacheKey}|kept:${[...planned.plan.keptSummaryHashes].sort().join(',')}`,
        };
        if (!forVectorIndex) {
            lastRoundPlanCache.set(state, { key: cacheKey, value: summaryPlan });
        }
        return summaryPlan;
    }

    function getLastBudget(state = ensureState()) {
        return lastBudgetCache.get(state) || null;
    }

    function getLastInjectedVectorHits(state = ensureState()) {
        return lastInjectedVectorHitsCache.has(state) ? lastInjectedVectorHitsCache.get(state) : null;
    }

    function updateInjectionFromSummaries() {
        const state = ensureState();
        const { memory } = getInjectionMemoryParts(state);
        state.generatedMemory = memory;
        syncInjection();
    }
    
    function getInjectionMemoryParts(state = ensureState()) {
        // Recall first: rendering it may find the saved hits out of date, and then it did not work this round.
        const vectorSection = renderVectorMemorySection?.(state) || '';
        const candidates = collectSummaryCandidates(state, { recallReady: isRecallReady(state) });
        const {
            graph,
            coveredStories,
            activeEpicBlocks,
            stagePlan,
            onDemandNow,
            activeStageBlocks,
            stageIndex,
            shouldInjectStory,
            storyBlocks,
        } = candidates;
        const memoryBudget = Number(state.injection?.memoryBudgetChars) > 0 ? Number(state.injection.memoryBudgetChars) : 0;
        const template = String(state.injection?.template || defaultInjectionTemplate);
        const inlineValues = getInlinePromptValues(state);
        const timeText = storyTimeContext(state);
        const skippedFloors = getSkippedFloorIds?.(state) || new Set();
        // A chapter that came with a recalled floor is context: it does not name cards or point at every 线索 in it.
        const floorHits = state.vectorMemory?.enabled ? (state.vectorMemory.lastHits || []).filter(hit => hit.recallTier !== 'event') : [];
        const { text: factsText, factsDepth, factsResult } = buildFactsSection(state, {
            graph,
            coveredStories,
            shouldInjectStory,
            floorHits,
            skippedFloors,
            clockTime: timeText,
            previewOnly: false,
        });
        const factsWrapperOverhead = Math.max(0, factsText.length - String(factsResult?.text || '').length);
        const shrinkFacts = factsText
            ? targetWrappedChars => {
                const innerBudget = Math.max(80, Math.floor(targetWrappedChars) - factsWrapperOverhead);
                return buildFactsSection(state, {
                    graph,
                    coveredStories,
                    shouldInjectStory,
                    floorHits,
                    skippedFloors,
                    clockTime: timeText,
                    previewOnly: false,
                    budgetCharsOverride: innerBudget,
                }).text;
            }
            : null;

        const planned = planMemoryBudget({
            enabled: state.injection?.enabled !== false,
            memoryBudget,
            template,
            fallbackTemplate: defaultInjectionTemplate,
            epicBlocks: activeEpicBlocks,
            stageBlocks: activeStageBlocks,
            storyBlocks,
            stageIndex,
            timeText,
            factsText,
            vectorText: vectorSection,
            vectorHits: vectorSection && state.vectorMemory?.enabled ? (state.vectorMemory.lastHits || null) : null,
            maxSummaryRecall: state.vectorMemory?.maxSummaryRecall,
            shrinkFacts,
            formatEpic: item => `## ${getMultiSummaryLabel(item)}\n${item.content}`,
        });

        const { memory, sources, budget, plan } = planned;
        if (state.vectorMemory?.enabled) {
            syncGraphFunnelBudget(state, budget, plan);
            const keptHits = Array.isArray(plan.keptVectorHits) ? plan.keptVectorHits : [];
            lastInjectedVectorHitsCache.set(state, keptHits);
            const prevDisplay = state.vectorMemory.lastDisplayRecall;
            // Even a search with zero hits may have ordinary summaries. Preserve the last report after reply cleanup.
            const freshEmptySearch = prevDisplay?.diagnostics?.selected === 0
                && prevDisplay.diagnostics.ordinarySummaries === undefined && !prevDisplay.hits?.length;
            if (vectorSection || freshEmptySearch) {
                state.vectorMemory.lastDisplayRecall = {
                    hits: keptHits.map(hit => ({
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
                        preview: hit.preview || '',
                        text: hit.text || '',
                        ...recallDisplayDetails(hit),
                        matchedTerms: Array.isArray(hit.matchedTerms) ? hit.matchedTerms.slice(0, 8) : [],
                        matchedKeywords: Array.isArray(hit.matchedKeywords) ? hit.matchedKeywords.slice(0, 8) : [],
                        decisionReason: hit.decisionReason || '',
                        recallTier: hit.recallTier || '',
                        ...(hit.budgetFallbackFromFull ? { budgetFallbackFromFull: true } : {}),
                        ...(hit.isFactMilestone ? { isFactMilestone: true, immutable: !!hit.immutable } : {}),
                    })),
                    query: String(state.vectorMemory.lastRecallQuery || prevDisplay?.query || ''),
                    rewriteIntent: String(state.vectorMemory.lastRewriteIntent || prevDisplay?.rewriteIntent || ''),
                    diagnostics: prevDisplay?.diagnostics ? {
                        ...prevDisplay.diagnostics,
                        ordinarySummaries: plan.keptStoryBlocks.length,
                        omittedOrdinarySummaries: plan.omittedStoryBlocks.length,
                    } : null,
                    graphFunnel: state.vectorMemory.lastGraphFunnel ? { ...state.vectorMemory.lastGraphFunnel } : (prevDisplay?.graphFunnel || null),
                    skippedReason: String(state.vectorMemory.lastRecallSkippedReason || ''),
                    at: String(state.vectorMemory.lastRecallAt || prevDisplay?.at || ''),
                    ...(prevDisplay?.reused ? { reused: true } : {}),
                };
            }
        } else {
            lastInjectedVectorHitsCache.delete(state);
        }
        const onDemandStageHashes = new Set(stagePlan.onDemand.map(item => item.hash).filter(Boolean));
        const hitsKey = state.vectorMemory?.enabled
            ? `${state.vectorMemory.lastHits?.length || 0}:${Number(state.vectorMemory.estimatedChars || 0)}`
            : 'novec';
        const cacheKey = `${graph.signature}|${memoryBudget}|${template}|${state.facts?.revision ?? 0}|${onDemandNow ? 1 : 0}|${hitsKey}`;
        lastRoundPlanCache.set(state, {
            key: cacheKey,
            value: {
                enabled: state.injection?.enabled !== false,
                keptEpicHashes: plan.keptEpicHashes,
                keptStageHashes: plan.keptStageHashes,
                keptStoryHashes: plan.keptStoryHashes,
                keptSummaryHashes: plan.keptSummaryHashes,
                omittedHashes: plan.omittedHashes,
                onDemandStageHashes,
                onDemandNow,
                signature: `${cacheKey}|kept:${[...plan.keptSummaryHashes].sort().join(',')}`,
            },
        });
        lastBudgetCache.set(state, budget);

        const savedSummaries = (state.stageSummaries?.length || 0) + (state.epicSummaries?.length || 0);
        const overflowHint = budget.exceeded
            ? ` 当前核心记忆与模板共 ${budget.renderedChars} 字，已超出总预算上限 ${budget.limit} 字（高优先级事实卡与时间层未强裁）。`
            : '';
        const diagnostic = state.injection?.enabled === false ? '长期记忆注入已关闭。'
            : memory || sources.facts ? `当前有效记忆已组装；是否进入模型上下文，以“查看上一轮”核对为准。${overflowHint}`
            : savedSummaries ? `已有 ${savedSummaries} 条阶段／多次总结，但没有有效可选内容。请到“总结”页查看来源失效、空内容或覆盖状态；无需先删除总结。`
            : !shouldInjectStory && state.storySummaries?.length ? '摘要写在回复里时不单独注入普通摘要；当前没有有效的阶段／多次总结。'
            : '当前没有可注入的记忆内容。';
    
        return {
            memory, diagnostic,
            sources,
            factsDepth,
            inlineValues,
            budget,
            plan: {
                ...plan,
                onDemandStageHashes,
                onDemandNow,
            },
            stats: {
                epic: plan.keptEpicBlocks.length,
                stage: plan.keptStageBlocks.length,
                story: plan.keptStoryBlocks.length,
                vector: budget.actualVectorCount,
                facts: sources.facts ? 1 : 0,
            },
        };
    }
    
    function syncInjection() {
        const state = ensureState();
        const parts = getInjectionMemoryParts(state);
        state.generatedMemory = parts.memory;
        const content = renderInjectionContent(state, parts);
        state.injection.content = content;
        const value = state.injection.enabled ? content : '';
        const role = Number(state.injection.role ?? extensionPromptRoles.SYSTEM);
        setExtensionPrompt(
            injectionKey,
            value,
            extensionPromptTypes.IN_CHAT,
            Number(state.injection.depth ?? defaultState.injection.depth),
            false,
            role,
        );
        // 剧情事实 sits right before the unconsolidated sent messages (or at fixed injectDepth when auto-depth is off),
        // so its snapshot precedes newer summaries and chat turns without duplicating or overriding them.
        setExtensionPrompt(
            `${injectionKey}_facts`,
            state.injection.enabled ? parts.sources.facts : '',
            extensionPromptTypes.IN_CHAT,
            Number(parts.factsDepth ?? state.facts?.settings?.injectDepth ?? 2),
            false,
            role,
        );
        syncInlineGenerationPrompts(state, parts);
    }
    
    // For the injection page: what the chapters are doing this round, and what turning this on would do.
    function getStageOnDemandStatus(state = ensureState()) {
        const covered = getActiveCoveredStageHashes?.(state) || new Set();
        const stages = stagesForInjection(state, getStageMemoryBlocks?.(state) || [], covered);
        const chars = list => list.reduce((sum, item) => sum + String(item.content || '').length, 0).toLocaleString('en-US');
        const count = recentStageCount(state);
        if (state.injection?.stageOnDemand !== true) {
            const preview = planStageInjection({ ...state, injection: { ...state.injection, stageOnDemand: true }, vectorMemory: { ...state.vectorMemory, enabled: true, embeddingProvider: 'custom-openai' } }, stages);
            return preview.onDemand.length
                ? `现在 ${stages.length} 段全部常驻，约 ${chars(stages)} 字。打开后常驻最近 ${count} 段，约 ${chars(preview.always)} 字，更早的 ${preview.onDemand.length} 段靠向量召回。`
                : `现在 ${stages.length} 段都常驻。段数超过 ${count} 段后，打开这个可以只留最近几段。`;
        }
        if (!stageOnDemandConfigured(state)) {
            return state.vectorMemory?.enabled ? '要接上向量记忆的嵌入接口才生效，本地哈希向量只认相同的字词。现在阶段总结全部常驻。'
                : '要打开向量记忆并接上嵌入接口才生效。现在阶段总结全部常驻。';
        }
        const plan = planStageInjection(state, stages);
        if (!plan.onDemand.length) return `阶段总结没超过 ${count} 段，都常驻。`;
        if (!isRecallReady(state)) return `索引还没就绪，或者这一轮召回没成功，这一轮 ${stages.length} 段全部带上了。`;
        const waiting = new Set(plan.onDemand.map(item => item.hash));
        const activeHits = lastInjectedVectorHitsCache.has(state)
            ? (lastInjectedVectorHitsCache.get(state) || [])
            : (state.vectorMemory?.lastHits || []);
        const brought = new Set(activeHits.filter(hit => waiting.has(hit.memoryHash)).map(hit => hit.memoryHash)).size;
        return `常驻最近 ${plan.always.length} 段，更早的 ${plan.onDemand.length} 段按需带上，这一轮带上了 ${brought} 段。`;
    }

    function renderInlinePrompt(template, state = ensureState()) {
        return String(template || '')
    }
    
    // On the first reply the 开场白 is still unrecorded; ask for it in the same reply instead of a request of its own.
    function withOpeningNote(value, part, state = ensureState()) {
        if (!value || !getChat || !isFirstReplyTurn(getChat())) return value;
        if (part === '摘要') {
            const floors = openingFloors(getChat());
            if ((state.blocks || []).some(block => floors.includes(block.messageId) && block.sourceKind !== 'raw' && !block.isGeneratedSummary)) return value;
        }
        return value + '\n\n' + openingNote(part);
    }

    function getInlinePromptValues(state) {
        const summaryValue = state.inlineGeneration?.summaryEnabled
            ? withOpeningNote(renderInlinePrompt(state.inlineGeneration.summaryPrompt || defaultInlineSummaryPrompt, state), '摘要', state)
            : '';
        return { summaryValue, tableValue: '' };
    }

    function syncInlineGenerationPrompts(state = ensureState(), parts = getInjectionMemoryParts(state)) {
        const depth = Math.max(0, Number(state.inlineGeneration?.depth ?? 1));
        const role = Number(state.inlineGeneration?.role ?? extensionPromptRoles.SYSTEM);
        const { summaryValue, tableValue } = parts.inlineValues || getInlinePromptValues(state);
        // Cleared every time: older versions injected 剧情状态 upkeep and table instructions under these keys.
        const rpPrompt = '';
        setExtensionPrompt(inlinePromptKeys.RP_STATE || 'bakemono-rp-state-maintenance', rpPrompt, extensionPromptTypes.IN_CHAT, depth, false, role);
        setExtensionPrompt(inlinePromptKeys.SUMMARY, summaryValue, extensionPromptTypes.IN_CHAT, depth, false, role);
        setExtensionPrompt(inlinePromptKeys.TABLE, tableValue, extensionPromptTypes.IN_CHAT, depth, false, role);
    }
    
    function renderInjectionContent(state = ensureState(), parts = getInjectionMemoryParts(state)) {
        const template = String(state.injection.template || defaultInjectionTemplate);
        return renderInjectionTemplate(parts.memory || '', template, defaultInjectionTemplate);
    }

    // What the pages show and count: both blocks. A preview passes only the memory it renders.
    function renderInjectionDisplay(state = ensureState(), parts = getInjectionMemoryParts(state)) {
        const facts = (parts.sources ? parts : getInjectionMemoryParts(state)).sources.facts;
        return [renderInjectionContent(state, parts), facts].filter(Boolean).join('\n\n');
    }

    return {
        getInjectionMemoryParts,
        getActiveSummaryPlan,
        getLastBudget,
        getLastInjectedVectorHits,
        renderInjectionContent,
        renderInjectionDisplay,
        getStageOnDemandStatus,
        renderInlinePrompt,
        syncInjection,
        syncInlineGenerationPrompts,
        updateInjectionFromSummaries,
    };
}

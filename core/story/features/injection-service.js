import { isMemoryCurrent, storyTimeContext, refreshMemoryLinks, activeStoryCoverage } from '../memory/story-state.js';
import { resolveSummaryGraph, getSummaryStatus, summarySourceFloors } from '../memory/summary-provenance.js';
import { buildSourceValidityScope, collectSummaryDeclaredFloors } from '../memory/source-validity.js';
import { isFirstReplyTurn, openingFloors, openingNote } from '../shared/opening.js';
import { recallText } from '../facts/recall.js';
import { wrapFactsInjection } from '../facts/injection.js';
import { resolveFactsInjectDepth } from '../facts/model.js';
import { deriveSceneFrame } from '../facts/scene-frame.js';
import { planStageInjection, stagesForInjection, recentStageCount, stageIndexLine, stageOnDemandConfigured } from '../memory/stage-on-demand.js';
import { planMemoryBudget } from '../memory/injection-plan.js';
import { matchesVerbatimAnchorText } from '../delivery/memory-expression.js';
import { recallDisplayDetails } from '../vector/recall-plan.js';
import {
    buildGranularEpistemicState,
    computeForbiddenFloorsForPerspective,
    filterFactsForPerspective,
    filterSummariesForPerspective,
    prepareTemporallyConsistentFacts,
    projectEpistemicStateForPerspective,
} from '../temporal/index.js';
import { isRestrictedPerspective, perspectiveCacheKey, resolveExplicitPerspective, resolvePerspectivePeople } from '../shared/entity-match.js';
import { normalizeInjectionDepth } from '../shared/injection-template.js';
import { hasActiveEconomyState, renderEconomyFactsSummary, replayEconomyLedger } from '../economy/index.js';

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
    getExcludeMessageId = () => null,
    getChatIdentity = () => '',
    getEconomyMvuSnapshot = null,
    onVectorHitsBudgeted = null,
} = {}) {
    const baselineFactsCache = new WeakMap();
    const lastRoundPlanCache = new WeakMap();
    const lastBudgetCache = new WeakMap();
    const lastInjectedVectorHitsCache = new WeakMap();

    function buildValidityScope(state, graph = null, { respectActiveExclude = true, excludeMessageId = undefined } = {}) {
        const chat = getChat?.() || [];
        const resolvedExclude = excludeMessageId !== undefined
            ? excludeMessageId
            : (respectActiveExclude ? (getExcludeMessageId?.() ?? null) : null);
        return buildSourceValidityScope({
            state,
            chat,
            chatIdentity: getChatIdentity?.() || '',
            excludeMessageId: resolvedExclude,
            summaryGraph: graph,
        });
    }

    function collectSummaryCandidates(state, { recallReady = null, respectActiveExclude = true, excludeMessageId = undefined } = {}) {
        if (getChat && state.chronicle) refreshMemoryLinks(state, getChat());
        const graph = resolveSummaryGraph(state);
        const scope = buildValidityScope(state, graph, { respectActiveExclude, excludeMessageId });
        const rawCoveredStories = activeStoryCoverage(state);
        const activeEpicBlocks = (getActiveEpicMemoryBlocks?.(state) || []).filter(item => scope.isSummaryValidForUse(item));
        const epicCoveredStageHashes = getActiveCoveredStageHashes?.(state) || new Set();
        const stageBlocks = stagesForInjection(state, getStageMemoryBlocks?.(state, graph) || [], epicCoveredStageHashes)
            .filter(item => scope.isSummaryValidForUse(item));
        // Only mask underlying story summaries when their covering stage/epic actually survived validity checks,
        // preventing a memory blackout if a stage summary is rejected while its in-range stories are still valid.
        const coveredStories = new Set();
        if (rawCoveredStories.size) {
            const validUpperKeys = new Set();
            for (const upper of [...activeEpicBlocks, ...stageBlocks]) {
                if (upper?.id) validUpperKeys.add(upper.id);
                if (upper?.hash) {
                    const matched = (graph?.byHash?.get(upper.hash) || []);
                    for (const n of matched) if (n?.key) validUpperKeys.add(n.key);
                }
            }
            const reachesValidUpper = startKey => {
                if (!startKey) return false;
                const stack = [startKey];
                const seen = new Set();
                while (stack.length) {
                    const cur = stack.pop();
                    if (seen.has(cur)) continue;
                    seen.add(cur);
                    if (validUpperKeys.has(cur)) return true;
                    for (const parentKey of graph?.coveredBy?.get(cur) || []) {
                        if (!seen.has(parentKey)) stack.push(parentKey);
                    }
                }
                return false;
            };
            for (const story of state.storySummaries || []) {
                if (!story?.hash || !rawCoveredStories.has(story.hash)) continue;
                const storyKey = story.id
                    || (graph?.nodes || []).find(n => n.type === 'story' && n.hash === story.hash)?.key
                    || `story:${story.hash}`;
                if (reachesValidUpper(storyKey)) coveredStories.add(story.hash);
            }
        }
        const stagePlan = planStageInjection(state, stageBlocks);
        const onDemandNow = recallReady === null
            ? (stagePlan.onDemand.length > 0)
            : (stagePlan.onDemand.length > 0 && !!recallReady);
        const activeStageBlocks = onDemandNow ? stagePlan.always : stageBlocks;
        const stageIndex = onDemandNow ? stageIndexLine(stagePlan.onDemand) : '';
        const shouldInjectStory = state.memoryStrategy === memoryStrategies?.GENERIC;
        const storyBlocks = (state.storySummaries || [])
            .filter(item => shouldInjectStory || item?.carriedOver || item?.metadata?.carriedOver || item?.externalImport || item?.metadata?.externalImport)
            .filter(item => isMemoryCurrent(state, item, graph) && scope.isSummaryValidForUse(item))
            .filter(item => !coveredStories.has(item.hash));
        return {
            graph,
            scope,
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

    function buildFactsSection(state, { graph = null, scope = null, coveredStories, shouldInjectStory, floorHits = [], skippedFloors = new Set(), clockTime = '', previewOnly = false, budgetCharsOverride = null } = {}) {
        if (state.injection?.enabled === false) return { text: '', factsDepth: Number(state.facts?.settings?.injectDepth ?? 2), factsResult: null };
        const recentFloors = Math.max(1, Number(state.facts?.settings?.recentFloors) || 6);
        const rawMessages = getChat?.() || [];
        const activeScope = scope || buildValidityScope(state, graph);
        const excludedId = activeScope.excludeMessageId;
        const messages = excludedId !== null
            ? rawMessages.slice(0, excludedId)
            : rawMessages;
        const factsDepth = resolveFactsInjectDepth(state.facts, messages, { skippedFloors });
        const join = list => list.map(message => String(message?.mes || '')).join('\n');
        const lookback = Math.max(recentFloors, Math.min(factsDepth, 16));
        const userName = String(getUserName?.() || [...messages].reverse().find(m => m?.is_user && typeof m.name === 'string' && m.name.trim())?.name || '').trim();
        const minSceneFloor = Math.max(0, messages.length - 12);
        const summaryGraph = graph || activeScope.summaryGraph || resolveSummaryGraph(state);
        const recentSceneSummaries = [...(state.storySummaries || []), ...(state.blocks || []).filter(block => !block?.isGeneratedSummary)]
            .map(item => {
                if (!item?.content || item?.carriedOver || item?.metadata?.carriedOver || item?.externalImport || item?.metadata?.externalImport) return null;
                const status = summaryGraph ? getSummaryStatus(state, item, summaryGraph) : null;
                if (status && (!status.valid || status.driftCode === 'source_missing')) return null;
                const declared = collectSummaryDeclaredFloors(state, item, summaryGraph);
                if (declared.maxFloor !== null && declared.maxFloor > activeScope.effectiveMaxFloor) return null;
                const resolvedFloors = summaryGraph ? summarySourceFloors(state, item, summaryGraph) : [];
                const rawFloors = [...(Array.isArray(item?.sourceMessageIds) ? item.sourceMessageIds : []), item?.messageId]
                    .filter(v => v !== null && v !== undefined && v !== '' && typeof v !== 'boolean')
                    .map(Number)
                    .filter(Number.isInteger);
                const floors = resolvedFloors.length ? resolvedFloors : (declared.floors.length ? declared.floors : rawFloors);
                if (!floors.length) return null;
                const floorEnd = Math.max(...floors);
                if (floorEnd < minSceneFloor || floorEnd >= messages.length || !messages[floorEnd]) return null;
                if (excludedId !== null && (floors.includes(excludedId) || declared.explicitFloors.has(excludedId))) return null;
                if (!activeScope.includeHidden) {
                    if (floors.some(fl => rawMessages[fl]?.is_system === true)) return null;
                    if (declared.floors.some(fl => rawMessages[fl]?.is_system === true)) return null;
                    if (!declared.floors.length && declared.minFloor !== null && declared.maxFloor !== null) {
                        for (let fl = declared.minFloor; fl <= Math.min(declared.maxFloor, activeScope.effectiveMaxFloor); fl++) {
                            if (rawMessages[fl]?.is_system === true) return null;
                        }
                    }
                }
                return { floorEnd, floors, content: item.content, drifted: Boolean(status?.drift) };
            })
            .filter(Boolean);
        const rawScopedFacts = activeScope.buildScopedFactsState(state.facts);
        const validFloorHits = (floorHits || []).filter(hit => activeScope.validateRecallRecord(hit, { allowRecent: true }).valid);
        const explicitPov = resolveExplicitPerspective(state);
        const rawPovObj = state?.vectorMemory?.temporalPerspective || state?.vectorMemory?.perspective || state?.perspective;
        const includeOmniscientBoundaries = Boolean(
            !explicitPov && (
                state?.vectorMemory?.includeOmniscientBoundaries === true
                || (rawPovObj && typeof rawPovObj === 'object' && rawPovObj.mode === 'omniscient' && rawPovObj.annotateBoundaries === true)
            ),
        );
        const povPeopleInfo = isRestrictedPerspective(explicitPov)
            ? resolvePerspectivePeople(rawScopedFacts, explicitPov)
            : null;
        const povFloorAudit = isRestrictedPerspective(explicitPov)
            ? computeForbiddenFloorsForPerspective(messages, explicitPov, {
                knownPeople: povPeopleInfo?.knownPeople || [],
                povAliases: povPeopleInfo?.povAliases || [],
                scopedFacts: rawScopedFacts,
                scope: activeScope,
            })
            : null;
        const forbiddenFloors = povFloorAudit?.forbiddenFloors || null;
        const redactedFloors = povFloorAudit?.redactedFloors || null;
        const epistemicState = (isRestrictedPerspective(explicitPov) || includeOmniscientBoundaries)
            ? buildGranularEpistemicState({
                chat: messages,
                scope: activeScope,
                scopedFacts: rawScopedFacts,
                summaryOverlay: state.summaryOverlay || null,
                knownPeople: povPeopleInfo?.knownPeople || [],
            })
            : null;
        const scopedFacts = state.vectorMemory?.temporalResolutionEnabled === true
            ? prepareTemporallyConsistentFacts(rawScopedFacts, {
                recalledHits: validFloorHits,
                perspective: explicitPov,
                scope: activeScope,
                chat: messages,
                forbiddenFloors,
                epistemicState,
            })
            : (isRestrictedPerspective(explicitPov)
                ? filterFactsForPerspective(rawScopedFacts, explicitPov, {
                    forbiddenFloors,
                    epistemicState,
                    chat: messages,
                    scope: activeScope,
                })
                : rawScopedFacts);
        const epistemicProjection = epistemicState
            ? projectEpistemicStateForPerspective(epistemicState, explicitPov, {
                scopedFacts: rawScopedFacts,
                includeOmniscientBoundaries,
            })
            : null;
        const isRestrictedScenePov = isRestrictedPerspective(explicitPov);
        const sceneExcludedFloors = new Set(forbiddenFloors || []);
        if (isRestrictedScenePov && epistemicState?.unsentComms?.length) {
            const allowedUnsentFloors = new Set(
                (epistemicProjection?.unsentComms || []).map(u => u?.floor).filter(Number.isInteger),
            );
            for (const uc of epistemicState.unsentComms) {
                if (Number.isInteger(uc?.floor) && !allowedUnsentFloors.has(uc.floor)) {
                    sceneExcludedFloors.add(uc.floor);
                }
            }
        }
        const sceneMessages = isRestrictedScenePov
            ? messages.map((msg, fl) => {
                if (!msg) return msg;
                if (sceneExcludedFloors.has(fl)) return { ...msg, mes: '' };
                if (redactedFloors?.has(fl)) return { ...msg, mes: redactedFloors.get(fl) };
                return msg;
            })
            : messages;
        const safeRecentSceneSummaries = isRestrictedScenePov
            ? recentSceneSummaries.filter(item => {
                if (sceneExcludedFloors.has(item.floorEnd)) return false;
                if (Array.isArray(item.floors) && item.floors.some(fl => sceneExcludedFloors.has(fl))) return false;
                return true;
            })
            : recentSceneSummaries;
        const sceneFrame = scopedFacts?.settings?.enabled === false ? null : deriveSceneFrame({
            chat: sceneMessages,
            summaries: safeRecentSceneSummaries,
            facts: scopedFacts,
            userName,
            clockTime,
            lookbackFloors: Math.min(8, Math.max(4, recentFloors)),
        });
        const recentParts = {
            scene: join(sceneMessages.slice(-2)),
            recent: join(sceneMessages.slice(-lookback)),
            recalled: recallText(validFloorHits),
            recalledFloors: [...new Set(validFloorHits.flatMap(hit => (
                Array.isArray(hit.sourceFloors) && hit.sourceFloors.length
                    ? hit.sourceFloors.filter(Number.isInteger)
                    : (!hit.memoryHash && Number.isInteger(hit.messageId) ? [hit.messageId] : [])
            )))],
            coveredHashes: coveredStories,
            genericInjected: shouldInjectStory,
            factsDepth,
            scopedFacts,
            sourceValidityScope: activeScope,
            ...(previewOnly ? { previewOnly: true } : {}),
            ...(Number.isFinite(Number(budgetCharsOverride)) && Number(budgetCharsOverride) > 0
                ? { budgetCharsOverride: Math.floor(Number(budgetCharsOverride)) }
                : {}),
            ...(userName ? { userName } : {}),
            ...(sceneFrame?.hasSignal ? { sceneFrame } : {}),
        };
        const factsResult = renderFactsSection(state, recentParts);
        const hasCarriedCards = Array.isArray(scopedFacts?.cards) && scopedFacts.cards.some(card => card?.carriedOver === true);
        const baseFactsBody = String(factsResult?.text || '').trim();
        let ecoBlock = '';
        if (hasActiveEconomyState(state.economyLedger)) {
            const mvuSnap = typeof getEconomyMvuSnapshot === 'function' ? (getEconomyMvuSnapshot(messages) || null) : null;
            const isRestrictedPov = Boolean(explicitPov && explicitPov.mode !== 'omniscient');
            let ecoValidFloorsSet = null;
            if (isRestrictedPov && forbiddenFloors instanceof Set && forbiddenFloors.size > 0) {
                const maxFl = Number.isInteger(activeScope.effectiveMaxFloor)
                    ? Math.min(activeScope.effectiveMaxFloor, Math.max(-1, messages.length - 1))
                    : Math.max(-1, messages.length - 1);
                ecoValidFloorsSet = new Set();
                for (let fl = 0; fl <= maxFl; fl += 1) {
                    if (!forbiddenFloors.has(fl)) ecoValidFloorsSet.add(fl);
                }
            }
            const mvuFloorForbidden = Boolean(
                isRestrictedPov
                && forbiddenFloors instanceof Set
                && Number.isInteger(mvuSnap?.floor)
                && mvuSnap.floor >= 0
                && forbiddenFloors.has(mvuSnap.floor),
            );
            const ecoProjection = replayEconomyLedger(state.economyLedger, {
                asOfFloor: activeScope.effectiveMaxFloor,
                ...(ecoValidFloorsSet ? { validFloorsSet: ecoValidFloorsSet } : {}),
                liveChat: messages,
                chronicleSources: state.chronicle?.sources || null,
                chatScope: getChatIdentity?.() || state.economyLedger?.chatScope || '',
                mvuStatData: mvuFloorForbidden ? null : (mvuSnap?.statData || null),
                mvuParsedItems: mvuFloorForbidden ? null : (mvuSnap?.parsedItems || null),
                mvuAvailable: !mvuFloorForbidden && Boolean(mvuSnap?.available),
                mvuFloor: !mvuFloorForbidden && Number.isInteger(mvuSnap?.floor) ? mvuSnap.floor : -1,
            });
            const ecoBudget = Number.isFinite(Number(budgetCharsOverride)) && Number(budgetCharsOverride) > 0
                ? Math.max(160, Math.min(900, Math.floor(Number(budgetCharsOverride) * 0.6)))
                : 900;
            ecoBlock = renderEconomyFactsSummary(ecoProjection, {
                perspective: explicitPov,
                forbiddenFloors,
                maxChars: ecoBudget,
            }).trim();
        }
        const epBlock = epistemicProjection?.text ? String(epistemicProjection.text).trim() : '';
        const combinedFactsBody = [baseFactsBody, ecoBlock, epBlock].filter(Boolean).join('\n\n');
        const wrapped = wrapFactsInjection(combinedFactsBody, {
            asOfFloor: scopedFacts?.lastIntegratedFloor,
            hasBuffer: !!(factsResult?.plan?.buffered > 0),
            crossStage: Boolean(state.carriedCrossStage && hasCarriedCards),
            carriedFrom: String(state.carriedFromCardName || '').trim(),
        });
        return { text: wrapped, factsDepth, factsResult, epistemicProjection, forbiddenFloors };
    }

    function computeEconomyCacheKey(state, messages) {
        if (!hasActiveEconomyState(state?.economyLedger)) return 'eco0';
        const rev = Number(state.economyLedger.revision || 0);
        const activePending = (state.economyLedger.pending || []).filter(p => p?.status === 'pending');
        const pendTag = activePending.length ? `p${activePending.length}:${activePending.at(-1)?.id || ''}` : 'p0';
        const mvuSnap = typeof getEconomyMvuSnapshot === 'function' ? (getEconomyMvuSnapshot(messages) || null) : null;
        const mvuTag = mvuSnap?.signature || (mvuSnap?.available ? `mvu:${mvuSnap.floor ?? -1}` : 'nomvu');
        return `eco:${rev}:${pendTag}:${mvuTag}`;
    }

    function getBaselineFactsInfo(state, candidates, clockTime) {
        if (state.injection?.enabled === false) return { chars: 0, wrapperOverhead: 0 };
        const messages = getChat?.() || [];
        const recentTailKey = messages.slice(-8).map(m => `${m?.swipe_id ?? ''}:${String(m?.mes || '').length}:${String(m?.mes || '').slice(0, 24)}`).join(',');
        const explicitPov = resolveExplicitPerspective(state);
        const omniBoundFlag = state?.vectorMemory?.includeOmniscientBoundaries === true ? 'ob1' : 'ob0';
        const temporalKey = `${state.vectorMemory?.temporalResolutionEnabled === true ? 't1' : 't0'}:${perspectiveCacheKey(explicitPov)}:${omniBoundFlag}`;
        const guardKey = `${state.chatGuard?.highWaterLength || 0}:${state.chatGuard?.rollbackEvents?.length || 0}`;
        const ecoKey = computeEconomyCacheKey(state, messages);
        const key = `${state.facts?.revision ?? 0}|${state.facts?.settings?.enabled !== false}|${state.facts?.cards?.length || 0}|${messages.length}|${candidates?.graph?.signature || ''}|${candidates?.scope?.historyAnchor || ''}|${candidates?.scope?.cleaningKey || ''}|${candidates?.scope?.excludeMessageId ?? ''}|${guardKey}|${recentTailKey}|${clockTime}|${state.carriedCrossStage ? 1 : 0}|${state.carriedFromCardName || ''}|${temporalKey}|${ecoKey}`;
        const cached = baselineFactsCache.get(state);
        if (cached?.key === key) return cached;
        const { text, factsResult } = buildFactsSection(state, {
            graph: candidates?.graph || null,
            scope: candidates?.scope || null,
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

    function syncGraphFunnelBudget(state, budget, plan, sources = null) {
        const omittedHits = Array.isArray(plan?.omittedVectorHits) ? plan.omittedVectorHits : [];
        const keptHits = Array.isArray(plan?.keptVectorHits) ? plan.keptVectorHits : null;
        const deliveredHits = keptHits || [];
        const funnel = state?.vectorMemory?.lastGraphFunnel;
        if (funnel && typeof funnel === 'object') {
            const isGraphItem = item => Number(item?.graphScore || 0) > 0 || item?.graphRelation === true;
            if (!Number.isInteger(funnel.preBudgetInjectedCount)) {
                funnel.preBudgetInjectedCount = Number(funnel.injectedCount || 0);
            }
            if (!Number.isInteger(funnel.preBudgetDroppedByBudgetCount)) {
                funnel.preBudgetDroppedByBudgetCount = Number(funnel.droppedByBudgetCount || 0);
            }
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
            // Separately record post-budget delivered scene & PPR metrics so plan stats never mask budget drops.
            if (funnel.plannedSceneReadbackCount === undefined) {
                funnel.plannedSceneReadbackCount = Number(funnel.sceneReadbackCount || 0);
                funnel.plannedSceneExpandedFloorCount = Number(funnel.sceneExpandedFloorCount || 0);
                funnel.plannedSceneReadbackComplete = Boolean(funnel.sceneReadbackComplete);
                funnel.plannedSceneReadbackFloors = Array.isArray(funnel.sceneReadbackFloors) ? [...funnel.sceneReadbackFloors] : [];
                funnel.plannedPprExclusiveInjectedCount = Number(funnel.pprExclusiveInjectedCount || 0);
            }
            const deliveredScenes = deliveredHits.filter(h => h?.isSceneReadback);
            funnel.actualSceneReadbackCount = deliveredScenes.length;
            funnel.actualSceneExpandedFloorCount = deliveredScenes.reduce((sum, h) => sum + Math.max(0, (h.sourceFloors?.length || 1) - 1), 0);
            funnel.actualSceneReadbackComplete = deliveredScenes.some(h => h.sceneComplete === true);
            funnel.actualSceneReadbackFloors = deliveredScenes.flatMap(h => Array.isArray(h.sourceFloors) ? h.sourceFloors : []);
            funnel.actualPprExclusiveInjectedCount = deliveredHits.filter(h => h?.pprExclusive === true).length;
            funnel.sceneReadbackCount = funnel.actualSceneReadbackCount;
            funnel.sceneExpandedFloorCount = funnel.actualSceneExpandedFloorCount;
            funnel.sceneReadbackComplete = funnel.actualSceneReadbackComplete;
            funnel.sceneReadbackFloors = funnel.actualSceneReadbackFloors;
        }

        // Post-budget synchronization for Phase 2 Hierarchical Directory diagnostics.
        const hierDiag = state.vectorMemory?.lastHierarchyDiagnostics;
        if (hierDiag && typeof hierDiag === 'object') {
            const isHierItem = item => Number(item?.hierarchyScore || 0) > 0 || item?.hierarchyRelation === true || item?.hierarchyExclusive === true;
            const actualHier = deliveredHits.filter(isHierItem);
            const actualHierExcl = actualHier.filter(h => h?.hierarchyExclusive === true);
            const plannedHier = Number(hierDiag.plannedInjectedCount ?? actualHier.length);
            const budgetDroppedHier = Math.max(0, plannedHier - actualHier.length);
            hierDiag.actualInjectedCount = actualHier.length;
            hierDiag.actualExclusiveInjectedCount = actualHierExcl.length;
            hierDiag.budgetDroppedHierarchyCount = budgetDroppedHier;
            hierDiag.exclusiveContributionRate = deliveredHits.length > 0
                ? Number((actualHierExcl.length / deliveredHits.length).toFixed(3))
                : 0;
        }

        // Post-budget synchronization for Phase 3B Temporal Diagnostics so budget-dropped hits stay accurate.
        const tempDiag = state.vectorMemory?.lastTemporalDiagnostics;
        if (tempDiag && typeof tempDiag === 'object') {
            tempDiag.injectedTaggedCount = deliveredHits.filter(h => Boolean(h?.temporalTag)).length;
            tempDiag.injectedRoles = deliveredHits
                .filter(h => Boolean(h?.temporalRole))
                .map(h => ({
                    floor: Number.isInteger(Number(h.messageId)) ? Number(h.messageId) : null,
                    role: h.temporalRole,
                    tag: h.temporalTag || '',
                }));
        }

        // Post-budget synchronization for Phase 3C Adaptive Diagnostics.
        const adaptDiag = state.vectorMemory?.lastAdaptiveDiagnostics;
        if (adaptDiag && typeof adaptDiag === 'object') {
            adaptDiag.actualInjectedCount = deliveredHits.length;
            adaptDiag.actualInjectedChars = typeof sources?.vector === 'string'
                ? sources.vector.length
                : deliveredHits.reduce((sum, h) => sum + String(h?.text || '').length, 0);
            adaptDiag.budgetDroppedCount = Number(budget?.omittedVectorCount || 0);
            adaptDiag.totalMemoryChars = Number(budget?.renderedChars || 0);
            adaptDiag.memoryBudgetLimit = Number(budget?.limit || 0);
            if (Array.isArray(adaptDiag.selectedSummary)) {
                adaptDiag.selectedSummary = deliveredHits.slice(0, 8).map(h => ({
                    floor: Number.isInteger(Number(h.messageId)) ? Number(h.messageId) : null,
                    tier: h.isDerivedStateChain ? 'state_chain' : (h.isSceneReadback ? 'scene' : (h.recallTier || 'summary')),
                    title: h.title || '',
                    score: Number(h.rerankScore ?? h.score ?? 0),
                    reason: h.decisionReason || '',
                }));
            }
        }
    }

    /**
     * Pure, acyclic summary-retention plan shared with `send-trim` and `vector-memory-service`.
     * - `forVectorIndex: true` excludes volatile per-round recall hits so running recall never mutates the index signature,
     *   while still exposing summaries omitted by `memoryBudgetChars` or `stageOnDemand` to vector indexing.
     * - `forVectorIndex: false` reuses the latest round plan when valid so `send-trim` never skips floors whose covering
     *   summary was omitted by `memoryBudgetChars`.
     */
    function getActiveSummaryPlan(state = ensureState(), { forVectorIndex = false, excludeMessageId = undefined } = {}) {
        const enabled = state.injection?.enabled !== false;
        const memoryBudget = Number(state.injection?.memoryBudgetChars) > 0 ? Number(state.injection.memoryBudgetChars) : 0;
        const template = String(state.injection?.template || defaultInjectionTemplate);
        const candidates = collectSummaryCandidates(state, {
            recallReady: forVectorIndex ? null : isRecallReady(state),
            respectActiveExclude: !forVectorIndex,
            excludeMessageId: forVectorIndex ? (excludeMessageId ?? null) : excludeMessageId,
        });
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
        const explicitPov = resolveExplicitPerspective(state);
        const omniBoundFlag = state?.vectorMemory?.includeOmniscientBoundaries === true ? 'ob1' : 'ob0';
        const temporalKey = `${state.vectorMemory?.temporalResolutionEnabled === true ? 't1' : 't0'}:${perspectiveCacheKey(explicitPov)}:${omniBoundFlag}`;
        const guardKey = `${state.chatGuard?.highWaterLength || 0}:${state.chatGuard?.rollbackEvents?.length || 0}`;
        const cacheKey = `${candidates.graph.signature}|${candidates.scope?.historyAnchor || ''}|${candidates.scope?.cleaningKey || ''}|${candidates.scope?.excludeMessageId ?? ''}|${guardKey}|${memoryBudget}|${template}|${state.facts?.revision ?? 0}|${candidates.onDemandNow ? 1 : 0}|${hitsKey}|${temporalKey}`;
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
        const scopedFactsForPlanPov = isRestrictedPerspective(explicitPov) && candidates.scope ? candidates.scope.buildScopedFactsState(state.facts) : state.facts;
        const planPovPeople = isRestrictedPerspective(explicitPov) ? resolvePerspectivePeople(scopedFactsForPlanPov, explicitPov) : null;
        const liveChatForPlan = getChat?.() || [];
        const planForbiddenFloors = isRestrictedPerspective(explicitPov)
            ? computeForbiddenFloorsForPerspective(liveChatForPlan, explicitPov, {
                knownPeople: planPovPeople.knownPeople,
                povAliases: planPovPeople.povAliases,
                scopedFacts: scopedFactsForPlanPov,
                scope: candidates.scope,
            }).forbiddenFloors
            : null;
        const planEpicBlocks = isRestrictedPerspective(explicitPov)
            ? filterSummariesForPerspective(candidates.activeEpicBlocks, explicitPov, { knownPeople: planPovPeople.knownPeople, povAliases: planPovPeople.povAliases, chat: liveChatForPlan, forbiddenFloors: planForbiddenFloors, scopedFacts: scopedFactsForPlanPov })
            : candidates.activeEpicBlocks;
        const planStageBlocks = isRestrictedPerspective(explicitPov)
            ? filterSummariesForPerspective(candidates.activeStageBlocks, explicitPov, { knownPeople: planPovPeople.knownPeople, povAliases: planPovPeople.povAliases, chat: liveChatForPlan, forbiddenFloors: planForbiddenFloors, scopedFacts: scopedFactsForPlanPov })
            : candidates.activeStageBlocks;
        const planStoryBlocks = isRestrictedPerspective(explicitPov)
            ? filterSummariesForPerspective(candidates.storyBlocks, explicitPov, { knownPeople: planPovPeople.knownPeople, povAliases: planPovPeople.povAliases, chat: liveChatForPlan, forbiddenFloors: planForbiddenFloors, scopedFacts: scopedFactsForPlanPov })
            : candidates.storyBlocks;
        const planStageIndex = isRestrictedPerspective(explicitPov) && candidates.stageIndex
            ? filterSummariesForPerspective(String(candidates.stageIndex).split('\n'), explicitPov, { knownPeople: planPovPeople.knownPeople, povAliases: planPovPeople.povAliases, chat: liveChatForPlan, forbiddenFloors: planForbiddenFloors, scopedFacts: scopedFactsForPlanPov }).join('\n')
            : candidates.stageIndex;
        const planned = planMemoryBudget({
            enabled: true,
            memoryBudget,
            template,
            fallbackTemplate: defaultInjectionTemplate,
            epicBlocks: planEpicBlocks,
            stageBlocks: planStageBlocks,
            storyBlocks: planStoryBlocks,
            stageIndex: planStageIndex,
            timeText,
            factsText: factsChars > 0 ? 'x'.repeat(factsChars) : '',
            vectorText: vectorPlaceholderChars > 0 ? 'v'.repeat(vectorPlaceholderChars) : '',
            vectorHits: null,
            shrinkFacts: factsChars > 0
                ? targetWrappedChars => buildFactsSection(state, {
                    graph: candidates.graph,
                    scope: candidates.scope,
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
        let keptEpicHashes = planned.plan.keptEpicHashes;
        let keptStageHashes = planned.plan.keptStageHashes;
        let keptStoryHashes = planned.plan.keptStoryHashes;
        let keptSummaryHashes = planned.plan.keptSummaryHashes;
        let omittedHashes = planned.plan.omittedHashes;

        // Phase 4A (U2 Config #5 budget-boundary black-hole fix):
        // When computing which summaries may skip vector indexing (`forVectorIndex: true`) under a finite `memoryBudget`,
        // actual per-round vector recall will occupy up to `maxInjectChars` and trim `storyBlocks` (and older `stageBlocks`)
        // FIRST. Evaluate `storyBlocks` and non-newest `stageBlocks` against a static deterministic vector reserve so
        // budget-at-risk summaries ALWAYS stay indexed (never falling into a direct-trimmed & unindexed black hole!),
        // while final-stage render deduplication in `planMemoryBudget` guarantees zero duplicate injection!
        if (forVectorIndex && memoryBudget > 0 && state.vectorMemory?.enabled && (planStoryBlocks.length > 0 || planStageBlocks.length > 1)) {
            const configuredMaxVec = Number(state.vectorMemory?.maxInjectChars);
            const vectorReserveChars = Math.max(
                400,
                Number.isFinite(configuredMaxVec) && configuredMaxVec > 0 ? Math.floor(configuredMaxVec) : 2200,
            );
            const remainingAfterVector = memoryBudget - vectorReserveChars;
            let reservedStoryHashes = new Set();
            let reservedStageHashes = new Set();
            if (remainingAfterVector > 80) {
                const reservedPlan = planMemoryBudget({
                    enabled: true,
                    memoryBudget: remainingAfterVector,
                    template,
                    fallbackTemplate: defaultInjectionTemplate,
                    epicBlocks: planEpicBlocks,
                    stageBlocks: planStageBlocks,
                    storyBlocks: planStoryBlocks,
                    stageIndex: planStageIndex,
                    timeText,
                    factsText: factsChars > 0 ? 'x'.repeat(factsChars) : '',
                    vectorText: '',
                    vectorHits: null,
                    shrinkFacts: null,
                    formatEpic: item => `## ${getMultiSummaryLabel(item)}\n${item.content}`,
                });
                reservedStoryHashes = new Set(reservedPlan.plan.keptStoryHashes);
                reservedStageHashes = new Set(reservedPlan.plan.keptStageHashes);
            }
            keptStoryHashes = reservedStoryHashes;
            const newestStageHash = planStageBlocks.length ? planStageBlocks[planStageBlocks.length - 1]?.hash : null;
            keptStageHashes = reservedStageHashes;
            if (newestStageHash && planned.plan.keptStageHashes.has(newestStageHash)) {
                keptStageHashes.add(newestStageHash);
            }
            keptSummaryHashes = new Set([...keptEpicHashes, ...keptStageHashes, ...keptStoryHashes]);
            omittedHashes = new Set(
                [...planEpicBlocks, ...planStageBlocks, ...planStoryBlocks]
                    .map(item => item?.hash)
                    .filter(h => h && !keptSummaryHashes.has(h)),
            );
        }

        const summaryPlan = {
            enabled: true,
            keptEpicHashes,
            keptStageHashes,
            keptStoryHashes,
            keptSummaryHashes,
            omittedHashes,
            onDemandStageHashes,
            onDemandNow: candidates.onDemandNow,
            signature: `${cacheKey}|kept:${[...keptSummaryHashes].sort().join(',')}`,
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
            scope,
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
        const { text: factsText, factsDepth, factsResult, epistemicProjection, forbiddenFloors: factsForbiddenFloors } = buildFactsSection(state, {
            graph,
            scope,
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
                    scope,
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

        const activePov = resolveExplicitPerspective(state);
        const liveChatForPov = getChat?.() || [];
        const scopedFactsForPov = isRestrictedPerspective(activePov) && scope ? scope.buildScopedFactsState(state.facts) : state.facts;
        const { knownPeople: povKnownPeople, povAliases } = isRestrictedPerspective(activePov)
            ? resolvePerspectivePeople(scopedFactsForPov, activePov)
            : { knownPeople: [], povAliases: [] };
        const summaryForbiddenFloors = factsForbiddenFloors instanceof Set
            ? factsForbiddenFloors
            : (isRestrictedPerspective(activePov)
                ? computeForbiddenFloorsForPerspective(liveChatForPov, activePov, {
                    knownPeople: povKnownPeople,
                    povAliases,
                    scopedFacts: scopedFactsForPov,
                    scope,
                }).forbiddenFloors
                : null);
        const filteredEpicBlocks = isRestrictedPerspective(activePov)
            ? filterSummariesForPerspective(activeEpicBlocks, activePov, { knownPeople: povKnownPeople, povAliases, chat: liveChatForPov, forbiddenFloors: summaryForbiddenFloors, scopedFacts: scopedFactsForPov })
            : activeEpicBlocks;
        const filteredStageBlocks = isRestrictedPerspective(activePov)
            ? filterSummariesForPerspective(activeStageBlocks, activePov, { knownPeople: povKnownPeople, povAliases, chat: liveChatForPov, forbiddenFloors: summaryForbiddenFloors, scopedFacts: scopedFactsForPov })
            : activeStageBlocks;
        const filteredStoryBlocks = isRestrictedPerspective(activePov)
            ? filterSummariesForPerspective(storyBlocks, activePov, { knownPeople: povKnownPeople, povAliases, chat: liveChatForPov, forbiddenFloors: summaryForbiddenFloors, scopedFacts: scopedFactsForPov })
            : storyBlocks;
        const filteredStageIndex = isRestrictedPerspective(activePov) && stageIndex
            ? filterSummariesForPerspective(String(stageIndex).split('\n'), activePov, { knownPeople: povKnownPeople, povAliases, chat: liveChatForPov, forbiddenFloors: summaryForbiddenFloors, scopedFacts: scopedFactsForPov }).join('\n')
            : stageIndex;

        const expressionMode = state.vectorMemory?.memoryExpressionMode === 'legacy' ? 'legacy' : 'structured';
        const verifyNotices = state.vectorMemory?.lastVerificationNotices || null;
        const verbatimNotice = String(verifyNotices?.verbatimNotice || '');
        const premiseCorrectionNotice = String(verifyNotices?.premiseCorrectionNotice || '');
        const wantsVerbatimQuote = Boolean(
            state.vectorMemory?.lastAdaptiveDiagnostics?.wantsVerbatimQuote
            || verbatimNotice
            || /(?:原话|怎么说的|怎么说来着|复述|一字不差|原句|台词|后半句|下半句|前半句|\b(?:exact\s+words|what\s+did\s+[a-z]+\s+say)\b)/i.test(String(state.vectorMemory?.lastRecallQuery || state.vectorMemory?.lastRewriteIntent || '')),
        );
        const ambiguityStatus = String(state.vectorMemory?.lastAdaptiveDiagnostics?.ambiguityStatus || '');
        // Phase C (P1-1 / C-02): When a verbatim quote check failed because the live floor was edited/truncated/swiped,
        // prevent stale direct-injected story/stage/epic summaries and stage index entries from resurrecting
        // deleted wording or contradicting the `无可靠原句` verification notice during this turn.
        let safeEpicBlocksForPlan = filteredEpicBlocks;
        let safeStageBlocksForPlan = filteredStageBlocks;
        let safeStoryBlocksForPlan = filteredStoryBlocks;
        let safeStageIndexForPlan = filteredStageIndex;
        if (verbatimNotice && (verifyNotices?.staleSummaryFloors?.length || verifyNotices?.verbatimAnchor)) {
            const staleFlSet = new Set((verifyNotices.staleSummaryFloors || []).map(Number).filter(Number.isInteger));
            const vAnchor = String(verifyNotices.verbatimAnchor || '');
            const blockHitsStaleVerbatim = item => {
                if (!item) return true;
                const itemFloors = summarySourceFloors(item);
                if (itemFloors.some(fl => staleFlSet.has(fl))) return true;
                const st = Number(item.sourceStart), en = Number(item.sourceEnd);
                if (Number.isInteger(st) && Number.isInteger(en) && st >= 0 && en >= st) {
                    for (const fl of staleFlSet) {
                        if (fl >= st && fl <= en) return true;
                    }
                }
                if (vAnchor && matchesVerbatimAnchorText(item.content || item.text || '', vAnchor)) return true;
                return false;
            };
            safeStoryBlocksForPlan = filteredStoryBlocks.filter(item => !blockHitsStaleVerbatim(item));
            safeStageBlocksForPlan = filteredStageBlocks.filter(item => !blockHitsStaleVerbatim(item));
            safeEpicBlocksForPlan = filteredEpicBlocks.filter(item => !blockHitsStaleVerbatim(item));
            if (filteredStageIndex) {
                safeStageIndexForPlan = String(filteredStageIndex)
                    .split('\n')
                    .filter(line => !(vAnchor && matchesVerbatimAnchorText(line, vAnchor)))
                    .join('\n')
                    .trim();
            }
        }
        const planned = planMemoryBudget({
            enabled: state.injection?.enabled !== false,
            memoryBudget,
            template,
            fallbackTemplate: defaultInjectionTemplate,
            epicBlocks: safeEpicBlocksForPlan,
            stageBlocks: safeStageBlocksForPlan,
            storyBlocks: safeStoryBlocksForPlan,
            stageIndex: safeStageIndexForPlan,
            timeText,
            factsText,
            vectorText: vectorSection,
            vectorHits: vectorSection && state.vectorMemory?.enabled ? (state.vectorMemory.lastHits || null) : null,
            maxSummaryRecall: state.vectorMemory?.maxSummaryRecall,
            shrinkFacts,
            formatEpic: item => `## ${getMultiSummaryLabel(item)}\n${item.content}`,
            expressionMode,
            wantsVerbatimQuote,
            ambiguityStatus,
            verbatimNotice,
            premiseCorrectionNotice,
        });

        const { memory, sources, budget, plan } = planned;
        if (state.vectorMemory?.enabled) {
            syncGraphFunnelBudget(state, budget, plan, sources);
            const keptHits = Array.isArray(plan.keptVectorHits) ? plan.keptVectorHits : [];
            lastInjectedVectorHitsCache.set(state, keptHits);
            try { onVectorHitsBudgeted?.(state, keptHits); } catch {}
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
                        preview: hit.preview || '',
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
                    query: String(state.vectorMemory.lastRecallQuery || prevDisplay?.query || ''),
                    rewriteIntent: String(state.vectorMemory.lastRewriteIntent || prevDisplay?.rewriteIntent || ''),
                    diagnostics: prevDisplay?.diagnostics ? {
                        ...prevDisplay.diagnostics,
                        ordinarySummaries: plan.keptStoryBlocks.length,
                        omittedOrdinarySummaries: plan.omittedStoryBlocks.length,
                        dedupedDirectCount: Number(budget.dedupedDirectCount || 0),
                        dedupedHybridCount: Number(budget.dedupedHybridCount || 0),
                        deliveryTrace: plan.deliveryTrace || null,
                    } : (plan.deliveryTrace ? {
                        ordinarySummaries: plan.keptStoryBlocks.length,
                        omittedOrdinarySummaries: plan.omittedStoryBlocks.length,
                        dedupedDirectCount: Number(budget.dedupedDirectCount || 0),
                        dedupedHybridCount: Number(budget.dedupedHybridCount || 0),
                        deliveryTrace: plan.deliveryTrace,
                    } : null),
                    graphFunnel: state.vectorMemory.lastGraphFunnel ? { ...state.vectorMemory.lastGraphFunnel } : (prevDisplay?.graphFunnel || null),
                    hierarchyDiagnostics: state.vectorMemory.lastHierarchyDiagnostics ? { ...state.vectorMemory.lastHierarchyDiagnostics } : (prevDisplay?.hierarchyDiagnostics || null),
                    temporalDiagnostics: state.vectorMemory.lastTemporalDiagnostics ? { ...state.vectorMemory.lastTemporalDiagnostics } : (prevDisplay?.temporalDiagnostics || null),
                    adaptiveDiagnostics: state.vectorMemory.lastAdaptiveDiagnostics ? { ...state.vectorMemory.lastAdaptiveDiagnostics } : (prevDisplay?.adaptiveDiagnostics || null),
                    timings: state.vectorMemory.lastRecallTimings ? { ...state.vectorMemory.lastRecallTimings } : (prevDisplay?.timings || null),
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
        const explicitPov = resolveExplicitPerspective(state);
        const omniBoundFlag = state?.vectorMemory?.includeOmniscientBoundaries === true ? 'ob1' : 'ob0';
        const temporalKey = `${state.vectorMemory?.temporalResolutionEnabled === true ? 't1' : 't0'}:${perspectiveCacheKey(explicitPov)}:${omniBoundFlag}`;
        const guardKey = `${state.chatGuard?.highWaterLength || 0}:${state.chatGuard?.rollbackEvents?.length || 0}`;
        const ecoKey = computeEconomyCacheKey(state, liveChatForPov);
        const cacheKey = `${graph.signature}|${scope?.historyAnchor || ''}|${scope?.cleaningKey || ''}|${scope?.excludeMessageId ?? ''}|${guardKey}|${memoryBudget}|${template}|${state.facts?.revision ?? 0}|${onDemandNow ? 1 : 0}|${hitsKey}|${temporalKey}|${ecoKey}`;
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
            epistemicProjection,
            forbiddenFloors: summaryForbiddenFloors ? [...summaryForbiddenFloors].sort((a, b) => a - b) : [],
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
            normalizeInjectionDepth(state.injection?.depth, defaultState.injection.depth),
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

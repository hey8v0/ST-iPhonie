import { isMemoryCurrent, storyTimeContext, refreshMemoryLinks, activeStoryCoverage } from '../memory/story-state.js';
import {resolveSummaryGraph} from '../memory/summary-provenance.js';
import { isFirstReplyTurn, openingFloors, openingNote } from '../shared/opening.js';
import { recallText } from '../facts/recall.js';
import { wrapFactsInjection } from '../facts/injection.js';
import { resolveFactsInjectDepth } from '../facts/model.js';
import { deriveSceneFrame } from '../facts/scene-frame.js';
import { planStageInjection, recentStageCount, stageIndexLine, stageOnDemandConfigured } from '../memory/stage-on-demand.js';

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
    function updateInjectionFromSummaries() {
        const state = ensureState();
        const { memory } = getInjectionMemoryParts(state);
        state.generatedMemory = memory;
        syncInjection();
    }
    
    function getInjectionMemoryParts(state = ensureState()) {
        if (getChat && state.chronicle) refreshMemoryLinks(state, getChat());
        const graph=resolveSummaryGraph(state);
        const coveredStories = activeStoryCoverage(state);
        const activeEpicBlocks = getActiveEpicMemoryBlocks?.(state) || [];
        const epicContents = activeEpicBlocks.map(item => `## ${getMultiSummaryLabel(item)}\n${item.content}`);
        const epicCoveredStageHashes = getActiveCoveredStageHashes?.(state) || new Set();
        const stageBlocks = (getStageMemoryBlocks?.(state) || []).filter(item => !epicCoveredStageHashes.has(item.hash));
        // Recall first: rendering it may find the saved hits out of date, and then it did not work this round.
        const vectorSection = renderVectorMemorySection?.(state) || '';
        const stagePlan = planStageInjection(state, stageBlocks);
        const onDemandNow = stagePlan.onDemand.length > 0 && !!isRecallReady(state);
        const stageContents = (onDemandNow ? stagePlan.always : stageBlocks).map(item => item.content);
        const stageIndex = onDemandNow ? stageIndexLine(stagePlan.onDemand) : '';
        const shouldInjectStory = state.memoryStrategy === memoryStrategies?.GENERIC;
        const storyContents = (state.storySummaries || [])
            .filter(item => shouldInjectStory || item?.carriedOver || item?.metadata?.carriedOver)
            .filter(item => isMemoryCurrent(state, item, graph))
            .filter(item => !coveredStories.has(item.hash))
            .map(item => item.content);
    
        const sources = {
            summary: [
                epicContents.length ? epicContents.join('\n\n') : '',
                stageContents.length || stageIndex ? '## 阶段总结\n' + [stageIndex, ...stageContents].filter(Boolean).join('\n\n') : '',
            ].filter(Boolean).join('\n\n'),
            memory: storyContents.length ? '## 普通剧情摘要\n' + storyContents.join('\n\n') : '',
            facts: '',
            time: storyTimeContext(state),
            vector: vectorSection,
        };
        const memoryBudget = Number(state.injection?.memoryBudgetChars) > 0 ? Number(state.injection.memoryBudgetChars) : 60000;
        const inlineValues = getInlinePromptValues(state);
        // 剧情事实: cards the recent floors name, and the ones the recalled old summaries name (so a memory the
        // vector recall brought back comes with who and what it is about). Not budgeted against the summaries;
        // it has its own character budget.
        // The scene is the latest two floors (full cards); a few floors back and the recalled text bring one-line cards.
        const recentFloors = Math.max(1, Number(state.facts?.settings?.recentFloors) || 6);
        const messages = getChat?.() || [];
        const skippedFloors = getSkippedFloorIds?.(state) || new Set();
        const factsDepth = resolveFactsInjectDepth(state.facts, messages, { skippedFloors });
        const join = list => list.map(message => String(message?.mes || '')).join('\n');
        // A chapter that came with a recalled floor is context: it does not name cards or point at every 线索 in it.
        const floorHits = state.vectorMemory?.enabled ? (state.vectorMemory.lastHits || []).filter(hit => hit.recallTier !== 'event') : [];
        const lookback = Math.max(recentFloors, Math.min(factsDepth, 16));
        const userName = String(getUserName?.() || [...messages].reverse().find(m => m?.is_user && typeof m.name === 'string' && m.name.trim())?.name || '').trim();
        const minSceneFloor = Math.max(0, messages.length - 12);
        const recentSceneSummaries = [...(state.storySummaries || []), ...(state.blocks || []).filter(block => !block?.isGeneratedSummary)]
            .map(item => {
                const floors = [...(Array.isArray(item?.sourceMessageIds) ? item.sourceMessageIds : []), item?.messageId].map(Number).filter(Number.isInteger);
                return floors.length ? { floorEnd: Math.max(...floors), content: item.content } : null;
            })
            .filter(item => item && item.floorEnd >= minSceneFloor && item.content);
        const sceneFrame = state.facts?.settings?.enabled === false ? null : deriveSceneFrame({
            chat: messages,
            summaries: recentSceneSummaries,
            facts: state.facts,
            userName,
            clockTime: sources.time,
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
            ...(userName ? { userName } : {}),
            ...(sceneFrame?.hasSignal ? { sceneFrame } : {}),
        };
        // Positioned right before unconsolidated sent messages (or at fixed injectDepth when auto-depth is off).
        const factsResult = state.injection?.enabled === false ? null : renderFactsSection(state, recentParts);
        sources.facts = state.injection?.enabled === false ? '' : wrapFactsInjection(factsResult?.text || '', {
            asOfFloor: state.facts?.lastIntegratedFloor,
            hasBuffer: !!(factsResult?.plan?.buffered > 0),
        });

        // Enforce unified total memory budget (`memoryBudgetChars`, default 60,000) across all layers when exceeded:
        // preserve high-priority layers (time, active facts, on-demand recall) and trim oldest summaries first.
        let keptEpics = epicContents;
        let keptStages = stageContents;
        let keptStories = storyContents;
        let omittedStories = 0;
        let omittedStages = 0;
        let omittedEpics = 0;
        let vectorTrimmed = false;
        const measureCombined = () => [sources.summary, sources.memory, sources.time, sources.vector, sources.facts]
            .reduce((sum, part) => sum + String(part || '').length, 0);
        const rebuildSummaryLayers = () => {
            const stageNote = omittedStages > 0 ? `（更早 ${omittedStages} 段阶段总结因总预算限制已省略）` : '';
            const epicNote = omittedEpics > 0 ? `（更早 ${omittedEpics} 段多次总结因总预算限制已省略）` : '';
            const storyNote = omittedStories > 0 ? `（更早 ${omittedStories} 条普通摘要因总预算限制已省略）` : '';
            sources.summary = [
                (keptEpics.length || epicNote) ? [epicNote, ...keptEpics].filter(Boolean).join('\n\n') : '',
                (keptStages.length || stageIndex || stageNote) ? '## 阶段总结\n' + [stageIndex, stageNote, ...keptStages].filter(Boolean).join('\n\n') : '',
            ].filter(Boolean).join('\n\n');
            sources.memory = (keptStories.length || storyNote)
                ? '## 普通剧情摘要\n' + [storyNote, ...keptStories].filter(Boolean).join('\n\n')
                : '';
        };
        if (state.injection?.enabled !== false && measureCombined() > memoryBudget) {
            keptEpics = [...epicContents];
            keptStages = [...stageContents];
            keptStories = [...storyContents];
            while (keptStories.length && measureCombined() > memoryBudget) {
                keptStories.shift();
                omittedStories += 1;
                rebuildSummaryLayers();
            }
            while (keptStages.length && measureCombined() > memoryBudget) {
                keptStages.shift();
                omittedStages += 1;
                rebuildSummaryLayers();
            }
            while (keptEpics.length && measureCombined() > memoryBudget) {
                keptEpics.shift();
                omittedEpics += 1;
                rebuildSummaryLayers();
            }
            // If even omission notes alone push over a very tight custom budget, clear empty summary shells.
            if (measureCombined() > memoryBudget && !keptStories.length) sources.memory = '';
            if (measureCombined() > memoryBudget && !keptStages.length && !keptEpics.length) sources.summary = '';
            if (measureCombined() > memoryBudget && sources.vector) {
                const fixedChars = sources.time.length + sources.facts.length + sources.summary.length + sources.memory.length;
                const vectorRoom = Math.max(0, memoryBudget - fixedChars);
                if (vectorRoom < sources.vector.length) {
                    sources.vector = vectorRoom >= 40 ? `${sources.vector.slice(0, vectorRoom - 1)}…` : '';
                    vectorTrimmed = true;
                }
            }
        }
        const usedChars = measureCombined();
        const trimmed = omittedStories > 0 || omittedStages > 0 || omittedEpics > 0 || vectorTrimmed;

        const sections = [sources.summary, sources.memory, sources.time, sources.vector].filter(Boolean);
        const memory = sections.join('\n\n').trim();
        const savedSummaries = (state.stageSummaries?.length || 0) + (state.epicSummaries?.length || 0);
        const diagnostic = state.injection?.enabled === false ? '长期记忆注入已关闭。'
            : memory || sources.facts ? '当前有效记忆已组装；是否进入模型上下文，以“查看上一轮”核对为准。'
            : savedSummaries ? `已有 ${savedSummaries} 条阶段／多次总结，但没有有效可选内容。请到“总结”页查看来源失效、空内容或覆盖状态；无需先删除总结。`
            : !shouldInjectStory && state.storySummaries?.length ? '摘要写在回复里时不单独注入普通摘要；当前没有有效的阶段／多次总结。'
            : '当前没有可注入的记忆内容。';
    
        return {
            memory, diagnostic,
            sources,
            factsDepth,
            inlineValues,
            budget: {
                limit: memoryBudget,
                usedChars,
                trimmed,
                omittedStories,
                omittedStages,
                omittedEpics,
                vectorTrimmed,
            },
            stats: {
                epic: keptEpics.length,
                stage: keptStages.length,
                story: keptStories.length,
                vector: sources.vector ? (state.vectorMemory?.lastHits?.length || 0) : 0,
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
        const stages = (getStageMemoryBlocks?.(state) || []).filter(item => !covered.has(item.hash));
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
        const brought = new Set((state.vectorMemory?.lastHits || []).filter(hit => waiting.has(hit.memoryHash)).map(hit => hit.memoryHash)).size;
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
        renderInjectionContent,
        renderInjectionDisplay,
        getStageOnDemandStatus,
        renderInlinePrompt,
        syncInjection,
        syncInlineGenerationPrompts,
        updateInjectionFromSummaries,
    };
}

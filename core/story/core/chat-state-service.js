import { ensureChronicle, messageRevision } from '../memory/story-state.js';
import { computeChatAnchor, detachedChatState, resolveChatId, resolveChatScope } from './chat-ready.js';
import { getHash } from '../shared/text.js';
import { removeRpVectorCache } from '../vector/source-policy.js';
import { migrateLegacyRuleDefaults } from '../config/legacy-rule-defaults.js';
import { normalizeFacts } from '../facts/model.js';

export function ensureCurrentChatStateSlot({
    getChatMetadata,
    chatMetadata,
    storageKey,
    createState,
} = {}) {
    const currentChatMetadata = getChatMetadata?.() || chatMetadata;
    if (!currentChatMetadata || typeof currentChatMetadata !== 'object') {
        throw new Error('Current SillyTavern chat metadata is unavailable');
    }
    const isNewChatState = !currentChatMetadata[storageKey];
    if (isNewChatState) {
        currentChatMetadata[storageKey] = createState();
    }
    return {
        chatMetadata: currentChatMetadata,
        isNewChatState,
        state: currentChatMetadata[storageKey],
    };
}

// While SillyTavern is still reading the chat, nothing is attached to its metadata (see chat-ready.js).
export function resolveChatStateSlot({ isChatReady, getChatMetadata, chatMetadata, storageKey, createState } = {}) {
    if (typeof isChatReady === 'function' && !isChatReady()) {
        const detached = detachedChatState(getChatMetadata?.() || chatMetadata, createState);
        return { isNewChatState: detached.created, state: detached.state, detached: true };
    }
    return ensureCurrentChatStateSlot({ getChatMetadata, chatMetadata, storageKey, createState });
}

export function shouldSanitizeChatState(previousLength, chatLength) {
    return Number.isFinite(previousLength) && chatLength < previousLength;
}

export function createChatStateService({
    defaultState,
    chatMetadata,
    getChatMetadata,
    storageKey,
    extensionSettings,
    getContext,
    getFallbackChat,
    applyGlobalActiveConfigToState,
    fillMissingDefaults,
    migrateBuiltInInjectionDefaults,
    legacyInjectionTemplate,
    defaultInjectionTemplate,
    migrateGenerationPrompts,
    defaultStoryGenerationPrompt,
    defaultGenericStoryGenerationPrompt,
    defaultMissingSummaryPrompt,
    defaultStageGenerationPrompt,
    defaultGenericStageGenerationPrompt,
    defaultEpicGenerationPrompt,
    defaultGenericEpicGenerationPrompt,
    migrateBuiltInStructuredPrompt,
    migrateStagePromptTimeSpan,
    migrateEpicPromptTimeSpan,
    normalizeArrayFields,
    getSummaryLevel,
    blockTypes,
    sortSummariesBySource,
    normalizeInjectionMemoryBody,
    renderInjectionContent,
    saveState,
    getFiniteMessageIds,
    ensureObjectField,
    normalizeWorkflowState,
    defaultAutomation,
    defaultGenerationTargets,
    migrateTurnSummaryPrompt,
    defaultTurnSummaryPrompt,
    ensureGlobalSettings,
    migrateInlineSummaryPrompt,
    defaultInlineSummaryPrompt,
    defaultVectorMemory,
    migrateVectorQueryRewritePrompt,
    unique,
    getActiveCoveredStageHashes,
    getInjectionMemoryParts,
    installCompactStateSerializer,
    isChatReady,
} = {}) {
    const sanitizedChatLengths = new WeakMap();
    const maxStoredScanPreviewItems = 240;

    function cloneDefaultState() {
        return structuredClone(defaultState);
    }
    
    function hasOutOfRangeData(state, maxId) {
        if (!Number.isInteger(maxId) || maxId < 0) return false;
        const beyond = id => Number.isInteger(Number(id)) && Number(id) < Number.MAX_SAFE_INTEGER && Number(id) > maxId;
        const listHasBeyond = list => Array.isArray(list) && list.some(item => {
            if (!item || item.carriedOver || item.metadata?.carriedOver) return false;
            const ids = getFiniteMessageIds(item.sourceMessageIds || []);
            if (ids.length) return ids.some(beyond);
            return item.messageId !== undefined && item.messageId !== null && beyond(item.messageId);
        });
        if (listHasBeyond(state.blocks) || listHasBeyond(state.storySummaries) || listHasBeyond(state.stageSummaries) || listHasBeyond(state.epicSummaries)) return true;
        if ((state.hiddenMessageIds || []).some(beyond) || (state.customHiddenMessageIds || []).some(beyond)) return true;
        if ((state.vectorMemory?.records || []).some(r => beyond(r?.messageId))) return true;
        if (state.facts && typeof state.facts === 'object') {
            if (Number.isInteger(state.facts.lastIntegratedFloor) && state.facts.lastIntegratedFloor > maxId) return true;
            for (const card of state.facts.cards || []) {
                if ((card.floors || []).some(beyond)) return true;
                if (Object.values(card.asOf || {}).some(beyond)) return true;
                if ((card.timeline || []).some(t => beyond(t?.floor))) return true;
            }
        }
        return false;
    }

    function hasLegacyChronicleMismatch(state, sourceChat) {
        if (state?.carriedOver || !Array.isArray(sourceChat) || sourceChat.length < 2) return false;
        const prevSources = state?.chronicle?.sources;
        if (!Array.isArray(prevSources) || prevSources.length < 2) return false;
        const prevPostGreeting = prevSources.slice(1, Math.min(prevSources.length, 6)).filter(Boolean);
        if (!prevPostGreeting.length) return false;
        const currentAnchors = new Set();
        const currentRevisions = new Set();
        for (let i = 1; i < Math.min(sourceChat.length, 6); i++) {
            const m = sourceChat[i];
            if (!m) continue;
            currentAnchors.add(getHash(JSON.stringify([m.send_date || '', m.name || '', !!m.is_user])));
            currentRevisions.add(messageRevision(m));
        }
        if (!currentAnchors.size) return false;
        const anyMatched = prevPostGreeting.some(src =>
            (src.anchor && currentAnchors.has(src.anchor))
            || (src.revision && currentRevisions.has(src.revision))
        );
        return !anyMatched;
    }

    function purgeForeignSaveData(state) {
        const isCarried = item => !!(item?.carriedOver || item?.metadata?.carriedOver);
        let prunedCount = 0;
        const filterKeepCarried = arr => {
            const src = Array.isArray(arr) ? arr : [];
            const kept = src.filter(isCarried);
            prunedCount += Math.max(0, src.length - kept.length);
            return kept;
        };
        prunedCount += (state.blocks?.length || 0) + (state.scanPreview?.length || 0);
        state.blocks = [];
        state.scanPreview = [];
        state.storySummaries = filterKeepCarried(state.storySummaries);
        state.stageSummaries = filterKeepCarried(state.stageSummaries);
        state.epicSummaries = filterKeepCarried(state.epicSummaries);
        state.coveredBlockHashes = [];
        state.coveredStageHashes = [...getActiveCoveredStageHashes(state)];
        state.hiddenMessageIds = [];
        state.customHiddenMessageIds = [];
        if (state.autoHideRecent && typeof state.autoHideRecent === 'object') state.autoHideRecent.managedMessageIds = [];
        state.autoSummaryTransactions = [];
        state.drafts = [];
        state.history = [];
        state.taskQueue = [];
        state.memoryRecords = [];
        state.chronicle = null;
        if (state.vectorMemory && typeof state.vectorMemory === 'object') {
            prunedCount += (state.vectorMemory.records?.length || 0);
            state.vectorMemory.records = [];
            state.vectorMemory.lastHits = [];
            state.vectorMemory.dirty = true;
            state.vectorMemory.dirtyReason = '检测到跨档串入，已清空旧对话向量索引';
            state.vectorMemory.lastIndexedSignature = '';
        }
        if (state.facts && typeof state.facts === 'object') {
            const prevCards = Array.isArray(state.facts.cards) ? state.facts.cards : [];
            const keptCards = prevCards.filter(c => c && c.carriedOver === true);
            prunedCount += Math.max(0, prevCards.length - keptCards.length);
            state.facts.cards = keptCards;
            state.facts.lastIntegratedFloor = -1;
            state.facts.integrated = {};
            state.facts.doneStages = [];
            state.facts.deepDoneStages = [];
            state.facts.conflicts = [];
            state.facts.history = [];
            if (!state.carriedOver && state.facts.reflection) {
                state.facts.reflection = { mainline: '', threads: '', arcs: '', tensions: '', updatedAt: null };
            }
        }
        const parts = getInjectionMemoryParts(state);
        state.generatedMemory = parts.memory;
        state.injection.content = renderInjectionContent(state);
        return prunedCount;
    }

    function sanitizeChatStateWhenStructureChanges(state) {
        const context = getContext();
        const sourceChat = context.chat || getFallbackChat() || [];
        const chatLength = Array.isArray(sourceChat) ? sourceChat.length : 0;
        const previousLength = sanitizedChatLengths.get(state);
        const maxId = chatLength - 1;
        const currentIntegrity = String(getChatMetadata?.()?.integrity || '').trim();
        const currentChatId = resolveChatId(context);
        const currentScope = resolveChatScope(context);
        const currentAnchor = computeChatAnchor(sourceChat);
        const guard = state.chatGuard && typeof state.chatGuard === 'object' ? state.chatGuard : (state.chatGuard = {});
        const scopeMismatch = !!(currentScope && guard.ownerScope && guard.ownerScope !== currentScope);
        const anchorMismatch = !!(currentAnchor && guard.ownerAnchor && guard.ownerAnchor !== currentAnchor);
        const legacyMismatch = previousLength === undefined && !guard.ownerAnchor && hasLegacyChronicleMismatch(state, sourceChat);
        const foreignSave = scopeMismatch || anchorMismatch || legacyMismatch;
        const branchedCopy = !foreignSave && (
            !!(currentIntegrity && guard.ownerIntegrity && guard.ownerIntegrity !== currentIntegrity)
            || !!(currentChatId && guard.ownerChatId && guard.ownerChatId !== currentChatId)
        );
        if (foreignSave) {
            const prunedCount = purgeForeignSaveData(state);
            state.chatGuard = {
                ...(state.chatGuard || {}),
                ownerIntegrity: currentIntegrity || '',
                ownerChatId: currentChatId || '',
                ownerScope: currentScope || '',
                ownerAnchor: currentAnchor || '',
                lastPrunedAt: new Date().toISOString(),
                lastPrunedCount: prunedCount,
                lastPrunedReason: '检测到当前聊天与旧存档不属于同一对话，已自动清理串入的旧记忆与剧情事实',
            };
            if (isChatReady?.() !== false) saveState();
            sanitizedChatLengths.set(state, chatLength);
            return;
        }
        if (previousLength === chatLength && !branchedCopy) {
            if (isChatReady?.() !== false) {
                if (currentIntegrity && !guard.ownerIntegrity) guard.ownerIntegrity = currentIntegrity;
                if (currentChatId && !guard.ownerChatId) guard.ownerChatId = currentChatId;
                if (currentScope && !guard.ownerScope) guard.ownerScope = currentScope;
                if (currentAnchor && !guard.ownerAnchor) guard.ownerAnchor = currentAnchor;
            }
            return;
        }
        // Sanitize whenever the chat shrunk OR on first load of a branch/checkpoint copy whose stored floors exceed chatLength.
        if (shouldSanitizeChatState(previousLength, chatLength) || (chatLength > 0 && hasOutOfRangeData(state, maxId))) {
            sanitizeCurrentChatState(state, { branchedCopy });
        }
        if (isChatReady?.() !== false) {
            if (currentIntegrity) guard.ownerIntegrity = currentIntegrity;
            if (currentChatId) guard.ownerChatId = currentChatId;
            if (currentScope) guard.ownerScope = currentScope;
            if (currentAnchor) guard.ownerAnchor = currentAnchor;
        }
        sanitizedChatLengths.set(state, chatLength);
    }
    
    function ensureState() {
        const { isNewChatState, state } = resolveChatStateSlot({
            isChatReady,
            getChatMetadata,
            chatMetadata,
            storageKey,
            createState: cloneDefaultState,
        });
        installCompactStateSerializer?.(state);
        state.persistenceRevision = Math.max(0, Number(state.persistenceRevision || 0));
        if (isNewChatState) {
            applyGlobalActiveConfigToState(state);
            // A new chat never gets used to every chapter going out. A chat from before keeps that until the user opts in.
            state.injection.stageOnDemand = true;
            state.sendTrim = { ...state.sendTrim, skipCovered: true, stripBlocks: true };
        } else if (state.configInitialized === undefined) {
            state.configInitialized = true;
        }
        fillMissingDefaults(state, defaultState);
        fillMissingDefaults(state.injection, defaultState.injection);
        migrateBuiltInInjectionDefaults(state.injection, legacyInjectionTemplate, defaultInjectionTemplate);
        if (!state.generationPrompts) {
            state.generationPrompts = structuredClone(defaultState.generationPrompts);
        }
        fillMissingDefaults(state.generationPrompts, defaultState.generationPrompts);
        migrateGenerationPrompts(state.generationPrompts, {
            story: defaultStoryGenerationPrompt,
            genericStory: defaultGenericStoryGenerationPrompt,
            missing: defaultMissingSummaryPrompt,
            stage: defaultStageGenerationPrompt,
            genericStage: defaultGenericStageGenerationPrompt,
            epic: defaultEpicGenerationPrompt,
            genericEpic: defaultGenericEpicGenerationPrompt,
        }, {
            migrateBuiltInStructuredPrompt,
            migrateStagePromptTimeSpan,
            migrateEpicPromptTimeSpan,
        });
        for (const key of ['scanRules', 'classificationRules', 'previewLayouts']) {
            if (!state[key]) {
                state[key] = structuredClone(defaultState[key]);
            }
            fillMissingDefaults(state[key], defaultState[key]);
        }
        migrateLegacyRuleDefaults(state, { classification: defaultState.classificationRules, layouts: defaultState.previewLayouts });
    
        normalizeArrayFields(state, ['blocks', 'storySummaries', 'stageSummaries', 'epicSummaries']);
        state.storySummaries.forEach(summary => { summary.level = getSummaryLevel({ ...summary, type: blockTypes.STORY }); });
        state.stageSummaries.forEach(summary => { summary.level = getSummaryLevel({ ...summary, type: blockTypes.STAGE }); });
        state.epicSummaries.forEach(summary => { summary.level = getSummaryLevel({ ...summary, type: blockTypes.EPIC }); });
        sortSummariesBySource(state.storySummaries);
        sortSummariesBySource(state.stageSummaries);
        sortSummariesBySource(state.epicSummaries);
        normalizeArrayFields(state, ['drafts', 'history', 'taskQueue', 'autoSummaryTransactions', 'memoryRecords']);
        state.scanPreview = (Array.isArray(state.scanPreview) ? state.scanPreview : []).slice(-maxStoredScanPreviewItems);
        const rawGeneratedMemory = String(state.generatedMemory || state.injection?.content || '');
        state.generatedMemory = normalizeInjectionMemoryBody(rawGeneratedMemory, state.injection?.template, defaultInjectionTemplate);
        if (rawGeneratedMemory.trim() && rawGeneratedMemory.trim() !== state.generatedMemory) {
            state.injection.content = renderInjectionContent(state);
            saveState();
        }
        normalizeArrayFields(state, ['coveredBlockHashes', 'coveredStageHashes', 'hiddenMessageIds', 'customHiddenMessageIds']);
        ensureObjectField(state, 'autoHideRecent', defaultState.autoHideRecent);
        fillMissingDefaults(state.autoHideRecent, defaultState.autoHideRecent);
        state.autoHideRecent.preserveRecent = Math.max(0, Number(state.autoHideRecent.preserveRecent ?? defaultState.autoHideRecent.preserveRecent));
        state.autoHideRecent.managedMessageIds = getFiniteMessageIds(state.autoHideRecent.managedMessageIds || []);
        normalizeWorkflowState(state);
        ensureObjectField(state, 'automation', defaultAutomation);
        fillMissingDefaults(state.automation, defaultAutomation);
        ensureObjectField(state.automation, 'customApi', defaultAutomation.customApi);
        fillMissingDefaults(state.automation.customApi, defaultAutomation.customApi);
        ensureObjectField(state, 'generationTargets', defaultGenerationTargets);
        for (const [kind, defaults] of Object.entries(defaultGenerationTargets)) {
            ensureObjectField(state.generationTargets, kind, defaults);
            fillMissingDefaults(state.generationTargets[kind], defaults);
        }
        state.facts = normalizeFacts(state.facts);
        ensureObjectField(state, 'turnSummary', defaultState.turnSummary);
        fillMissingDefaults(state.turnSummary, defaultState.turnSummary);
        migrateTurnSummaryPrompt(state.turnSummary, defaultTurnSummaryPrompt, migrateBuiltInStructuredPrompt);
        ensureObjectField(state, 'tableDatabase', defaultState.tableDatabase);
        fillMissingDefaults(state.tableDatabase, defaultState.tableDatabase);
        // Older chats keep their table rows for the 剧情事实 import; nothing reads or writes them otherwise.
        normalizeArrayFields(state.tableDatabase, ['tables', 'editDrafts', 'history']);
        ensureObjectField(state, 'inlineGeneration', defaultState.inlineGeneration);
        // v1.32.0: tables are no longer written per turn; 剧情事实 records facts per stage instead.
        state.inlineGeneration.tableEnabled = false;
        if (state.turnSummary && ['table', 'both'].includes(state.turnSummary.processingMode)) state.turnSummary.processingMode = 'summary';
        fillMissingDefaults(state.inlineGeneration, defaultState.inlineGeneration);
        migrateInlineSummaryPrompt(state.inlineGeneration, defaultInlineSummaryPrompt, migrateBuiltInStructuredPrompt);
        ensureObjectField(state, 'vectorMemory', defaultVectorMemory);
        fillMissingDefaults(state.vectorMemory, defaultVectorMemory);
        migrateVectorQueryRewritePrompt(state.vectorMemory, defaultVectorMemory.queryRewritePrompt);
        ensureObjectField(state.vectorMemory, 'customApi', defaultVectorMemory.customApi);
        fillMissingDefaults(state.vectorMemory.customApi, defaultVectorMemory.customApi);
        ensureObjectField(state.vectorMemory, 'queryCustomApi', defaultVectorMemory.queryCustomApi);
        fillMissingDefaults(state.vectorMemory.queryCustomApi, defaultVectorMemory.queryCustomApi);
        normalizeArrayFields(state.vectorMemory, ['records', 'lastHits', 'lastEmbeddingCandidates', 'lastRerankCandidates']);
        removeRpVectorCache(state.vectorMemory);
        ensureObjectField(state.vectorMemory, 'embeddingCache', {});
        ensureObjectField(state, 'chatGuard', defaultState.chatGuard);
        sanitizeChatStateWhenStructureChanges(state);
        ensureChronicle(state, getContext().chat || getFallbackChat?.() || []);
        return state;
    }
    
    function getCurrentChatMessageMap() {
        const context = getContext();
        const sourceChat = context.chat || getFallbackChat() || [];
        if (!Array.isArray(sourceChat) || !sourceChat.length) {
            return null;
        }
        const ids = new Set();
        sourceChat.forEach((message, messageId) => {
            if (message) {
                ids.add(Number(messageId));
            }
        });
        return {
            ids,
            sourceChat,
            maxId: sourceChat.length - 1,
        };
    }
    
    function isCurrentMessageId(messageId, messageMap) {
        const id = Number(messageId);
        if (!Number.isFinite(id)) {
            return true;
        }
        if (id >= Number.MAX_SAFE_INTEGER) {
            return true;
        }
        return messageMap.ids.has(id);
    }
    
    function hasCurrentSourceMessages(item, messageMap) {
        const ids = getFiniteMessageIds(item?.sourceMessageIds || []);
        if (ids.length) {
            return ids.every(id => isCurrentMessageId(id, messageMap));
        }
        if (item?.messageId !== undefined && item.messageId !== null) {
            return isCurrentMessageId(item.messageId, messageMap);
        }
        return true;
    }
    
    function hasExplicitCurrentSourceMessages(item, messageMap) {
        const ids = getFiniteMessageIds(item?.sourceMessageIds || []);
        return ids.length > 0 && ids.every(id => isCurrentMessageId(id, messageMap));
    }
    
    function isAllowedVectorMessage(messageId, role, state, messageMap) {
        if (!isCurrentMessageId(messageId, messageMap)) {
            return false;
        }
        if (state.vectorMemory?.includeUser === true) {
            return true;
        }
        const id = Number(messageId);
        const message = Number.isFinite(id) ? messageMap.sourceChat?.[id] : null;
        if (message?.is_user) {
            return false;
        }
        return String(role || '').toLowerCase() !== 'user';
    }
    
    function filterByHashList(values = [], validHashes = new Set()) {
        return unique((Array.isArray(values) ? values : []).filter(hash => validHashes.has(hash)));
    }
    
    function sanitizeCurrentChatState(state, { branchedCopy = false } = {}) {
        const messageMap = getCurrentChatMessageMap();
        if (!messageMap) {
            return false;
        }
        const maxId = messageMap.maxId;
    
        let prunedCount = 0;
        const countPruned = (before, after) => {
            prunedCount += Math.max(0, before - after);
        };
        const filterArray = (items, predicate) => {
            const source = Array.isArray(items) ? items : [];
            const filtered = source.filter(predicate);
            countPruned(source.length, filtered.length);
            return filtered;
        };
        const isCarried = item => !!(item?.carriedOver || item?.metadata?.carriedOver);
    
        state.blocks = filterArray(state.blocks, block => hasCurrentSourceMessages(block, messageMap));
        state.scanPreview = filterArray(state.scanPreview, item => hasCurrentSourceMessages(item, messageMap));
        state.storySummaries = filterArray(state.storySummaries, summary => isCarried(summary) || ((!branchedCopy && (summary.provenance || state.chronicle?.links?.[summary.hash])) || hasCurrentSourceMessages(summary, messageMap)));
        const validStoryHashes = new Set([
            ...state.blocks.map(block => block.hash).filter(Boolean),
            ...state.storySummaries.map(summary => summary.hash).filter(Boolean),
        ]);
    
        state.stageSummaries = filterArray(state.stageSummaries, summary => {
            if (isCarried(summary)) return true;
            if (!branchedCopy && (summary.provenance || state.chronicle?.links?.[summary.hash])) return true;
            if (!hasCurrentSourceMessages(summary, messageMap)) {
                return false;
            }
            if (hasExplicitCurrentSourceMessages(summary, messageMap)) {
                return true;
            }
            const sourceHashes = Array.isArray(summary.sourceHashes) ? summary.sourceHashes.filter(Boolean) : [];
            return !sourceHashes.length || sourceHashes.every(hash => validStoryHashes.has(hash));
        });
        const validStageHashes = new Set(state.stageSummaries.map(summary => summary.hash).filter(Boolean));
    
        state.epicSummaries = filterArray(state.epicSummaries, summary => {
            if (isCarried(summary)) return true;
            if (!branchedCopy && (summary.provenance || state.chronicle?.links?.[summary.hash])) return true;
            if (!hasCurrentSourceMessages(summary, messageMap)) {
                return false;
            }
            if (hasExplicitCurrentSourceMessages(summary, messageMap)) {
                return true;
            }
            const sourceStageHashes = Array.isArray(summary.sourceStageHashes) ? summary.sourceStageHashes.filter(Boolean) : [];
            const sourceHashes = Array.isArray(summary.sourceHashes) ? summary.sourceHashes.filter(Boolean) : [];
            const stageOk = !sourceStageHashes.length || sourceStageHashes.every(hash => validStageHashes.has(hash));
            const storyOk = !sourceHashes.length || sourceHashes.every(hash => validStoryHashes.has(hash) || validStageHashes.has(hash));
            return stageOk && storyOk;
        });
        const validEpicHashes = new Set(state.epicSummaries.map(summary => summary.hash).filter(Boolean));
    
        const previousCoveredBlockCount = state.coveredBlockHashes.length;
        state.coveredBlockHashes = filterByHashList(state.coveredBlockHashes, validStoryHashes);
        countPruned(previousCoveredBlockCount, state.coveredBlockHashes.length);
        const previousCoveredStageCount = state.coveredStageHashes.length;
        state.coveredStageHashes = [...getActiveCoveredStageHashes(state)];
        countPruned(previousCoveredStageCount, state.coveredStageHashes.length);
    
        for (const key of ['hiddenMessageIds', 'customHiddenMessageIds']) {
            const previous = Array.isArray(state[key]) ? state[key] : [];
            state[key] = unique(previous.filter(id => isCurrentMessageId(id, messageMap)));
            countPruned(previous.length, state[key].length);
        }
        if (state.autoHideRecent && typeof state.autoHideRecent === 'object') {
            const previous = Array.isArray(state.autoHideRecent.managedMessageIds) ? state.autoHideRecent.managedMessageIds : [];
            state.autoHideRecent.managedMessageIds = unique(previous.filter(id => isCurrentMessageId(id, messageMap)));
            countPruned(previous.length, state.autoHideRecent.managedMessageIds.length);
        }
        if (Array.isArray(state.autoSummaryTransactions)) {
            const previous = state.autoSummaryTransactions;
            state.autoSummaryTransactions = previous
                .map(transaction => ({
                    ...transaction,
                    sourceMessageIds: unique(getFiniteMessageIds(transaction.sourceMessageIds || [])),
                    hiddenMessageIds: unique(getFiniteMessageIds(transaction.hiddenMessageIds || []).filter(id => isCurrentMessageId(id, messageMap))),
                }))
                .filter(transaction => transaction.summaryHash && transaction.status !== 'rolled_back');
            countPruned(previous.length, state.autoSummaryTransactions.length);
        }
    
        if (state.vectorMemory && typeof state.vectorMemory === 'object') {
            const previousRecordCount = Array.isArray(state.vectorMemory.records) ? state.vectorMemory.records.length : 0;
            state.vectorMemory.records = filterArray(state.vectorMemory.records, record => isAllowedVectorMessage(record?.messageId, record?.role, state, messageMap));
            const previousHitCount = Array.isArray(state.vectorMemory.lastHits) ? state.vectorMemory.lastHits.length : 0;
            state.vectorMemory.lastHits = filterArray(state.vectorMemory.lastHits, hit => isAllowedVectorMessage(hit?.messageId, hit?.role, state, messageMap));
            if (previousRecordCount !== state.vectorMemory.records.length) {
                state.vectorMemory.dirty = true;
                state.vectorMemory.dirtyReason = '当前聊天分支已清理越界索引';
                state.vectorMemory.lastIndexedSignature = '';
            }
        }
    
        const validMemoryHashes = new Set([...validStoryHashes, ...validStageHashes, ...validEpicHashes]);
        state.memoryRecords = filterArray(state.memoryRecords, record => !record?.hash || validMemoryHashes.has(record.hash));

        // Prune out-of-range 剧情事实 cards & reflection (e.g. SillyTavern branch/checkpoint copies that inherit future-floor facts).
        if (state.facts && typeof state.facts === 'object' && Array.isArray(state.facts.cards)) {
            const facts = state.facts;
            const prevCardCount = facts.cards.length;
            const keptCards = [];
            for (const card of facts.cards) {
                if (!card) continue;
                const origFloors = Array.isArray(card.floors) ? card.floors.filter(Number.isInteger) : [];
                const origAsOf = Object.values(card.asOf || {}).filter(Number.isInteger);
                const origTimelineFloors = (card.timeline || []).map(item => item?.floor).filter(Number.isInteger);
                const allOriginFloors = [...origFloors, ...origAsOf, ...origTimelineFloors];
                const isUserOwned = card.updatedBy === 'user' || card.kind === 'note' || card.carriedOver === true;
                // Drop auto-extracted cards whose entire history only occurred in floors beyond this chat/branch.
                if (!isUserOwned && allOriginFloors.length > 0 && allOriginFloors.every(f => f > maxId)) {
                    prunedCount += 1;
                    continue;
                }
                if (origFloors.some(f => f > maxId)) {
                    card.floors = origFloors.filter(f => f <= maxId);
                    prunedCount += 1;
                }
                if (card.asOf && typeof card.asOf === 'object') {
                    for (const [k, f] of Object.entries(card.asOf)) {
                        if (Number.isInteger(f) && f > maxId) { delete card.asOf[k]; prunedCount += 1; }
                    }
                }
                if (Array.isArray(card.timeline) && card.timeline.some(t => Number.isInteger(t?.floor) && t.floor > maxId)) {
                    card.timeline = card.timeline.filter(t => !Number.isInteger(t?.floor) || t.floor <= maxId);
                    prunedCount += 1;
                }
                keptCards.push(card);
            }
            facts.cards = keptCards;
            const hadFutureIntegration = Number.isInteger(facts.lastIntegratedFloor) && facts.lastIntegratedFloor > maxId;
            if (hadFutureIntegration) {
                facts.lastIntegratedFloor = maxId;
                prunedCount += 1;
            }
            if (facts.integrated && typeof facts.integrated === 'object') {
                for (const hash of Object.keys(facts.integrated)) {
                    if (!validStoryHashes.has(hash)) { delete facts.integrated[hash]; prunedCount += 1; }
                }
            }
            if (Array.isArray(facts.doneStages)) {
                const prev = facts.doneStages.length;
                facts.doneStages = facts.doneStages.filter(h => validStageHashes.has(h));
                countPruned(prev, facts.doneStages.length);
            }
            if (Array.isArray(facts.deepDoneStages)) {
                const prev = facts.deepDoneStages.length;
                facts.deepDoneStages = facts.deepDoneStages.filter(h => validStageHashes.has(h));
                countPruned(prev, facts.deepDoneStages.length);
            }
            if (Array.isArray(facts.conflicts)) {
                const keptIds = new Set(keptCards.map(c => c.id));
                const prev = facts.conflicts.length;
                facts.conflicts = facts.conflicts.filter(c => !c.cardId || keptIds.has(c.cardId));
                countPruned(prev, facts.conflicts.length);
            }
            // Clear stale future-floor reflection when branching/truncating past lastIntegratedFloor (unless intentionally carried over).
            const allAutoPruned = prevCardCount > 0 && keptCards.filter(c => c.updatedBy !== 'user' && c.kind !== 'note').length === 0;
            if ((allAutoPruned || (hadFutureIntegration && !state.carriedOver && (branchedCopy || prevCardCount > keptCards.length))) && facts.reflection) {
                const r = facts.reflection;
                if (r.mainline || r.threads || r.arcs || r.tensions) {
                    facts.reflection = { mainline: '', threads: '', arcs: '', tensions: '', updatedAt: null };
                    prunedCount += 1;
                }
            }
        }
    
        if (prunedCount > 0) {
            state.chatGuard = {
                ...(state.chatGuard || {}),
                lastPrunedAt: new Date().toISOString(),
                lastPrunedCount: prunedCount,
                lastPrunedReason: '当前聊天缺少部分来源楼层，已清理继承的旧记忆与越界事实',
            };
            const parts = getInjectionMemoryParts(state);
            state.generatedMemory = parts.memory;
            state.injection.content = renderInjectionContent(state);
            saveState();
        }
        return prunedCount > 0;
    }

    return {
        ensureState,
        maxStoredScanPreviewItems,
        sanitizeCurrentChatState,
    };
}

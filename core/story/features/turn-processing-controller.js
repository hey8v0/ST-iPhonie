import { storyTimeContext } from '../memory/story-state.js';
import { firstUserFloor, openingFloors } from '../shared/opening.js';
import { POST_REPLY_TAGS, stripPostReplyTags } from '../shared/text.js';

export const TURN_RETRY_DELAYS = Object.freeze([3000, 8000, 15000]);
export const MAX_AUTO_HEAL_GAPS = 5;
export const MAX_HEAL_ATTEMPTS_PER_FLOOR = 2;

const NON_RETRYABLE_TURN_ERROR_RE = /已取消|已停止|聊天已切换|提取期间聊天已切换|回复版本已变化|输入或回复版本已变化|来源核验未通过|来源已变化|\b(?:401|402|403|404)\b|unauthorized|forbidden|invalid.?api.?key|insufficient|quota|balance|余额|密钥|api\s*key|需要填写接口地址|未配置|模型输出达到长度上限|output_limit|context_length|maximum context|token limit|too long|超出.*上限/i;
const TRANSIENT_TURN_ERROR_RE = /\b(?:408|429|500|502|503|504|520|522|524)\b|network|failed to fetch|load failed|timeout|timed out|econnreset|etimedout|socket|connection|rate.?limit|too many requests|overloaded|busy|service unavailable|bad gateway|gateway|暂不可用|超时|网络|限流|拥挤|繁忙|断开|未返回摘要内容|未正常完成输出|空回答|empty/i;

export function isTransientTurnError(error) {
    if (!error) return false;
    if (error.name === 'AbortError') return false;
    if (error.code === 'output_limit' || error.code === 'chat_switched' || error.code === 'chat_not_ready') return false;
    const msg = String(error.message || error || '');
    if (!msg || NON_RETRYABLE_TURN_ERROR_RE.test(msg)) return false;
    return TRANSIENT_TURN_ERROR_RE.test(msg);
}

export function createTurnProcessingController({
    getContext,
    getChat,
    getChatMetadata,
    ensureState,
    summarySources,
    getHash,
    blockTypes,
    stripPostProcessNoise,
    extractAllTaggedBlocks,
    normalizeGeneratedBakemono,
    createDraft,
    defaultInlineSummaryPrompt,
    commitDraft,
    saveState,
    formatSourceRange,
    toastr,
    updateInjectionFromSummaries,
    saveChatConditional,
    scheduleRenderAll,
    syncInjection,
    renderWorkbenchScope,
    workbenchRenderScopes,
    getSourceMessageIdsFromBlocks,
    renderGenerationPrompt,
    defaultTurnSummaryPrompt,
    getSourceStart,
    stripHtml,
    stripConfiguredTags,
    filterTextByConfiguredTags,
    parseList,
    turnProcessingModes,
    runGeneration,
    callGenerationModel,
    extractTaggedContent,
    isChatReady = () => true,
    getChatIdentity = () => '',
    captureOwnership = () => null,
    verifyOwnership = () => null,
    waitUntilIdle = null,
    wait = ms => new Promise(resolve => setTimeout(resolve, ms)),
    retryDelays = TURN_RETRY_DELAYS,
} = {}) {
    let inlineCaptureTimer = null;
    const healAttempts = new Map();
    const MAX_HEAL_ATTEMPT_ENTRIES = 200;
    function healAttemptKey(floorId, signature, targetState = ensureState()) {
        const scope = String(
            getChatIdentity?.()
            || targetState?.chatGuard?.ownerChatId
            || targetState?.chatGuard?.ownerIntegrity
            || 'default',
        );
        return `${scope}|${floorId}|${signature}`;
    }
    function noteHealAttempt(key, count) {
        healAttempts.delete(key);
        healAttempts.set(key, count);
        while (healAttempts.size > MAX_HEAL_ATTEMPT_ENTRIES) {
            healAttempts.delete(healAttempts.keys().next().value);
        }
    }
    // Replies of older versions carry a <rpEvents> block; it is never summary material.
    const stripRpProtocol = text => String(text || '').replace(/<rpEvents\b[^>]*>[\s\S]*?(?:<\/rpEvents\s*>|$)/gi, '').trim();

    function isSameTurnSave(expectedState, capturedOwner) {
        const live = ensureState();
        if (isChatReady() === false || live?.__detached === true) return false;
        if (live === expectedState) {
            if (!capturedOwner) return true;
            const verdict = verifyOwnership(capturedOwner);
            return !verdict || verdict.same;
        }
        return Boolean(capturedOwner && verifyOwnership(capturedOwner)?.same);
    }

    function getTurnExcludeTags(state = ensureState()) {
        return [...new Set([
            ...parseList(state.scanRules?.excludeTags || ''),
            ...parseList(state.turnSummary?.excludeTags || ''),
            ...POST_REPLY_TAGS,
        ])];
    }

    function stripExcludedTurnContent(value, state = ensureState(), options = {}) {
        const filtered = filterTextByConfiguredTags(stripPostReplyTags(String(value || '')), {
            includeTags: options.applyIncludeTags
                ? parseList(state.turnSummary?.includeTags || '')
                : [],
            excludeTags: getTurnExcludeTags(state),
        });
        return stripPostProcessNoise(filtered);
    }

    function buildAssistantTurnAt(index, sourceChat = getContext().chat || getChat() || []) {
        const message = sourceChat[index];
        if (!message || message.is_user || message.is_system || !String(message.mes || '').trim()) {
            return null;
        }
        const sourceMessageIds = [index];
        let userMessage = null;
        for (let userIndex = index - 1; userIndex >= 0; userIndex--) {
            const candidate = sourceChat[userIndex];
            if (!candidate) continue;
            if (candidate.is_user) {
                userMessage = { ...candidate, messageId: userIndex };
                sourceMessageIds.unshift(userIndex);
                break;
            }
            if (!candidate.is_system) break;
        }
        return {
            assistantMessage: { ...message, messageId: index },
            userMessage,
            sourceMessageIds,
        };
    }

    function findLatestAssistantTurn() {
        const sourceChat = getContext().chat || getChat() || [];
        for (let index = sourceChat.length - 1; index >= 0; index--) {
            const turn = buildAssistantTurnAt(index, sourceChat);
            if (turn) return turn;
        }
        return null;
    }

    function hasStoredTurnSummaryForMessage(messageId, state = ensureState()) {
        const targetId = Number(messageId);
        return [...(state.drafts || []), ...(state.storySummaries || [])].some(item => (
            item?.metadata?.sourceKind === 'turn'
            && (item.sourceMessageIds || []).some(id => Number(id) === targetId)
        ));
    }

    function hasAnySummaryForMessage(messageId, state = ensureState()) {
        const targetId = Number(messageId);
        return [...(state.drafts || []), ...(state.storySummaries || [])].some(item => (
            (item?.sourceMessageIds || []).some(id => Number(id) === targetId)
        ));
    }

    function buildTurnBlocksForTurn(turn, state = ensureState()) {
        if (!turn) return [];
        const blocks = [];
        // First turn: the 开场白 before the first user message was never recorded, so it goes into this request.
        const sourceChat = getContext().chat || getChat() || [];
        if (turn.userMessage && turn.userMessage.messageId === firstUserFloor(sourceChat)) {
            for (const floor of openingFloors(sourceChat)) {
                if ((state.blocks || []).some(block => block.messageId === floor && block.sourceKind !== 'raw' && !block.isGeneratedSummary)) continue;
                const message = sourceChat[floor];
                blocks.push({
                    hash: getHash(`turn-opening|${floor}|${message.mes || ''}`),
                    type: blockTypes.STORY,
                    messageId: floor,
                    blockIndex: 0,
                    title: `开场白 ${floor}`,
                    content: stripExcludedTurnContent(message.mes || '', state, { applyIncludeTags: true }),
                    sourceFilter:'turn-v1',sourceExcludeTags:getTurnExcludeTags(state),sourceIncludeTags:parseList(state.turnSummary?.includeTags || ''),
                });
            }
        }
        if (state.turnSummary.includeUserMessage !== false && turn.userMessage) {
            blocks.push({
                hash: getHash(`turn-user|${turn.userMessage.messageId}|${turn.userMessage.mes || ''}`),
                type: blockTypes.STORY,
                messageId: turn.userMessage.messageId,
                blockIndex: 0,
                title: `用户楼层 ${turn.userMessage.messageId}`,
                content: stripExcludedTurnContent(turn.userMessage.mes || '', state),
                sourceFilter:'turn-v1',sourceExcludeTags:getTurnExcludeTags(state),sourceIncludeTags:[],
            });
        }
        const assistantContent = stripExcludedTurnContent(turn.assistantMessage.mes || '', state, { applyIncludeTags: true });
        if (!assistantContent.trim()) {
            return [];
        }
        blocks.push({
            hash: getHash(`turn-assistant|${turn.assistantMessage.messageId}|${turn.assistantMessage.mes || ''}`),
            type: blockTypes.STORY,
            messageId: turn.assistantMessage.messageId,
            blockIndex: 0,
            title: `正文楼层 ${turn.assistantMessage.messageId}`,
            content: assistantContent,
            sourceFilter:'turn-v1',sourceExcludeTags:getTurnExcludeTags(state),sourceIncludeTags:parseList(state.turnSummary?.includeTags || ''),
        });
        return blocks.filter(block => block.content.trim());
    }

    function buildLatestTurnBlocks(state = ensureState()) {
        return buildTurnBlocksForTurn(findLatestAssistantTurn(), state);
    }
    
    async function captureInlineGenerationFromLatestMessage() {
        const state = ensureState();
        const capturedRp = false;
        if (ensureState() !== state) throw new Error('提取期间聊天已变化');
        if (!state.inlineGeneration?.summaryEnabled) {
            return false;
        }
        const turn = findLatestAssistantTurn();
        if (!turn) {
            return false;
        }
        const message = getChat()[turn.assistantMessage.messageId];
        const text = String(message?.mes || '');
        if (!text.trim()) {
            return false;
        }
        const cleanText = stripPostReplyTags(text);
        const signature = getHash(`inline|${turn.assistantMessage.messageId}|${cleanText}`);
        if (state.inlineGeneration.lastProcessedSignature === signature) {
            return capturedRp;
        }
        const sourceMessageIds = turn.sourceMessageIds || [turn.assistantMessage.messageId];
        let changedMessage = false;
        let capturedSomething = capturedRp;
    
        if (state.inlineGeneration.summaryEnabled) {
            const floorId = Number(turn.assistantMessage.messageId);
            const existingHashes = new Set(
                [...(state.storySummaries || []), ...(state.drafts || [])]
                    .filter(item => (item?.sourceKind === 'inline' || item?.metadata?.sourceKind === 'inline')
                        && (item.sourceMessageIds || []).some(id => Number(id) === floorId))
                    .map(item => getHash(String(item.content || '').trim())),
            );
            for (const content of extractAllTaggedBlocks(text, 'bakemono')) {
                const normalized = normalizeGeneratedBakemono(content);
                if (existingHashes.has(getHash(String(normalized || '').trim()))) continue;
                const draft = createDraft({
                    kind: blockTypes.STORY,
                    content: normalized,
                    sourceHashes: [],
                    sourceMessageIds,
                    prompt: state.inlineGeneration.summaryPrompt || defaultInlineSummaryPrompt,
                    trigger: 'inline_summary',
                    metadata: {
                        inputSnapshot:summarySources?.capture([{hash:'inline-'+turn.assistantMessage.messageId,messageId:turn.assistantMessage.messageId,sourceKind:'tag',matchedTag:'bakemono',content}],state),
                        sourceKind: 'inline',
                        sourceRange: formatSourceRange(sourceMessageIds),
                        sourceSortKey: getSourceStart(sourceMessageIds),
                    },
                });
                const committed = await commitDraft(draft.id, draft.content, { silent: true });
                if (committed) {
                    existingHashes.add(getHash(String(normalized || '').trim()));
                    capturedSomething = true;
                }
            }
        }
    
    
        const liveAfterCapture = ensureState();
        if (!liveAfterCapture?.__detached && liveAfterCapture?.inlineGeneration) {
            liveAfterCapture.inlineGeneration.lastProcessedMessageId = turn.assistantMessage.messageId;
            liveAfterCapture.inlineGeneration.lastProcessedSignature = signature;
        }
        saveState();
        updateInjectionFromSummaries();
        if (changedMessage || capturedSomething) {
            await saveChatConditional();
        }
        if (capturedSomething) {
            scheduleRenderAll();
        }
        return capturedSomething;
    }
    
    function cancelInlineCapture() {
        clearTimeout(inlineCaptureTimer);
        inlineCaptureTimer = null;
    }

    function scheduleInlineGenerationCapture(reason = '') {
        const scheduledState = ensureState();
        const scheduledOwner = captureOwnership();
        clearTimeout(inlineCaptureTimer);
        inlineCaptureTimer = setTimeout(async () => {
            inlineCaptureTimer = null;
            if (!isSameTurnSave(scheduledState, scheduledOwner)) return;
            try {
                const captured = await captureInlineGenerationFromLatestMessage();
                if (!captured) {
                    return;
                }
                syncInjection();
                if (reason) {
                    renderWorkbenchScope(workbenchRenderScopes.SUMMARY, `已复查随正文输出：${reason}`);
                } else {
                    renderWorkbenchScope(workbenchRenderScopes.SUMMARY);
                }
            } catch (error) {
                console.warn('[BakemonoMemory] delayed inline capture failed', error);
            }
        }, 1200);
    }
    
    function buildTurnSummaryPrompt(blocks, state = ensureState()) {
        const sourceIds = getSourceMessageIdsFromBlocks(blocks);
        return [storyTimeContext(state), renderGenerationPrompt(state.turnSummary.prompt || defaultTurnSummaryPrompt, blocks, {
            sourceRange: formatSourceRange(sourceIds),
            suggestedTitle: `正文摘要 ${state.storySummaries.length + state.drafts.filter(draft => draft.kind === blockTypes.STORY).length + 1}`,
        })].filter(Boolean).join('\n\n');
    }
    
    function getCurrentCharacterForReference() {
        const context = getContext();
        return context.characters?.[context.characterId] || null;
    }
    
    function getCharacterReferenceContext() {
        const context = getContext();
        const character = getCurrentCharacterForReference();
        if (!character) {
            return '';
        }
        const data = character.data || {};
        const fields = [
            ['角色名', character.name || data.name],
            ['角色描述', character.description || data.description],
            ['性格', character.personality || data.personality],
            ['场景', character.scenario || data.scenario],
            ['创作者备注', character.creator_notes || data.creator_notes],
            ['系统提示', getChatMetadata?.()?.system_prompt || data.system_prompt],
            ['用户人设', context.powerUserSettings?.persona_description],
        ];
        return fields
            .map(([label, value]) => String(value || '').trim() ? `【${label}】\n${String(value).trim()}` : '')
            .filter(Boolean)
            .join('\n\n');
    }
    
    function buildWorldInfoScanMessages(blocks = []) {
        const state = ensureState();
        const excludeTags = getTurnExcludeTags(state);
        const sourceIds = new Set(getSourceMessageIdsFromBlocks(blocks));
        const context = getContext();
        const sourceChat = context.chat || getChat() || [];
        const recentStart = Math.max(0, sourceChat.length - 12);
        return sourceChat
            .map((message, messageId) => ({ message, messageId }))
            .filter(({ message }) => message?.mes && !message.is_system)
            .filter(({ messageId }) => sourceIds.has(messageId) || messageId >= recentStart)
            .map(({ message, messageId }) => {
                const cleaned = stripConfiguredTags(message.mes || '', excludeTags);
                return `${message.is_user ? context.name1 || '用户' : context.name2 || '助手'} #${messageId}: ${stripHtml(cleaned)}`;
            })
            .reverse();
    }
    
    function getWorldInfoGlobalScanData() {
        const context = getContext();
        const character = getCurrentCharacterForReference();
        const data = character?.data || {};
        return {
            trigger: 'quiet',
            personaDescription: String(context.powerUserSettings?.persona_description || ''),
            characterDescription: String(character?.description || data.description || ''),
            characterPersonality: String(character?.personality || data.personality || ''),
            characterDepthPrompt: String(data.extensions?.depth_prompt?.prompt || data.character_depth_prompt || ''),
            scenario: String(character?.scenario || data.scenario || ''),
            creatorNotes: String(character?.creator_notes || data.creator_notes || ''),
        };
    }
    
    async function getWorldInfoReferenceContext(blocks = [], state = ensureState()) {
        if (!state.turnSummary.includeWorldInfo) {
            return '';
        }
        const context = getContext();
        if (typeof context.getWorldInfoPrompt !== 'function') {
            return '';
        }
        try {
            const result = await context.getWorldInfoPrompt(
                buildWorldInfoScanMessages(blocks),
                Math.max(1024, Number(state.turnSummary.worldInfoMaxContext || 4096)),
                true,
                getWorldInfoGlobalScanData(),
            );
            return stripConfiguredTags(
                String(result?.worldInfoString || ''),
                getTurnExcludeTags(state),
            ).trim();
        } catch (error) {
            console.warn('[BakemonoMemory] failed to read world info for turn summary', error);
            toastr.warning(`世界书参考读取失败：${error?.message || error}`);
            return '';
        }
    }
    
    async function buildTurnReferenceSystemPrompt(blocks, purpose = 'summary', state = ensureState(), { includeRp = purpose === 'summary' } = {}) {
        const sections = [];
        if (state.turnSummary.includeCharacterContext !== false) {
            const characterContext = getCharacterReferenceContext();
            if (characterContext) {
                sections.push(`## 角色卡/人设参考\n${characterContext}`);
            }
        }
        const worldInfo = await getWorldInfoReferenceContext(blocks, state);
        if (worldInfo) {
            sections.push(`## 世界书命中参考\n${worldInfo}`);
        }
        const manual = String(state.turnSummary.referenceContext || '').trim();
        if (manual) {
            sections.push(`## 用户手动参考资料\n${manual}`);
        }
        const base = '你是剧情剪辑台的正文摘要器。只总结输入正文，不续写剧情。输出必须包含 summaryDraft 标签。';
        return sections.length
            ? `${base}\n\n以下是摘要/填表时必须参考的人设与世界观资料。它们只用于理解正文，不代表本轮新发生事件；不要把参考资料当成本轮剧情直接写入。\n\n${sections.join('\n\n')}`
            : base;
    }
    
    
    
    
    
    
    
    
    
    
    
    
    function turnSignatureOf(blocks) {
        const sourceInputs = blocks.map(block => ({
            ...block,
            isUser: !!getChat()[block.messageId]?.is_user,
            variant: getChat()[block.messageId]?.swipe_id ?? getChat()[block.messageId]?.swipeId ?? 0,
        }));
        return {
            sourceInputs,
            signature: getHash(JSON.stringify(sourceInputs.map(input => [input.messageId, input.content, input.variant, input.isUser]))),
        };
    }

    async function processTurnForFloor(turn, options = {}) {
        const state = ensureState();
        const floorId = turn.assistantMessage.messageId;
        const blocks = buildTurnBlocksForTurn(turn, state);
        if (!blocks.length) {
            if (options.manual) toastr.info('最新正文为空，无法摘要。');
            return { status: 'empty', floorId };
        }

        const capturedOwner = captureOwnership();
        const inputSnapshot = summarySources?.capture(blocks, state);
        const { sourceInputs, signature } = turnSignatureOf(blocks);
        if (!options.manual && !options.isHeal && state.turnSummary.lastRun?.status === 'failed' && state.turnSummary.lastRun.signature === signature) {
            return { status: 'skipped_failed', floorId };
        }

        const assertInputs = () => {
            if (!isSameTurnSave(state, capturedOwner)) throw new Error('摘要生成期间聊天已切换，本次结果未写入');
            const live = ensureState();
            if (inputSnapshot) return summarySources.validate(inputSnapshot, live);
            for (const input of sourceInputs) {
                const message = getChat()[input.messageId];
                const content = stripPostProcessNoise(filterTextByConfiguredTags(stripPostReplyTags(message?.mes || ''), {
                    includeTags: input.sourceIncludeTags, excludeTags: input.sourceExcludeTags,
                }));
                if (!message || !!message.is_user !== input.isUser || content !== input.content
                    || (message.swipe_id ?? message.swipeId ?? 0) !== input.variant) {
                    throw new Error('第 ' + input.messageId + ' 楼的摘要输入或回复版本已变化，请重新处理该楼');
                }
            }
        };

        const rawRetry = state.turnSummary?.retryCount;
        const maxRetries = options.manual
            ? 0
            : (rawRetry === undefined || rawRetry === null || rawRetry === ''
                ? 2
                : Math.max(0, Math.min(3, Number.isFinite(Number(rawRetry)) ? Math.round(Number(rawRetry)) : 2)));

        const startLabel = options.manual
            ? '正在处理最新正文...'
            : options.isHeal
                ? `正在自动补写第 ${floorId} 楼缺失摘要...`
                : '正在自动生成正文摘要草稿...';
        const doneLabel = options.manual
            ? '最新正文已处理'
            : options.isHeal
                ? `第 ${floorId} 楼缺失摘要已补齐`
                : '正文摘要草稿已生成';

        let outcome = { status: 'done', floorId, committed: false };
        await runGeneration(startLabel, async () => {
            if (!options.isHeal) {
                state.turnSummary.lastRun = { status: 'running', messageId: floorId, signature };
            }
            try {
                let summaryContent = '';
                let lastError = null;
                for (let attempt = 0; attempt <= maxRetries; attempt++) {
                    if (attempt > 0) {
                        const delay = retryDelays[Math.min(attempt - 1, retryDelays.length - 1)] ?? 3000;
                        renderWorkbenchScope(workbenchRenderScopes.TABLES, `第 ${floorId} 楼摘要重试中（第 ${attempt}/${maxRetries} 次）...`);
                        await wait(delay);
                    }
                    try {
                        if (typeof waitUntilIdle === 'function') {
                            await waitUntilIdle({ manual: !!options.manual });
                        }
                        assertInputs();
                        const liveBeforeCall = ensureState();
                        const summaryResult = await callGenerationModel({
                            prompt: buildTurnSummaryPrompt(blocks, liveBeforeCall),
                            systemPrompt: await buildTurnReferenceSystemPrompt(blocks, 'summary', liveBeforeCall),
                        });
                        if (!isSameTurnSave(state, capturedOwner)) throw new Error('提取期间聊天已切换');
                        const summaryText = stripRpProtocol(summaryResult);
                        assertInputs();
                        const parsed = normalizeGeneratedBakemono(extractTaggedContent(summaryText, 'summaryDraft') || summaryText);
                        if (!String(parsed).trim()) throw new Error('本轮未返回摘要内容');
                        summaryContent = parsed;
                        lastError = null;
                        break;
                    } catch (err) {
                        lastError = err;
                        if (attempt >= maxRetries || !isTransientTurnError(err) || !isSameTurnSave(state, capturedOwner)) {
                            throw err;
                        }
                    }
                }
                if (lastError) throw lastError;
                if (!isSameTurnSave(state, capturedOwner)) throw new Error('提取期间聊天已切换');

                const liveBeforeDraft = ensureState();
                const summaryDraft = createDraft({
                    kind: blockTypes.STORY,
                    content: summaryContent,
                    sourceHashes: [],
                    sourceMessageIds: getSourceMessageIdsFromBlocks(blocks),
                    prompt: buildTurnSummaryPrompt(blocks, liveBeforeDraft),
                    trigger: options.manual ? 'turn_manual' : options.isHeal ? 'turn_heal' : 'turn_auto',
                    metadata: {
                        inputSnapshot,
                        sourceKind: 'turn',
                        sourceRange: formatSourceRange(getSourceMessageIdsFromBlocks(blocks)),
                        sourceSortKey: getSourceStart(getSourceMessageIdsFromBlocks(blocks)),
                    },
                });
                let committedSummary = null;
                if (liveBeforeDraft.turnSummary.saveMode === 'commit') {
                    committedSummary = await commitDraft(summaryDraft.id, summaryDraft.content, { silent: true });
                    if (!committedSummary) {
                        throw new Error(summaryDraft.metadata?.inputError || '摘要自动保存未通过来源核验，已保留在草稿箱');
                    }
                }

                const liveAfterCommit = ensureState();
                if (!liveAfterCommit?.__detached && liveAfterCommit?.turnSummary) {
                    const prevId = Number(liveAfterCommit.turnSummary.lastProcessedMessageId);
                    if (!Number.isFinite(prevId) || floorId >= prevId) {
                        liveAfterCommit.turnSummary.lastProcessedMessageId = floorId;
                    }
                    if (!options.isHeal || liveAfterCommit.turnSummary.lastRun?.messageId === floorId) {
                        liveAfterCommit.turnSummary.lastRun = { status: 'done', messageId: floorId };
                    }
                }
                healAttempts.delete(healAttemptKey(floorId, signature, liveAfterCommit));
                saveState();
                updateInjectionFromSummaries();
                await saveChatConditional();
                const savedText = liveAfterCommit.turnSummary?.saveMode === 'commit' ? '已保存到长期记忆。' : '摘要进入草稿箱。';
                renderWorkbenchScope(
                    workbenchRenderScopes.TABLES,
                    options.manual
                        ? `最新正文已处理，${savedText}`
                        : options.isHeal
                            ? `第 ${floorId} 楼缺失摘要已自动补齐，${savedText}`
                            : `正文摘要已自动生成，${savedText}`,
                );
                outcome = { status: 'done', floorId, committed: Boolean(committedSummary) };
            } catch (error) {
                if (!options.isHeal && isSameTurnSave(state, capturedOwner)) {
                    const liveOnErr = ensureState();
                    if (liveOnErr?.turnSummary) {
                        liveOnErr.turnSummary.lastRun = { status: 'failed', messageId: floorId, signature, error: error?.message || '摘要处理失败' };
                    }
                }
                throw error;
            }
        }, doneLabel, workbenchRenderScopes.TABLES);
        return outcome;
    }

    async function processLatestTurnSummary(options = {}) {
        const state = ensureState();
        const mode = state.turnSummary.processingMode || turnProcessingModes.BOTH;
        const shouldGenerateSummary = mode !== turnProcessingModes.TABLE;
        if (!shouldGenerateSummary || (!state.turnSummary.enabled && !options.manual)) {
            return;
        }
        const turn = findLatestAssistantTurn();
        if (!turn) {
            if (options.manual) toastr.info('没有找到可处理的最新正文。');
            return;
        }
        if (!options.manual && firstUserFloor(getContext().chat || getChat() || []) < 0) {
            return;
        }
        if (!options.manual && state.turnSummary.lastProcessedMessageId === turn.assistantMessage.messageId) {
            return;
        }
        if (!options.manual && hasStoredTurnSummaryForMessage(turn.assistantMessage.messageId, state)) {
            state.turnSummary.lastProcessedMessageId = turn.assistantMessage.messageId;
            saveState();
            await saveChatConditional();
            return;
        }
        return await processTurnForFloor(turn, options);
    }

    async function healMissingTurnSummaries(floorIds = []) {
        const state = ensureState();
        const mode = state.turnSummary?.processingMode || turnProcessingModes.BOTH;
        if (mode === turnProcessingModes.TABLE || !state.turnSummary?.enabled || !state.turnSummary?.auto || state.turnSummary?.autoHealGaps === false) {
            return { healed: [], drafted: [], failed: [], exhausted: [], aborted: false };
        }
        const uniqueFloors = [...new Set((Array.isArray(floorIds) ? floorIds : []).map(Number).filter(Number.isInteger))]
            .sort((a, b) => a - b);
        if (!uniqueFloors.length || uniqueFloors.length > MAX_AUTO_HEAL_GAPS) {
            return { healed: [], drafted: [], failed: [], exhausted: [], aborted: false };
        }

        const capturedOwner = captureOwnership();
        const healed = [];
        const drafted = [];
        const failed = [];
        const exhausted = [];
        let aborted = false;

        for (const floorId of uniqueFloors) {
            if (!isSameTurnSave(state, capturedOwner)) { aborted = true; break; }
            const live = ensureState();
            if (hasAnySummaryForMessage(floorId, live)) continue;
            const turn = buildAssistantTurnAt(floorId);
            if (!turn) continue;
            const blocks = buildTurnBlocksForTurn(turn, live);
            if (!blocks.length) continue;
            const { signature } = turnSignatureOf(blocks);
            const attemptKey = healAttemptKey(floorId, signature, live);
            const tried = healAttempts.get(attemptKey) || 0;
            if (tried >= MAX_HEAL_ATTEMPTS_PER_FLOOR) {
                exhausted.push(floorId);
                continue;
            }
            noteHealAttempt(attemptKey, tried + 1);
            try {
                const res = await processTurnForFloor(turn, { manual: false, isHeal: true });
                if (res?.status === 'done') {
                    if (res.committed) healed.push(floorId);
                    else drafted.push(floorId);
                }
            } catch (error) {
                failed.push({ floorId, error: error?.message || String(error) });
                if (!isTransientTurnError(error) || !isSameTurnSave(state, capturedOwner)) {
                    aborted = true;
                    break;
                }
            }
        }
        return { healed, drafted, failed, exhausted, aborted };
    }

    return {
        buildLatestTurnBlocks,
        buildTurnReferenceSystemPrompt,
        buildTurnSummaryPrompt,
        buildWorldInfoScanMessages,
        captureInlineGenerationFromLatestMessage,
        findLatestAssistantTurn,
        getCharacterReferenceContext,
        getCurrentCharacterForReference,
        getWorldInfoGlobalScanData,
        getWorldInfoReferenceContext,
        healMissingTurnSummaries,
        processLatestTurnSummary,
        scheduleInlineGenerationCapture,
        cancelInlineCapture,
    };
}

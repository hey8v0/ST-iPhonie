import {activeStoryCoverage, isMemoryCurrent} from '../memory/story-state.js';
import {resolveSummaryGraph, getSummaryStatus, summarySourceFloors} from '../memory/summary-provenance.js';
import {inspectSummaryMaterials} from '../summary/material-quality.js';
import {openingFloors} from '../shared/opening.js';
import {POST_REPLY_TAGS, stripPostReplyTags, buildProseAnchors, proseStillIntact} from '../shared/text.js';

export const BACKFILL_LIMITS = Object.freeze({
    BACKFILL_MAX_BATCH_FLOORS: 100,
    BACKFILL_DEFAULT_BATCH_FLOORS: 50,
    BACKFILL_MIN_CHARS: 4000,
    BACKFILL_MAX_CHARS: 60000,
    BACKFILL_DEFAULT_CHARS: 16000,
    MISSING_MAX_BATCH_FLOORS: 20,
    MISSING_DEFAULT_BATCH_FLOORS: 5,
    MISSING_MIN_CHARS: 3000,
    MISSING_MAX_CHARS: 30000,
    MISSING_DEFAULT_CHARS: 10000,
});

export function splitBlocksByBudget(blocks, maxCount, maxChars = 0) {
    const countLimit = Math.max(1, Math.round(Number(maxCount) || 1));
    const charLimit = Number.isFinite(Number(maxChars)) && Number(maxChars) > 0 ? Math.round(Number(maxChars)) : 0;
    const groups = [];
    let current = [];
    let currentChars = 0;
    for (const block of blocks || []) {
        const len = String(block?.content || '').length;
        if (current.length > 0 && (current.length >= countLimit || (charLimit > 0 && currentChars + len > charLimit))) {
            groups.push({ blocks: current, totalChars: currentChars });
            current = [];
            currentChars = 0;
        }
        current.push(block);
        currentChars += len;
    }
    if (current.length) {
        groups.push({ blocks: current, totalChars: currentChars });
    }
    return groups;
}

export function createSummaryBackfillController({
    query,
    getIsBusy,
    getState,
    summarySources,
    getContext,
    getFallbackChat,
    parseList,
    stripConfiguredTags,
    extractConfiguredTagBlocks,
    stripPostProcessNoise,
    unique,
    getHash,
    getMessageVariantKey,
    getFiniteMessageIds,
    formatSourceRange,
    getSourceStart,
    getSourceEnd,
    blockTypes,
    defaultAutomation,
    defaultMissingSummaryPrompt,
    buildStoryUserPrompt,
    buildStageSystemPrompt,
    buildTurnReferenceSystemPrompt,
    createDraft,
    enqueueSummaryTask,
    parseMessageRangeInput,
    saveState,
    renderWorkbenchScope,
    workbenchRenderScopes,
    toastr,
    confirmDanger,
}) {
    function makeBackfillBatchMetadata(blocks, index, total, totalChars = 0) {
        const sourceMessageIds = blocks.map(block => block.messageId).filter(Number.isFinite);
        const batchIndex = index + 1;
        const sourceRange = formatSourceRange(sourceMessageIds);
        return {
            batchIndex,
            batchTotal: total,
            totalChars: totalChars || blocks.reduce((sum, b) => sum + String(b?.content || '').length, 0),
            sourceRange,
            sourceStart: getSourceStart(sourceMessageIds),
            sourceEnd: getSourceEnd(sourceMessageIds),
            sourceSortKey: getSourceStart(sourceMessageIds),
            suggestedTitle: `旧正文补课 第${batchIndex}批（${sourceRange}）`,
            lockTitle: true,
            sourceKind: 'backfill',
            trigger: 'backfill',
        };
    }

    function sizing(mode, options, state) {
        const prefix = mode === 'backfill' ? 'BACKFILL' : 'MISSING';
        const limits = BACKFILL_LIMITS;
        const raw = options.maxChars ?? state.automation[mode === 'backfill' ? 'backfillMaxChars' : 'missingMaxChars'];
        const batchSize = Math.max(1, Math.min(limits[prefix + '_MAX_BATCH_FLOORS'],
            Math.round(Number(options.batchSize) || limits[prefix + '_DEFAULT_BATCH_FLOORS'])));
        const maxChars = Math.max(limits[prefix + '_MIN_CHARS'], Math.min(limits[prefix + '_MAX_CHARS'],
            Math.round(Number(raw) || limits[prefix + '_DEFAULT_CHARS'])));
        return { batchSize, maxChars };
    }

    function pendingCoverage(state, graph, floors, hashes) {
        const pending = [
            ...state.drafts.filter(draft => !draft.metadata?.inputError && !inspectSummaryMaterials([draft]).invalid.length),
            ...state.taskQueue.filter(task => ['queued', 'running'].includes(task.status)),
        ].filter(item => item.kind === blockTypes.STORY);
        for (const item of pending) {
            const snapshot = item.metadata?.inputSnapshot;
            if (snapshot && summarySources?.validate) {
                try {
                    summarySources.validate(snapshot, state);
                    for (const id of summarySourceFloors(state, { provenance: snapshot }, graph)) floors.add(id);
                } catch { continue; } // Edited sources must stay eligible.
            }
            for (const hash of item.sourceHashes || []) hashes.add(hash);
        }
        return pending.some(item => item.trigger?.startsWith('missing_summary'));
    }

    function buildBackfillBatches(options = {}) {
        const state = getState();
        const sourceChat = getContext().chat || getFallbackChat() || [];
        const excludeTags = parseList(state.scanRules.excludeTags);
        const includeHidden = state.scanRules.includeHidden !== false;
        const { batchSize, maxChars } = sizing('backfill', options, state);
        const rangeIds = options.rangeIds instanceof Set ? options.rangeIds : null;
        summarySources?.refresh(state);
        const graph = resolveSummaryGraph(state);
        const currentStorySummaries = state.storySummaries.filter(summary => isMemoryCurrent(state, summary, graph));
        const covered = new Set([
            ...graph.coveredStoryHashes,
            ...currentStorySummaries.flatMap(summary => summary.sourceHashes || []),
        ]);
        const coveredMessageIds = new Set(currentStorySummaries.flatMap(summary => getFiniteMessageIds(summary.sourceMessageIds || [])));
        const hasPendingMissing = pendingCoverage(state, graph, coveredMessageIds, covered);
        const missingTags = unique([...excludeTags, ...getConfiguredSummaryTags(state)]);
        const rawBlocks = [];

        sourceChat.forEach((message, messageId) => {
            if (rangeIds && !rangeIds.has(messageId)) {
                return;
            }
            if (!message?.mes || (message.is_system && !includeHidden)) {
                return;
            }
            const text = stripConfiguredTags(message.mes, excludeTags).trim();
            if (!text) {
                return;
            }
            const hash = getHash(`backfill|${messageId}|${text}`);
            if (covered.has(hash) || coveredMessageIds.has(messageId)) {
                return;
            }
            // A pending per-floor draft and a raw compression use different hashes.
            // Match its exact variant too, without hiding a later edit or reroll.
            if (!message.is_user && hasPendingMissing) {
                const cleaned = stripConfiguredTags(stripPostProcessNoise(stripPostReplyTags(message.mes)), missingTags).trim();
                if (covered.has(missingHash(messageId, message, cleaned))) return;
            }
            rawBlocks.push({
                hash,
                type: blockTypes.STORY,
                messageId,
                blockIndex: 0,
                title: message.is_user ? `用户 #${messageId}` : `助手 #${messageId}`,
                content: text,
                sourceKind: 'raw',
            });
        });

        const groups = splitBlocksByBudget(rawBlocks, batchSize, maxChars);
        const total = groups.length;
        return groups.map((group, index) => ({
            blocks: group.blocks,
            metadata: makeBackfillBatchMetadata(group.blocks, index, total, group.totalChars),
        }));
    }

    function getConfiguredSummaryTags(state = getState()) {
        const nonSummaryTags = new Set(['content', 'thinking', 'think', 'reasoning', 'tableedit', 'tablethink', 'rpevents', 'rpstate']);
        const scanSummaryTags = parseList(state.scanRules.includeTags)
            .filter(tag => tag && !nonSummaryTags.has(String(tag).trim().toLowerCase()));
        return unique([
            ...scanSummaryTags,
            ...parseList(state.vectorMemory?.summaryTags || ''),
            'bakemono',
            'summaryDraft',
        ].filter(tag => tag && !nonSummaryTags.has(String(tag).trim().toLowerCase())));
    }

    function messageHasConfiguredSummary(message, state = getState()) {
        return extractConfiguredTagBlocks(message?.mes || '', getConfiguredSummaryTags(state))
            .some(block => !inspectSummaryMaterials([block]).invalid.length);
    }

    function missingHash(messageId, message, cleaned) {
        return getHash(`missing-summary|${messageId}|${getMessageVariantKey(message)}|${cleaned}`);
    }

    function buildMissingSummaryTargets(options = {}) {
        const state = getState();
        const sourceChat = getContext().chat || getFallbackChat() || [];
        const includeHidden = state.scanRules.includeHidden !== false;
        const rangeIds = options.rangeIds instanceof Set ? options.rangeIds : null;
        const excludeTags = unique([...parseList(state.scanRules.excludeTags), ...getConfiguredSummaryTags(state)]);
        summarySources?.refresh(state);
        const graph = resolveSummaryGraph(state);
        const rememberedFloors = new Set(graph.nodes.filter(node => node.saved
            && getSummaryStatus(state, node, graph).valid && !inspectSummaryMaterials([node]).invalid.length)
            .flatMap(node => summarySourceFloors(state, node, graph)));
        const existingSourceHashes = new Set();
        pendingCoverage(state, graph, rememberedFloors, existingSourceHashes);
        const targets = [];
        // 开场白 is recorded with the first reply, so the floor index never counts it as missing; neither does 补写,
        // unless the range names it.
        const pluginHidden = new Set([...(state.hiddenMessageIds || []), ...(state.customHiddenMessageIds || []),
            ...(state.autoHideRecent?.managedMessageIds || [])].map(Number));
        const opening = new Set(openingFloors(sourceChat, { hidden: pluginHidden }));

        sourceChat.forEach((message, messageId) => {
            if (rangeIds && !rangeIds.has(messageId)) {
                return;
            }
            if (!message?.mes || message.is_user || (message.is_system && !includeHidden)) {
                return;
            }
            if (opening.has(messageId) && !rangeIds) {
                return;
            }
            if (rememberedFloors.has(messageId) || messageHasConfiguredSummary(message, state)) {
                return;
            }
            const rawText = String(message.mes || '');
            const cleaned = stripConfiguredTags(stripPostProcessNoise(stripPostReplyTags(rawText)), excludeTags).trim();
            if (!cleaned) {
                return;
            }
            const sourceHash = missingHash(messageId, message, cleaned);
            if (existingSourceHashes.has(sourceHash)) {
                return;
            }
            targets.push({
                hash: sourceHash,
                type: blockTypes.STORY,
                messageId,
                blockIndex: 0,
                title: `助手 #${messageId}`,
                content: cleaned,
                sourceKind: 'missing_summary',
                targetMessageHash: getHash(rawText),
                strippedTargetMessageHash: getHash(stripPostReplyTags(rawText).trim()),
                ...buildProseAnchors(rawText),
            });
        });

        return targets;
    }

    function buildMissingSummaryBatches(targets, batchSize, maxChars = BACKFILL_LIMITS.MISSING_DEFAULT_CHARS) {
        const size = Math.max(1, Number(batchSize || 1));
        const charLimit = Number(maxChars) === 0 ? 0 : Math.max(BACKFILL_LIMITS.MISSING_MIN_CHARS, Math.round(Number(maxChars) || BACKFILL_LIMITS.MISSING_DEFAULT_CHARS));
        const groups = splitBlocksByBudget(targets, size, charLimit);
        const total = groups.length;
        return groups.map((group, index) => {
            const ids = group.blocks.map(block => block.messageId).filter(Number.isFinite);
            return {
                blocks: group.blocks,
                metadata: {
                    batchIndex: index + 1,
                    batchTotal: total,
                    totalChars: group.totalChars,
                    sourceRange: formatSourceRange(ids),
                    sourceStart: getSourceStart(ids),
                    sourceEnd: getSourceEnd(ids),
                    sourceSortKey: getSourceStart(ids),
                    sourceKind: 'missing_summary_batch',
                    trigger: 'missing_summary',
                },
            };
        });
    }

    function checkBudget(blocks, maxChars) {
        if (!maxChars) return '';
        const size = blocks.reduce((n, b) => n + b.content.length, 0);
        if (size <= maxChars) return '';
        return `第 ${blocks[0].messageId} 楼所在批次有 ${size} 字，超过 ${maxChars} 字上限。请调高上限或缩小范围跳过该楼。`;
    }

    function planBackfill(options = {}) {
        const mode = options.mode === 'backfill' ? 'backfill' : 'missing';
        const { batchSize, maxChars } = sizing(mode, options, getState());
        const batches = mode === 'backfill'
            ? buildBackfillBatches({ rangeIds: options.rangeIds, batchSize, maxChars })
            : buildMissingSummaryBatches(buildMissingSummaryTargets(options), batchSize, maxChars);
        const ids = batches.flatMap(b => b.blocks.map(x => x.messageId));
        const totalChars = batches.reduce((sum, b) => sum + b.metadata.totalChars, 0);
        const oversized = batches.find(b => b.metadata.totalChars > maxChars);
        const error = oversized && checkBudget(oversized.blocks, maxChars);
        const planKey = getHash(JSON.stringify([mode, batchSize, maxChars, batches.map(b => b.blocks.map(x => [x.messageId, x.hash]))]));
        const preview = {
            mode, batchSize, maxChars, totalChars, planKey, ...(error ? { error } : {}),
            floorCount: ids.length, batchCount: batches.length,
            rangeText: ids.length ? formatSourceRange(ids) : '',
            avgFloorsPerBatch: batches.length ? Math.round(ids.length * 10 / batches.length) / 10 : 0,
        };
        return { batches, preview };
    }

    async function hydrateBackfillTask(task, state = getState()) {
        if (!task) return null;
        if (task.trigger === 'missing_summary_batch' || task.metadata?.lazyMissing) {
            return rebuildMissingTask(task);
        }
        if (task.trigger === 'backfill' || task.metadata?.lazyBackfill) {
            const sourceChat = getContext().chat || getFallbackChat() || [];
            const excludeTags = parseList(state.scanRules.excludeTags);
            const includeHidden = state.scanRules.includeHidden !== false;
            const blocks = [];
            for (const messageId of getFiniteMessageIds(task.sourceMessageIds || [])) {
                const message = sourceChat[messageId];
                if (!message?.mes || (message.is_system && !includeHidden)) continue;
                const text = stripConfiguredTags(message.mes, excludeTags).trim();
                if (!text) continue;
                blocks.push({
                    hash: getHash(`backfill|${messageId}|${text}`),
                    type: blockTypes.STORY,
                    messageId,
                    blockIndex: 0,
                    title: message.is_user ? `用户 #${messageId}` : `助手 #${messageId}`,
                    content: text,
                    sourceKind: 'raw',
                });
            }
            const error = checkBudget(blocks, task.metadata?.maxChars);
            if (error) throw new Error(error);
            if (!blocks.length) {
                throw new Error('这一批旧正文楼层已不存在或内容为空，无法构建摘要请求。');
            }
            return {
                prompt: buildStoryUserPrompt(blocks, task.metadata || {}),
                systemPrompt: buildStageSystemPrompt(),
            };
        }
        return null;
    }

    function buildMissingSummaryBatchPrompt(blocks, metadata = {}, state = getState()) {
        const basePrompt = state.generationPrompts?.missing || defaultMissingSummaryPrompt;
        const template = String(basePrompt || '').trim();
        const blockText = blocks.map(block => [
            `===楼层#${block.messageId}===`,
            block.content,
            `===楼层#${block.messageId}结束===`,
        ].join('\n')).join('\n\n');
        const sourceStart = getSourceStart(blocks.map(block => block.messageId));
        const sourceEnd = getSourceEnd(blocks.map(block => block.messageId));
        const replacements = {
            blocks: blockText,
            batchIndex: metadata.batchIndex ?? '',
            batchTotal: metadata.batchTotal ?? '',
            sourceRange: metadata.sourceRange || formatSourceRange(blocks.map(block => block.messageId)),
            startFloor: Number.isFinite(sourceStart) && sourceStart < Number.MAX_SAFE_INTEGER ? sourceStart : '未知',
            endFloor: Number.isFinite(sourceEnd) && sourceEnd < Number.MAX_SAFE_INTEGER ? sourceEnd : '未知',
            suggestedTitle: metadata.suggestedTitle || '补写缺失摘要',
        };
        let rendered = template || defaultMissingSummaryPrompt;
        const hadBlocksPlaceholder = rendered.includes('{{blocks}}');
        for (const [key, value] of Object.entries(replacements)) {
            rendered = rendered.replaceAll(`{{${key}}}`, String(value));
        }
        if (!hadBlocksPlaceholder) {
            rendered = `${rendered}\n\n待补写楼层：\n${blockText}`;
        }
        return rendered.trim();
    }

    async function rebuildMissingTask(task) {
        const state = getState();
        const sourceChat = getContext().chat || getFallbackChat() || [];
        const completed = new Set((task.metadata?.completedMessageIds || []).map(Number));
        const targets = (task.metadata?.missingTargets || []).filter(target => !completed.has(Number(target.messageId)));
        if (!targets.length) throw new Error('这一批已没有缺失楼层，请检查草稿箱。');
        const excludeTags = unique([...parseList(state.scanRules.excludeTags), ...POST_REPLY_TAGS, ...getConfiguredSummaryTags(state)]);
        const blocks = targets.map(target => {
            const raw = String(sourceChat[target.messageId]?.mes || '');
            const strippedHash = getHash(stripPostReplyTags(raw).trim());
            const hashMatches = Boolean(target.targetMessageHash && (
                getHash(raw) === target.targetMessageHash
                || strippedHash === target.targetMessageHash
                || (target.strippedTargetMessageHash && strippedHash === target.strippedTargetMessageHash)
                || proseStillIntact(raw, target)
            ));
            if (!raw || !hashMatches) {
                throw new Error(`第 ${target.messageId} 楼正文已变化，请重新选择缺失楼层补写。`);
            }
            const content = stripConfiguredTags(stripPostProcessNoise(stripPostReplyTags(raw)), excludeTags).trim();
            if (!content) throw new Error(`第 ${target.messageId} 楼没有可补写的正文。`);
            return { ...target, type: blockTypes.STORY, content };
        });
        const error = checkBudget(blocks, task.metadata?.maxChars);
        if (error) throw new Error(error);
        const ids = blocks.map(block => block.messageId);
        const metadata = { ...task.metadata, missingTargets: targets,
            sourceRange: formatSourceRange(ids), sourceStart: getSourceStart(ids),
            sourceEnd: getSourceEnd(ids), sourceSortKey: getSourceStart(ids) };
        return { prompt: buildMissingSummaryBatchPrompt(blocks, metadata, state),
            systemPrompt: await buildTurnReferenceSystemPrompt(blocks, 'summary', state),
            sourceHashes: blocks.map(block => block.hash), sourceMessageIds: ids, metadata };
    }

    function createMissingSummaryDraftFromBatchItem(item, task) {
        return createDraft({
            kind: blockTypes.STORY,
            content: item.content,
            sourceHashes: [item.target.hash],
            sourceMessageIds: [item.target.messageId],
            prompt: task.prompt,
            trigger: task.trigger || 'missing_summary',
            metadata: {
                ...(task.metadata || {}),
                sourceKind: 'missing_summary',
                sourceRange: formatSourceRange([item.target.messageId]),
                sourceSortKey: item.target.messageId,
                targetMessageId: item.target.messageId,
                targetMessageHash: item.target.targetMessageHash,
                strippedTargetMessageHash: item.target.strippedTargetMessageHash,
                proseRevision: item.target.proseRevision,
                proseLength: item.target.proseLength,
                proseAnchors: item.target.proseAnchors,
                appendMode: 'missing_summary',
                suggestedTitle: `补写摘要 #${item.target.messageId}`,
                missingBatchTaskId: task.id,
                missingBatchRange: task.metadata?.sourceRange || '',
                missingBatchIndex: task.metadata?.batchIndex || '',
                missingBatchTotal: task.metadata?.batchTotal || '',
            },
        });
    }

    function getBatchSummaryRangeIdsFromUi() {
        const raw = String(query('#bakemono-memory-batch-summary-range').val() || '').trim();
        if (!raw) {
            return { ids: null, invalid: [] };
        }
        const parsed = parseMessageRangeInput(raw);
        return { ids: new Set(parsed.ids), invalid: parsed.invalid || [] };
    }

    function readBatchSummarySettingsFromUi(state = getState()) {
        const input = query('#bakemono-memory-batch-summary-size');
        if (input.length) {
            state.automation.backfillBatchSize = Math.max(1, Number(input.val() || state.automation.backfillBatchSize || defaultAutomation.backfillBatchSize));
            saveState();
        }
        return state;
    }

    async function generateBatchSummaryQueue() {
        readBatchSummarySettingsFromUi();
        const mode = String(query('#bakemono-memory-batch-summary-mode').val() || 'missing');
        const { ids, invalid } = getBatchSummaryRangeIdsFromUi();
        if (invalid.length) {
            toastr.warning(`这些范围没有识别：${invalid.join(', ')}`);
        }
        if (mode === 'backfill') {
            await generateBackfillQueue({ rangeIds: ids });
            return;
        }
        await generateMissingSummaryQueue({ rangeIds: ids });
    }

    // A plan belongs to this chat only. Queue synchronously, then hydrate prompts
    // inside the ownership-checked worker, including a single missing-floor batch.
    function enqueuePlan({ batches, preview }) {
        if (preview.error) throw new Error(preview.error);
        if (getIsBusy()) throw new Error('上一个任务还在进行，请稍后再试。');
        if (getState().taskQueuePaused) throw new Error('队列已暂停，请先到草稿箱继续队列。');
        const missing = preview.mode === 'missing';
        const trigger = missing ? 'missing_summary_batch' : 'backfill';
        const tasks = [];
        for (const [index, { blocks, metadata }] of batches.entries()) {
            const last = index === batches.length - 1;
            const source = missing ? {
                lazyMissing: true,
                appendMode: trigger,
                missingTargets: blocks.map(({ content, ...target }) => target),
            } : {
                lazyBackfill: true,
                inputSnapshot: summarySources?.capture(blocks),
            };
            const task = enqueueSummaryTask({
                kind: blockTypes.STORY,
                label: `${missing ? '补写缺失摘要 第 ' : '旧正文补课 '}${index + 1}/${batches.length} 批（${metadata.sourceRange}）`,
                prompt: '', systemPrompt: '',
                sourceHashes: blocks.map(block => block.hash),
                sourceMessageIds: blocks.map(block => block.messageId),
                trigger, silent: !last, autoStart: last,
                metadata: { ...metadata, maxChars: preview.maxChars, ...source },
            });
            if (!task) throw new Error('聊天正在切换，已停止补写。');
            tasks.push(task);
        }
        return tasks;
    }

    async function confirmPlan(mode, options) {
        const state = getState();
        const params = { ...options, mode };
        const { preview } = planBackfill(params);
        if (preview.error) throw new Error(preview.error);
        if (!preview.batchCount) return [];
        const title = `分 ${preview.batchCount} 批补写 ${preview.floorCount} 楼？`;
        if (!await confirmDanger(title, ['生成后先存入草稿箱。'])) return [];
        const plan = planBackfill(params);
        if (state !== getState() || preview.planKey !== plan.preview.planKey) throw new Error('聊天或补写范围已变化，请重新预览。');
        return enqueuePlan(plan);
    }
    const generateMissingSummaryQueue = options => confirmPlan('missing', options);
    const generateBackfillQueue = options => confirmPlan('backfill', options);

    return {
        rebuildMissingTask,
        hydrateBackfillTask,
        planBackfill,
        enqueuePlan,
        previewBackfill: options => planBackfill(options).preview,
        buildBackfillBatches,
        buildMissingSummaryBatches,
        buildMissingSummaryBatchPrompt,
        buildMissingSummaryTargets,
        createMissingSummaryDraftFromBatchItem,
        generateBackfillQueue,
        generateBatchSummaryQueue,
        generateMissingSummaryQueue,
        getConfiguredSummaryTags,
        makeBackfillBatchMetadata,
        messageHasConfiguredSummary,
        readBatchSummarySettingsFromUi,
    };
}

import {newSummaryId, getSummaryStatus, invalidateSummaryGraph, resolveSummaryGraph} from '../memory/summary-provenance.js';
import {undoSummaryChanges} from '../memory/summary-transaction.js';
import {stripPostReplyTags, proseStillIntact} from '../shared/text.js';
import {parseMissingSummaryBatchResult} from '../summary/draft-parser.js';
export function createSummaryDraftService({
    getChat,
    ensureState,
    summarySources,
    getHash,
    getBlockTitle,
    blockTypes,
    messageHasConfiguredSummary,
    toastr,
    saveChatConditional,
    scanBakemonoBlocks,
    updateInjectionFromSummaries,
    saveState,
    renderWorkbenchScope,
    workbenchRenderScopes,
    confirmDanger,
    getSummaryTaskQueue,
    setBusy,
    processTaskQueue,
    getSourceStart,
    getSourceEnd,
    getSummaryLevel,
    sortSummariesBySource,
    unique,
    mergeBlocks,
    getKindLabel,
    runGeneration,
    callGenerationModel,
    buildEpicSystemPrompt,
    buildStageSystemPrompt,
    persistSharedConfigurationFromState,
    getFiniteMessageIds,
    formatSourceRange,
    hideChatMessageRange,
    markVectorIndexDirty,
    parseList,
    extractConfiguredSegments,
    removeExactTextBlock,
    confirm,
    onSummaryCommitted = null,
    applyFactsDraft = null,
    isChatReady = () => true,
    captureOwnership = () => null,
    verifyOwnership = () => null,
    recordDiagnostic = () => {},
} = {}) {
    const durableSummaryStateKeys = [
        'blocks',
        'storySummaries',
        'stageSummaries',
        'epicSummaries',
        'drafts',
        'history',
        'coveredBlockHashes',
        'coveredStageHashes',
        'generatedMemory',
        'injection',
        'autoSummaryTransactions',
    ];

    function cloneSerializable(value) {
        if (value === undefined) return undefined;
        if (typeof structuredClone === 'function') return structuredClone(value);
        return JSON.parse(JSON.stringify(value));
    }

    function createServiceError(code, message) {
        const err = new Error(message);
        err.code = code;
        return err;
    }

    function summarizeCounts(st) {
        return {
            blocks: Array.isArray(st?.blocks) ? st.blocks.length : 0,
            story: Array.isArray(st?.storySummaries) ? st.storySummaries.length : 0,
            stage: Array.isArray(st?.stageSummaries) ? st.stageSummaries.length : 0,
            epic: Array.isArray(st?.epicSummaries) ? st.epicSummaries.length : 0,
            drafts: Array.isArray(st?.drafts) ? st.drafts.length : 0,
            facts: Array.isArray(st?.facts?.cards) ? st.facts.cards.length : 0,
            revision: Number(st?.persistenceRevision || 0),
            detached: Boolean(st?.__detached),
        };
    }

    function rehydrateSwappedSameSaveState(fromState, toState) {
        if (!fromState || !toState || fromState === toState) return toState;
        const fromRev = Number(fromState.persistenceRevision || 0);
        const toRev = Number(toState.persistenceRevision || 0);
        if (fromRev > toRev) {
            for (const key of durableSummaryStateKeys) {
                if (fromState[key] !== undefined) {
                    toState[key] = cloneSerializable(fromState[key]);
                }
            }
            if (fromState.chronicle && (!toState.chronicle || fromRev > toRev)) {
                toState.chronicle = cloneSerializable(fromState.chronicle);
            }
            toState.persistenceRevision = fromRev;
        } else if ((!Array.isArray(toState.blocks) || toState.blocks.length === 0) && Array.isArray(fromState.blocks) && fromState.blocks.length > 0) {
            toState.blocks = typeof mergeBlocks === 'function'
                ? mergeBlocks(toState.blocks || [], cloneSerializable(fromState.blocks))
                : cloneSerializable(fromState.blocks);
        }
        invalidateSummaryGraph(toState);
        return toState;
    }

    function resolveSameSaveLiveState(expectedState, capturedOwner, { stage = 'verify' } = {}) {
        const live = ensureState();
        if (isChatReady() === false || live?.__detached === true) {
            recordDiagnostic(`${stage}_not_ready`, {
                ready: isChatReady(),
                counts: summarizeCounts(live),
            });
            throw createServiceError('CHAT_NOT_READY', '当前聊天正在同步或尚未载入完成，本次操作未执行，草稿与已有记忆均已保留');
        }
        if (live === expectedState) {
            if (capturedOwner) {
                const verdict = verifyOwnership(capturedOwner);
                if (verdict && !verdict.same) {
                    const code = verdict.uncertain ? 'CHAT_NOT_READY' : 'CHAT_SWITCHED';
                    recordDiagnostic(`${stage}_ownership_rejected`, { code, reason: verdict.reason, transition: verdict.transition });
                    throw createServiceError(code, verdict.reason || '当前聊天已切换，操作已停止');
                }
            }
            return live;
        }
        if (capturedOwner) {
            const verdict = verifyOwnership(capturedOwner);
            if (verdict && verdict.same) {
                rehydrateSwappedSameSaveState(expectedState, live);
                recordDiagnostic(`${stage}_state_swapped_same_save`, {
                    transition: verdict.transition,
                    before: summarizeCounts(expectedState),
                    after: summarizeCounts(live),
                });
                return live;
            }
            const code = verdict?.uncertain ? 'CHAT_NOT_READY' : 'CHAT_SWITCHED';
            recordDiagnostic(`${stage}_chat_switched`, {
                code,
                reason: verdict?.reason || 'state_ref_changed',
                transition: verdict?.transition || 'unknown',
            });
            throw createServiceError(code, verdict?.reason || '聊天已切换，操作已停止');
        }
        throw createServiceError('CHAT_SWITCHED', '聊天已切换，操作已停止');
    }

    function isSameSaveTarget(expectedState, capturedOwner) {
        const live = ensureState();
        if (isChatReady() === false || live?.__detached === true) return false;
        if (live === expectedState) {
            if (!capturedOwner) return true;
            const verdict = verifyOwnership(capturedOwner);
            return !verdict || verdict.same;
        }
        if (!capturedOwner) return false;
        const verdict = verifyOwnership(capturedOwner);
        if (verdict?.same) {
            rehydrateSwappedSameSaveState(expectedState, live);
            return true;
        }
        return false;
    }

    const snapshots = new WeakMap();
    let transactionChain = Promise.resolve();
    const serial = operation => (...args) => {
        const expectedState = ensureState();
        const capturedOwner = captureOwnership();
        const result = transactionChain.catch(() => {}).then(() => {
            resolveSameSaveLiveState(expectedState, capturedOwner, { stage: 'serial_enter' });
            return operation(...args);
        });
        transactionChain = result;
        return result;
    };

    function readSummaryState(state) {
        const snapshot = Object.fromEntries(durableSummaryStateKeys.map(key => {
            const value = state[key];
            if (value && typeof value === 'object') return [key, cloneSerializable(value)];
            return [key, value];
        }));
        snapshot.sourceLinks = cloneSerializable(state.chronicle?.links);
        return snapshot;
    }

    function captureSummaryState(state = ensureState()) {
        const snapshot=readSummaryState(state); snapshots.set(state,snapshot); return snapshot;
    }

    function applyRestoredFields(snapshot, target) {
        if (!target || target.__detached) return;
        for (const key of durableSummaryStateKeys) {
            if (!Object.hasOwn(snapshot, key)) continue;
            const value = snapshot.prepared ? undoSummaryChanges(snapshot[key], snapshot.prepared[key], target[key]) : snapshot[key];
            target[key] = Array.isArray(value) ? value.slice() : value && typeof value === 'object' ? { ...value } : value;
        }
        if (target.chronicle && snapshot.sourceLinks) {
            target.chronicle.links = snapshot.prepared
                ? undoSummaryChanges(snapshot.sourceLinks, snapshot.prepared.sourceLinks, target.chronicle.links)
                : snapshot.sourceLinks;
        }
        invalidateSummaryGraph(target);
    }

    function restoreSummaryState(error, snapshot, state, capturedOwner, messages = []) {
        // A completed host call cannot be undone by restoring an in-memory snapshot.
        if (error?.code === 'SAVE_VIEW_UNVERIFIED') throw error;
        for (const [message, original] of messages) restoreMessage(message, original);
        applyRestoredFields(snapshot, state);
        const live = ensureState();
        if (live !== state && isSameSaveTarget(state, capturedOwner)) {
            applyRestoredFields(snapshot, live);
        }
        if (isSameSaveTarget(state, capturedOwner)) {
            updateInjectionFromSummaries();
            saveState();
        }
    }

    function captureMessage(message) {
        return {
            mes: message?.mes,
            swipes: cloneSerializable(message?.swipes),
        };
    }

    function restoreMessage(message, snapshot) {
        if (!message || !snapshot) return;
        message.mes = snapshot.mes;
        if (snapshot.swipes === undefined) delete message.swipes;
        else message.swipes = cloneSerializable(snapshot.swipes);
    }

    let backupNoticeShown = false;
    async function persistSummaryStateDurably(recoveryMessageIds = [], expectedState = null, capturedOwner = null) {
        const ownerAtStart = capturedOwner || captureOwnership();
        const state = expectedState
            ? resolveSameSaveLiveState(expectedState, ownerAtStart, { stage: 'persist_pre' })
            : ensureState();
        if (isChatReady() === false || state?.__detached === true) {
            throw createServiceError('CHAT_NOT_READY', '聊天还没载入完，这次没有保存，请稍后再试');
        }
        const recovery = saveState({ recoveryMessageIds, skipHostSave: true });
        if (recovery?.status === 'not-ready' || recovery?.status === 'not-activated') {
            throw createServiceError('CHAT_NOT_READY', '聊天还没载入完，这次没有保存，请稍后再试');
        }
        const snapshot = snapshots.get(state) || (expectedState ? snapshots.get(expectedState) : null);
        if (snapshot) snapshot.prepared = readSummaryState(state);
        if (recovery?.status === 'error') {
            throw createServiceError('RECOVERY_FAILED', `本地恢复保护写入失败：${recovery.error?.message || recovery.error || '存储空间不可用'}`);
        }
        const saveResult = await saveChatConditional({ requireDurable: true });
        if (saveResult === false || (saveResult && typeof saveResult === 'object' && (saveResult.ok === false || saveResult.durable === false))) {
            const reason = (saveResult && typeof saveResult === 'object' && saveResult.reason)
                ? saveResult.reason
                : '写入酒馆聊天存档未完成，本次修改未持久化';
            const code = (saveResult && typeof saveResult === 'object' && saveResult.code) || 'SAVE_FAILED';
            recordDiagnostic('persist_durable_rejected', {
                code,
                mode: saveResult?.mode || 'boolean_false',
                counts: summarizeCounts(state),
            });
            throw createServiceError(code, reason);
        }
        // Some hosts return from save while reloading the chat. Only recheck local
        // identity here: never replay the write or attach state to a different chat.
        let liveAfter;
        try {
            const delays = [40, 100, 220, 400];
            for (let attempt = 0; ; attempt++) {
                const verdict = ownerAtStart && verifyOwnership(ownerAtStart);
                if (verdict && !verdict.same && !verdict.uncertain) break;
                if ((!verdict || verdict.same) && isChatReady()) {
                    liveAfter = resolveSameSaveLiveState(state, ownerAtStart, { stage: 'persist_post' });
                    break;
                }
                if (attempt === delays.length) break;
                await new Promise(resolve => setTimeout(resolve, delays[attempt]));
            }
        } catch (error) {
            recordDiagnostic('persist_post_check_failed', { code: error?.code || 'VERIFY_FAILED' });
        }
        if (!liveAfter) {
            recordDiagnostic('persist_post_unverified', { mode: saveResult?.mode || 'chat' });
            throw createServiceError('SAVE_VIEW_UNVERIFIED', '酒馆保存接口已返回，暂时无法核对原聊天。请重新打开原聊天，查看草稿和已保存的摘要。');
        }
        recordDiagnostic('persist_durable_ok', {
            mode: (saveResult && typeof saveResult === 'object' && saveResult.mode) || 'chat',
            swapped: liveAfter !== state,
            counts: summarizeCounts(liveAfter),
        });
        // Once per session: the save itself went through, only the extra crash copy is missing.
        if (recovery && ['quota-exceeded', 'unavailable'].includes(recovery.status) && !backupNoticeShown) {
            backupNoticeShown = true;
            toastr.warning(
                recovery.status === 'quota-exceeded'
                    ? '总结已正常存进酒馆。浏览器本地空间满了，这次没能多留一份防崩溃的备份，不影响使用。'
                    : '总结已正常存进酒馆。浏览器不让用本地空间，这次没能多留一份防崩溃的备份，不影响使用。',
                '剧情剪辑台 · 没留备份',
            );
        }
        return { recovery, liveState: liveAfter };
    }

    function showDurableSaveFailure(error, callerReportsFailure = false) {
        const reason = error?.message || String(error || '未知错误');
        renderWorkbenchScope(workbenchRenderScopes.DRAFTS, `保存失败，已恢复保存前状态：${reason}`);
        if (!callerReportsFailure) toastr.error(`没有写入酒馆存档，已恢复原状态：${reason}`, '剧情剪辑台');
    }

    function createDraft({ kind, content, sourceHashes = [], sourceStageHashes = [], sourceMessageIds = [], prompt = '', trigger = 'manual', metadata = {} }) {
        const state = ensureState();
        const createdAt = new Date().toISOString();
        const id = `draft-${newSummaryId()}`;
        const fallbackTitle = metadata?.suggestedTitle || getDefaultDraftTitle(kind, state);
        const draft = {
            id,
            kind,
            title: metadata?.lockTitle ? fallbackTitle : getBlockTitle(content, fallbackTitle),
            content,
            sourceHashes,
            sourceStageHashes,
            sourceMessageIds,
            prompt,
            trigger,
            metadata,
            createdAt,
            provider: state.automation.apiProvider || 'tavern',
        };
        state.drafts.unshift(draft);
        return draft;
    }
    
    function getDefaultDraftTitle(kind, state = ensureState()) {
        if (kind === blockTypes.STORY) {
            return `剧情摘要草稿 ${state.storySummaries.length + 1}`;
        }
        if (kind === blockTypes.EPIC) {
            return `多次总结草稿 ${state.epicSummaries.length + 1}`;
        }
        return `剧集终了草稿 ${state.stageSummaries.length + 1}`;
    }
    
    function updateChatMessageText(message, text) {
        message.mes = text;
        if (Array.isArray(message.swipes)) {
            const swipeId = Number.isFinite(Number(message.swipe_id)) ? Number(message.swipe_id) : 0;
            if (swipeId >= 0 && swipeId < message.swipes.length) {
                message.swipes[swipeId] = text;
            }
        }
    }
    
    function getMissingSummaryDraftConflict(draft, state = ensureState(), { allowContentDrift = false } = {}) {
        const targetMessageId = Number(draft?.metadata?.targetMessageId);
        if (!Number.isFinite(targetMessageId) || !getChat()[targetMessageId]) {
            return '目标楼层不存在，可能已经被删除。';
        }
        const message = getChat()[targetMessageId];
        if (message.is_user) {
            return '目标楼层不是助手正文。';
        }
        if (messageHasConfiguredSummary(message, state)) {
            return '目标楼层已经包含摘要块。';
        }
        if (allowContentDrift) return '';
        const expectedHash = String(draft?.metadata?.targetMessageHash || '');
        const strippedExpected = String(draft?.metadata?.strippedTargetMessageHash || '');
        const rawMes = String(message.mes || '');
        const rawHash = getHash(rawMes);
        const strippedHash = getHash(stripPostReplyTags(rawMes).trim());
        if (expectedHash && rawHash !== expectedHash && strippedHash !== expectedHash
            && (!strippedExpected || strippedHash !== strippedExpected)
            && !proseStillIntact(rawMes, draft?.metadata)) {
            return '目标楼层正文已经变化，请重新补写。';
        }
        return '';
    }
    
    async function commitMissingSummaryDraft(draftIndex, editedContent = null, options = {}) {
        const state = ensureState();
        const draft = state.drafts[draftIndex];
        const conflict = getMissingSummaryDraftConflict(draft, state, { allowContentDrift: !options.silent });
        if (conflict) {
            if (draft) {
                draft.metadata ||= {};
                draft.metadata.inputError = conflict;
            }
            toastr.warning(conflict);
            return null;
        }
    
        const capturedOwner = captureOwnership();
        const targetMessageId = Number(draft.metadata.targetMessageId);
        const message = getChat()[targetMessageId];
        const stateSnapshot = captureSummaryState(state);
        const messageSnapshot = captureMessage(message);
        const content = normalizeGeneratedBakemono(editedContent ?? draft.content, { forceTag: true });
        try {
            const original = String(message.mes || '').trimEnd();
            updateChatMessageText(message, `${original}\n\n${content}`);

            state.drafts.splice(draftIndex, 1);
            state.history.unshift({
                id: `append-missing-${getHash(`${draft.id}|${Date.now()}`)}`,
                kind: draft.kind,
                summaryHash: getHash(content),
                draft,
                summary: {
                    hash: getHash(content),
                    type: draft.kind,
                    title: draft.title || getBlockTitle(content, '补写摘要'),
                    content,
                    sourceHashes: draft.sourceHashes || [],
                    sourceMessageIds: [targetMessageId],
                    sourceKind: 'missing_summary',
                    metadata: draft.metadata || {},
                    createdAt: new Date().toISOString(),
                    draftId: draft.id,
                },
                action: 'append_missing_summary',
                createdAt: new Date().toISOString(),
            });

            scanBakemonoBlocks({ persist: false });
            updateInjectionFromSummaries();
            await persistSummaryStateDurably([targetMessageId], state, capturedOwner);
        } catch (error) {
            restoreSummaryState(error, stateSnapshot, state, capturedOwner, [[message, messageSnapshot]]);
            showDurableSaveFailure(error, options.callerReportsFailure);
            if (options.silent) throw error;
            return null;
        }
        if (!options.silent) {
            renderWorkbenchScope(workbenchRenderScopes.DRAFTS, `已把摘要补写到第 ${targetMessageId} 楼。`);
            toastr.success(`已补写到第 ${targetMessageId} 楼。`);
        }
        return content;
    }
    
    async function commitAllMissingSummaryDrafts({ callerReportsFailure = false } = {}) {
        const state = ensureState();
        const drafts = state.drafts.filter(draft => draft.metadata?.appendMode === 'missing_summary');
        if (!drafts.length) {
            toastr.info('暂无可应用的缺失摘要草稿。');
            return;
        }
    
        const ready = [];
        const conflicts = [];
        const seenTargets = new Set();
        for (const draft of drafts) {
            const conflict = getMissingSummaryDraftConflict(draft, state);
            if (conflict) {
                conflicts.push({ draft, conflict });
            } else if (seenTargets.has(Number(draft.metadata?.targetMessageId))) {
                conflicts.push({ draft, conflict: '同一楼层存在多个缺失摘要草稿，请手动处理。' });
            } else {
                seenTargets.add(Number(draft.metadata?.targetMessageId));
                ready.push(draft);
            }
        }
    
        if (!ready.length) {
            toastr.warning(`没有无冲突草稿可应用。${conflicts[0]?.conflict || ''}`);
            return;
        }
    
        const confirmed = await confirmDanger(
            `一键应用 ${ready.length} 个缺失摘要草稿？`,
            [
                '插件会把摘要追加到对应助手正文末尾，然后重新扫描登记。',
                conflicts.length ? `${conflicts.length} 个有冲突的草稿会保留，不会被自动应用。` : '所有缺失摘要草稿都会被应用。',
            ],
        );
        if (!confirmed) {
            return;
        }
    
        const capturedOwner = captureOwnership();
        const toast = toastr.info(`正在批量应用 ${ready.length} 个缺失摘要...`, '剧情剪辑台', { timeOut: 0, extendedTimeOut: 0 });
        const stateSnapshot = captureSummaryState(state);
        const messageSnapshots = new Map(ready.map(draft => {
            const messageId = Number(draft.metadata.targetMessageId);
            const message = getChat()[messageId];
            return [message, captureMessage(message)];
        }));
        const appliedDraftIds = new Set();
        let applied = 0;
        const createdAt = new Date().toISOString();
        try {
            for (const draft of ready) {
                const targetMessageId = Number(draft.metadata.targetMessageId);
                const message = getChat()[targetMessageId];
                const content = normalizeGeneratedBakemono(draft.content, { forceTag: true });
                const original = String(message.mes || '').trimEnd();
                updateChatMessageText(message, `${original}\n\n${content}`);
                appliedDraftIds.add(draft.id);
                applied += 1;
                state.history.unshift({
                    id: `append-missing-${getHash(`${draft.id}|${createdAt}`)}`,
                    kind: draft.kind,
                    summaryHash: getHash(content),
                    draft,
                    summary: {
                        hash: getHash(content),
                        type: draft.kind,
                        title: draft.title || getBlockTitle(content, '补写摘要'),
                        content,
                        sourceHashes: draft.sourceHashes || [],
                        sourceMessageIds: [targetMessageId],
                        sourceKind: 'missing_summary',
                        metadata: draft.metadata || {},
                        createdAt,
                        draftId: draft.id,
                    },
                    action: 'append_missing_summary',
                    createdAt,
                });
            }
            state.drafts = state.drafts.filter(draft => !appliedDraftIds.has(draft.id));
            scanBakemonoBlocks({ persist: false });
            updateInjectionFromSummaries();
            await persistSummaryStateDurably(ready.map(draft => Number(draft.metadata.targetMessageId)), state, capturedOwner);
        } catch (error) {
            restoreSummaryState(error, stateSnapshot, state, capturedOwner, messageSnapshots);
            showDurableSaveFailure(error, callerReportsFailure);
            throw error;
        } finally {
            toastr.clear(toast);
        }
        renderWorkbenchScope(workbenchRenderScopes.DRAFTS, `已补写 ${applied} 个缺失摘要。${conflicts.length ? `保留 ${conflicts.length} 个冲突草稿。` : ''}`);
        toastr.success(`已补写 ${applied} 个缺失摘要。`);
    }
    
    async function removeMissingSummaryDraftsAndTasks() {
        const state = ensureState();
        const draftCount = state.drafts.filter(draft => draft.metadata?.appendMode === 'missing_summary').length;
        const removableTaskStatuses = new Set(['queued', 'failed', 'partial', 'done']);
        const taskCount = state.taskQueue.filter(task => isMissingSummaryTask(task) && removableTaskStatuses.has(task.status)).length;
        if (!draftCount && !taskCount) {
            toastr.info('没有可移除的缺失摘要草稿或批次任务。');
            return;
        }
        const confirmed = await confirmDanger(
            `移除 ${draftCount} 个缺失摘要草稿和 ${taskCount} 个批次任务？`,
            [
                '这只会清理插件里的待确认内容和未运行/失败/完成的补写任务。',
                '已经追加进正文的摘要不会被删除。',
                '正在运行中的任务会保留，避免队列状态损坏。',
            ],
        );
        if (!confirmed) {
            return;
        }
        state.drafts = state.drafts.filter(draft => draft.metadata?.appendMode !== 'missing_summary');
        state.taskQueue = state.taskQueue.filter(task => !(isMissingSummaryTask(task) && removableTaskStatuses.has(task.status)));
        saveState();
        renderWorkbenchScope(workbenchRenderScopes.DRAFTS, `已移除 ${draftCount} 个缺失摘要草稿和 ${taskCount} 个批次任务。`);
        toastr.success('缺失摘要待处理内容已移除。');
    }
    
    async function clearStuckQueueTasks(predicate = () => true, label = '任务') {
        const state = ensureState();
        const stuckTasks = state.taskQueue.filter(task => task.status === 'running' && predicate(task));
        if (!stuckTasks.length) {
            toastr.info(`没有卡住的${label}。`);
            return;
        }
        const confirmed = await confirmDanger(
            `解除 ${stuckTasks.length} 个生成中的${label}？`,
            [
                '这只会清理显示“生成中”的队列项，不会删除已经生成的草稿或保存记录。',
                '如果旧请求稍后返回，插件会忽略它，不再写入草稿。',
                '解除后，后面的等待任务会继续排队处理。',
            ],
        );
        if (!confirmed) {
            return;
        }
        getSummaryTaskQueue().cancelTasks(stuckTasks.map(task => task.id));
        const stuckTaskIds = new Set(stuckTasks.map(task => task.id));
        state.taskQueue = state.taskQueue.filter(task => !stuckTaskIds.has(task.id));
        getSummaryTaskQueue().resetRunning();
        setBusy(false);
        saveState();
        renderWorkbenchScope(workbenchRenderScopes.DRAFTS, `已解除 ${stuckTasks.length} 个卡住的${label}。`);
        toastr.success('已解除卡住任务，队列可以继续。');
        processTaskQueue();
    }
    
    function clearStuckMissingSummaryTasks() {
        clearStuckQueueTasks(isMissingSummaryTask, '缺失摘要任务');
    }
    
    function isMissingSummaryTask(task) {
        return task?.trigger === 'missing_summary_batch'
            || task?.trigger === 'missing_summary'
            || task?.metadata?.appendMode === 'missing_summary'
            || task?.metadata?.appendMode === 'missing_summary_batch';
    }
    
    async function commitDraft(draftId, editedContent = null, options = {}) {
        const capturedOwner = captureOwnership();
        const state = resolveSameSaveLiveState(ensureState(), capturedOwner, { stage: 'commit_draft_enter' });
        const draftIndex = state.drafts.findIndex(draft => draft.id === draftId);
        if (draftIndex < 0) {
            toastr.warning('没有找到这个草稿。');
            return null;
        }
    
        const draft = state.drafts[draftIndex];
        if (draft.metadata?.appendMode === 'missing_summary') {
            return await commitMissingSummaryDraft(draftIndex, editedContent, options);
        }
        // A 整理事实 result held for review: applying it is the facts controller's job, not a summary save.
        if (draft.kind === blockTypes.FACTS) return await applyFactsDraft?.(draft.id, options);

        if (typeof scanBakemonoBlocks === 'function'
            && !(state.blocks || []).some(b => b && !b.isGeneratedSummary)
            && (getChat()?.length || 0) > 0) {
            try { scanBakemonoBlocks({ persist: false, render: false, inject: false }); } catch { /* ignore */ }
        }
        const countsBefore = summarizeCounts(state);
        recordDiagnostic('commit_draft_begin', {
            kind: draft.kind,
            sourceFloors: Array.isArray(draft.sourceMessageIds) ? draft.sourceMessageIds.length : 0,
            before: countsBefore,
        });

        try { summarySources?.validate(draft.metadata?.inputSnapshot, state, { allowContentDrift: !options.silent }); }
        catch(error){
            draft.metadata ||= {}; draft.metadata.inputError=error.message;
            recordDiagnostic('commit_draft_validate_failed', {
                kind: draft.kind,
                code: error?.code || 'VALIDATE_FAILED',
                reason: error?.message || String(error),
                counts: summarizeCounts(state),
            });
            saveState();
            renderWorkbenchScope(workbenchRenderScopes.DRAFTS, `未激活，草稿已保留：${error.message}`);
            toastr.warning(`草稿未写入长期记忆：${error.message}`);
            return null;
        }
        if (draft.metadata?.inputError) delete draft.metadata.inputError;

        const stateSnapshot = captureSummaryState(state);
    
        const content = normalizeGeneratedBakemono(editedContent ?? draft.content);
        const defaultTitle = draft.metadata?.suggestedTitle || getDefaultDraftTitle(draft.kind, state);
        const extractedTitle = draft.metadata?.lockTitle ? '' : getBlockTitle(content, '');
        const titleText = String(
            draft.metadata?.lockTitle
                ? (draft.title || defaultTitle)
                : (extractedTitle || draft.title || defaultTitle),
        ).trim();
        const hash = newSummaryId();
        const sourceStart = getSourceStart(draft.sourceMessageIds || []);
        const sourceEnd = getSourceEnd(draft.sourceMessageIds || []);
        const sourceSortKey = Number.isFinite(Number(draft.metadata?.sourceSortKey))
            ? Number(draft.metadata.sourceSortKey)
            : sourceStart;
        const summary = {
            id: hash,
            hash,
            contentHash: getHash(content),
            provenance: cloneSerializable(draft.metadata?.inputSnapshot),
            type: draft.kind,
            title: titleText || getBlockTitle(content, getDefaultDraftTitle(draft.kind, state)),
            content,
            sourceHashes: draft.sourceHashes || [],
            sourceStageHashes: draft.sourceStageHashes || [],
            sourceMessageIds: draft.sourceMessageIds || [],
            sourceStart,
            sourceEnd,
            sourceSortKey,
            sourceKind: draft.metadata?.sourceKind || draft.trigger || 'manual',
            metadata: draft.metadata || {},
            level: draft.kind === blockTypes.EPIC ? getSummaryLevel(draft) : getSummaryLevel({ ...draft, type: draft.kind }),
            createdAt: new Date().toISOString(),
            draftId: draft.id,
        };
    
        const block = {
            id: hash,
            provenance: summary.provenance,
            hash,
            type: draft.kind,
            messageId: Number.isFinite(sourceSortKey) && sourceSortKey < Number.MAX_SAFE_INTEGER ? sourceSortKey : Number.MAX_SAFE_INTEGER,
            blockIndex: getSummaryIndexForKind(draft.kind, state) + 1,
            title: summary.title,
            content,
            sourceHashes: summary.sourceHashes,
            sourceStageHashes: summary.sourceStageHashes,
            sourceMessageIds: summary.sourceMessageIds,
            sourceSortKey,
            sourceKind: summary.sourceKind,
            level: summary.level,
            isGeneratedSummary: true,
            isHidden: false,
        };
    
        if (draft.kind === blockTypes.STORY) {
            state.storySummaries.push(summary);
            sortSummariesBySource(state.storySummaries);
        } else if (draft.kind === blockTypes.EPIC) {
            state.epicSummaries.push(summary);
            sortSummariesBySource(state.epicSummaries);
            state.coveredStageHashes = unique([...state.coveredStageHashes, ...(draft.sourceStageHashes || [])]);
        } else {
            state.stageSummaries.push(summary);
            sortSummariesBySource(state.stageSummaries);
            state.coveredBlockHashes = unique([...state.coveredBlockHashes, ...(draft.sourceHashes || [])]);
        }
    
        state.blocks = mergeBlocks(state.blocks, [block]);
        state.drafts.splice(draftIndex, 1);
        state.history.unshift({
            id: `commit-${getHash(`${draft.id}|${summary.createdAt}`)}`,
            kind: draft.kind,
            summaryHash: hash,
            draft,
            summary,
            coveredBlockHashes: draft.kind === blockTypes.STAGE ? (draft.sourceHashes || []) : [],
            coveredStageHashes: draft.kind === blockTypes.EPIC ? (draft.sourceStageHashes || []) : [],
            createdAt: summary.createdAt,
        });
        if (!options.skipInjection) {
            updateInjectionFromSummaries();
        }
        let committedState = state;
        try {
            const persisted = await persistSummaryStateDurably([], state, capturedOwner);
            if (persisted?.liveState) committedState = persisted.liveState;
        } catch (error) {
            restoreSummaryState(error, stateSnapshot, state, capturedOwner);
            recordDiagnostic('commit_draft_persist_failed', {
                kind: draft.kind,
                code: error?.code || 'PERSIST_FAILED',
                reason: error?.message || String(error),
                before: countsBefore,
                afterRollback: summarizeCounts(isSameSaveTarget(state, capturedOwner) ? ensureState() : state),
            });
            showDurableSaveFailure(error, options.callerReportsFailure);
            if (options.silent) throw error;
            return null;
        }
        recordDiagnostic('commit_draft_succeeded', {
            kind: draft.kind,
            before: countsBefore,
            after: summarizeCounts(committedState),
        });
        // Only a summary that reached the chat file counts; 整理事实 queues from here.
        try { await onSummaryCommitted?.(summary, draft, committedState, options); } catch (error) { console.warn('[剧情剪辑台] 保存后处理失败', error); }
        if (!options.silent) {
            renderWorkbenchScope(workbenchRenderScopes.DRAFTS, '草稿已确认保存。');
            const status = getSummaryStatus(committedState, summary);
            const commitId = committedState.history[0]?.id;
            toastr.success((status.valid ? `草稿已保存${committedState.injection?.enabled === false ? '，注入已关闭' : '并进入有效记忆'}。` : `已保存为待重建：${status.reason}。`) + '点这里撤回。', '',
                { timeOut: 8000, extendedTimeOut: 4000, onclick: () => serial(undoLastCommit)({ confirmed: true, expectedCommitId: commitId }).catch(() => {}) });
        }
        return summary;
    }
    
    function getSummaryIndexForKind(kind, state = ensureState()) {
        if (kind === blockTypes.STORY) {
            return state.storySummaries.length;
        }
        if (kind === blockTypes.EPIC) {
            return state.epicSummaries.length;
        }
        return state.stageSummaries.length;
    }
    
    async function discardDraft(draftId, { confirmed: preconfirmed = false } = {}) {
        const capturedOwner = captureOwnership();
        const state = ensureState();
        const initialIndex = (state.drafts || []).findIndex(item => item.id === draftId);
        const initialDraft = initialIndex >= 0 ? state.drafts[initialIndex] : null;
        if (initialIndex < 0 || !initialDraft) {
            return false;
        }
        const confirmed = preconfirmed || await confirmDanger(
            `丢弃草稿「${initialDraft?.title || getKindLabel(initialDraft?.kind) || '未命名草稿'}」？`,
            ['草稿丢弃后不会写入长期记忆。'],
        );
        if (!confirmed) {
            return false;
        }
        if (!isSameSaveTarget(state, capturedOwner)) {
            return false;
        }
        const liveState = ensureState();
        const liveIndex = (liveState.drafts || []).findIndex(item => item.id === draftId);
        if (liveIndex < 0) {
            return false;
        }
        const [removedDraft] = liveState.drafts.splice(liveIndex, 1);
        saveState();
        renderWorkbenchScope(workbenchRenderScopes.DRAFTS, '草稿已丢弃。');
        // Put the draft back where it was, as long as the chat has not changed in between.
        toastr.info('草稿已丢弃。点这里撤回。', '', { timeOut: 8000, extendedTimeOut: 4000, onclick: () => {
            if (!isSameSaveTarget(liveState, capturedOwner)) return;
            const live = ensureState();
            if (live.drafts.some(item => item.id === draftId)) return;
            live.drafts.splice(Math.min(liveIndex, live.drafts.length), 0, removedDraft);
            saveState();
            renderWorkbenchScope(workbenchRenderScopes.DRAFTS, '已撤回丢弃。');
        } });
        return true;
    }
    
    async function regenerateDraft(draftId) {
        const capturedOwner = captureOwnership();
        const state = ensureState();
        const draft = state.drafts.find(item => item.id === draftId);
        if (!draft) {
            toastr.warning('没有找到这个草稿。');
            return;
        }
        if (draft.kind === blockTypes.FACTS) {
            throw new Error('剧情事实草案不支持单条重生成，可先丢弃后再点击「整理剧情事实」。');
        }
        const isMissing = draft.metadata?.appendMode === 'missing_summary';
        renderWorkbenchScope(workbenchRenderScopes.DRAFTS, '正在重新总结草稿，请稍等...');
        if (!isMissing) summarySources?.validate(draft.metadata?.inputSnapshot, state);
        await runGeneration('正在重新生成草稿...', async () => {
            const rawReply = await callGenerationModel({
                requestKind: draft.kind,
                prompt: draft.prompt,
                systemPrompt: draft.kind === blockTypes.EPIC ? buildEpicSystemPrompt() : buildStageSystemPrompt(),
            });
            let result;
            if (isMissing && Number.isFinite(Number(draft.metadata?.targetMessageId))) {
                const targetId = Number(draft.metadata.targetMessageId);
                const parsedBatch = parseMissingSummaryBatchResult(
                    rawReply,
                    { metadata: { missingTargets: [{ messageId: targetId }] } },
                    val => normalizeGeneratedBakemono(val, { forceTag: true }),
                );
                result = parsedBatch.find(item => Number(item.target?.messageId) === targetId)?.content
                    || normalizeGeneratedBakemono(rawReply, { forceTag: true });
            } else {
                result = normalizeGeneratedBakemono(rawReply);
            }
            const live = resolveSameSaveLiveState(state, capturedOwner, { stage: 'regenerate_draft' });
            const liveDraft = live.drafts.find(item => item.id === draftId) || draft;
            if (!isMissing) summarySources?.validate(liveDraft.metadata?.inputSnapshot, live);
            liveDraft.content = result;
            if (liveDraft.metadata?.inputError) delete liveDraft.metadata.inputError;
            liveDraft.title = liveDraft.metadata?.lockTitle ? (liveDraft.title || liveDraft.metadata?.suggestedTitle || getDefaultDraftTitle(liveDraft.kind, live)) : getBlockTitle(result, liveDraft.title);
            liveDraft.createdAt = new Date().toISOString();
            saveState();
            renderWorkbenchScope(workbenchRenderScopes.DRAFTS, '草稿已重新生成。');
            toastr.success('草稿已重新生成。');
        }, '草稿已重新生成', workbenchRenderScopes.DRAFTS);
    }
    
    async function undoLastCommit({ confirmed: preconfirmed = false, expectedCommitId = null } = {}) {
        const state = ensureState();
        const commit = state.history[0];
        if (!commit) {
            toastr.info('暂无可撤回的保存记录。');
            return;
        }
        if (expectedCommitId && commit.id !== expectedCommitId) {
            toastr.info('这次保存之后又有新的保存，请到“待确认 → 记录”里撤回。');
            return;
        }
        const confirmed = preconfirmed || await confirmDanger(
            `撤回上次保存「${commit.summary?.title || getKindLabel(commit.kind)}」？`,
            ['已保存摘要会从长期记忆中移除，原草稿会放回草稿箱。'],
        );
        if (!confirmed) {
            return;
        }
        const capturedOwner = captureOwnership();
        const stateSnapshot = captureSummaryState(state);
        const touchedMessageIds = [];
        const messageSnapshots = new Map();
        if (commit.action === 'append_missing_summary') {
            const targetId = Number(commit.draft?.metadata?.targetMessageId ?? commit.summary?.sourceMessageIds?.[0]);
            const message = Number.isFinite(targetId) ? getChat()[targetId] : null;
            if (message && commit.summary?.content) {
                const stripped = removeExactTextBlock(message.mes || '', commit.summary.content);
                if (stripped !== null) {
                    messageSnapshots.set(message, captureMessage(message));
                    updateChatMessageText(message, stripped);
                    touchedMessageIds.push(targetId);
                }
            }
        }
        state.history.shift();
    
        removeSummaryByHash(commit.kind, commit.summaryHash);
        state.blocks = state.blocks.filter(block => block.hash !== commit.summaryHash);
        state.coveredBlockHashes = state.coveredBlockHashes.filter(hash => !(commit.coveredBlockHashes || []).includes(hash));
        state.coveredStageHashes = state.coveredStageHashes.filter(hash => !(commit.coveredStageHashes || []).includes(hash));
        state.drafts.unshift(commit.draft);
        if (touchedMessageIds.length) {
            scanBakemonoBlocks({ persist: false });
        }
        updateInjectionFromSummaries();
        try {
            await persistSummaryStateDurably(touchedMessageIds, state, capturedOwner);
        } catch (error) {
            restoreSummaryState(error, stateSnapshot, state, capturedOwner, messageSnapshots);
            showDurableSaveFailure(error);
            return;
        }
        renderWorkbenchScope(workbenchRenderScopes.DRAFTS, '已撤回上次保存，原草稿已放回草稿箱。');
        toastr.success('已撤回上次保存。');
    }
    
    function recordAutoSummaryTransaction({ task, summary, hiddenMessageIds = [], preserveRecent = 0 }) {
        if (!summary?.hash) {
            return null;
        }
        const state = ensureState();
        const sourceMessageIds = unique(getFiniteMessageIds([
            ...(task?.sourceMessageIds || []),
            ...(summary.sourceMessageIds || []),
        ]));
        const transaction = {
            id: `auto-summary-${getHash(`${summary.hash}|${Date.now()}`)}`,
            kind: summary.type || task?.kind || blockTypes.STAGE,
            summaryHash: summary.hash,
            summaryTitle: summary.title || getBlockTitle(summary.content, '自动阶段总结'),
            sourceMessageIds,
            sourceStart: getSourceStart(sourceMessageIds),
            sourceEnd: getSourceEnd(sourceMessageIds),
            coveredBlockHashes: summary.type === blockTypes.EPIC ? [] : (summary.sourceHashes || task?.sourceHashes || []),
            coveredStageHashes: summary.type === blockTypes.EPIC ? (summary.sourceStageHashes || task?.sourceStageHashes || []) : [],
            hiddenMessageIds: unique(getFiniteMessageIds(hiddenMessageIds)),
            preserveRecent,
            taskId: task?.id || '',
            status: 'active',
            reason: '',
            createdAt: new Date().toISOString(),
            invalidatedAt: '',
            invalidatedMessageIds: [],
        };
        state.autoSummaryTransactions.unshift(transaction);
        state.autoSummaryTransactions = state.autoSummaryTransactions.slice(0, 50);
        saveState();
        return transaction;
    }
    
    function transactionTouchesMessage(transaction, messageIds = []) {
        const ids = getFiniteMessageIds(messageIds);
        if (!ids.length || !transaction) {
            return false;
        }
        const sourceIds = new Set(getFiniteMessageIds(transaction.sourceMessageIds || []));
        const sourceStart = Number(transaction.sourceStart);
        const sourceEnd = Number(transaction.sourceEnd);
        return ids.some(id => sourceIds.has(id) || (
            Number.isFinite(sourceStart)
            && Number.isFinite(sourceEnd)
            && id >= sourceStart
            && id <= sourceEnd
        ));
    }
    
    function markAffectedAutoSummaryTransactions(messageIds = [], reason = '消息变更') {
        const state = ensureState();
        const ids = getFiniteMessageIds(messageIds);
        if (!ids.length || !Array.isArray(state.autoSummaryTransactions)) {
            return [];
        }
        const affected = [];
        for (const transaction of state.autoSummaryTransactions) {
            if (transaction.status === 'rolled_back' || !transactionTouchesMessage(transaction, ids)) {
                continue;
            }
            transaction.status = 'needs_review';
            transaction.reason = reason;
            transaction.invalidatedAt = new Date().toISOString();
            transaction.invalidatedMessageIds = unique([...(transaction.invalidatedMessageIds || []), ...ids]);
            affected.push(transaction);
        }
        if (affected.length) {
            saveState();
            toastr.warning(`检测到 ${affected.length} 条自动总结覆盖的楼层被改动，可在“待确认”的自动总结回滚里处理。`, '剧情剪辑台');
        }
        return affected;
    }
    
    async function rollbackAutoSummaryTransaction(transactionId) {
        const state = ensureState();
        const transaction = state.autoSummaryTransactions.find(item => item.id === transactionId);
        if (!transaction) {
            toastr.warning('没有找到这条自动总结事务。');
            return;
        }
        const saved = findSavedSummaryByHash(transaction.summaryHash);
        const dependents = saved ? getSummaryDependents(saved.kind, transaction.summaryHash) : [];
        if (dependents.length) {
            toastr.warning('这条总结已经被上层总结引用，请先删除上层总结后再回滚。');
            return;
        }
        const hiddenIds = unique(getFiniteMessageIds(transaction.hiddenMessageIds || []).filter(id => getChat()[id]));
        const confirmed = await confirmDanger(
            `回滚自动总结「${transaction.summaryTitle || transaction.summaryHash}」？`,
            [
                saved ? '会移除这条自动保存的阶段总结，并同步更新长期记忆。' : '这条总结已不存在，本次只会处理隐藏楼层记录。',
                hiddenIds.length ? `会恢复这次自动总结新隐藏的 ${hiddenIds.length} 楼。` : '没有可恢复的隐藏楼层。',
                '不会恢复更早之前已经隐藏的楼层。',
            ],
        );
        if (!confirmed) {
            return;
        }
    
        if (saved) {
            removeSummaryByHash(saved.kind, transaction.summaryHash);
            state.blocks = state.blocks.filter(block => block.hash !== transaction.summaryHash);
            state.coveredBlockHashes = state.coveredBlockHashes.filter(hash => !(transaction.coveredBlockHashes || []).includes(hash));
            state.coveredStageHashes = state.coveredStageHashes.filter(hash => !(transaction.coveredStageHashes || []).includes(hash));
            state.history = state.history.filter(item => item.summaryHash !== transaction.summaryHash);
        }
    
        for (const messageId of hiddenIds) {
            await hideChatMessageRange(messageId, messageId, true);
        }
        if (hiddenIds.length) {
            state.hiddenMessageIds = state.hiddenMessageIds.filter(id => !hiddenIds.includes(id));
            await saveChatConditional();
        }
    
        transaction.status = 'rolled_back';
        transaction.rolledBackAt = new Date().toISOString();
        state.autoSummaryTransactions = state.autoSummaryTransactions.filter(item => item.status !== 'rolled_back');
        updateInjectionFromSummaries();
        markVectorIndexDirty('自动总结已回滚', state);
        saveState();
        renderWorkbenchScope(workbenchRenderScopes.ARCHIVE, `已回滚自动总结，恢复 ${hiddenIds.length} 楼。`);
        toastr.success('自动总结已回滚。');
    }
    
    function removeSummaryByHash(kind, hash) {
        const state = ensureState();
        if (kind === blockTypes.STORY) {
            state.storySummaries = state.storySummaries.filter(summary => summary.hash !== hash);
        } else if (kind === blockTypes.EPIC) {
            state.epicSummaries = state.epicSummaries.filter(summary => summary.hash !== hash);
        } else {
            state.stageSummaries = state.stageSummaries.filter(summary => summary.hash !== hash);
        }
    }
    
    function findSavedSummaryByHash(hash) {
        const state = ensureState();
        const groups = [
            [blockTypes.STORY, state.storySummaries],
            [blockTypes.STAGE, state.stageSummaries],
            [blockTypes.EPIC, state.epicSummaries],
        ];
        for (const [kind, list] of groups) {
            const index = list.findIndex(summary => summary.hash === hash);
            if (index >= 0) {
                return { kind, list, index, summary: list[index] };
            }
        }
        return null;
    }
    
    function getSummaryDependents(kind, hash) {
        const state = ensureState();
        if (kind === blockTypes.STORY) {
            return state.stageSummaries.filter(summary => (summary.sourceHashes || []).includes(hash));
        }
        if (kind === blockTypes.STAGE) {
            return state.epicSummaries.filter(summary => [...(summary.sourceStageHashes || []), ...(summary.sourceHashes || [])].includes(hash));
        }
        return state.epicSummaries.filter(summary => summary.hash !== hash && [...(summary.sourceStageHashes || []), ...(summary.sourceHashes || [])].includes(hash));
    }
    
    async function saveEditedSummary(hash, title, content) {
        const found = findSavedSummaryByHash(hash);
        if (!found) {
            toastr.warning('没有找到这个已保存摘要。');
            return;
        }
        const capturedOwner = captureOwnership();
        const state = ensureState();
        const stateSnapshot = captureSummaryState(state);
        const nextTitle = String(title || found.summary.title || '').trim() || found.summary.title;
        const nextSummary = {
            ...found.summary,
            title: nextTitle,
            metadata: {
                ...(found.summary.metadata || {}),
                userTitle: nextTitle,
                userTitleUpdatedAt: new Date().toISOString(),
            },
            content: normalizeGeneratedBakemono(content !== undefined && content !== null ? content : (found.summary.content || '')),
        };
        nextSummary.contentHash = getHash(nextSummary.content);
        found.list[found.index] = nextSummary;
        state.blocks = state.blocks.map(block => block.hash === hash ? {
            ...block,
            title: nextSummary.title,
            content: nextSummary.content,
            metadata: { ...(block.metadata || {}), userTitle: nextTitle },
        } : block);
        updateInjectionFromSummaries();
        try {
            await persistSummaryStateDurably([], state, capturedOwner);
        } catch (error) {
            restoreSummaryState(error, stateSnapshot, state, capturedOwner);
            showDurableSaveFailure(error);
            return;
        }
        renderWorkbenchScope(workbenchRenderScopes.SUMMARY, '摘要已更新。');
        toastr.success('摘要已更新。');
    }
    
    // The last deletion, kept so the toast can put it back.
    let lastDeletion = null;

    async function deleteSavedSummary(hash, { confirmed: preconfirmed = false } = {}) {
        const found = findSavedSummaryByHash(hash);
        if (!found) {
            toastr.warning('没有找到这个已保存摘要。');
            return;
        }
        const dependents = getSummaryDependents(found.kind, hash);
        if (dependents.length) {
            toastr.warning(`这个摘要已被 ${dependents.length} 个上层总结引用，请先删除上层总结。`);
            return;
        }
        const confirmed = preconfirmed || await confirm([
            `删除已保存的「${found.summary.title || getKindLabel(found.kind)}」？`,
            '这不会删除聊天正文，但会更新摘要树和注入内容。',
            '',
            '确认删除吗？',
        ].join('\n'));
        if (!confirmed) {
            return;
        }

        const capturedOwner = captureOwnership();
        const state = ensureState();
        const stateSnapshot = captureSummaryState(state);
        const deletion = {
            kind: found.kind, index: found.index, summary: found.summary,
            blocks: state.blocks.filter(block => block.hash === hash),
            history: state.history.filter(item => item.summaryHash === hash),
        };
        removeSummaryByHash(found.kind, hash);
        recomputeCoveredHashes(state);
        state.blocks = state.blocks.filter(block => block.hash !== hash);
        state.history = state.history.filter(item => item.summaryHash !== hash);
        updateInjectionFromSummaries();
        try {
            await persistSummaryStateDurably([], state, capturedOwner);
        } catch (error) {
            restoreSummaryState(error, stateSnapshot, state, capturedOwner);
            showDurableSaveFailure(error);
            return;
        }
        lastDeletion = { ...deletion, state, capturedOwner };
        renderWorkbenchScope(workbenchRenderScopes.SUMMARY, '摘要已删除。');
        toastr.success('摘要已删除。点这里撤回。', '', { timeOut: 8000, extendedTimeOut: 4000, onclick: () => serial(restoreDeletedSummary)().catch(() => {}) });
    }

    async function deleteSavedSummariesBatch(hashes, { confirmed: preconfirmed = false } = {}) {
        const uniqueHashes = [...new Set((Array.isArray(hashes) ? hashes : []).map(h => String(h || '').trim()).filter(Boolean))];
        if (!uniqueHashes.length) {
            return { deleted: 0, deletedHashes: [], skippedDependents: [], skippedMissing: [] };
        }
        const skippedMissing = [];
        const candidates = [];
        for (const hash of uniqueHashes) {
            const found = findSavedSummaryByHash(hash);
            if (!found) { skippedMissing.push(hash); continue; }
            candidates.push({ hash, kind: found.kind, summary: found.summary });
        }
        if (!candidates.length) {
            return { deleted: 0, deletedHashes: [], skippedDependents: [], skippedMissing };
        }
        // Delete top-down so selected parent summaries are removed before their children.
        const kindRank = k => (k === blockTypes.EPIC ? 3 : k === blockTypes.STAGE ? 2 : 1);
        candidates.sort((a, b) => {
            const rd = kindRank(b.kind) - kindRank(a.kind);
            if (rd !== 0) return rd;
            if (a.kind === blockTypes.EPIC) {
                return Number(getSummaryLevel({ ...b.summary, type: b.kind }) || 0) - Number(getSummaryLevel({ ...a.summary, type: a.kind }) || 0);
            }
            return 0;
        });
        const confirmed = preconfirmed || await confirm([
            `删除选中的 ${candidates.length} 条已保存摘要？`,
            '这不会删除聊天正文，但会更新摘要树和注入内容。',
            '',
            '确认批量删除吗？',
        ].join('\n'));
        if (!confirmed) {
            return { deleted: 0, deletedHashes: [], skippedDependents: [], skippedMissing, cancelled: true };
        }

        const capturedOwner = captureOwnership();
        const state = ensureState();
        const stateSnapshot = captureSummaryState(state);
        const deletedEntries = [];
        const deletedHashes = [];
        const skippedDependents = [];
        for (const cand of candidates) {
            const live = findSavedSummaryByHash(cand.hash);
            if (!live) { skippedMissing.push(cand.hash); continue; }
            const dependents = getSummaryDependents(live.kind, cand.hash);
            if (dependents.length) {
                skippedDependents.push({ hash: cand.hash, dependents: dependents.length });
                continue;
            }
            deletedEntries.push({
                kind: live.kind,
                index: live.index,
                summary: live.summary,
                blocks: state.blocks.filter(block => block.hash === cand.hash),
                history: state.history.filter(item => item.summaryHash === cand.hash),
            });
            removeSummaryByHash(live.kind, cand.hash);
            state.blocks = state.blocks.filter(block => block.hash !== cand.hash);
            state.history = state.history.filter(item => item.summaryHash !== cand.hash);
            deletedHashes.push(cand.hash);
        }
        if (!deletedEntries.length) {
            return { deleted: 0, deletedHashes: [], skippedDependents, skippedMissing };
        }
        recomputeCoveredHashes(state);
        updateInjectionFromSummaries();
        try {
            await persistSummaryStateDurably([], state, capturedOwner);
        } catch (error) {
            restoreSummaryState(error, stateSnapshot, state, capturedOwner);
            showDurableSaveFailure(error);
            return { deleted: 0, deletedHashes: [], skippedDependents, skippedMissing, error: error?.message || String(error) };
        }
        lastDeletion = { batch: deletedEntries, state, capturedOwner };
        renderWorkbenchScope(workbenchRenderScopes.SUMMARY, `已删除 ${deletedEntries.length} 条摘要。`);
        toastr.success(`已删除 ${deletedEntries.length} 条摘要。点这里撤回。`, '', { timeOut: 8000, extendedTimeOut: 4000, onclick: () => serial(restoreDeletedSummary)().catch(() => {}) });
        return { deleted: deletedEntries.length, deletedHashes, skippedDependents, skippedMissing };
    }

    async function restoreDeletedSummary() {
        const deletion = lastDeletion;
        lastDeletion = null;
        if (!deletion || !isSameSaveTarget(deletion.state, deletion.capturedOwner)) {
            toastr.info('这条摘要已经无法撤回。');
            return false;
        }
        const entries = Array.isArray(deletion.batch) ? deletion.batch : (deletion.summary ? [deletion] : []);
        const missing = entries.filter(item => item?.summary?.hash && !findSavedSummaryByHash(item.summary.hash));
        if (!missing.length) {
            toastr.info('这条摘要已经无法撤回。');
            return false;
        }
        const capturedOwner = captureOwnership();
        const state = ensureState();
        const stateSnapshot = captureSummaryState(state);
        for (let i = missing.length - 1; i >= 0; i--) {
            const item = missing[i];
            const list = item.kind === blockTypes.STORY ? state.storySummaries : item.kind === blockTypes.EPIC ? state.epicSummaries : state.stageSummaries;
            list.splice(Math.min(item.index, list.length), 0, item.summary);
            state.blocks = [...state.blocks, ...(item.blocks || [])];
            state.history = [...state.history, ...(item.history || [])];
        }
        recomputeCoveredHashes(state);
        updateInjectionFromSummaries();
        try {
            await persistSummaryStateDurably([], state, capturedOwner);
        } catch (error) {
            restoreSummaryState(error, stateSnapshot, state, capturedOwner);
            showDurableSaveFailure(error);
            return false;
        }
        renderWorkbenchScope(workbenchRenderScopes.SUMMARY, '已撤回删除。');
        toastr.success(missing.length > 1 ? `已撤回删除（${missing.length} 条）。` : '已撤回删除。');
        return true;
    }

    function canRemoveScannedSummaryBlock(block) {
        return !!block
            && !block.isGeneratedSummary
            && block.sourceKind === 'tag'
            && Number.isFinite(Number(block.messageId))
            && Number(block.messageId) < Number.MAX_SAFE_INTEGER
            && !findSavedSummaryByHash(block.hash);
    }

    async function removeScannedSummaryBlock(hash) {
        const state = ensureState();
        const block = state.blocks.find(item => item.hash === hash);
        if (!canRemoveScannedSummaryBlock(block)) {
            toastr.warning('这条内容不是可清理的正文摘要块。');
            return false;
        }
        const messageId = Number(block.messageId);
        const message = getChat()[messageId];
        const nextText = removeExactTextBlock(message?.mes || '', block.content || '');
        if (nextText === null) {
            toastr.warning('原楼层中的摘要标签已经变化，请重新扫描后再试。');
            return false;
        }
        const confirmed = await confirmDanger(
            `从第 ${messageId} 楼正文移除「${block.title || `#${messageId}.${Number(block.blockIndex || 0) + 1}`}」？`,
            [
                '这条摘要由“扫描与识别”从聊天正文标签读取。',
                '删除后会修改该楼正文，并从剧情回看中移除这条摘要。',
            ],
        );
        if (!confirmed) return false;

        const capturedOwner = captureOwnership();
        const stateSnapshot = captureSummaryState(state);
        const messageSnapshot = captureMessage(message);
        try {
            updateChatMessageText(message, nextText);
            state.blocks = state.blocks.filter(item => item.hash !== hash);
            scanBakemonoBlocks({ persist: false });
            updateInjectionFromSummaries();
            await persistSummaryStateDurably([messageId], state, capturedOwner);
        } catch (error) {
            restoreSummaryState(error, stateSnapshot, state, capturedOwner, [[message, messageSnapshot]]);
            showDurableSaveFailure(error);
            return false;
        }
        renderWorkbenchScope(workbenchRenderScopes.SUMMARY, `已从第 ${messageId} 楼移除正文摘要块。`);
        toastr.success('正文摘要已从原楼层移除。');
        return true;
    }
    
    function recomputeCoveredHashes(state = ensureState()) {
        const graph=resolveSummaryGraph(state);
        state.coveredBlockHashes=[...graph.coveredStoryHashes];
        state.coveredStageHashes=[...graph.coveredStageHashes,...graph.coveredEpicHashes];
    }
    
    function normalizeGeneratedBakemono(result, { forceTag = false } = {}) {
        const state = ensureState();
        const raw = String(result || '').trim();
        if (!forceTag && state.outputMode === 'plain') {
            return raw;
        }
        const hasDetails = /<details\b/i.test(raw);
        const configuredTags = parseList(state.scanRules.includeTags)
            .filter(tag => !(hasDetails && /^(?:<\/?\s*)?summary(?:\b|:|$)/i.test(String(tag || '').trim())));
        // Always check `<bakemono>` first so outer `<bakemono><details><summary>...</summary>...</details></bakemono>`
        // is never truncated to an inner `<summary>` header when users configure custom `includeTags`.
        const includeTags = unique(['bakemono', ...configuredTags]).join(',');
        const blocks = extractConfiguredSegments(raw, {
            ...state.scanRules,
            mode: 'tag',
            includeTags,
            excludeTags: '',
        });
        if (blocks.length) {
            return blocks[0].content;
        }
        return `<bakemono>\n${raw}\n</bakemono>`;
    }

    return {
        clearStuckMissingSummaryTasks,
        clearStuckQueueTasks,
        commitAllMissingSummaryDrafts,
        commitDraft: serial(commitDraft),
        commitMissingSummaryDraft: serial(commitMissingSummaryDraft),
        canRemoveScannedSummaryBlock,
        createDraft,
        deleteSavedSummary: serial(deleteSavedSummary),
        deleteSavedSummariesBatch: serial(deleteSavedSummariesBatch),
        discardDraft,
        findSavedSummaryByHash,
        getDefaultDraftTitle,
        getMissingSummaryDraftConflict,
        getSummaryDependents,
        getSummaryIndexForKind,
        isMissingSummaryTask,
        markAffectedAutoSummaryTransactions,
        normalizeGeneratedBakemono,
        recomputeCoveredHashes,
        recordAutoSummaryTransaction,
        regenerateDraft,
        removeMissingSummaryDraftsAndTasks,
        removeScannedSummaryBlock: serial(removeScannedSummaryBlock),
        restoreDeletedSummary: serial(restoreDeletedSummary),
        removeSummaryByHash,
        rollbackAutoSummaryTransaction: serial(rollbackAutoSummaryTransaction),
        saveEditedSummary: serial(saveEditedSummary),
        transactionTouchesMessage,
        undoLastCommit: serial(undoLastCommit),
        updateChatMessageText,
    };
}

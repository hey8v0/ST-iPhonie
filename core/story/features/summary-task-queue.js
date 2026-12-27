export function createSummaryTaskQueue({
    getState: ensureState,
    getHash,
    getKindLabel,
    saveState,
    renderWorkbenchScope,
    renderTaskQueueProgress,
    workbenchRenderScopes,
    getIsBusy,
    setBusy,
    toastr,
    callGenerationModel,
    requestLog, validateFactsTask,
    parseMissingSummaryBatchResult,
    normalizeGeneratedBakemono,
    createMissingSummaryDraftFromBatchItem,
    createDraft,
    commitDraft,
    blockTypes,
    defaultAutomation,
    hideCoveredMessages,
    recordAutoSummaryTransaction,
    switchWorkbenchTab,
    confirmDanger,
    historyState,
    getTaskSourceSignature = () => '',
    summarySources,
    rebuildMissingTask,
    hydrateTask = null,
    // Task kinds whose result is not a summary draft (整理事实): the handler consumes the raw reply.
    resultHandlers = {},
    // A failure as the user reads it (summary/request-overflow.js says what to change when the request was too long).
    explainFailure = error => error?.message || String(error),
    isChatReady = () => true,
    captureOwnership = () => null,
    verifyOwnership = () => null,
    waitUntilIdle = null,
    recordDiagnostic = () => {},
} = {}) {
    let isQueueRunning = false;
    let runVersion = 0;
    let activeController = null;
    let activeState = null;
    const retrying = new Set();
    const cancelledQueueTaskIds = new Set();
    // Session only. Nothing from a failed answer goes into the chat or a backup.
    // Keyed by task.id so state-object rotation/rehydration in the same chat never drops a cached reply,
    // while ownership, source fingerprint, and chat-ready checks still strictly guard every local replay.
    const replies = new Map();
    const replay = new Set();
    function cacheReply(task, state, raw) {
        if (!task?.id || typeof raw !== 'string' || !raw || raw.length > 120000 || !resultHandlers[task.kind]) return;
        replies.delete(task.id);
        replies.set(task.id, { state, raw, signature: getTaskSourceSignature(task), owner: captureOwnership() });
        while (replies.size > 5) replies.delete(replies.keys().next().value);
    }
    function canReparse(task) { return Boolean(task?.id && task.status === 'failed' && replies.has(task.id)); }
    function getCachedReply(taskId) { return replies.get(taskId)?.raw || ''; }
    async function reparse(taskId) {
        const state = ensureState(), task = state.taskQueue.find(t => t.id === taskId);
        const saved = task?.id ? replies.get(task.id) : null;
        if (!saved || !canReparse(task)) throw Error('原回答已不在本次会话中，需重新请求模型。');
        if (isQueueRunning || state.taskQueuePaused || getIsBusy?.() || state.taskQueue.some(t => ['queued','running'].includes(t.status)))
            throw Error('请等队列处理完再重新解析。');
        const ownerOk = saved.owner ? verifyOwnership(saved.owner)?.same !== false : true;
        const sameChat = saved.state === state || (saved.owner && verifyOwnership(saved.owner)?.same === true);
        if (!sameChat || !ownerOk || !isChatReady() || saved.signature !== getTaskSourceSignature(task))
            throw Error('聊天或来源已变化，请重新整理。');
        validateFactsTask?.(task,state);
        replay.add(task.id);
        task.status = 'queued';
        await processTaskQueue();
    }
    let savePending = false;
    let savePendingVersion = 0;
    function markCancelledTask(taskId) {
        if (!taskId) return;
        cancelledQueueTaskIds.delete(taskId);
        cancelledQueueTaskIds.add(taskId);
        while (cancelledQueueTaskIds.size > 200) {
            cancelledQueueTaskIds.delete(cancelledQueueTaskIds.values().next().value);
        }
    }
    function saveSoon() {
        if (savePending) return;
        const expectedState = ensureState();
        const owner = captureOwnership();
        const scheduledVersion = runVersion;
        savePending = true;
        savePendingVersion = scheduledVersion;
        queueMicrotask(() => {
            if (!savePending || savePendingVersion !== scheduledVersion || runVersion !== scheduledVersion) return;
            savePending = false;
            if (!isChatReady()) return;
            const live = ensureState();
            if (live?.__detached) return;
            if (owner) {
                const verdict = verifyOwnership(owner);
                if (verdict && !verdict.same) return;
            } else if (live !== expectedState) {
                return;
            }
            saveState();
        });
    }

    function classifySourceValidationError(cause, { task, automatic, stage, state }) {
        const rawReason = String(cause?.message || cause || '').trim() || '来源核验未通过';
        const rawCode = String(cause?.code || '').trim();
        let code = 'source_text_changed';
        let message = rawReason;

        if (rawCode === 'CHAT_SWITCHED' || /聊天已切换|不属于同一对话/.test(rawReason)) {
            code = 'chat_switched';
            message = '当前聊天已切换，本次后台任务结果未写入新存档；切回原聊天后可重试。';
        } else if (rawCode === 'CHAT_NOT_READY' || isChatReady() === false || state?.__detached || /尚未载入|正在同步|正在载入|尚未就绪/.test(rawReason)) {
            code = 'chat_not_ready';
            message = '当前聊天正在同步或尚未就绪，本次结果暂未写入（已有记忆未受影响）。';
        } else if (rawCode === 'STATE_SWAPPED') {
            code = 'state_swapped';
            message = `存档状态对象已刷新（${rawReason}），本次结果未覆盖当前状态。`;
        } else if (/下层摘要|来源摘要已删除|生成输入摘要已变化/.test(rawReason)) {
            code = 'child_summary_stale';
            if (!automatic && state) state.taskQueuePaused = true;
            message = automatic ? `下层摘要状态已变化（${rawReason}），这次结果没有保存；之后会按新内容重新整理。` : rawReason;
        } else {
            code = 'source_text_changed';
            if (!automatic) {
                if (state) state.taskQueuePaused = true;
                message = rawReason;
            } else {
                message = resultHandlers[task?.kind]
                    ? `材料摘要在整理期间有变化（${rawReason}），这次结果没有保存；之后会按新内容重新整理。`
                    : `来源楼层在总结期间有变化（${rawReason}），这次结果没有保存；之后的自动总结会按新内容重新整理。`;
            }
        }
        const err = new Error(message);
        err.code = code;
        err.stage = stage;
        err.underlyingReason = rawReason;
        return err;
    }

    function enqueueSummaryTask({ kind, prompt, systemPrompt, sourceHashes = [], sourceStageHashes = [], sourceMessageIds = [], trigger = 'manual', label = '', metadata = {}, autoStart = true, silent = false }) {
        const state = ensureState();
        if (isChatReady() === false || state?.__detached === true) {
            recordDiagnostic('task_enqueue_skipped_not_ready', { kind, trigger });
            if (!silent) {
                const err = new Error('当前聊天正在同步或尚未载入完成，任务暂未加入队列，请稍后重试');
                err.code = 'CHAT_NOT_READY';
                throw err;
            }
            return null;
        }
        const idSeed = prompt || `${label}|${(sourceMessageIds || []).join(',')}`;
        const task = {
            id: `task-${getHash(`${kind}|${Date.now()}|${state.taskQueue.length}|${idSeed}`)}`,
            kind,
            label: label || getKindLabel(kind),
            prompt,
            systemPrompt,
            sourceHashes,
            sourceStageHashes,
            sourceMessageIds,
            trigger,
            metadata,
            status: 'queued',
            error: '',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
        task.metadata = { ...metadata, sourceFingerprint: getTaskSourceSignature(task) };
        if (resultHandlers[kind]) task.metadata.groupId ||= task.id;
        state.taskQueue.push(task);
        // Batches queue several tasks in one go; one save after the loop is enough.
        if (silent && !autoStart) saveSoon();
        else { savePending = false; saveState(); }
        if (!silent) {
            renderWorkbenchScope(workbenchRenderScopes.DRAFTS, '任务已加入队列。');
        }
        if (autoStart) {
            processTaskQueue();
        }
        return task;
    }
    
    async function processTaskQueue() {
        let state = ensureState();
        if (isChatReady() === false || state?.__detached === true) {
            return;
        }
        if (state.taskQueuePaused || isQueueRunning || getIsBusy?.() || !state.taskQueue.some(task => task.status === 'queued')) {
            return;
        }
    
        isQueueRunning = true;
        activeState = state;
        let activeTask = null;
        const runOwnership = captureOwnership();
        const run = ++runVersion;
        const isCurrentRun = () => {
            if (run !== runVersion) return false;
            const live = ensureState();
            if (isChatReady() === false || live?.__detached === true) return false;
            if (live === state) {
                if (!runOwnership) return true;
                const verdict = verifyOwnership(runOwnership);
                return !verdict || verdict.same;
            }
            if (runOwnership) {
                const verdict = verifyOwnership(runOwnership);
                if (verdict?.same) {
                    if ((!Array.isArray(live.taskQueue) || !live.taskQueue.length) && Array.isArray(state.taskQueue) && state.taskQueue.length) {
                        live.taskQueue = state.taskQueue;
                    } else if (activeTask && Array.isArray(live.taskQueue)) {
                        const idx = live.taskQueue.findIndex(item => item && item.id === activeTask.id);
                        if (idx >= 0 && live.taskQueue[idx] !== activeTask) {
                            live.taskQueue[idx] = activeTask;
                        }
                    }
                    state = live;
                    activeState = live;
                    return true;
                }
            }
            return false;
        };
        setBusy(true);
        const toast = toastr.info('正在处理总结任务队列...', '剧情剪辑台', { timeOut: 0, extendedTimeOut: 0 });
        let createdDrafts = 0;
        let autoCommitted = 0;
        let handled = 0;
        try {
            while (true) {
                if (!isCurrentRun()) return;
                if (state.taskQueuePaused) break;
                const task = state.taskQueue.find(item => item.status === 'queued');
                if (!task) {
                    activeTask = null;
                    break;
                }
                activeTask = task;
    
                task.status = 'running';
                task.metadata ||= {};
                task.updatedAt = new Date().toISOString();
                saveState();
                if (!isCurrentRun()) return;
                renderTaskQueueProgress(`正在处理任务：${task.label}`);
    
                const local = replay.delete(task.id);
                const trace = {taskId:task.id, kind:task.trigger || task.kind, ...(local ? {id:task.metadata.requestId} : {})};
                let rawResult;
                try {
                    if (resultHandlers[task.kind]) {
                        validateFactsTask?.(task, state);
                        task.metadata.phase = local ? '本地解析' : '请求模型';
                        if (!local) replies.delete(task.id);
                    }
                    const saved = [...(state.storySummaries || []), ...(state.stageSummaries || []), ...(state.epicSummaries || [])]
                        .find(summary => summary.metadata?.queueTaskId === task.id);
                    if (saved) {
                        task.status = 'done';
                        task.error = '';
                        saveState();
                        continue;
                    }
                    const inputSnapshot = task.metadata?.inputSnapshot;
                    // An automatic task whose source moved on (a reroll, an edit) is dropped without a draft and
                    // without pausing the queue: the next automatic run picks the material again from the chat.
                    // 整理事实 started by count or by idle time is automatic in the same sense; a manual one waits.
                    const automatic = task.trigger === 'auto' || /^facts_(auto|idle|stage|deep)$/.test(String(task.trigger || ''));
                    try { if(inputSnapshot)summarySources?.validate(inputSnapshot,state); }
                    catch(error) { throw classifySourceValidationError(error, { task, automatic, stage: 'pre_request_validate', state }); }
                    const sourceSignature = getTaskSourceSignature(task);
                    if (!inputSnapshot && task.metadata?.sourceFingerprint && task.metadata.sourceFingerprint !== sourceSignature) {
                        const reason = (isChatReady() === false || state?.__detached)
                            ? '当前聊天正在同步或尚未就绪'
                            : '任务排队后来源摘要集合或内容版本发生变化';
                        throw classifySourceValidationError(reason, { task, automatic, stage: 'pre_request_signature', state });
                    }
                    const existingDraft = (state.drafts || []).find(draft => draft.metadata?.queueTaskId === task.id);
                    let requestPrompt = task.prompt;
                    let requestSystemPrompt = task.systemPrompt;
                    if (!local && !existingDraft && !requestPrompt && typeof hydrateTask === 'function') {
                        const hydrated = await hydrateTask(task, state);
                        if (!isCurrentRun()) return;
                        requestPrompt = String(hydrated?.prompt || '');
                        if (hydrated?.systemPrompt !== undefined) requestSystemPrompt = hydrated.systemPrompt;
                        if (!requestPrompt) throw new Error('任务材料已为空，无法构建提示词。');
                    }
                    activeController = new AbortController();
                    const controller = activeController;
                    if (!local && !existingDraft && typeof waitUntilIdle === 'function') {
                        await waitUntilIdle({ signal: controller.signal, task, automatic });
                        if (!isCurrentRun()) return;
                        if (controller.signal.aborted) throw new Error('当前任务已停止，返回内容未写入；可以稍后重试。');
                    }
                    rawResult = local ? replies.get(task.id)?.raw : existingDraft ? existingDraft.content : await callGenerationModel({
                        requestKind: task.kind, trace,
                        prompt: requestPrompt,
                        systemPrompt: requestSystemPrompt,
                        signal: controller.signal,
                        onUsage: usage => { task.metadata = { ...(task.metadata || {}), usage }; },
                    });
                    if (trace.id) task.metadata.requestId = trace.id;
                    if (!isCurrentRun()) {
                        requestLog?.annotate?.(trace.id, {task:'聊天已切换，未写入'}, true, trace.extra);
                        cancelledQueueTaskIds.delete(task.id);
                        task.status = 'failed';
                        task.errorCode = 'chat_switched';
                        task.error = '聊天或队列已切换，本次返回未写入；请回原聊天检查后重试。';
                        recordDiagnostic('task_aborted_run_changed', { kind: task.kind, trigger: task.trigger });
                        return;
                    }
                    if (controller.signal.aborted) throw new Error('当前任务已停止，返回内容未写入；可以稍后重试。');
                    let inputError = '';
                    let postValidateErr = null;
                    try { if(inputSnapshot)summarySources?.validate(inputSnapshot,state); }
                    catch(error) { inputError = error.message; postValidateErr = error; }
                    if (!inputSnapshot && sourceSignature !== getTaskSourceSignature(task)) {
                        const reason = (isChatReady() === false || state?.__detached)
                            ? '生成返回时聊天正在同步或尚未就绪'
                            : '生成期间来源摘要或回复版本已变化';
                        throw classifySourceValidationError(reason, { task, automatic, stage: 'post_request_signature', state });
                    }
                    if (cancelledQueueTaskIds.has(task.id)) {
                        cancelledQueueTaskIds.delete(task.id);
                        task.status = 'cancelled';
                        task.error = '任务已被手动解除。';
                        task.updatedAt = new Date().toISOString();
                        saveState();
                        renderTaskQueueProgress();
                        continue;
                    }
                    if (automatic && inputError) {
                        throw classifySourceValidationError(postValidateErr || inputError, { task, automatic, stage: 'post_request_validate', state });
                    }
                    if (resultHandlers[task.kind]) {
                        await resultHandlers[task.kind](rawResult, task, {local});
                        replies.delete(task.id);
                        task.metadata.phase = '完成';
                        delete task.metadata.errorCode;
                        task.errorCode = '';
                        requestLog?.annotate?.(trace.id, {parse:task.metadata.parse, validation:'通过', facts:task.metadata.result, persistence:task.metadata.persistence, local}, false, trace.extra);
                        if (!isCurrentRun()) return;
                        handled += 1;
                        const liveTask = state.taskQueue.find(item => item.id === task.id) || task;
                        const nowIso = new Date().toISOString();
                        for (const t of liveTask === task ? [task] : [task, liveTask]) {
                            t.metadata = { ...(t.metadata || {}), ...(task.metadata || {}), phase: '完成' };
                            delete t.metadata.errorCode;
                            t.errorCode = '';
                            t.status = 'done';
                            t.error = '';
                            t.updatedAt = nowIso;
                        }
                        activeTask = null;
                        saveState();
                        renderTaskQueueProgress(`已处理任务：${task.label}`);
                        continue;
                    }
                    if (task.trigger === 'missing_summary_batch') {
                        const items = parseMissingSummaryBatchResult(rawResult, task, normalizeGeneratedBakemono);
                        if (!items.length) {
                            throw new Error('这一批没有解析出任何楼层摘要。请检查模型是否按“===楼层#数字===”分隔输出。');
                        }
                        const createdMessageIds = new Set(task.metadata?.completedMessageIds || []);
                        for (const item of items) {
                            if (createdMessageIds.has(Number(item.target.messageId))) continue;
                            createMissingSummaryDraftFromBatchItem(item, requestPrompt ? { ...task, prompt: requestPrompt } : task);
                            createdMessageIds.add(Number(item.target.messageId));
                            task.metadata.completedMessageIds = [...createdMessageIds];
                        }
                        task.metadata.completedMessageIds = [...createdMessageIds];
                        createdDrafts += items.length;
                        const expectedCount = Array.isArray(task.metadata?.missingTargets) ? task.metadata.missingTargets.length : 0;
                        let partial = false;
                        if (expectedCount) {
                            const expectedIds = task.metadata.missingTargets.map(target => Number(target.messageId));
                            const missed = expectedIds.filter(id => !createdMessageIds.has(id));
                            partial = missed.length > 0;
                            task.error = partial ? `部分完成：缺少 ${missed.map(id => `#${id}`).join(', ')}；重试只补这些楼层。` : '';
                        } else {
                            task.error = '';
                        }
                        task.status = partial ? 'partial' : 'done';
                        task.updatedAt = new Date().toISOString();
                        saveState();
                        renderTaskQueueProgress(`已处理任务：${task.label}`);
                        continue;
                    }
    
                    const result = normalizeGeneratedBakemono(rawResult);
                    const draft = existingDraft || createDraft({
                        kind: task.kind,
                        content: result,
                        sourceHashes: task.sourceHashes || [],
                        sourceStageHashes: task.sourceStageHashes || [],
                        sourceMessageIds: task.sourceMessageIds || [],
                        prompt: requestPrompt || task.prompt,
                        trigger: task.trigger || 'manual',
                        metadata: { ...task.metadata, queueTaskId: task.id },
                    });
                    if (inputError) {
                        state.taskQueuePaused=true;
                        if(!existingDraft)createdDrafts+=1;
                        draft.metadata.inputError = inputError;
                        saveState();
                        throw new Error(`${inputError}；生成结果已保留为草稿，请从失效的下层材料重建。`);
                    }
                    saveState();
                    const autoCommitOn = task.kind === blockTypes.EPIC
                        ? state.automation.epicMode === 'commit'
                        : ['commit_hide', 'commit'].includes(state.automation.mode) || (!state.automation.mode && state.automation.autoCommit === true);
                    const shouldHideOnCommit = state.automation.hideOnCommit !== undefined
                        ? Boolean(state.automation.hideOnCommit)
                        : state.automation.mode === 'commit_hide';
                    if (task.trigger === 'auto' && autoCommitOn && (task.kind === blockTypes.STAGE || task.kind === blockTypes.EPIC)) {
                        const summary = await commitDraft(draft.id, draft.content, { silent: true, fromQueue: true });
                        if (!isCurrentRun()) return;
                        if (!summary) throw new Error('草稿尚未保存，已停止覆盖和自动隐藏；请检查来源状态。');
                        autoCommitted += 1;
                        if (task.kind === blockTypes.STAGE) {
                            const preserveRecent = Math.max(2, Math.round(Number(state.automation.autoHidePreserveRecent ?? defaultAutomation.autoHidePreserveRecent) || 2));
                            task.metadata = {
                                ...(task.metadata || {}),
                                autoCommitted: true,
                                autoHiddenPreserveRecent: shouldHideOnCommit ? preserveRecent : null,
                            };
                            let newlyHiddenIds = [];
                            if (shouldHideOnCommit) {
                                const hiddenBefore = new Set(state.hiddenMessageIds || []);
                                const hiddenIds = await hideCoveredMessages({ confirm: false, preserveRecent, silent: true }) || [];
                                if (!isCurrentRun()) return;
                                newlyHiddenIds = hiddenIds.filter(id => !hiddenBefore.has(id));
                            }
                            recordAutoSummaryTransaction({
                                task,
                                summary,
                                hiddenMessageIds: newlyHiddenIds,
                                preserveRecent: shouldHideOnCommit ? preserveRecent : 0,
                            });
                            toastr.info(
                                shouldHideOnCommit
                                    ? `自动阶段总结已保存进长期记忆，并已隐藏被覆盖楼层（保留最近 ${preserveRecent} 楼）。`
                                    : '自动阶段总结已保存进长期记忆。',
                                '剧情剪辑台',
                            );
                        } else {
                            task.metadata = {
                                ...(task.metadata || {}),
                                autoCommitted: true,
                            };
                            toastr.info('自动多次总结已保存进长期记忆。', '剧情剪辑台');
                        }
                    } else {
                        createdDrafts += 1;
                    }
                    task.status = 'done';
                    task.error = '';
                    task.updatedAt = new Date().toISOString();
                    if (task.trigger === 'auto') {
                        state.automation.lastAutoAt = new Date().toISOString();
                    }
                } catch (error) {
                    requestLog?.annotate?.(trace.id, {stage:error?.stage || task.metadata.phase, code:error?.code || 'task_error',
                        parse:task.metadata.parse, taskError:error.message, persistence:'未确认写入', local}, true, trace.extra);
                    if (!isCurrentRun()) return;
                    const liveTask = state.taskQueue.find(item => item.id === task.id) || task;
                    if (trace.id) liveTask.metadata.requestId = trace.id;
                    if (!local && !activeController?.signal.aborted) cacheReply(liveTask,state,rawResult);
                    liveTask.status = activeController?.signal.aborted && resultHandlers[task.kind] ? 'cancelled' : 'failed';
                    liveTask.error = explainFailure(error, liveTask);
                    liveTask.errorCode = error?.code || '';
                    liveTask.metadata = {
                        ...(liveTask.metadata || {}),
                        lastFailure: {
                            code: error?.code || 'task_error',
                            stage: error?.stage || 'execute',
                            underlyingReason: String(error?.underlyingReason || error?.message || '').slice(0, 160),
                            at: new Date().toISOString(),
                        },
                    };
                    liveTask.updatedAt = new Date().toISOString();
                    recordDiagnostic('task_failed', {
                        kind: liveTask.kind,
                        trigger: liveTask.trigger,
                        code: liveTask.errorCode || 'task_error',
                        stage: error?.stage || 'execute',
                        reason: String(error?.underlyingReason || error?.message || '').slice(0, 140),
                    });
                    toastr.error(liveTask.error, '任务失败');
                }
                saveState();
                renderTaskQueueProgress();
            }
            if (createdDrafts) {
                switchWorkbenchTab('drafts');
            }
            const message = state.taskQueuePaused
                ? createdDrafts ? '队列已暂停，已生成的草稿保留；请先核对任务来源状态。' : '队列已暂停，本次没有生成草稿，请查看任务进度与失败原因。'
                : autoCommitted && !createdDrafts
                ? `任务队列处理完成，已自动保存 ${autoCommitted} 份总结。`
                : autoCommitted
                    ? `任务队列处理完成，已自动保存 ${autoCommitted} 份总结，另有 ${createdDrafts} 个草稿待确认。`
                    : createdDrafts ? '任务队列处理完成，生成结果已进入草稿箱。'
                    : handled ? '任务队列处理完成。' : '本次没有生成草稿，请查看任务中的失败原因。';
            renderWorkbenchScope(workbenchRenderScopes.DRAFTS, message);
        } finally {
            toastr.clear(toast);
            if (run === runVersion) {
                isQueueRunning = false;
                activeController = null;
                activeState = null;
                setBusy(false);
                renderTaskQueueProgress();
            }
        }
    }
    
    async function retryQueueTask(taskId) {
        const state = ensureState();
        const task = state.taskQueue.find(item => item.id === taskId);
        if (!task || isQueueRunning || getIsBusy?.() || retrying.has(taskId) || !['failed', 'partial'].includes(task.status)) {
            return;
        }
        retrying.add(taskId);
        try {
        if (task.trigger === 'missing_summary_batch') {
            task.metadata ||= {};
            task.metadata.completedMessageIds = [...new Set([
                ...(task.metadata.completedMessageIds || []),
                ...(state.drafts || []).filter(draft => draft.metadata?.missingBatchTaskId === task.id)
                    .map(draft => Number(draft.metadata.targetMessageId)),
            ])];
        }
        if (task.trigger === 'missing_summary_batch' && task.metadata?.completedMessageIds?.length) {
            if (!rebuildMissingTask) throw new Error('请重新选择缺失楼层进行补写。');
            const replacement = await rebuildMissingTask(task);
            if (ensureState() !== state || !state.taskQueue.includes(task)) return;
            Object.assign(task, replacement);
            task.metadata.sourceFingerprint = getTaskSourceSignature(task);
        }
        task.status = 'queued';
        task.error = '';
        task.updatedAt = new Date().toISOString();
        saveState();
        renderWorkbenchScope(workbenchRenderScopes.DRAFTS, state.taskQueuePaused ? '任务已重新排队；点击继续队列开始处理。' : '任务已重新排队。');
        await processTaskQueue();
        } catch (error) {
            if (ensureState() === state) {
                task.error = error?.message || String(error);
                renderWorkbenchScope(workbenchRenderScopes.DRAFTS, task.error);
                toastr.error(task.error);
            }
        } finally { retrying.delete(taskId); }
    }

    function pauseQueue() {
        const state = ensureState();
        state.taskQueuePaused = true;
        saveState();
        renderWorkbenchScope(workbenchRenderScopes.DRAFTS, isQueueRunning ? '当前任务完成后暂停，后续任务暂不发送。' : '队列已暂停。');
    }

    function resumeQueue() {
        const state = ensureState();
        recoverInterruptedTasks(state);
        state.taskQueuePaused = false;
        saveState();
        renderWorkbenchScope(workbenchRenderScopes.DRAFTS, '队列已继续；失败或部分完成的项目请单独重试。');
        return processTaskQueue();
    }

    function stopCurrentTask() {
        pauseQueue();
        activeController?.abort();
    }

    function recoverInterruptedTasks(state = ensureState()) {
        if (activeState === state && isQueueRunning) return;
        if (activeState && activeState !== state && isQueueRunning) {
            resetRunning();
            setBusy(false);
        }
        let changed = false;
        for (const task of state.taskQueue || []) {
            if (task.status !== 'running') continue;
            task.metadata ||= {};
            if (task.trigger === 'missing_summary_batch') {
                task.metadata.completedMessageIds = [...new Set([
                    ...(task.metadata.completedMessageIds || []),
                    ...(state.drafts || []).filter(draft => draft.metadata?.missingBatchTaskId === task.id)
                        .map(draft => Number(draft.metadata.targetMessageId)),
                ])];
            }
            task.status = 'failed';
            task.error = '上次处理被中断，请检查已有草稿后重试。';
            changed = true;
        }
        if (changed) {
            state.taskQueuePaused = true;
            saveState();
        }
    }
    
    async function removeQueueTask(taskId) {
        const state = ensureState();
        const task = state.taskQueue.find(item => item.id === taskId);
        const isRunningTask = task?.status === 'running';
        const confirmed = await confirmDanger(
            `${isRunningTask ? '强制移除卡住任务' : '移除任务'}「${task?.label || '未命名任务'}」？`,
            [
                '任务移除后不会删除已保存摘要，但这个队列项无法从队列中恢复。',
                ...(isRunningTask ? [
                    '如果旧请求稍后返回，插件会忽略它，不再写入草稿。',
                    '会尝试停止自定义接口请求；酒馆主模型能否停止由酒馆决定，服务商仍可能计费。',
                ] : []),
            ],
        );
        if (!confirmed) {
            return;
        }
        if (isRunningTask) {
            activeController?.abort();
            activeController = null;
            activeState = null;
            markCancelledTask(task.id);
            savePending = false;
            runVersion += 1;
            isQueueRunning = false;
            setBusy(false);
        }
        state.taskQueue = state.taskQueue.filter(task => task.id !== taskId);
        saveState();
        renderWorkbenchScope(workbenchRenderScopes.DRAFTS, isRunningTask ? '已解除卡住的队列任务。' : '任务已从队列移除。');
        processTaskQueue();
    }
    
    async function clearFinishedQueueTasks() {
        const state = ensureState();
        const count = state.taskQueue.filter(task => ['done', 'failed'].includes(task.status)).length;
        if (!count) {
            toastr.info('没有可清理的完成/失败队列记录。');
            return;
        }
        const confirmed = await confirmDanger(
            `清理 ${count} 条完成/失败队列记录？`,
            ['只会清理队列记录，不会删除已保存摘要。'],
        );
        if (!confirmed) {
            return;
        }
        state.taskQueue = state.taskQueue.filter(task => !['done', 'failed'].includes(task.status));
        saveState();
        renderWorkbenchScope(workbenchRenderScopes.DRAFTS, '已清理完成/失败的队列记录。');
    }
    
    async function clearHistoryRecords() {
        const state = ensureState();
        if (!state.history.length) {
            toastr.info('暂无保存记录可清理。');
            return;
        }
        const confirmed = await confirmDanger('清理保存记录？', ['只清理保存记录列表，已保存的总结和注入的记忆不受影响。']);
        if (!confirmed) {
            return;
        }
        state.history = [];
        historyState.page = 0;
        saveState();
        renderWorkbenchScope(workbenchRenderScopes.DRAFTS, '保存记录已清理。');
        toastr.success('保存记录已清理。');
    }
    

    function isRunning() {
        return isQueueRunning;
    }

    function cancelTasks(taskIds = []) {
        for (const taskId of taskIds) markCancelledTask(taskId);
    }

    function resetRunning() {
        replies.clear();
        replay.clear();
        retrying.clear();
        cancelledQueueTaskIds.clear();
        savePending = false;
        activeController?.abort();
        runVersion += 1;
        isQueueRunning = false;
        activeController = null;
        activeState = null;
    }

    return {
        reparse, canReparse, getCachedReply,
        cancelTasks,
        clearFinishedQueueTasks,
        clearHistoryRecords,
        enqueueSummaryTask,
        isRunning,
        processTaskQueue,
        removeQueueTask,
        resetRunning,
        retryQueueTask,
        pauseQueue,
        resumeQueue,
        stopCurrentTask,
        recoverInterruptedTasks,
    };
}

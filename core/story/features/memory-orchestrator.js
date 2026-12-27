import { getSummaryLevel, getSummaryLevelMeta } from '../summary/levels.js';

export function mergeMode(auto) {
    // Existing users reviewed long summaries even when chapters were saved automatically.
    return auto.epicMode || (auto.mode === 'remind' ? 'remind' : 'draft');
}

export function mergeCandidates(stages, epics) {
    const levels = new Map([[1, stages]]);
    for (const item of epics) {
        const level = Math.max(2, getSummaryLevel(item));
        if (!levels.has(level)) levels.set(level, []);
        levels.get(level).push(item);
    }
    return [...levels].sort(([a], [b]) => b - a);
}

export function createMemoryOrchestrator({
    ensureState,
    isBusy,
    scanBakemonoBlocks,
    getUnsummarizedStoryBlocks,
    getStageSourceMode,
    getHash,
    saveState,
    defaultAutomation,
    toastr,
    renderWorkbenchScope,
    workbenchRenderScopes,
    generateStageDraft,
    processLatestTurnSummary,
    healMissingTurnSummaries = null,
    getCurrentFloorMemoryIndex,
    getMemoryOrchestrationPlan,
    captureInlineGenerationFromLatestMessage,
    scheduleInlineGenerationCapture,
    scheduleAutoHideRecent,
    markVectorIndexDirty,
    scheduleVectorAutoIndex,
    syncInjection,
    scheduleRenderAll,
    shouldRunTurnProcessing,
    isChatReady = () => true,
    // 剧情事实: a message resets its idle timer (`noteFactsActivity`); a run that is not a message (a return to the
    // foreground, a reload) only checks whether the idle time has passed (`resumeFacts`). After the per-turn work
    // either may consolidate a batch of summaries.
    noteFactsActivity = () => {},
    resumeFacts = () => {},
    consolidateFacts = () => {},
    getUnsummarizedStageBlocks = () => [],
    getUnsummarizedMultiSummaryBlocks = () => [],
    generateEpicDraft = async () => null,
    // Chapters in story order (summary/target-selection.js).
    getSortedTargetBlocks = blocks => [...blocks],
    // How much material one 多次总结 request can carry, in characters (summary/length-target.js).
    getMaterialBudget = () => 13000,
    getStageAutomationStatus = null,
    onDeferredWhileBusy = () => {},
    isSameSaveState = (expected, current) => expected === current,
} = {}) {
    const pendingAutoSummaries = new WeakSet();
    const pendingAutoEpics = new WeakSet();
    const sameState = expected => Boolean(expected && isSameSaveState(expected, ensureState()));
    async function maybeRunAutoEpic() {
        if (!isChatReady()) return;
        const state = ensureState();
        if (!state.automation?.enabled || state.automation.epicEnabled === false || pendingAutoEpics.has(state)) return;
        if (isBusy()) { onDeferredWhileBusy('多次总结等待前序任务完成'); return; }
        const count = Math.max(2, Math.min(50, Math.round(Number(state.automation.epicAfterStages)) || 4));
        const mode = mergeMode(state.automation);
        const levels = mergeCandidates(getUnsummarizedStageBlocks(), getUnsummarizedMultiSummaryBlocks());
        // One request per pass, always with exactly the selected number of same-level children.
        // Check from highest level down, skipping levels whose current batch is held, over budget,
        // or already notified so an oversized higher level never starves lower-level merges.
        const held = new Set([...(state.drafts || []), ...(state.taskQueue || [])
            .filter(t => ['queued', 'running', 'failed'].includes(t.status))]
            .filter(item => item.kind === 'epic').flatMap(item => item.sourceHashes || []));
        const budget = getMaterialBudget();
        const prevSigs = (state.automation.lastEpicSignatures && typeof state.automation.lastEpicSignatures === 'object')
            ? state.automation.lastEpicSignatures
            : {};
        const recordSig = (level, signature) => {
            const live = sameState(state) ? ensureState() : state;
            const nextSigs = { ...prevSigs, [level]: signature };
            prevSigs[level] = signature;
            if (live?.automation) {
                live.automation.lastEpicSignature = signature;
                live.automation.lastEpicSignatures = nextSigs;
            }
            if (live !== state && state?.automation) {
                state.automation.lastEpicSignature = signature;
                state.automation.lastEpicSignatures = nextSigs;
            }
            saveState();
        };
        pendingAutoEpics.add(state);
        try {
            for (const [level, items] of levels) {
                if (items.length < count) continue;
                const batch = getSortedTargetBlocks(items).slice(0, count);
                if (batch.some(b => held.has(b.hash))) continue;
                const hashes = batch.map(b => b.hash);
                const signature = getHash(JSON.stringify({ level, hashes, mode, budget }));
                if (prevSigs[level] === signature || state.automation.lastEpicSignature === signature) continue;
                const label = getSummaryLevelMeta(level).label;
                if (batch.reduce((sum, b) => sum + String(b.content || '').length, 0) > budget) {
                    const msg = `这 ${count} 段${label}超过单次输入上限，请调小合并数量或手动分批。`;
                    renderWorkbenchScope(workbenchRenderScopes.AUTOMATION, msg);
                    toastr.info(msg, '剧情');
                    recordSig(level, signature);
                    continue;
                }
                if (mode === 'remind') {
                    toastr.info(`已有 ${items.length} 段${label}，可将最早 ${count} 段合并。`, '剧情');
                    recordSig(level, signature);
                    return;
                }
                const task = await generateEpicDraft({ automatic: true, sourceHashes: hashes, sourceLevel: level,
                    targetConfig: { mode: 'oldest', count, sourceMode: level === 1 ? 'stage' : 'epic' } });
                if (!task || !sameState(state)) return;
                recordSig(level, signature);
                return;
            }
        } finally {
            pendingAutoEpics.delete(state);
        }
    }
    async function maybeRunAutoSummary() {
        if (!isChatReady()) return;
        const state = ensureState();
        if (!state.automation.enabled || pendingAutoSummaries.has(state)) {
            return;
        }
        if (isBusy()) {
            onDeferredWhileBusy('阶段总结等待前序任务完成');
            return;
        }

        scanBakemonoBlocks({ persist: false });
        const targets = getUnsummarizedStoryBlocks({ newOnly: true });
        if (!targets.length) {
            return;
        }

        const signature = getHash(JSON.stringify({
            sources: targets.map(block => block.hash),
            sourceMode: getStageSourceMode(state),
            mode: state.automation.mode || defaultAutomation.mode,
            trigger: state.automation.triggerType || defaultAutomation.triggerType,
            threshold: state.automation.triggerType === 'chars'
                ? state.automation.charInterval || defaultAutomation.charInterval
                : state.automation.floorInterval || defaultAutomation.floorInterval,
        }));
        if (signature === state.automation.lastSignature) {
            return;
        }

        const shouldTrigger = isAutoThresholdReached(targets);
        if (!shouldTrigger) {
            return;
        }

        pendingAutoSummaries.add(state);
        try {
            if (state.automation.mode === 'draft' || state.automation.mode === 'commit_hide' || state.automation.mode === 'commit') {
                const preStatus = typeof getStageAutomationStatus === 'function' ? getStageAutomationStatus(state) : null;
                if (
                    preStatus?.code === 'gap'
                    && state.turnSummary?.enabled
                    && state.turnSummary?.auto
                    && state.turnSummary?.autoHealGaps !== false
                    && typeof healMissingTurnSummaries === 'function'
                    && Array.isArray(preStatus.batchGaps)
                    && preStatus.batchGaps.length > 0
                    && preStatus.batchGaps.length <= 5
                ) {
                    const healResult = await healMissingTurnSummaries(preStatus.batchGaps);
                    if (!sameState(state)) return;
                    const liveAfterHeal = ensureState();
                    scanBakemonoBlocks({ persist: false });
                    if (healResult?.failed?.length || healResult?.exhausted?.length) {
                        const failedFloors = [
                            ...(healResult.failed || []).map(item => `第 ${item.floorId} 楼`),
                            ...(healResult.exhausted || []).map(id => `第 ${id} 楼`),
                        ].slice(0, 6).join('、');
                        const reason = healResult.failed?.[0]?.error ? `（${healResult.failed[0].error}）` : '';
                        const warnMsg = `${failedFloors}摘要自动补齐失败${reason}，自动阶段总结已暂停，请去剧情页查看。`;
                        renderWorkbenchScope(workbenchRenderScopes.AUTOMATION, warnMsg);
                        toastr.warning(warnMsg);
                        if (liveAfterHeal?.automation) liveAfterHeal.automation.lastSignature = signature;
                        if (liveAfterHeal !== state && state?.automation) state.automation.lastSignature = signature;
                        saveState();
                        return;
                    }
                    if (healResult?.drafted?.length && !healResult?.healed?.length) {
                        const draftMsg = `已自动补出第 ${healResult.drafted.join('、')} 楼摘要草稿，审核保存后将继续自动阶段总结。`;
                        renderWorkbenchScope(workbenchRenderScopes.AUTOMATION, draftMsg);
                        toastr.info(draftMsg);
                        if (liveAfterHeal?.automation) liveAfterHeal.automation.lastSignature = signature;
                        if (liveAfterHeal !== state && state?.automation) state.automation.lastSignature = signature;
                        saveState();
                        return;
                    }
                    if (healResult?.healed?.length) {
                        toastr.info(`已自动补齐第 ${healResult.healed.join('、')} 楼缺失摘要，继续自动阶段总结。`);
                    }
                }
                const task = await generateStageDraft({ automatic: true });
                // Validation/refusal before enqueue must not consume this trigger.
                if (!task || !sameState(state)) return;
            } else {
                const status = typeof getStageAutomationStatus === 'function' ? getStageAutomationStatus(state) : null;
                if (status && status.code !== 'remind') {
                    renderWorkbenchScope(workbenchRenderScopes.AUTOMATION, [status.title, status.detail || status.hint].filter(Boolean).join('：'));
                    return;
                }
                renderWorkbenchScope(workbenchRenderScopes.AUTOMATION, `自动总结提醒：已有 ${targets.length} 个未总结片段。`);
                toastr.info('已达到自动总结条件（当前为仅提醒模式），请手动生成阶段总结或改用自动生成草稿。', '剧情剪辑台');
            }
            const liveFinal = ensureState();
            if (liveFinal?.automation) liveFinal.automation.lastSignature = signature;
            if (liveFinal !== state && state?.automation) state.automation.lastSignature = signature;
            saveState();
        } finally {
            pendingAutoSummaries.delete(state);
        }
    }

    // Per-turn work is the summary only; facts are consolidated per stage (see facts-controller).
    async function maybeRunTurnSummary() {
        const state = ensureState();
        if (!state.turnSummary.auto || !state.turnSummary.enabled) {
            return;
        }
        if (isBusy()) {
            onDeferredWhileBusy('每轮摘要等待前序任务完成');
            return;
        }
        try {
            await processLatestTurnSummary({ manual: false });
        } catch (error) {
            const floor = ensureState()?.turnSummary?.lastRun?.messageId;
            const prefix = Number.isInteger(floor) ? `第 ${floor} 楼每轮摘要失败` : '每轮摘要失败';
            toastr.error(`${prefix}：${error?.message || String(error)}`);
        }
    }

    async function runMemoryOrchestrator(reason = '更新', options = {}) {
        // A chat SillyTavern is still reading has nothing to process, and nothing may be saved into it.
        if (!isChatReady()) return {};
        if (options.scan !== false) {
            scanBakemonoBlocks({ persist: false, render: false });
        }
        // Messages are activity; a resume (`activity: false`) is not, or the idle 整理 would never come.
        if (options.activity === false) resumeFacts();
        else noteFactsActivity();
        let state = ensureState();
        let floorIndex = getCurrentFloorMemoryIndex(state);
        let plan = getMemoryOrchestrationPlan(state, floorIndex);
        const turnTrigger = options.turnTrigger || 'assistant';
        const triggerMatches = shouldRunTurnProcessing?.(state.turnSummary, turnTrigger) !== false;

        if (options.turnOnly) {
            if (triggerMatches) await maybeRunTurnSummary();
            if (sameState(state)) await consolidateFacts();
            syncInjection();
            if (options.render) scheduleRenderAll();
            return { index: floorIndex, plan };
        }

        if (options.captureInline !== false && plan.actions.captureInline) {
            await captureInlineGenerationFromLatestMessage();
        }
        if (!sameState(state)) return { index: floorIndex, plan };
        if (options.scheduleInlineCapture) {
            scheduleInlineGenerationCapture(reason);
        }

        state = ensureState();
        floorIndex = getCurrentFloorMemoryIndex(state);
        plan = getMemoryOrchestrationPlan(state, floorIndex);
        if (plan.actions.processLatestTurn && triggerMatches) {
            await maybeRunTurnSummary();
        }

        state = ensureState();
        floorIndex = getCurrentFloorMemoryIndex(state);
        plan = getMemoryOrchestrationPlan(state, floorIndex);
        if (plan.actions.runStageAutomation) {
            await maybeRunAutoSummary();
        }
        if (sameState(state)) await maybeRunAutoEpic();
        if (sameState(state)) await consolidateFacts();
        if (plan.actions.balanceHiddenFloors) {
            scheduleAutoHideRecent(reason);
        }
        if (options.vectorDirtyReason) {
            markVectorIndexDirty(options.vectorDirtyReason, state);
        } else if (plan.actions.refreshVectorIndex) {
            scheduleVectorAutoIndex(reason);
        }

        syncInjection();
        if (options.render) scheduleRenderAll();
        return { index: floorIndex, plan };
    }

    function isAutoThresholdReached(targets) {
        const state = ensureState();
        if (state.automation.triggerType === 'chars') {
            const totalLength = targets.reduce((sum, block) => sum + String(block.content || '').length, 0);
            return totalLength >= Number(state.automation.charInterval || defaultAutomation.charInterval);
        }
        return targets.length >= Number(state.automation.floorInterval || defaultAutomation.floorInterval);
    }

    return {
        isAutoThresholdReached,
        maybeRunAutoEpic,
        maybeRunAutoSummary,
        maybeRunTurnSummary,
        runMemoryOrchestrator,
    };
}

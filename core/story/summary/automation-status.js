import { findTargetContinuityGaps } from './target-selection.js';

export function stageAutomationStatus(state, materials, { batch = materials.targets, records = [], busy = false } = {}) {
    const auto = state.automation || {};
    const enabled = Boolean(auto.enabled ?? auto.autoSummary);
    const mode = auto.mode || (auto.autoCommit ? 'commit_hide' : 'remind');
    const isChars = auto.triggerType === 'chars';
    const unit = isChars ? '字' : '条';
    const measure = list => isChars
        ? (list || []).reduce((n, b) => n + String(b.content || '').length, 0)
        : (list || []).length;
    const targets = Array.isArray(materials?.targets) ? materials.targets : [];
    const targetsWithOpen = Array.isArray(materials?.targetsWithOpen) ? materials.targetsWithOpen : targets;
    const open = Number.isInteger(materials?.openFloor) && materials.openFloor >= 0 ? materials.openFloor : null;
    const touchesOpen = block => open != null && (block.sourceMessageIds?.length ? block.sourceMessageIds : [block.messageId]).includes(open);
    const settledTargets = open != null ? targets.filter(block => !touchesOpen(block)) : targets;
    const count = measure(settledTargets);
    const countWithOpen = Math.max(count, measure(targetsWithOpen));
    const threshold = isChars ? (Number(auto.charInterval) || 12000) : (Number(auto.floorInterval) || 10);
    const thresholdMet = count >= threshold;
    const holdingByOpenFloor = !thresholdMet && open != null && countWithOpen >= threshold;
    const batchList = Array.isArray(batch) ? batch : targets;
    const ids = batchList.flatMap(block => [block.messageId, ...(block.sourceMessageIds || [])]).filter(Number.isFinite);
    const selectedFloors = new Set(ids);
    const relevantIssues = materials?.issues?.filter(issue => !ids.length || !issue.floors.length
        || issue.floors.some(id => id >= Math.min(...ids) && id <= Math.max(...ids) && !selectedFloors.has(id)));
    const invalid = relevantIssues ? relevantIssues.map(issue => issue.reason) : (materials?.invalid || []);
    const gaps = findTargetContinuityGaps(batchList, records, { includeLeading: false });
    const batchGaps = gaps.map(item => Number(item.id)).filter(Number.isInteger);
    const allMissingFloors = (Array.isArray(records) ? records : [])
        .filter(record => record?.summaryState === 'missing')
        .map(record => Number(record.id))
        .filter(Number.isInteger);

    const base = {
        enabled,
        mode,
        triggerType: isChars ? 'chars' : 'floors',
        current: count,
        currentWithOpen: countWithOpen,
        threshold,
        thresholdMet,
        holdingByOpenFloor,
        openFloor: open,
        batchGaps,
        allMissingFloors,
        invalidCount: invalid.length,
    };
    const status = (code, title, detail = '', action = null, hint = '') => ({ ...base, code, title, detail, action, hint });

    if (!enabled) {
        return status(
            'off',
            '自动总结已关闭',
            '',
            { kind: 'settings', label: '去设置开启' },
            '开启后，未汇总摘要攒够阈值即可按所选方式提醒或自动生成阶段总结。',
        );
    }
    const hashes = new Set(batchList.map(block => block.hash));
    const sameBatch = item => item.kind === 'stage' && hashes.size > 0 && item.sourceHashes?.length === hashes.size
        && item.sourceHashes.every(hash => hashes.has(hash));
    const task = (state.taskQueue || []).find(item => sameBatch(item) && ['queued', 'running', 'failed'].includes(item.status));
    const draft = (state.drafts || []).find(sameBatch);
    if (task?.status === 'running' && busy) {
        return status('running', '正在生成阶段总结', '', null, '后台正在整理这一批摘要，完成后自动刷新状态。');
    }
    if (draft && !draft.metadata?.inputError) {
        return status('draft', '已生成，等待保存', '', { tab: 'drafts', label: '查看草稿' }, '这一批摘要已生成草稿，审核保存后才会继续累计下一批。');
    }
    if (task?.status === 'failed') {
        return status(
            'failed',
            '阶段总结失败',
            task.error || '请查看任务详情',
            state.taskQueuePaused ? { tab: 'drafts', label: '查看失败任务' } : { taskId: task.id, label: '重试总结' },
            '上次自动整理失败，请查看失败原因并重试，避免重复扣费。',
        );
    }
    if (state.taskQueuePaused) {
        return status('paused', '总结队列已暂停', '', { tab: 'drafts', label: '查看队列' }, '后台队列当前处于暂停状态，恢复后会继续自动整理。');
    }
    if (task) {
        return status('queued', '阶段总结已排队', '', { tab: 'drafts', label: '查看队列' }, '这批材料已在任务队列中等待执行。');
    }
    if (invalid.length) {
        return status(
            'invalid',
            '本批摘要材料需要检查',
            invalid.slice(0, 3).join('；'),
            relevantIssues?.[0] ? { summaryKey: relevantIssues[0].key, summaryType: relevantIssues[0].type, label: '查看异常摘要' }
                : { tab: 'preview', label: '查看摘要' },
            '本批待汇总片段包含空内容或来源失效摘要，处理后会自动恢复触发。',
        );
    }
    if (gaps.length) {
        const preview = batchGaps.slice(0, 8).map(id => `第 ${id} 楼`).join('、');
        return status(
            'gap',
            '缺少摘要，自动总结暂停',
            preview,
            { tab: 'scan', label: '补写缺失摘要' },
            `${thresholdMet ? '已达到数量阈值，但' : ''}本批范围内存在记忆缺口（${preview}），补齐后重新检查自动总结条件。`,
        );
    }
    if (holdingByOpenFloor) {
        return status(
            'holding',
            '等下一条回复后整理',
            `第 ${open} 楼是最新回复，可能还会重 roll；发出下一条消息后再总结`,
            null,
            `含最新楼层已满 ${threshold} ${unit}，但第 ${open} 楼仍可能重 roll，等下一轮发言稳定后立即触发。`,
        );
    }
    if (!thresholdMet) {
        const remain = (threshold - count).toLocaleString();
        const extraGap = allMissingFloors.length ? `；另检测到第 ${allMissingFloors.slice(0, 3).join('、')} 楼待补摘要` : '';
        return status(
            'waiting',
            `还差 ${remain} ${isChars ? '字' : '条摘要'}`,
            '',
            null,
            `当前已累计 ${count.toLocaleString()} / ${threshold.toLocaleString()} ${unit}，攒满后自动触发${extraGap}。`,
        );
    }
    if (busy) {
        return status('busy', '等待当前处理完成', '', null, '触发条件已满足，等当前后台任务结束后会自动接手。');
    }
    if (mode === 'remind') {
        const extraGap = allMissingFloors.length ? `另检测到第 ${allMissingFloors.slice(0, 3).join('、')} 楼待补摘要。` : '';
        return status(
            'remind',
            '仅提醒模式',
            extraGap,
            { tab: 'preview', label: '立即生成阶段总结' },
            `已满足数量条件（${count.toLocaleString()} / ${threshold.toLocaleString()} ${unit}），但当前设为「仅提醒」，不会自动发请求；请手动生成，或切换为「自动生成草稿」。`,
        );
    }
    const extraDetail = materials?.issues?.length ? `另有 ${materials.issues.length} 条异常摘要，未用于本批` : '';
    return status(
        'ready',
        '已就绪，等待执行',
        extraDetail,
        null,
        `数量与本批连续性均已满足（${count.toLocaleString()} / ${threshold.toLocaleString()} ${unit}），随下一次编排自动执行。`,
    );
}

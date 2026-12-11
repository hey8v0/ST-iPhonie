import { renderRecallPlan } from '../vector/recall-plan.js';

const VECTOR_HEADING = '## 向量召回记忆\n';

export function measureTemplateLayout(template = '', fallbackTemplate = '') {
    const activeTemplate = String(template || fallbackTemplate || '{{memory}}');
    const hasPlaceholder = activeTemplate.includes('{{memory}}');
    if (hasPlaceholder) {
        const parts = activeTemplate.split('{{memory}}');
        const multiplier = Math.max(1, parts.length - 1);
        const sampleLen = activeTemplate.replaceAll('{{memory}}', 'X').trim().length;
        const fixedChars = Math.max(0, sampleLen - multiplier);
        return {
            template: activeTemplate,
            hasPlaceholder: true,
            multiplier,
            fixedChars,
            measure(memoryLen) {
                if (memoryLen <= 0) return 0;
                return fixedChars + multiplier * memoryLen;
            },
        };
    }
    const trimmed = activeTemplate.trim();
    const fixedChars = trimmed ? trimmed.length + 2 : 0;
    return {
        template: activeTemplate,
        hasPlaceholder: false,
        multiplier: 1,
        fixedChars,
        measure(memoryLen) {
            if (memoryLen <= 0) return 0;
            return fixedChars + memoryLen;
        },
    };
}

function joinedLength(lengths, startIdx) {
    const count = lengths.length - startIdx;
    if (count <= 0) return 0;
    let total = 0;
    for (let i = startIdx; i < lengths.length; i++) total += lengths[i];
    return total + (count - 1) * 2;
}

function summarySectionLengths({
    epicLens, epicStart, epicOmitted,
    stageLens, stageStart, stageOmitted, stageIndexLen,
    storyLens, storyStart, storyOmitted,
}) {
    const epicNoteLen = epicOmitted > 0 ? (`（更早 ${epicOmitted} 段多次总结因总预算限制已省略）`).length : 0;
    const stageNoteLen = stageOmitted > 0 ? (`（更早 ${stageOmitted} 段阶段总结因总预算限制已省略）`).length : 0;
    const storyNoteLen = storyOmitted > 0 ? (`（更早 ${storyOmitted} 条普通摘要因总预算限制已省略）`).length : 0;

    const keptEpicLen = joinedLength(epicLens, epicStart);
    let epicPartLen = 0;
    if (keptEpicLen > 0 && epicNoteLen > 0) epicPartLen = epicNoteLen + 2 + keptEpicLen;
    else if (keptEpicLen > 0) epicPartLen = keptEpicLen;
    else if (epicNoteLen > 0) epicPartLen = epicNoteLen;

    const stageParts = [];
    if (stageIndexLen > 0) stageParts.push(stageIndexLen);
    if (stageNoteLen > 0) stageParts.push(stageNoteLen);
    const keptStageLen = joinedLength(stageLens, stageStart);
    if (keptStageLen > 0) stageParts.push(keptStageLen);
    const stagePartLen = stageParts.length
        ? '## 阶段总结\n'.length + stageParts.reduce((s, n) => s + n, 0) + (stageParts.length - 1) * 2
        : 0;

    let summaryLen = 0;
    if (epicPartLen > 0 && stagePartLen > 0) summaryLen = epicPartLen + 2 + stagePartLen;
    else summaryLen = epicPartLen + stagePartLen;

    const storyParts = [];
    if (storyNoteLen > 0) storyParts.push(storyNoteLen);
    const keptStoryLen = joinedLength(storyLens, storyStart);
    if (keptStoryLen > 0) storyParts.push(keptStoryLen);
    const memoryLen = storyParts.length
        ? '## 普通剧情摘要\n'.length + storyParts.reduce((s, n) => s + n, 0) + (storyParts.length - 1) * 2
        : 0;

    return { summaryLen, memoryLen };
}

function combinedMemoryLength(summaryLen, storyMemoryLen, timeLen, vectorLen) {
    let total = 0;
    let count = 0;
    for (const len of [summaryLen, storyMemoryLen, timeLen, vectorLen]) {
        if (len > 0) {
            total += len;
            count += 1;
        }
    }
    return count > 1 ? total + (count - 1) * 2 : total;
}

function splitWholeVectorBlocks(vectorText) {
    const raw = String(vectorText || '').trim();
    if (!raw) return { header: '', items: [] };
    const hasHeading = raw.startsWith('## 向量召回记忆');
    const body = hasHeading ? raw.replace(/^## 向量召回记忆\n?/, '') : raw;
    const items = body.split(/\n\n(?=- 来源：)/).map(part => part.trim()).filter(Boolean);
    return { header: hasHeading ? VECTOR_HEADING : '', items };
}

/**
 * Unified per-round memory budget planner.
 * - O(N) summary selection (no O(N^2) string concatenation loops).
 * - Whole-entry vector recall trimming (never slices mid-sentence or cuts off negation words).
 * - Measures true rendered characters including custom injection template wrapper and repeated `{{memory}}` placeholders.
 * - Reports exact kept/omitted summary hashes so send-trim and vector-memory indexing stay 100% consistent.
 */
export function planMemoryBudget({
    enabled = true,
    memoryBudget = 60000,
    template = '{{memory}}',
    fallbackTemplate = '{{memory}}',
    epicBlocks = [],
    stageBlocks = [],
    storyBlocks = [],
    stageIndex = '',
    timeText = '',
    factsText = '',
    vectorText = '',
    vectorHits = null,
    formatEpic = item => String(item?.content || ''),
} = {}) {
    const budget = Number(memoryBudget) > 0 ? Number(memoryBudget) : 60000;
    const layout = measureTemplateLayout(template, fallbackTemplate);
    const epicTexts = (epicBlocks || []).map(item => String(formatEpic(item) || ''));
    const stageTexts = (stageBlocks || []).map(item => String(item?.content || ''));
    const storyTexts = (storyBlocks || []).map(item => String(item?.content || ''));
    const epicLens = epicTexts.map(s => s.length);
    const stageLens = stageTexts.map(s => s.length);
    const storyLens = storyTexts.map(s => s.length);
    const stageIndexStr = String(stageIndex || '');
    const timeStr = String(timeText || '');
    const factsStr = String(factsText || '');
    let finalVector = String(vectorText || '');

    const totalRenderedFromMemoryLen = memLen => {
        const renderedMem = layout.measure(memLen);
        if (!factsStr) return renderedMem;
        return renderedMem > 0 ? renderedMem + 2 + factsStr.length : factsStr.length;
    };

    let epicStart = 0;
    let stageStart = 0;
    let storyStart = 0;

    const currentRendered = () => {
        const { summaryLen, memoryLen } = summarySectionLengths({
            epicLens, epicStart, epicOmitted: epicStart,
            stageLens, stageStart, stageOmitted: stageStart, stageIndexLen: stageIndexStr.length,
            storyLens, storyStart, storyOmitted: storyStart,
        });
        const memLen = combinedMemoryLength(summaryLen, memoryLen, timeStr.length, finalVector.length);
        return totalRenderedFromMemoryLen(memLen);
    };

    if (enabled && currentRendered() > budget) {
        while (storyStart < storyLens.length && currentRendered() > budget) {
            storyStart += 1;
        }
        while (stageStart < stageLens.length && currentRendered() > budget) {
            stageStart += 1;
        }
        while (epicStart < epicLens.length && currentRendered() > budget) {
            epicStart += 1;
        }
    }

    const buildSummarySections = ({ omitEmptyNotes = false } = {}) => {
        const keptEpicTexts = epicTexts.slice(epicStart);
        const keptStageTexts = stageTexts.slice(stageStart);
        const keptStoryTexts = storyTexts.slice(storyStart);
        const stageNote = stageStart > 0 && (!omitEmptyNotes || keptStageTexts.length > 0)
            ? `（更早 ${stageStart} 段阶段总结因总预算限制已省略）` : '';
        const epicNote = epicStart > 0 && (!omitEmptyNotes || keptEpicTexts.length > 0)
            ? `（更早 ${epicStart} 段多次总结因总预算限制已省略）` : '';
        const storyNote = storyStart > 0 && (!omitEmptyNotes || keptStoryTexts.length > 0)
            ? `（更早 ${storyStart} 条普通摘要因总预算限制已省略）` : '';
        const summary = [
            (keptEpicTexts.length || epicNote) ? [epicNote, ...keptEpicTexts].filter(Boolean).join('\n\n') : '',
            (keptStageTexts.length || stageIndexStr || stageNote)
                ? '## 阶段总结\n' + [stageIndexStr, stageNote, ...keptStageTexts].filter(Boolean).join('\n\n')
                : '',
        ].filter(Boolean).join('\n\n');
        const memory = (keptStoryTexts.length || storyNote)
            ? '## 普通剧情摘要\n' + [storyNote, ...keptStoryTexts].filter(Boolean).join('\n\n')
            : '';
        return { summary, memory };
    };

    let { summary: summarySection, memory: storySection } = buildSummarySections({ omitEmptyNotes: false });
    const measureBuiltRendered = (sumStr, storyStr, vecStr) => {
        const memLen = combinedMemoryLength(sumStr.length, storyStr.length, timeStr.length, vecStr.length);
        return totalRenderedFromMemoryLen(memLen);
    };

    if (enabled && measureBuiltRendered(summarySection, storySection, finalVector) > budget) {
        if (storyStart === storyLens.length && storySection) {
            storySection = '';
        }
        if (measureBuiltRendered(summarySection, storySection, finalVector) > budget
            && stageStart === stageLens.length && epicStart === epicLens.length && summarySection) {
            summarySection = '';
        }
        // Clear dangling omission notes if summary shells alone still exceed a tight budget.
        if (measureBuiltRendered(summarySection, storySection, finalVector) > budget) {
            const slim = buildSummarySections({ omitEmptyNotes: true });
            summarySection = slim.summary;
            storySection = slim.memory;
        }
    }

    // Whole-entry vector trimming: never slice mid-sentence (which could truncate negation words).
    const allHits = Array.isArray(vectorHits) ? vectorHits : null;
    let keptVectorHits = allHits ? [...allHits] : null;
    let omittedVectorHits = [];
    let vectorTrimmed = false;
    let actualVectorCount = finalVector ? (allHits ? allHits.length : (splitWholeVectorBlocks(finalVector).items.length || 1)) : 0;
    let omittedVectorCount = 0;

    if (enabled && finalVector && measureBuiltRendered(summarySection, storySection, finalVector) > budget) {
        if (allHits && allHits.length) {
            const kept = [];
            for (const hit of allHits) {
                const candidate = renderRecallPlan([...kept, hit]);
                if (measureBuiltRendered(summarySection, storySection, candidate) <= budget) {
                    kept.push(hit);
                } else {
                    omittedVectorHits.push(hit);
                }
            }
            keptVectorHits = kept;
            finalVector = renderRecallPlan(kept);
            actualVectorCount = kept.length;
            omittedVectorCount = omittedVectorHits.length;
            vectorTrimmed = omittedVectorCount > 0;
        } else {
            const { header, items } = splitWholeVectorBlocks(finalVector);
            const kept = [];
            let dropped = 0;
            for (const block of items) {
                const candidate = header + [...kept, block].join('\n\n');
                if (measureBuiltRendered(summarySection, storySection, candidate) <= budget) {
                    kept.push(block);
                } else {
                    dropped += 1;
                }
            }
            finalVector = kept.length ? header + kept.join('\n\n') : '';
            actualVectorCount = kept.length;
            omittedVectorCount = dropped;
            vectorTrimmed = dropped > 0 || !finalVector;
        }
    }

    const sources = {
        summary: summarySection,
        memory: storySection,
        facts: factsStr,
        time: timeStr,
        vector: finalVector,
    };
    const memory = [sources.summary, sources.memory, sources.time, sources.vector].filter(Boolean).join('\n\n').trim();
    const rawChars = [sources.summary, sources.memory, sources.time, sources.vector, sources.facts]
        .reduce((sum, part) => sum + String(part || '').length, 0);
    const renderedMemoryChars = layout.measure(memory.length);
    const renderedChars = totalRenderedFromMemoryLen(memory.length);
    const exceeded = Boolean(enabled && renderedChars > budget);
    const exceededBy = exceeded ? renderedChars - budget : 0;

    const keptEpicBlocks = (epicBlocks || []).slice(epicStart);
    const keptStageBlocks = (stageBlocks || []).slice(stageStart);
    const keptStoryBlocks = (storyBlocks || []).slice(storyStart);
    const omittedEpicBlocks = (epicBlocks || []).slice(0, epicStart);
    const omittedStageBlocks = (stageBlocks || []).slice(0, stageStart);
    const omittedStoryBlocks = (storyBlocks || []).slice(0, storyStart);

    const keptEpicHashes = new Set(keptEpicBlocks.map(item => item?.hash).filter(Boolean));
    const keptStageHashes = new Set(keptStageBlocks.map(item => item?.hash).filter(Boolean));
    const keptStoryHashes = new Set(keptStoryBlocks.map(item => item?.hash).filter(Boolean));
    const keptSummaryHashes = new Set([...keptEpicHashes, ...keptStageHashes, ...keptStoryHashes]);
    const omittedHashes = new Set([
        ...omittedEpicBlocks.map(item => item?.hash),
        ...omittedStageBlocks.map(item => item?.hash),
        ...omittedStoryBlocks.map(item => item?.hash),
    ].filter(Boolean));

    const trimmed = storyStart > 0 || stageStart > 0 || epicStart > 0 || vectorTrimmed;

    return {
        memory,
        sources,
        budget: {
            limit: budget,
            usedChars: renderedChars,
            rawChars,
            renderedChars,
            renderedMemoryChars,
            templateMultiplier: layout.multiplier,
            exceeded,
            exceededBy,
            trimmed,
            omittedStories: storyStart,
            omittedStages: stageStart,
            omittedEpics: epicStart,
            vectorTrimmed,
            actualVectorCount,
            omittedVectorCount,
        },
        plan: {
            enabled: Boolean(enabled),
            keptEpicBlocks,
            keptStageBlocks,
            keptStoryBlocks,
            omittedEpicBlocks,
            omittedStageBlocks,
            omittedStoryBlocks,
            keptEpicHashes,
            keptStageHashes,
            keptStoryHashes,
            keptSummaryHashes,
            omittedHashes,
            keptVectorHits,
            omittedVectorHits,
            actualVectorCount,
            omittedVectorCount,
        },
    };
}

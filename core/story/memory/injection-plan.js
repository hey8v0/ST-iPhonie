import { renderRecallPlan } from '../vector/recall-plan.js';

const VECTOR_HEADING = '## 向量召回记忆\n';
const normalizeHitText = text => String(text || '').normalize('NFKC').replace(/\s+/g, ' ').trim();

function hitEvidenceRank(hit) {
    if (hit?.weakHintOnly) return 2;
    if (hit?.graphRelation === true || hit?.lexicalEvidence === true || hit?.vectorEvidence === true) return 0;
    return 1;
}

function hitPrimaryScore(hit) {
    const value = Number(hit?.rerankScore ?? hit?.score ?? hit?.hybridScore ?? 0);
    return Number.isFinite(value) ? value : 0;
}

function hitSimilarityScore(hit) {
    const value = Number(hit?.embeddingScore ?? hit?.similarity ?? 0);
    return Number.isFinite(value) ? value : 0;
}

function compareVectorHitPriority(a, b) {
    return hitEvidenceRank(a.hit) - hitEvidenceRank(b.hit)
        || hitPrimaryScore(b.hit) - hitPrimaryScore(a.hit)
        || hitSimilarityScore(b.hit) - hitSimilarityScore(a.hit)
        || Number(b.hit?.messageId || 0) - Number(a.hit?.messageId || 0)
        || a.idx - b.idx;
}

function compareVectorHitChronological(a, b) {
    const aId = Number(a.hit?.messageId);
    const bId = Number(b.hit?.messageId);
    if (Number.isFinite(aId) && Number.isFinite(bId) && aId !== bId) return aId - bId;
    return a.idx - b.idx;
}

function hitSourceIdentity(hit) {
    if (hit?.sourceGroup) return String(hit.sourceGroup);
    if (hit?.isFactMilestone) return `milestone:${hit.id || ''}`;
    if (hit?.isSavedSummary || hit?.memoryHash) return `memory:${hit.memoryHash || hit.id || ''}`;
    if (hit?.messageId !== undefined && hit?.messageId !== null && Number.isFinite(Number(hit.messageId))) {
        return `floor:${Number(hit.messageId)}`;
    }
    return hit?.id ? `id:${hit.id}` : '';
}

function resolveEffectiveSummaryCap(hit, explicitCap) {
    if (explicitCap !== null && explicitCap !== undefined) {
        const parsed = Number(explicitCap);
        if (Number.isFinite(parsed) && parsed >= 0) return Math.floor(parsed);
    }
    if (hit?.maxSummaryRecall !== undefined && hit?.maxSummaryRecall !== null) {
        const parsed = Number(hit.maxSummaryRecall);
        if (Number.isFinite(parsed) && parsed >= 0) return Math.floor(parsed);
    }
    return Infinity;
}

function makeSummaryFallbackHit(hit, explicitCap = null) {
    if (!hit || hit.recallTier !== 'full') return null;
    if (hit.summaryFallbackAllowed === false) return null;
    if (resolveEffectiveSummaryCap(hit, explicitCap) <= 0) return null;
    const summaryText = String(hit.summaryText || '').trim();
    if (!summaryText) return null;
    if (normalizeHitText(summaryText) === normalizeHitText(hit.text)) return null;
    const fallbackTitle = String(
        hit.summaryTitle
        || (hit.role === 'user' ? `用户摘要 #${hit.messageId}` : hit.isHidden ? `隐藏摘要 #${hit.messageId}` : `助手摘要 #${hit.messageId}`),
    );
    const prevReason = String(hit.decisionReason || '').trim();
    const fallbackReason = prevReason
        ? `${prevReason}；总预算放不下正文，回退到同楼摘要`
        : '总预算放不下正文，回退到同楼摘要';
    return {
        ...hit,
        kind: 'summary',
        recallTier: 'summary',
        title: fallbackTitle,
        text: summaryText,
        preview: summaryText.slice(0, 220),
        truncated: false,
        budgetFallbackFromFull: true,
        decisionReason: fallbackReason,
    };
}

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

function buildJoinedSuffixLengths(lengths) {
    const n = lengths.length;
    const suffix = new Array(n + 1);
    suffix[n] = 0;
    for (let i = n - 1; i >= 0; i--) {
        suffix[i] = lengths[i] + (i === n - 1 ? 0 : 2 + suffix[i + 1]);
    }
    return suffix;
}

function summarySectionLengthsFromTotals({
    keptEpicLen, epicCount, epicOmitted,
    keptStageLen, stageCount, stageOmitted, stageIndexLen,
    keptStoryLen, storyCount, storyOmitted,
    omitEmptyNotes = false,
}) {
    const epicNoteLen = epicOmitted > 0 && (!omitEmptyNotes || epicCount > 0)
        ? (`（更早 ${epicOmitted} 段多次总结因总预算限制已省略）`).length : 0;
    const stageNoteLen = stageOmitted > 0 && (!omitEmptyNotes || stageCount > 0)
        ? (`（更早 ${stageOmitted} 段阶段总结因总预算限制已省略）`).length : 0;
    const storyNoteLen = storyOmitted > 0 && (!omitEmptyNotes || storyCount > 0)
        ? (`（更早 ${storyOmitted} 条普通摘要因总预算限制已省略）`).length : 0;

    let epicPartLen = 0;
    if (keptEpicLen > 0 && epicNoteLen > 0) epicPartLen = epicNoteLen + 2 + keptEpicLen;
    else if (keptEpicLen > 0) epicPartLen = keptEpicLen;
    else if (epicNoteLen > 0) epicPartLen = epicNoteLen;

    const stageParts = [];
    if (stageIndexLen > 0) stageParts.push(stageIndexLen);
    if (stageNoteLen > 0) stageParts.push(stageNoteLen);
    if (keptStageLen > 0) stageParts.push(keptStageLen);
    const stagePartLen = stageParts.length
        ? '## 阶段总结\n'.length + stageParts.reduce((s, n) => s + n, 0) + (stageParts.length - 1) * 2
        : 0;

    let summaryLen = 0;
    if (epicPartLen > 0 && stagePartLen > 0) summaryLen = epicPartLen + 2 + stagePartLen;
    else summaryLen = epicPartLen + stagePartLen;

    const storyParts = [];
    if (storyNoteLen > 0) storyParts.push(storyNoteLen);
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
    maxSummaryRecall = null,
    shrinkFacts = null,
    formatEpic = item => String(item?.content || ''),
} = {}) {
    const rawBudget = Number(memoryBudget);
    const unlimited = memoryBudget === 0 || (Number.isFinite(rawBudget) && rawBudget === 0);
    const budget = unlimited ? Infinity : (Number.isFinite(rawBudget) && rawBudget > 0 ? rawBudget : 60000);
    const layout = measureTemplateLayout(template, fallbackTemplate);
    const epicTexts = (epicBlocks || []).map(item => String(formatEpic(item) || ''));
    const stageTexts = (stageBlocks || []).map(item => String(item?.content || ''));
    const storyTexts = (storyBlocks || []).map(item => String(item?.content || ''));
    const epicLens = epicTexts.map(s => s.length);
    const stageLens = stageTexts.map(s => s.length);
    const storyLens = storyTexts.map(s => s.length);
    const epicSuffix = buildJoinedSuffixLengths(epicLens);
    const stageSuffix = buildJoinedSuffixLengths(stageLens);
    const storySuffix = buildJoinedSuffixLengths(storyLens);
    const stageIndexStr = String(stageIndex || '');
    const timeStr = String(timeText || '');
    let factsStr = String(factsText || '');
    let factsTrimmed = false;
    let finalVector = String(vectorText || '');

    // Importance-aware budget coordination for facts:
    // If facts alone exceeds the total budget, or bloats enough to crowd out strong current-question vector evidence,
    // ask the caller to step facts down along its priority ladder (related -> buffer -> short scene, never dropping user notes).
    if (enabled && !unlimited && typeof shrinkFacts === 'function' && factsStr.length > 0) {
        const strongReserveCap = Math.max(220, Math.floor(budget * 0.45));
        const singleHitHardCap = Math.max(strongReserveCap, Math.floor(budget * 0.60));
        let reservedStrongVecLen = 0;
        const preHits = Array.isArray(vectorHits) ? vectorHits : null;
        if (preHits && preHits.length) {
            const strongEntries = preHits
                .map((hit, idx) => ({ hit, idx }))
                .filter(entry => !entry.hit?.weakHintOnly)
                .sort(compareVectorHitPriority);
            const preExplicitCap = (maxSummaryRecall !== null && maxSummaryRecall !== undefined
                && Number.isFinite(Number(maxSummaryRecall)) && Number(maxSummaryRecall) >= 0)
                ? Math.floor(Number(maxSummaryRecall))
                : null;
            let preSummaryCap = preExplicitCap !== null ? preExplicitCap : Infinity;
            if (preExplicitCap === null) {
                for (const hit of preHits) {
                    const hitCap = resolveEffectiveSummaryCap(hit, null);
                    if (Number.isFinite(hitCap)) preSummaryCap = Math.min(preSummaryCap, hitCap);
                }
            }
            const picked = [];
            const pickedSources = new Set();
            let pickedSummaries = 0;
            for (const entry of strongEntries) {
                const hit = entry.hit;
                const srcId = hitSourceIdentity(hit);
                if (srcId && pickedSources.has(srcId)) continue;
                const cand = renderRecallPlan([...picked, hit]);
                const renderedCand = layout.measure(combinedMemoryLength(0, 0, timeStr.length, cand.length));
                const capForCand = picked.length === 0 ? singleHitHardCap : strongReserveCap;
                if (renderedCand <= capForCand) {
                    picked.push(hit);
                    if (srcId) pickedSources.add(srcId);
                    if (hit.recallTier === 'summary' && !hit.causalExpansion) pickedSummaries += 1;
                    reservedStrongVecLen = cand.length;
                    continue;
                }
                if (pickedSummaries < preSummaryCap) {
                    const fallback = makeSummaryFallbackHit(hit, preExplicitCap);
                    if (fallback) {
                        const fbCand = renderRecallPlan([...picked, fallback]);
                        const renderedFb = layout.measure(combinedMemoryLength(0, 0, timeStr.length, fbCand.length));
                        if (renderedFb <= capForCand) {
                            picked.push(fallback);
                            if (srcId) pickedSources.add(srcId);
                            pickedSummaries += 1;
                            reservedStrongVecLen = fbCand.length;
                        }
                    }
                }
            }
        } else if (finalVector) {
            const { header, items } = splitWholeVectorBlocks(finalVector);
            const picked = [];
            for (const block of items) {
                const cand = header + [...picked, block].join('\n\n');
                const renderedCand = layout.measure(combinedMemoryLength(0, 0, timeStr.length, cand.length));
                const capForCand = picked.length === 0 ? singleHitHardCap : strongReserveCap;
                if (renderedCand <= capForCand) {
                    picked.push(block);
                    reservedStrongVecLen = cand.length;
                }
            }
        }
        const reservedMemLen = combinedMemoryLength(0, 0, timeStr.length, reservedStrongVecLen);
        const reservedRendered = reservedMemLen > 0 ? layout.measure(reservedMemLen) + 2 : 0;
        let targetFactsChars = null;
        if (factsStr.length > budget) {
            let reserve = reservedRendered;
            if (reservedStrongVecLen === 0) {
                const summaryReserveCap = Math.floor(budget * 0.35);
                const newestCosts = [];
                if (epicLens.length) {
                    const omittedNote = epicLens.length > 1 ? (`（更早 ${epicLens.length - 1} 段多次总结因总预算限制已省略）`).length + 2 : 0;
                    newestCosts.push(omittedNote + epicLens[epicLens.length - 1]);
                }
                if (stageLens.length) {
                    const omittedNote = stageLens.length > 1 ? (`（更早 ${stageLens.length - 1} 段阶段总结因总预算限制已省略）`).length + 2 : 0;
                    const idxLen = stageIndexStr.length > 0 ? stageIndexStr.length + 2 : 0;
                    newestCosts.push('## 阶段总结\n'.length + idxLen + omittedNote + stageLens[stageLens.length - 1]);
                }
                if (storyLens.length) {
                    const omittedNote = storyLens.length > 1 ? (`（更早 ${storyLens.length - 1} 条普通摘要因总预算限制已省略）`).length + 2 : 0;
                    newestCosts.push('## 普通剧情摘要\n'.length + omittedNote + storyLens[storyLens.length - 1]);
                }
                for (const sumLen of newestCosts) {
                    const renderedSum = layout.measure(combinedMemoryLength(sumLen, 0, timeStr.length, 0)) + 2;
                    if (renderedSum <= summaryReserveCap && budget - renderedSum >= 240) {
                        reserve = Math.max(reserve, renderedSum);
                        break;
                    }
                }
            }
            targetFactsChars = Math.max(120, budget - reserve);
        } else if (reservedStrongVecLen > 0 && factsStr.length + reservedRendered > budget) {
            const minFactsFloor = Math.min(factsStr.length, Math.max(220, Math.floor(budget * 0.42)));
            const desired = Math.max(minFactsFloor, budget - reservedRendered);
            if (desired < factsStr.length) targetFactsChars = desired;
        }
        if (targetFactsChars !== null && targetFactsChars < factsStr.length) {
            const shrunk = String(shrinkFacts(targetFactsChars) || '');
            if (shrunk.length < factsStr.length) {
                factsStr = shrunk;
                factsTrimmed = true;
            }
        }
    }

    const totalRenderedFromMemoryLen = memLen => {
        const renderedMem = layout.measure(memLen);
        if (!factsStr) return renderedMem;
        return renderedMem > 0 ? renderedMem + 2 + factsStr.length : factsStr.length;
    };

    let epicStart = 0;
    let stageStart = 0;
    let storyStart = 0;

    const measureTotalsRendered = (e, st, sy, vecLen, { omitEmptyNotes = false } = {}) => {
        const { summaryLen, memoryLen } = summarySectionLengthsFromTotals({
            keptEpicLen: e.joinedLen, epicCount: e.count, epicOmitted: e.total - e.count,
            keptStageLen: st.joinedLen, stageCount: st.count, stageOmitted: st.total - st.count, stageIndexLen: stageIndexStr.length,
            keptStoryLen: sy.joinedLen, storyCount: sy.count, storyOmitted: sy.total - sy.count,
            omitEmptyNotes,
        });
        const memLen = combinedMemoryLength(summaryLen, memoryLen, timeStr.length, vecLen);
        return totalRenderedFromMemoryLen(memLen);
    };

    const measureCandidateRendered = (eStart, stStart, syStart, vecLen) => {
        const { summaryLen, memoryLen } = summarySectionLengthsFromTotals({
            keptEpicLen: epicSuffix[eStart] || 0, epicCount: epicLens.length - eStart, epicOmitted: eStart,
            keptStageLen: stageSuffix[stStart] || 0, stageCount: stageLens.length - stStart, stageOmitted: stStart, stageIndexLen: stageIndexStr.length,
            keptStoryLen: storySuffix[syStart] || 0, storyCount: storyLens.length - syStart, storyOmitted: syStart,
        });
        const memLen = combinedMemoryLength(summaryLen, memoryLen, timeStr.length, vecLen);
        return totalRenderedFromMemoryLen(memLen);
    };

    const currentRendered = () => measureCandidateRendered(epicStart, stageStart, storyStart, finalVector.length);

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

    const epicPick = { total: epicLens.length, start: epicStart, extra: [], joinedLen: epicSuffix[epicStart] || 0, count: epicLens.length - epicStart };
    const stagePick = { total: stageLens.length, start: stageStart, extra: [], joinedLen: stageSuffix[stageStart] || 0, count: stageLens.length - stageStart };
    const storyPick = { total: storyLens.length, start: storyStart, extra: [], joinedLen: storySuffix[storyStart] || 0, count: storyLens.length - storyStart };

    const materializeKeptIndices = pick => {
        const out = [];
        for (let j = pick.extra.length - 1; j >= 0; j -= 1) out.push(pick.extra[j]);
        for (let j = pick.start; j < pick.total; j += 1) out.push(j);
        return out;
    };

    const buildSummarySections = ({ omitEmptyNotes = false } = {}) => {
        const keptEpicIndices = materializeKeptIndices(epicPick);
        const keptStageIndices = materializeKeptIndices(stagePick);
        const keptStoryIndices = materializeKeptIndices(storyPick);
        const keptEpicTexts = keptEpicIndices.map(idx => epicTexts[idx]);
        const keptStageTexts = keptStageIndices.map(idx => stageTexts[idx]);
        const keptStoryTexts = keptStoryIndices.map(idx => storyTexts[idx]);
        const epicOmitted = epicPick.total - epicPick.count;
        const stageOmitted = stagePick.total - stagePick.count;
        const storyOmitted = storyPick.total - storyPick.count;
        const epicPrefix = epicPick.extra.length ? '另有' : '更早';
        const stagePrefix = stagePick.extra.length ? '另有' : '更早';
        const storyPrefix = storyPick.extra.length ? '另有' : '更早';
        const stageNote = stageOmitted > 0 && (!omitEmptyNotes || keptStageTexts.length > 0)
            ? `（${stagePrefix} ${stageOmitted} 段阶段总结因总预算限制已省略）` : '';
        const epicNote = epicOmitted > 0 && (!omitEmptyNotes || keptEpicTexts.length > 0)
            ? `（${epicPrefix} ${epicOmitted} 段多次总结因总预算限制已省略）` : '';
        const storyNote = storyOmitted > 0 && (!omitEmptyNotes || keptStoryTexts.length > 0)
            ? `（${storyPrefix} ${storyOmitted} 条普通摘要因总预算限制已省略）` : '';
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

    const trimEmptySummaryShells = () => {
        if (measureBuiltRendered(summarySection, storySection, finalVector) > budget) {
            if (storyPick.count === 0 && storySection) {
                storySection = '';
            }
            if (measureBuiltRendered(summarySection, storySection, finalVector) > budget
                && stagePick.count === 0 && epicPick.count === 0 && summarySection) {
                summarySection = '';
            }
            // Clear dangling omission notes if summary shells alone still exceed a tight budget.
            if (measureBuiltRendered(summarySection, storySection, finalVector) > budget) {
                const slim = buildSummarySections({ omitEmptyNotes: true });
                summarySection = slim.summary;
                storySection = slim.memory;
            }
        }
    };

    if (enabled) trimEmptySummaryShells();

    // Whole-entry vector trimming: never slice mid-sentence (which could truncate negation words).
    // When a full-text hit exceeds the total budget, allow falling back to its verified same-source summary
    // (respecting maxSummaryRecall, summaryFallbackAllowed, deduplication, and full template/header overhead).
    const allHits = Array.isArray(vectorHits) ? vectorHits : null;
    let keptVectorHits = allHits ? [...allHits] : null;
    let omittedVectorHits = [];
    let vectorTrimmed = false;
    let actualVectorCount = finalVector ? (allHits ? allHits.length : (splitWholeVectorBlocks(finalVector).items.length || 1)) : 0;
    let omittedVectorCount = 0;
    let fallbackVectorCount = 0;

    if (enabled && finalVector && measureBuiltRendered(summarySection, storySection, finalVector) > budget) {
        if (allHits && allHits.length) {
            const explicitSummaryCap = (maxSummaryRecall !== null && maxSummaryRecall !== undefined
                && Number.isFinite(Number(maxSummaryRecall)) && Number(maxSummaryRecall) >= 0)
                ? Math.floor(Number(maxSummaryRecall))
                : null;
            let roundSummaryCap = explicitSummaryCap !== null ? explicitSummaryCap : Infinity;
            if (explicitSummaryCap === null) {
                for (const hit of allHits) {
                    const hitCap = resolveEffectiveSummaryCap(hit, null);
                    if (Number.isFinite(hitCap)) {
                        roundSummaryCap = Math.min(roundSummaryCap, hitCap);
                    }
                }
            }
            // Select by evidence tier and relevance score (never first-come-first-served by floor order),
            // then emit kept hits in chronological order.
            const prioritized = allHits
                .map((hit, idx) => ({ hit, idx }))
                .sort(compareVectorHitPriority);
            const keptEntries = [];
            const omittedSet = new Set();
            const keptSources = new Set();
            const keptTexts = new Set();
            let keptRegularSummaries = 0;
            for (const entry of prioritized) {
                const hit = entry.hit;
                const srcId = hitSourceIdentity(hit);
                if (srcId && keptSources.has(srcId)) {
                    omittedSet.add(entry.idx);
                    continue;
                }
                const isExistingRegularSummary = hit?.recallTier === 'summary' && !hit?.causalExpansion;
                if (isExistingRegularSummary && fallbackVectorCount > 0 && keptRegularSummaries >= roundSummaryCap) {
                    omittedSet.add(entry.idx);
                    continue;
                }
                const normFull = normalizeHitText(hit?.text);
                let placed = false;
                if (!normFull || !keptTexts.has(normFull)) {
                    const trial = [...keptEntries, entry].sort(compareVectorHitChronological).map(e => e.hit);
                    const candidate = renderRecallPlan(trial);
                    if (measureBuiltRendered(summarySection, storySection, candidate) <= budget) {
                        keptEntries.push(entry);
                        if (srcId) keptSources.add(srcId);
                        if (normFull) keptTexts.add(normFull);
                        if (isExistingRegularSummary) keptRegularSummaries += 1;
                        placed = true;
                    }
                }
                if (!placed && hit?.recallTier === 'full' && keptRegularSummaries < roundSummaryCap) {
                    const fallbackHit = makeSummaryFallbackHit(hit, explicitSummaryCap);
                    const normFb = fallbackHit ? normalizeHitText(fallbackHit.text) : '';
                    if (fallbackHit && (!normFb || !keptTexts.has(normFb))) {
                        const fbEntry = { idx: entry.idx, hit: fallbackHit };
                        const trial = [...keptEntries, fbEntry].sort(compareVectorHitChronological).map(e => e.hit);
                        const candidate = renderRecallPlan(trial);
                        if (measureBuiltRendered(summarySection, storySection, candidate) <= budget) {
                            keptEntries.push(fbEntry);
                            if (srcId) keptSources.add(srcId);
                            if (normFb) keptTexts.add(normFb);
                            keptRegularSummaries += 1;
                            fallbackVectorCount += 1;
                            placed = true;
                        }
                    }
                }
                if (!placed) {
                    omittedSet.add(entry.idx);
                }
            }
            const kept = keptEntries.sort(compareVectorHitChronological).map(e => e.hit);
            omittedVectorHits = allHits.filter((_, idx) => omittedSet.has(idx));
            keptVectorHits = kept;
            finalVector = renderRecallPlan(kept);
            actualVectorCount = kept.length;
            omittedVectorCount = omittedVectorHits.length;
            vectorTrimmed = omittedVectorCount > 0 || fallbackVectorCount > 0;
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

    // Backfill complete summaries newest-to-oldest when dropping oversized whole vector hits freed up budget
    // or when an oversized newer chapter left a tier empty — skip oversized single chapters and continue
    // backward so smaller older complete chapters still fit, then emit kept blocks in chronological order.
    if (enabled && (epicPick.start > 0 || stagePick.start > 0 || storyPick.start > 0)) {
        let backfilled = false;
        const backfillTier = (pick, lens, makeMeasureArgs) => {
            if (pick.start <= 0) return;
            const shouldScan = vectorTrimmed || pick.count === 0 || lens[pick.start - 1] > budget;
            if (!shouldScan) return;
            for (let idx = pick.start - 1; idx >= 0; idx -= 1) {
                const len = lens[idx];
                if (len > budget) continue;
                const nextJoined = pick.count > 0 ? pick.joinedLen + 2 + len : len;
                const nextCount = pick.count + 1;
                const candidatePick = { total: pick.total, joinedLen: nextJoined, count: nextCount };
                const [eArg, stArg, syArg] = makeMeasureArgs(candidatePick);
                if (measureTotalsRendered(eArg, stArg, syArg, finalVector.length, { omitEmptyNotes: true }) <= budget) {
                    if (idx === pick.start - 1 && pick.extra.length === 0) {
                        pick.start = idx;
                    } else {
                        pick.extra.push(idx);
                    }
                    pick.joinedLen = nextJoined;
                    pick.count = nextCount;
                    backfilled = true;
                }
            }
        };
        backfillTier(epicPick, epicLens, cand => [cand, stagePick, storyPick]);
        backfillTier(stagePick, stageLens, cand => [epicPick, cand, storyPick]);
        backfillTier(storyPick, storyLens, cand => [epicPick, stagePick, cand]);
        if (backfilled) {
            const rebuilt = buildSummarySections({ omitEmptyNotes: false });
            summarySection = rebuilt.summary;
            storySection = rebuilt.memory;
            trimEmptySummaryShells();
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
    const exceeded = Boolean(enabled && !unlimited && renderedChars > budget);
    const exceededBy = exceeded ? renderedChars - budget : 0;

    const keptEpicIdx = materializeKeptIndices(epicPick);
    const keptStageIdx = materializeKeptIndices(stagePick);
    const keptStoryIdx = materializeKeptIndices(storyPick);
    const keptEpicSet = new Set(keptEpicIdx);
    const keptStageSet = new Set(keptStageIdx);
    const keptStorySet = new Set(keptStoryIdx);
    const keptEpicBlocks = keptEpicIdx.map(idx => epicBlocks[idx]);
    const keptStageBlocks = keptStageIdx.map(idx => stageBlocks[idx]);
    const keptStoryBlocks = keptStoryIdx.map(idx => storyBlocks[idx]);
    const omittedEpicBlocks = (epicBlocks || []).filter((_, idx) => !keptEpicSet.has(idx));
    const omittedStageBlocks = (stageBlocks || []).filter((_, idx) => !keptStageSet.has(idx));
    const omittedStoryBlocks = (storyBlocks || []).filter((_, idx) => !keptStorySet.has(idx));

    const keptEpicHashes = new Set(keptEpicBlocks.map(item => item?.hash).filter(Boolean));
    const keptStageHashes = new Set(keptStageBlocks.map(item => item?.hash).filter(Boolean));
    const keptStoryHashes = new Set(keptStoryBlocks.map(item => item?.hash).filter(Boolean));
    const keptSummaryHashes = new Set([...keptEpicHashes, ...keptStageHashes, ...keptStoryHashes]);
    const omittedHashes = new Set([
        ...omittedEpicBlocks.map(item => item?.hash),
        ...omittedStageBlocks.map(item => item?.hash),
        ...omittedStoryBlocks.map(item => item?.hash),
    ].filter(Boolean));

    const omittedStories = omittedStoryBlocks.length;
    const omittedStages = omittedStageBlocks.length;
    const omittedEpics = omittedEpicBlocks.length;
    const trimmed = omittedStories > 0 || omittedStages > 0 || omittedEpics > 0 || vectorTrimmed || factsTrimmed;

    return {
        memory,
        sources,
        budget: {
            limit: unlimited ? 0 : budget,
            usedChars: renderedChars,
            rawChars,
            renderedChars,
            renderedMemoryChars,
            templateMultiplier: layout.multiplier,
            exceeded,
            exceededBy,
            trimmed,
            factsTrimmed,
            omittedStories,
            omittedStages,
            omittedEpics,
            vectorTrimmed,
            actualVectorCount,
            omittedVectorCount,
            fallbackVectorCount,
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
            fallbackVectorCount,
        },
    };
}

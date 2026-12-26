import { renderRecallPlan } from '../vector/recall-plan.js';
import {
    HISTORY_RAW_INTRO,
    MEMORY_ITEM_CATEGORIES,
    XML_HISTORY_RAW_CLOSE,
    XML_HISTORY_RAW_OPEN,
    XML_OPEN_MATTERS_CLOSE,
    XML_OPEN_MATTERS_OPEN,
    XML_RELATED_EXP_CLOSE,
    XML_RELATED_EXP_OPEN,
    buildStructuredMemoryItems,
    clipStructuredEntryAtomically,
    composeStructuredLongMemory,
    renderSingleRecallHit,
} from '../delivery/memory-expression.js';
import { buildSummaryDeliveryTrace, coordinateHybridRecallHits } from '../veins/recall-coordinator.js';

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

function hitSourceKeys(hit) {
    // Derived compact state chains are cross-floor non-verbatim summaries: key by their own chain identity
    // so they NEVER collide with and evict verbatim primary floors sharing a provenance floor!
    if (hit?.isDerivedStateChain) {
        return [String(hit.sourceGroup || `state-chain:${hit.id || ''}`)];
    }
    if (hit?.isEventProjection && hit?.eventId) {
        return [`event:${hit.summaryKey || ''}:${hit.eventId}`];
    }
    const keys = [];
    if (Array.isArray(hit?.sourceFloors) && hit.sourceFloors.length) {
        for (const fl of hit.sourceFloors) {
            const n = Number(fl);
            if (Number.isInteger(n)) keys.push(`floor:${n}`);
        }
        if (hit?.sourceGroup) keys.push(String(hit.sourceGroup));
        return keys;
    }
    if (hit?.isFactMilestone) return [`milestone:${hit.id || ''}`];
    if (hit?.isSavedSummary || hit?.memoryHash) return [`memory:${hit.memoryHash || hit.id || ''}`];
    if (hit?.sourceGroup) return [String(hit.sourceGroup)];
    if (hit?.messageId !== undefined && hit?.messageId !== null && Number.isFinite(Number(hit.messageId))) {
        return [`floor:${Number(hit.messageId)}`];
    }
    return hit?.id ? [`id:${hit.id}`] : [];
}

function hasSourceOverlap(hit, pickedSources) {
    const keys = hitSourceKeys(hit);
    if (keys.some(k => pickedSources.has(k))) return true;
    // A local single-floor / story summary whose EVERY floor is already injected verbatim is redundant.
    if (hit?.isSavedSummary && hit.summaryType === 'story' && !hit.externalImport && !hit.carriedOver) {
        let sIds = Array.isArray(hit.sourceMessageIds)
            ? hit.sourceMessageIds.map(Number).filter(Number.isInteger)
            : [];
        if (!sIds.length && hit.sourceStart !== null && hit.sourceStart !== undefined && hit.sourceEnd !== null && hit.sourceEnd !== undefined) {
            const st = Number(hit.sourceStart), en = Number(hit.sourceEnd);
            if (Number.isInteger(st) && Number.isInteger(en) && st >= 0 && en >= st && en - st <= 6) {
                sIds = Array.from({ length: en - st + 1 }, (_, i) => st + i);
            }
        }
        if (sIds.length && sIds.every(fl => pickedSources.has(`floor:${fl}`))) return true;
    }
    return false;
}

function markSourceKeys(hit, pickedSources) {
    for (const k of hitSourceKeys(hit)) pickedSources.add(k);
}

function makeSceneDegradedHits(hit, { reasonSuffix = '总预算适配', keepRemainingVariants = false } = {}) {
    if (!hit?.isSceneReadback || !Array.isArray(hit.sceneFallbackVariants) || !hit.sceneFallbackVariants.length) {
        return [];
    }
    return hit.sceneFallbackVariants.map((variant, vi) => ({
        ...hit,
        ...variant,
        kind: 'message',
        recallTier: 'full',
        truncated: false,
        sceneFallbackVariants: keepRemainingVariants ? hit.sceneFallbackVariants.slice(vi + 1) : [],
        decisionReason: `${variant.decisionReason || '场景回读降级'}（${reasonSuffix}）`,
    }));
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
    const anchorId = hit.isSceneReadback && Number.isInteger(hit.anchorFloor)
        ? hit.anchorFloor
        : hit.messageId;
    const fallbackTitle = String(
        hit.summaryTitle
        || (hit.role === 'user' ? `用户摘要 #${anchorId}` : hit.isHidden ? `隐藏摘要 #${anchorId}` : `助手摘要 #${anchorId}`),
    );
    const prevReason = String(hit.decisionReason || '').trim();
    const fallbackReason = prevReason
        ? `${prevReason}；总预算放不下正文，回退到同楼摘要`
        : '总预算放不下正文，回退到同楼摘要';
    const {
        isSceneReadback: _dropScene,
        sceneComplete: _dropComplete,
        degradedFromFullScene: _dropDegraded,
        sourceFloors: _dropFloors,
        sceneFallbackVariants: _dropVariants,
        sceneReadback: _dropMeta,
        floorFingerprints: _dropFps,
        ...rest
    } = hit;
    return {
        ...rest,
        ...(Number.isInteger(anchorId) ? { messageId: anchorId, sourceGroup: `floor:${anchorId}`, sourceMessageIds: [anchorId] } : {}),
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
    let body = hasHeading ? raw.replace(/^## 向量召回记忆\n?/, '') : raw;
    body = body
        .replace(/<\/?(?:相关经历|历史原文|未决事项)>/g, '')
        .replace(/^### (?:此前发生的事件|经历之间的联系)\s*$/gm, '')
        .replace(HISTORY_RAW_INTRO, '')
        .trim();
    // Split ONLY on `- 来源：` boundaries OUTSIDE `<history_excerpt>...</history_excerpt>` blocks!
    const lines = body.split('\n');
    const items = [];
    let current = [];
    let excerptDepth = 0;
    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        const trimmed = line.trim();
        if (excerptDepth === 0 && current.length > 0 && /^- 来源：/.test(line) && lines[i - 1]?.trim() === '') {
            const block = current.join('\n').trim();
            if (block) items.push(block);
            current = [line];
        } else {
            current.push(line);
        }
        if (trimmed === '<history_excerpt>') excerptDepth += 1;
        else if (trimmed === '</history_excerpt>' && excerptDepth > 0) excerptDepth -= 1;
    }
    const lastBlock = current.join('\n').trim();
    if (lastBlock) items.push(lastBlock);
    return { header: hasHeading ? VECTOR_HEADING : '', items };
}

function extractCustomTemplateBoundaryMarkers(template = '', fallbackTemplate = '') {
    const active = String(template || fallbackTemplate || '');
    if (!active || active === '{{memory}}') return [];
    const lines = active.replaceAll('{{memory}}', '\n').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const markers = [];
    for (const ln of lines) {
        if (/^(?:<\/?[\p{L}a-zA-Z][\p{L}a-zA-Z0-9_-]{0,32}>|\[\/?[^\]\n]{2,32}\]|【[^】\n]{2,32}】)$/u.test(ln)) {
            markers.push(ln);
        }
    }
    return markers;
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
    expressionMode = 'structured',
    wantsVerbatimQuote = false,
    ambiguityStatus = '',
    verbatimNotice = '',
    premiseCorrectionNotice = '',
    allowAtomicClip = false,
} = {}) {
    const customTemplateMarkers = extractCustomTemplateBoundaryMarkers(template, fallbackTemplate);
    const renderOpts = {
        expressionMode,
        wantsVerbatimQuote: Boolean(wantsVerbatimQuote),
        ambiguityStatus: String(ambiguityStatus || ''),
        verbatimNotice: String(verbatimNotice || ''),
        premiseCorrectionNotice: String(premiseCorrectionNotice || ''),
        customTemplateMarkers,
    };
    const renderHits = list => renderRecallPlan(list, renderOpts);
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
                if (hasSourceOverlap(hit, pickedSources)) continue;
                const cand = renderHits([...picked, hit]);
                const renderedCand = layout.measure(combinedMemoryLength(0, 0, timeStr.length, cand.length));
                const capForCand = picked.length === 0 ? singleHitHardCap : strongReserveCap;
                if (renderedCand <= capForCand) {
                    picked.push(hit);
                    markSourceKeys(hit, pickedSources);
                    if (hit.recallTier === 'summary' && !hit.causalExpansion) pickedSummaries += 1;
                    reservedStrongVecLen = cand.length;
                    continue;
                }
                let placedSceneFallback = false;
                for (const sceneFb of makeSceneDegradedHits(hit)) {
                    if (hasSourceOverlap(sceneFb, pickedSources)) continue;
                    const fbCand = renderHits([...picked, sceneFb]);
                    const renderedFb = layout.measure(combinedMemoryLength(0, 0, timeStr.length, fbCand.length));
                    if (renderedFb <= capForCand) {
                        picked.push(sceneFb);
                        markSourceKeys(sceneFb, pickedSources);
                        reservedStrongVecLen = fbCand.length;
                        placedSceneFallback = true;
                        break;
                    }
                }
                if (placedSceneFallback) continue;
                if (pickedSummaries < preSummaryCap) {
                    const fallback = makeSummaryFallbackHit(hit, preExplicitCap);
                    if (fallback && !hasSourceOverlap(fallback, pickedSources)) {
                        const fbCand = renderHits([...picked, fallback]);
                        const renderedFb = layout.measure(combinedMemoryLength(0, 0, timeStr.length, fbCand.length));
                        if (renderedFb <= capForCand) {
                            picked.push(fallback);
                            markSourceKeys(fallback, pickedSources);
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

    const structuredXmlExtra = (sumLen, memLen, tLen) => {
        if (expressionMode === 'legacy') return 0;
        let extra = 0;
        if (tLen > 0) extra += 15; // `<当前场景>\n` + `\n</当前场景>`
        if (sumLen > 0 || memLen > 0) extra += 27; // `<相关经历>\n### 此前发生的事件\n` + `\n</相关经历>`
        return extra;
    };

    const measureTotalsRendered = (e, st, sy, vecLen, { omitEmptyNotes = false } = {}) => {
        const { summaryLen, memoryLen } = summarySectionLengthsFromTotals({
            keptEpicLen: e.joinedLen, epicCount: e.count, epicOmitted: e.total - e.count,
            keptStageLen: st.joinedLen, stageCount: st.count, stageOmitted: st.total - st.count, stageIndexLen: stageIndexStr.length,
            keptStoryLen: sy.joinedLen, storyCount: sy.count, storyOmitted: sy.total - sy.count,
            omitEmptyNotes,
        });
        const memLen = combinedMemoryLength(summaryLen, memoryLen, timeStr.length, vecLen) + structuredXmlExtra(summaryLen, memoryLen, timeStr.length);
        return totalRenderedFromMemoryLen(memLen);
    };

    const measureCandidateRendered = (eStart, stStart, syStart, vecLen) => {
        const { summaryLen, memoryLen } = summarySectionLengthsFromTotals({
            keptEpicLen: epicSuffix[eStart] || 0, epicCount: epicLens.length - eStart, epicOmitted: eStart,
            keptStageLen: stageSuffix[stStart] || 0, stageCount: stageLens.length - stStart, stageOmitted: stStart, stageIndexLen: stageIndexStr.length,
            keptStoryLen: storySuffix[syStart] || 0, storyCount: storyLens.length - syStart, storyOmitted: syStart,
        });
        const memLen = combinedMemoryLength(summaryLen, memoryLen, timeStr.length, vecLen) + structuredXmlExtra(summaryLen, memoryLen, timeStr.length);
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
    const composeMemoryBody = (sumStr, storyStr, vecStr, hitsForVec = null) => {
        if (expressionMode === 'legacy') {
            return [sumStr, storyStr, timeStr, vecStr].filter(Boolean).join('\n\n').trim();
        }
        return composeStructuredLongMemory({
            summarySection: sumStr,
            storySection: storyStr,
            timeText: timeStr,
            hits: hitsForVec,
            rawVectorText: hitsForVec ? '' : vecStr,
            options: renderOpts,
        });
    };
    const measureBuiltRendered = (sumStr, storyStr, vecStr, hitsForVec = null) => {
        const composed = composeMemoryBody(sumStr, storyStr, vecStr, hitsForVec);
        return totalRenderedFromMemoryLen(composed.length);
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

    // Phase 4A: Final-stage deduplication & hybrid coordination before vector trimming:
    // 1. Any recalled saved summary whose `memoryHash` is ALREADY direct-injected in this round is dropped immediately
    //    so indexing budget-at-risk summaries NEVER creates duplicate injection and frees vector budget for other hits.
    // 2. Coordinate overlapping hybrid materials (summary + milestone + prose) so pure duplicates collapse while
    //    independent quotes, promises, numbers, and past-vs-current contrasts are preserved.
    let allHits = Array.isArray(vectorHits) ? vectorHits : null;
    let omittedVectorHits = [];
    const omittedVectorEntries = [];
    const dedupedDirectHits = [];
    let hybridDedupedHits = [];

    if (enabled && allHits && allHits.length) {
        const directKeptSummaryHashes = new Set([
            ...materializeKeptIndices(epicPick).map(idx => epicBlocks[idx]?.hash),
            ...materializeKeptIndices(stagePick).map(idx => stageBlocks[idx]?.hash),
            ...materializeKeptIndices(storyPick).map(idx => storyBlocks[idx]?.hash),
        ].filter(Boolean));
        if (directKeptSummaryHashes.size) {
            const keptAfterDirect = [];
            for (const hit of allHits) {
                if (hit?.isSavedSummary && hit.memoryHash && !hit.isEventProjection && directKeptSummaryHashes.has(hit.memoryHash)) {
                    dedupedDirectHits.push({
                        hit,
                        status: 'deduped_direct',
                        reason: '同源摘要已在本轮直接注入，最终阶段去重避免重复',
                    });
                    continue;
                }
                keptAfterDirect.push(hit);
            }
            if (dedupedDirectHits.length) {
                allHits = keptAfterDirect;
                finalVector = renderHits(allHits);
            }
        }
        if (allHits.length > 1 || (allHits.length === 1 && (storyPick.count > 0 || stagePick.count > 0))) {
            const directSummaryTexts = [
                ...materializeKeptIndices(epicPick).map(idx => epicTexts[idx]),
                ...materializeKeptIndices(stagePick).map(idx => stageTexts[idx]),
                ...materializeKeptIndices(storyPick).map(idx => storyTexts[idx]),
            ];
            const coordinated = coordinateHybridRecallHits(allHits, {
                directSummaryTexts,
                factsText: factsStr,
            });
            if (coordinated.deduped.length) {
                hybridDedupedHits = coordinated.deduped;
                allHits = coordinated.hits;
                finalVector = renderHits(allHits);
            }
        }
    }

    const needsVectorBudgetTrim = Boolean(enabled && finalVector && measureBuiltRendered(summarySection, storySection, finalVector) > budget);
    if (!needsVectorBudgetTrim && allHits && allHits.length > 1 && allHits.some(h => h?.isSceneReadback || (Array.isArray(h?.sourceFloors) && h.sourceFloors.length > 1))) {
        const prioritizedAll = allHits.map((hit, idx) => ({ hit, idx })).sort(compareVectorHitPriority);
        const dedupKept = [];
        const dedupSources = new Set();
        const dedupOmitted = new Set();
        let dedupChanged = false;
        for (const entry of prioritizedAll) {
            if (hasSourceOverlap(entry.hit, dedupSources)) {
                let degradedPlaced = false;
                if (entry.hit?.isSceneReadback) {
                    for (const sceneFb of makeSceneDegradedHits(entry.hit, { reasonSuffix: '避免重复楼层', keepRemainingVariants: true })) {
                        if (!hasSourceOverlap(sceneFb, dedupSources)) {
                            dedupKept.push({ idx: entry.idx, hit: sceneFb });
                            markSourceKeys(sceneFb, dedupSources);
                            degradedPlaced = true;
                            dedupChanged = true;
                            break;
                        }
                    }
                }
                if (!degradedPlaced) {
                    dedupOmitted.add(entry.idx);
                    omittedVectorEntries.push({ hit: entry.hit, status: 'dropped_overlap', reason: '与更高优先级场景/楼层证据重叠' });
                    dedupChanged = true;
                }
                continue;
            }
            dedupKept.push(entry);
            markSourceKeys(entry.hit, dedupSources);
        }
        if (dedupChanged) {
            omittedVectorHits = allHits.filter((_, idx) => dedupOmitted.has(idx));
            allHits = dedupKept.sort(compareVectorHitChronological).map(e => e.hit);
            finalVector = renderHits(allHits);
        }
    }
    let keptVectorHits = allHits ? [...allHits] : null;
    let atomicClipActive = false;
    let vectorTrimmed = omittedVectorHits.length > 0;
    let actualVectorCount = finalVector ? (allHits ? allHits.length : (splitWholeVectorBlocks(finalVector).items.length || 1)) : 0;
    let omittedVectorCount = omittedVectorHits.length;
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
                const overlapsFull = hasSourceOverlap(hit, keptSources);
                if (overlapsFull && !hit?.isSceneReadback) {
                    omittedSet.add(entry.idx);
                    omittedVectorEntries.push({ hit, status: 'dropped_overlap', reason: '与已选证据来源重叠' });
                    continue;
                }
                const isExistingRegularSummary = hit?.recallTier === 'summary' && !hit?.causalExpansion;
                if (isExistingRegularSummary && fallbackVectorCount > 0 && keptRegularSummaries >= roundSummaryCap) {
                    omittedSet.add(entry.idx);
                    omittedVectorEntries.push({ hit, status: 'dropped_cap', reason: `超出摘要召回条数上限（${roundSummaryCap} 条）` });
                    continue;
                }
                const normFull = normalizeHitText(hit?.text);
                let placed = false;
                if (!overlapsFull && (!normFull || !keptTexts.has(normFull))) {
                    const trial = [...keptEntries, entry].sort(compareVectorHitChronological).map(e => e.hit);
                    const candidate = renderHits(trial);
                    if (measureBuiltRendered(summarySection, storySection, candidate) <= budget) {
                        keptEntries.push(entry);
                        markSourceKeys(hit, keptSources);
                        if (normFull) keptTexts.add(normFull);
                        if (isExistingRegularSummary) keptRegularSummaries += 1;
                        placed = true;
                    }
                }
                if (!placed && hit?.isSceneReadback) {
                    for (const sceneFb of makeSceneDegradedHits(hit)) {
                        if (hasSourceOverlap(sceneFb, keptSources)) continue;
                        const normSceneFb = normalizeHitText(sceneFb.text);
                        if (normSceneFb && keptTexts.has(normSceneFb)) continue;
                        const fbEntry = { idx: entry.idx, hit: sceneFb };
                        const trial = [...keptEntries, fbEntry].sort(compareVectorHitChronological).map(e => e.hit);
                        const candidate = renderHits(trial);
                        if (measureBuiltRendered(summarySection, storySection, candidate) <= budget) {
                            keptEntries.push(fbEntry);
                            markSourceKeys(sceneFb, keptSources);
                            if (normSceneFb) keptTexts.add(normSceneFb);
                            fallbackVectorCount += 1;
                            placed = true;
                            break;
                        }
                    }
                }
                if (!placed && hit?.recallTier === 'full' && keptRegularSummaries < roundSummaryCap) {
                    const fallbackHit = makeSummaryFallbackHit(hit, explicitSummaryCap);
                    const normFb = fallbackHit ? normalizeHitText(fallbackHit.text) : '';
                    if (fallbackHit && !hasSourceOverlap(fallbackHit, keptSources) && (!normFb || !keptTexts.has(normFb))) {
                        const fbEntry = { idx: entry.idx, hit: fallbackHit };
                        const trial = [...keptEntries, fbEntry].sort(compareVectorHitChronological).map(e => e.hit);
                        const candidate = renderHits(trial);
                        if (measureBuiltRendered(summarySection, storySection, candidate) <= budget) {
                            keptEntries.push(fbEntry);
                            markSourceKeys(fallbackHit, keptSources);
                            if (normFb) keptTexts.add(normFb);
                            keptRegularSummaries += 1;
                            fallbackVectorCount += 1;
                            placed = true;
                        }
                    }
                }
                if (!placed) {
                    omittedSet.add(entry.idx);
                    omittedVectorEntries.push({ hit, status: 'dropped_budget', reason: `超出总记忆字符预算（上限 ${budget} 字）` });
                }
            }
            const kept = keptEntries.sort(compareVectorHitChronological).map(e => e.hit);
            omittedVectorHits = [...omittedVectorHits, ...allHits.filter((_, idx) => omittedSet.has(idx))];
            keptVectorHits = kept;
            finalVector = renderHits(kept);
            let usedAtomicClip = false;
            // Tight-budget single-hit atomic fallback (opt-in via `allowAtomicClip: true` so default whole-entry
            // trimming & stage summary backfill contracts remain 100% preserved).
            if (allowAtomicClip && !kept.length && prioritized.length && expressionMode !== 'legacy') {
                const topEntry = prioritized[0];
                const renderedSingle = renderSingleRecallHit(topEntry.hit, renderOpts);
                const topItem = buildStructuredMemoryItems([topEntry.hit], renderOpts)[0];
                const wrapHead = topItem?.isVerbatim
                    ? `${XML_HISTORY_RAW_OPEN}\n${HISTORY_RAW_INTRO}\n\n`
                    : topItem?.category === MEMORY_ITEM_CATEGORIES.OPEN_MATTER
                        ? `${XML_OPEN_MATTERS_OPEN}\n`
                        : `${XML_RELATED_EXP_OPEN}\n### 此前发生的事件\n`;
                const wrapTail = topItem?.isVerbatim
                    ? `\n${XML_HISTORY_RAW_CLOSE}`
                    : topItem?.category === MEMORY_ITEM_CATEGORIES.OPEN_MATTER
                        ? `\n${XML_OPEN_MATTERS_CLOSE}`
                        : `\n${XML_RELATED_EXP_CLOSE}`;
                const baseOverhead = measureBuiltRendered(summarySection, storySection, wrapHead + wrapTail);
                const availForEntry = Math.floor((budget - baseOverhead) / Math.max(1, layout.multiplier));
                if (availForEntry >= 48) {
                    const atomicClipped = clipStructuredEntryAtomically(renderedSingle, availForEntry);
                    const wrappedClipped = atomicClipped ? `${wrapHead}${atomicClipped}${wrapTail}` : '';
                    if (wrappedClipped && measureBuiltRendered(summarySection, storySection, wrappedClipped) <= budget) {
                        const clippedHit = { ...topEntry.hit, truncated: true, decisionReason: '紧预算原子裁剪保留关键记忆' };
                        keptVectorHits = [clippedHit];
                        omittedVectorHits = omittedVectorHits.filter(h => h !== topEntry.hit);
                        finalVector = wrappedClipped;
                        fallbackVectorCount += 1;
                        usedAtomicClip = true;
                    }
                }
            }
            actualVectorCount = keptVectorHits.length;
            omittedVectorCount = omittedVectorHits.length;
            vectorTrimmed = omittedVectorCount > 0 || fallbackVectorCount > 0;
            if (usedAtomicClip) atomicClipActive = true;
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
    // Phase 4A: skip backfilling any summary hash ALREADY sent via vector recall so the same summary never duplicates!
    if (enabled && (epicPick.start > 0 || stagePick.start > 0 || storyPick.start > 0)) {
        const recalledSummaryHashes = new Set(
            (Array.isArray(keptVectorHits) ? keptVectorHits : [])
                .filter(hit => hit?.isSavedSummary && hit.memoryHash && !hit.isEventProjection)
                .map(hit => hit.memoryHash),
        );
        let backfilled = false;
        const backfillTier = (pick, lens, blocks, makeMeasureArgs) => {
            if (pick.start <= 0) return;
            const shouldScan = vectorTrimmed || dedupedDirectHits.length > 0 || pick.count === 0 || lens[pick.start - 1] > budget;
            if (!shouldScan) return;
            for (let idx = pick.start - 1; idx >= 0; idx -= 1) {
                const hash = blocks?.[idx]?.hash;
                if (hash && recalledSummaryHashes.has(hash)) continue;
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
        backfillTier(epicPick, epicLens, epicBlocks, cand => [cand, stagePick, storyPick]);
        backfillTier(stagePick, stageLens, stageBlocks, cand => [epicPick, cand, storyPick]);
        backfillTier(storyPick, storyLens, storyBlocks, cand => [epicPick, stagePick, cand]);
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
    const memory = composeMemoryBody(
        sources.summary,
        sources.memory,
        sources.vector,
        (!atomicClipActive && Array.isArray(keptVectorHits) && keptVectorHits.length) ? keptVectorHits : null,
    );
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

    const deliveryTrace = buildSummaryDeliveryTrace({
        epicBlocks,
        stageBlocks,
        storyBlocks,
        keptEpicHashes,
        keptStageHashes,
        keptStoryHashes,
        keptVectorHits,
        omittedVectorHits: omittedVectorEntries.length ? omittedVectorEntries : omittedVectorHits,
        dedupedDirectHits,
        hybridDedupedHits,
    });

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
            dedupedDirectCount: dedupedDirectHits.length,
            dedupedHybridCount: hybridDedupedHits.length,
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
            dedupedDirectHits,
            hybridDedupedHits,
            deliveryTrace,
            actualVectorCount,
            omittedVectorCount,
            fallbackVectorCount,
        },
    };
}

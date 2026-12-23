/**
 * Phase 4A + 4E hybrid memory recall coordinator.
 *
 * Coordinates saved summaries, fact milestones, derived state chains, and verbatim floor prose:
 * - Deduplicates redundant repeats that express the exact same fact/event on overlapping floors.
 * - Preserves complementary independent details (direct quotes, promises/agreements, distinct numbers,
 *   and past-state vs current-state distinctions such as "lent out" vs "returned").
 * - Never lets summaries overwrite user-locked current facts or erase historical transitions.
 * - Builds structured per-summary / per-hit delivery traces distinguishing direct, candidate, selected,
 *   sent, deduped_direct, and dropped reasons.
 *
 * Pure module: no DOM, no host, no persistence, zero regex lookbehinds (iOS < 16.4 safe).
 */

const QUOTE_SEGMENT_RE = /[「『“"]([^「『“”"」』]{3,48})[」』”"]/g;
const PROMISE_OR_UNIQUE_CUE_RE = /(?:约定|答应|发誓|承诺|保证|暗号|密码|口令|钥匙|发卡|玉佩|借给|归还|还给|交还|转交|遗言|嘱托|警告|条件|赌约|契约)/;
const PAST_TRANSFER_CUE_RE = /(?:借给|交给|托付|送给|寄存在|留给|当年|当时|曾[经将把]|起初|最初|原先)/;
const CURRENT_STATE_CUE_RE = /(?:归还|还给|拿回|收回|目前|如今|现在|此刻|最新|现由|仍在|已回到|已经还)/;
const NEGATION_OR_CONTRAST_RE = /(?:没有|并未|并没|并非|不是|绝非|没刻|没送|没去|没说|没给|取消|放弃|作废|改刻|改为|只刻|不再|否认|拒绝|\b(?:not|never|didn't|cancelled|instead)\b)/i;
const PLAN_ONLY_CUE_RE = /(?:原计划|原本打算|打算|计划(?:刻|送|去|把|将)|准备(?:刻|送|去|把|将))/;
const ACTUAL_OUTCOME_CUE_RE = /(?:最后(?:实刻|实际|改刻|只刻|改为|取消)|实际(?:刻了|改刻|改为|做了)|改刻为|只刻了|已兑现|已取消|已作废)/;
const SPEAKER_ATTRIBUTION_RE = /(?:(?:^|[\n。！？!?；;，,\s])([\u4e00-\u9fa5A-Za-z]{2,8})(?:低声|轻声|冷声|平静|认真)?(?:说|说道|问|回答|嘱咐|提醒|叮嘱|表示|承认|否认)[：:，,「『“"]|(?:——|--)\s*\[?([\u4e00-\u9fa5A-Za-z]{2,8})\]?|(?:^|\n)([\u4e00-\u9fa5A-Za-z]{2,8})[：:])/g;
const NUMBER_TOKEN_RE = /\d{2,}|第[一二三四五六七八九十百千\d]+[层楼号天日次章]/g;

function normalizeCompareText(raw) {
    return String(raw || '')
        .normalize('NFKC')
        .toLowerCase()
        .replace(/【[^】]{0,40}】/g, ' ')
        .replace(/^(?:剧情摘要|阶段总结|多次总结|历史里程碑|状态演变链|事实)\s*[：:]\s*/g, '')
        .replace(/[^\p{L}\p{N}]+/gu, '')
        .trim();
}

function charBigrams(norm) {
    const out = new Set();
    if (!norm) return out;
    if (norm.length <= 2) {
        out.add(norm);
        return out;
    }
    for (let i = 0; i < norm.length - 1; i += 1) {
        out.add(norm.slice(i, i + 2));
    }
    return out;
}

function extractQuotedFragments(raw) {
    const src = String(raw || '');
    const out = [];
    QUOTE_SEGMENT_RE.lastIndex = 0;
    let m;
    while ((m = QUOTE_SEGMENT_RE.exec(src))) {
        const frag = String(m[1] || '').trim();
        if (frag.length >= 3) out.push(frag);
    }
    return out;
}

function extractDistinctNumbers(raw) {
    const src = String(raw || '');
    const matches = src.match(NUMBER_TOKEN_RE) || [];
    return [...new Set(matches.filter(Boolean))];
}

function extractAttributedSpeakers(raw) {
    const src = String(raw || '');
    const out = new Set();
    const stop = new Set(['旁白', '助手', '用户', '系统', '来源', '摘要', '经过', '结果', '起因', '状态', '目前', '后来', '当时']);
    SPEAKER_ATTRIBUTION_RE.lastIndex = 0;
    let m;
    while ((m = SPEAKER_ATTRIBUTION_RE.exec(src))) {
        const sp = String(m[1] || m[2] || m[3] || '').trim();
        if (sp.length >= 2 && !stop.has(sp)) out.add(sp);
    }
    return [...out];
}

function hitFloorSet(hit) {
    const set = new Set();
    if (Array.isArray(hit?.sourceFloors)) {
        for (const f of hit.sourceFloors) {
            const n = Number(f);
            if (Number.isInteger(n) && n >= 0) set.add(n);
        }
    }
    if (Array.isArray(hit?.sourceMessageIds)) {
        for (const f of hit.sourceMessageIds) {
            const n = Number(f);
            if (Number.isInteger(n) && n >= 0) set.add(n);
        }
    }
    const msg = Number(hit?.messageId);
    if (Number.isInteger(msg) && msg >= 0) set.add(msg);
    const anchor = Number(hit?.anchorFloor);
    if (Number.isInteger(anchor) && anchor >= 0) set.add(anchor);
    return set;
}

function sharesAnyFloor(a, b) {
    const sa = hitFloorSet(a);
    const sb = hitFloorSet(b);
    if (!sa.size || !sb.size) return false;
    for (const f of sa) {
        if (sb.has(f)) return true;
    }
    return false;
}

function hitKindPriority(hit) {
    if (hit?.isDerivedStateChain) return 5;
    if (hit?.recallTier === 'full' && !hit?.isSavedSummary && !hit?.isFactMilestone) return 4;
    if (hit?.isEventProjection) return 3.5;
    if (hit?.isFactMilestone) return 3;
    if (hit?.isSavedSummary) return 2;
    return 1;
}

function hasTemporalRoleContrast(a, b) {
    const roleA = String(a?.temporalRole || '');
    const roleB = String(b?.temporalRole || '');
    if (roleA && roleB && roleA !== roleB) return true;
    const textA = String(a?.text || '');
    const textB = String(b?.text || '');
    const aPast = PAST_TRANSFER_CUE_RE.test(textA) && !CURRENT_STATE_CUE_RE.test(textA);
    const bCurr = CURRENT_STATE_CUE_RE.test(textB);
    const bPast = PAST_TRANSFER_CUE_RE.test(textB) && !CURRENT_STATE_CUE_RE.test(textB);
    const aCurr = CURRENT_STATE_CUE_RE.test(textA);
    return (aPast && bCurr) || (bPast && aCurr);
}

/**
 * Checks whether `candidate` adds meaningful complementary evidence not already present in `existingText`.
 * Direct quotes, promises/agreements, distinct numbers/anchors, or substantial novel clauses are protected.
 */
export function hasComplementaryDetails(candidateText, existingText) {
    const candRaw = String(candidateText || '').trim();
    const existRaw = String(existingText || '').trim();
    if (!candRaw) return false;
    if (!existRaw) return true;

    const existNorm = normalizeCompareText(existRaw);
    const candNorm = normalizeCompareText(candRaw);
    if (!candNorm) return false;
    if (existNorm.includes(candNorm)) return false;

    // 1. Direct quotes absent from existing evidence must be preserved.
    const quotes = extractQuotedFragments(candRaw);
    for (const q of quotes) {
        const qNorm = normalizeCompareText(q);
        if (qNorm.length >= 3 && !existNorm.includes(qNorm)) {
            return true;
        }
    }

    // 2. Promise / agreement / key-item / transfer cues not matched in existing evidence.
    if (PROMISE_OR_UNIQUE_CUE_RE.test(candRaw)) {
        const candClauses = candRaw.split(/[。！？!?\n；;]+/).map(s => s.trim()).filter(Boolean);
        for (const clause of candClauses) {
            if (!PROMISE_OR_UNIQUE_CUE_RE.test(clause)) continue;
            const cNorm = normalizeCompareText(clause);
            if (!cNorm) continue;
            const cBi = charBigrams(cNorm);
            const eBi = charBigrams(existNorm);
            let overlap = 0;
            for (const g of cBi) if (eBi.has(g)) overlap += 1;
            const ratio = cBi.size ? overlap / cBi.size : 1;
            if (ratio < 0.65) return true;
        }
    }

    // 3. Distinct numeric/code clues absent from existing evidence.
    for (const tok of extractDistinctNumbers(candRaw)) {
        const tokNorm = normalizeCompareText(tok);
        if (tokNorm && !existNorm.includes(tokNorm)) return true;
    }

    // 3b. Phase 5D difference preservation: NEVER collapse negation/polarity contrasts,
    // plan-vs-actual contrasts ("原计划刻X" vs "最后只刻了Y"), or distinct speaker attributions!
    const candNeg = NEGATION_OR_CONTRAST_RE.test(candRaw);
    const existNeg = NEGATION_OR_CONTRAST_RE.test(existRaw);
    if (candNeg !== existNeg) return true;
    if ((PLAN_ONLY_CUE_RE.test(candRaw) && ACTUAL_OUTCOME_CUE_RE.test(existRaw))
        || (ACTUAL_OUTCOME_CUE_RE.test(candRaw) && PLAN_ONLY_CUE_RE.test(existRaw))) {
        return true;
    }
    const candSpeakers = extractAttributedSpeakers(candRaw);
    if (candSpeakers.length) {
        const existSpeakers = new Set(extractAttributedSpeakers(existRaw));
        if (candSpeakers.some(sp => !existSpeakers.has(sp) && !existRaw.includes(sp))) {
            return true;
        }
    }

    // 4. Overall bigram novelty: if >= 42% of candidate's bigrams are novel, it carries complementary facts.
    const cBi = charBigrams(candNorm);
    const eBi = charBigrams(existNorm);
    if (!cBi.size) return false;
    let shared = 0;
    for (const g of cBi) if (eBi.has(g)) shared += 1;
    const containment = shared / cBi.size;
    return containment < 0.72;
}

/**
 * Coordinates hybrid recall hits across summaries, fact milestones, derived state chains, and verbatim prose:
 * - Removes pure redundant duplicates across different material types (e.g., identical milestone + summary on the same floor)
 *   while preserving the highest-fidelity evidence for the turn.
 * - Retains complementary evidence whenever the secondary item contributes unique quotes, promises, numbers,
 *   or distinct past-vs-current state transitions.
 * - Never collapses distinct event projections from the same floor into one another.
 */
export function coordinateHybridRecallHits(hits = [], {
    directSummaryTexts = [],
    factsText = '',
} = {}) {
    if (!Array.isArray(hits) || hits.length <= 1) {
        return {
            hits: Array.isArray(hits) ? [...hits] : [],
            deduped: [],
        };
    }

    const indexed = hits.map((hit, idx) => ({
        hit,
        idx,
        prio: hitKindPriority(hit),
        score: Number(hit?.rerankScore ?? hit?.score ?? hit?.hybridScore ?? 0),
    }));

    // Order so higher-fidelity evidence is evaluated first, preserving original order in output.
    const ordered = [...indexed].sort((a, b) => (
        b.prio - a.prio
        || b.score - a.score
        || a.idx - b.idx
    ));

    const keptEntries = [];
    const deduped = [];
    const directJoined = Array.isArray(directSummaryTexts) ? directSummaryTexts.filter(Boolean).join('\n') : '';

    for (const entry of ordered) {
        const hit = entry.hit;
        if (!hit) continue;

        // Distinct event projections on the same floor are isolated by eventId (Phase 4B/4E).
        const isDistinctEvent = Boolean(hit.isEventProjection && hit.eventId);

        let redundantOf = null;
        for (const existing of keptEntries) {
            const other = existing.hit;
            if (!other) continue;
            // Never deduplicate two distinct events on the same floor.
            if (isDistinctEvent && other.isEventProjection && hit.eventId !== other.eventId) continue;
            // Never deduplicate derived state chains against primary records.
            if (hit.isDerivedStateChain !== other.isDerivedStateChain) continue;
            // Preserve past-state vs current-state contrasts (e.g. "lent out" vs "returned").
            if (hasTemporalRoleContrast(hit, other)) continue;

            // Only coordinate cross-material repeats (summary vs milestone vs prose) when they share a floor
            // or have extreme lexical containment.
            const floorOverlap = sharesAnyFloor(hit, other);
            const normA = normalizeCompareText(hit.text);
            const normB = normalizeCompareText(other.text);
            if (!normA || !normB) continue;

            if (normA === normB) {
                redundantOf = other;
                break;
            }
            if (!floorOverlap) continue;

            // Same floor across different material types (e.g. milestone + summary, or prose + milestone/summary):
            // drop the lower-priority duplicate ONLY when it adds zero complementary quotes, promises, numbers, or novel clauses.
            if (!hasComplementaryDetails(hit.text, other.text)) {
                redundantOf = other;
                break;
            }
        }

        // Also check if a saved summary / milestone is 100% lexically subsumed by an already direct-injected summary
        // without adding any quote, promise, or complementary detail (never dropping verbatim prose or state chains).
        if (!redundantOf && directJoined && (hit.isSavedSummary || hit.isFactMilestone) && !hit.isEventProjection) {
            const normHit = normalizeCompareText(hit.text);
            const normDirect = normalizeCompareText(directJoined);
            if (normHit.length >= 12 && normDirect.includes(normHit) && !hasComplementaryDetails(hit.text, directJoined)) {
                redundantOf = { id: 'direct-summary', title: '直注摘要' };
            }
        }

        // Note: factsText is NOT used to silently drop historical milestones or summaries, because facts describe
        // current state whereas summaries/milestones preserve historical origin (only exact verbatim duplicates with zero
        // new temporal/event details are skipped via direct summary/milestone matching above).
        void factsText;

        if (redundantOf) {
            deduped.push({
                hit,
                status: 'deduped_hybrid',
                reason: `与已保留证据「${redundantOf.title || redundantOf.id || '同源记忆'}」表达重复且无互补细节`,
                redundantOfId: redundantOf.id || '',
            });
            continue;
        }
        keptEntries.push(entry);
    }

    keptEntries.sort((a, b) => a.idx - b.idx);
    return {
        hits: keptEntries.map(e => e.hit),
        deduped,
    };
}

/**
 * Builds a transparent per-summary & per-hit delivery trace for diagnostics (Phase 4A & 4F).
 */
export function buildSummaryDeliveryTrace({
    epicBlocks = [],
    stageBlocks = [],
    storyBlocks = [],
    keptEpicHashes = new Set(),
    keptStageHashes = new Set(),
    keptStoryHashes = new Set(),
    keptVectorHits = [],
    omittedVectorHits = [],
    dedupedDirectHits = [],
    hybridDedupedHits = [],
} = {}) {
    const recalledByHash = new Map();
    for (const hit of (Array.isArray(keptVectorHits) ? keptVectorHits : [])) {
        if (hit?.memoryHash) recalledByHash.set(hit.memoryHash, hit);
    }
    const omittedByHash = new Map();
    for (const item of (Array.isArray(omittedVectorHits) ? omittedVectorHits : [])) {
        const hit = item?.hit || item;
        if (hit?.memoryHash) omittedByHash.set(hit.memoryHash, item);
    }
    const dedupDirectByHash = new Map();
    for (const item of (Array.isArray(dedupedDirectHits) ? dedupedDirectHits : [])) {
        const hit = item?.hit || item;
        if (hit?.memoryHash) dedupDirectByHash.set(hit.memoryHash, item);
    }

    const summaries = [];
    const pushSummary = (block, type, keptSet) => {
        if (!block?.hash) return;
        const hash = block.hash;
        const floor = Array.isArray(block.sourceMessageIds) && block.sourceMessageIds.length
            ? Number(block.sourceMessageIds[0])
            : (Number.isInteger(block.sourceStart) ? block.sourceStart : null);
        if (keptSet.has(hash)) {
            summaries.push({
                hash,
                type,
                floor,
                title: String(block.title || '').slice(0, 48),
                status: 'direct',
                reason: dedupDirectByHash.has(hash)
                    ? '已直接注入（最终阶段去重同源召回副本）'
                    : '直接注入',
            });
        } else if (recalledByHash.has(hash)) {
            summaries.push({
                hash,
                type,
                floor,
                title: String(block.title || '').slice(0, 48),
                status: 'recalled',
                reason: '直注预算省略后经向量召回发送',
            });
        } else if (omittedByHash.has(hash)) {
            const drop = omittedByHash.get(hash);
            summaries.push({
                hash,
                type,
                floor,
                title: String(block.title || '').slice(0, 48),
                status: drop?.status || 'dropped_budget',
                reason: drop?.reason || '进入召回候选但因总预算或配额上限淘汰',
            });
        } else {
            summaries.push({
                hash,
                type,
                floor,
                title: String(block.title || '').slice(0, 48),
                status: 'dropped_budget',
                reason: '直注因总预算省略（已保留检索资格，本轮未命中）',
            });
        }
    };

    for (const b of epicBlocks) pushSummary(b, 'epic', keptEpicHashes);
    for (const b of stageBlocks) pushSummary(b, 'stage', keptStageHashes);
    for (const b of storyBlocks) pushSummary(b, 'story', keptStoryHashes);

    const vectorHits = [];
    for (const hit of (Array.isArray(keptVectorHits) ? keptVectorHits : [])) {
        vectorHits.push({
            id: hit.id || '',
            memoryHash: hit.memoryHash || '',
            floor: Number.isInteger(Number(hit.messageId)) ? Number(hit.messageId) : null,
            tier: hit.isDerivedStateChain ? 'state_chain'
                : (hit.isEventProjection ? 'event'
                    : (hit.isFactMilestone ? 'milestone'
                        : (hit.isSceneReadback ? 'scene' : (hit.recallTier || 'summary')))),
            title: String(hit.title || '').slice(0, 48),
            status: 'sent',
            reason: hit.decisionReason || '入选并实际发送',
        });
    }
    for (const item of (Array.isArray(dedupedDirectHits) ? dedupedDirectHits : [])) {
        const hit = item?.hit || item;
        if (!hit) continue;
        vectorHits.push({
            id: hit.id || '',
            memoryHash: hit.memoryHash || '',
            floor: Number.isInteger(Number(hit.messageId)) ? Number(hit.messageId) : null,
            tier: hit.recallTier || 'summary',
            title: String(hit.title || '').slice(0, 48),
            status: 'deduped_direct',
            reason: item?.reason || '同源摘要已直接注入，最终阶段去重',
        });
    }
    for (const item of (Array.isArray(hybridDedupedHits) ? hybridDedupedHits : [])) {
        const hit = item?.hit || item;
        if (!hit) continue;
        vectorHits.push({
            id: hit.id || '',
            memoryHash: hit.memoryHash || '',
            floor: Number.isInteger(Number(hit.messageId)) ? Number(hit.messageId) : null,
            tier: hit.isFactMilestone ? 'milestone' : (hit.recallTier || 'summary'),
            title: String(hit.title || '').slice(0, 48),
            status: 'deduped_hybrid',
            reason: item?.reason || '与更高优先级证据重复且无互补细节',
        });
    }
    for (const item of (Array.isArray(omittedVectorHits) ? omittedVectorHits : [])) {
        const hit = item?.hit || item;
        if (!hit) continue;
        vectorHits.push({
            id: hit.id || '',
            memoryHash: hit.memoryHash || '',
            floor: Number.isInteger(Number(hit.messageId)) ? Number(hit.messageId) : null,
            tier: hit.isFactMilestone ? 'milestone' : (hit.isSceneReadback ? 'scene' : (hit.recallTier || 'summary')),
            title: String(hit.title || '').slice(0, 48),
            status: item?.status || 'dropped_budget',
            reason: item?.reason || '超出总预算或条数配额淘汰',
        });
    }

    return {
        summaries,
        vectorHits,
        counts: {
            directSummaries: summaries.filter(s => s.status === 'direct').length,
            recalledSummaries: summaries.filter(s => s.status === 'recalled').length,
            droppedBudgetSummaries: summaries.filter(s => s.status === 'dropped_budget').length,
            sentVectorHits: vectorHits.filter(v => v.status === 'sent').length,
            dedupedDirectHits: vectorHits.filter(v => v.status === 'deduped_direct').length,
            dedupedHybridHits: vectorHits.filter(v => v.status === 'deduped_hybrid').length,
            droppedVectorHits: vectorHits.filter(v => v.status !== 'sent' && v.status !== 'deduped_direct' && v.status !== 'deduped_hybrid').length,
        },
    };
}

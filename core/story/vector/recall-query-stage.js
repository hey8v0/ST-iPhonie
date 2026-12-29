// Query morpheme expansion, skip diagnostics, and blocked-verbatim verification helpers
// extracted from core/story/features/vector-memory-service.js (`retrieveVectorMemoryHits`).
import { summarySourceFloors } from '../memory/summary-provenance.js';
import {
    hasDirectQuoteOrSpeech,
    matchesVerbatimAnchorText,
    verifyVerbatimQuoteEvidence,
} from '../delivery/memory-expression.js';

const MORPH_STOP = new Set('人东西事天夜次年时地方面话句字个点下上里外前后这那什怎为谁哪吗呢吧啊样好没算罢');

/**
 * Pure-local non-adaptive corpus morpheme bridge for single-char CJK verbs ("刻的是什么", "什么时候种的").
 */
export function expandLocalCorpusMorphemes({ primaryUserLine, weighted, factsKeywords, recallRecords, lexicalIndex }) {
    if (!weighted.length || !primaryUserLine || !lexicalIndex) return weighted;
    if (recallRecords.length) lexicalIndex.sync(recallRecords);
    if (typeof lexicalIndex.findRareBigramsContainingChar !== 'function') return weighted;
    const orphans = [];
    const addOrphan = ch => {
        if (ch && ch.length === 1 && !MORPH_STOP.has(ch) && !orphans.includes(ch)) orphans.push(ch);
    };
    for (const m of primaryUserLine.matchAll(/([\u4e00-\u9fff])(?:的|着|了|过)(?:是什么|什么|原话|字|话|内容)/g)) {
        addOrphan(m[1]);
    }
    for (const m of primaryUserLine.matchAll(/(?:什么时候|何时)([\u4e00-\u9fff])(?:的|了|过)/g)) {
        addOrphan(m[1]);
    }
    if (!orphans.length) return weighted;
    const expanded = [];
    for (const ch of orphans.slice(0, 2)) {
        for (const bg of lexicalIndex.findRareBigramsContainingChar(ch, { maxResults: 3 })) {
            if (!expanded.includes(bg)) expanded.push(bg);
        }
    }
    if (!expanded.length) return weighted;
    const entityPrefix = factsKeywords.slice(0, 2).join(' ');
    const mq = [entityPrefix, ...expanded.slice(0, 4)].filter(Boolean).join(' ');
    if (mq && !weighted.some(q => q.text === mq)) {
        return [...weighted.slice(0, 6), { text: mq, weight: 0.92 }];
    }
    return weighted;
}

/**
 * Builds the standardized adaptive skip diagnostics object when pre-need, post-need, or recent-prose coverage skips recall.
 */
export function buildAdaptiveSkipDiagnostics({
    adaptiveQueryProfile,
    adaptivePreNeed,
    sceneContinuityRes,
    hardCaps,
    skipReason,
    needReasons,
    falsePremise,
    turnDedupe,
    droppedGroups = [],
    stageTimings,
}) {
    return {
        enabled: true,
        intent: adaptiveQueryProfile.temporalIntent?.primaryIntent || 'normal_rp',
        needLevel: adaptivePreNeed?.level || 'none',
        needLabel: adaptivePreNeed?.label || '无需额外历史召回',
        needScore: adaptivePreNeed?.needScore || 0,
        shouldRecall: false,
        skipReason,
        needReasons,
        primaryClues: adaptiveQueryProfile.primaryClues,
        weakClues: adaptiveQueryProfile.weakClues,
        topicInheritance: adaptiveQueryProfile.topicInheritance,
        sceneContinuity: sceneContinuityRes ? {
            enabled: sceneContinuityRes.enabled,
            active: sceneContinuityRes.active,
            discourseType: sceneContinuityRes.discourseType,
            threadCount: (sceneContinuityRes.nextThreads || []).length,
            suppressHeavyDump: Boolean(sceneContinuityRes.suppressHeavyDump),
            releasedReason: sceneContinuityRes.releasedReason || '',
        } : null,
        falsePremise,
        turnDedupe,
        budget: {
            hardLimits: { maxFull: hardCaps.maxFull, maxSummary: hardCaps.maxSummary, capChars: Number.isFinite(hardCaps.cap) ? hardCaps.cap : 26000 },
            targetLimits: { maxFull: 0, maxSummary: 0, capChars: 0 },
            granularityMode: 'zero',
            budgetRatio: 0,
            reason: skipReason,
        },
        channelContributions: { bm25: 0, vector: 0, ppr: 0, hierarchy: 0, temporal: 0, stateChain: 0, sceneReadback: 0 },
        selectedCount: 0,
        actualInjectedCount: 0,
        actualInjectedChars: 0,
        droppedCandidates: droppedGroups.slice(0, 6).map(g => ({ floor: g.messageId ?? null, title: g.title || '', reason: skipReason })),
        timings: { ...stageTimings },
    };
}

/**
 * Phase C (P1-1 / C-02): If a verbatim query had its anchor/quote edited or swiped away
 * so live BM25/false-premise blocked recall, still verify against live floors so `无可靠原句`
 * is delivered and stale summaries cannot resurrect deleted wording.
 */
export function verifyEarlyBlockedVerbatim({ adaptiveQueryProfile, evidenceQuery, state, liveChat }) {
    if (!adaptiveQueryProfile?.wantsVerbatimQuote) return null;
    const earlyCheck = verifyVerbatimQuoteEvidence({
        queryText: evidenceQuery,
        hits: [],
        quotedSnippets: adaptiveQueryProfile.quotedSnippets || [],
    });
    const earlyStaleFloors = new Set(earlyCheck.staleSummaryFloors || []);
    const vAnc = earlyCheck.anchor || '';
    const qProbeTerms = [
        ...(adaptiveQueryProfile.primaryClues || []),
        ...(adaptiveQueryProfile.predicateTerms || []),
    ].filter(t => String(t || '').length >= 2);
    let foundUnquotedDirectSummary = false;
    for (const list of [state.storySummaries, state.stageSummaries, state.epicSummaries]) {
        for (const item of Array.isArray(list) ? list : []) {
            if (!item) continue;
            const content = String(item.content || item.text || '');
            const anchorHit = Boolean(vAnc && matchesVerbatimAnchorText(content, vAnc));
            const queryHit = !anchorHit && qProbeTerms.some(t => content.includes(t));
            if (!anchorHit && !queryHit) continue;
            const itemFloors = summarySourceFloors(item);
            const st = Number(item.sourceStart), en = Number(item.sourceEnd);
            if (!itemFloors.length && Number.isInteger(st) && Number.isInteger(en) && st >= 0 && en >= st) {
                for (let fl = st; fl <= en && fl <= st + 24; fl += 1) itemFloors.push(fl);
            }
            if (anchorHit) {
                for (const fl of itemFloors) earlyStaleFloors.add(fl);
            } else if (queryHit && itemFloors.length) {
                const anyLiveQuote = itemFloors.some(fl => hasDirectQuoteOrSpeech(liveChat[fl]?.mes || ''));
                if (!anyLiveQuote) {
                    foundUnquotedDirectSummary = true;
                    for (const fl of itemFloors) earlyStaleFloors.add(fl);
                }
            }
        }
    }
    const finalEarlyNotice = (earlyCheck.checked && !earlyCheck.verified && earlyCheck.notice)
        ? earlyCheck.notice
        : (foundUnquotedDirectSummary
            ? '【原话核验】现存历史原文中未包含可核实的直接对话或原句引述，当前无可靠原句，请如实说明无可靠原句，切勿借用旧摘要冒充原话。'
            : '');
    if (!finalEarlyNotice) return null;
    return {
        verbatimNotice: finalEarlyNotice,
        premiseCorrectionNotice: '',
        verbatimAnchor: vAnc,
        staleSummaryFloors: [...earlyStaleFloors],
    };
}

// Pure recall plan quote/premise verification, funnel/hierarchy/adaptive diagnostics,
// recall trace construction, and persisted-hit restoration helpers (6E).
import { selectRecallPlan } from './recall-plan.js';
import { allCardMilestones, effectiveMilestoneExcerpt, effectiveMilestoneText } from '../facts/model.js';
import { summarySourceFloors } from '../memory/summary-provenance.js';
import { HOST_LEAK_RISK_CHANNELS } from '../temporal/epistemic-ledger.js';
import {
    composeStructuredLongMemory,
    detectPremiseAttributionCorrection,
    hasDirectQuoteOrSpeech,
    matchesVerbatimAnchorText,
    verifyVerbatimQuoteEvidence,
} from '../delivery/memory-expression.js';

export function verifyRecallPlanOutput({
    state,
    plan,
    result,
    effectivePlanConfig,
    queryTextForPlan = '',
    liveChatForPlan = [],
}) {
    let verifiedHits = result.hits;
    let finalRenderedText = result.text;
    let verbatimNotice = '';
    let premiseCorrectionNotice = '';
    let verbatimAnchor = '';
    let staleSummaryFloors = [];
    if (effectivePlanConfig.wantsVerbatimQuote) {
        const vCheck = verifyVerbatimQuoteEvidence({
            queryText: queryTextForPlan,
            hits: verifiedHits,
            quotedSnippets: plan.quotedSnippets || [],
        });
        if (vCheck.checked && !vCheck.verified) {
            verbatimNotice = vCheck.notice || '';
            verbatimAnchor = vCheck.anchor || '';
            const staleFlSet = new Set(Array.isArray(vCheck.staleSummaryFloors) ? vCheck.staleSummaryFloors : []);
            if (verbatimAnchor) {
                for (const list of [state.storySummaries, state.stageSummaries, state.epicSummaries]) {
                    for (const item of Array.isArray(list) ? list : []) {
                        if (!item || !matchesVerbatimAnchorText(item.content || item.text || '', verbatimAnchor)) continue;
                        for (const fl of (Array.isArray(item.sourceMessageIds) ? item.sourceMessageIds : [])) {
                            if (Number.isInteger(Number(fl))) staleFlSet.add(Number(fl));
                        }
                        if (Number.isInteger(Number(item.sourceStart)) && Number.isInteger(Number(item.sourceEnd))) {
                            for (let fl = Number(item.sourceStart); fl <= Number(item.sourceEnd) && fl <= Number(item.sourceStart) + 24; fl += 1) {
                                staleFlSet.add(fl);
                            }
                        }
                    }
                }
                for (const card of Array.isArray(state.facts?.cards) ? state.facts.cards : []) {
                    for (const ms of allCardMilestones(card)) {
                        const msBody = `${effectiveMilestoneText(ms) || ''} ${effectiveMilestoneExcerpt(ms) || ''}`;
                        if (!matchesVerbatimAnchorText(msBody, verbatimAnchor)) continue;
                        if (Number.isInteger(Number(ms.floor))) staleFlSet.add(Number(ms.floor));
                        if (Number.isInteger(Number(ms.sourceFloor))) staleFlSet.add(Number(ms.sourceFloor));
                    }
                }
            }
            staleSummaryFloors = [...staleFlSet];
            verifiedHits = verifiedHits.filter(h => {
                if (!h) return false;
                const isVerbatim = !h.isDerivedStateChain && !h.isSavedSummary && !h.isFactMilestone && !h.isEventProjection
                    && (h.recallTier === 'full' || h.isSceneReadback === true);
                if (isVerbatim) return true;
                const hFloors = [
                    ...(Number.isInteger(Number(h.messageId)) ? [Number(h.messageId)] : []),
                    ...(Array.isArray(h.sourceFloors) ? h.sourceFloors.map(Number).filter(Number.isInteger) : []),
                    ...(Array.isArray(h.sourceMessageIds) ? h.sourceMessageIds.map(Number).filter(Number.isInteger) : []),
                ];
                if (hFloors.some(fl => staleFlSet.has(fl))) return false;
                if (verbatimAnchor && matchesVerbatimAnchorText(h.text || '', verbatimAnchor)) return false;
                return true;
            });
        } else if (!verifiedHits.length && /(?:原话|原句|一字不差|逐字|整句话|全句|那句原话|\b(?:exact\s+words|full\s+quote)\b)/i.test(queryTextForPlan)) {
            const staleFlSet = new Set();
            const qTerms = String(queryTextForPlan || '').replace(/[\s\p{P}\p{S}]+/gu, ' ').split(/\s+/).filter(Boolean);
            const probeBigrams = [];
            for (const seg of qTerms) {
                const clean = seg.replace(/(?:那天|当时|说的|原话|原句|是什么|怎么说|一字不差|请问)/g, '');
                for (let i = 0; i <= clean.length - 2; i += 2) {
                    const bg = clean.slice(i, i + 2);
                    if (bg.length === 2 && !probeBigrams.includes(bg)) probeBigrams.push(bg);
                }
            }
            for (const list of [state.storySummaries, state.stageSummaries, state.epicSummaries]) {
                for (const item of Array.isArray(list) ? list : []) {
                    if (!item) continue;
                    const content = String(item.content || item.text || '');
                    if (!probeBigrams.some(bg => content.includes(bg))) continue;
                    const itemFloors = summarySourceFloors(item);
                    const st = Number(item.sourceStart), en = Number(item.sourceEnd);
                    if (!itemFloors.length && Number.isInteger(st) && Number.isInteger(en) && st >= 0 && en >= st) {
                        for (let fl = st; fl <= en && fl <= st + 24; fl += 1) itemFloors.push(fl);
                    }
                    if (itemFloors.length && !itemFloors.some(fl => hasDirectQuoteOrSpeech(liveChatForPlan[fl]?.mes || ''))) {
                        for (const fl of itemFloors) staleFlSet.add(fl);
                    }
                }
            }
            if (staleFlSet.size > 0) {
                verbatimNotice = '【原话核验】现存历史原文中未包含可核实的直接对话或原句引述，当前无可靠原句，请如实说明无可靠原句，切勿借用旧摘要冒充原话。';
                staleSummaryFloors = [...staleFlSet];
            }
        }
    }
    if (verifiedHits.length > 0 && queryTextForPlan) {
        const pCheck = detectPremiseAttributionCorrection({
            queryText: queryTextForPlan,
            hits: verifiedHits,
            knownPeople: plan.knownPeopleForVerify || [],
            nonPersonNames: plan.nonPersonNamesForVerify || [],
        });
        if (pCheck.detected && pCheck.notice) {
            premiseCorrectionNotice = pCheck.notice;
        }
    }
    const notices = (verbatimNotice || premiseCorrectionNotice)
        ? {
            verbatimNotice,
            premiseCorrectionNotice,
            verbatimAnchor,
            staleSummaryFloors,
        }
        : null;
    if (verbatimNotice || premiseCorrectionNotice || verifiedHits.length !== result.hits.length) {
        finalRenderedText = composeStructuredLongMemory({
            hits: verifiedHits,
            options: {
                expressionMode: effectivePlanConfig.memoryExpressionMode,
                wantsVerbatimQuote: effectivePlanConfig.wantsVerbatimQuote,
                ambiguityStatus: effectivePlanConfig.ambiguityStatus,
                verbatimNotice,
                premiseCorrectionNotice,
            },
        });
    }
    return { hits: verifiedHits, text: finalRenderedText, notices };
}

const anchorIdentityOf = hit => (
    hit?.isSceneReadback && Number.isInteger(hit.anchorFloor)
        ? `floor:${hit.anchorFloor}`
        : (hit?.sourceGroup || hit?.id)
);

export function computeGraphFunnelDiagnostics({ state, plan, result, defaultVectorMemory, planOpts }) {
    if (!plan.graphFunnelBase) return null;
    const isGraphItem = item => Number(item?.graphScore || 0) > 0 || item?.graphRelation === true;
    const sceneHits = result.hits.filter(hit => hit?.isSceneReadback);
    const sceneReadbackCount = sceneHits.length;
    const sceneExpandedFloorCount = sceneHits.reduce((sum, hit) => sum + Math.max(0, (hit.sourceFloors?.length || 1) - 1), 0);
    const sceneReadbackComplete = sceneHits.some(hit => hit.sceneComplete === true);
    const sceneReadbackFloors = sceneHits.flatMap(hit => Array.isArray(hit.sourceFloors) ? hit.sourceFloors : []);
    const injectedCount = result.hits.filter(isGraphItem).length;
    let pprExclusiveInjectedCount = 0;
    let pprExclusiveRate = 0;
    const apiRerankActive = !!plan.usedApiRerank;
    const pprExclusiveBasis = apiRerankActive ? 'local_pre_rerank' : 'final';
    if (Array.isArray(plan.baselineGroups)) {
        const baselineResult = selectRecallPlan(plan.baselineGroups, { ...defaultVectorMemory, ...state.vectorMemory }, planOpts);
        const baselineInjectedKeys = new Set(baselineResult.hits.map(anchorIdentityOf));
        if (apiRerankActive && Array.isArray(plan.localGroups)) {
            const localPprResult = selectRecallPlan(plan.localGroups, { ...defaultVectorMemory, ...state.vectorMemory }, planOpts);
            const localPprExclusiveKeys = new Set();
            for (const hit of localPprResult.hits) {
                const key = anchorIdentityOf(hit);
                if (isGraphItem(hit) && !baselineInjectedKeys.has(key)) {
                    localPprExclusiveKeys.add(key);
                    pprExclusiveInjectedCount++;
                }
            }
            pprExclusiveRate = localPprResult.hits.length > 0
                ? Number((pprExclusiveInjectedCount / localPprResult.hits.length).toFixed(3))
                : 0;
            for (const hit of result.hits) {
                if (localPprExclusiveKeys.has(anchorIdentityOf(hit))) hit.pprExclusive = true;
            }
        } else {
            for (const hit of result.hits) {
                if (isGraphItem(hit) && !baselineInjectedKeys.has(anchorIdentityOf(hit))) {
                    hit.pprExclusive = true;
                    pprExclusiveInjectedCount++;
                }
            }
            pprExclusiveRate = result.hits.length > 0
                ? Number((pprExclusiveInjectedCount / result.hits.length).toFixed(3))
                : 0;
        }
    }
    const droppedGraph = result.decisions.filter(item => item.recallTier === 'dropped' && isGraphItem(item));
    const droppedByBudgetCount = droppedGraph.filter(item => item.decisionReason?.startsWith('放不下')).length;
    const droppedByLimitCount = droppedGraph.filter(item => /已满|已达最多召回条数上限/.test(item.decisionReason)).length;
    const droppedOtherCount = droppedGraph.length - droppedByBudgetCount - droppedByLimitCount;
    const hitCount = plan.graphFunnelBase.graphHitCount || 0;
    const groupCount = plan.graphFunnelBase.groupKeptCount || 0;
    const groupInjectionRate = groupCount > 0 ? Number((injectedCount / groupCount).toFixed(3)) : 0;
    return {
        ...plan.graphFunnelBase,
        injectedCount,
        droppedByBudgetCount,
        droppedByLimitCount,
        droppedOtherCount,
        groupInjectionRate,
        injectionRate: groupInjectionRate,
        recordInjectionRate: hitCount > 0 ? Number((injectedCount / hitCount).toFixed(3)) : 0,
        budgetDropRate: groupCount > 0 ? Number((droppedByBudgetCount / groupCount).toFixed(3)) : 0,
        pprExclusiveInjectedCount,
        pprExclusiveRate,
        pprExclusiveBasis,
        apiRerankActive,
        sceneReadbackCount,
        sceneExpandedFloorCount,
        sceneReadbackComplete,
        sceneReadbackFloors,
    };
}

export function computeHierarchyDiagnostics({ state, plan, result, defaultVectorMemory, planOpts, lastHits }) {
    if (!plan.hierarchyDiagBase) return null;
    const isHierarchyItem = item => Number(item?.hierarchyScore || 0) > 0 || item?.hierarchyRelation === true;
    const preHierarchyInjectedKeys = new Set();
    if (Array.isArray(plan.preHierarchyGroups)) {
        const preResult = selectRecallPlan(plan.preHierarchyGroups, { ...defaultVectorMemory, ...state.vectorMemory }, planOpts);
        for (const h of preResult.hits) preHierarchyInjectedKeys.add(anchorIdentityOf(h));
    }
    const exclusiveKeys = new Set();
    let plannedInjectedCount = 0;
    let plannedExclusiveInjectedCount = 0;
    const compareHits = (plan.usedApiRerank && Array.isArray(plan.localGroups))
        ? selectRecallPlan(plan.localGroups, { ...defaultVectorMemory, ...state.vectorMemory }, planOpts).hits
        : result.hits;
    for (const h of compareHits) {
        if (!isHierarchyItem(h)) continue;
        const key = anchorIdentityOf(h);
        if (Array.isArray(plan.preHierarchyGroups) && !preHierarchyInjectedKeys.has(key)) {
            exclusiveKeys.add(key);
        }
    }
    for (let i = 0; i < result.hits.length; i++) {
        const h = result.hits[i];
        if (!isHierarchyItem(h)) continue;
        plannedInjectedCount += 1;
        const isExcl = exclusiveKeys.has(anchorIdentityOf(h));
        h.hierarchyExclusive = isExcl;
        if (lastHits?.[i]) lastHits[i].hierarchyExclusive = isExcl;
        if (isExcl) plannedExclusiveInjectedCount += 1;
    }
    const droppedHier = result.decisions.filter(item => item.recallTier === 'dropped' && isHierarchyItem(item));
    const droppedByBudgetCount = droppedHier.filter(item => item.decisionReason?.startsWith('放不下')).length;
    const droppedByLimitCount = droppedHier.filter(item => /已满|已达最多召回条数上限/.test(item.decisionReason)).length;
    const totalInjected = result.hits.length;
    return {
        ...plan.hierarchyDiagBase,
        plannedInjectedCount,
        plannedExclusiveInjectedCount,
        actualInjectedCount: plannedInjectedCount,
        actualExclusiveInjectedCount: plannedExclusiveInjectedCount,
        exclusiveContributionRate: totalInjected > 0 ? Number((plannedExclusiveInjectedCount / totalInjected).toFixed(3)) : 0,
        droppedByBudgetCount,
        droppedByLimitCount,
        droppedOtherCount: Math.max(0, droppedHier.length - droppedByBudgetCount - droppedByLimitCount),
        apiRerankActive: !!plan.usedApiRerank,
    };
}

export function computeAdaptiveDiagnostics({ plan, result }) {
    if (!plan.adaptiveDiagBase) return null;
    const hitsList = result.hits || [];
    const channelContributions = {
        bm25: hitsList.filter(h => Number(h?.lexicalScore || 0) > 0 || h?.lexicalEvidence === true).length,
        vector: hitsList.filter(h => h?.vectorEvidence === true).length,
        ppr: hitsList.filter(h => Number(h?.graphScore || 0) > 0 || h?.graphRelation === true).length,
        hierarchy: hitsList.filter(h => Number(h?.hierarchyScore || 0) > 0 || h?.hierarchyRelation === true).length,
        temporal: hitsList.filter(h => Boolean(h?.temporalRole || h?.temporalTag)).length,
        stateChain: hitsList.filter(h => h?.isDerivedStateChain === true).length,
        sceneReadback: hitsList.filter(h => h?.isSceneReadback === true).length,
    };
    return {
        ...plan.adaptiveDiagBase,
        channelContributions,
        selectedCount: hitsList.length,
        actualInjectedCount: hitsList.length,
        actualInjectedChars: result.text.length,
        selectedSummary: hitsList.slice(0, 8).map(h => ({
            floor: Number.isInteger(Number(h.messageId)) ? Number(h.messageId) : null,
            tier: h.isDerivedStateChain ? 'state_chain' : (h.isSceneReadback ? 'scene' : (h.recallTier || 'summary')),
            title: h.title || '',
            score: Number(h.rerankScore ?? h.score ?? 0),
            reason: h.decisionReason || '',
        })),
        droppedCandidates: (result.decisions || [])
            .filter(d => d.recallTier === 'dropped')
            .slice(0, 10)
            .map(d => ({
                floor: Number.isInteger(Number(d.messageId)) ? Number(d.messageId) : null,
                title: d.title || '',
                score: Number(d.rerankScore ?? d.score ?? 0),
                reason: d.decisionReason || '',
            })),
    };
}

export function buildRecallTracePayload({ state, plan, result }) {
    const traceHits = result.hits || [];
    const traceDropped = (result.decisions || []).filter(d => d.recallTier === 'dropped');
    const droppedByBudget = traceDropped.filter(d => String(d.decisionReason || '').startsWith('放不下') || /已满|上限/.test(String(d.decisionReason || '')));
    const droppedOther = traceDropped.filter(d => !droppedByBudget.includes(d));
    return {
        requestId: plan.traceMeta?.requestId || `recall-${Date.now().toString(36)}`,
        observationLayer: plan.traceMeta?.observationLayer || 'plugin_injection_payload',
        userFloorPolicy: plan.traceMeta?.userFloorPolicy || {
            includeUser: state.vectorMemory?.includeUser === true,
            skippedUserFloorsCount: 0,
            note: '',
        },
        sourcePresence: plan.traceMeta?.sourcePresence || { totalIndexed: 0, factCardsCount: 0, summariesCount: 0 },
        successorLinks: Array.isArray(plan.temporalDiagBase?.successorLinks) ? plan.temporalDiagBase.successorLinks.slice(0, 12) : [],
        selected: traceHits.slice(0, 10).map(h => ({
            floor: Number.isInteger(Number(h.messageId)) ? Number(h.messageId) : null,
            sourceFloors: Array.isArray(h.sourceFloors) ? [...h.sourceFloors] : [],
            tier: h.isDerivedStateChain ? 'state_chain' : (h.isSceneReadback ? 'scene' : (h.recallTier || 'summary')),
            role: h.temporalRole || '',
            tag: h.temporalTag || '',
            chars: String(h.text || '').length,
            reason: h.decisionReason || '',
        })),
        filteredBy: Array.isArray(plan.traceMeta?.filteredBy) ? plan.traceMeta.filteredBy.slice(0, 16) : [],
        perspectiveAudit: {
            mode: plan.temporalGuard?.perspective?.mode || 'omniscient',
            isolationMode: plan.temporalGuard?.perspective?.mode === 'public_only'
                ? 'hard_plugin_public_only'
                : (plan.temporalGuard?.perspective?.mode === 'group_intersection'
                    ? 'hard_plugin_group_intersection'
                    : (plan.temporalGuard?.perspective?.mode === 'character'
                        ? 'hard_plugin_single_pov'
                        : 'soft_omniscient_annotated')),
            forbiddenFloors: plan.temporalGuard?.forbiddenFloors ? [...plan.temporalGuard.forbiddenFloors].sort((a, b) => a - b) : [],
            hostLeakRisks: HOST_LEAK_RISK_CHANNELS,
        },
        droppedByBudget: droppedByBudget.slice(0, 10).map(d => ({
            floor: Number.isInteger(Number(d.messageId)) ? Number(d.messageId) : null,
            title: d.title || '',
            score: Number(d.rerankScore ?? d.score ?? 0),
            reason: d.decisionReason || '',
        })),
        droppedOther: droppedOther.slice(0, 10).map(d => ({
            floor: Number.isInteger(Number(d.messageId)) ? Number(d.messageId) : null,
            title: d.title || '',
            score: Number(d.rerankScore ?? d.score ?? 0),
            reason: d.decisionReason || '',
        })),
        finalPayloadChars: result.text.length,
        ...(plan.includePlaintextTrace ? { finalPayloadPreview: result.text.slice(0, 2400) } : {}),
    };
}

export function collectRestoredRecallCandidates({ state, hits = [], renderScope }) {
    const byId = new Map(state.vectorMemory.records.map(record => [record.id, record]));
    const byFloor = new Map();
    for (const record of state.vectorMemory.records) {
        if (!record.isSavedSummary && !record.isFactMilestone && record.kind !== 'summary' && !byFloor.has(Number(record.messageId))) {
            byFloor.set(Number(record.messageId), record);
        }
    }
    const candidates = [];
    let restoredAnchorFloor = null;
    let restoredExplicitBounds = null;
    for (const hit of hits) {
        if (hit.recallTier === 'event') continue;
        if (hit.isSceneReadback && Array.isArray(hit.sourceFloors) && hit.sourceFloors.length) {
            if (!state.vectorMemory?.sceneReadbackEnabled) continue;
            if (!renderScope.validateRecallRecord(hit, { allowRecent: false }).valid) continue;
            const anchorRec = byFloor.get(Number(hit.anchorFloor));
            if (!anchorRec) continue;
            restoredAnchorFloor = Number(hit.anchorFloor);
            restoredExplicitBounds = hit.sceneComplete === true && hit.sceneReadback?.selectionReason === 'fixed_anchor_explicit_bounds'
                ? { start: Math.min(...hit.sourceFloors), end: Math.max(...hit.sourceFloors) }
                : null;
            candidates.push({
                ...anchorRec,
                score: hit.score,
                rerankScore: hit.rerankScore ?? hit.score,
                similarity: hit.similarity,
                lexicalEvidence: hit.lexicalEvidence === true,
                vectorEvidence: hit.vectorEvidence === true,
                graphScore: hit.graphScore || 0,
                graphRelation: hit.graphRelation === true,
                ...(hit.hierarchyRelation === true ? { hierarchyRelation: true } : {}),
                ...(hit.hierarchyGrounded === true ? { hierarchyGrounded: true } : {}),
                ...(Number(hit.hierarchyScore || 0) > 0 ? {
                    hierarchyScore: hit.hierarchyScore,
                    hierarchyPathText: hit.hierarchyPathText || '',
                    hierarchyReason: hit.hierarchyReason || '',
                    ...(hit.hierarchyExclusive === true ? { hierarchyExclusive: true } : {}),
                } : {}),
                ...(hit.temporalRole || hit.temporalTag || hit.temporalNote ? {
                    ...(hit.temporalRole ? { temporalRole: String(hit.temporalRole) } : {}),
                    ...(hit.temporalTag ? { temporalTag: String(hit.temporalTag) } : {}),
                    ...(hit.temporalNote ? { temporalNote: String(hit.temporalNote) } : {}),
                } : {}),
            });
            continue;
        }
        if (!byId.has(hit.id)) continue;
        const cand = {
            ...byId.get(hit.id),
            ...hit,
            kind: byId.get(hit.id).kind,
            text: byId.get(hit.id).text,
            summary: byId.get(hit.id).summary,
        };
        if (renderScope.validateRecallRecord(cand, { allowRecent: false }).valid) {
            candidates.push(cand);
        }
    }
    return { candidates, restoredAnchorFloor, restoredExplicitBounds };
}

// Epistemic pre-filtering and temporal/perspective guard pipeline stages
// extracted from core/story/features/vector-memory-service.js (`retrieveVectorMemoryHits`).
import {
    applyTemporalSelectionToGroups,
    buildGranularEpistemicState,
    computeForbiddenFloorsForPerspective,
    filterFactsForPerspective,
    filterSummariesForPerspective,
    isAllowedForPerspective,
    redactTextForPerspective,
} from '../temporal/index.js';
import { isRestrictedPerspective, resolvePerspectivePeople } from '../shared/entity-match.js';
import { inheritLiveProseEpistemic } from '../veins/summary-events.js';

/**
 * Computes restricted-perspective scoped facts, forbidden/redacted floor sets,
 * and granular epistemic state before candidate scoring.
 */
export function buildRestrictedSourceScope({
    rawFactsState,
    explicitPov,
    turnScope,
    liveChat,
    summaryOverlay,
}) {
    const rawScopedFacts = turnScope.buildScopedFactsState(rawFactsState);
    const restricted = isRestrictedPerspective(explicitPov);
    const povPeopleInfo = restricted ? resolvePerspectivePeople(rawScopedFacts, explicitPov) : null;
    const prePovPeople = povPeopleInfo?.knownPeople || [];
    const prePovAliases = povPeopleInfo?.povAliases || [];
    const liveForbiddenInfo = restricted
        ? computeForbiddenFloorsForPerspective(liveChat, explicitPov, {
            knownPeople: prePovPeople,
            povAliases: prePovAliases,
            scopedFacts: rawScopedFacts,
            scope: turnScope,
        })
        : { forbiddenFloors: new Set(), redactedFloors: new Map() };
    const liveForbiddenFloors = liveForbiddenInfo.forbiddenFloors;
    const liveRedactedFloors = liveForbiddenInfo.redactedFloors || new Map();
    const liveEpistemicState = restricted
        ? buildGranularEpistemicState({
            chat: liveChat,
            scope: turnScope,
            scopedFacts: rawScopedFacts,
            summaryOverlay: summaryOverlay || null,
            knownPeople: prePovPeople,
        })
        : null;
    const scopedFactsState = restricted
        ? filterFactsForPerspective(rawScopedFacts, explicitPov, {
            forbiddenFloors: liveForbiddenFloors,
            epistemicState: liveEpistemicState,
            chat: liveChat,
            scope: turnScope,
        })
        : rawScopedFacts;
    return {
        rawScopedFacts,
        scopedFactsState,
        prePovPeople,
        prePovAliases,
        liveForbiddenFloors,
        liveRedactedFloors,
        liveEpistemicState,
    };
}

/**
 * Phase 5C + Phase B hard pre-ranking epistemic isolation over recall source records.
 */
export function preFilterRecallRecordsForPerspective({
    recallRecords,
    explicitPov,
    liveForbiddenFloors,
    liveRedactedFloors,
    prePovPeople,
    prePovAliases,
    liveChat,
    rawScopedFacts,
}) {
    if (!isRestrictedPerspective(explicitPov) || !recallRecords.length) {
        return { recallRecords, prePovFilteredCount: 0 };
    }
    const filteredRecords = [];
    let prePovFilteredCount = 0;
    for (let i = 0; i < recallRecords.length; i++) {
        const rec = recallRecords[i];
        if (!rec) continue;
        const flNo = Number(rec.messageId);
        const srcFls = Array.isArray(rec.sourceMessageIds) && rec.sourceMessageIds.length
            ? rec.sourceMessageIds.map(Number).filter(Number.isInteger)
            : (Number.isInteger(flNo) ? [flNo] : []);
        if (!rec.externalImport && !rec.carriedOver && liveForbiddenFloors.size > 0) {
            if ((Number.isInteger(flNo) && liveForbiddenFloors.has(flNo))
                || (srcFls.length > 0 && srcFls.every(f => liveForbiddenFloors.has(f)))) {
                prePovFilteredCount += 1;
                continue;
            }
        }
        if ((rec.isSavedSummary || rec.kind === 'summary' || rec.isFactMilestone || rec.isEventProjection)
            && !rec.externalImport && !rec.carriedOver && liveRedactedFloors.size > 0
            && srcFls.length > 0 && srcFls.every(f => liveForbiddenFloors.has(f) || liveRedactedFloors.has(f))) {
            const checked = filterSummariesForPerspective([rec], explicitPov, {
                knownPeople: prePovPeople,
                povAliases: prePovAliases,
                chat: liveChat,
                forbiddenFloors: liveForbiddenFloors,
                scopedFacts: rawScopedFacts,
            });
            if (!checked.length) {
                prePovFilteredCount += 1;
                continue;
            }
        }
        const recText = String(rec.text || rec.summary || '');
        let extraKnown = Array.isArray(rec.knownBy) ? rec.knownBy : [];
        let extraHidden = Array.isArray(rec.hiddenFrom) ? rec.hiddenFrom : [];
        let extraSecret = Boolean(rec.privacyRestricted);
        if ((rec.isSavedSummary || rec.kind === 'summary' || rec.isEventProjection)
            && !rec.externalImport && !rec.carriedOver
            && Number.isInteger(flNo) && flNo >= 0 && flNo < liveChat.length && liveChat[flNo]?.mes) {
            const proseEp = inheritLiveProseEpistemic(recText, String(liveChat[flNo].mes || ''), prePovPeople);
            if (proseEp.isSecret) {
                extraSecret = true;
                extraKnown = [...new Set([...extraKnown, ...proseEp.knownBy])];
                extraHidden = [...new Set([...extraHidden, ...proseEp.hiddenFrom])];
            }
        }
        const perm = isAllowedForPerspective(
            {
                text: recText,
                speaker: rec.speaker || '',
                knownBy: extraKnown,
                uninformedBy: extraHidden,
                povRestriction: extraSecret
                    ? { secret: true, restrictedTo: extraKnown, hiddenFrom: extraHidden }
                    : null,
            },
            explicitPov,
            { knownPeople: prePovPeople, povAliases: prePovAliases, scopedFacts: rawScopedFacts },
        );
        if (!perm.allowed) {
            prePovFilteredCount += 1;
            continue;
        }
        let nextRec = rec;
        if (perm.redacted && perm.redactedText) {
            nextRec = {
                ...nextRec,
                text: perm.redactedText,
                ...(nextRec.summary ? { summary: perm.redactedText } : {}),
            };
        }
        if (nextRec.title) {
            const tPerm = isAllowedForPerspective({ text: String(nextRec.title) }, explicitPov, {
                knownPeople: prePovPeople,
                povAliases: prePovAliases,
                scopedFacts: rawScopedFacts,
            });
            if (!tPerm.allowed) {
                nextRec = { ...nextRec, title: Number.isInteger(flNo) ? `此前记录 #${flNo}` : '此前记录' };
            } else if (tPerm.redacted && tPerm.redactedText) {
                nextRec = { ...nextRec, title: tPerm.redactedText };
            }
        }
        filteredRecords.push(nextRec);
    }
    return { recallRecords: filteredRecords, prePovFilteredCount };
}

function createTemporalGuardObject({
    activePov,
    forbiddenFloors,
    suppressedFloors,
    knownPeople,
    povAliases,
    rawScopedFacts,
}) {
    return {
        perspective: activePov,
        forbiddenFloors,
        suppressedFloors,
        knownPeople,
        povAliases,
        scopedFacts: rawScopedFacts,
        isFloorAllowed: (flId, meta) => {
            if (forbiddenFloors.has(flId) || suppressedFloors.has(flId)) return false;
            if (!activePov) return true;
            const perm = isAllowedForPerspective(
                { text: meta?.text || '', speaker: meta?.speaker || '' },
                activePov,
                { knownPeople, povAliases, scopedFacts: rawScopedFacts },
            );
            if (!perm.allowed) {
                forbiddenFloors.add(flId);
                return false;
            }
            return true;
        },
        transformFloorText: activePov
            ? (flId, rawText, meta) => {
                if (forbiddenFloors.has(flId)) return '';
                const red = redactTextForPerspective(rawText, activePov, {
                    knownPeople,
                    speaker: meta?.speaker || '',
                    povAliases,
                    scopedFacts: rawScopedFacts,
                });
                if (!red.allowed) {
                    forbiddenFloors.add(flId);
                    return '';
                }
                return red.text;
            }
            : null,
    };
}

function guardCausalPool({ causalPool, activePov, forbiddenFloors, suppressedFloors, knownPeople, povAliases, rawScopedFacts }) {
    if (!causalPool.size || !(activePov || forbiddenFloors.size || suppressedFloors.size)) return;
    for (const [flNo, cand] of [...causalPool.entries()]) {
        if (forbiddenFloors.has(flNo) || suppressedFloors.has(flNo)) {
            causalPool.delete(flNo);
            continue;
        }
        if (activePov) {
            const perm = isAllowedForPerspective(
                { text: cand.bodyText || cand.summaryText || cand.matchedText || '', speaker: cand.speaker || '' },
                activePov,
                { knownPeople, povAliases, scopedFacts: rawScopedFacts },
            );
            if (!perm.allowed) {
                causalPool.delete(flNo);
                forbiddenFloors.add(flNo);
            } else if (perm.redacted && perm.redactedText) {
                causalPool.set(flNo, { ...cand, bodyText: perm.redactedText, ...(cand.summaryText ? { summaryText: perm.redactedText } : {}) });
            }
        }
    }
}

/**
 * Phase 3B temporal selection OR decoupled Phase 3C-0 restricted-POV group & causalPool isolation.
 */
export function applyTemporalAndPerspectiveGuard({
    temporalResolutionEnabled,
    groups,
    recallRecords,
    bodies,
    factsState,
    rawScopedFacts,
    turnScope,
    evidenceQuery,
    effectiveRecentContext,
    explicitPov,
    liveChat,
    liveForbiddenFloors,
    liveEpistemicState,
    prePovPeople,
    prePovAliases,
    prePovFilteredCount,
    causalPool,
    config,
}) {
    let temporalDiagBase = null;
    let temporalGuard = null;
    let temporalLedger = null;
    let nextGroups = groups;

    if (temporalResolutionEnabled) {
        try {
            const temporalRes = applyTemporalSelectionToGroups({
                groups: nextGroups,
                allRecords: recallRecords,
                bodies,
                scopedFacts: factsState,
                scope: turnScope,
                queryText: evidenceQuery,
                recentContext: effectiveRecentContext,
                perspective: explicitPov,
                chat: liveChat,
                forbiddenFloors: liveForbiddenFloors,
                epistemicState: liveEpistemicState,
                config,
            });
            nextGroups = temporalRes.groups;
            temporalLedger = temporalRes.ledger || null;
            temporalDiagBase = temporalRes.diagnostics
                ? {
                    ...temporalRes.diagnostics,
                    perspectiveFilteredCount: Number(temporalRes.diagnostics.perspectiveFilteredCount || 0) + prePovFilteredCount,
                }
                : null;
            const activePov = temporalRes.perspective || null;
            const forbiddenFloors = new Set([...liveForbiddenFloors, ...(temporalRes.forbiddenFloors || [])]);
            const suppressedFloors = temporalRes.suppressedFloors || new Set();
            const guardKnownPeople = [...new Set([...(temporalRes.knownPeople || []), ...(prePovPeople || [])])];
            const guardPovAliases = temporalRes.povAliases?.length ? temporalRes.povAliases : (prePovAliases || []);
            guardCausalPool({
                causalPool,
                activePov,
                forbiddenFloors,
                suppressedFloors,
                knownPeople: guardKnownPeople,
                povAliases: guardPovAliases,
                rawScopedFacts,
            });
            if (activePov || forbiddenFloors.size || suppressedFloors.size) {
                temporalGuard = createTemporalGuardObject({
                    activePov,
                    forbiddenFloors,
                    suppressedFloors,
                    knownPeople: guardKnownPeople,
                    povAliases: guardPovAliases,
                    rawScopedFacts,
                });
            }
        } catch (error) {
            console.warn('[BakemonoMemory] temporal state resolution failed', error);
        }
        return { groups: nextGroups, temporalDiagBase, temporalGuard, temporalLedger, clearTemporalState: false };
    }

    if (isRestrictedPerspective(explicitPov)) {
        const guardKnownPeople = prePovPeople;
        const guardPovAliases = prePovAliases;
        const forbiddenFloors = new Set(liveForbiddenFloors);
        const filteredGroups = [];
        for (let i = 0; i < nextGroups.length; i++) {
            const g = nextGroups[i];
            const fl = Number(g.messageId);
            const srcFls = Array.isArray(g.sourceMessageIds) && g.sourceMessageIds.length
                ? g.sourceMessageIds.map(Number).filter(Number.isInteger)
                : (Number.isInteger(fl) ? [fl] : []);
            if ((Number.isInteger(fl) && forbiddenFloors.has(fl))
                || (srcFls.length > 0 && srcFls.every(f => forbiddenFloors.has(f)))) {
                continue;
            }
            const perm = isAllowedForPerspective(
                { text: g.bodyText || g.summaryText || g.matchedText || g.text || '', speaker: g.speaker || '' },
                explicitPov,
                { knownPeople: guardKnownPeople, povAliases: guardPovAliases, scopedFacts: rawScopedFacts },
            );
            if (!perm.allowed) {
                if (Number.isInteger(fl) && !g.isSavedSummary && !g.isFactMilestone) forbiddenFloors.add(fl);
                continue;
            }
            let nextGroup = g;
            if (perm.redacted && perm.redactedText) {
                nextGroup = { ...g };
                if (nextGroup.bodyText) {
                    const r = redactTextForPerspective(nextGroup.bodyText, explicitPov, { knownPeople: guardKnownPeople, povAliases: guardPovAliases, speaker: nextGroup.speaker || '', scopedFacts: rawScopedFacts });
                    nextGroup.bodyText = r.allowed ? r.text : '';
                }
                if (nextGroup.summaryText) {
                    const r = redactTextForPerspective(nextGroup.summaryText, explicitPov, { knownPeople: guardKnownPeople, povAliases: guardPovAliases, speaker: nextGroup.speaker || '', scopedFacts: rawScopedFacts });
                    nextGroup.summaryText = r.allowed ? r.text : '';
                }
                if (nextGroup.text) {
                    const r = redactTextForPerspective(nextGroup.text, explicitPov, { knownPeople: guardKnownPeople, povAliases: guardPovAliases, speaker: nextGroup.speaker || '', scopedFacts: rawScopedFacts });
                    nextGroup.text = r.allowed ? r.text : '';
                }
                if (!nextGroup.bodyText && !nextGroup.summaryText && !nextGroup.text) {
                    if (Number.isInteger(fl) && !g.isSavedSummary && !g.isFactMilestone) forbiddenFloors.add(fl);
                    continue;
                }
            }
            for (const tk of ['title', 'bodyTitle', 'summaryTitle']) {
                const tv = String(nextGroup[tk] || '').trim();
                if (!tv) continue;
                const tp = isAllowedForPerspective({ text: tv }, explicitPov, { knownPeople: guardKnownPeople, povAliases: guardPovAliases, scopedFacts: rawScopedFacts });
                if (!tp.allowed) {
                    nextGroup = { ...nextGroup, [tk]: Number.isInteger(fl) ? `此前记录 #${fl}` : '此前记录' };
                } else if (tp.redacted && tp.redactedText) {
                    nextGroup = { ...nextGroup, [tk]: tp.redactedText };
                }
            }
            filteredGroups.push(nextGroup);
        }
        nextGroups = filteredGroups;
        const suppressedFloors = new Set();
        guardCausalPool({
            causalPool,
            activePov: explicitPov,
            forbiddenFloors,
            suppressedFloors,
            knownPeople: guardKnownPeople,
            povAliases: guardPovAliases,
            rawScopedFacts,
        });
        temporalGuard = createTemporalGuardObject({
            activePov: explicitPov,
            forbiddenFloors,
            suppressedFloors,
            knownPeople: guardKnownPeople,
            povAliases: guardPovAliases,
            rawScopedFacts,
        });
    }

    return { groups: nextGroups, temporalDiagBase, temporalGuard, temporalLedger, clearTemporalState: true };
}

// Pure post-fusion candidate calibration extracted from retrieveVectorMemoryHits (6D):
// multi-event floor privacy isolation, tight-window recent-stub discount, and origin-timing calibration.
// Zero global chat reads, zero network calls, zero mutable singletons.

const ORIGIN_TIMING_QUERY_RE = /(?:多久|多长时间|从什么时候(?:开始)?|什么时候(?:开始|做|准备|筹备|种|买|写|建|学|认识|见面|定制|制作)|何时(?:开始|种|做|准备|筹备)|准备了多久|做了多久|筹备了多久|\b(?:how\s+long|since\s+when|when\s+did\s+.*\s+(?:start|begin|make|plant|prepare))\b)/i;
const ORIGIN_TEMPORAL_CUE_RE = /(?:深秋|初秋|早春|初春|仲夏|盛夏|初冬|深冬|寒冬|春天|夏天|秋天|冬天|去年|前年|半年前|几个月前|数月前|几周前|数日前|第[0-9一二三四五六七八九十]+[天日周月年]|[0-9一二三四五六七八九十]+月[0-9一二三四五六七八九十]+[日号])/;
const ORIGIN_ACTION_CUE_RE = /(?:亲手|制作|定制|种下|开始|动工|买下|建起|起草|初次|第一次|锻造|打造|缝制|编写)/;
const COMPLETION_OR_AUX_RE = /(?:取回|已取回|归还|交回|完成|结束|协助|帮忙|受托)/;
const VERBATIM_LOCAL_RE = /(?:原话|怎么说的|怎么说来着|复述|一字不差|当时说了什么|那句话|说过什么|原句|原封不动|亲口说|字字|台词|\b(?:exact\s+words|what\s+did\s+[a-z]+\s+say|who\s+said)\b)/i;
const SECRET_LINE_RE = /(?:暗中|私下|偷偷|悄悄|背地里|瞒着|隐瞒|绝不告诉|绝不让|不让.{1,8}(?:知道|知晓)|第四面墙|暗格)/;

export function applyMultiEventPrivacyIsolation(groups, {
    summaryOverlay,
    evidenceQuery = '',
    adaptiveQueryProfile = null,
    temporalGuard = null,
    threshold = 0.4,
}) {
    if (!summaryOverlay?.bySummary) return groups;
    const wantsVerbatimLocal = Boolean(
        adaptiveQueryProfile?.wantsVerbatimQuote
        || VERBATIM_LOCAL_RE.test(evidenceQuery || ''),
    );
    const matchedEventFloors = new Set();
    const matchedEventSummaryHashes = new Set();
    const bestPublicEventByFloor = new Map();
    for (const g of groups) {
        if (!g?.isEventProjection) continue;
        const fls = Array.isArray(g.sourceMessageIds) && g.sourceMessageIds.length
            ? g.sourceMessageIds.map(Number).filter(Number.isInteger)
            : (Number.isInteger(Number(g.messageId)) ? [Number(g.messageId)] : []);
        const gSc = Number(g.rerankScore ?? g.score ?? 0);
        for (const fl of fls) {
            matchedEventFloors.add(fl);
            if (!g.privacyRestricted) {
                const prevBest = bestPublicEventByFloor.get(fl);
                if (!prevBest || gSc > Number(prevBest.rerankScore ?? prevBest.score ?? 0)) {
                    bestPublicEventByFloor.set(fl, g);
                }
            }
        }
        if (g.memoryHash) matchedEventSummaryHashes.add(g.memoryHash);
    }
    if (!matchedEventFloors.size && !matchedEventSummaryHashes.size) return groups;

    const multiEventFloorSet = new Set();
    const multiEventHashSet = new Set();
    const multiEventEntryByFloor = new Map();
    for (const entry of Object.values(summaryOverlay.bySummary)) {
        if (!entry || !Array.isArray(entry.eventIds) || entry.eventIds.length < 2) continue;
        if (entry.summaryHash) multiEventHashSet.add(entry.summaryHash);
        for (const fl of (entry.sourceFloors || [])) {
            if (Number.isInteger(fl)) {
                multiEventFloorSet.add(fl);
                multiEventEntryByFloor.set(fl, entry);
            }
        }
    }

    const bigramSetOf = raw => {
        const norm = String(raw || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
        const s = new Set();
        for (let i = 0; i < norm.length - 1; i += 1) s.add(norm.slice(i, i + 2));
        return s;
    };
    const overlapScore = (setA, setB) => {
        if (!setA.size || !setB.size) return 0;
        let hits = 0;
        for (const g of setA) if (setB.has(g)) hits += 1;
        return hits / Math.min(setA.size, setB.size);
    };
    const isolateMultiEventProse = (bodyText, floorNo) => {
        const winEv = bestPublicEventByFloor.get(floorNo);
        const entry = multiEventEntryByFloor.get(floorNo);
        if (!winEv || !entry || !bodyText) return '';
        const winBi = bigramSetOf(`${winEv.title || ''} ${winEv.text || ''}`);
        const queryBi = bigramSetOf(evidenceQuery || '');
        const siblingEvs = [];
        for (const evId of (entry.eventIds || [])) {
            if (evId === winEv.eventId) continue;
            const ev = summaryOverlay.events?.[evId];
            const src = (ev?.sources || []).find(s => s.summaryKey === entry.summaryKey);
            if (!ev || !src) continue;
            siblingEvs.push({
                privacyRestricted: Boolean(src.privacyRestricted),
                bi: bigramSetOf(`${ev.title || ''} ${src.evidenceSnippet || ev.overview || ''}`),
            });
        }
        const rawParas = String(bodyText).split(/\n+/).map(p => p.trim()).filter(Boolean);
        const units = rawParas.length >= 2
            ? rawParas
            : (String(bodyText).match(/[^。！？!?]+[。！？!?]?/g) || []).map(p => p.trim()).filter(Boolean);
        if (!units.length) return '';
        const kept = [];
        for (const u of units) {
            if (temporalGuard?.transformFloorText) {
                const safeU = temporalGuard.transformFloorText(floorNo, u, { text: u });
                if (!safeU) continue;
            }
            const uBi = bigramSetOf(u);
            const winOv = overlapScore(uBi, winBi);
            const qOv = overlapScore(uBi, queryBi);
            let maxSibOv = 0;
            let maxPrivSibOv = 0;
            for (const sib of siblingEvs) {
                const ov = overlapScore(uBi, sib.bi);
                if (ov > maxSibOv) maxSibOv = ov;
                if (sib.privacyRestricted && ov > maxPrivSibOv) maxPrivSibOv = ov;
            }
            if (maxPrivSibOv > 0.12 && maxPrivSibOv >= winOv * 0.7) continue;
            if (SECRET_LINE_RE.test(u) && !SECRET_LINE_RE.test(winEv.text || '') && maxPrivSibOv > 0) continue;
            if ((winOv >= 0.14 || qOv >= 0.18) && winOv >= maxSibOv * 0.85) {
                kept.push(u);
            }
        }
        return kept.join('\n').trim();
    };

    let nextGroups = [];
    for (const g of groups) {
        if (g?.isEventProjection || g?.isFactMilestone || g?.isDerivedStateChain) {
            nextGroups.push(g);
            continue;
        }
        const fl = Number(g?.messageId);
        if (g?.isSavedSummary && g?.memoryHash && multiEventHashSet.has(g.memoryHash) && matchedEventSummaryHashes.has(g.memoryHash)) {
            continue;
        }
        if (!g?.isSavedSummary && Number.isInteger(fl) && multiEventFloorSet.has(fl) && matchedEventFloors.has(fl)) {
            if (wantsVerbatimLocal && g.bodyText) {
                const isolatedBody = isolateMultiEventProse(g.bodyText, fl);
                if (isolatedBody) {
                    nextGroups.push({
                        ...g,
                        bodyText: isolatedBody,
                        text: isolatedBody,
                        summaryText: '',
                        summaryOnlyMatch: false,
                        multiEventVerbatimIsolated: true,
                    });
                }
            }
            continue;
        }
        nextGroups.push(g);
    }

    const bestPublicBySummary = new Map();
    const publicTermsBySummary = new Map();
    const publicTextBySummary = new Map();
    const minPubScore = Math.min(threshold * 0.7, 0.32);
    for (const g of nextGroups) {
        if (!g?.isEventProjection || !g.summaryKey || g.privacyRestricted) continue;
        const sc = Number(g.rerankScore ?? g.score ?? 0);
        const prev = bestPublicBySummary.get(g.summaryKey) || 0;
        if (sc > prev) {
            bestPublicBySummary.set(g.summaryKey, sc);
            publicTextBySummary.set(g.summaryKey, `${g.title || ''} ${g.text || ''}`.toLowerCase());
        }
        if (sc >= minPubScore) {
            let tSet = publicTermsBySummary.get(g.summaryKey);
            if (!tSet) { tSet = new Set(); publicTermsBySummary.set(g.summaryKey, tSet); }
            for (const t of [...(g.matchedTerms || []), ...(g.matchedKeywords || []), ...(g.matchedPhrases || []), ...(g.entities || [])]) {
                const norm = String(t || '').trim().toLowerCase();
                if (norm.length >= 2) tSet.add(norm);
            }
        }
    }
    if (bestPublicBySummary.size) {
        const qNorm = String(evidenceQuery || '').toLowerCase();
        nextGroups = nextGroups.filter(g => {
            if (!g?.isEventProjection || !g.privacyRestricted || !g.summaryKey) return true;
            const topPub = bestPublicBySummary.get(g.summaryKey) || 0;
            if (topPub < minPubScore) return true;
            const sc = Number(g.rerankScore ?? g.score ?? 0);
            const coveredTerms = publicTermsBySummary.get(g.summaryKey) || new Set();
            const pubText = publicTextBySummary.get(g.summaryKey) || '';
            const hiddenLower = new Set((g.hiddenFrom || []).map(v => String(v || '').toLowerCase()).filter(Boolean));
            const entry = summaryOverlay.bySummary[g.summaryKey];
            const locLower = String(entry?.location || '').toLowerCase();
            const ownTerms = [...(g.matchedTerms || []), ...(g.matchedKeywords || []), ...(g.matchedPhrases || []), ...(g.entities || [])]
                .map(t => String(t || '').trim().toLowerCase())
                .filter(t => t.length >= 2
                    && !coveredTerms.has(t)
                    && !pubText.includes(t)
                    && !hiddenLower.has(t)
                    && (!locLower || !locLower.includes(t)));
            const hasIndependentCue = ownTerms.some(t => qNorm.includes(t) && ![...hiddenLower].some(h => h.includes(t) || t.includes(h)));
            if (hasIndependentCue) return true;
            if (sc > topPub * 1.25 && sc >= threshold) return true;
            return false;
        });
    }
    return nextGroups;
}

export function applyRecentSetupDiscount(groups, { winMsgs, liveChatLen, threshold }) {
    if (!(winMsgs <= 4 && liveChatLen > 14 && groups.length >= 2)) return groups;
    const hasDistantHistorical = groups.some(g => {
        const fl = Number(g?.messageId);
        return !g?.isFactMilestone && Number.isInteger(fl) && (liveChatLen - fl) > 10 && Number(g.rerankScore ?? g.score ?? 0) >= Math.min(threshold * 0.72, 0.32);
    });
    if (!hasDistantHistorical) return groups;
    return groups.map(g => {
        if (!g || g.isSavedSummary || g.isFactMilestone || g.isDerivedStateChain || g.isEventProjection) return g;
        const fl = Number(g.messageId);
        const body = String(g.bodyText || g.text || '').trim();
        if (!Number.isInteger(fl) || (liveChatLen - fl) > 6 || body.length >= 48) return g;
        if (/[「『“"][^「」『』“”"]{3,}[」』”"]/.test(body)) return g;
        const baseSc = Number(g.rerankScore ?? g.score ?? 0);
        const nextSc = Number((baseSc * 0.68).toFixed(4));
        return { ...g, rerankScore: nextSc, score: nextSc, hybridScore: nextSc, recentSetupDiscounted: true };
    });
}

export function applyOriginTimingCalibration(groups, {
    evidenceQuery = '',
    primaryUserQuery = '',
    adaptiveQueryProfile = null,
    queries = [],
    factsState = null,
    turnScope,
    bodies,
    temporalGuard = null,
    recallRecords = [],
    savedFloorSummaries = null,
    threshold = 0.4,
}) {
    const isDurationOrPrepQuery = ORIGIN_TIMING_QUERY_RE.test(evidenceQuery || primaryUserQuery || '');
    const wantsOriginTiming = Boolean(
        adaptiveQueryProfile?.temporalIntent?.primaryIntent === 'origin_state'
        || isDurationOrPrepQuery,
    );
    if (!wantsOriginTiming || !groups.length) {
        return { groups, wantsOriginTiming };
    }
    const next = [...groups];
    const existingFloorSet = new Set(
        next
            .filter(g => !g?.isSavedSummary && !g?.memoryHash && !g?.isFactMilestone && Number.isInteger(Number(g?.messageId)))
            .map(g => Number(g.messageId)),
    );
    const strongFloorSet = new Set(
        next
            .filter(g => !g?.isSavedSummary && !g?.memoryHash && !g?.isFactMilestone
                && Number.isInteger(Number(g?.messageId))
                && Number(g.rerankScore ?? g.score ?? 0) >= Math.min(threshold * 0.72, 0.32))
            .map(g => Number(g.messageId)),
    );
    const cardOriginFloors = new Map();
    const cardsList = Array.isArray(factsState?.cards) ? factsState.cards : [];
    const topicHay = `${evidenceQuery || ''} ${queries.join(' ')}`.toLowerCase();
    for (const card of cardsList) {
        if (!card || card.kind === 'note' || !Array.isArray(card.floors) || card.floors.length < 2) continue;
        const validFloors = [...new Set(card.floors.map(Number).filter(fl => Number.isInteger(fl) && turnScope.isFloorAllowedForRecall(fl) && !turnScope.isFloorRecentVisible(fl)))].sort((a, b) => a - b);
        if (!validFloors.length) continue;
        const hitsCardFloor = validFloors.some(fl => strongFloorSet.has(fl));
        const cardNamed = card.name && topicHay.includes(String(card.name).toLowerCase());
        if (!cardNamed && !(isDurationOrPrepQuery && hitsCardFloor)) continue;
        const minFl = validFloors[0];
        const basePeer = Math.max(
            threshold,
            ...next
                .filter(g => validFloors.includes(Number(g?.messageId)))
                .map(g => Number(g.rerankScore ?? g.score ?? 0)),
        );
        cardOriginFloors.set(minFl, Math.max(cardOriginFloors.get(minFl) || 0, basePeer));
        if (!existingFloorSet.has(minFl)) {
            const body = String(bodies.get(minFl) || '').trim();
            if (!body) continue;
            if (temporalGuard?.isFloorAllowed && !temporalGuard.isFloorAllowed(minFl, { text: body })) continue;
            const rescuedText = temporalGuard?.transformFloorText ? temporalGuard.transformFloorText(minFl, body, {}) : body;
            if (!rescuedText) continue;
            const bodyLower = rescuedText.toLowerCase();
            const sharesAnchor = (card.name && bodyLower.includes(String(card.name).toLowerCase()))
                || next.some(g => validFloors.includes(Number(g?.messageId)) && Number(g.rerankScore ?? g.score ?? 0) >= Math.min(threshold, 0.36));
            if (!sharesAnchor) continue;
            const recMatch = recallRecords.find(r => !r.isSavedSummary && !r.isFactMilestone && Number(r.messageId) === minFl);
            const savedSum = savedFloorSummaries?.get(minFl) || null;
            next.push({
                ...(recMatch || {}),
                id: recMatch?.id || `origin-floor:${minFl}`,
                sourceGroup: `floor:${minFl}`,
                messageId: minFl,
                role: recMatch?.role || 'assistant',
                kind: 'message',
                bodyText: rescuedText,
                bodyTitle: `${recMatch?.role === 'user' ? '用户' : '助手'} #${minFl}`,
                summaryText: String(savedSum?.text || recMatch?.summary || '').trim(),
                summaryTitle: savedSum?.title || `摘要 #${minFl}`,
                text: rescuedText,
                matchedText: rescuedText,
                rerankScore: Number(Math.min(0.95, basePeer).toFixed(4)),
                score: Number(Math.min(0.95, basePeer).toFixed(4)),
                hybridScore: Number(Math.min(0.95, basePeer).toFixed(4)),
                lexicalEvidence: true,
                temporalGrounded: true,
                temporalRole: 'origin',
            });
            existingFloorSet.add(minFl);
        }
    }

    const groundedFloors = next
        .filter(g => !g?.isSavedSummary && !g?.memoryHash && !g?.isFactMilestone && g?.bodyText && Number.isInteger(Number(g.messageId)) && Number(g.rerankScore ?? g.score ?? 0) >= Math.min(threshold * 0.6, 0.25))
        .map(g => Number(g.messageId));
    const minGroundedFloor = groundedFloors.length ? Math.min(...groundedFloors) : null;

    const calibrated = next.map(g => {
        if (!g || g.isSavedSummary || g.memoryHash || g.isFactMilestone || !g.bodyText || g.falsePremiseDowngraded) return g;
        const fl = Number(g.messageId);
        if (!Number.isInteger(fl)) return g;
        const baseSc = Number(g.rerankScore ?? g.score ?? 0);
        const isCardOrigin = cardOriginFloors.has(fl);
        const isGroundedOriginCandidate = isCardOrigin
            || ((g.lexicalEvidence === true || g.vectorEvidence === true) && baseSc >= Math.min(threshold * 0.65, 0.28));
        if (!isGroundedOriginCandidate) return g;
        const body = String(g.bodyText || '');
        const hasTemp = ORIGIN_TEMPORAL_CUE_RE.test(body);
        const hasOriginAct = ORIGIN_ACTION_CUE_RE.test(body);
        const isEarliest = isCardOrigin || (minGroundedFloor !== null && fl === minGroundedFloor);
        const isCompletionOrAux = COMPLETION_OR_AUX_RE.test(body) && !hasTemp && !hasOriginAct;
        const effBase = (isCardOrigin && (hasTemp || hasOriginAct))
            ? Math.max(baseSc, cardOriginFloors.get(fl) || 0)
            : baseSc;
        let delta = 0;
        if (hasTemp && (isEarliest || hasOriginAct)) delta += 0.22;
        else if (isEarliest && hasOriginAct) delta += 0.14;
        else if (hasTemp && isCardOrigin) delta += 0.08;
        if (isCompletionOrAux) delta -= 0.10;
        if (!delta && effBase === baseSc) return g;
        const nextSc = Number(Math.max(0.05, Math.min(0.99, effBase + delta)).toFixed(4));
        return {
            ...g,
            rerankScore: nextSc,
            score: nextSc,
            hybridScore: nextSc,
            ...(delta > 0 ? { lexicalEvidence: true, temporalPriorityBucket: Math.max(Number(g.temporalPriorityBucket || 0), 2), temporalRole: g.temporalRole || 'origin' } : {}),
        };
    });

    return { groups: calibrated, wantsOriginTiming };
}

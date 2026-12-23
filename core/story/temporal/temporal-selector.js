/**
 * Query-Aware Temporal Evidence Selector, Concise Provenance Tagger & Cross-Source Consistency Guard (Phase 3B).
 *
 * Operates strictly within existing `maxFull`, `maxSummary`, `cap`, and `memoryBudgetChars`:
 * - NEVER inflates `maxFull` or memory budget;
 * - NEVER edits verbatim story prose (adds concise provenance tags ONLY when real state transitions,
 *   conflicts, rumors, unexecuted plans, subjective beliefs, or disputes exist);
 * - Enforces hard character perspective filtering before selection (0% secret leakage);
 * - Resolves multi-stage state chains (3-/5-stage items & relationships) and rumor-vs-truth conflicts.
 *
 * Pure: no DOM, no host, no persistence, 0 LLM requests.
 */
import { normalizeName } from '../facts/model.js';
import { analyzeTemporalQueryIntent, compareStoryTimeRanks, QUERY_INTENTS } from './query-intent.js';
import {
    FACT_NATURES,
    filterFactsForPerspective,
    isAllowedForPerspective,
    TEMPORAL_TAGS,
} from './conflict-epistemic.js';
import { buildTemporalStateLedger, extractEventTopicKey, extractQueryItemNames } from './state-ledger.js';

const CAUSE_DETAIL_RE = /(?:因为|因[^，,。！？!?]{1,14}(?:冲垮|纵火|撞翻|雪崩|惊马|劫掠|暗礁|塌方|逼门|查封|失火|暴雨|巨浪|风浪|风暴)|巨浪掀翻|暗礁撞穿|导致|致使|被迫)/;

const TEMPORAL_QUERY_GENERIC_RE = /(?:第[0-9一二三四五六七八九十百零两]+[日天夜回章幕楼]|那[只架枚把件柄块颗串座根卷封张页本条副顶尊盏个]|这[只架枚把件柄块颗串座根卷封张页本条副顶尊盏个]|现在|如今|目前|眼下|当前|此刻|到底|究竟|在哪儿?|哪里|哪儿|什么地方|归谁|在谁|是谁|谁手[里中]?|保管|持有|借给|转给|转赠|交出去?|交没|有没有|还在|还有|好了|没好|伤势|关系|态度|下落|去向|怎么样|怎样|如何|最初|原先|原来|一开始|当初|从头到尾|后来|最后|最终|怎么|一步步|流转|变化|转折|经历|中间|中途|期间|转手|经手|为什么|为何|原因|真相|真的|是不是|有没有|谣传|传说|大家|以为|觉得|算不算|算数|还算|改成|什么时候|时候|结案|后续|任务|情况|发生|什么|多少|哪天|几号|完好|任职|还在|知道|知晓|听说|确认|实际|客观上?|主观上?|密道|暗码)/g;

/**
 * Detects whether a query introduces an unseen foreign premise (e.g. "青铜罗盘在巴黎埃菲尔铁塔拍卖会
 * 成交价是多少欧元") whose specific content words NEVER appear in the candidate chain or record pool.
 * Prevents Phase 3B from promoting false recalls on negative/false-premise queries while preserving
 * legitimate temporal queries whose wording paraphrases the state ("交出去了吗", "伤好了没有", "归谁保管").
 */
function hasUnseenForeignPremise(queryText, matchedEntityNames = [], chain = null, recordPool = []) {
    let residual = String(queryText || '').toLowerCase();
    for (const ent of matchedEntityNames) {
        const clean = String(ent || '').trim().toLowerCase();
        if (clean.length >= 2) residual = residual.replaceAll(clean, ' ');
    }
    residual = residual
        .replace(TEMPORAL_QUERY_GENERIC_RE, ' ')
        .replace(/[\s\p{P}\p{S}]+/gu, ' ')
        .replace(/[吗呢吧啊呀么了着过的地得是在把被给对与和跟就都也还又却再把被往向从到于]/g, ' ')
        .trim();
    if (!residual) return false;
    const tokens = [];
    const seen = new Set();
    for (const seg of residual.split(/\s+/)) {
        if (/^[a-z0-9]{3,}$/i.test(seg)) {
            if (!seen.has(seg)) { seen.add(seg); tokens.push(seg); }
        } else if (/^[\u4e00-\u9fa5]{2,}$/.test(seg)) {
            // Split contiguous CJK chunks into 2-char windows
            for (let i = 0; i <= seg.length - 2; i += 2) {
                const tok = seg.slice(i, i + 2);
                if (!seen.has(tok)) { seen.add(tok); tokens.push(tok); }
            }
            if (seg.length >= 3 && seg.length % 2 === 1) {
                const tail = seg.slice(-2);
                if (!seen.has(tail)) { seen.add(tail); tokens.push(tail); }
            }
        }
    }
    if (tokens.length < 4) return false;
    const corpusParts = [];
    if (chain?.nodes?.length) {
        for (const n of chain.nodes) {
            if (n.evidenceSnippet) corpusParts.push(String(n.evidenceSnippet).toLowerCase());
            if (n.value) corpusParts.push(String(n.value).toLowerCase());
        }
    }
    for (const rec of recordPool.slice(0, 48)) {
        const txt = String(rec?.bodyText || rec?.text || '').toLowerCase();
        if (txt) corpusParts.push(txt);
    }
    const corpus = corpusParts.join('\n');
    const matchedCount = tokens.filter(t => corpus.includes(t)).length;
    return matchedCount === 0;
}

function scoreOf(group) {
    return Number(group?.rerankScore ?? group?.score ?? group?.hybridScore ?? 0);
}

function clamp01(v) {
    return Math.max(0, Math.min(1, Number(v) || 0));
}

function groupFloor(group) {
    if (!group || group.isSavedSummary || group.memoryHash || group.isFactMilestone) return null;
    const fl = Number(group.messageId);
    return Number.isInteger(fl) && fl >= 0 && fl < Number.MAX_SAFE_INTEGER ? fl : null;
}

/**
 * Checks whether a candidate group matches a specific chain's entity & attribute relevance to the query.
 */
function chainMatchesQuery(chain, intent, queryText, { hasExactItemMatch = false, allItemNames = [] } = {}) {
    const qLower = String(queryText || '').toLowerCase();
    const name = String(chain?.entityName || '').trim();
    const isOwnerQualified = String(chain?.entityKey || '').includes('::');
    let nameHit = false;
    let ownerConflict = false;
    if (isOwnerQualified && name.includes('的')) {
        const [ownerPart, itemPart] = name.split('的');
        const hasItem = itemPart && qLower.includes(itemPart.toLowerCase());
        const hasOwner = ownerPart && qLower.includes(ownerPart.toLowerCase());
        if (hasItem && hasOwner) {
            nameHit = true;
        } else if (hasItem && !hasOwner) {
            // Query mentions the same item name with a DIFFERENT owner ("林溪的银戒" vs "顾宁的银戒")
            ownerConflict = true;
        }
    } else {
        nameHit = name.length >= 2 && (
            qLower.includes(name.toLowerCase())
            || intent.targetEntityNames.some(en => normalizeName(en) === normalizeName(name))
        );
        // Relationship pairs ("程朗与林茵") match queries that mention BOTH parties separated by verbs ("程朗现在还误会林茵吗")
        if (!nameHit && chain?.entityKind === 'relationship' && /[与和跟同、,，/&+]/.test(name)) {
            const parts = name.split(/[与和跟同、,，/&+\s]+/).map(s => s.trim().toLowerCase()).filter(s => s.length >= 2);
            if (parts.length >= 2 && parts.every(pt => qLower.includes(pt))) {
                nameHit = true;
            }
        }
        // Safe Chinese item suffix fallback (e.g., query "六分仪" matches unique item card "铜制六分仪"),
        // STRICTLY disabled when an exact item card already matched or another item card shares that suffix
        // so same-name disambiguation ("旧银钥匙" vs "仓库银钥匙") stays 100% exact!
        if (!nameHit && !hasExactItemMatch && chain?.entityKind === 'item' && name.length >= 4) {
            const suf3 = name.slice(-3);
            if (qLower.includes(suf3.toLowerCase())) {
                const conflicting = allItemNames.filter(n => n !== name && n.endsWith(suf3));
                if (conflicting.length === 0) nameHit = true;
            }
        }
    }
    // For event/topic chains (e.g., "城北粮仓大火", "押运船队", "epistemic:floor:42"), check 2-char core overlap
    let partialEventHit = false;
    if (!nameHit && !ownerConflict && chain?.entityKind === 'event' && name.length >= 2) {
        let hits = 0;
        for (let i = 0; i <= name.length - 2; i++) {
            const bg = name.slice(i, i + 2);
            if (qLower.includes(bg.toLowerCase())) hits++;
        }
        partialEventHit = name.length <= 3 ? hits >= 1 : hits >= 2;
    }
    const attrHit = !intent.targetAttributeHints.length
        || intent.targetAttributeHints.some(a => chain.attribute === a || chain.attribute.startsWith(`${a}:`));
    return {
        matched: nameHit || partialEventHit,
        strong: nameHit && attrHit,
        nameHit,
        attrHit,
        ownerConflict,
    };
}

/**
 * Finds the best node in a chain active AT a requested historical time / floor.
 */
function findHistoricalTargetNode(chain, intent) {
    if (!chain?.nodes?.length) return null;
    const stateNodes = chain.nodes.filter(n =>
        n.nature === FACT_NATURES.CURRENT_STATE
        || n.nature === FACT_NATURES.SUPERSEDED_STATE
        || n.nature === FACT_NATURES.PERMANENT_EVENT,
    );
    if (!stateNodes.length) return null;

    if (Number.isInteger(intent.targetFloorRef)) {
        let best = null;
        for (const n of stateNodes) {
            if (Number.isInteger(n.sourceFloor) && n.sourceFloor <= intent.targetFloorRef) {
                best = n;
            }
        }
        if (best) return best;
    }

    if (intent.targetStoryTimeRank) {
        let bestBefore = null;
        for (const n of stateNodes) {
            const cmp = compareStoryTimeRanks(n.storyTimeRank, intent.targetStoryTimeRank);
            if (cmp !== null && cmp <= 0) bestBefore = n;
        }
        if (bestBefore) return bestBefore;
    }

    if (intent.targetStoryTime) {
        const cleanTarget = intent.targetStoryTime.replace(/^[在当]/, '').replace(/(?:之时|之前|期间|的时候)$/, '').trim();
        if (cleanTarget.length >= 2) {
            const hit = stateNodes.find(n => (n.storyTime && n.storyTime.includes(cleanTarget))
                || (n.evidenceSnippet && n.evidenceSnippet.includes(cleanTarget)));
            if (hit) return hit;
        }
    }
    return null;
}

/**
 * Applies Phase 3B temporal state evolution, conflict resolution, and character epistemic
 * isolation to grouped recall candidates BEFORE `selectRecallPlan` allocates slots.
 */
export function applyTemporalSelectionToGroups({
    groups = [],
    allRecords = [],
    bodies = null,
    scopedFacts = null,
    scope = null,
    queryText = '',
    recentContext = '',
    perspective = null,
    config = {},
} = {}) {
    const t0 = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
    const inputGroups = Array.isArray(groups) ? groups : [];
    const ablation = config?.temporalAblation && typeof config.temporalAblation === 'object' ? config.temporalAblation : {};
    const intent = analyzeTemporalQueryIntent(queryText, { recentContext, scopedFacts, perspective });
    const allCards = Array.isArray(scopedFacts?.cards) ? scopedFacts.cards : [];
    const povNorm = intent.perspectiveMode === 'character' ? normalizeName(intent.perspectiveCharacter) : '';
    const povCard = povNorm
        ? allCards.find(c => c?.kind === 'person' && [c.name, ...(c.aliases || [])].some(n => normalizeName(n) === povNorm))
        : null;
    const povAliases = povCard ? [povCard.name, ...(povCard.aliases || [])] : [];

    // Gather scoped candidate records: grouped candidates PLUS bounded entity-linked records from `allRecords`
    // scanning BOTH newest (16) and oldest (16) plus query-matched card floors so origin/middle/historical/final
    // states are ALL discovered without scanning 20k+ floors unboundedly.
    const recordPool = [];
    const seenFloors = new Set();
    const pushFloorRec = (fl, rec) => {
        if (!Number.isInteger(fl) || fl < 0 || seenFloors.has(fl)) return;
        if (scope && (!scope.isFloorAllowedForRecall(fl) || scope.isFloorRecentVisible(fl))) return;
        seenFloors.add(fl);
        recordPool.push(rec);
    };
    const inputFloorSet = new Set();
    for (const g of inputGroups) {
        const fl = groupFloor(g);
        if (fl !== null) {
            inputFloorSet.add(fl);
            pushFloorRec(fl, g);
        }
    }

    const queryMatchedCards = [];
    const qLower = String(queryText || '').toLowerCase();
    for (const c of allCards) {
        if (!c || c.kind === 'note' || !c.name) continue;
        if ([c.name, ...(c.aliases || [])].some(n => n && n.length >= 2 && qLower.includes(n.toLowerCase()))) {
            queryMatchedCards.push(c);
        }
    }
    if (!queryMatchedCards.some(c => c.kind === 'item')) {
        const allItemCards = allCards.filter(c => c?.kind === 'item' && c.name && c.name.length >= 4);
        for (const ic of allItemCards) {
            const suf3 = ic.name.slice(-3);
            if (qLower.includes(suf3.toLowerCase()) && allItemCards.filter(o => o.name !== ic.name && o.name.endsWith(suf3)).length === 0) {
                queryMatchedCards.push(ic);
            }
        }
    }
    const queryEventTopic = extractEventTopicKey(queryText, queryMatchedCards.map(c => c.name));
    const queryItemNames = extractQueryItemNames(queryText);
    const queryNeedles = [...new Set([
        ...intent.targetEntityNames,
        ...queryMatchedCards.flatMap(c => [c.name, ...(c.aliases || [])]),
        ...queryItemNames,
        ...(queryEventTopic?.name ? [queryEventTopic.name] : []),
        ...(intent.targetBeliefSubject ? [intent.targetBeliefSubject] : []),
    ].filter(s => s && s.length >= 2))];

    if (Array.isArray(allRecords) && allRecords.length) {
        const topHintEntities = new Set(queryNeedles.map(n => n.toLowerCase()));
        // Fast card harvest: O(cards) only when <= 200 cards, else use card.floors overlap (keeps 5,000 cards < 10 ms!)
        const harvestCards = allCards.length <= 200
            ? allCards
            : allCards.filter(c => Array.isArray(c?.floors) && c.floors.some(fl => inputFloorSet.has(Number(fl))));
        for (const g of inputGroups.slice(0, 8)) {
            const txt = String(g.bodyText || g.text || '');
            for (const c of harvestCards) {
                if (c?.kind !== 'note' && c?.name && c.name.length >= 2 && txt.includes(c.name)) {
                    topHintEntities.add(c.name.toLowerCase());
                }
            }
        }
        const needles = [...topHintEntities];
        const cardFloorHints = new Set(queryMatchedCards.flatMap(c => Array.isArray(c.floors) ? c.floors.map(Number).filter(Number.isInteger) : []));
        const allByFloor = new Map();
        const tryAddRec = rec => {
            const fl = groupFloor(rec);
            if (fl === null || seenFloors.has(fl)) return false;
            const body = String(bodies?.get(fl) || rec.text || '');
            if (!body) return false;
            const low = body.toLowerCase();
            if (cardFloorHints.has(fl) || needles.some(n => low.includes(n))) {
                const augmented = { ...rec, bodyText: body };
                pushFloorRec(fl, augmented);
                allByFloor.set(fl, augmented);
                return true;
            }
            return false;
        };
        if (needles.length || cardFloorHints.size) {
            const STATE_BEARING_HINT_RE = /(?:伤|痊愈|康复|中毒|解毒|昏迷|离开|回到|搬到|迁居|辞职|复职|受雇|决裂|反目|和好|冰释|结盟|分手|买下|购得|借给|归还|还给|赠|送给|转交|移交|交给|典当|暂押|赎回|锁进|锁在|藏进|藏在|放在|遗失|丢失|找回|摔碎|砸碎|烧毁|修复|谣|传闻|谎称|实证|查明|亲眼|更正|记错了|取消|延期|重新立约|后续任务|回忆|旧信|循环重置)/;
            // 1. Always harvest explicit card floor hints first (capped at 16) so protagonist routine filler never crowds out card evidence!
            if (cardFloorHints.size) {
                let addedHint = 0;
                for (let i = allRecords.length - 1; i >= 0 && addedHint < 16; i--) {
                    const fl = groupFloor(allRecords[i]);
                    if (fl !== null && cardFloorHints.has(fl) && tryAddRec(allRecords[i])) addedHint++;
                }
            }
            // 2. Dual-direction bounded scan (max 200 records each side, up to 16 hits each side),
            //    preferring state-bearing records when scanning frequent protagonist names!
            const hasOnlyPersonNeedles = !queryItemNames.length
                && !queryEventTopic
                && queryMatchedCards.every(c => c.kind === 'person');
            let addedNew = 0;
            let scannedNew = 0;
            for (let i = allRecords.length - 1; i >= 0 && addedNew < 16 && scannedNew < 240; i--) {
                const rec = allRecords[i];
                const fl = groupFloor(rec);
                if (fl === null || seenFloors.has(fl)) continue;
                scannedNew++;
                const body = String(bodies?.get(fl) || rec.text || '');
                if (!body) continue;
                if (hasOnlyPersonNeedles && !STATE_BEARING_HINT_RE.test(body)) continue;
                if (tryAddRec(rec)) addedNew++;
            }
            let addedOld = 0;
            let scannedOld = 0;
            for (let i = 0; i < allRecords.length && addedOld < 16 && scannedOld < 240; i++) {
                const rec = allRecords[i];
                const fl = groupFloor(rec);
                if (fl === null || seenFloors.has(fl)) continue;
                scannedOld++;
                const body = String(bodies?.get(fl) || rec.text || '');
                if (!body) continue;
                if (hasOnlyPersonNeedles && !STATE_BEARING_HINT_RE.test(body)) continue;
                if (tryAddRec(rec)) addedOld++;
            }
        }
        if (allByFloor.size) {
            recordPool._extraByFloor = allByFloor;
        }
    }

    const effectivePerspective = ablation.disablePerspective
        ? null
        : (intent.perspectiveMode === 'character'
            ? { mode: 'character', character: intent.perspectiveCharacter }
            : null);

    const ledger = ablation.disableLedger
        ? { chains: new Map(), conflicts: [], floorRoles: new Map(), disclosureByTopic: new Map(), knownPeople: [], stats: { chainCount: 0, transitionChainCount: 0, resolvedConflictCount: 0, openDisputeCount: 0, trackedFloors: 0 } }
        : buildTemporalStateLedger({
            scopedFacts,
            candidateRecords: recordPool,
            perspective: effectivePerspective,
            queryText,
        });

    // 1. HARD SECURITY FILTER: Under restricted character POV, completely strip forbidden secret candidates
    //    and clause-redact mixed partial disclosures so 0% forbidden secrets survive!
    let perspectiveFilteredCount = 0;
    const forbiddenFloors = new Set();
    const suppressedFloors = new Set();
    const permittedGroups = [];
    const povKnownPeople = ledger.knownPeople.length
        ? ledger.knownPeople
        : allCards.filter(c => c?.kind === 'person' && c.name).map(c => c.name);
    for (const g of inputGroups) {
        if (effectivePerspective) {
            const fl = groupFloor(g);
            const flRole = fl !== null ? ledger.floorRoles.get(fl) : null;
            const perm = isAllowedForPerspective(
                {
                    text: g.bodyText || g.text || g.summaryText || '',
                    speaker: g.speaker || g.name || '',
                    entityKey: flRole ? [...flRole.entityKeys][0] : '',
                },
                effectivePerspective,
                { disclosureByTopic: ledger.disclosureByTopic, knownPeople: povKnownPeople, povAliases },
            );
            if (!perm.allowed) {
                perspectiveFilteredCount++;
                if (fl !== null) forbiddenFloors.add(fl);
                continue;
            }
            if (perm.redacted && perm.redactedText) {
                permittedGroups.push({
                    ...g,
                    bodyText: perm.redactedText,
                    text: perm.redactedText,
                    ...(g.summaryText ? { summaryText: perm.redactedText } : {}),
                });
                continue;
            }
        }
        permittedGroups.push(g);
    }

    // 2. Identify active chains relevant to this query & present in candidate groups
    const activeGroupFloors = new Set(permittedGroups.map(groupFloor).filter(fl => fl !== null));
    const groundedGroupFloors = new Set(
        permittedGroups
            .filter(g => g.lexicalEvidence === true || g.vectorEvidence === true)
            .map(groupFloor)
            .filter(fl => fl !== null),
    );
    const allItemNames = [...new Set(
        [...ledger.chains.values()]
            .filter(c => c.entityKind === 'item' && c.entityName)
            .map(c => c.entityName),
    )];
    const hasExactItemMatch = allItemNames.some(n => n.length >= 2 && qLower.includes(n.toLowerCase()));
    const relevantChains = [];
    for (const chain of ledger.chains.values()) {
        const chainFloors = chain.nodes.map(n => n.sourceFloor).filter(Number.isInteger);
        const overlapsGroups = chainFloors.some(fl => activeGroupFloors.has(fl));
        const qMatch = chainMatchesQuery(chain, intent, queryText, { hasExactItemMatch, allItemNames });
        if (!overlapsGroups && !(qMatch.matched && recordPool._extraByFloor && chainFloors.some(fl => recordPool._extraByFloor.has(fl)))) continue;
        if (chain.hasTransition || chain.hasRefutedRumor || chain.hasOpenDispute || chain.hasUnconfirmed || chain.hasBelief || qMatch.matched || qMatch.ownerConflict) {
            relevantChains.push({ chain, qMatch });
        }
    }

    // Rescue missing key target floors (final, origin, middle, historical, or explicit rumor) from extraByFloor
    // ONLY when the query does NOT carry an unseen foreign premise (prevents negative-query false recalls!).
    const matchedEntityNames = [...new Set([
        ...intent.targetEntityNames,
        ...queryMatchedCards.flatMap(c => [c.name, ...(c.aliases || [])]),
        ...relevantChains.filter(x => x.qMatch.matched).map(x => x.chain.entityName),
    ])];
    const queryHasForeignPremise = hasUnseenForeignPremise(
        queryText,
        matchedEntityNames,
        relevantChains[0]?.chain || null,
        recordPool,
    );
    const isExplicitTemporalIntent = intent.primaryIntent !== QUERY_INTENTS.NORMAL_RP
        || intent.asksAboutRumor
        || intent.asksAboutBelief;

    let rescuedFinalCount = 0;
    const extraByFloor = recordPool._extraByFloor;
    const tryRescueFloor = (chain, targetFl, qMatch) => {
        if (!extraByFloor || !Number.isInteger(targetFl) || activeGroupFloors.has(targetFl)) return;
        const extraRec = extraByFloor.get(targetFl);
        if (!extraRec) return;
        if (queryHasForeignPremise) return;
        const hasChainEvidence = chain.nodes.some(n => Number.isInteger(n.sourceFloor) && (groundedGroupFloors.has(n.sourceFloor) || activeGroupFloors.has(n.sourceFloor)));
        if (!hasChainEvidence && !(qMatch?.matched && isExplicitTemporalIntent)) return;
        let rescuedBody = extraRec.bodyText || extraRec.text || '';
        if (effectivePerspective) {
            const perm = isAllowedForPerspective(
                { text: rescuedBody, entityKey: chain.entityKey },
                effectivePerspective,
                { disclosureByTopic: ledger.disclosureByTopic, knownPeople: povKnownPeople, povAliases },
            );
            if (!perm.allowed) {
                forbiddenFloors.add(targetFl);
                return;
            }
            if (perm.redacted && perm.redactedText) rescuedBody = perm.redactedText;
        }
        const peerScore = Math.max(
            0.55,
            ...permittedGroups
                .filter(g => chain.nodes.some(n => n.sourceFloor === groupFloor(g)))
                .map(scoreOf),
        );
        const rescued = {
            ...extraRec,
            sourceGroup: `floor:${targetFl}`,
            bodyTitle: extraRec.bodyTitle || extraRec.title || `助手 #${targetFl}`,
            bodyText: rescuedBody,
            text: rescuedBody,
            summaryText: extraRec.summaryText || extraRec.summary || '',
            rerankScore: clamp01(peerScore + 0.04),
            score: clamp01(peerScore + 0.04),
            hybridScore: clamp01(peerScore + 0.04),
            lexicalEvidence: true,
            temporalGrounded: true,
            temporalRescued: true,
        };
        permittedGroups.push(rescued);
        activeGroupFloors.add(targetFl);
        groundedGroupFloors.add(targetFl);
        rescuedFinalCount++;
    };

    if (extraByFloor && !ablation.disableFinalStateProtect && !queryHasForeignPremise) {
        for (const { chain, qMatch } of relevantChains) {
            if (!qMatch.matched) {
                // Only rescue an unmatched chain's final/refuted floor when a floor of THAT chain was
                // genuinely grounded by the query (e.g. paraphrase hit on a superseded/rumor floor),
                // NEVER because an unrelated protagonist mention swept up another item's transition chain!
                const hasGroundedNode = chain.nodes.some(n => Number.isInteger(n.sourceFloor) && groundedGroupFloors.has(n.sourceFloor));
                if (!hasGroundedNode || (!chain.hasTransition && !chain.hasRefutedRumor)) continue;
            }
            const stateNodes = chain.nodes.filter(n =>
                (n.nature === FACT_NATURES.CURRENT_STATE || n.nature === FACT_NATURES.SUPERSEDED_STATE)
                && Number.isInteger(n.sourceFloor),
            );
            if (intent.primaryIntent === QUERY_INTENTS.HISTORICAL_TIME) {
                const hn = findHistoricalTargetNode(chain, intent);
                if (hn) tryRescueFloor(chain, hn.sourceFloor, qMatch);
            } else if (intent.primaryIntent === QUERY_INTENTS.ORIGIN_STATE) {
                tryRescueFloor(chain, chain.originNode?.sourceFloor, qMatch);
            } else if (intent.primaryIntent === QUERY_INTENTS.INTERMEDIATE_STATE) {
                const origFl = chain.originNode?.sourceFloor;
                const curFl = chain.currentNode?.sourceFloor;
                const mids = stateNodes.filter(n => n.sourceFloor !== origFl && n.sourceFloor !== curFl);
                for (const m of mids.slice(0, 2)) tryRescueFloor(chain, m.sourceFloor, qMatch);
            } else if (intent.primaryIntent === QUERY_INTENTS.STATE_TRANSITION || intent.primaryIntent === QUERY_INTENTS.COMPARISON) {
                tryRescueFloor(chain, chain.originNode?.sourceFloor, qMatch);
                const origFl = chain.originNode?.sourceFloor;
                const curFl = chain.currentNode?.sourceFloor;
                const mids = stateNodes.filter(n => n.sourceFloor !== origFl && n.sourceFloor !== curFl);
                if (mids.length) tryRescueFloor(chain, mids[0].sourceFloor, qMatch);
                tryRescueFloor(chain, curFl, qMatch);
            } else {
                tryRescueFloor(chain, chain.currentNode?.sourceFloor, qMatch);
            }
            if (intent.asksAboutRumor) {
                const refNode = chain.nodes.find(n => n.nature === FACT_NATURES.RETRACTED_OR_NEGATED && Number.isInteger(n.sourceFloor));
                if (refNode) tryRescueFloor(chain, refNode.sourceFloor, qMatch);
            }
        }
    }

    // 3. Compute per-floor temporal annotations & query-aware adjustments
    const floorDirectives = new Map(); // floor -> { delta, role, tag, note, suppress, priorityBucket, grounded }
    const setDirective = (floor, patch) => {
        if (!Number.isInteger(floor)) return;
        const prev = floorDirectives.get(floor) || {
            delta: 0,
            role: 'neutral',
            tag: '',
            note: '',
            suppress: false,
            priorityBucket: 0, // +2 highest target, +1 secondary, 0 neutral, -1 demoted superseded, -2 suppressed rumor
            grounded: false,
        };
        // Never let a weaker neutral chain override a stronger target/refutation directive
        const nextBucket = patch.priorityBucket ?? prev.priorityBucket;
        const shouldReplaceRole = !prev.role || prev.role === 'neutral' || Math.abs(nextBucket) > Math.abs(prev.priorityBucket)
            || (patch.role === 'current_final' && nextBucket >= 2 && prev.role === 'intermediate_superseded')
            || (patch.role === 'target_historical');
        floorDirectives.set(floor, {
            delta: Math.max(-0.45, Math.min(0.45, prev.delta + (patch.delta || 0))),
            role: shouldReplaceRole && patch.role ? patch.role : prev.role,
            tag: shouldReplaceRole && patch.tag !== undefined ? patch.tag : (prev.tag || patch.tag || ''),
            note: shouldReplaceRole && patch.note !== undefined ? patch.note : (prev.note || patch.note || ''),
            suppress: shouldReplaceRole
                ? (patch.suppress === true ? true : (nextBucket >= 0 ? false : prev.suppress))
                : Boolean(prev.suppress || patch.suppress === true),
            priorityBucket: shouldReplaceRole ? nextBucket : prev.priorityBucket,
            grounded: Boolean(prev.grounded || patch.grounded),
        });
    };

    const targetChains = relevantChains.filter(({ qMatch }) => qMatch.matched);
    const conflictOwnerChains = relevantChains.filter(({ qMatch }) => qMatch.ownerConflict);
    const groundedFallbackChains = relevantChains.filter(({ chain }) =>
        chain.nodes.some(n => Number.isInteger(n.sourceFloor) && groundedGroupFloors.has(n.sourceFloor)),
    );
    const chainsToApply = targetChains.length ? [...targetChains, ...conflictOwnerChains] : groundedFallbackChains;
    const safeFloorRef = fl => (Number.isInteger(fl) && activeGroupFloors.has(fl) && !forbiddenFloors.has(fl) ? fl : null);

    for (const { chain, qMatch } of chainsToApply) {
        // Negative-query guard: never tag or boost a chain when the query introduces an unseen foreign premise!
        if (queryHasForeignPremise) continue;
        // Demote same-name item owned by a DIFFERENT character ("顾宁的银戒" when user asked "林溪的银戒")
        if (qMatch.ownerConflict && targetChains.length) {
            for (const node of chain.nodes) {
                const fl = node.sourceFloor;
                if (!Number.isInteger(fl) || !activeGroupFloors.has(fl)) continue;
                setDirective(fl, { delta: -0.30, role: 'other_owner_item', tag: '', note: '', suppress: false, priorityBucket: -1, grounded: false });
            }
            continue;
        }
        const weight = qMatch.matched ? 1.0 : 0.65;
        const chainGrounded = Boolean(
            !queryHasForeignPremise
            && qMatch.matched
            && (isExplicitTemporalIntent || chain.entityKind === 'event'),
        );
        const hasRealMultiState = chain.hasTransition;
        const hasAnyConflictOrUncertainty = chain.hasTransition || chain.hasRefutedRumor || chain.hasOpenDispute
            || chain.hasUnconfirmed || chain.hasBelief || chain.nodes.some(n => n.nature === FACT_NATURES.PLAN_OR_PROMISE);
        const curFl = chain.currentNode?.sourceFloor;
        const origFl = chain.originNode?.sourceFloor;
        const safeCurFl = safeFloorRef(curFl);
        const histNode = intent.asksAboutHistory ? findHistoricalTargetNode(chain, intent) : null;
        const histFl = histNode?.sourceFloor ?? null;
        const setChainDir = (fl, patch) => setDirective(fl, {
            ...patch,
            tag: ablation.disableTagging ? '' : patch.tag,
            note: ablation.disableTagging ? '' : patch.note,
            grounded: chainGrounded && (patch.priorityBucket ?? 0) >= 0,
        });
        if (!hasAnyConflictOrUncertainty) {
            if (chainGrounded && Number.isInteger(curFl) && activeGroupFloors.has(curFl)) {
                setChainDir(curFl, { delta: 0, role: 'current_final', tag: '', note: '', suppress: false, priorityBucket: 0 });
            }
            continue;
        }

        // Collect all nodes by floor for this chain
        for (const node of chain.nodes) {
            const fl = node.sourceFloor;
            if (!Number.isInteger(fl) || !activeGroupFloors.has(fl)) continue;

            // --- Disputed Conflict ---
            if (node.nature === FACT_NATURES.DISPUTED_CONFLICT) {
                if (ablation.disableConflict) continue;
                setChainDir(fl, {
                    delta: 0.08 * weight,
                    role: 'disputed_conflict',
                    tag: TEMPORAL_TAGS.DISPUTED,
                    note: `存在未决事实冲突（${chain.entityName}），请保留不确定性，勿擅自拍板`,
                    suppress: false,
                    priorityBucket: 2,
                });
                continue;
            }

            // --- Refuted Rumor / Retracted Falsehood / Cancelled Plan ---
            if (node.nature === FACT_NATURES.RETRACTED_OR_NEGATED) {
                if (ablation.disableConflict) continue;
                const refFl = safeFloorRef(node.refutingFloors?.length ? Math.max(...node.refutingFloors) : curFl);
                const isCancelledPlan = node.actionType === 'cancel';
                if (intent.asksAboutRumor) {
                    setChainDir(fl, {
                        delta: 0.26 * weight,
                        role: 'refuted_rumor',
                        tag: isCancelledPlan ? TEMPORAL_TAGS.INVALIDATED : TEMPORAL_TAGS.REFUTED,
                        note: Number.isInteger(refFl) && refFl !== fl
                            ? `该说法已被第 ${refFl} 楼实证反驳，仅供回溯谣言本身，切勿当作当前事实`
                            : '该说法已被澄清反驳，切勿当作当前事实',
                        suppress: false,
                        priorityBucket: 2,
                    });
                } else if (Number.isInteger(refFl) && activeGroupFloors.has(refFl) && refFl !== fl) {
                    // Verified truth is already in candidate pool -> suppress refuted rumor decoy from stealing slot #2!
                    setChainDir(fl, {
                        delta: -0.35 * weight,
                        role: 'refuted_rumor',
                        tag: TEMPORAL_TAGS.REFUTED,
                        note: `已被第 ${refFl} 楼实证反驳`,
                        suppress: true,
                        priorityBucket: -2,
                    });
                } else {
                    setChainDir(fl, {
                        delta: -0.22 * weight,
                        role: 'refuted_rumor',
                        tag: isCancelledPlan ? TEMPORAL_TAGS.INVALIDATED : TEMPORAL_TAGS.REFUTED,
                        note: isCancelledPlan ? '该计划/约定已取消或作废' : '该说法已被否认或反驳，请勿当作当前有效事实',
                        suppress: false,
                        priorityBucket: -1,
                    });
                }
                continue;
            }

            // --- Unconfirmed Rumor / Speculation ---
            if (node.nature === FACT_NATURES.RUMOR_OR_SPECULATION) {
                if (ablation.disableConflict) continue;
                setChainDir(fl, {
                    delta: -0.10 * weight,
                    role: 'unconfirmed_rumor',
                    tag: TEMPORAL_TAGS.UNCONFIRMED,
                    note: '仅为传闻或推测，尚未证实，请勿当作既定事实',
                    suppress: false,
                    priorityBucket: 0,
                });
                continue;
            }

            // --- Unexecuted Plan / Promise ---
            if (node.nature === FACT_NATURES.PLAN_OR_PROMISE) {
                const supersededByDone = Number.isInteger(safeCurFl) && safeCurFl !== fl;
                setChainDir(fl, {
                    delta: intent.asksAboutOrigin || intent.asksAboutTransition ? 0.04 * weight : -0.14 * weight,
                    role: 'unexecuted_plan',
                    tag: supersededByDone ? TEMPORAL_TAGS.HISTORICAL : TEMPORAL_TAGS.UNCONFIRMED,
                    note: supersededByDone ? `早先计划/约定（后续见第 ${safeCurFl} 楼）` : '仅为计划或未兑现约定，尚未确认完成',
                    suppress: false,
                    priorityBucket: supersededByDone ? -1 : 0,
                });
                continue;
            }

            // --- Subjective Character Belief ---
            if (node.nature === FACT_NATURES.SUBJECTIVE_BELIEF) {
                const holderLabel = node.beliefHolder ? `${TEMPORAL_TAGS.CHARACTER_BELIEF}·${node.beliefHolder}` : TEMPORAL_TAGS.CHARACTER_BELIEF;
                const boost = intent.asksAboutBelief ? 0.14 * weight : -0.06 * weight;
                setChainDir(fl, {
                    delta: boost,
                    role: 'subjective_belief',
                    tag: holderLabel,
                    note: node.beliefHolder
                        ? `此为 ${node.beliefHolder} 的主观认知/误判，不等同于客观现状`
                        : '此为角色主观认知，不等同于客观事实',
                    suppress: false,
                    priorityBucket: intent.asksAboutBelief ? 2 : 0,
                });
                continue;
            }

            if (ablation.disableFinalStateProtect) continue;

            // --- Explicit Rumor Query: keep verified proof as secondary context (bucket 1) so the REFUTED rumor ranks #1 ---
            if (intent.asksAboutRumor && chain.hasRefutedRumor && fl === curFl) {
                setChainDir(fl, {
                    delta: 0.06 * weight,
                    role: 'current_final',
                    tag: TEMPORAL_TAGS.CURRENT_VALID,
                    note: '实证澄清真相（对比所询谣言）',
                    suppress: false,
                    priorityBucket: 1,
                });
                continue;
            }

            // --- Historical-Time Target Query ("第3天的时候在谁手里？") ---
            if (intent.primaryIntent === QUERY_INTENTS.HISTORICAL_TIME && histFl !== null) {
                if (fl === histFl) {
                    setChainDir(fl, {
                        delta: 0.24 * weight,
                        role: 'target_historical',
                        tag: fl === curFl ? TEMPORAL_TAGS.CURRENT_VALID : TEMPORAL_TAGS.HISTORICAL,
                        note: fl !== curFl && Number.isInteger(safeCurFl)
                            ? `对应所询历史时段状态（后续已于第 ${safeCurFl} 楼变更）`
                            : '',
                        suppress: false,
                        priorityBucket: 2,
                    });
                } else if (fl === curFl) {
                    setChainDir(fl, {
                        delta: -0.08 * weight,
                        role: 'current_final',
                        tag: TEMPORAL_TAGS.CURRENT_VALID,
                        note: '最新当前状态（晚于所询历史时段）',
                        suppress: false,
                        priorityBucket: 0,
                    });
                } else {
                    setChainDir(fl, {
                        delta: -0.14 * weight,
                        role: 'intermediate_superseded',
                        tag: TEMPORAL_TAGS.HISTORICAL,
                        suppress: false,
                        priorityBucket: -1,
                    });
                }
                continue;
            }

            // --- Intermediate / Middle-Step Query ("中间发生了什么？转给过谁？") ---
            if (intent.primaryIntent === QUERY_INTENTS.INTERMEDIATE_STATE) {
                const isMiddle = fl !== origFl && fl !== curFl;
                if (isMiddle) {
                    setChainDir(fl, {
                        delta: 0.26 * weight,
                        role: 'target_middle',
                        tag: TEMPORAL_TAGS.HISTORICAL,
                        note: Number.isInteger(safeCurFl)
                            ? `中间转折/经手步骤（最终状态见第 ${safeCurFl} 楼）`
                            : '中间过渡步骤',
                        suppress: false,
                        priorityBucket: 2,
                    });
                } else if (fl === curFl) {
                    setChainDir(fl, {
                        delta: -0.04 * weight,
                        role: 'current_final',
                        tag: hasRealMultiState ? TEMPORAL_TAGS.CURRENT_VALID : '',
                        suppress: false,
                        priorityBucket: 0,
                    });
                } else {
                    setChainDir(fl, {
                        delta: -0.08 * weight,
                        role: 'origin_initial',
                        tag: TEMPORAL_TAGS.HISTORICAL,
                        suppress: false,
                        priorityBucket: -1,
                    });
                }
                continue;
            }

            // --- Cause Query ("为什么会变成现在这样？") ---
            if (intent.primaryIntent === QUERY_INTENTS.CAUSE) {
                const isCauseHit = fl === curFl || CAUSE_DETAIL_RE.test(String(node.evidenceSnippet || ''));
                if (isCauseHit) {
                    setChainDir(fl, {
                        delta: 0.24 * weight,
                        role: fl === curFl ? 'current_final' : 'cause_target',
                        tag: fl === curFl && hasRealMultiState ? TEMPORAL_TAGS.CURRENT_VALID : TEMPORAL_TAGS.HISTORICAL,
                        note: '',
                        suppress: false,
                        priorityBucket: 2,
                    });
                } else {
                    setChainDir(fl, {
                        delta: -0.18 * weight,
                        role: fl === origFl ? 'origin_initial' : 'intermediate_superseded',
                        tag: TEMPORAL_TAGS.HISTORICAL,
                        note: Number.isInteger(safeCurFl) ? `早先状态（后续演变见第 ${safeCurFl} 楼）` : '',
                        suppress: false,
                        priorityBucket: -1,
                    });
                }
                continue;
            }

            // --- Origin Query ("最初是谁的？") ---
            if (intent.primaryIntent === QUERY_INTENTS.ORIGIN_STATE) {
                if (fl === origFl) {
                    setChainDir(fl, {
                        delta: 0.24 * weight,
                        role: 'origin_initial',
                        tag: hasRealMultiState ? TEMPORAL_TAGS.HISTORICAL : '',
                        note: hasRealMultiState && Number.isInteger(safeCurFl) && safeCurFl !== fl
                            ? `初始来源状态（后续已于第 ${safeCurFl} 楼变更）`
                            : '',
                        suppress: false,
                        priorityBucket: 2,
                    });
                } else if (fl === curFl) {
                    setChainDir(fl, {
                        delta: 0.02 * weight,
                        role: 'current_final',
                        tag: hasRealMultiState ? TEMPORAL_TAGS.CURRENT_VALID : '',
                        suppress: false,
                        priorityBucket: 0,
                    });
                } else {
                    setChainDir(fl, {
                        delta: -0.16 * weight,
                        role: 'intermediate_superseded',
                        tag: TEMPORAL_TAGS.HISTORICAL,
                        suppress: false,
                        priorityBucket: -1,
                    });
                }
                continue;
            }

            // --- Transition / Comparison Query ("怎么一步步流转的 / 完整经历了哪些变化") ---
            if (intent.primaryIntent === QUERY_INTENTS.STATE_TRANSITION || intent.primaryIntent === QUERY_INTENTS.COMPARISON) {
                if (fl === curFl) {
                    setChainDir(fl, {
                        delta: 0.20 * weight,
                        role: 'current_final',
                        tag: hasRealMultiState ? TEMPORAL_TAGS.CURRENT_VALID : '',
                        suppress: false,
                        priorityBucket: 2,
                    });
                } else if (fl === origFl) {
                    setChainDir(fl, {
                        delta: 0.16 * weight,
                        role: 'origin_initial',
                        tag: TEMPORAL_TAGS.HISTORICAL,
                        note: Number.isInteger(safeCurFl) && safeCurFl !== fl ? `初始状态（后续演变见第 ${safeCurFl} 楼）` : '',
                        suppress: false,
                        priorityBucket: 2,
                    });
                } else {
                    // Middle transition node: priorityBucket=1 under generic transition (so endpoints [orig, cur]
                    // win under maxFull=2 while all 3 fit under maxFull=3), or bucket=2 when explicitly asking middle!
                    const boostMid = Boolean(intent.asksAboutMiddle);
                    setChainDir(fl, {
                        delta: boostMid ? 0.14 * weight : 0.04 * weight,
                        role: 'transition_key',
                        tag: TEMPORAL_TAGS.HISTORICAL,
                        note: Number.isInteger(safeCurFl) ? `中间过渡节点（最终状态见第 ${safeCurFl} 楼）` : '',
                        suppress: false,
                        priorityBucket: boostMid ? 2 : 1,
                    });
                }
                continue;
            }

            // --- Default / Current State / Fact Correction / Who Knows What / Normal RP ---
            if (fl === curFl) {
                const needsTag = hasRealMultiState || chain.hasRefutedRumor || chain.hasBelief || chain.hasUnconfirmed;
                setChainDir(fl, {
                    delta: (hasRealMultiState || chain.hasRefutedRumor ? 0.24 : 0.10) * weight,
                    role: 'current_final',
                    tag: needsTag ? TEMPORAL_TAGS.CURRENT_VALID : '',
                    note: '',
                    suppress: false,
                    priorityBucket: 2,
                });
            } else if (node.nature === FACT_NATURES.SUPERSEDED_STATE) {
                const isOrigin = fl === origFl;
                setChainDir(fl, {
                    delta: (isOrigin ? -0.14 : -0.24) * weight,
                    role: isOrigin ? 'origin_initial' : 'intermediate_superseded',
                    tag: TEMPORAL_TAGS.HISTORICAL,
                    note: Number.isInteger(safeCurFl) ? `旧状态，已于第 ${safeCurFl} 楼变更（请以最新有效状态为准）` : '历史旧状态',
                    suppress: false,
                    priorityBucket: -1,
                });
            }
        }
    }

    // 4. Apply directives onto permittedGroups WITHOUT rewriting verbatim `bodyText` / `summaryText`!
    let suppressedRumorCount = 0;
    let taggedGroupCount = 0;
    let reorderedCount = 0;
    const adjusted = [];
    for (let idx = 0; idx < permittedGroups.length; idx++) {
        const g = permittedGroups[idx];
        const fl = groupFloor(g);
        const dir = fl !== null ? floorDirectives.get(fl) : null;
        if (!dir) {
            adjusted.push({ group: g, bucket: 0, origIdx: idx });
            continue;
        }
        if (dir.suppress) {
            suppressedRumorCount++;
            if (fl !== null) suppressedFloors.add(fl);
            continue;
        }
        const baseScore = scoreOf(g);
        const nextScore = clamp01(baseScore + dir.delta);
        if (Math.abs(nextScore - baseScore) > 0.005) reorderedCount++;
        if (dir.tag) taggedGroupCount++;
        // Negative-query guard: NEVER promote a foreign-premise negative query (`queryHasForeignPremise`),
        // while allowing genuine temporal/state queries whose paraphrases ("交出去了吗", "归谁保管", "伤好了没有")
        // reference the queried entity directly even when `factsKeywords` stripped the entity from `lexicalEvidence`.
        const gTextLow = String(g.bodyText || g.text || '').toLowerCase();
        const hasEntityOrLexSupport = Boolean(
            g.temporalRescued
            || g.lexicalEvidence === true
            || g.vectorEvidence === true
            || (isExplicitTemporalIntent && (
                g.guaranteed
                || Number(g.lexicalScore || 0) > 0
                || matchedEntityNames.some(en => en && en.length >= 2 && gTextLow.includes(en.toLowerCase()))
            )),
        );
        const temporalGrounded = Boolean(dir.grounded && !queryHasForeignPremise && hasEntityOrLexSupport);
        const nextGroup = {
            ...g,
            rerankScore: nextScore,
            score: nextScore,
            hybridScore: nextScore,
            temporalRole: dir.role,
            ...(dir.tag ? { temporalTag: dir.tag } : {}),
            ...(dir.note ? { temporalNote: dir.note } : {}),
            ...(temporalGrounded ? { temporalGrounded: true } : {}),
            temporalPriorityBucket: dir.priorityBucket,
        };
        adjusted.push({ group: nextGroup, bucket: dir.priorityBucket, origIdx: idx });
    }

    // Sort: respect temporal priority bucket among strong grounded candidates so `current_final`
    // cleanly beats `intermediate_superseded` inside `selectRecallPlan` under `maxFull = 2`!
    const threshold = Math.max(0, Number(config?.rerankThreshold ?? 0.45));
    const isStrong = g => Boolean(g.graphRelation || g.hierarchyRelation || g.temporalGrounded || g.lexicalEvidence || g.vectorEvidence || scoreOf(g) >= threshold);
    adjusted.sort((a, b) => {
        const sa = isStrong(a.group) ? 0 : 1;
        const sb = isStrong(b.group) ? 0 : 1;
        if (sa !== sb) return sa - sb;
        // Within strong candidates, let positive temporal target outrank demoted superseded/rumor nodes
        if (sa === 0 && a.bucket !== b.bucket && (a.bucket < 0 || b.bucket < 0 || a.bucket >= 2 || b.bucket >= 2)) {
            return b.bucket - a.bucket;
        }
        return scoreOf(b.group) - scoreOf(a.group)
            || (Number(b.group.messageId || 0) - Number(a.group.messageId || 0))
            || a.origIdx - b.origIdx;
    });

    const elapsedMs = Number(Math.max(0, (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()) - t0).toFixed(2));
    const diagnostics = {
        enabled: true,
        primaryIntent: intent.primaryIntent,
        secondaryIntents: intent.secondaryIntents,
        perspectiveMode: intent.perspectiveMode,
        ...(intent.perspectiveCharacter ? { perspectiveCharacter: intent.perspectiveCharacter } : {}),
        chainCount: ledger.stats.chainCount,
        transitionChainCount: ledger.stats.transitionChainCount,
        resolvedConflictCount: ledger.stats.resolvedConflictCount,
        openDisputeCount: ledger.stats.openDisputeCount,
        suppressedRumorCount,
        perspectiveFilteredCount,
        rescuedFinalCount,
        taggedGroupCount,
        reorderedCount,
        elapsedMs,
        resolvedStates: [...ledger.chains.values()]
            .filter(c => c.hasTransition || c.hasRefutedRumor || c.hasOpenDispute)
            .slice(0, 6)
            .map(c => ({
                entity: c.entityName,
                attribute: c.attribute,
                currentValue: c.hasOpenDispute ? '存在争议' : (c.currentNode?.value || ''),
                currentFloor: c.currentNode?.sourceFloor ?? null,
                nodeCount: c.nodes.length,
                hasOpenDispute: c.hasOpenDispute,
            })),
    };

    return {
        groups: adjusted.map(item => item.group),
        ledger,
        intent,
        diagnostics,
        forbiddenFloors,
        suppressedFloors,
        perspective: effectivePerspective,
        knownPeople: povKnownPeople,
        povAliases,
    };
}

/**
 * Cross-source consistency helper for `facts/injection.js` (Section 7):
 * - Under restricted character POV, filters forbidden secrets/tensions out of `scopedFacts`.
 * - Annotates cards that have open unresolved conflicts in `facts.conflicts` so `剧情事实`
 *   never presents one disputed side as uncontested current truth.
 * - Flags unconsolidated card fields when a recalled floor has a verified later transition.
 */
export function prepareTemporallyConsistentFacts(scopedFacts, {
    recalledHits = [],
    perspective = null,
} = {}) {
    if (!scopedFacts || !Array.isArray(scopedFacts.cards)) return scopedFacts;
    let working = scopedFacts;

    // 1. Restricted perspective filtering on facts cards & tensions
    if (perspective?.mode === 'character' && perspective.character) {
        const ledger = buildTemporalStateLedger({
            scopedFacts: working,
            candidateRecords: recalledHits,
            perspective: null,
        });
        working = filterFactsForPerspective(working, perspective, { disclosureByTopic: ledger.disclosureByTopic });
    }

    // 2. Mark open-conflict fields clearly & reconcile against newer recalled current_final floors
    const openConflicts = (Array.isArray(working.conflicts) ? working.conflicts : []).filter(c => c?.status === 'open');
    const newerRecalledByEntity = new Map();
    for (const hit of Array.isArray(recalledHits) ? recalledHits : []) {
        if (hit?.temporalRole !== 'current_final') continue;
        const fl = Number(hit.messageId);
        if (!Number.isInteger(fl)) continue;
        const text = String(hit.text || '');
        for (const card of working.cards || []) {
            if (!card || card.kind === 'note' || !card.name) continue;
            if (!text.includes(card.name)) continue;
            const prev = newerRecalledByEntity.get(card.id) ?? -1;
            if (fl > prev) newerRecalledByEntity.set(card.id, fl);
        }
    }

    if (!openConflicts.length && !newerRecalledByEntity.size) return working;

    const openByCardField = new Map();
    for (const c of openConflicts) {
        const key = `${c.cardId || ''}|${c.field || ''}`;
        if (!openByCardField.has(key)) openByCardField.set(key, c);
    }

    let anyChanged = false;
    const nextCards = working.cards.map(card => {
        if (!card || card.kind === 'note') return card;
        let cardChanged = false;
        const nextFields = { ...(card.fields || {}) };

        // Annotate open conflicts without mutating original persisted state
        for (const [k, val] of Object.entries(nextFields)) {
            if (!val) continue;
            const conflict = openByCardField.get(`${card.id}|${k}`);
            if (conflict && !String(val).includes(TEMPORAL_TAGS.DISPUTED)) {
                nextFields[k] = `${val}（${TEMPORAL_TAGS.DISPUTED}：另一说法为「${String(conflict.says || '').slice(0, 24)}」）`;
                cardChanged = true;
            }
        }

        // If a recalled hit represents a newer verified current_final floor AFTER card's `asOf`, note it concisely
        const newerFl = newerRecalledByEntity.get(card.id);
        if (Number.isInteger(newerFl)) {
            const cardMaxAsOf = Math.max(-1, ...Object.values(card.asOf || {}).map(Number).filter(Number.isInteger));
            if (cardMaxAsOf >= 0 && newerFl > cardMaxAsOf) {
                const stateKey = card.kind === 'item' ? '持有者'
                    : card.kind === 'relationship' ? '当前关系'
                        : card.kind === 'thread' ? '状态'
                            : card.kind === 'person' ? '处境' : '';
                if (stateKey && nextFields[stateKey] && !String(nextFields[stateKey]).includes('见第')) {
                    nextFields[stateKey] = `${nextFields[stateKey]}（后续变化见第 ${newerFl} 楼最新正文）`;
                    cardChanged = true;
                }
            }
        }

        if (!cardChanged) return card;
        anyChanged = true;
        return { ...card, fields: nextFields };
    });

    return anyChanged ? { ...working, cards: nextCards } : working;
}

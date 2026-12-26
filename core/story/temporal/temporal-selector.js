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
import { normalizeChineseWeekdays } from '../shared/text.js';
import { isRestrictedPerspective, resolvePerspectivePeople } from '../shared/entity-match.js';
import { analyzeTemporalQueryIntent, compareStoryTimeRanks, QUERY_INTENTS } from './query-intent.js';
import {
    computeForbiddenFloorsForPerspective,
    FACT_NATURES,
    filterFactsForPerspective,
    isAllowedForPerspective,
    TEMPORAL_TAGS,
} from './conflict-epistemic.js';
import {
    buildQuestAndWishLedger,
    buildTemporalStateLedger,
    extractEventTopicKey,
    extractProseParticipants,
    extractProseStateObservations,
    extractQueryItemNames,
    extractQuestStepNeedles,
} from './state-ledger.js';

const CAUSE_DETAIL_RE = /(?:因为|因[^，,。！？!?]{1,14}(?:冲垮|纵火|撞翻|雪崩|惊马|劫掠|暗礁|塌方|逼门|查封|失火|暴雨|巨浪|风浪|风暴)|巨浪掀翻|暗礁撞穿|导致|致使|被迫)/;

const PURE_APPOINTMENT_INQUIRY_RE = /^(?:那(?:场|回|次|个)?|这(?:场|回|次|个)?|之前|早先|原本|原先|原来|最初|目前|现在|如今)?(?:说好|定好|约好|约|约定)?(?:的|在)?(?:那(?:场|回|次|个)?)?(?:碰头|会面|见面|约定)?(?:原本|原先|原来|最初|现在|目前)?(?:约(?:的|在|了)?|定(?:的|在|了)?)?(?:几点|几时|什么时候|什么时间|什么地方|哪里|哪儿|哪天|周[一二三四五六日天]|算不算|还算数|作数|还能照旧|能照旧|照旧|怎么算|还有约|还有效|还去)(?:吗|呢|啊|呀)?[？?！!。…\s]*$/;

function isPureAppointmentInquiry(queryText = '') {
    const clean = normalizeChineseWeekdays(queryText).replace(/\s+/g, '').trim();
    return Boolean(clean && clean.length <= 24 && PURE_APPOINTMENT_INQUIRY_RE.test(clean));
}

const TEMPORAL_QUERY_GENERIC_RE = /(?:第[0-9一二三四五六七八九十百零两]+[日天夜回章幕楼]|那[只架枚把件柄块颗串座根卷封张页本条副顶尊盏个次场回]|这[只架枚把件柄块颗串座根卷封张页本条副顶尊盏个次场回]|现在|如今|目前|眼下|当前|此刻|到底|究竟|在哪儿?|哪里|哪儿|什么地方|归谁|在谁|是谁|谁手[里中]?|保管|持有|收着|借给|转给|转赠|交出去?|交没|有没有|还在|还有|好了|没好|伤势|关系|态度|下落|去向|怎么样|怎样|如何|最初|原先|原本|原来|一开始|当初|从头到尾|后来|最后|最终|怎么|一步步|流转|变化|转折|经历|中间|中途|期间|转手|经手|为什么|为何|原因|真相|真的|是不是|有没有|谣传|传说|大家|以为|觉得|算不算|算数|作数|照旧|还算|改成|什么时候|时候|结案|后续|任务|情况|发生|什么|多少|哪天|几号|完好|任职|还在|知道|知晓|听说|确认|实际|客观上?|主观上?|密道|暗码|小玩意儿?|玩意儿?|物件|东西|挂件)/g;

/**
 * Detects whether a query introduces an unseen foreign premise (e.g. "青铜罗盘在巴黎埃菲尔铁塔拍卖会
 * 成交价是多少欧元") whose specific content words NEVER appear in the candidate chain or record pool.
 * Prevents Phase 3B from promoting false recalls on negative/false-premise queries while preserving
 * legitimate temporal queries whose wording paraphrases the state ("交出去了吗", "伤好了没有", "归谁保管").
 */
function hasUnseenForeignPremise(queryText, matchedEntityNames = [], chain = null, recordPool = []) {
    let residual = normalizeChineseWeekdays(queryText).toLowerCase();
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
    const corpus = normalizeChineseWeekdays(corpusParts.join('\n'));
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
function chainMatchesQuery(chain, intent, queryText, { hasExactItemMatch = false, allItemNames = [], uniqueTimeCueCount = null, uniqueThreadChain = false, matchedCardNames = [], queryExplicitPeople = [], threadParticipantsByCardId = null } = {}) {
    const qLower = String(queryText || '').toLowerCase();
    const qWeekNorm = normalizeChineseWeekdays(queryText).toLowerCase();
    const name = String(chain?.entityName || '').trim();
    const isOwnerQualified = String(chain?.entityKey || '').includes('::');
    let nameHit = false;
    let ownerConflict = false;
    let participantConflict = false;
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
            || matchedCardNames.some(en => normalizeName(en) === normalizeName(name))
        );
        // Relationship pairs ("程朗与林茵") match queries that mention BOTH parties separated by verbs ("程朗现在还误会林茵吗")
        if (!nameHit && chain?.entityKind === 'relationship' && /[与和跟同、,，/&+]/.test(name)) {
            const parts = name.split(/[与和跟同、,，/&+\s]+/).map(s => s.trim().toLowerCase()).filter(s => s.length >= 2);
            if (parts.length >= 2 && parts.every(pt => qLower.includes(pt))) {
                nameHit = true;
            }
        }
        // Thread/promise chains ("沈桥与许晴的约定" / "碰头约定") match when participants appear in query,
        // when query asks about an appointment and hits non-ambiguous place/time cues from the chain's nodes,
        // or when a pure appointment inquiry ("原先约的几点？") targets the single unambiguous active thread.
        // Strictly reject matching by shared place/time when the query explicitly names disjoint participants!
        if (chain?.entityKind === 'thread') {
            const cardId = String(chain?.entityKey || '').startsWith('thread:') ? String(chain.entityKey).slice('thread:'.length) : '';
            const cardParts = cardId && threadParticipantsByCardId instanceof Map ? (threadParticipantsByCardId.get(cardId) || []) : [];
            const chainParts = [...new Set([
                ...(chain.nodes || []).flatMap(n => Array.isArray(n?.participants) ? n.participants : []),
                ...cardParts,
            ])].map(s => String(s || '').trim().toLowerCase()).filter(s => s.length >= 2);
            const chainPartNormSet = new Set(chainParts.map(normalizeName));
            const partHits = chainParts.filter(pt => qLower.includes(pt));
            const hasDisjointQueryPeople = Boolean(
                chainPartNormSet.size > 0
                && partHits.length === 0
                && Array.isArray(queryExplicitPeople)
                && queryExplicitPeople.some(p => p && !chainPartNormSet.has(normalizeName(p))),
            );
            if (hasDisjointQueryPeople && !qLower.includes(name.toLowerCase())) {
                participantConflict = true;
                nameHit = false;
            } else if (!nameHit) {
                if (chainParts.length >= 2 && chainParts.every(pt => qLower.includes(pt))) {
                    nameHit = true;
                } else if (!hasDisjointQueryPeople && /(?:约(?:定|好|的|在)|定好|碰头|会面|见面|喝茶|改期|改到|取消|算不算|算数|作数|照旧|原来|原先|原本|最初|现在|改过几次)/.test(queryText)) {
                    const placeHits = [...new Set((chain.nodes || []).flatMap(n => Array.isArray(n?.places) ? n.places : []))]
                        .filter(pl => pl && pl.length >= 2 && qLower.includes(pl.toLowerCase()));
                    const timeHits = [...new Set((chain.nodes || []).flatMap(n => Array.isArray(n?.timeCues) ? n.timeCues : []))]
                        .filter(tm => tm && tm.length >= 2 && qWeekNorm.includes(normalizeChineseWeekdays(tm).toLowerCase()));
                    const hasUniqueTimeHit = Boolean(
                        timeHits.length >= 1
                        && uniqueTimeCueCount instanceof Map
                        && timeHits.some(tm => uniqueTimeCueCount.get(normalizeChineseWeekdays(tm).toLowerCase()) === 1),
                    );
                    if ((partHits.length >= 1 && (placeHits.length >= 1 || timeHits.length >= 1))
                        || (placeHits.length >= 1 && timeHits.length >= 1)
                        || hasUniqueTimeHit
                        || (uniqueThreadChain && intent.targetAttributeHints.includes('promise') && isPureAppointmentInquiry(queryText))) {
                        nameHit = true;
                    }
                }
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
        participantConflict,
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
    chat = null,
    forbiddenFloors: precomputedForbiddenFloors = null,
    epistemicState = null,
    config = {},
} = {}) {
    const t0 = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
    const inputGroups = Array.isArray(groups) ? groups : [];
    const ablation = config?.temporalAblation && typeof config.temporalAblation === 'object' ? config.temporalAblation : {};
    const intent = analyzeTemporalQueryIntent(queryText, { recentContext, scopedFacts, perspective });
    const allCards = Array.isArray(scopedFacts?.cards) ? scopedFacts.cards : [];
    const effectivePerspectiveInit = ablation.disablePerspective
        ? null
        : (isRestrictedPerspective(perspective)
            ? perspective
            : (intent.perspectiveMode === 'character'
                ? { mode: 'character', character: intent.perspectiveCharacter }
                : null));
    const povPeopleInfo = effectivePerspectiveInit ? resolvePerspectivePeople(scopedFacts, effectivePerspectiveInit) : null;
    const povAliases = povPeopleInfo?.povAliases || [];

    // Gather scoped candidate records: grouped candidates PLUS bounded entity-linked records from `allRecords`
    // scanning BOTH newest (16) and oldest (16) plus query-matched card floors so origin/middle/historical/final
    // states are ALL discovered without scanning 20k+ floors unboundedly.
    const recordPool = [];
    const seenFloors = new Set();
    const resolveLiveSwipeKey = (fl, rec) => {
        if (rec?.swipeKey) return String(rec.swipeKey);
        if (!scope || !Number.isInteger(fl) || fl < 0) return '';
        const info = scope.sourceMessagesByFloor instanceof Map
            ? scope.sourceMessagesByFloor.get(fl)
            : (typeof scope.getFloorInfo === 'function' ? scope.getFloorInfo(fl) : null);
        return String(info?.variantKey || '');
    };
    const pushFloorRec = (fl, rec) => {
        if (!Number.isInteger(fl) || fl < 0 || seenFloors.has(fl)) return;
        if (scope && (!scope.isFloorAllowedForRecall(fl) || scope.isFloorRecentVisible(fl))) return;
        seenFloors.add(fl);
        const liveVariant = resolveLiveSwipeKey(fl, rec);
        recordPool.push(liveVariant && !rec?.swipeKey ? { ...rec, swipeKey: liveVariant } : rec);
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
    if (!queryMatchedCards.some(c => c.kind === 'thread')
        && intent.targetAttributeHints.includes('promise')
        && isPureAppointmentInquiry(queryText)) {
        const activeThreads = allCards.filter(c => c?.kind === 'thread' && c.status !== 'archived' && Array.isArray(c.floors) && c.floors.length > 0);
        if (activeThreads.length === 1) {
            queryMatchedCards.push(activeThreads[0]);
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
        const knownPeopleHint = [...new Set(
            allCards.filter(c => c?.kind === 'person').flatMap(c => [c.name, ...(c.aliases || [])]).map(s => String(s || '').trim()).filter(s => s.length >= 2),
        )];
        let minPromiseAnchorFloor = Infinity;
        const promiseFollowupNeedles = new Set();
        const INDIRECT_ITEM_QUERY_RE = /(?:由谁收着|由谁保管|在谁手里|在谁那|归谁|谁收着|谁拿着|谁保管|是谁的|小玩意|物件|东西|挂件|那件|那把|那枚|那块|那只|刻(?:着|有|了)[^，,。！？!?\n]{1,12}的那个|带(?:着|有)[^，,。！？!?\n]{1,12}的那个|印(?:着|有)[^，,。！？!?\n]{1,12}的那个|画(?:着|有)[^，,。！？!?\n]{1,12}的那个)/;
        const NON_ITEM_REFERENT_RE = /(?:那个|那座|那处|那条|那片)(?:山洞|洞口|入口|出口|地方|村子|镇子|城|巷|街|路|桥|屋|房|楼|院|店|铺|谷|山|河|湖|海|岛|人|家伙|晚上|夜晚|白天|时候|事情|案件|消息|传闻)/;
        const NON_ITEM_INTENT_RE = /(?:原话|原句|后半句|下半句|前半句|上一句|怎么说的|怎么说来着|约在|约定|会面|碰头|见面|哪个组织|什么组织|知道.{0,12}吗|知不知)/;
        const topHitTextCombined = inputGroups.slice(0, 4).map(g => String(g?.bodyText || g?.text || '')).join('\n').toLowerCase();
        const knownCardItemNames = new Set(allCards.filter(c => c?.kind === 'item' && c?.name).map(c => normalizeName(c.name)));
        const hasSpecificTrackedQueryItem = queryItemNames.some(qItem => {
            const qn = normalizeName(qItem);
            if (!qn) return false;
            if (knownCardItemNames.has(qn)) return true;
            return topHitTextCombined.includes(qItem.toLowerCase());
        });
        const isIndirectItemFeatureQuery = Boolean(
            !hasSpecificTrackedQueryItem
            && INDIRECT_ITEM_QUERY_RE.test(queryText)
            && !NON_ITEM_REFERENT_RE.test(queryText)
            && !NON_ITEM_INTENT_RE.test(queryText)
            && intent.primaryIntent !== QUERY_INTENTS.WHO_KNOWS_WHAT,
        );
        const featureResolvedItemCounts = new Map();
        const addFeatureItem = rawItem => {
            if (!isIndirectItemFeatureQuery) return;
            const clean = String(rawItem || '').trim();
            if (clean.length < 2 || clean.length > 8) return;
            featureResolvedItemCounts.set(clean, (featureResolvedItemCounts.get(clean) || 0) + 1);
            topHintEntities.add(clean.toLowerCase());
        };
        for (let gi = 0; gi < Math.min(8, inputGroups.length); gi++) {
            const g = inputGroups[gi];
            const txt = String(g.bodyText || g.text || '');
            for (const c of harvestCards) {
                if (c?.kind !== 'note' && c?.name && c.name.length >= 2 && txt.includes(c.name)) {
                    topHintEntities.add(c.name.toLowerCase());
                    if (c.kind === 'item' && gi < 4 && g.lexicalEvidence) addFeatureItem(c.name);
                }
            }
            // Lightweight O(1)-cached extraction on top candidate floors so pure-prose appointments,
            // feature-identified items (C-01: "刻有三道横线的那个" -> 铜哨 -> 码头转交给许晴),
            // and multi-step quest steps (C-06: 铜钥匙 -> 第2楼已取到钥匙) ALL follow forward successors!
            const gFl = groupFloor(g);
            if (gFl !== null && txt) {
                const probeObs = extractProseStateObservations(gFl, txt, {
                    knownCards: harvestCards,
                    knownPeople: knownPeopleHint,
                    swipeKey: resolveLiveSwipeKey(gFl, g),
                });
                const isTopFeatureHit = gi < 4 && (g.lexicalEvidence === true || g.vectorEvidence === true || scoreOf(g) >= 0.35);
                for (const ob of probeObs) {
                    if (ob.attribute === 'promise' || ob.entityKind === 'thread') {
                        if (gFl < minPromiseAnchorFloor) minPromiseAnchorFloor = gFl;
                        for (const p of ob.participants || []) {
                            if (p && p.length >= 2) {
                                topHintEntities.add(p.toLowerCase());
                                promiseFollowupNeedles.add(p.toLowerCase());
                            }
                        }
                        for (const pl of ob.places || []) {
                            if (pl && pl.length >= 2) {
                                topHintEntities.add(pl.toLowerCase());
                                promiseFollowupNeedles.add(pl.toLowerCase());
                            }
                        }
                    } else if (isTopFeatureHit && ob.entityKind === 'item' && ob.entityName) {
                        addFeatureItem(ob.entityName);
                    }
                }
                if (isTopFeatureHit && !hasSpecificTrackedQueryItem) {
                    for (const itemName of extractQueryItemNames(txt)) {
                        addFeatureItem(itemName);
                    }
                }
                if (gi < 4) {
                    for (const stepNeedle of extractQuestStepNeedles(txt)) {
                        topHintEntities.add(stepNeedle.toLowerCase());
                    }
                }
            }
        }
        recordPool._featureResolvedItemCounts = featureResolvedItemCounts;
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
            const STATE_BEARING_HINT_RE = /(?:伤|痊愈|康复|中毒|解毒|昏迷|离开|回到|搬到|迁居|辞职|复职|受雇|决裂|反目|和好|冰释|结盟|分手|买下|购得|借给|归还|还给|赠|送给|转交|移交|交给|典当|暂押|赎回|锁进|锁在|藏进|藏在|放在|遗失|丢失|找回|摔碎|砸碎|烧毁|修复|谣|传闻|谎称|实证|查明|亲眼|更正|记错了|取消|作废|延期|推迟|改期|改到|改在|改至|改为|换到|移到|提前到|重新立约|后续任务|约定|相约|碰头|会面|回忆|旧信|循环重置)/;
            // 1. Always harvest explicit card floor hints first (capped at 16) so protagonist routine filler never crowds out card evidence!
            if (cardFloorHints.size) {
                let addedHint = 0;
                for (let i = allRecords.length - 1; i >= 0 && addedHint < 16; i--) {
                    const fl = groupFloor(allRecords[i]);
                    if (fl !== null && cardFloorHints.has(fl) && tryAddRec(allRecords[i])) addedHint++;
                }
            }
            // 1b. Bounded forward successor follow-up for matched appointment/promise anchors (strictly after anchor floor, max 240 scanned / 16 added)
            if (Number.isFinite(minPromiseAnchorFloor) && promiseFollowupNeedles.size) {
                const fwdNeedles = [...promiseFollowupNeedles];
                let addedFwd = 0;
                let scannedFwd = 0;
                for (let i = 0; i < allRecords.length && addedFwd < 16 && scannedFwd < 240; i++) {
                    const rec = allRecords[i];
                    const fl = groupFloor(rec);
                    if (fl === null || fl <= minPromiseAnchorFloor || seenFloors.has(fl)) continue;
                    scannedFwd++;
                    const body = String(bodies?.get(fl) || rec.text || '');
                    if (!body || !STATE_BEARING_HINT_RE.test(body)) continue;
                    const low = body.toLowerCase();
                    if (fwdNeedles.some(n => low.includes(n)) && tryAddRec(rec)) addedFwd++;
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

    const effectivePerspective = effectivePerspectiveInit;

    const ledger = ablation.disableLedger
        ? { chains: new Map(), conflicts: [], floorRoles: new Map(), disclosureByTopic: new Map(), knownPeople: [], stats: { chainCount: 0, transitionChainCount: 0, resolvedConflictCount: 0, openDisputeCount: 0, trackedFloors: 0 } }
        : buildTemporalStateLedger({
            scopedFacts,
            candidateRecords: recordPool,
            perspective: effectivePerspective,
            queryText,
        });

    // 1. HARD SECURITY FILTER: Under ANY restricted POV (`character`, `group_intersection`, `public_only`),
    //    seed `forbiddenFloors` from live prose (closing synonym-paraphrase leaks), strip forbidden secret
    //    candidates, sanitize secret titles, and clause-redact mixed partial disclosures!
    let perspectiveFilteredCount = 0;
    const forbiddenFloors = new Set(precomputedForbiddenFloors instanceof Set ? precomputedForbiddenFloors : []);
    const suppressedFloors = new Set();
    const permittedGroups = [];
    const povKnownPeople = ledger.knownPeople.length
        ? ledger.knownPeople
        : (povPeopleInfo?.knownPeople?.length ? povPeopleInfo.knownPeople : allCards.filter(c => c?.kind === 'person' && c.name).map(c => c.name));
    if (effectivePerspective && Array.isArray(chat) && chat.length && !precomputedForbiddenFloors) {
        const liveComputed = computeForbiddenFloorsForPerspective(chat, effectivePerspective, {
            knownPeople: povKnownPeople,
            povAliases,
            scopedFacts,
            scope,
        });
        for (const fl of liveComputed.forbiddenFloors) forbiddenFloors.add(fl);
    }
    const sanitizeHitTitle = (g, fl) => {
        if (!effectivePerspective) return g;
        let next = g;
        for (const tk of ['title', 'bodyTitle', 'summaryTitle']) {
            const tv = String(next[tk] || '').trim();
            if (!tv) continue;
            const tp = isAllowedForPerspective({ text: tv }, effectivePerspective, {
                disclosureByTopic: ledger.disclosureByTopic,
                knownPeople: povKnownPeople,
                povAliases,
                scopedFacts,
            });
            if (!tp.allowed) {
                next = { ...next, [tk]: Number.isInteger(fl) ? `此前记录 #${fl}` : '此前记录' };
            } else if (tp.redacted && tp.redactedText) {
                next = { ...next, [tk]: tp.redactedText };
            }
        }
        return next;
    };
    for (const g of inputGroups) {
        if (effectivePerspective) {
            const fl = groupFloor(g);
            const srcFls = Array.isArray(g.sourceMessageIds) && g.sourceMessageIds.length
                ? g.sourceMessageIds.map(Number).filter(Number.isInteger)
                : (fl !== null ? [fl] : []);
            if ((fl !== null && forbiddenFloors.has(fl)) || (srcFls.length > 0 && srcFls.every(f => forbiddenFloors.has(f)))) {
                perspectiveFilteredCount++;
                continue;
            }
            const flRole = fl !== null ? ledger.floorRoles.get(fl) : null;
            const perm = isAllowedForPerspective(
                {
                    text: g.bodyText || g.text || g.summaryText || '',
                    speaker: g.speaker || g.name || '',
                    entityKey: flRole ? [...flRole.entityKeys][0] : '',
                },
                effectivePerspective,
                { disclosureByTopic: ledger.disclosureByTopic, knownPeople: povKnownPeople, povAliases, scopedFacts },
            );
            if (!perm.allowed) {
                perspectiveFilteredCount++;
                if (fl !== null) forbiddenFloors.add(fl);
                continue;
            }
            if (perm.redacted && perm.redactedText) {
                permittedGroups.push(sanitizeHitTitle({
                    ...g,
                    bodyText: perm.redactedText,
                    text: perm.redactedText,
                    ...(g.summaryText ? { summaryText: perm.redactedText } : {}),
                }, fl));
                continue;
            }
            permittedGroups.push(sanitizeHitTitle(g, fl));
            continue;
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
    const threadEntityKeys = new Set();
    const uniqueTimeCueCount = new Map();
    const seenTimeCueEntity = new Map();
    for (const c of ledger.chains.values()) {
        if (c.entityKind !== 'thread') continue;
        threadEntityKeys.add(c.entityKey);
        for (const n of c.nodes || []) {
            for (const tm of n?.timeCues || []) {
                const normTm = normalizeChineseWeekdays(tm).toLowerCase();
                if (!normTm || normTm.length < 2) continue;
                let set = seenTimeCueEntity.get(normTm);
                if (!set) { set = new Set(); seenTimeCueEntity.set(normTm, set); }
                set.add(c.entityKey);
            }
        }
    }
    for (const [tm, set] of seenTimeCueEntity.entries()) {
        uniqueTimeCueCount.set(tm, set.size);
    }
    const uniqueThreadChain = threadEntityKeys.size === 1;
    const threadParticipantsByCardId = new Map();
    const allKnownPeopleForQuery = new Set(povKnownPeople.filter(p => p && p.length >= 2));
    for (const c of allCards) {
        if (!c || c.kind !== 'thread' || !c.id) continue;
        const rawP = [c.fields?.['参与者'], c.fields?.['人物'], c.fields?.['涉及人物']].filter(Boolean).join('、');
        const list = [...new Set(rawP.split(/[与和跟同、,，/&+；;\s]+/).map(s => s.trim()).filter(s => s.length >= 2))];
        if (list.length) {
            threadParticipantsByCardId.set(c.id, list);
            for (const p of list) allKnownPeopleForQuery.add(p);
        }
    }
    for (const c of ledger.chains.values()) {
        if (c.entityKind !== 'thread') continue;
        for (const n of c.nodes || []) {
            for (const p of n?.participants || []) {
                if (p && p.length >= 2) allKnownPeopleForQuery.add(p);
            }
        }
    }
    const queryExplicitPeople = extractProseParticipants(queryText, [...allKnownPeopleForQuery], { includeQueryPairs: true });
    const matchedCardNames = queryMatchedCards.map(c => c?.name).filter(Boolean);

    // Phase C (C-01): Feature-to-Entity Disambiguation.
    // When a descriptive/feature query ("刻有三道横线的那个，如今由谁收着？") does not literally name the item,
    // check if top lexically-grounded hits uniquely resolve a single tracked item chain (`铜哨` without competing `银哨`).
    // Strictly refuses to guess when 2+ distinct tracked item chains tie equally!
    let featureResolvedEntity = '';
    let featureAmbiguousItems = [];
    if (!hasExactItemMatch && recordPool._featureResolvedItemCounts instanceof Map && recordPool._featureResolvedItemCounts.size > 0) {
        const allFeatureItems = [...recordPool._featureResolvedItemCounts.entries()]
            .sort((a, b) => b[1] - a[1]);
        const trackedItemSet = new Set(allItemNames.map(normalizeName));
        const rankedItems = allFeatureItems.filter(([name]) => trackedItemSet.has(normalizeName(name)));
        if (rankedItems.length === 1) {
            featureResolvedEntity = rankedItems[0][0];
            if (!matchedCardNames.includes(featureResolvedEntity)) matchedCardNames.push(featureResolvedEntity);
        } else if (rankedItems.length >= 2) {
            if (rankedItems[0][1] > rankedItems[1][1]) {
                featureResolvedEntity = rankedItems[0][0];
                if (!matchedCardNames.includes(featureResolvedEntity)) matchedCardNames.push(featureResolvedEntity);
            } else {
                featureAmbiguousItems = rankedItems.filter(([, cnt]) => cnt === rankedItems[0][1]).map(([name]) => name);
            }
        } else if (allFeatureItems.length >= 2 && allFeatureItems[0][1] === allFeatureItems[1][1]) {
            featureAmbiguousItems = allFeatureItems
                .filter(([, cnt]) => cnt === allFeatureItems[0][1])
                .map(([name]) => name);
        }
    }

    const relevantChains = [];
    for (const chain of ledger.chains.values()) {
        const chainFloors = chain.nodes.map(n => n.sourceFloor).filter(Number.isInteger);
        const overlapsGroups = chainFloors.some(fl => activeGroupFloors.has(fl));
        const qMatch = chainMatchesQuery(chain, intent, queryText, {
            hasExactItemMatch,
            allItemNames,
            uniqueTimeCueCount,
            uniqueThreadChain,
            matchedCardNames,
            queryExplicitPeople,
            threadParticipantsByCardId,
        });
        if (!overlapsGroups && !(qMatch.matched && recordPool._extraByFloor && chainFloors.some(fl => recordPool._extraByFloor.has(fl)))) continue;
        if (chain.hasTransition || chain.hasRefutedRumor || chain.hasOpenDispute || chain.hasUnconfirmed || chain.hasBelief || qMatch.matched || qMatch.ownerConflict || qMatch.participantConflict) {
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
    const queryHasForeignPremise = !featureResolvedEntity && hasUnseenForeignPremise(
        queryText,
        matchedEntityNames,
        relevantChains[0]?.chain || null,
        recordPool,
    );
    const isExplicitTemporalIntent = intent.primaryIntent !== QUERY_INTENTS.NORMAL_RP
        || intent.asksAboutRumor
        || intent.asksAboutBelief;

    let rescuedFinalCount = 0;
    const successorLinks = [];
    const seenSuccessorKeys = new Set();
    const recordSuccessorLink = link => {
        const key = `${link.entity}|${link.fromFloor ?? ''}|${link.toFloor ?? ''}|${link.relation}`;
        if (seenSuccessorKeys.has(key)) return;
        seenSuccessorKeys.add(key);
        successorLinks.push(link);
    };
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
            if (forbiddenFloors.has(targetFl)) {
                recordSuccessorLink({
                    entity: chain.entityName,
                    fromFloor: chain.originNode?.sourceFloor ?? null,
                    toFloor: targetFl,
                    relation: chain.isCancelled ? 'cancel' : (chain.attribute === 'promise' ? 'reschedule' : 'supersede'),
                    rescued: false,
                    perspectiveBlocked: true,
                });
                return;
            }
            const perm = isAllowedForPerspective(
                { text: rescuedBody, entityKey: chain.entityKey },
                effectivePerspective,
                { disclosureByTopic: ledger.disclosureByTopic, knownPeople: povKnownPeople, povAliases, scopedFacts },
            );
            if (!perm.allowed) {
                forbiddenFloors.add(targetFl);
                recordSuccessorLink({
                    entity: chain.entityName,
                    fromFloor: chain.originNode?.sourceFloor ?? null,
                    toFloor: targetFl,
                    relation: chain.isCancelled ? 'cancel' : (chain.attribute === 'promise' ? 'reschedule' : 'supersede'),
                    rescued: false,
                    perspectiveBlocked: true,
                });
                return;
            }
            if (perm.redacted && perm.redactedText) rescuedBody = perm.redactedText;
        }
        const entityNorm = String(chain.entityName || '').trim();
        const isFeatureMatchedChain = Boolean(entityNorm.length >= 2 && featureResolvedEntity && normalizeName(featureResolvedEntity) === normalizeName(entityNorm));
        const peerScore = Math.max(
            0.55,
            ...permittedGroups
                .filter(g => chain.nodes.some(n => n.sourceFloor === groupFloor(g))
                    || (isFeatureMatchedChain && String(g.bodyText || g.text || '').includes(entityNorm)))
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
        recordSuccessorLink({
            entity: chain.entityName,
            fromFloor: chain.originNode?.sourceFloor ?? null,
            toFloor: targetFl,
            relation: chain.isCancelled ? 'cancel' : (chain.attribute === 'promise' ? 'reschedule' : 'supersede'),
            rescued: true,
            perspectiveBlocked: false,
        });
    };

        if (extraByFloor && !ablation.disableFinalStateProtect && !queryHasForeignPremise) {
        for (const { chain, qMatch } of relevantChains) {
            if (qMatch.participantConflict) continue;
            if (!qMatch.matched) {
                // Only rescue an unmatched chain's final/refuted floor when a floor of THAT chain was
                // genuinely grounded by the query (e.g. paraphrase hit on a superseded/rumor floor),
                // NEVER because an unrelated protagonist mention swept up another item's transition chain!
                const hasGroundedNode = chain.nodes.some(n => Number.isInteger(n.sourceFloor) && groundedGroupFloors.has(n.sourceFloor));
                if (!hasGroundedNode || (!chain.hasTransition && !chain.isCancelled && !chain.hasRefutedRumor)) continue;
            }
            const stateNodes = chain.nodes.filter(n =>
                (n.nature === FACT_NATURES.CURRENT_STATE
                    || n.nature === FACT_NATURES.SUPERSEDED_STATE
                    || n.isTerminalCancel === true
                    || (n.attribute === 'promise' && n.nature === FACT_NATURES.PLAN_OR_PROMISE))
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
                for (const m of mids.slice(0, 2)) tryRescueFloor(chain, m.sourceFloor, qMatch);
                tryRescueFloor(chain, curFl, qMatch);
            } else {
                tryRescueFloor(chain, chain.currentNode?.sourceFloor, qMatch);
            }
            if (intent.asksAboutRumor) {
                const refNode = chain.nodes.find(n => n.nature === FACT_NATURES.RETRACTED_OR_NEGATED && !n.isTerminalCancel && Number.isInteger(n.sourceFloor));
                if (refNode) tryRescueFloor(chain, refNode.sourceFloor, qMatch);
            }
        }
    }

    // Phase C (C-06): Multi-Step Quest Progress & Unfulfilled Wish Re-Encounter Rescue (pure local, 0 LLM).
    // When re-encountering a quest giver or wish holder (even in pure prose without facts cards),
    // rescue completed-step floors alongside the quest origin floor and emit a concise progress summary
    // separating `in_progress` vs `completed` vs `expired` (NEVER inventing deadlines or closing after 1 step!).
    const questLedger = buildQuestAndWishLedger(recordPool, {
        knownPeople: [...allKnownPeopleForQuery],
        perspective: effectivePerspective,
        scopedFacts,
        forbiddenFloors,
    });
    const questReminderGroups = [];
    if ((questLedger.quests.length > 0 || questLedger.wishes.length > 0) && !queryHasForeignPremise) {
        const sceneProbe = `${queryText || ''} ${recentContext || ''}`;
        const activeQuests = questLedger.quests.filter(q =>
            q.status === 'in_progress'
            && (q.participants.some(p => p && sceneProbe.includes(p))
                || (q.questGiver && sceneProbe.includes(q.questGiver))
                || activeGroupFloors.has(q.originFloor)),
        );
        const activeWishes = questLedger.wishes.filter(w =>
            !w.fulfilled
            && (w.participants.some(p => p && sceneProbe.includes(p))
                || (w.holder && sceneProbe.includes(w.holder))
                || activeGroupFloors.has(w.originFloor)),
        );
        const rescueQuestFloor = fl => {
            if (!Number.isInteger(fl) || activeGroupFloors.has(fl) || forbiddenFloors.has(fl)) return;
            const rec = extraByFloor?.get(fl);
            if (!rec) return;
            let body = rec.bodyText || rec.text || '';
            if (effectivePerspective) {
                const perm = isAllowedForPerspective({ text: body }, effectivePerspective, {
                    disclosureByTopic: ledger.disclosureByTopic,
                    knownPeople: povKnownPeople,
                    povAliases,
                    scopedFacts,
                });
                if (!perm.allowed) { forbiddenFloors.add(fl); return; }
                if (perm.redacted && perm.redactedText) body = perm.redactedText;
            }
            const baseSc = Math.max(0.56, ...permittedGroups.map(scoreOf));
            permittedGroups.push({
                ...rec,
                sourceGroup: `floor:${fl}`,
                bodyTitle: rec.bodyTitle || rec.title || `助手 #${fl}`,
                bodyText: body,
                text: body,
                summaryText: rec.summaryText || rec.summary || '',
                rerankScore: clamp01(baseSc),
                score: clamp01(baseSc),
                hybridScore: clamp01(baseSc),
                lexicalEvidence: true,
                temporalGrounded: true,
                temporalRescued: true,
            });
            activeGroupFloors.add(fl);
            groundedGroupFloors.add(fl);
            rescuedFinalCount += 1;
        };
        const attachedWishIds = new Set();
        for (const q of activeQuests.slice(0, 2)) {
            rescueQuestFloor(q.originFloor);
            const doneSteps = q.steps.filter(s => s.completed);
            const todoSteps = q.steps.filter(s => !s.completed);
            for (const ds of doneSteps) rescueQuestFloor(ds.completedFloor);
            const matchedWishes = activeWishes.filter(w =>
                w.originFloor === q.originFloor || (q.questGiver && w.holder === q.questGiver),
            );
            for (const w of matchedWishes) attachedWishIds.add(w.id);
            const parts = [];
            parts.push(`委托/任务进度（${q.questGiver || '未竟事项'} · 状态：进行中，已完成 ${doneSteps.length}/${q.steps.length} 步）`);
            if (q.motivation) {
                parts.push(`起因/目标：${q.motivation}`);
            }
            if (doneSteps.length) {
                parts.push(`已完成：${doneSteps.map(s => `${s.text}（第${s.completedFloor + 1}楼）`).join('、')}`);
            }
            if (todoSteps.length) {
                parts.push(`未完成下一步：${todoSteps.map(s => s.text).join(' → ')}`);
            }
            if (matchedWishes.length) {
                parts.push(`另记未达成心愿：${matchedWishes.map(w => w.text).join('；')}`);
            }
            parts.push(q.hasExplicitDeadline ? `期限：${q.explicitDeadline}` : '无明确期限记录，未过期');
            const summaryLine = `[整理摘要·未竟事项进度，非角色原话] ${parts.join('；')}`;
            questReminderGroups.push({
                id: `quest_progress:${q.id}`,
                sourceGroup: `quest_progress:${q.id}`,
                messageId: q.originFloor,
                title: `${q.questGiver || '委托'}未竟任务进度`,
                summaryText: summaryLine,
                text: summaryLine,
                bodyText: '',
                recallTier: 'summary',
                isDerivedStateChain: true,
                isOpenMatter: true,
                temporalGrounded: true,
                lexicalEvidence: true,
                rerankScore: 0.92,
                score: 0.92,
                hybridScore: 0.92,
                temporalRole: 'current_final',
                temporalTag: '未完成进行中',
                temporalPriorityBucket: 2,
            });
        }
        // P2-3: Standalone unfulfilled wishes not attached to any active multi-step quest -> emit concise `<未决事项>` reminder!
        const standaloneWishes = activeWishes.filter(w => !attachedWishIds.has(w.id));
        for (const w of standaloneWishes.slice(0, 2)) {
            if (forbiddenFloors.has(w.originFloor)) continue;
            rescueQuestFloor(w.originFloor);
            const holderPrefix = w.holder ? `${w.holder}的` : '';
            const wishLine = `[整理摘要·未达成心愿，非角色原话] ${holderPrefix}未达成心愿：${w.text}（来源第${w.originFloor + 1}楼；状态：未达成，无明确期限记录，未过期）`;
            questReminderGroups.push({
                id: `wish_progress:${w.id}`,
                sourceGroup: `wish_progress:${w.id}`,
                messageId: w.originFloor,
                title: `${w.holder || '角色'}未达成心愿`,
                summaryText: wishLine,
                text: wishLine,
                bodyText: '',
                recallTier: 'summary',
                isDerivedStateChain: true,
                isOpenMatter: true,
                temporalGrounded: true,
                lexicalEvidence: true,
                rerankScore: 0.88,
                score: 0.88,
                hybridScore: 0.88,
                temporalRole: 'current_final',
                temporalTag: '未达成心愿',
                temporalPriorityBucket: 2,
            });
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
    const conflictParticipantChains = relevantChains.filter(({ qMatch }) => qMatch.participantConflict);
    const groundedFallbackChains = relevantChains.filter(({ chain, qMatch }) =>
        !qMatch.participantConflict
        && chain.nodes.some(n => Number.isInteger(n.sourceFloor) && groundedGroupFloors.has(n.sourceFloor)),
    );
    const chainsToApply = targetChains.length
        ? [...targetChains, ...conflictOwnerChains, ...conflictParticipantChains]
        : groundedFallbackChains;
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
        // Demote competing appointment belonging to DISJOINT participants sharing the same venue/day
        if (qMatch.participantConflict) {
            if (targetChains.length) {
                for (const node of chain.nodes) {
                    const fl = node.sourceFloor;
                    if (!Number.isInteger(fl) || !activeGroupFloors.has(fl)) continue;
                    setDirective(fl, { delta: -0.28, role: 'other_participants_thread', tag: '', note: '', suppress: false, priorityBucket: -1, grounded: false });
                }
            }
            continue;
        }
        const hasGroundedMember = chain.nodes.some(n => Number.isInteger(n.sourceFloor) && groundedGroupFloors.has(n.sourceFloor));
        const hasRealMultiState = chain.hasTransition || chain.isCancelled;
        const isVerbatimDetailQ = /(?:原话|怎么说的|怎么说来着|后半句|前半句|复述|一字不差|原文(?:是|怎么)|\b(?:exact words|verbatim)\b)/i.test(queryText);
        const isPromiseRelevantIntent = Boolean(
            intent.primaryIntent !== QUERY_INTENTS.WHO_KNOWS_WHAT
            && intent.primaryIntent !== QUERY_INTENTS.FACT_CORRECTION
            && (!intent.targetAttributeHints.length || intent.targetAttributeHints.includes('promise')),
        );
        const isGroundedPromiseFollowup = Boolean(
            !qMatch.matched
            && !isVerbatimDetailQ
            && (chain.attribute === 'promise' || chain.entityKind === 'thread')
            && hasRealMultiState
            && hasGroundedMember
            && isExplicitTemporalIntent
            && isPromiseRelevantIntent,
        );
        const weight = qMatch.matched ? 1.0 : (isGroundedPromiseFollowup ? 0.95 : 0.65);
        const chainGrounded = Boolean(
            !queryHasForeignPremise
            && (
                (qMatch.matched && (isExplicitTemporalIntent || chain.entityKind === 'event'))
                || isGroundedPromiseFollowup
            ),
        );
        const hasAnyConflictOrUncertainty = hasRealMultiState || chain.hasRefutedRumor || chain.hasOpenDispute
            || chain.hasUnconfirmed || chain.hasBelief || chain.nodes.some(n => n.nature === FACT_NATURES.PLAN_OR_PROMISE);
        const curFl = chain.currentNode?.sourceFloor;
        const origFl = chain.originNode?.sourceFloor;
        const safeCurFl = safeFloorRef(curFl);
        if (hasRealMultiState && Number.isInteger(origFl) && Number.isInteger(curFl) && origFl !== curFl) {
            recordSuccessorLink({
                entity: chain.entityName,
                fromFloor: origFl,
                toFloor: curFl,
                relation: chain.isCancelled ? 'cancel' : (chain.attribute === 'promise' ? 'reschedule' : 'supersede'),
                rescued: Boolean(permittedGroups.find(g => groupFloor(g) === curFl)?.temporalRescued),
                perspectiveBlocked: forbiddenFloors.has(curFl),
            });
        }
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
                const isFeatureTarget = Boolean(featureResolvedEntity && normalizeName(featureResolvedEntity) === normalizeName(chain.entityName));
                setChainDir(curFl, { delta: 0, role: 'current_final', tag: '', note: '', suppress: false, priorityBucket: isFeatureTarget ? 2 : 0 });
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
            // A verified terminal cancellation (`node.isTerminalCancel && fl === curFl`) is NOT a rumor to demote:
            // it falls through to the authoritative `current_final` / transition handlers below!
            if (node.nature === FACT_NATURES.RETRACTED_OR_NEGATED && !(node.isTerminalCancel && fl === curFl)) {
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
                const cancelNote = node.isTerminalCancel ? '该约定已取消，当前无有效安排' : '';
                setChainDir(fl, {
                    delta: (hasRealMultiState || chain.hasRefutedRumor ? 0.24 : 0.10) * weight,
                    role: 'current_final',
                    tag: needsTag ? TEMPORAL_TAGS.CURRENT_VALID : '',
                    note: cancelNote,
                    suppress: false,
                    priorityBucket: 2,
                });
            } else if (node.nature === FACT_NATURES.SUPERSEDED_STATE) {
                const isOrigin = fl === origFl;
                const supersededNote = chain.attribute === 'promise' && Number.isInteger(safeCurFl)
                    ? `旧约定已失效，后续变更见第 ${safeCurFl} 楼（请以最新有效状态为准）`
                    : (Number.isInteger(safeCurFl) ? `旧状态，已于第 ${safeCurFl} 楼变更（请以最新有效状态为准）` : '历史旧状态');
                setChainDir(fl, {
                    delta: (isOrigin ? -0.14 : -0.24) * weight,
                    role: isOrigin ? 'origin_initial' : 'intermediate_superseded',
                    tag: TEMPORAL_TAGS.HISTORICAL,
                    note: supersededNote,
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
        ...(featureResolvedEntity ? { featureResolvedEntity } : {}),
        ...(featureAmbiguousItems.length >= 2 ? { featureAmbiguousItems } : {}),
        ...(questLedger.quests.length ? {
            questProgress: questLedger.quests.map(q => ({
                id: q.id,
                questGiver: q.questGiver,
                status: q.status,
                hasExplicitDeadline: q.hasExplicitDeadline,
                completedCount: q.steps.filter(s => s.completed).length,
                totalSteps: q.steps.length,
            })),
        } : {}),
        successorLinks: successorLinks.slice(0, 12),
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
        groups: [...questReminderGroups, ...adjusted.map(item => item.group)],
        ledger,
        questLedger,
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
    scope = null,
    chat = null,
    forbiddenFloors = null,
    epistemicState = null,
} = {}) {
    if (!scopedFacts || !Array.isArray(scopedFacts.cards)) return scopedFacts;
    let working = scopedFacts;

    // 1. Restricted perspective filtering on facts cards, fields, timelines, milestones & reflections
    if (isRestrictedPerspective(perspective)) {
        const candidateRecords = (Array.isArray(recalledHits) ? recalledHits : []).map(hit => {
            if (!hit || hit.swipeKey || !scope) return hit;
            const fl = Number(hit.messageId);
            if (!Number.isInteger(fl) || fl < 0) return hit;
            const info = scope.sourceMessagesByFloor instanceof Map
                ? scope.sourceMessagesByFloor.get(fl)
                : (typeof scope.getFloorInfo === 'function' ? scope.getFloorInfo(fl) : null);
            const liveVariant = String(info?.variantKey || '');
            return liveVariant ? { ...hit, swipeKey: liveVariant } : hit;
        });
        const ledger = buildTemporalStateLedger({
            scopedFacts: working,
            candidateRecords,
            perspective: null,
        });
        working = filterFactsForPerspective(working, perspective, {
            disclosureByTopic: ledger.disclosureByTopic,
            forbiddenFloors,
            epistemicState,
            chat,
            scope,
        });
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

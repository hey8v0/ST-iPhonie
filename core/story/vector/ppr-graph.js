/**
 * Hub-penalized Personalized PageRank (PPR) over 剧情事实 cards + indexed memory records.
 * Pure, local, zero-LLM-call associative multi-hop recall with:
 * - Signature-verified graph & transition caching (zero rebuild cost on repeated recalls);
 * - Full-text bigram-accelerated entity-to-memory linking (no 640-char truncation);
 * - Kind-aware disambiguation and confidence/conflict edge attenuation;
 * - Semantic synonymy bridges (embedding cosine or IDF-weighted lexical overlap);
 * - Scale-adaptive PPR thresholds with Top-K distant recall preservation.
 */
import { cardCausalFloors, cardMentions, cardTriggerHits, cardsLookDistinctEntities, effectiveFieldConfidence, effectiveFieldValue, factFields, findCard, hearsayMarker, isTimelineItemActive, isUserPersonaCard, normalizeName } from '../facts/model.js';

const GENERIC_EDGE_LABELS = new Set(['', '关联', '提及', '出场', '触发', '关系', '语义相近', '相似']);
const ASCII_WORD_RE = /^[a-z0-9_'\- ]+$/i;
const ASCII_CHAR_RE = /[a-z0-9_]/i;
const SEMANTIC_STOP_TERMS = new Set(['当前', '现在', '目前', '已经', '曾经', '正在', '这里', '那里', '这个', '那个', '主角', '玩家', '人物', '地点', '物品', '关系', '线索', '未知', '暂无', '状态', '未了', '已了', '失效', '备注', '说法', '猜测', '声称', '传闻', '楼层']);
const PLACE_REL_RE = /藏于|位于|在|属于|居|驻|往|去|回|城|镇|街|屋|室|殿|山|林/;
const ITEM_REL_RE = /持有|携带|拥有|佩戴|偷|夺|赠|交|藏|钥匙|剑|刀|玉|信|书|药|戒|物/;
const PERSON_REL_RE = /密谋|恋人|夫妻|父|母|兄|弟|姐|妹|师|徒|友|敌|恨|爱|信任|怀疑|合作|约定|同盟|手下|主仆|暗恋/;

function hashString(text) {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
}

function cardProvenanceFloors(card) {
    const out = new Set();
    for (const floor of card.floors || []) if (Number.isInteger(floor)) out.add(floor);
    for (const floor of Object.values(card.asOf || {})) if (Number.isInteger(floor)) out.add(floor);
    for (const item of card.timeline || []) {
        if (!isTimelineItemActive(item, card)) continue;
        if (Number.isInteger(item?.floor)) out.add(item.floor);
        for (const floor of item?.floors || []) if (Number.isInteger(floor)) out.add(floor);
    }
    for (const floor of cardCausalFloors(card)) if (Number.isInteger(floor)) out.add(floor);
    return [...out];
}

function recordFloorsOf(record) {
    const out = [];
    const seen = new Set();
    for (const raw of [record?.messageId, ...(Array.isArray(record?.sourceMessageIds) ? record.sourceMessageIds : [])]) {
        const floor = Number(raw);
        if (Number.isInteger(floor) && !seen.has(floor)) {
            seen.add(floor);
            out.push(floor);
        }
    }
    return out;
}

function clipLabel(value, max = 10) {
    const clean = String(value || '').replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function cardSearchNames(card) {
    return [card.name, ...(Array.isArray(card.aliases) ? card.aliases : [])]
        .map(v => String(v || '').trim().toLowerCase())
        .filter(v => v.length >= 2);
}

/** Word-boundary-safe match for ASCII names/aliases; substring match for CJK/mixed names. */
export function textMentionsTerm(lowerHaystack, needle) {
    if (!lowerHaystack || !needle) return false;
    if (!ASCII_WORD_RE.test(needle)) return lowerHaystack.includes(needle);
    let at = lowerHaystack.indexOf(needle);
    while (at >= 0) {
        const prev = at > 0 ? lowerHaystack[at - 1] : '';
        const next = at + needle.length < lowerHaystack.length ? lowerHaystack[at + needle.length] : '';
        if ((!prev || !ASCII_CHAR_RE.test(prev)) && (!next || !ASCII_CHAR_RE.test(next))) return true;
        at = lowerHaystack.indexOf(needle, at + 1);
    }
    return false;
}

function textMentionsAny(lowerHaystack, needles) {
    if (!lowerHaystack || !needles.length) return false;
    for (const needle of needles) {
        if (textMentionsTerm(lowerHaystack, needle)) return true;
    }
    return false;
}

function fieldConfidenceFactor(card, fieldKey = '', openConflictFields = null) {
    if (!card || !fieldKey) return 1.0;
    let factor = 1.0;
    const fc = effectiveFieldConfidence(card, fieldKey);
    const val = effectiveFieldValue(card, fieldKey);
    const hasHearsay = Boolean(val && (hearsayMarker.test(val) || /【(?:推测|传闻|存疑|待核实)】/.test(val)));
    const userLocked = Array.isArray(card.userFields) && card.userFields.includes(fieldKey);
    if (fc === 'guess') factor *= 0.52;
    else if (fc === 'claim') factor *= 0.76;
    else if (fc === 'fact') factor *= 1.05;
    else if (userLocked) factor *= 1.05;
    else if (hasHearsay) factor *= 0.62;
    if (openConflictFields?.has(`${card.id}|${fieldKey}`)) factor *= 0.65;
    return Number(Math.max(0.32, Math.min(1.08, factor)).toFixed(3));
}

function relationItemConfidenceFactor(relItem) {
    const c = String(relItem?.confidence || '').toLowerCase();
    if (c === 'guess') return 0.52;
    if (c === 'claim') return 0.76;
    if (c === 'fact') return 1.05;
    const label = String(relItem?.rel || '');
    if (label && (hearsayMarker.test(label) || /【(?:推测|传闻|存疑|待核实)】/.test(label))) return 0.62;
    return 1.0;
}

function cardConfidenceFactor(card, openConflictIds) {
    let factor = 1.0;
    const explicit = String(card?.confidence || '').toLowerCase();
    const fieldValues = (factFields[card?.kind] || []).map(k => effectiveFieldValue(card, k)).filter(Boolean);
    const hasExplicitCertainty = explicit === 'fact' || (Array.isArray(card?.userFields) && card.userFields.length > 0);
    if (explicit === 'guess') factor *= 0.55;
    else if (explicit === 'claim') factor *= 0.78;
    else if (hasExplicitCertainty) factor *= 1.06;

    const fieldConf = (factFields[card?.kind] || []).map(k => effectiveFieldConfidence(card, k)).filter(Boolean);
    if (fieldConf.length) {
        const guessCount = fieldConf.filter(v => v === 'guess').length;
        const claimCount = fieldConf.filter(v => v === 'claim').length;
        if (!explicit) {
            if (guessCount === fieldConf.length) factor *= 0.58;
            else if (guessCount + claimCount === fieldConf.length) factor *= 0.78;
            else if (guessCount > 0) factor *= Math.max(0.76, 1 - (guessCount / fieldConf.length) * 0.28);
        } else if (guessCount > 0) {
            // Even when card-level confidence is explicit (e.g. 'fact'), mixed guess/stale fields mildly attenuate node weight.
            factor *= Math.max(0.84, 1 - (guessCount / fieldConf.length) * 0.22);
        }
    }

    if (fieldValues.length && !hasExplicitCertainty) {
        const uncertainCount = fieldValues.filter(v => hearsayMarker.test(v) || /【(?:推测|传闻|存疑|待核实)】/.test(v)).length;
        if (uncertainCount > 0) {
            const ratio = uncertainCount / fieldValues.length;
            factor *= Math.max(0.55, 1 - ratio * 0.42);
        }
    }

    if (openConflictIds.has(card.id)) factor *= 0.65;
    return Number(Math.max(0.35, Math.min(1.1, factor)).toFixed(3));
}

function resolveRelationTarget(cards, targetName, relLabel = '') {
    const targetNorm = normalizeName(targetName);
    if (!targetNorm) return null;
    const matches = cards.filter(card =>
        normalizeName(card.name) === targetNorm
        || (Array.isArray(card.aliases) && card.aliases.some(a => normalizeName(a) === targetNorm)),
    );
    if (!matches.length) return findCard(cards, targetName);
    if (matches.length === 1) return matches[0];
    const preferKind = PERSON_REL_RE.test(relLabel) ? 'person'
        : ITEM_REL_RE.test(relLabel) ? 'item'
            : PLACE_REL_RE.test(relLabel) ? 'place' : '';
    const score = card => (normalizeName(card.name) === targetNorm ? 4 : 1)
        + (card.status === 'active' ? 2 : 0)
        + (preferKind && card.kind === preferKind ? 3 : 0);
    return matches.slice().sort((a, b) => score(b) - score(a))[0];
}

const SEMANTIC_CORE_FIELDS = Object.freeze({
    person: ['外貌', '性格', '认知', '目标', '心境', '偏好', '处境'],
    relationship: ['双方', '基础关系', '当前关系', '经历'],
    place: ['所属', '描述', '常在此处'],
    item: ['描述', '意义', '持有者'],
    thread: ['内容', '起因', '参与者'],
    rule: ['说明', '影响范围'],
});

export function buildCardSemanticText(card) {
    if (!card || card.kind === 'note' || !card.name) return '';
    const coreKeys = SEMANTIC_CORE_FIELDS[card.kind] || [];
    const names = [card.name, ...(Array.isArray(card.aliases) ? card.aliases : [])]
        .map(v => String(v || '').trim())
        .filter(Boolean);
    const fields = coreKeys
        .map(k => {
            const val = effectiveFieldValue(card, k);
            return val ? `${k}:${val}` : '';
        })
        .filter(Boolean);
    return `[${card.kind}] ${names.join(' / ')}${fields.length ? ` | ${fields.join('；')}` : ''}`.slice(0, 480);
}

function semanticTokensOfCard(card) {
    const coreKeys = {
        person: ['外貌', '性格', '认知', '目标', '心境', '偏好'],
        relationship: ['双方', '基础关系', '当前关系', '经历'],
        place: ['所属', '描述', '常在此处'],
        item: ['描述', '意义', '持有者'],
        thread: ['内容', '起因', '参与者'],
        rule: ['说明', '影响范围'],
    }[card.kind] || [];
    const namePart = [card.name, ...(Array.isArray(card.aliases) ? card.aliases : [])].join(' ');
    const fieldPart = coreKeys.map(k => effectiveFieldValue(card, k)).filter(Boolean).join(' ');
    const tokens = new Map();
    const addSource = (raw, weight) => {
        const clean = String(raw || '').toLowerCase().replace(/[\s，。！？、：；“”"'（）()【】\[\]《》<>·・\-—_\/|｜]+/g, ' ').trim();
        if (!clean) return;
        for (const chunk of clean.split(' ')) {
            if (!chunk || chunk.length < 2) continue;
            if (ASCII_WORD_RE.test(chunk)) {
                if (chunk.length >= 3 && !SEMANTIC_STOP_TERMS.has(chunk)) {
                    tokens.set(chunk, (tokens.get(chunk) || 0) + weight);
                }
                continue;
            }
            for (let i = 0; i <= chunk.length - 2; i++) {
                const bg = chunk.slice(i, i + 2);
                if (SEMANTIC_STOP_TERMS.has(bg)) continue;
                tokens.set(bg, (tokens.get(bg) || 0) + weight);
            }
        }
    };
    addSource(namePart, 1.8);
    addSource(fieldPart, 1.0);
    return tokens;
}

function namesShareCoreSubstring(namesA, namesB) {
    for (const rawA of namesA) {
        const a = String(rawA || '').trim();
        if (a.length < 2) continue;
        for (const rawB of namesB) {
            const b = String(rawB || '').trim();
            if (b.length < 2) continue;
            if (a.includes(b) || b.includes(a)) return true;
            // For CJK / multi-char entity names (e.g. "青龙玉佩" vs "残缺青龙玉"), detect shared 2+ char core stem
            const shortStr = a.length <= b.length ? a : b;
            const longStr = a.length <= b.length ? b : a;
            if (!/^[a-z0-9_\s-]+$/i.test(shortStr) && shortStr.length >= 3) {
                for (let i = 0; i <= shortStr.length - 2; i++) {
                    const sub = shortStr.slice(i, i + 2);
                    if (!SEMANTIC_STOP_TERMS.has(sub) && longStr.includes(sub)) return true;
                }
            }
        }
    }
    return false;
}

function cosineDense(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || !a.length || a.length !== b.length) return 0;
    let dot = 0, na = 0, nb = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        na += a[i] * a[i];
        nb += b[i] * b[i];
    }
    const denom = Math.sqrt(na * nb);
    return denom > 1e-9 ? dot / denom : 0;
}

/**
 * Finds semantically similar same-kind fact cards using optional dense card embeddings
 * or zero-cost IDF-weighted character-bigram cosine similarity.
 * Useful for both Layer E synonymy edges in PPR and duplicate/alias hints in Deep Reconcile.
 */
export function findSemanticEntityPairs(cards = [], {
    cardEmbeddings = null,
    embeddingThreshold = 0.85,
    lexicalThreshold = 0.56,
    sameKindOnly = true,
    includeDistinct = true,
    maxPairs = 32,
} = {}) {
    const list = (Array.isArray(cards) ? cards : []).filter(c => c && c.kind !== 'note' && c.name);
    if (list.length < 2) return [];

    const tokenMaps = list.map(semanticTokensOfCard);
    const df = new Map();
    for (const map of tokenMaps) {
        for (const tok of map.keys()) df.set(tok, (df.get(tok) || 0) + 1);
    }
    const N = list.length;
    const norms = tokenMaps.map(map => {
        let sum = 0;
        for (const [tok, tf] of map) {
            const idf = Math.log(1 + (N + 1) / ((df.get(tok) || 1) + 0.5));
            const w = tf * idf;
            sum += w * w;
        }
        return Math.sqrt(sum);
    });
    const searchNames = list.map(cardSearchNames);
    const getVec = card => {
        if (!cardEmbeddings) return null;
        return cardEmbeddings instanceof Map ? cardEmbeddings.get(card.id) : cardEmbeddings[card.id];
    };

    // Group indices by kind when sameKindOnly is true to avoid wasted cross-kind O(N^2) checks.
    const groups = [];
    if (sameKindOnly) {
        const byKind = new Map();
        for (let i = 0; i < list.length; i++) {
            const k = list[i].kind || '';
            let arr = byKind.get(k);
            if (!arr) { arr = []; byKind.set(k, arr); }
            arr.push(i);
        }
        for (const arr of byKind.values()) if (arr.length >= 2) groups.push(arr);
    } else {
        groups.push(Array.from({ length: list.length }, (_, i) => i));
    }

    const pairs = [];
    for (const idxs of groups) {
        for (let p = 0; p < idxs.length; p++) {
            const i = idxs[p];
            const a = list[i];
            const vecA = getVec(a);
            const normA = norms[i];
            const mapA = tokenMaps[i];
            const namesA = searchNames[i];
            for (let q = p + 1; q < idxs.length; q++) {
                const j = idxs[q];
                const b = list[j];
                // Skip pairs already explicitly linked via relations
                const alreadyRelated = (a.relations || []).some(r => normalizeName(r?.target) === normalizeName(b.name))
                    || (b.relations || []).some(r => normalizeName(r?.target) === normalizeName(a.name));
                if (alreadyRelated) continue;

                const distinct = cardsLookDistinctEntities(a, b, list);
                if (!includeDistinct && distinct) continue;

                const vecB = getVec(b);
                let sim = 0;
                let method = 'lexical';
                if (vecA && vecB && vecA.length === vecB.length) {
                    const cos = cosineDense(vecA, vecB);
                    if (cos >= embeddingThreshold) {
                        sim = cos;
                        method = 'embedding';
                    }
                }
                if (!sim && normA > 1e-6 && norms[j] > 1e-6) {
                    const mapB = tokenMaps[j];
                    let dot = 0, sharedTokens = 0;
                    const [smaller, larger] = mapA.size <= mapB.size ? [mapA, mapB] : [mapB, mapA];
                    for (const [tok, tf1] of smaller) {
                        const tf2 = larger.get(tok);
                        if (!tf2) continue;
                        sharedTokens++;
                        const idf = Math.log(1 + (N + 1) / ((df.get(tok) || 1) + 0.5));
                        dot += (tf1 * idf) * (tf2 * idf);
                    }
                    const lexCos = dot / (normA * norms[j]);
                    const namesB = searchNames[j];
                    const nameOverlap = namesShareCoreSubstring(namesA, namesB);
                    const effectiveThreshold = nameOverlap ? Math.max(0.42, lexicalThreshold - 0.14) : lexicalThreshold;
                    if ((sharedTokens >= 2 || nameOverlap) && lexCos >= effectiveThreshold) {
                        sim = Math.min(0.99, nameOverlap ? Math.max(lexCos, 0.68) : lexCos);
                        method = nameOverlap ? 'name+lexical' : 'lexical';
                    }
                }
                if (sim > 0) {
                    pairs.push({
                        a,
                        b,
                        similarity: Number(sim.toFixed(3)),
                        method,
                        relationType: distinct ? 'similar_to' : 'possible_alias',
                    });
                }
            }
        }
    }
    return pairs.sort((x, y) => y.similarity - x.similarity).slice(0, maxPairs);
}

/** Convenience wrapper returning human-readable duplicate/alias candidates for Deep Reconcile (excludes distinct entities). */
export function findPotentialDuplicateCards(facts = null, { cardEmbeddings = null, maxPairs = 8 } = {}) {
    const active = (Array.isArray(facts?.cards) ? facts.cards : []).filter(c => c && c.status === 'active' && c.kind !== 'note');
    return findSemanticEntityPairs(active, {
        cardEmbeddings,
        embeddingThreshold: 0.87,
        lexicalThreshold: 0.62,
        sameKindOnly: true,
        includeDistinct: false,
        maxPairs,
    })
        .filter(pair => pair.relationType !== 'similar_to')
        .map(pair => ({ ...pair, cardA: pair.a, cardB: pair.b }));
}

function collectCardProbeBigrams(cardMeta) {
    const wanted = new Set();
    const addNeedle = needle => {
        if (!needle || needle.length < 2) return;
        const p0 = needle.slice(0, 2);
        if (!p0.includes(' ') && !p0.includes('\n')) wanted.add(p0);
        if (needle.length >= 3) {
            const p1 = needle.slice(-2);
            if (!p1.includes(' ') && !p1.includes('\n')) wanted.add(p1);
        }
        if (needle.length >= 5) {
            const mid = Math.floor(needle.length / 2) - 1;
            const p2 = needle.slice(mid, mid + 2);
            if (!p2.includes(' ') && !p2.includes('\n')) wanted.add(p2);
        }
    };
    for (let i = 0; i < cardMeta.length; i++) {
        const cm = cardMeta[i];
        for (const n of cm.names) addNeedle(n);
        for (const t of cm.triggers) addNeedle(t);
    }
    return wanted;
}

function buildRecordBigramIndex(recordMeta, wantedBigrams = null) {
    if (recordMeta.length <= 40) return null;
    const postings = new Map();
    const filterSet = wantedBigrams && wantedBigrams.size > 0 ? wantedBigrams : null;
    if (filterSet) {
        // Ultra-fast card-targeted inverted scan: only indexes bigrams that actually belong to a card name/alias/trigger
        // (eliminates ~800k wasted bigram Map allocations & 575ms CPU/GC overhead on 20k-floor chats!).
        for (const bg of filterSet) postings.set(bg, []);
        for (let idx = 0; idx < recordMeta.length; idx++) {
            const text = recordMeta[idx].docLower;
            if (!text || text.length < 2) continue;
            for (const [bg, list] of postings) {
                if (text.includes(bg)) list.push(idx);
            }
        }
        return postings;
    }
    for (let idx = 0; idx < recordMeta.length; idx++) {
        const text = recordMeta[idx].docLower;
        if (!text || text.length < 2) continue;
        const seen = new Set();
        for (let i = 0; i <= text.length - 2; i++) {
            const bg = text.slice(i, i + 2);
            if (bg[0] === ' ' || bg[1] === ' ' || bg[0] === '\n' || bg[1] === '\n') continue;
            if (seen.has(bg)) continue;
            seen.add(bg);
            let list = postings.get(bg);
            if (!list) { list = []; postings.set(bg, list); }
            list.push(idx);
        }
    }
    return postings;
}

function candidateRecordIndices(postings, needle, totalCount) {
    if (!postings || needle.length < 2) return null;
    const probes = [needle.slice(0, 2)];
    if (needle.length >= 3) probes.push(needle.slice(-2));
    if (needle.length >= 5) probes.push(needle.slice(Math.floor(needle.length / 2) - 1, Math.floor(needle.length / 2) + 1));
    const lists = [];
    for (const bg of probes) {
        if (bg.includes(' ') || bg.includes('\n')) continue;
        const list = postings.get(bg);
        if (!list || !list.length) return [];
        lists.push(list);
    }
    if (!lists.length) return null;
    lists.sort((a, b) => a.length - b.length);
    if (lists[0].length > totalCount * 0.6) return null;
    if (lists.length === 1) return lists[0];
    const secondSet = new Set(lists[1]);
    let result = lists[0].filter(idx => secondSet.has(idx));
    for (let k = 2; k < lists.length && result.length; k++) {
        const setK = new Set(lists[k]);
        result = result.filter(idx => setK.has(idx));
    }
    return result;
}

function recomputeNodeTransition(nodes, adj, outTransitions, u) {
    const edges = adj[u];
    if (!edges || !edges.length) {
        outTransitions[u] = null;
        return;
    }
    let denom = 0;
    const eff = new Float64Array(edges.length);
    for (let j = 0; j < edges.length; j++) {
        const dst = nodes[edges[j].to];
        const dstSpec = dst.type === 'entity' ? dst.specificity : 1.0;
        const w = edges[j].weight * dstSpec;
        eff[j] = w;
        denom += w;
    }
    if (denom <= 1e-9) {
        outTransitions[u] = null;
        return;
    }
    outTransitions[u] = edges.map((edge, j) => ({
        to: edge.to,
        prob: eff[j] / denom,
        edge,
    }));
}

function precomputeTransitions(nodes, adj) {
    const n = nodes.length;
    const outTransitions = new Array(n);
    for (let u = 0; u < n; u++) recomputeNodeTransition(nodes, adj, outTransitions, u);
    return outTransitions;
}

/**
 * Builds a sparse entity-memory graph from fact cards, recallable memory records, and causal links.
 * Nodes are indexed 0..N-1 for fast Float64Array power iteration.
 */
export function buildStoryRecallGraph({ facts = null, records = [], causalLinks = [], userName = '', cardEmbeddings = null } = {}) {
    // Retired cards retain on-demand historical milestone recall separately,
    // and must not act as live active entity bridges in PPR graph propagation.
    const cards = (Array.isArray(facts?.cards) ? facts.cards : []).filter(card => card && card.kind !== 'note' && card.name && card.status !== 'retired');
    const memRecords = Array.isArray(records) ? records.filter(r => r && r.id) : [];
    const openConflicts = (Array.isArray(facts?.conflicts) ? facts.conflicts : []).filter(c => c?.status === 'open');
    const openConflictIds = new Set();
    const openConflictFields = new Set();
    for (const c of openConflicts) {
        const cid = c.cardId || findCard(cards, c.name)?.id;
        if (!cid) continue;
        openConflictIds.add(cid);
        if (c.field) openConflictFields.add(`${cid}|${c.field}`);
    }

    const nodes = [];
    const adj = [];
    const adjMaps = []; // Lazy Map<to, edge> per high-degree node (>= 16 edges) to avoid O(N^2) scans on 50k-floor hubs!
    const entityIndexById = new Map();
    const recordIndexById = new Map();
    const recordIndicesByFloor = new Map();

    const addNode = node => {
        const idx = nodes.length;
        nodes.push({ idx, ...node });
        adj.push([]);
        adjMaps.push(null);
        return idx;
    };

    const addDirectedEdge = (from, to, weight, label = '', dir = 'sym') => {
        if (from === to || weight <= 0) return;
        const list = adj[from];
        let map = adjMaps[from];
        if (!map && list.length >= 16) {
            map = new Map();
            for (let i = 0; i < list.length; i++) map.set(list[i].to, list[i]);
            adjMaps[from] = map;
        }
        if (map) {
            const edge = map.get(to);
            if (edge) {
                if (weight > edge.weight) {
                    edge.weight = weight;
                    edge.label = label || edge.label;
                    edge.dir = dir;
                } else if (!edge.label && label) {
                    edge.label = label;
                    edge.dir = dir;
                }
                return;
            }
            const nextEdge = { to, weight, label, dir };
            list.push(nextEdge);
            map.set(to, nextEdge);
            return;
        }
        for (let i = 0; i < list.length; i++) {
            const edge = list[i];
            if (edge.to === to) {
                if (weight > edge.weight) {
                    edge.weight = weight;
                    edge.label = label || edge.label;
                    edge.dir = dir;
                } else if (!edge.label && label) {
                    edge.label = label;
                    edge.dir = dir;
                }
                return;
            }
        }
        list.push({ to, weight, label, dir });
    };

    const addEdge = (a, b, weight, forwardLabel = '', reverseLabel = forwardLabel, directed = false) => {
        if (a === b || weight <= 0) return;
        addDirectedEdge(a, b, weight, forwardLabel, directed ? 'fwd' : 'sym');
        addDirectedEdge(b, a, weight, reverseLabel, directed ? 'rev' : 'sym');
    };

    // 1. Register entity nodes with confidence attenuation
    const cardMeta = cards.map(card => {
        const confidence = cardConfidenceFactor(card, openConflictIds);
        const idx = addNode({
            type: 'entity',
            id: card.id,
            label: card.name,
            kind: card.kind,
            status: card.status || 'active',
            isUserPersona: isUserPersonaCard(card, userName),
            confidence,
            card,
            memDegree: 0,
            specificity: 1,
        });
        entityIndexById.set(card.id, idx);
        const fieldsLower = Object.fromEntries(
            (factFields[card.kind] || []).map(k => [k, effectiveFieldValue(card, k).toLowerCase()]),
        );
        return {
            idx,
            card,
            confidence,
            names: cardSearchNames(card),
            triggers: (card.triggers || []).map(v => String(v || '').trim().toLowerCase()).filter(v => v.length >= 2),
            fieldsLower,
            allFieldsLower: Object.values(fieldsLower).filter(Boolean).join('\n'),
            floors: cardProvenanceFloors(card),
        };
    });

    // 2. Register memory nodes + floor index (FULL text — no 640-char truncation!)
    // Use per-record cached lowercase text so repeated rebuilds avoid re-concatenating 20k strings.
    const recordMeta = new Array(memRecords.length);
    for (let mi = 0; mi < memRecords.length; mi++) {
        const record = memRecords[mi];
        const floors = recordFloorsOf(record);
        const idx = addNode({
            type: 'memory',
            id: record.id,
            label: Number.isInteger(Number(record.messageId)) ? `#${record.messageId}` : (record.title || record.id),
            messageId: Number.isInteger(Number(record.messageId)) ? Number(record.messageId) : null,
            record,
            specificity: 1,
        });
        recordIndexById.set(record.id, idx);
        for (let fi = 0; fi < floors.length; fi++) {
            const floor = floors[fi];
            let arr = recordIndicesByFloor.get(floor);
            if (!arr) { arr = []; recordIndicesByFloor.set(floor, arr); }
            arr.push(idx);
        }
        const docLower = `${record.title || ''}\n${record.summary || ''}\n${String(record.text || '')}`.toLowerCase();
        recordMeta[mi] = { idx, record, floors, docLower };
    }

    const wantedBigrams = cardMeta.length <= 240 ? collectCardProbeBigrams(cardMeta) : null;
    const bigramPostings = buildRecordBigramIndex(recordMeta, wantedBigrams);
    const matchingMemoryIndices = needles => {
        const matched = new Set();
        for (const needle of needles) {
            const cands = candidateRecordIndices(bigramPostings, needle, recordMeta.length);
            if (cands === null) {
                for (let i = 0; i < recordMeta.length; i++) {
                    if (textMentionsTerm(recordMeta[i].docLower, needle)) matched.add(i);
                }
            } else {
                for (const i of cands) {
                    if (textMentionsTerm(recordMeta[i].docLower, needle)) matched.add(i);
                }
            }
        }
        return matched;
    };

    // 3. Layer A: Explicit cross-card relations (highest precision, kind-disambiguated & edge-confidence-weighted)
    for (const src of cardMeta) {
        for (const relItem of src.card.relations || []) {
            const targetName = String(relItem?.target || '').trim();
            const relLabel = clipLabel(relItem?.rel || '关联', 10);
            if (!targetName || targetName.length < 2) continue;
            const edgeConf = relationItemConfidenceFactor(relItem);
            const targetCard = resolveRelationTarget(cards, targetName, relLabel);
            if (targetCard && entityIndexById.has(targetCard.id)) {
                const dstIdx = entityIndexById.get(targetCard.id);
                const conf = Math.min(src.confidence, nodes[dstIdx].confidence ?? 1) * edgeConf;
                addEdge(src.idx, dstIdx, 2.4 * conf, relLabel, relLabel, !GENERIC_EDGE_LABELS.has(relLabel));
            } else {
                const targetLower = targetName.toLowerCase();
                for (const mPos of matchingMemoryIndices([targetLower])) {
                    addEdge(src.idx, recordMeta[mPos].idx, 1.65 * src.confidence * edgeConf, relLabel, relLabel, !GENERIC_EDGE_LABELS.has(relLabel));
                }
            }
        }
    }

    // 4. Layer B: Structured cross-card links (kind-disambiguated & confidence-weighted)
    // Pre-index normalized name counts so ambiguous same-name cards across different kinds prefer the right target kind.
    const kindCountByName = new Map();
    for (const meta of cardMeta) {
        for (const name of meta.names) {
            if (!kindCountByName.has(name)) kindCountByName.set(name, new Set());
            kindCountByName.get(name).add(meta.card.kind);
        }
    }
    const isAmbiguousCrossKind = (meta, preferredKind) => {
        if (!preferredKind || meta.card.kind === preferredKind) return false;
        return meta.names.some(n => (kindCountByName.get(n)?.size || 0) > 1 && kindCountByName.get(n).has(preferredKind));
    };

    const SEMANTIC_FIELD_LABELS = new Set(['起因', '结果', '认知', '目标', '心境', '经历']);
    for (const src of cardMeta) {
        if (src.card.kind === 'relationship') {
            const partiesText = src.fieldsLower.双方 || '';
            const relSummary = clipLabel(effectiveFieldValue(src.card, '当前关系'), 8) || '关系';
            const partiesEdgeConf = fieldConfidenceFactor(src.card, '双方', openConflictFields);
            const relEdgeConf = fieldConfidenceFactor(src.card, '当前关系', openConflictFields);
            const partyIndices = [];
            for (const dst of cardMeta) {
                if (dst.idx === src.idx || isAmbiguousCrossKind(dst, 'person')) continue;
                if (textMentionsAny(partiesText, dst.names)) {
                    partyIndices.push(dst.idx);
                    addEdge(src.idx, dst.idx, 2.0 * Math.min(src.confidence, dst.confidence) * partiesEdgeConf, '关系', '关系', false);
                }
            }
            for (let i = 0; i < partyIndices.length; i++) {
                for (let j = i + 1; j < partyIndices.length; j++) {
                    const conf = Math.min(src.confidence, nodes[partyIndices[i]].confidence ?? 1, nodes[partyIndices[j]].confidence ?? 1) * Math.min(partiesEdgeConf, relEdgeConf);
                    addEdge(partyIndices[i], partyIndices[j], 1.65 * conf, relSummary, relSummary, false);
                }
            }
        }

        if (!src.allFieldsLower) continue;
        for (const dst of cardMeta) {
            if (dst.idx === src.idx || !dst.names.length) continue;
            if (!textMentionsAny(src.allFieldsLower, dst.names)) continue;
            const pairConf = Math.min(src.confidence, dst.confidence);

            if (src.card.kind === 'item' && !isAmbiguousCrossKind(dst, 'person') && textMentionsAny(src.fieldsLower.持有者, dst.names)) {
                addEdge(src.idx, dst.idx, 2.1 * pairConf * fieldConfidenceFactor(src.card, '持有者', openConflictFields), '持有者', '持有', true);
            } else if (src.card.kind === 'person' && !isAmbiguousCrossKind(dst, 'item') && textMentionsAny(src.fieldsLower.持有, dst.names)) {
                addEdge(src.idx, dst.idx, 2.1 * pairConf * fieldConfidenceFactor(src.card, '持有', openConflictFields), '持有', '持有', true);
            } else if (src.card.kind === 'thread' && !isAmbiguousCrossKind(dst, 'person') && textMentionsAny(src.fieldsLower.参与者, dst.names)) {
                addEdge(src.idx, dst.idx, 1.9 * pairConf * fieldConfidenceFactor(src.card, '参与者', openConflictFields), '参与', '参与', false);
            } else if (src.card.kind === 'place' && !isAmbiguousCrossKind(dst, 'person') && textMentionsAny(src.fieldsLower.常在此处, dst.names)) {
                addEdge(src.idx, dst.idx, 1.6 * pairConf * fieldConfidenceFactor(src.card, '常在此处', openConflictFields), '常驻', '常驻', false);
            } else if (src.card.kind === 'place' && dst.card.kind === 'place' && textMentionsAny(src.fieldsLower.所属, dst.names)) {
                addEdge(src.idx, dst.idx, 1.85 * pairConf * fieldConfidenceFactor(src.card, '所属', openConflictFields), '所属', '包含', true);
            } else if (src.card.kind === 'person' && dst.card.kind === 'place' && textMentionsAny(src.fieldsLower.处境, dst.names)) {
                addEdge(src.idx, dst.idx, 1.5 * pairConf * fieldConfidenceFactor(src.card, '处境', openConflictFields), '身处', '身处', true);
            } else {
                let matchedField = '';
                let bestWeight = -1;
                let bestLabel = '提及';
                for (const [key, val] of Object.entries(src.fieldsLower)) {
                    if (!val || !textMentionsAny(val, dst.names)) continue;
                    const fc = fieldConfidenceFactor(src.card, key, openConflictFields);
                    const isSemantic = SEMANTIC_FIELD_LABELS.has(key);
                    const rank = fc + (isSemantic ? 0.08 : 0);
                    if (rank > bestWeight) {
                        bestWeight = rank;
                        matchedField = key;
                        bestLabel = isSemantic ? key : '提及';
                    }
                }
                const edgeConf = matchedField ? fieldConfidenceFactor(src.card, matchedField, openConflictFields) : 1.0;
                addEdge(src.idx, dst.idx, 1.35 * pairConf * edgeConf, bestLabel, bestLabel, bestLabel !== '提及');
            }
        }
    }

    // 5. Layer C: Causal origin ↔ effect links
    for (const link of Array.isArray(causalLinks) ? causalLinks : []) {
        const cardIdx = link?.cardId && entityIndexById.has(link.cardId) ? entityIndexById.get(link.cardId) : -1;
        const cardConf = cardIdx >= 0 ? (nodes[cardIdx].confidence ?? 1) : 1;
        const originMems = [];
        for (const floor of link?.originFloors || []) {
            for (const mIdx of recordIndicesByFloor.get(Number(floor)) || []) {
                originMems.push(mIdx);
                if (cardIdx >= 0) addEdge(cardIdx, mIdx, 2.2 * cardConf, '起因', '起因', true);
            }
        }
        const triggerMems = [];
        for (const floor of link?.triggerFloors || []) {
            for (const mIdx of recordIndicesByFloor.get(Number(floor)) || []) {
                triggerMems.push(mIdx);
                if (cardIdx >= 0) addEdge(cardIdx, mIdx, 1.8 * cardConf, '经过', '经过', false);
            }
        }
        const causeLabel = link?.name ? `起因:${clipLabel(link.name, 8)}` : '起因';
        for (const tIdx of triggerMems) {
            for (const oIdx of originMems) {
                addEdge(tIdx, oIdx, 1.85 * cardConf, causeLabel, causeLabel, true);
            }
        }
    }

    // 6. Layer D: Entity ↔ Memory floor provenance & full-text mentions (bigram-accelerated)
    const isEventProjectionHiddenFrom = (rec, names) => {
        if (!rec?.isEventProjection || !Array.isArray(rec.hiddenFrom) || !rec.hiddenFrom.length) return false;
        const hiddenLower = rec.hiddenFrom.map(v => String(v || '').trim().toLowerCase()).filter(Boolean);
        if (!hiddenLower.length) return false;
        return names.some(n => hiddenLower.some(h => h === n || h.includes(n) || n.includes(h)));
    };
    const eventProjectionIncludesCard = (rec, metaObj, srcCard) => {
        if (!rec?.isEventProjection) return true;
        if (isEventProjectionHiddenFrom(rec, srcCard.names)) return false;
        if (Array.isArray(rec.entities) && rec.entities.length) {
            const entLower = rec.entities.map(v => String(v || '').trim().toLowerCase());
            if (srcCard.names.some(n => entLower.some(e => e === n || e.includes(n) || n.includes(e)))) return true;
        }
        return textMentionsAny(metaObj?.docLower || '', srcCard.names);
    };
    const recordMetaByNodeIdx = new Map();
    for (let mi = 0; mi < recordMeta.length; mi++) recordMetaByNodeIdx.set(recordMeta[mi].idx, recordMeta[mi]);

    for (const src of cardMeta) {
        const linkedFloors = new Set();
        for (const floor of src.floors) {
            const memList = recordIndicesByFloor.get(floor);
            if (!memList?.length) continue;
            linkedFloors.add(floor);
            for (const mIdx of memList) {
                const memMeta = recordMetaByNodeIdx.get(mIdx);
                if (memMeta?.record?.isEventProjection && !eventProjectionIncludesCard(memMeta.record, memMeta, src)) {
                    continue;
                }
                addEdge(src.idx, mIdx, 1.75 * src.confidence, '出场', '出场', false);
            }
        }
        const nameHitSet = matchingMemoryIndices(src.names);
        for (const mPos of nameHitSet) {
            const mem = recordMeta[mPos];
            if (isEventProjectionHiddenFrom(mem.record, src.names)) continue;
            for (const f of mem.floors) linkedFloors.add(f);
            addEdge(src.idx, mem.idx, 1.45 * src.confidence, '提及', '提及', false);
        }
        if (src.triggers.length) {
            const trigHitSet = matchingMemoryIndices(src.triggers);
            for (const mPos of trigHitSet) {
                if (nameHitSet.has(mPos)) continue;
                const mem = recordMeta[mPos];
                if (isEventProjectionHiddenFrom(mem.record, src.names)) continue;
                for (const f of mem.floors) linkedFloors.add(f);
                addEdge(src.idx, mem.idx, 1.05 * src.confidence, '触发', '触发', false);
            }
        }
        const memDegree = linkedFloors.size || adj[src.idx].filter(e => nodes[e.to].type === 'memory').length;
        const entityNode = nodes[src.idx];
        entityNode.memDegree = memDegree;
        // Hub suppression: rare entities keep high specificity; omnipresent characters/protagonists are damped.
        let spec = 1 / Math.pow(1 + memDegree, 0.55);
        if (entityNode.isUserPersona) spec *= 0.35;
        entityNode.specificity = spec;
        src.linkedFloors = linkedFloors;
        src.floorSet = new Set(src.floors);
    }

    // 7. Layer E: Semantic synonymy bridges between near-duplicate/same-kind entities (HippoRAG Synonymy Edges)
    // Distinct entities (e.g. siblings / explicitly related people) stay weak 'similar_to' links instead of alias bridges.
    const synonymPairs = findSemanticEntityPairs(cards, { cardEmbeddings, sameKindOnly: true, includeDistinct: true, maxPairs: 32 });
    for (const pair of synonymPairs) {
        const idxA = entityIndexById.get(pair.a.id);
        const idxB = entityIndexById.get(pair.b.id);
        if (idxA === undefined || idxB === undefined) continue;
        const conf = Math.min(nodes[idxA].confidence ?? 1, nodes[idxB].confidence ?? 1);
        const isSimilarOnly = pair.relationType === 'similar_to';
        const weight = (isSimilarOnly ? (0.42 + 0.25 * pair.similarity) : (0.85 + 0.55 * pair.similarity)) * conf;
        const label = isSimilarOnly ? '相似' : '语义相近';
        addEdge(idxA, idxB, weight, label, label, false);
    }

    const outTransitions = precomputeTransitions(nodes, adj);

    return {
        nodes,
        adj,
        adjMaps,
        outTransitions,
        cardMeta,
        recordMeta,
        entityIndexById,
        recordIndexById,
        recordIndicesByFloor,
        synonymPairs,
    };
}

function extendStoryRecallGraphTail(graph, newRecords = [], causalLinks = []) {
    if (!graph || !Array.isArray(newRecords) || !newRecords.length) return;
    const { nodes, adj, outTransitions, cardMeta, recordMeta, entityIndexById, recordIndexById, recordIndicesByFloor } = graph;
    const adjMaps = graph.adjMaps || (graph.adjMaps = new Array(adj.length).fill(null));
    const addDirectedEdge = (from, to, weight, label = '', dir = 'sym') => {
        if (from === to || weight <= 0) return false;
        const list = adj[from];
        let map = adjMaps[from];
        if (!map && list.length >= 16) {
            map = new Map();
            for (let i = 0; i < list.length; i++) map.set(list[i].to, list[i]);
            adjMaps[from] = map;
        }
        if (map) {
            const edge = map.get(to);
            if (edge) {
                if (weight > edge.weight) {
                    edge.weight = weight;
                    edge.label = label || edge.label;
                    edge.dir = dir;
                    return true;
                } else if (!edge.label && label) {
                    edge.label = label;
                    edge.dir = dir;
                    return true;
                }
                return false;
            }
            const nextEdge = { to, weight, label, dir };
            list.push(nextEdge);
            map.set(to, nextEdge);
            return true;
        }
        for (let i = 0; i < list.length; i++) {
            const edge = list[i];
            if (edge.to === to) {
                if (weight > edge.weight) {
                    edge.weight = weight;
                    edge.label = label || edge.label;
                    edge.dir = dir;
                    return true;
                } else if (!edge.label && label) {
                    edge.label = label;
                    edge.dir = dir;
                    return true;
                }
                return false;
            }
        }
        list.push({ to, weight, label, dir });
        return true;
    };
    const dirtyTransitions = new Set();
    const dirtySpecEntities = new Set();
    const addEdge = (a, b, weight, forwardLabel = '', reverseLabel = forwardLabel, directed = false) => {
        if (a === b || weight <= 0) return false;
        const c1 = addDirectedEdge(a, b, weight, forwardLabel, directed ? 'fwd' : 'sym');
        const c2 = addDirectedEdge(b, a, weight, reverseLabel, directed ? 'rev' : 'sym');
        if (c1) dirtyTransitions.add(a);
        if (c2) dirtyTransitions.add(b);
        return c1 || c2;
    };

    const addedEntries = [];
    for (let i = 0; i < newRecords.length; i++) {
        const record = newRecords[i];
        if (!record || !record.id) continue;
        const floors = recordFloorsOf(record);
        const idx = nodes.length;
        nodes.push({
            idx,
            type: 'memory',
            id: record.id,
            label: Number.isInteger(Number(record.messageId)) ? `#${record.messageId}` : (record.title || record.id),
            messageId: Number.isInteger(Number(record.messageId)) ? Number(record.messageId) : null,
            record,
            specificity: 1,
        });
        adj.push([]);
        adjMaps.push(null);
        outTransitions.push(null);
        recordIndexById.set(record.id, idx);
        for (let fi = 0; fi < floors.length; fi++) {
            const floor = floors[fi];
            let arr = recordIndicesByFloor.get(floor);
            if (!arr) { arr = []; recordIndicesByFloor.set(floor, arr); }
            arr.push(idx);
        }
        const docLower = `${record.title || ''}\n${record.summary || ''}\n${String(record.text || '')}`.toLowerCase();
        const entry = { idx, record, floors, docLower };
        recordMeta.push(entry);
        addedEntries.push(entry);
        dirtyTransitions.add(idx);
    }

    if (!addedEntries.length) return;
    const addedFloorSet = new Set();
    for (const e of addedEntries) for (const f of e.floors) addedFloorSet.add(f);

    // Layer C incremental causal edges touching any newly added floor
    for (const link of Array.isArray(causalLinks) ? causalLinks : []) {
        const oFloors = link?.originFloors || [];
        const tFloors = link?.triggerFloors || [];
        const touchesOrigin = oFloors.some(f => addedFloorSet.has(Number(f)));
        const touchesTrigger = tFloors.some(f => addedFloorSet.has(Number(f)));
        if (!touchesOrigin && !touchesTrigger) continue;
        const cardIdx = link?.cardId && entityIndexById.has(link.cardId) ? entityIndexById.get(link.cardId) : -1;
        const cardConf = cardIdx >= 0 ? (nodes[cardIdx].confidence ?? 1) : 1;
        const originMems = [];
        for (const floor of oFloors) {
            for (const mIdx of recordIndicesByFloor.get(Number(floor)) || []) {
                originMems.push(mIdx);
                if (cardIdx >= 0) addEdge(cardIdx, mIdx, 2.2 * cardConf, '起因', '起因', true);
            }
        }
        const triggerMems = [];
        for (const floor of tFloors) {
            for (const mIdx of recordIndicesByFloor.get(Number(floor)) || []) {
                triggerMems.push(mIdx);
                if (cardIdx >= 0) addEdge(cardIdx, mIdx, 1.8 * cardConf, '经过', '经过', false);
            }
        }
        const causeLabel = link?.name ? `起因:${clipLabel(link.name, 8)}` : '起因';
        for (const tIdx of triggerMems) {
            for (const oIdx of originMems) {
                addEdge(tIdx, oIdx, 1.85 * cardConf, causeLabel, causeLabel, true);
            }
        }
    }

    // Layer A fallback: explicit relations targeting non-card entities appearing in newly added records
    const cardsList = cardMeta.map(cm => cm.card);
    for (let ci = 0; ci < cardMeta.length; ci++) {
        const src = cardMeta[ci];
        for (const relItem of src.card.relations || []) {
            const targetName = String(relItem?.target || '').trim();
            const relLabel = clipLabel(relItem?.rel || '关联', 10);
            if (!targetName || targetName.length < 2) continue;
            const targetCard = resolveRelationTarget(cardsList, targetName, relLabel);
            if (targetCard && entityIndexById.has(targetCard.id)) continue;
            const targetLower = targetName.toLowerCase();
            const edgeConf = relationItemConfidenceFactor(relItem);
            for (let ai = 0; ai < addedEntries.length; ai++) {
                const mem = addedEntries[ai];
                if (textMentionsTerm(mem.docLower, targetLower)) {
                    addEdge(src.idx, mem.idx, 1.65 * src.confidence * edgeConf, relLabel, relLabel, !GENERIC_EDGE_LABELS.has(relLabel));
                }
            }
        }
    }

    // Layer D incremental entity ↔ new memory edges
    for (let ci = 0; ci < cardMeta.length; ci++) {
        const src = cardMeta[ci];
        let touched = false;
        for (let ai = 0; ai < addedEntries.length; ai++) {
            const mem = addedEntries[ai];
            let floorMatch = false;
            for (let fi = 0; fi < mem.floors.length; fi++) {
                if (src.floorSet?.has(mem.floors[fi])) {
                    floorMatch = true;
                    src.linkedFloors?.add(mem.floors[fi]);
                }
            }
            if (floorMatch) {
                addEdge(src.idx, mem.idx, 1.75 * src.confidence, '出场', '出场', false);
                touched = true;
            }
            const nameHit = src.names.length > 0 && textMentionsAny(mem.docLower, src.names);
            if (nameHit) {
                for (const f of mem.floors) src.linkedFloors?.add(f);
                addEdge(src.idx, mem.idx, 1.45 * src.confidence, '提及', '提及', false);
                touched = true;
            } else if (src.triggers.length > 0 && textMentionsAny(mem.docLower, src.triggers)) {
                for (const f of mem.floors) src.linkedFloors?.add(f);
                addEdge(src.idx, mem.idx, 1.05 * src.confidence, '触发', '触发', false);
                touched = true;
            }
        }
        if (touched) dirtySpecEntities.add(src.idx);
    }

    for (const eIdx of dirtySpecEntities) {
        const src = cardMeta.find(c => c.idx === eIdx);
        const entityNode = nodes[eIdx];
        const prevSpec = entityNode.specificity;
        const memDegree = (src?.linkedFloors?.size) || adj[eIdx].filter(e => nodes[e.to].type === 'memory').length;
        entityNode.memDegree = memDegree;
        let spec = 1 / Math.pow(1 + memDegree, 0.55);
        if (entityNode.isUserPersona) spec *= 0.35;
        entityNode.specificity = spec;
        if (Math.abs(spec - prevSpec) > 1e-12) {
            for (const edge of adj[eIdx]) dirtyTransitions.add(edge.to);
        }
    }

    for (const u of dirtyTransitions) {
        recomputeNodeTransition(nodes, adj, outTransitions, u);
    }
}

function fnvMixStr(h, str) {
    if (!str) return h;
    for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return h;
}

function fnvMixNum(h, num) {
    h ^= (num | 0);
    return Math.imul(h, 16777619);
}

function fnvHex(h) {
    return (h >>> 0).toString(16).padStart(8, '0');
}

function mixSortedObject(h, obj) {
    if (!obj || typeof obj !== 'object') return fnvMixNum(h, 0);
    const keys = Object.keys(obj).sort();
    h = fnvMixNum(h, keys.length);
    for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        h = fnvMixStr(h, k);
        h = fnvMixNum(h, 58);
        h = fnvMixStr(h, String(obj[k] ?? ''));
        h = fnvMixNum(h, 31);
    }
    return h;
}

function hashVectorNum(vec) {
    if (!Array.isArray(vec) || !vec.length) return 0;
    let h = 2166136261 ^ vec.length;
    for (let i = 0; i < vec.length; i++) {
        const v = vec[i];
        h ^= Math.round((typeof v === 'number' ? v : Number(v || 0)) * 10000);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}

function hashEmbeddingMap(cardEmbeddings) {
    if (!cardEmbeddings) return '';
    const entries = cardEmbeddings instanceof Map
        ? [...cardEmbeddings.entries()]
        : (typeof cardEmbeddings === 'object' ? Object.entries(cardEmbeddings) : []);
    if (!entries.length) return '';
    entries.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    let h = 2166136261 ^ entries.length;
    for (let i = 0; i < entries.length; i++) {
        const [id, vec] = entries[i];
        h = fnvMixStr(h, String(id));
        h = fnvMixNum(h, Array.isArray(vec) ? vec.length : 0);
        h = fnvMixNum(h, hashVectorNum(vec));
    }
    return `${entries.length}:${fnvHex(h)}`;
}

function computeGraphSignature(facts, records, causalLinks, userName, cardEmbeddings, { recordsSignature = '', cardEmbeddingsSignature = '' } = {}) {
    const rawCards = Array.isArray(facts?.cards) ? facts.cards : [];
    let hCards = 2166136261;
    let activeCardCount = 0;
    for (let i = 0; i < rawCards.length; i++) {
        const c = rawCards[i];
        if (!c || c.kind === 'note' || !c.name) continue;
        activeCardCount++;
        hCards = fnvMixStr(hCards, String(c.id || ''));
        hCards = fnvMixNum(hCards, 30);
        hCards = fnvMixStr(hCards, String(c.kind || ''));
        hCards = fnvMixNum(hCards, 30);
        hCards = fnvMixStr(hCards, String(c.name || ''));
        hCards = fnvMixNum(hCards, 30);
        hCards = fnvMixStr(hCards, String(c.status || ''));
        hCards = fnvMixNum(hCards, 30);
        hCards = fnvMixStr(hCards, String(c.confidence || ''));
        hCards = fnvMixNum(hCards, 30);
        hCards = mixSortedObject(hCards, c.fieldConfidence);
        if (c.fieldEvidence && typeof c.fieldEvidence === 'object') {
            const evKeys = Object.keys(c.fieldEvidence).sort();
            for (let k = 0; k < evKeys.length; k++) {
                const key = evKeys[k];
                const ev = c.fieldEvidence[key];
                if (ev?.stale) {
                    hCards = fnvMixStr(hCards, key);
                    hCards = fnvMixNum(hCards, 1);
                }
                if (Array.isArray(ev?.sources)) {
                    for (let j = 0; j < ev.sources.length; j++) {
                        if (ev.sources[j]?.stale) {
                            hCards = fnvMixStr(hCards, key);
                            hCards = fnvMixNum(hCards, 1000 + j);
                        }
                    }
                }
                if (Array.isArray(ev?.segments)) {
                    for (let s = 0; s < ev.segments.length; s++) {
                        const seg = ev.segments[s];
                        if (seg?.stale) {
                            hCards = fnvMixStr(hCards, key);
                            hCards = fnvMixNum(hCards, s + 2);
                        }
                        if (Array.isArray(seg?.sources)) {
                            for (let j = 0; j < seg.sources.length; j++) {
                                if (seg.sources[j]?.stale) {
                                    hCards = fnvMixStr(hCards, key);
                                    hCards = fnvMixNum(hCards, 2000 + s * 32 + j);
                                }
                            }
                        }
                    }
                }
            }
        }
        hCards = fnvMixNum(hCards, 29);
        for (const u of c.userFields || []) { hCards = fnvMixStr(hCards, String(u)); hCards = fnvMixNum(hCards, 44); }
        hCards = fnvMixNum(hCards, 29);
        for (const a of c.aliases || []) { hCards = fnvMixStr(hCards, String(a)); hCards = fnvMixNum(hCards, 44); }
        hCards = fnvMixNum(hCards, 29);
        for (const t of c.triggers || []) { hCards = fnvMixStr(hCards, String(t)); hCards = fnvMixNum(hCards, 44); }
        hCards = fnvMixNum(hCards, 29);
        for (const r of c.relations || []) {
            hCards = fnvMixStr(hCards, String(r?.target || ''));
            hCards = fnvMixNum(hCards, 58);
            hCards = fnvMixStr(hCards, String(r?.rel || ''));
            hCards = fnvMixNum(hCards, 58);
            hCards = fnvMixStr(hCards, String(r?.confidence || ''));
            hCards = fnvMixNum(hCards, 44);
        }
        hCards = fnvMixNum(hCards, 29);
        for (const f of c.floors || []) hCards = fnvMixNum(hCards, Number(f));
        hCards = fnvMixNum(hCards, 29);
        hCards = mixSortedObject(hCards, c.asOf);
        for (const t of c.timeline || []) {
            hCards = fnvMixNum(hCards, Number.isInteger(t?.floor) ? t.floor : -1);
            for (const f of t?.floors || []) hCards = fnvMixNum(hCards, Number(f));
            hCards = fnvMixNum(hCards, 59);
        }
        hCards = fnvMixNum(hCards, 29);
        for (const f of cardCausalFloors(c)) hCards = fnvMixNum(hCards, Number(f));
        hCards = fnvMixNum(hCards, 29);
        hCards = mixSortedObject(hCards, c.fields);
        hCards = fnvMixNum(hCards, 10);
    }

    let hConf = 2166136261;
    for (const c of Array.isArray(facts?.conflicts) ? facts.conflicts : []) {
        if (c?.status !== 'open') continue;
        hConf = fnvMixStr(hConf, String(c.id || ''));
        hConf = fnvMixNum(hConf, 58);
        hConf = fnvMixStr(hConf, String(c.cardId || c.name || ''));
        hConf = fnvMixNum(hConf, 58);
        hConf = fnvMixStr(hConf, String(c.field || ''));
        hConf = fnvMixNum(hConf, 44);
    }

    const rawRecs = Array.isArray(records) ? records : [];
    let recSigPart = '';
    if (recordsSignature) {
        // Fast-path: caller supplied a verified index/source signature, skipping full-text record scanning.
        recSigPart = `fast:${recordsSignature}:${rawRecs.length}`;
    } else {
        let hRecs = 2166136261;
        let recCount = 0;
        for (let i = 0; i < rawRecs.length; i++) {
            const r = rawRecs[i];
            if (!r || !r.id) continue;
            recCount++;
            hRecs = fnvMixStr(hRecs, String(r.id));
            hRecs = fnvMixNum(hRecs, 58);
            hRecs = fnvMixNum(hRecs, Number.isFinite(Number(r.messageId)) ? Number(r.messageId) : -1);
            hRecs = fnvMixNum(hRecs, 58);
            if (Array.isArray(r.sourceMessageIds)) {
                for (let j = 0; j < r.sourceMessageIds.length; j++) hRecs = fnvMixNum(hRecs, Number(r.sourceMessageIds[j]));
            }
            hRecs = fnvMixNum(hRecs, 58);
            hRecs = fnvMixStr(hRecs, String(r.hash || ''));
            hRecs = fnvMixNum(hRecs, 31);
            hRecs = fnvMixStr(hRecs, String(r.title || ''));
            hRecs = fnvMixNum(hRecs, 31);
            hRecs = fnvMixStr(hRecs, String(r.summary || ''));
            hRecs = fnvMixNum(hRecs, 31);
            hRecs = fnvMixStr(hRecs, String(r.text || ''));
            hRecs = fnvMixNum(hRecs, 124);
        }
        recSigPart = `${recCount}:${fnvHex(hRecs)}`;
    }

    let hCausal = 2166136261;
    for (const l of Array.isArray(causalLinks) ? causalLinks : []) {
        hCausal = fnvMixStr(hCausal, String(l?.cardId || ''));
        hCausal = fnvMixNum(hCausal, 58);
        hCausal = fnvMixStr(hCausal, String(l?.name || ''));
        hCausal = fnvMixNum(hCausal, 58);
        for (const f of l?.originFloors || []) hCausal = fnvMixNum(hCausal, Number(f));
        hCausal = fnvMixNum(hCausal, 58);
        for (const f of l?.triggerFloors || []) hCausal = fnvMixNum(hCausal, Number(f));
        hCausal = fnvMixNum(hCausal, 124);
    }

    const embSig = cardEmbeddingsSignature ? `fast:${cardEmbeddingsSignature}` : hashEmbeddingMap(cardEmbeddings);
    const nonRecordSig = `${facts?.revision ?? 0}|${activeCardCount}:${fnvHex(hCards)}|${fnvHex(hConf)}|${fnvHex(hCausal)}|${userName || ''}|${embSig}`;
    return {
        signature: `${facts?.revision ?? 0}|${activeCardCount}:${fnvHex(hCards)}|${fnvHex(hConf)}|${recSigPart}|${fnvHex(hCausal)}|${userName || ''}|${embSig}`,
        nonRecordSig,
    };
}

const storyGraphCache = new WeakMap(); // facts -> { signature, nonRecordSig, graph, recordIds, recordTexts, recordSummaries, recordTitles }

export function getCachedStoryRecallGraph({
    facts = null,
    records = [],
    causalLinks = [],
    userName = '',
    cardEmbeddings = null,
    recordsSignature = '',
    cardEmbeddingsSignature = '',
} = {}) {
    if (!facts || typeof facts !== 'object') {
        return { graph: buildStoryRecallGraph({ facts, records, causalLinks, userName, cardEmbeddings }), cacheHit: false };
    }
    const cacheOwner = (facts.__graphCacheOwner && typeof facts.__graphCacheOwner === 'object')
        ? facts.__graphCacheOwner
        : facts;
    const { signature, nonRecordSig } = computeGraphSignature(facts, records, causalLinks, userName, cardEmbeddings, {
        recordsSignature,
        cardEmbeddingsSignature,
    });
    const cached = storyGraphCache.get(cacheOwner);
    if (cached && cached.signature === signature) {
        return { graph: cached.graph, cacheHit: true, fastPath: Boolean(recordsSignature || cardEmbeddingsSignature) };
    }
    const validRecs = Array.isArray(records) ? records.filter(r => r && r.id) : [];
    // O(delta) append-only tail extension when facts/cards/causalLinks/embeddings are unchanged!
    if (cached && cached.nonRecordSig === nonRecordSig
        && cached.recordIds && validRecs.length > cached.recordIds.length
        && (validRecs.length - cached.recordIds.length) <= 64) {
        const prevLen = cached.recordIds.length;
        let prefixIntact = true;
        for (let i = 0; i < prevLen; i++) {
            const r = validRecs[i];
            if (r.id !== cached.recordIds[i]
                || r.text !== cached.recordTexts[i]
                || (r.summary || '') !== cached.recordSummaries[i]
                || r.title !== cached.recordTitles[i]) {
                prefixIntact = false;
                break;
            }
        }
        if (prefixIntact) {
            const tail = validRecs.slice(prevLen);
            extendStoryRecallGraphTail(cached.graph, tail, causalLinks);
            for (let i = 0; i < tail.length; i++) {
                cached.recordIds.push(tail[i].id);
                cached.recordTexts.push(tail[i].text);
                cached.recordSummaries.push(tail[i].summary || '');
                cached.recordTitles.push(tail[i].title);
            }
            cached.signature = signature;
            return { graph: cached.graph, cacheHit: true, incremental: true, fastPath: Boolean(recordsSignature || cardEmbeddingsSignature) };
        }
    }
    const graph = buildStoryRecallGraph({ facts, records: validRecs, causalLinks, userName, cardEmbeddings });
    storyGraphCache.set(cacheOwner, {
        signature,
        nonRecordSig,
        graph,
        recordIds: validRecs.map(r => r.id),
        recordTexts: validRecs.map(r => r.text),
        recordSummaries: validRecs.map(r => r.summary || ''),
        recordTitles: validRecs.map(r => r.title),
    });
    return { graph, cacheHit: false, fastPath: Boolean(recordsSignature || cardEmbeddingsSignature) };
}

function formatExplainPath(nodes, chain) {
    // chain: [{ nodeIdx, viaEdge }] where chain[0] is seed and chain[last] is the target memory node
    // Omit trailing memory node so the chip reads concisely as the entity bridge leading into this memory.
    const steps = chain.length > 1 && nodes[chain[chain.length - 1].nodeIdx]?.type === 'memory'
        ? chain.slice(0, -1)
        : chain;
    if (!steps.length) return { path: [], pathText: '' };

    const path = [];
    const parts = [];
    for (let i = 0; i < steps.length; i++) {
        const node = nodes[steps[i].nodeIdx];
        if (!node) continue;
        path.push(node.label);
        if (i === 0) {
            parts.push(node.label);
            continue;
        }
        const edge = steps[i].viaEdge;
        const label = edge?.label && !GENERIC_EDGE_LABELS.has(edge.label)
            ? edge.label
            : (edge?.label === '语义相近' ? '相近' : (edge?.label === '相似' ? '相似' : ''));
        if (!label) {
            parts.push(` → ${node.label}`);
        } else if (edge.dir === 'rev') {
            parts.push(` ←${label}— ${node.label}`);
        } else {
            parts.push(` —${label}→ ${node.label}`);
        }
    }
    return { path, pathText: parts.join('') };
}

/**
 * Runs hub-penalized Personalized PageRank and extracts explainable best paths for each memory record.
 * Returns Map<recordId, { graphScore, rawPpr, graphHops, graphPath, graphPathText, graphRelation }>.
 */
export function runStoryPpr({
    facts = null,
    records = [],
    seedText = '',
    seedKeywords = [],
    causalLinks = [],
    userName = '',
    cardEmbeddings = null,
    recordsSignature = '',
    cardEmbeddingsSignature = '',
    alpha = 0.35,
    iterations = 14,
    maxPathHops = 4,
    minRawScore = 0.003,
    allowEmbeddingSeeds = true,
} = {}) {
    const results = new Map();
    if (!facts || facts?.settings?.enabled === false) return results;
    const cards = Array.isArray(facts.cards) ? facts.cards : [];
    if (!cards.length || !Array.isArray(records) || !records.length) return results;

    const { graph } = getCachedStoryRecallGraph({
        facts,
        records,
        causalLinks,
        userName,
        cardEmbeddings,
        recordsSignature,
        cardEmbeddingsSignature,
    });
    const { nodes, outTransitions, cardMeta, recordMeta } = graph;
    const n = nodes.length;
    if (!n) return results;

    // Map live query-time scores (embeddingScore / lexicalScore) onto the cached graph's memory nodes.
    // Fast-path: when `records` aligns directly with `recordMeta` (common case), skip allocating a 20k Map!
    let directAligned = records.length === recordMeta.length;
    if (directAligned && records.length > 0) {
        if (records[0]?.id !== recordMeta[0].record.id
            || records[records.length - 1]?.id !== recordMeta[recordMeta.length - 1].record.id
            || records[records.length >> 1]?.id !== recordMeta[recordMeta.length >> 1].record.id) {
            directAligned = false;
        }
    }
    let liveById = null;
    if (!directAligned) {
        liveById = new Map();
        for (let i = 0; i < records.length; i++) {
            const r = records[i];
            if (r?.id) liveById.set(r.id, r);
        }
    }

    // 1. Build seed personalization vector
    const sourceText = String(seedText || '');
    const keywordSet = new Set(
        (Array.isArray(seedKeywords) ? seedKeywords : [])
            .map(normalizeName)
            .filter(v => v.length >= 2),
    );

    const seedWeights = new Float64Array(n);
    const seedNodes = [];
    let entitySeedSum = 0;

    for (const item of cardMeta) {
        const node = nodes[item.idx];
        const mentionCount = sourceText ? cardMentions(item.card, sourceText) : 0;
        const triggerCount = sourceText ? cardTriggerHits(item.card, sourceText) : 0;
        const keywordHit = [item.card.name, ...(item.card.aliases || [])].some(name => keywordSet.has(normalizeName(name)));
        if (!mentionCount && !triggerCount && !keywordHit) continue;
        const rawWeight = (mentionCount ? 1.4 : 0) + (triggerCount ? 1.0 : 0) + (keywordHit ? 0.85 : 0);
        const w = rawWeight * node.specificity * (node.confidence ?? 1);
        if (w > 0) {
            seedWeights[item.idx] = w;
            entitySeedSum += w;
            seedNodes.push(item.idx);
        }
    }

    // Soft secondary memory seeds: single-pass top-3 tracker (0 array allocations on 20k records!)
    const ensureLiveById = () => {
        if (!liveById) {
            liveById = new Map();
            for (let j = 0; j < records.length; j++) {
                const r = records[j];
                if (r?.id) liveById.set(r.id, r);
            }
        }
        return liveById;
    };
    const memCandidates = [];
    for (let i = 0; i < recordMeta.length; i++) {
        const m = recordMeta[i];
        let live;
        if (directAligned && records[i]?.id === m.record.id) {
            live = records[i];
        } else {
            directAligned = false;
            live = ensureLiveById().get(m.record.id) || m.record;
        }
        const emb = allowEmbeddingSeeds && Number(live.embeddingScore || 0) >= 0.32 ? Number(live.embeddingScore || 0) : 0;
        const lex = Number(live.lexicalScore || 0) >= 0.35 ? Number(live.lexicalScore || 0) * 0.85 : 0;
        const strength = emb > lex ? emb : lex;
        if (strength <= 0) continue;
        if (memCandidates.length < 3 || strength > memCandidates[memCandidates.length - 1].strength) {
            let pos = memCandidates.length;
            while (pos > 0 && strength > memCandidates[pos - 1].strength) pos--;
            memCandidates.splice(pos, 0, { idx: m.idx, strength });
            if (memCandidates.length > 3) memCandidates.length = 3;
        }
    }

    if (memCandidates.length) {
        const memSum = memCandidates.reduce((acc, item) => acc + item.strength, 0);
        const targetMemShare = entitySeedSum > 0 ? entitySeedSum * 0.30 : memSum;
        for (const item of memCandidates) {
            const w = (item.strength / memSum) * targetMemShare;
            seedWeights[item.idx] += w;
            seedNodes.push(item.idx);
        }
    }

    let totalSeed = 0;
    for (let i = 0; i < n; i++) totalSeed += seedWeights[i];
    if (totalSeed <= 1e-9) return results;

    const seed = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        if (seedWeights[i] > 0) seed[i] = seedWeights[i] / totalSeed;
    }

    // 2. Sparse power iteration using precomputed outTransitions
    let curr = Float64Array.from(seed);
    let next = new Float64Array(n);
    const stay = Math.max(0.1, Math.min(0.9, Number(alpha) || 0.45));
    const walk = 1 - stay;

    for (let iter = 0; iter < iterations; iter++) {
        next.fill(0);
        let danglingMass = 0;
        for (let u = 0; u < n; u++) {
            const mass = curr[u];
            if (mass <= 1e-12) continue;
            const trans = outTransitions[u];
            if (!trans) {
                danglingMass += mass;
                continue;
            }
            const flow = walk * mass;
            for (let j = 0; j < trans.length; j++) {
                next[trans[j].to] += flow * trans[j].prob;
            }
        }
        const teleport = stay + walk * danglingMass;
        for (let i = 0; i < n; i++) {
            if (seed[i] > 0) next[i] += teleport * seed[i];
        }
        const tmp = curr;
        curr = next;
        next = tmp;
    }

    // 3. Collect propagated PPR mass on memory nodes with scale-adaptive threshold
    const adaptiveMinRaw = n > 80
        ? Math.min(minRawScore, Math.max(0.00012, 0.24 / n))
        : minRawScore;
    const rawByMem = new Map();
    let maxRaw = 0;
    for (const mem of recordMeta) {
        const propagated = Math.max(0, curr[mem.idx] - stay * seed[mem.idx]);
        if (propagated >= adaptiveMinRaw) {
            rawByMem.set(mem.idx, propagated);
            if (propagated > maxRaw) maxRaw = propagated;
        }
    }
    if (!rawByMem.size || maxRaw <= adaptiveMinRaw) return results;

    // Preserve at least the top-K strongest memory nodes on large graphs so distant multi-hop recalls survive dilution.
    const rankedMem = [...rawByMem.entries()].sort((a, b) => b[1] - a[1]);
    const topKProtected = new Set(rankedMem.slice(0, Math.min(24, rankedMem.length)).map(([idx]) => idx));
    const adaptiveRelFloor = n > 120 ? Math.max(0.005, 0.03 * Math.sqrt(120 / n)) : 0.03;
    const adaptiveAbsFloor = n > 120 ? Math.min(0.01, adaptiveMinRaw * 3) : 0.01;

    // 4. Extract strongest explainable associative paths (bounded-depth max-product DP, cycle-free)
    const bestStrength = new Float64Array(n);
    const bestParent = new Int32Array(n).fill(-1);
    const bestEdge = new Array(n).fill(null);
    const memArriveStrength = new Float64Array(n);
    const memArriveParent = new Int32Array(n).fill(-1);
    const memArriveEdge = new Array(n).fill(null);
    const uniqueSeeds = [...new Set(seedNodes)];

    for (const sIdx of uniqueSeeds) {
        bestStrength[sIdx] = seed[sIdx];
    }

    const ancestorContains = (startIdx, targetIdx, parentArr) => {
        let cur = startIdx;
        for (let guard = 0; guard <= maxPathHops + 1 && cur >= 0; guard++) {
            if (cur === targetIdx) return true;
            cur = parentArr[cur];
        }
        return false;
    };

    for (let hop = 1; hop <= maxPathHops; hop++) {
        const prevStrength = Float64Array.from(bestStrength);
        const prevParent = Int32Array.from(bestParent);
        const nextStrength = Float64Array.from(bestStrength);
        const nextParent = Int32Array.from(bestParent);
        const nextEdge = bestEdge.slice();
        let updated = false;

        for (let u = 0; u < n; u++) {
            if (prevStrength[u] <= 1e-9) continue;
            const trans = outTransitions[u];
            if (!trans) continue;
            for (let j = 0; j < trans.length; j++) {
                const { to, prob, edge } = trans[j];
                if (ancestorContains(u, to, prevParent)) continue;
                const hopPenalty = nodes[to].type === 'entity' ? walk : walk * 0.85;
                const cand = prevStrength[u] * prob * hopPenalty;
                if (nodes[to].type === 'memory' && cand > memArriveStrength[to] * 1.0001) {
                    memArriveStrength[to] = cand;
                    memArriveParent[to] = u;
                    memArriveEdge[to] = edge;
                }
                if (cand > nextStrength[to] * 1.0001) {
                    nextStrength[to] = cand;
                    nextParent[to] = u;
                    nextEdge[to] = edge;
                    updated = true;
                }
            }
        }
        bestStrength.set(nextStrength);
        bestParent.set(nextParent);
        for (let i = 0; i < n; i++) bestEdge[i] = nextEdge[i];
        if (!updated) break;
    }

    const reconstructMemChain = targetIdx => {
        const firstParent = memArriveParent[targetIdx];
        if (firstParent < 0) return [];
        const chain = [{ nodeIdx: targetIdx, viaEdge: memArriveEdge[targetIdx] }];
        const visited = new Set([targetIdx]);
        let cur = firstParent;
        while (cur >= 0 && !visited.has(cur) && chain.length <= maxPathHops + 1) {
            visited.add(cur);
            chain.push({ nodeIdx: cur, viaEdge: bestEdge[cur] });
            cur = bestParent[cur];
        }
        chain.reverse();
        return chain;
    };

    const denom = Math.max(maxRaw, n > 120 ? Math.max(0.008, maxRaw) : 0.035);
    const logDenom = Math.log1p(15);
    for (const mem of recordMeta) {
        const raw = rawByMem.get(mem.idx);
        if (!raw) continue;
        if (raw / maxRaw < adaptiveRelFloor && raw < adaptiveAbsFloor && !(n > 120 && topKProtected.has(mem.idx))) continue;
        const ratio = Math.min(1, raw / denom);
        const graphScore = Number(Math.min(1, Math.log1p(ratio * 15) / logDenom).toFixed(4));
        const chain = reconstructMemChain(mem.idx);
        const { path, pathText } = formatExplainPath(nodes, chain);
        const graphHops = chain.length > 1 ? chain.length - 1 : 0;
        // A named relation must connect the seed to this memory. Shared appearances, mentions, or standalone
        // synonymy edges cannot invent a relationship, though a synonymy bridge preserves an explicit relation,
        // and a lexical/vector seed memory may enter the entity graph through its first grounded entity step.
        const terminal = chain.at(-1)?.viaEdge;
        const startType = chain.length ? nodes[chain[0].nodeIdx]?.type : '';
        const relation = edge => edge?.label && !GENERIC_EDGE_LABELS.has(edge.label);
        const bridgeOk = edge => relation(edge) || edge?.label === '语义相近';
        let graphRelation = false;
        if (graphHops > 0 && startType === 'entity') {
            const pathEdges = chain.slice(1, -1);
            const hasNamedRelation = pathEdges.some(step => relation(step.viaEdge)) || relation(terminal);
            graphRelation = hasNamedRelation
                && pathEdges.every(step => nodes[step.nodeIdx].type === 'entity' && bridgeOk(step.viaEdge))
                && (relation(terminal) || (pathEdges.length > 0 && ['出场', '提及'].includes(terminal?.label)));
        } else if (graphHops >= 2 && startType === 'memory' && nodes[chain[1]?.nodeIdx]?.type === 'entity') {
            const entryEdge = chain[1]?.viaEdge;
            const entryOk = relation(entryEdge) || ['出场', '提及'].includes(entryEdge?.label);
            const pathEdges = chain.slice(2, -1);
            const hasNamedRelation = relation(entryEdge) || pathEdges.some(step => relation(step.viaEdge)) || relation(terminal);
            graphRelation = entryOk
                && hasNamedRelation
                && pathEdges.every(step => nodes[step.nodeIdx].type === 'entity' && bridgeOk(step.viaEdge))
                && (relation(terminal) || (pathEdges.length > 0 && ['出场', '提及'].includes(terminal?.label)));
        }
        results.set(mem.record.id, {
            graphScore,
            rawPpr: Number(raw.toFixed(5)),
            graphHops,
            graphPath: path,
            graphPathText: pathText,
            graphRelation: !!graphRelation,
        });
    }

    return results;
}

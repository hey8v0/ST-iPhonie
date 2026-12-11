/**
 * Hub-penalized Personalized PageRank (PPR) over 剧情事实 cards + indexed memory records.
 * Pure, local, zero-LLM-call associative multi-hop recall with:
 * - Signature-verified graph & transition caching (zero rebuild cost on repeated recalls);
 * - Full-text bigram-accelerated entity-to-memory linking (no 640-char truncation);
 * - Kind-aware disambiguation and confidence/conflict edge attenuation;
 * - Semantic synonymy bridges (embedding cosine or IDF-weighted lexical overlap);
 * - Scale-adaptive PPR thresholds with Top-K distant recall preservation.
 */
import { cardCausalFloors, cardMentions, cardTriggerHits, effectiveFieldConfidence, factFields, findCard, hearsayMarker, isUserPersonaCard, normalizeName } from '../facts/model.js';

const GENERIC_EDGE_LABELS = new Set(['', '关联', '提及', '出场', '触发', '关系', '语义相近']);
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

function cardConfidenceFactor(card, openConflictIds) {
    let factor = 1.0;
    const explicit = String(card?.confidence || '').toLowerCase();
    const fieldValues = Object.values(card?.fields || {}).map(v => String(v || '')).filter(Boolean);
    const hasExplicitCertainty = explicit === 'fact' || (Array.isArray(card?.userFields) && card.userFields.length > 0);
    if (explicit === 'guess') factor *= 0.55;
    else if (explicit === 'claim') factor *= 0.78;
    else if (hasExplicitCertainty) factor *= 1.06;

    const fieldConf = (factFields[card?.kind] || []).map(k => effectiveFieldConfidence(card, k)).filter(Boolean);
    if (!explicit && fieldConf.length) {
        const guessCount = fieldConf.filter(v => v === 'guess').length;
        const claimCount = fieldConf.filter(v => v === 'claim').length;
        if (guessCount === fieldConf.length) factor *= 0.58;
        else if (guessCount + claimCount === fieldConf.length) factor *= 0.78;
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
            const val = String(card.fields?.[k] || '').trim();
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
    const fieldPart = coreKeys.map(k => String(card.fields?.[k] || '')).filter(Boolean).join(' ');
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
    const getVec = card => {
        if (!cardEmbeddings) return null;
        return cardEmbeddings instanceof Map ? cardEmbeddings.get(card.id) : cardEmbeddings[card.id];
    };

    const pairs = [];
    for (let i = 0; i < list.length; i++) {
        const a = list[i];
        const vecA = getVec(a);
        const normA = norms[i];
        const mapA = tokenMaps[i];
        const namesA = cardSearchNames(a);
        for (let j = i + 1; j < list.length; j++) {
            const b = list[j];
            if (sameKindOnly && a.kind !== b.kind) continue;
            // Skip pairs already explicitly linked via relations
            const alreadyRelated = (a.relations || []).some(r => normalizeName(r?.target) === normalizeName(b.name))
                || (b.relations || []).some(r => normalizeName(r?.target) === normalizeName(a.name));
            if (alreadyRelated) continue;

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
                const namesB = cardSearchNames(b);
                const nameOverlap = namesShareCoreSubstring(namesA, namesB);
                const effectiveThreshold = nameOverlap ? Math.max(0.42, lexicalThreshold - 0.14) : lexicalThreshold;
                if ((sharedTokens >= 2 || nameOverlap) && lexCos >= effectiveThreshold) {
                    sim = Math.min(0.99, nameOverlap ? Math.max(lexCos, 0.68) : lexCos);
                    method = nameOverlap ? 'name+lexical' : 'lexical';
                }
            }
            if (sim > 0) {
                pairs.push({ a, b, similarity: Number(sim.toFixed(3)), method });
            }
        }
    }
    return pairs.sort((x, y) => y.similarity - x.similarity).slice(0, maxPairs);
}

/** Convenience wrapper returning human-readable duplicate/alias candidates for Deep Reconcile. */
export function findPotentialDuplicateCards(facts = null, { cardEmbeddings = null, maxPairs = 8 } = {}) {
    const active = (Array.isArray(facts?.cards) ? facts.cards : []).filter(c => c && c.status === 'active' && c.kind !== 'note');
    return findSemanticEntityPairs(active, {
        cardEmbeddings,
        embeddingThreshold: 0.87,
        lexicalThreshold: 0.62,
        sameKindOnly: true,
        maxPairs,
    }).map(pair => ({ ...pair, cardA: pair.a, cardB: pair.b }));
}

function buildRecordBigramIndex(recordMeta) {
    if (recordMeta.length <= 40) return null;
    const postings = new Map();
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

function precomputeTransitions(nodes, adj) {
    const n = nodes.length;
    const outTransitions = new Array(n);
    for (let u = 0; u < n; u++) {
        const edges = adj[u];
        if (!edges.length) {
            outTransitions[u] = null;
            continue;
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
            continue;
        }
        outTransitions[u] = edges.map((edge, j) => ({
            to: edge.to,
            prob: eff[j] / denom,
            edge,
        }));
    }
    return outTransitions;
}

/**
 * Builds a sparse entity-memory graph from fact cards, recallable memory records, and causal links.
 * Nodes are indexed 0..N-1 for fast Float64Array power iteration.
 */
export function buildStoryRecallGraph({ facts = null, records = [], causalLinks = [], userName = '', cardEmbeddings = null } = {}) {
    const cards = (Array.isArray(facts?.cards) ? facts.cards : []).filter(card => card && card.kind !== 'note' && card.name);
    const memRecords = Array.isArray(records) ? records.filter(r => r && r.id) : [];
    const openConflictIds = new Set(
        (Array.isArray(facts?.conflicts) ? facts.conflicts : [])
            .filter(c => c?.status === 'open')
            .map(c => c.cardId || findCard(cards, c.name)?.id)
            .filter(Boolean),
    );

    const nodes = [];
    const adj = [];
    const entityIndexById = new Map();
    const recordIndexById = new Map();
    const recordIndicesByFloor = new Map();

    const addNode = node => {
        const idx = nodes.length;
        nodes.push({ idx, ...node });
        adj.push([]);
        return idx;
    };

    const addDirectedEdge = (from, to, weight, label = '', dir = 'sym') => {
        if (from === to || weight <= 0) return;
        const list = adj[from];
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
            Object.entries(card.fields || {}).map(([k, v]) => [k, String(v || '').toLowerCase()]),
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
    const recordMeta = memRecords.map(record => {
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
        for (const floor of floors) {
            if (!recordIndicesByFloor.has(floor)) recordIndicesByFloor.set(floor, []);
            recordIndicesByFloor.get(floor).push(idx);
        }
        const docLower = `${record.title || ''}\n${record.summary || ''}\n${String(record.text || '')}`.toLowerCase();
        return { idx, record, floors, docLower };
    });

    const bigramPostings = buildRecordBigramIndex(recordMeta);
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

    // 3. Layer A: Explicit cross-card relations (highest precision, kind-disambiguated & confidence-weighted)
    for (const src of cardMeta) {
        for (const relItem of src.card.relations || []) {
            const targetName = String(relItem?.target || '').trim();
            const relLabel = clipLabel(relItem?.rel || '关联', 10);
            if (!targetName || targetName.length < 2) continue;
            const targetCard = resolveRelationTarget(cards, targetName, relLabel);
            if (targetCard && entityIndexById.has(targetCard.id)) {
                const dstIdx = entityIndexById.get(targetCard.id);
                const conf = Math.min(src.confidence, nodes[dstIdx].confidence ?? 1);
                addEdge(src.idx, dstIdx, 2.4 * conf, relLabel, relLabel, !GENERIC_EDGE_LABELS.has(relLabel));
            } else {
                const targetLower = targetName.toLowerCase();
                for (const mPos of matchingMemoryIndices([targetLower])) {
                    addEdge(src.idx, recordMeta[mPos].idx, 1.65 * src.confidence, relLabel, relLabel, !GENERIC_EDGE_LABELS.has(relLabel));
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

    for (const src of cardMeta) {
        if (src.card.kind === 'relationship') {
            const partiesText = src.fieldsLower.双方 || '';
            const relSummary = clipLabel(src.card.fields?.当前关系 || '', 8) || '关系';
            const partyIndices = [];
            for (const dst of cardMeta) {
                if (dst.idx === src.idx || isAmbiguousCrossKind(dst, 'person')) continue;
                if (textMentionsAny(partiesText, dst.names)) {
                    partyIndices.push(dst.idx);
                    addEdge(src.idx, dst.idx, 2.0 * Math.min(src.confidence, dst.confidence), '关系', '关系', false);
                }
            }
            for (let i = 0; i < partyIndices.length; i++) {
                for (let j = i + 1; j < partyIndices.length; j++) {
                    const conf = Math.min(src.confidence, nodes[partyIndices[i]].confidence ?? 1, nodes[partyIndices[j]].confidence ?? 1);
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
                addEdge(src.idx, dst.idx, 2.1 * pairConf, '持有者', '持有', true);
            } else if (src.card.kind === 'person' && !isAmbiguousCrossKind(dst, 'item') && textMentionsAny(src.fieldsLower.持有, dst.names)) {
                addEdge(src.idx, dst.idx, 2.1 * pairConf, '持有', '持有', true);
            } else if (src.card.kind === 'thread' && !isAmbiguousCrossKind(dst, 'person') && textMentionsAny(src.fieldsLower.参与者, dst.names)) {
                addEdge(src.idx, dst.idx, 1.9 * pairConf, '参与', '参与', false);
            } else if (src.card.kind === 'place' && !isAmbiguousCrossKind(dst, 'person') && textMentionsAny(src.fieldsLower.常在此处, dst.names)) {
                addEdge(src.idx, dst.idx, 1.6 * pairConf, '常驻', '常驻', false);
            } else if (src.card.kind === 'place' && dst.card.kind === 'place' && textMentionsAny(src.fieldsLower.所属, dst.names)) {
                addEdge(src.idx, dst.idx, 1.85 * pairConf, '所属', '包含', true);
            } else if (src.card.kind === 'person' && dst.card.kind === 'place' && textMentionsAny(src.fieldsLower.处境, dst.names)) {
                addEdge(src.idx, dst.idx, 1.5 * pairConf, '身处', '身处', true);
            } else {
                let matchedField = '提及';
                for (const [key, val] of Object.entries(src.fieldsLower)) {
                    if (val && textMentionsAny(val, dst.names)) {
                        matchedField = key;
                        break;
                    }
                }
                const label = ['起因', '结果', '认知', '目标', '心境', '经历'].includes(matchedField) ? matchedField : '提及';
                addEdge(src.idx, dst.idx, 1.35 * pairConf, label, label, label !== '提及');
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
    for (const src of cardMeta) {
        const linkedFloors = new Set();
        for (const floor of src.floors) {
            const memList = recordIndicesByFloor.get(floor);
            if (!memList?.length) continue;
            linkedFloors.add(floor);
            for (const mIdx of memList) {
                addEdge(src.idx, mIdx, 1.75 * src.confidence, '出场', '出场', false);
            }
        }
        const nameHitSet = matchingMemoryIndices(src.names);
        for (const mPos of nameHitSet) {
            const mem = recordMeta[mPos];
            for (const f of mem.floors) linkedFloors.add(f);
            addEdge(src.idx, mem.idx, 1.45 * src.confidence, '提及', '提及', false);
        }
        if (src.triggers.length) {
            const trigHitSet = matchingMemoryIndices(src.triggers);
            for (const mPos of trigHitSet) {
                if (nameHitSet.has(mPos)) continue;
                const mem = recordMeta[mPos];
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
    }

    // 7. Layer E: Semantic synonymy bridges between near-duplicate/same-kind entities (HippoRAG Synonymy Edges)
    const synonymPairs = findSemanticEntityPairs(cards, { cardEmbeddings, sameKindOnly: true, maxPairs: 32 });
    for (const pair of synonymPairs) {
        const idxA = entityIndexById.get(pair.a.id);
        const idxB = entityIndexById.get(pair.b.id);
        if (idxA === undefined || idxB === undefined) continue;
        const conf = Math.min(nodes[idxA].confidence ?? 1, nodes[idxB].confidence ?? 1);
        const weight = (0.85 + 0.55 * pair.similarity) * conf;
        addEdge(idxA, idxB, weight, '语义相近', '语义相近', false);
    }

    const outTransitions = precomputeTransitions(nodes, adj);

    return {
        nodes,
        adj,
        outTransitions,
        cardMeta,
        recordMeta,
        entityIndexById,
        recordIndexById,
        synonymPairs,
    };
}

function hashVector(vec) {
    if (!Array.isArray(vec) || !vec.length) return '0';
    let h = 2166136261 ^ vec.length;
    for (let i = 0; i < vec.length; i++) {
        h ^= Math.round(Number(vec[i] || 0) * 10000);
        h = Math.imul(h, 16777619);
    }
    return `${vec.length}:${(h >>> 0).toString(16).padStart(8, '0')}`;
}

function hashEmbeddingMap(cardEmbeddings) {
    if (!cardEmbeddings) return '';
    const entries = cardEmbeddings instanceof Map
        ? [...cardEmbeddings.entries()]
        : (typeof cardEmbeddings === 'object' ? Object.entries(cardEmbeddings) : []);
    if (!entries.length) return '';
    entries.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    return hashString(entries.map(([id, vec]) => `${id}=${hashVector(vec)}`).join('|'));
}

function sortedEntriesString(obj, sep = ',', kv = ':') {
    if (!obj || typeof obj !== 'object') return '';
    return Object.entries(obj)
        .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
        .map(([k, v]) => `${k}${kv}${String(v ?? '')}`)
        .join(sep);
}

function computeGraphSignature(facts, records, causalLinks, userName, cardEmbeddings) {
    const cards = (Array.isArray(facts?.cards) ? facts.cards : []).filter(c => c && c.kind !== 'note' && c.name);
    const cardSig = cards.map(c => [
        c.id, c.kind, c.name, c.status, c.confidence || '',
        sortedEntriesString(c.fieldConfidence, ',', ':'),
        sortedEntriesString(Object.fromEntries(Object.entries(c.fieldEvidence || {}).filter(([, ev]) => ev?.stale).map(([k]) => [k, '1'])), ',', ':'),
        (c.userFields || []).join(','),
        (c.aliases || []).join(','),
        (c.triggers || []).join(','),
        (c.relations || []).map(r => `${r?.target || ''}:${r?.rel || ''}`).join(','),
        (c.floors || []).join(','),
        sortedEntriesString(c.asOf, ',', ':'),
        (c.timeline || []).map(t => `${t?.floor ?? ''}:${(t?.floors || []).join(',')}`).join(';'),
        cardCausalFloors(c).join(','),
        sortedEntriesString(c.fields, '\x1f', '='),
    ].join('\x1e')).join('\n');
    const conflictSig = (Array.isArray(facts?.conflicts) ? facts.conflicts : [])
        .filter(c => c?.status === 'open')
        .map(c => `${c.id || ''}:${c.cardId || c.name}:${c.field}`)
        .join(',');
    const recSig = (Array.isArray(records) ? records : [])
        .filter(r => r && r.id)
        .map(r => [
            r.id,
            r.messageId ?? '',
            (Array.isArray(r.sourceMessageIds) ? r.sourceMessageIds : []).join(','),
            r.hash || '',
            hashString(`${r.title || ''}\x1f${r.summary || ''}\x1f${String(r.text || '')}`),
        ].join(':'))
        .join('|');
    const causalSig = (Array.isArray(causalLinks) ? causalLinks : [])
        .map(l => `${l?.cardId || ''}:${l?.name || ''}:${(l?.originFloors || []).join(',')}:${(l?.triggerFloors || []).join(',')}`)
        .join('|');
    const embSig = hashEmbeddingMap(cardEmbeddings);
    return `${facts?.revision ?? 0}|${hashString(cardSig)}|${hashString(conflictSig)}|${hashString(recSig)}|${hashString(causalSig)}|${userName || ''}|${embSig}`;
}

const storyGraphCache = new WeakMap(); // facts -> { signature, graph }

export function getCachedStoryRecallGraph({ facts = null, records = [], causalLinks = [], userName = '', cardEmbeddings = null } = {}) {
    if (!facts || typeof facts !== 'object') {
        return { graph: buildStoryRecallGraph({ facts, records, causalLinks, userName, cardEmbeddings }), cacheHit: false };
    }
    const signature = computeGraphSignature(facts, records, causalLinks, userName, cardEmbeddings);
    const cached = storyGraphCache.get(facts);
    if (cached && cached.signature === signature) {
        return { graph: cached.graph, cacheHit: true };
    }
    const graph = buildStoryRecallGraph({ facts, records, causalLinks, userName, cardEmbeddings });
    storyGraphCache.set(facts, { signature, graph });
    return { graph, cacheHit: false };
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
        const label = edge?.label && !GENERIC_EDGE_LABELS.has(edge.label) ? edge.label : (edge?.label === '语义相近' ? '相近' : '');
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
    alpha = 0.35,
    iterations = 14,
    maxPathHops = 4,
    minRawScore = 0.003,
} = {}) {
    const results = new Map();
    if (!facts || facts?.settings?.enabled === false) return results;
    const cards = Array.isArray(facts.cards) ? facts.cards : [];
    if (!cards.length || !Array.isArray(records) || !records.length) return results;

    const { graph } = getCachedStoryRecallGraph({ facts, records, causalLinks, userName, cardEmbeddings });
    const { nodes, outTransitions, cardMeta, recordMeta } = graph;
    const n = nodes.length;
    if (!n) return results;

    // Map live query-time scores (embeddingScore / lexicalScore) onto the cached graph's memory nodes.
    const liveById = new Map();
    for (const r of records) if (r?.id) liveById.set(r.id, r);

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

    // Soft secondary memory seeds: top records with strong initial semantic/lexical scores radiate outward
    const memCandidates = recordMeta
        .map(m => {
            const live = liveById.get(m.record.id) || m.record;
            return {
                idx: m.idx,
                strength: Math.max(
                    Number(live.embeddingScore || 0) >= 0.32 ? Number(live.embeddingScore || 0) : 0,
                    Number(live.lexicalScore || 0) >= 0.35 ? Number(live.lexicalScore || 0) * 0.85 : 0,
                ),
            };
        })
        .filter(item => item.strength > 0)
        .sort((a, b) => b.strength - a.strength)
        .slice(0, 3);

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

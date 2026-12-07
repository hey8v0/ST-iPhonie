/**
 * Hub-penalized Personalized PageRank (PPR) over 剧情事实 cards + indexed memory records.
 * Pure, local, zero-LLM-call associative multi-hop recall with human-readable explainable paths.
 */
import { cardCausalFloors, cardMentions, cardTriggerHits, findCard, isUserPersonaCard, normalizeName } from '../facts/model.js';

const GENERIC_EDGE_LABELS = new Set(['', '关联', '提及', '出场', '触发', '关系']);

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

function textMentionsAny(lowerHaystack, needles) {
    if (!lowerHaystack || !needles.length) return false;
    for (const needle of needles) {
        if (lowerHaystack.includes(needle)) return true;
    }
    return false;
}

/**
 * Builds a sparse entity-memory graph from fact cards, recallable memory records, and causal links.
 * Nodes are indexed 0..N-1 for fast Float64Array power iteration.
 */
export function buildStoryRecallGraph({ facts = null, records = [], causalLinks = [], userName = '' } = {}) {
    const cards = (Array.isArray(facts?.cards) ? facts.cards : []).filter(card => card && card.kind !== 'note' && card.name);
    const memRecords = Array.isArray(records) ? records.filter(r => r && r.id) : [];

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

    // 1. Register entity nodes
    const cardMeta = cards.map(card => {
        const idx = addNode({
            type: 'entity',
            id: card.id,
            label: card.name,
            kind: card.kind,
            status: card.status || 'active',
            isUserPersona: isUserPersonaCard(card, userName),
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
            names: cardSearchNames(card),
            triggers: (card.triggers || []).map(v => String(v || '').trim().toLowerCase()).filter(v => v.length >= 2),
            fieldsLower,
            allFieldsLower: Object.values(fieldsLower).filter(Boolean).join('\n'),
            floors: cardProvenanceFloors(card),
        };
    });

    // 2. Register memory nodes + floor index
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
        const docLower = `${record.title || ''}\n${record.summary || ''}\n${String(record.text || '').slice(0, 640)}`.toLowerCase();
        return { idx, record, floors, docLower };
    });

    // 3. Layer A: Explicit cross-card relations (highest precision, directed labels)
    for (const src of cardMeta) {
        for (const relItem of src.card.relations || []) {
            const targetName = String(relItem?.target || '').trim();
            const relLabel = clipLabel(relItem?.rel || '关联', 10);
            if (!targetName || targetName.length < 2) continue;
            const targetCard = findCard(cards, targetName);
            if (targetCard && entityIndexById.has(targetCard.id)) {
                const dstIdx = entityIndexById.get(targetCard.id);
                addEdge(src.idx, dstIdx, 2.4, relLabel, relLabel, !GENERIC_EDGE_LABELS.has(relLabel));
            } else {
                const targetLower = targetName.toLowerCase();
                for (const mem of recordMeta) {
                    if (mem.docLower.includes(targetLower)) {
                        addEdge(src.idx, mem.idx, 1.65, relLabel, relLabel, !GENERIC_EDGE_LABELS.has(relLabel));
                    }
                }
            }
        }
    }

    // 4. Layer B: Structured cross-card links (zero-config on existing Fact Cards!)
    for (const src of cardMeta) {
        if (src.card.kind === 'relationship') {
            const partiesText = src.fieldsLower.双方 || '';
            const relSummary = clipLabel(src.card.fields?.当前关系 || '', 8) || '关系';
            const partyIndices = [];
            for (const dst of cardMeta) {
                if (dst.idx === src.idx) continue;
                if (textMentionsAny(partiesText, dst.names)) {
                    partyIndices.push(dst.idx);
                    addEdge(src.idx, dst.idx, 2.0, '关系', '关系', false);
                }
            }
            for (let i = 0; i < partyIndices.length; i++) {
                for (let j = i + 1; j < partyIndices.length; j++) {
                    addEdge(partyIndices[i], partyIndices[j], 1.65, relSummary, relSummary, false);
                }
            }
        }

        if (!src.allFieldsLower) continue;
        for (const dst of cardMeta) {
            if (dst.idx === src.idx || !dst.names.length) continue;
            if (!textMentionsAny(src.allFieldsLower, dst.names)) continue;

            if (src.card.kind === 'item' && textMentionsAny(src.fieldsLower.持有者, dst.names)) {
                addEdge(src.idx, dst.idx, 2.1, '持有者', '持有', true);
            } else if (src.card.kind === 'person' && textMentionsAny(src.fieldsLower.持有, dst.names)) {
                addEdge(src.idx, dst.idx, 2.1, '持有', '持有', true);
            } else if (src.card.kind === 'thread' && textMentionsAny(src.fieldsLower.参与者, dst.names)) {
                addEdge(src.idx, dst.idx, 1.9, '参与', '参与', false);
            } else if (src.card.kind === 'place' && textMentionsAny(src.fieldsLower.常在此处, dst.names)) {
                addEdge(src.idx, dst.idx, 1.6, '常驻', '常驻', false);
            } else if (src.card.kind === 'person' && dst.card.kind === 'place' && textMentionsAny(src.fieldsLower.处境, dst.names)) {
                addEdge(src.idx, dst.idx, 1.5, '身处', '身处', true);
            } else {
                // Find the most informative field that mentions dst
                let matchedField = '提及';
                for (const [key, val] of Object.entries(src.fieldsLower)) {
                    if (val && textMentionsAny(val, dst.names)) {
                        matchedField = key;
                        break;
                    }
                }
                const label = ['起因', '结果', '认知', '目标'].includes(matchedField) ? matchedField : '提及';
                addEdge(src.idx, dst.idx, 1.35, label, label, label !== '提及');
            }
        }
    }

    // 5. Layer C: Causal origin ↔ effect links
    for (const link of Array.isArray(causalLinks) ? causalLinks : []) {
        const cardIdx = link?.cardId && entityIndexById.has(link.cardId) ? entityIndexById.get(link.cardId) : -1;
        const originMems = [];
        for (const floor of link?.originFloors || []) {
            for (const mIdx of recordIndicesByFloor.get(Number(floor)) || []) {
                originMems.push(mIdx);
                if (cardIdx >= 0) addEdge(cardIdx, mIdx, 2.2, '起因', '起因', true);
            }
        }
        const triggerMems = [];
        for (const floor of link?.triggerFloors || []) {
            for (const mIdx of recordIndicesByFloor.get(Number(floor)) || []) {
                triggerMems.push(mIdx);
                if (cardIdx >= 0) addEdge(cardIdx, mIdx, 1.8, '经过', '经过', false);
            }
        }
        const causeLabel = link?.name ? `起因:${clipLabel(link.name, 8)}` : '起因';
        for (const tIdx of triggerMems) {
            for (const oIdx of originMems) {
                addEdge(tIdx, oIdx, 1.85, causeLabel, causeLabel, true);
            }
        }
    }

    // 6. Layer D: Entity ↔ Memory floor provenance & text mentions
    for (const src of cardMeta) {
        const linkedFloors = new Set();
        for (const floor of src.floors) {
            const memList = recordIndicesByFloor.get(floor);
            if (!memList?.length) continue;
            linkedFloors.add(floor);
            for (const mIdx of memList) {
                addEdge(src.idx, mIdx, 1.75, '出场', '出场', false);
            }
        }
        for (const mem of recordMeta) {
            if (textMentionsAny(mem.docLower, src.names)) {
                for (const f of mem.floors) linkedFloors.add(f);
                addEdge(src.idx, mem.idx, 1.45, '提及', '提及', false);
            } else if (src.triggers.length && textMentionsAny(mem.docLower, src.triggers)) {
                for (const f of mem.floors) linkedFloors.add(f);
                addEdge(src.idx, mem.idx, 1.05, '触发', '触发', false);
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

    return {
        nodes,
        adj,
        cardMeta,
        recordMeta,
        entityIndexById,
        recordIndexById,
    };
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
        const label = edge?.label && !GENERIC_EDGE_LABELS.has(edge.label) ? edge.label : '';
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
    alpha = 0.35,
    iterations = 14,
    maxPathHops = 4,
    minRawScore = 0.003,
} = {}) {
    const results = new Map();
    if (!facts || facts?.settings?.enabled === false) return results;
    const cards = Array.isArray(facts.cards) ? facts.cards : [];
    if (!cards.length || !Array.isArray(records) || !records.length) return results;

    const graph = buildStoryRecallGraph({ facts, records, causalLinks, userName });
    const { nodes, adj, cardMeta, recordMeta } = graph;
    const n = nodes.length;
    if (!n) return results;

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
        const w = rawWeight * node.specificity;
        if (w > 0) {
            seedWeights[item.idx] = w;
            entitySeedSum += w;
            seedNodes.push(item.idx);
        }
    }

    // Soft secondary memory seeds: top records with strong initial semantic/lexical scores radiate outward
    const memCandidates = recordMeta
        .map(m => ({
            idx: m.idx,
            strength: Math.max(
                Number(m.record.embeddingScore || 0) >= 0.32 ? Number(m.record.embeddingScore || 0) : 0,
                Number(m.record.lexicalScore || 0) >= 0.45 ? Number(m.record.lexicalScore || 0) * 0.85 : 0,
            ),
        }))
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

    // 2. Precompute degree- & specificity-normalized outgoing transition probabilities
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

    // 3. Sparse power iteration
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

    // 4. Collect propagated PPR mass on memory nodes (excluding direct self-seed teleport)
    const rawByMem = new Map();
    let maxRaw = 0;
    for (const mem of recordMeta) {
        const propagated = Math.max(0, curr[mem.idx] - stay * seed[mem.idx]);
        if (propagated >= minRawScore) {
            rawByMem.set(mem.idx, propagated);
            if (propagated > maxRaw) maxRaw = propagated;
        }
    }
    if (!rawByMem.size || maxRaw <= minRawScore) return results;

    // 5. Extract strongest explainable associative paths (bounded-depth max-product DP, cycle-free)
    const bestStrength = new Float64Array(n);
    const bestParent = new Int32Array(n).fill(-1);
    const bestEdge = new Array(n).fill(null);
    // Separate arrival table for memory nodes so a memory that also acted as a secondary seed still records its incoming entity path.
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

    const denom = Math.max(maxRaw, 0.035);
    const logDenom = Math.log1p(15);
    for (const mem of recordMeta) {
        const raw = rawByMem.get(mem.idx);
        if (!raw) continue;
        const ratio = Math.min(1, raw / denom);
        if (raw / maxRaw < 0.03 && raw < 0.01) continue;
        // Log-compressed normalization preserves 2-hop / 3-hop discoveries without inflating pruned hub noise.
        const graphScore = Number(Math.min(1, Math.log1p(ratio * 15) / logDenom).toFixed(4));
        const chain = reconstructMemChain(mem.idx);
        const { path, pathText } = formatExplainPath(nodes, chain);
        const graphHops = chain.length > 1 ? chain.length - 1 : 0;
        // A named relation must connect the seed to this memory. Shared appearances or mentions may
        // locate the last card's source, but cannot bridge two cards or count as a relationship.
        const terminal = chain.at(-1)?.viaEdge;
        const pathEdges = chain.slice(1, -1);
        const relation = edge => edge?.label && !GENERIC_EDGE_LABELS.has(edge.label);
        const graphRelation = graphHops > 0 && nodes[chain[0].nodeIdx].type === 'entity'
            && pathEdges.every(step => nodes[step.nodeIdx].type === 'entity' && relation(step.viaEdge))
            && (relation(terminal) || (pathEdges.length > 0 && ['出场', '提及'].includes(terminal?.label)));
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

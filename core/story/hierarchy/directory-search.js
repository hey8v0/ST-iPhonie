/**
 * Phase 2: Multi-Strategy Hierarchical Story Directory Search (0 LLM calls, O(1) bounded drill-down).
 *
 * Implements four complementary localization strategies over the incremental hierarchical directory:
 *   1. Top-down coarse-to-fine drill-down: Archive -> Epic -> Stage -> Scene -> Raw Floors
 *      (retains multiple candidate chapters; never performs irreversible single-branch pruning).
 *   2. Bottom-up floor-to-event ascent: Direct BM25/vector seed floors -> owning Scene -> covering Stage/Epic
 *      (recovers sibling details inside the event & discovers related cross-chapter scenes).
 *   3. Reverse high-IDF facet lookup: Query/context people (with aliases), places (with hierarchy ancestors),
 *      key items, and storyTime -> historical scenes with temporal diversity across visits/stages.
 *   4. Cross-chapter / cross-arc link traversal: 1-hop verified `crossRefs` (causal, item, rare entity, place)
 *      connecting remote foreshadowing with later payoffs across distant chapters.
 *
 * Hard safety invariants:
 * - EVERY chapter, scene, cross-ref, independent node, and candidate floor is validated against Phase 1's
 *   `turnScope` (`validateSummaryForUse`, `isFloorAllowedForRecall`, `isFloorAllowedForScene`,
 *   `isFloorRecentVisible`, `isMilestoneValidForUse`) BEFORE contributing any score or propagation.
 * - Invalidated history can NEVER propagate through parent nodes, child nodes, cross-refs, or postings.
 * - High-frequency protagonists and super-long chapters are dampened by IDF + logarithmic span length penalty.
 * - Vague/ungrounded queries (`!hasTopic` or zero lexical/facet grounding) return empty cleanly.
 */
import { normalizeLexicalText, tokenizeBm25Text } from '../vector/bm25-index.js';
import { extractContentTerms } from '../vector/scene-readback.js';
import { extractStoryTimeFromText } from '../facts/scene-frame.js';
import { cardMatchesName, effectiveFieldValue } from '../facts/model.js';
import { resolvePlaceHierarchyWith } from '../facts/place-hierarchy.js';
import { validateDirectoryRuntime } from './directory-index.js';

export const MAX_TOP_CHAPTERS = 5;
export const MAX_DRILL_SCENES = 8;
export const MAX_DRILL_FLOORS = 48;
export const MAX_FLOORS_PER_SCENE = 2;
export const MAX_DIRECTORY_RESULTS = 10;

const STAGE_SPAN_PENALTY_BASE = 12;

function spanLengthPenalty(node) {
    if (!node || node.independent) return 1;
    const span = Math.max(1, (node.endFloor >= node.startFloor && node.startFloor >= 0)
        ? (node.endFloor - node.startFloor + 1)
        : (node.floors?.length || 1));
    if (span <= STAGE_SPAN_PENALTY_BASE) return 1;
    return 1 / (1 + 0.16 * Math.log2(span / STAGE_SPAN_PENALTY_BASE));
}

function facetIdf(postingMap, rawKey, totalDocs, { disableDampening = false, sceneDfMap = null, scenesMap = null } = {}) {
    const key = normalizeLexicalText(rawKey);
    if (!key) return 0;
    let df = 0;
    if (sceneDfMap instanceof Map) {
        df = sceneDfMap.get(key) || 0;
    } else {
        const set = postingMap.get(key);
        if (set?.size) {
            if (scenesMap instanceof Map) {
                for (const id of set) if (scenesMap.has(id)) df += 1;
            } else {
                df = set.size;
            }
        }
    }
    if (!df) return 0;
    if (disableDampening) return 2.0;
    // Smooth IDF strictly calibrated on scene-level DF vs totalScenes: a protagonist appearing in 80% of scenes
    // gets very low weight (~0.18), while an early secondary character or rare item appearing in 1-2 scenes gets high weight (~2.5-5.0).
    const ratio = df / Math.max(1, totalDocs);
    const idf = Math.log(1 + (totalDocs + 1) / (df + 1));
    if (ratio >= 0.45) return idf * 0.25;
    if (ratio >= 0.25) return idf * 0.55;
    return idf;
}

/**
 * Strictly validates a directory node against Phase 1's live `scope` before it can score,
 * drill down, ascend, or traverse `crossRefs`.
 */
function isDirectoryNodeValidInScope(node, scope, state, summaryLookup) {
    if (!node || !scope) return { valid: false, reason: 'missing_node_or_scope' };
    if (node.level === 'archive') return { valid: true, reason: 'archive' };

    // Summary-backed epic / stage / independent scene nodes
    if (node.sourceKind === 'epicSummary' || node.sourceKind === 'stageSummary' || node.sourceKind === 'storySummary'
        || node.sourceKind === 'externalImport' || node.sourceKind === 'carriedOver') {
        const actual = (node.sourceHash && summaryLookup.get(node.sourceHash))
            || (node.summaryId && summaryLookup.get(node.summaryId))
            || null;
        if (!actual) {
            return { valid: false, reason: 'summary_missing' };
        }
        const verdict = scope.validateSummaryForUse(actual);
        if (!verdict.valid) return { valid: false, reason: verdict.reason || 'summary_invalid' };
        return { valid: true, independent: Boolean(verdict.independent), reason: 'valid_summary_node' };
    }

    // Live floor-backed scene node: MUST retain at least one valid, live, allowed, non-recent floor!
    const floors = Array.isArray(node.floors) ? node.floors : [];
    if (!floors.length) return { valid: false, reason: 'empty_scene_floors' };
    let validNonRecent = 0;
    for (let i = 0; i < floors.length; i++) {
        const fl = floors[i];
        if (!scope.isFloorAllowedForScene(fl)) continue;
        if (!scope.isFloorRecentVisible(fl)) validNonRecent += 1;
    }
    if (validNonRecent === 0) return { valid: false, reason: 'scene_all_out_of_scope_or_recent' };
    return { valid: true, reason: 'valid_scene_node' };
}

function buildSummaryLookup(state) {
    const map = new Map();
    for (const list of [state?.epicSummaries, state?.stageSummaries, state?.storySummaries]) {
        for (const item of Array.isArray(list) ? list : []) {
            if (!item) continue;
            if (item.hash && !map.has(item.hash)) map.set(item.hash, item);
            if (item.id && !map.has(item.id)) map.set(item.id, item);
        }
    }
    return map;
}

/**
 * Extracts query + context facet clues (people with aliases, places with ancestors, items, storyTime, terms).
 * Separates direct query clues from recent-context-only clues so unrelated prior conversation topics
 * never hijack reverse-facet recall when the current user query already names a distinct topic.
 */
function extractQueryFacets({ queryText = '', recentContext = '', factsKeywords = [], scopedFacts = null }) {
    const qText = String(queryText || '').trim();
    const ctxText = String(recentContext || '').trim();
    const queryNorm = normalizeLexicalText(qText);
    const contextNorm = normalizeLexicalText(ctxText);
    const queryTerms = extractContentTerms(qText);
    const contextTerms = extractContentTerms(ctxText);
    const queryStoryTime = extractStoryTimeFromText(qText);
    const contextStoryTime = extractStoryTimeFromText(ctxText);

    const queryPeople = new Set();
    const queryPlaces = new Set();
    const queryItems = new Set();
    const ctxPeople = new Set();
    const ctxPlaces = new Set();
    const ctxItems = new Set();
    const matchedCardIds = new Set();

    const cards = Array.isArray(scopedFacts?.cards) ? scopedFacts.cards : [];
    const activeCards = cards.filter(c => c && c.kind !== 'note' && c.name);
    const placeHelper = { cardMatchesName, effectiveFieldValue };

    const checkCard = (card, sourceNorm, isPrimaryQuery) => {
        const candidates = [card.name, ...(card.aliases || [])].filter(v => {
            const clean = String(v || '').trim();
            return clean.length >= 2 || (card.kind === 'person' && /^[\u3400-\u9fff]$/.test(clean));
        });
        const hit = candidates.some(v => sourceNorm.includes(normalizeLexicalText(v)));
        if (!hit) return false;
        matchedCardIds.add(card.id);
        const pTarget = isPrimaryQuery ? queryPeople : ctxPeople;
        const plTarget = isPrimaryQuery ? queryPlaces : ctxPlaces;
        const itTarget = isPrimaryQuery ? queryItems : ctxItems;
        if (card.kind === 'person') {
            pTarget.add(card.name);
            for (const al of card.aliases || []) if (al && al.length >= 2) pTarget.add(al);
        } else if (card.kind === 'place') {
            const h = resolvePlaceHierarchyWith(card, activeCards, placeHelper);
            if (h.chain.length) for (const seg of h.chain) plTarget.add(seg);
            else plTarget.add(card.name);
        } else if (card.kind === 'item') {
            itTarget.add(card.name);
            for (const al of card.aliases || []) if (al && al.length >= 2) itTarget.add(al);
        } else if (card.kind === 'thread' && isPrimaryQuery) {
            for (const k of ['参与者', '起因', '内容']) {
                const v = effectiveFieldValue(card, k);
                if (v) {
                    for (const t of extractContentTerms(v)) if (queryTerms.size < 40) queryTerms.add(t);
                }
            }
        }
        return true;
    };

    for (const card of activeCards) {
        if (!checkCard(card, queryNorm, true) && contextNorm) {
            checkCard(card, contextNorm, false);
        }
    }
    for (const kw of factsKeywords || []) {
        const clean = String(kw || '').trim();
        const kwNorm = normalizeLexicalText(clean);
        if (clean.length < 2 || !kwNorm) continue;
        if (queryNorm.includes(kwNorm)) {
            queryPeople.add(clean);
            queryPlaces.add(clean);
            queryItems.add(clean);
        } else if (contextNorm.includes(kwNorm)) {
            ctxPeople.add(clean);
            ctxPlaces.add(clean);
            ctxItems.add(clean);
        }
    }

    const hasQueryDirectFacet = queryPeople.size > 0 || queryPlaces.size > 0 || queryItems.size > 0 || Boolean(queryStoryTime);
    const hasQueryDirectClue = hasQueryDirectFacet || queryTerms.size >= 2;
    const people = new Set(queryPeople);
    const places = new Set(queryPlaces);
    const items = new Set(queryItems);
    let storyTime = queryStoryTime;
    // Only fall back to recent-context entities/time when the user's current turn is an underspecified/anaphoric follow-up.
    if (!hasQueryDirectClue) {
        for (const v of ctxPeople) people.add(v);
        for (const v of ctxPlaces) places.add(v);
        for (const v of ctxItems) items.add(v);
        if (!storyTime) storyTime = contextStoryTime;
    }

    return {
        queryText: qText,
        queryNorm,
        contextNorm,
        queryTerms,
        contextTerms,
        storyTime,
        hasQueryDirectClue,
        people: [...people],
        places: [...places],
        items: [...items],
        contextPeople: [...ctxPeople],
        contextPlaces: [...ctxPlaces],
        contextItems: [...ctxItems],
        matchedCardIds,
    };
}

/**
 * Formats an explainable directory path string for diagnostics & UI cards (e.g. `阶段「某章节」 › 场景 #40-#43`).
 */
export function formatHierarchyPath(runtime, node, validNodeIds = null) {
    if (!runtime || !node) return '';
    const chain = [];
    let cur = node;
    const seen = new Set();
    while (cur && cur.level !== 'archive' && !seen.has(cur.id)) {
        seen.add(cur.id);
        const tag = cur.level === 'epic' ? '长篇' : cur.level === 'stage' ? '阶段' : '场景';
        chain.unshift(`${tag}「${cur.title}」`);
        const parentId = (cur.parentIds || []).find(pid => pid !== 'dir:archive' && (!validNodeIds || validNodeIds.has(pid)));
        cur = parentId ? runtime.allNodesById.get(parentId) : null;
    }
    return chain.join(' › ');
}

/**
 * Runs multi-strategy hierarchical directory retrieval under strict `scope` isolation.
 *
 * Returns:
 * - `candidates`: bounded list of verified floor / independent-memory candidates ready for joint fusion
 * - `diagnostics`: matched chapters/scenes, channel timings, filtered/rejected counts, and explainable trace
 */
export function searchHierarchyDirectory(runtime, {
    state,
    scope,
    queryText = '',
    recentContext = '',
    factsKeywords = [],
    scopedFacts = null,
    directSeedFloors = [],
    hasTopic = true,
    maxResults = MAX_DIRECTORY_RESULTS,
    ablation = null,
} = {}) {
    const ab = ablation && typeof ablation === 'object' ? ablation : {};
    const idfOpts = { disableDampening: ab.disableIdfDampening === true };
    const t0 = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
    const emptyDiag = (skipReason = '') => ({
        enabled: true,
        ready: validateDirectoryRuntime(runtime) && runtime.indexVersion > 0,
        searchMs: Number(((typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()) - t0).toFixed(2)),
        matchedChapters: [],
        matchedScenes: [],
        candidateFloors: [],
        filteredOutCount: 0,
        filteredReasons: {},
        skipReason,
    });

    if (!validateDirectoryRuntime(runtime) || !scope || runtime.indexVersion === 0) {
        return { candidates: [], diagnostics: emptyDiag('directory_not_ready') };
    }

    const facets = extractQueryFacets({ queryText, recentContext, factsKeywords, scopedFacts });
    const hasExplicitFacet = Boolean(
        facets.people.length > 0
        || facets.places.length > 0
        || facets.items.length > 0
        || facets.storyTime,
    );
    const isDismissiveFiller = !hasExplicitFacet
        && /(?:别再提|别提了|算了.*(?:旧事|以前|过去)|不要再提|翻篇了)/.test(String(queryText || ''));
    const hasAnyClue = isDismissiveFiller
        ? false
        : (hasTopic === false
            ? hasExplicitFacet
            : Boolean(hasTopic || facets.queryTerms.size > 0 || hasExplicitFacet));
    // Reject isolated vague/dismissive queries so we never manufacture false matches.
    if (!hasAnyClue) {
        return { candidates: [], diagnostics: emptyDiag('no_grounded_topic') };
    }

    const summaryLookup = buildSummaryLookup(state);
    const validityMemo = new Map();
    const filteredReasons = {};
    let filteredOutCount = 0;

    const noteFiltered = reason => {
        filteredOutCount += 1;
        filteredReasons[reason] = (filteredReasons[reason] || 0) + 1;
    };

    const isValidNode = node => {
        if (!node) return false;
        if (validityMemo.has(node.id)) return validityMemo.get(node.id);
        const verdict = isDirectoryNodeValidInScope(node, scope, state, summaryLookup);
        validityMemo.set(node.id, verdict.valid);
        if (!verdict.valid) noteFiltered(verdict.reason);
        return verdict.valid;
    };

    const totalScenes = Math.max(1, runtime.scenes.size);
    const allNodes = Array.isArray(runtime.bm25Nodes) && runtime.bm25Nodes.length
        ? runtime.bm25Nodes
        : [...runtime.epics.values(), ...runtime.stages.values(), ...runtime.scenes.values()];
    if (!allNodes.length) {
        return { candidates: [], diagnostics: emptyDiag('empty_directory') };
    }

    // Supplement facet clues directly from directory postings in O(queryTerms + singleCjkNames)
    // so pure-local chats with ZERO fact cards (including single-char Chinese names like "舟"/"林") still localize!
    for (const term of facets.queryTerms) {
        if (runtime.personIndex.has(term) && !facets.people.some(p => normalizeLexicalText(p) === term)) {
            facets.people.push(term);
        }
        if (runtime.placeIndex.has(term) && !facets.places.some(p => normalizeLexicalText(p) === term)) {
            facets.places.push(term);
        }
        if (runtime.itemIndex.has(term) && !facets.items.some(it => normalizeLexicalText(it) === term)) {
            facets.items.push(term);
        }
    }
    // Check single-character concrete speaker names present in `personIndex` against `queryNorm`
    for (const [key] of runtime.personIndex.entries()) {
        if (key.length === 1 && /^[\u3400-\u9fff]$/.test(key) && facets.queryNorm.includes(key)) {
            if (!facets.people.some(p => normalizeLexicalText(p) === key)) {
                facets.people.push(key);
            }
        }
    }

    // Score ALL directory nodes using cached compact node-level BM25 docs (zero per-query string rebuild!).
    const queryTermList = [...new Set([
        ...facets.queryTerms,
        ...facets.people.flatMap(p => tokenizeBm25Text(p)),
        ...facets.places.flatMap(p => tokenizeBm25Text(p)),
        ...facets.items.flatMap(p => tokenizeBm25Text(p)),
    ])].slice(0, 64);

    const bm25Docs = Array.isArray(runtime.bm25Docs) && runtime.bm25Docs.length === allNodes.length
        ? runtime.bm25Docs
        : allNodes.map(n => ({
            id: n.id,
            title: n.title,
            summary: n.events,
            text: `${n.title}\n${n.storyTime}\n${(n.people || []).join(' ')}\n${(n.places || []).join(' ')}\n${(n.items || []).join(' ')}\n${n.events}\n${(n.keywords || []).join(' ')}`,
        }));
    const bm25Scores = queryTermList.length ? runtime.bm25.score(bm25Docs, queryTermList, []) : [];
    const bm25ByNodeId = new Map();
    for (let i = 0; i < allNodes.length; i++) {
        const sc = bm25Scores[i];
        if (sc && sc.lexicalScore > 0) {
            bm25ByNodeId.set(allNodes[i].id, {
                lexicalScore: sc.lexicalScore,
                matchedTerms: sc.matchedTerms || [],
            });
        }
    }

    const personIdfOpts = { ...idfOpts, sceneDfMap: runtime.personSceneDf, scenesMap: runtime.scenes };
    const placeIdfOpts = { ...idfOpts, sceneDfMap: runtime.placeSceneDf, scenesMap: runtime.scenes };
    const itemIdfOpts = { ...idfOpts, sceneDfMap: runtime.itemSceneDf, scenesMap: runtime.scenes };
    const timeIdfOpts = { ...idfOpts, sceneDfMap: runtime.timeSceneDf, scenesMap: runtime.scenes };

    // Helper: accumulate path scores on candidate scene nodes (or independent summary nodes)
    const sceneScoreMap = new Map(); // nodeId -> { node, score, paths: Set, reasons: [], matchedTerms: Set, directGrounded, hasCausalCrossArc, causalOriginFloors, crossRefLabels }
    const addSceneSignal = (node, delta, pathTag, reason, terms = []) => {
        if (!node || !isValidNode(node) || delta <= 0) return;
        let entry = sceneScoreMap.get(node.id);
        if (!entry) {
            entry = {
                node,
                score: 0,
                paths: new Set(),
                reasons: [],
                matchedTerms: new Set(),
                directGrounded: false,
                hasCausalCrossArc: false,
                causalOriginFloors: new Set(),
                crossRefLabels: new Set(),
            };
            sceneScoreMap.set(node.id, entry);
        }
        entry.score += delta;
        entry.paths.add(pathTag);
        if (reason && entry.reasons.length < 4 && !entry.reasons.includes(reason)) entry.reasons.push(reason);
        for (const t of terms) entry.matchedTerms.add(t);
    };

    // ---- PATH A: Top-Down Coarse-to-Fine (Archive -> Epic -> Stage -> Scene) ----
    const chapterCandidates = [];
    if (!ab.disableTopDown) for (const ch of [...runtime.epics.values(), ...runtime.stages.values()]) {
        if (!isValidNode(ch)) continue;
        const bm = bm25ByNodeId.get(ch.id);
        let facetScore = 0;
        const matchedLabels = [];
        for (const p of facets.people) {
            const pNorm = normalizeLexicalText(p);
            if ((ch.people || []).some(cp => normalizeLexicalText(cp) === pNorm)) {
                const w = facetIdf(runtime.personIndex, p, totalScenes, personIdfOpts);
                facetScore += Math.min(0.45, w * 0.14);
                matchedLabels.push(`人物:${p}`);
            }
        }
        for (const pl of facets.places) {
            const plNorm = normalizeLexicalText(pl);
            if ((ch.places || []).some(cp => normalizeLexicalText(cp) === plNorm || normalizeLexicalText(cp).includes(plNorm))) {
                const w = facetIdf(runtime.placeIndex, pl, totalScenes, placeIdfOpts);
                facetScore += Math.min(0.50, w * 0.18);
                matchedLabels.push(`地点:${pl}`);
            }
        }
        for (const it of facets.items) {
            const itNorm = normalizeLexicalText(it);
            if ((ch.items || []).some(ci => normalizeLexicalText(ci) === itNorm)) {
                const w = facetIdf(runtime.itemIndex, it, totalScenes, itemIdfOpts);
                facetScore += Math.min(0.55, w * 0.22);
                matchedLabels.push(`物件:${it}`);
            }
        }
        if (facets.storyTime && ch.storyTime && ch.storyTime === facets.storyTime) {
            facetScore += 0.35;
            matchedLabels.push(`时间:${ch.storyTime}`);
        }
        const lexScore = bm?.lexicalScore || 0;
        const rawTotal = (lexScore * 0.65 + facetScore) * (ab.disableIdfDampening ? 1 : spanLengthPenalty(ch));
        if (rawTotal >= 0.18) {
            chapterCandidates.push({
                node: ch,
                score: rawTotal,
                lexScore,
                facetScore,
                matchedTerms: bm?.matchedTerms || [],
                matchedLabels: matchedLabels.slice(0, 4),
            });
        }
    }
    chapterCandidates.sort((a, b) => b.score - a.score);
    const topChapters = chapterCandidates.slice(0, MAX_TOP_CHAPTERS);

    for (const ch of topChapters) {
        const chNode = ch.node;
        const reason = `篇章下钻「${chNode.title}」${ch.matchedLabels.length ? `(${ch.matchedLabels.slice(0, 2).join('、')})` : ''}`;
        // Drill down from epic -> child stages -> child scenes, or stage -> child scenes (retaining multiple branches!)
        const childSceneIds = new Set();
        const collectChildScenes = parent => {
            for (const cid of parent.childIds || []) {
                const child = runtime.allNodesById.get(cid);
                if (!child || !isValidNode(child)) continue;
                if (child.level === 'scene') childSceneIds.add(child.id);
                else if (child.level === 'stage') collectChildScenes(child);
            }
        };
        collectChildScenes(chNode);
        // Bounded per-chapter drill-down: score child scenes against query before promoting them so giant chapters never dump noise.
        const scoredChildren = [];
        for (const sid of childSceneIds) {
            const sc = runtime.scenes.get(sid);
            if (!sc || !isValidNode(sc)) continue;
            const scBm = bm25ByNodeId.get(sid);
            const scLex = scBm?.lexicalScore || 0;
            const hasDirectSceneOverlap = scLex > 0
                || facets.places.some(pl => (sc.places || []).some(x => normalizeLexicalText(x).includes(normalizeLexicalText(pl))))
                || facets.items.some(it => (sc.items || []).some(x => normalizeLexicalText(x) === normalizeLexicalText(it)))
                || facets.people.some(p => (sc.people || []).some(x => normalizeLexicalText(x) === normalizeLexicalText(p)));
            // Keep both directly matching child scenes AND top compact scenes of a strongly matched chapter (for summary-omitted details!)
            scoredChildren.push({ sc, scLex, hasDirectSceneOverlap, terms: scBm?.matchedTerms || [] });
        }
        scoredChildren.sort((a, b) => Number(b.hasDirectSceneOverlap) - Number(a.hasDirectSceneOverlap) || b.scLex - a.scLex);
        const chapterLimit = ch.score >= 0.45 ? 4 : 2;
        for (const item of scoredChildren.slice(0, chapterLimit)) {
            const boost = Math.min(0.42, ch.score * (item.hasDirectSceneOverlap ? 0.55 : 0.30) + item.scLex * 0.35);
            addSceneSignal(item.sc, boost, 'top_down', reason, item.terms);
        }
        // Independent imported epic/stage with no local child scenes -> keep as direct independent candidate!
        if (chNode.independent && !childSceneIds.size) {
            addSceneSignal(chNode, Math.min(0.75, ch.score), 'top_down_independent', reason, ch.matchedTerms);
        }
    }

    // ---- Direct Scene-Level BM25 (parallel to top-down so omitted/wrong upper summaries NEVER blind us!) ----
    const directSceneHits = [];
    if (!ab.disableSceneBm25) for (const sc of runtime.scenes.values()) {
        const bm = bm25ByNodeId.get(sc.id);
        if (!bm || bm.lexicalScore < 0.22) continue;
        if (!isValidNode(sc)) continue;
        directSceneHits.push({ sc, lex: bm.lexicalScore, terms: bm.matchedTerms });
    }
    directSceneHits.sort((a, b) => b.lex - a.lex);
    for (const item of directSceneHits.slice(0, 6)) {
        addSceneSignal(item.sc, item.lex * 0.55, 'scene_bm25', `场景目录直击「${item.sc.title}」`, item.terms);
        const entry = sceneScoreMap.get(item.sc.id);
        if (entry) entry.directGrounded = true;
    }

    // ---- PATH C: Reverse High-IDF Facet Lookup (People/Aliases, Places/Hierarchy, Items, StoryTime) ----
    // Enforces temporal diversity across distinct stages/time buckets so repeated visits & multi-stage relationships BOTH surface!
    const probeFacetIndex = (postingMap, dfOpts, termsList, facetKind, weightScale) => {
        if (ab.disableReverseFacet) return;
        for (const rawTerm of termsList) {
            const norm = normalizeLexicalText(rawTerm);
            const nodeIds = postingMap.get(norm);
            if (!nodeIds || !nodeIds.size) continue;
            const idf = facetIdf(postingMap, rawTerm, totalScenes, dfOpts);
            if (!ab.disableIdfDampening && idf < 0.25) continue; // Ignore ultra-high-frequency ubiquitous protagonists!
            const validScenes = [];
            for (const nid of nodeIds) {
                const sc = runtime.scenes.get(nid);
                if (sc && isValidNode(sc)) validScenes.push(sc);
            }
            if (!validScenes.length) continue;
            // Temporal diversity: bucket by parent stage (or coarse floor bucket if uncovered) so earliest AND later appearances both get represented!
            validScenes.sort((a, b) => (a.startFloor - b.startFloor));
            const picked = [];
            const seenBuckets = new Set();
            // Prioritize earliest + latest + query-matching scenes up to 4 per facet term
            const ordered = validScenes
                .map((sc, idx) => ({
                    sc,
                    bm: bm25ByNodeId.get(sc.id)?.lexicalScore || 0,
                    isBoundary: idx === 0 || idx === validScenes.length - 1,
                }))
                .sort((a, b) => (b.bm - a.bm) || (Number(b.isBoundary) - Number(a.isBoundary)));
            for (const item of ordered) {
                if (picked.length >= 4) break;
                const bucket = item.sc.parentIds?.find(p => p.startsWith('dir:stage:')) || `span:${Math.floor(Math.max(0, item.sc.startFloor) / 25)}`;
                if (!ab.disableTemporalBucket && seenBuckets.has(bucket) && picked.length >= 2) continue;
                seenBuckets.add(bucket);
                picked.push(item);
            }
            const facetBoost = Math.min(0.55, idf * weightScale);
            for (const item of picked) {
                addSceneSignal(item.sc, facetBoost + item.bm * 0.25, `reverse_${facetKind}`, `反向定位(${facetKind}:${rawTerm})`, [norm]);
                const entry = sceneScoreMap.get(item.sc.id);
                if (entry && idf >= 0.7) entry.directGrounded = true;
            }
        }
    };
    probeFacetIndex(runtime.itemIndex, itemIdfOpts, facets.items, '物件', 0.24);
    probeFacetIndex(runtime.placeIndex, placeIdfOpts, facets.places, '地点', 0.20);
    probeFacetIndex(runtime.personIndex, personIdfOpts, facets.people, '人物', 0.18);
    if (facets.storyTime) probeFacetIndex(runtime.timeIndex, timeIdfOpts, [facets.storyTime], '时间', 0.22);

    // Precompute query term IDF weights upfront so BOTH bottom-up seed validation and intra-scene floor ranking
    // share the exact same information-theoretic rarity threshold (rejecting ubiquitous protagonist/filler noise).
    const queryTermWeights = new Map();
    let totalQueryIdf = 0;
    for (const qt of facets.queryTerms) {
        const df = typeof runtime.bm25.termDocumentFrequency === 'function'
            ? runtime.bm25.termDocumentFrequency(qt)
            : 0;
        const ratio = df / Math.max(1, allNodes.length);
        const rawIdf = Math.log(1 + (allNodes.length + 1) / (df + 1));
        const w = ab.disableIdfDampening
            ? 1.5
            : (ratio >= 0.35 ? rawIdf * 0.08 : (ratio >= 0.20 ? rawIdf * 0.40 : rawIdf));
        const isRare = ab.disableIdfDampening ? true : ratio < 0.30;
        queryTermWeights.set(qt, { weight: w, isRare });
        totalQueryIdf += w;
    }

    // ---- PATH B: Bottom-Up Ascent (Retired from default hot path in Phase 3A) ----
    // Proven 0.0000 marginal recall/MRR gain across both Codex's 15-case audit and the 65-query Phase 3A DEV benchmark
    // (fully subsumed by global BM25F + scene_bm25). Retained strictly opt-in (`ab.enableBottomUp === true`) for diagnostics.
    const seedSceneIds = new Set();
    if (ab.enableBottomUp === true && !ab.disableBottomUp) for (const seedFloor of (directSeedFloors || []).slice(0, 6)) {
        const fl = Number(seedFloor);
        if (!Number.isInteger(fl) || !scope.isFloorAllowedForScene(fl) || scope.isFloorRecentVisible(fl)) continue;
        const sid = runtime.floorToSceneId.get(fl);
        if (!sid) continue;
        const sc = runtime.scenes.get(sid);
        if (!sc || !isValidNode(sc)) continue;
        const seedInfo = scope.getFloorInfo(fl);
        const seedText = String(seedInfo?.cleanedText || '');
        const seedNorm = normalizeLexicalText(seedText);
        const seedTerms = extractContentTerms(seedText);
        let seedMatchesQuery = false;
        for (const qt of facets.queryTerms) {
            if (seedTerms.has(qt) && queryTermWeights.get(qt)?.isRare) {
                seedMatchesQuery = true;
                break;
            }
        }
        if (!seedMatchesQuery) {
            const spNorm = normalizeLexicalText(seedInfo?.message?.name || '');
            seedMatchesQuery = facets.items.some(it => {
                const n = normalizeLexicalText(it);
                return n && seedNorm.includes(n) && facetIdf(runtime.itemIndex, it, totalScenes, itemIdfOpts) >= 0.6;
            }) || facets.places.some(pl => {
                const n = normalizeLexicalText(pl);
                return n && seedNorm.includes(n) && facetIdf(runtime.placeIndex, pl, totalScenes, placeIdfOpts) >= 0.6;
            }) || facets.people.some(p => {
                const n = normalizeLexicalText(p);
                return n && (spNorm === n || seedNorm.includes(n)) && facetIdf(runtime.personIndex, p, totalScenes, personIdfOpts) >= 0.65;
            });
        }
        if (!seedMatchesQuery) {
            noteFiltered('ungrounded_bottom_up_seed');
            continue;
        }
        seedSceneIds.add(sid);
        addSceneSignal(sc, 0.22, 'bottom_up', `直击楼层 #${fl} 归属场景`);
        const entry = sceneScoreMap.get(sid);
        if (entry) entry.directGrounded = true;
    }

    // ---- PATH D: 1-Hop Verified Cross-Chapter / Cross-Arc Link Traversal (`crossRefs`) ----
    // Strictly grounded: traverse FROM grounded candidate scenes AND from the latest 2 live recent scenes
    // ONLY when the crossRef label itself is grounded in current query/context (or a verified causal card tied to query/context)!
    const causalCardsByNormName = new Map();
    for (const card of Array.isArray(scopedFacts?.cards) ? scopedFacts.cards : []) {
        if (!card || card.kind === 'note' || !card.name) continue;
        const originFloors = Array.isArray(card.causalFloors) ? card.causalFloors.filter(Number.isInteger) : [];
        if (!originFloors.length) continue;
        const key = normalizeLexicalText(card.name);
        if (!key) continue;
        if (!causalCardsByNormName.has(key)) causalCardsByNormName.set(key, { card, originFloors: new Set() });
        const bucket = causalCardsByNormName.get(key);
        for (const ofl of originFloors) bucket.originFloors.add(ofl);
    }

    const crossSeedNodes = [...sceneScoreMap.values()]
        .filter(e => e.node.level === 'scene' && !e.node.independent && (e.directGrounded || e.score >= 0.35))
        .sort((a, b) => b.score - a.score)
        .slice(0, 4)
        .map(e => ({ node: e.node, fromRecentLive: false, directGrounded: e.directGrounded }));

    const liveFloorEnd = Math.max(0, runtime.indexedFloorCount - 1);
    const seenRecentSeeds = new Set(crossSeedNodes.map(x => x.node.id));
    let recentLivePicked = 0;
    for (let fl = liveFloorEnd; fl >= Math.max(0, liveFloorEnd - 8) && recentLivePicked < 2; fl--) {
        if (!scope.isFloorAllowedForScene(fl)) continue;
        const sid = runtime.floorToSceneId.get(fl);
        if (!sid || seenRecentSeeds.has(sid)) continue;
        const recentNode = runtime.scenes.get(sid);
        if (!recentNode || recentNode.independent || !recentNode.crossRefs?.length) continue;
        seenRecentSeeds.add(sid);
        crossSeedNodes.push({ node: recentNode, fromRecentLive: true, directGrounded: false });
        recentLivePicked += 1;
    }

    const queryAndContextNorm = `${facets.queryNorm} ${facets.contextNorm}`;
    const activeFacetNorms = new Set([
        ...facets.people.map(normalizeLexicalText),
        ...facets.places.map(normalizeLexicalText),
        ...facets.items.map(normalizeLexicalText),
    ].filter(Boolean));
    if (!ab.disableCrossArc) for (const seed of crossSeedNodes) {
        const seedStage = seed.node.parentIds?.find(p => p.startsWith('dir:stage:')) || '';
        for (const ref of seed.node.crossRefs || []) {
            if (!['causal', 'item', 'entity', 'place'].includes(ref.kind)) continue;
            const labelNorm = normalizeLexicalText(ref.label || '');
            const labelInQuery = labelNorm.length >= 2 && (facets.queryNorm.includes(labelNorm) || activeFacetNorms.has(labelNorm));
            const labelInContext = labelNorm.length >= 2 && facets.contextNorm.includes(labelNorm);
            const causalBucket = ref.kind === 'causal' ? causalCardsByNormName.get(labelNorm) : null;
            let causalGrounded = false;
            if (ref.kind === 'causal') {
                causalGrounded = labelInQuery || labelInContext;
                if (!causalGrounded && causalBucket?.card) {
                    const cardTerms = [
                        causalBucket.card.name,
                        ...(causalBucket.card.aliases || []),
                        ...(causalBucket.card.triggers || []),
                    ].map(normalizeLexicalText).filter(t => t.length >= 2);
                    causalGrounded = cardTerms.some(t => queryAndContextNorm.includes(t));
                    if (!causalGrounded && causalBucket.card.fields) {
                        const fieldText = Object.values(causalBucket.card.fields).map(v => typeof v === 'string' ? v : v?.value || '').join(' ');
                        const fToks = new Set(tokenizeBm25Text(fieldText));
                        const qToks = tokenizeBm25Text(queryAndContextNorm);
                        let sharedRareToks = 0;
                        const seenShared = new Set();
                        for (const tk of qToks) {
                            if (tk.length < 2 || seenShared.has(tk) || !fToks.has(tk)) continue;
                            seenShared.add(tk);
                            const df = typeof runtime.bm25.termDocumentFrequency === 'function'
                                ? runtime.bm25.termDocumentFrequency(tk)
                                : 0;
                            if (df / Math.max(1, allNodes.length) < 0.30) sharedRareToks += 1;
                            if (sharedRareToks >= 2) { causalGrounded = true; break; }
                        }
                    }
                    // Also ground a causal link when the user is directly querying the effect floor itself
                    // (card.floors inside `seed.node` shares >= 2 rare query tokens with `facets.queryText`).
                    if (!causalGrounded && causalBucket.card && Array.isArray(causalBucket.card.floors)) {
                        const seedFloors = new Set(seed.node.floors || []);
                        for (const efl of causalBucket.card.floors) {
                            if (!Number.isInteger(efl) || !seedFloors.has(efl)) continue;
                            const efInfo = scope.getFloorInfo(efl);
                            if (!efInfo?.cleanedText) continue;
                            const efTerms = extractContentTerms(efInfo.cleanedText);
                            let sharedRare = 0;
                            for (const qt of facets.queryTerms) {
                                if (efTerms.has(qt) && queryTermWeights.get(qt)?.isRare) sharedRare += 1;
                                if (sharedRare >= 2) { causalGrounded = true; break; }
                            }
                            if (causalGrounded) break;
                        }
                    }
                }
                if (!causalGrounded) continue;
            } else {
                // Non-causal item/entity/place cross-refs MUST be grounded in the actual query (or context for recent-live/anaphoric follow-ups)
                // so querying about person A NEVER pulls an unrelated side-quest scene that happened to share an unqueried item B!
                const allowed = seed.fromRecentLive || !facets.hasQueryDirectClue
                    ? (labelInQuery || labelInContext)
                    : labelInQuery;
                if (!allowed) continue;
            }
            const target = runtime.scenes.get(ref.targetId);
            if (!target || target.id === seed.node.id || !isValidNode(target)) continue;
            const targetStage = target.parentIds?.find(p => p.startsWith('dir:stage:')) || '';
            const isCrossChapter = Boolean(seedStage && targetStage && seedStage !== targetStage)
                || Math.abs((target.startFloor ?? 0) - (seed.node.startFloor ?? 0)) >= 12;
            const kindBonus = ref.kind === 'causal' ? 0.36 : ref.kind === 'item' ? 0.30 : 0.22;
            const crossScore = Math.min(0.46, kindBonus + (isCrossChapter ? 0.08 : 0));
            addSceneSignal(target, crossScore, 'cross_arc', `跨篇关联(${ref.kind}:${ref.label})`, [ref.label]);
            const targetEntry = sceneScoreMap.get(target.id);
            if (targetEntry) {
                if (labelNorm.length >= 2) targetEntry.crossRefLabels.add(labelNorm);
                if (ref.kind === 'causal') {
                    targetEntry.hasCausalCrossArc = true;
                    if (causalBucket?.originFloors) {
                        for (const ofl of causalBucket.originFloors) targetEntry.causalOriginFloors.add(ofl);
                    }
                }
            }
        }
    }

    if (!sceneScoreMap.size) {
        return { candidates: [], diagnostics: emptyDiag('no_grounded_directory_match') };
    }

    // Select Top-N bounded target scenes with stage diversity cap so one giant stage never crowds out other chapters!
    const rankedScenes = [...sceneScoreMap.values()].sort((a, b) => b.score - a.score);
    const chosenScenes = [];
    const stagePickCounts = new Map();
    for (const entry of rankedScenes) {
        if (chosenScenes.length >= MAX_DRILL_SCENES) break;
        const stageId = entry.node.parentIds?.find(p => p.startsWith('dir:stage:')) || '';
        if (!ab.disableStageCap && stageId) {
            const cnt = stagePickCounts.get(stageId) || 0;
            if (cnt >= 3) {
                noteFiltered('stage_diversity_cap');
                continue;
            }
            stagePickCounts.set(stageId, cnt + 1);
        }
        chosenScenes.push(entry);
    }

    // ---- Fine-Grained Scoped Floor Retrieval Inside Target Scenes (Strictly O(1) bounded <= 48 floors!) ----
    const validNodeIds = new Set([...validityMemo.entries()].filter(([, ok]) => ok).map(([id]) => id));
    const floorCandidates = new Map(); // key ('floor:N' | 'memory:hash') -> candidate object
    let drilledFloors = 0;

    for (const entry of chosenScenes) {
        const node = entry.node;
        const pathText = formatHierarchyPath(runtime, node, validNodeIds);

        // Independent imported/carried-over summary node (no local floors): surface by memoryHash / summaryId!
        const indepHash = node.sourceHash || node.summaryId || '';
        if (node.independent && indepHash) {
            const key = `memory:${indepHash}`;
            const scoreVal = Number(Math.min(0.92, entry.score).toFixed(4));
            if (!floorCandidates.has(key) || floorCandidates.get(key).hierarchyScore < scoreVal) {
                floorCandidates.set(key, {
                    key,
                    isSavedSummary: true,
                    memoryHash: indepHash,
                    messageId: -1,
                    independent: true,
                    nodeId: node.id,
                    nodeTitle: node.title,
                    stageId: '',
                    hierarchyScore: scoreVal,
                    hierarchyFloorDirect: scoreVal,
                    hierarchyPaths: [...entry.paths],
                    hierarchyPathText: pathText || `独立来源「${node.title}」`,
                    hierarchyReason: entry.reasons.join('；'),
                    hierarchyGrounded: entry.directGrounded || entry.score >= 0.35,
                    matchedTerms: [...entry.matchedTerms].slice(0, 8),
                });
            }
            continue;
        }

        const stageId = node.parentIds?.find(p => p.startsWith('dir:stage:')) || '';
        const localFloors = Array.isArray(node.floors) ? node.floors : [];
        const rawLocalStats = [];

        for (let i = 0; i < localFloors.length; i++) {
            if (drilledFloors >= MAX_DRILL_FLOORS) break;
            const fl = localFloors[i];
            if (!scope.isFloorAllowedForRecall(fl)) {
                continue;
            }
            if (scope.isFloorRecentVisible(fl)) {
                noteFiltered('floor_in_recent_window');
                continue;
            }
            const info = scope.getFloorInfo(fl);
            if (!info || !info.cleanedText) {
                noteFiltered('empty_floor');
                continue;
            }
            drilledFloors += 1;
            const floorText = String(info.cleanedText || '');
            const floorNorm = normalizeLexicalText(floorText);
            const floorTerms = extractContentTerms(floorText);
            const matchedQ = [];
            let matchedIdfSum = 0;
            let rareTermHitCount = 0;
            for (const qt of facets.queryTerms) {
                if (floorTerms.has(qt)) {
                    const tw = queryTermWeights.get(qt) || { weight: 1, isRare: true };
                    matchedQ.push(qt);
                    matchedIdfSum += tw.weight;
                    if (tw.isRare) rareTermHitCount += 1;
                }
            }
            let rareFacetHits = 0;
            for (const it of facets.items) {
                const itNorm = normalizeLexicalText(it);
                if (itNorm && floorNorm.includes(itNorm)) {
                    const idf = facetIdf(runtime.itemIndex, it, totalScenes, itemIdfOpts);
                    rareFacetHits += idf >= 0.6 ? 1.5 : 0.25;
                }
            }
            for (const pl of facets.places) {
                const plNorm = normalizeLexicalText(pl);
                if (plNorm && floorNorm.includes(plNorm)) {
                    const idf = facetIdf(runtime.placeIndex, pl, totalScenes, placeIdfOpts);
                    rareFacetHits += idf >= 0.6 ? 1.2 : 0.2;
                }
            }
            let hasQueriedPersonMatch = false;
            for (const p of facets.people) {
                const pNorm = normalizeLexicalText(p);
                const spNorm = normalizeLexicalText(info.message?.name || '');
                if (pNorm && (spNorm === pNorm || floorNorm.includes(pNorm))) {
                    if (facets.queryNorm.includes(pNorm)) hasQueriedPersonMatch = true;
                    const idf = facetIdf(runtime.personIndex, p, totalScenes, personIdfOpts);
                    if (idf >= 1.2) rareFacetHits += 1.4;
                    else if (idf >= 0.65) rareFacetHits += 0.9;
                    else rareFacetHits += 0.05;
                }
            }
            const idfCov = totalQueryIdf > 0 ? matchedIdfSum / totalQueryIdf : 0;
            const speakerName = String(info.message?.name || '').trim();
            const isNarratorFloor = !speakerName || /^(?:旁白|叙述者|叙述|narrator|story|gm|dm)$/i.test(speakerName);
            const hitsCrossRefLabel = entry.crossRefLabels.size > 0
                && [...entry.crossRefLabels].some(lbl => lbl.length >= 2 && floorNorm.includes(lbl));
            rawLocalStats.push({
                fl,
                localIdx: i,
                floorText,
                matchedQ,
                idfCov,
                rareTermHitCount,
                rareFacetHits,
                hasQueriedPersonMatch,
                isNarratorFloor,
                hitsCrossRefLabel,
            });
        }

        const strongLocalizedScene = Boolean(entry.directGrounded && entry.score >= 0.70);
        const sceneHasRareFloorAnchor = rawLocalStats.some(st => st.rareTermHitCount > 0 || st.rareFacetHits >= 0.7 || st.hitsCrossRefLabel);
        const allowQueriedPersonPromotion = strongLocalizedScene && sceneHasRareFloorAnchor;
        const firstStat = rawLocalStats[0] || null;
        const firstIsNarratorStub = Boolean(
            rawLocalStats.length >= 2
            && firstStat
            && firstStat.localIdx === 0
            && firstStat.isNarratorFloor
            && firstStat.floorText.length <= 42,
        );
        const hasSubstantiveDirectFollower = rawLocalStats.some((st, idx) =>
            idx > 0 && !st.isNarratorFloor && (
                st.rareTermHitCount > 0
                || st.rareFacetHits >= 0.4
                || st.hitsCrossRefLabel
                || (allowQueriedPersonPromotion && st.hasQueriedPersonMatch)
            ),
        );
        const isCrossArcTarget = entry.paths.has('cross_arc') && entry.score >= 0.30;

        const scoredLocalFloors = [];
        for (let idx = 0; idx < rawLocalStats.length; idx++) {
            const st = rawLocalStats[idx];
            const { fl, floorText, matchedQ, idfCov, rareTermHitCount, rareFacetHits, hasQueriedPersonMatch, isNarratorFloor, hitsCrossRefLabel } = st;
            const hasDirectSelfHit = rareTermHitCount > 0
                || rareFacetHits >= 0.6
                || hitsCrossRefLabel
                || (allowQueriedPersonPromotion && hasQueriedPersonMatch);

            // Only apply narrator-stub penalty when a subsequent non-narrator turn in the same scene ALSO has direct
            // query/facet/queried-person grounding — never let a 0-overlap dinner/filler turn outrank the actual location floor!
            const narratorStubPenalty = (idx === 0 && firstIsNarratorStub && hasSubstantiveDirectFollower) ? 0.16 : 0;
            // Inside a strongly localized scene (e.g. narrator opened "第3日，雪夜断桥" on floor k, and character delivered
            // the key oath/clue on floor k+1 without repeating the place name), substantive turns that carry direct
            // query/facet/queried-person evidence inherit scene-level localization grounding; 0-overlap filler gets 0!
            const sceneInherited = (!isNarratorFloor && strongLocalizedScene && localFloors.length >= 2 && idx > 0 && hasDirectSelfHit) ? 0.24 : 0;
            const substantiveBonus = (!isNarratorFloor && hasDirectSelfHit) ? 0.10 : 0;

            // Verified causal cross-arc origin floor (supports zero-lexical-overlap distant causal recovery, e.g. 2,400 floors apart!).
            let causalFloorBase = 0;
            if (entry.hasCausalCrossArc && entry.score >= 0.30) {
                const isExplicitOrigin = entry.causalOriginFloors.has(fl);
                const isPrimaryFloor = !entry.causalOriginFloors.size && (!isNarratorFloor || rawLocalStats.length === 1) && idx <= 1;
                if (isExplicitOrigin) causalFloorBase = 0.72;
                else if (isPrimaryFloor) causalFloorBase = 0.44;
            }

            const lexicalFloorDirect = Math.max(0, Math.min(0.88, idfCov * 0.68 + Math.min(0.55, rareFacetHits * 0.24) + sceneInherited + substantiveBonus - narratorStubPenalty));
            const floorDirect = Math.max(lexicalFloorDirect, causalFloorBase);
            const grounded = Boolean(
                rareTermHitCount > 0
                || rareFacetHits >= 0.7
                || sceneInherited > 0
                || causalFloorBase > 0
                || (isCrossArcTarget && (hitsCrossRefLabel || rareFacetHits >= 0.35)),
            );
            // Strictly reject floors that only matched ubiquitous protagonist names or weak ungrounded chapters!
            if (!grounded) {
                noteFiltered('weak_ungrounded_floor');
                continue;
            }
            // Keep raw score UN-CLAMPED for accurate intra-scene ranking so substantive floor beats bare narrator header!
            const rawCombined = floorDirect * 1.15 + Math.min(0.45, entry.score * 0.28);
            const combinedScore = Number(Math.min(0.95, floorDirect * 0.72 + Math.min(0.35, entry.score * 0.28)).toFixed(4));
            scoredLocalFloors.push({
                fl,
                rawCombined,
                combinedScore,
                floorDirect,
                rareTermHitCount,
                grounded: true,
                matchedQ,
            });
        }

        // Fallback for `includeUser: false` chats where the query term sits on a user turn inside this scene:
        // surface the adjacent valid assistant anchor in the same scene so Phase 1 scene read-back can recover the user's line cleanly!
        if (!scoredLocalFloors.length && localFloors.length) {
            let sceneHasUserQueryHit = false;
            for (const fl of localFloors) {
                if (!scope.isFloorAllowedForScene(fl) || scope.isFloorRecentVisible(fl)) continue;
                const info = scope.getFloorInfo(fl);
                if (!info?.cleanedText) continue;
                const fTerms = extractContentTerms(info.cleanedText);
                for (const qt of facets.queryTerms) {
                    const tw = queryTermWeights.get(qt);
                    if (fTerms.has(qt) && tw?.isRare) { sceneHasUserQueryHit = true; break; }
                }
                if (sceneHasUserQueryHit) break;
            }
            if (sceneHasUserQueryHit) {
                for (const fl of localFloors) {
                    if (!scope.isFloorAllowedForRecall(fl) || scope.isFloorRecentVisible(fl)) continue;
                    scoredLocalFloors.push({
                        fl,
                        rawCombined: 0.35 + entry.score * 0.28,
                        combinedScore: Number(Math.min(0.78, 0.32 + Math.min(0.35, entry.score * 0.28)).toFixed(4)),
                        floorDirect: 0.32,
                        rareTermHitCount: 1,
                        grounded: true,
                        matchedQ: [...entry.matchedTerms].slice(0, 4),
                    });
                    break;
                }
            }
        }

        scoredLocalFloors.sort((a, b) => (b.floorDirect - a.floorDirect) || (b.rawCombined - a.rawCombined) || (b.rareTermHitCount - a.rareTermHitCount));
        for (const item of scoredLocalFloors.slice(0, MAX_FLOORS_PER_SCENE)) {
            const key = `floor:${item.fl}`;
            const prev = floorCandidates.get(key);
            if (!prev || item.combinedScore > prev.hierarchyScore) {
                floorCandidates.set(key, {
                    key,
                    isSavedSummary: false,
                    memoryHash: '',
                    messageId: item.fl,
                    independent: false,
                    nodeId: node.id,
                    nodeTitle: node.title,
                    stageId,
                    hierarchyScore: item.combinedScore,
                    hierarchyFloorDirect: Number(item.floorDirect.toFixed(4)),
                    hierarchyPaths: [...entry.paths],
                    hierarchyPathText: pathText || `场景「${node.title}」`,
                    hierarchyReason: entry.reasons.join('；'),
                    hierarchyGrounded: item.grounded,
                    matchedTerms: [...new Set([...item.matchedQ, ...entry.matchedTerms])].slice(0, 8),
                });
            }
        }
    }

    const candidates = [...floorCandidates.values()]
        .sort((a, b) => (b.hierarchyScore - a.hierarchyScore) || Number(b.hierarchyGrounded) - Number(a.hierarchyGrounded) || (a.messageId - b.messageId))
        .slice(0, Math.max(1, maxResults));

    const searchMs = Number(((typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()) - t0).toFixed(2));
    return {
        candidates,
        diagnostics: {
            enabled: true,
            ready: true,
            searchMs,
            matchedChapters: topChapters.map(c => ({
                id: c.node.id,
                level: c.node.level,
                title: c.node.title,
                startFloor: c.node.startFloor,
                endFloor: c.node.endFloor,
                score: Number(c.score.toFixed(3)),
                reasons: c.matchedLabels,
            })),
            matchedScenes: chosenScenes.map(e => ({
                id: e.node.id,
                title: e.node.title,
                startFloor: e.node.startFloor,
                endFloor: e.node.endFloor,
                floors: Array.isArray(e.node.floors) ? [...e.node.floors] : [],
                score: Number(e.score.toFixed(3)),
                paths: [...e.paths],
                pathText: formatHierarchyPath(runtime, e.node, validNodeIds),
                reasons: e.reasons,
            })),
            candidateFloors: candidates.map(c => ({
                messageId: c.messageId,
                memoryHash: c.memoryHash || '',
                score: c.hierarchyScore,
                grounded: c.hierarchyGrounded,
                pathText: c.hierarchyPathText,
                reason: c.hierarchyReason,
            })),
            filteredOutCount,
            filteredReasons,
            skipReason: candidates.length ? '' : 'no_valid_drilled_floors',
        },
    };
}

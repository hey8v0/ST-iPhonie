/**
 * Phase 2: Adaptive Incremental Hierarchical Story Directory Index (0 LLM calls, 0 external deps).
 *
 * Models dynamic SillyTavern RP history as an adaptive multi-level DAG + interval/inverted index:
 *   archive -> epic -> stage -> scene -> floor (by floor ID reference only; NEVER duplicates full raw prose!)
 *
 * Key design properties:
 * - Tolerates missing levels (e.g. raw floors without summaries, stages without epics), overlapping
 *   summary intervals (multi-parent `parentIds[]`), and non-fixed natural narrative scene boundaries.
 * - Keeps external imports and carried-over memories strictly isolated (`independent: true`, `floors: []`),
 *   never auto-binding them to same-numbered local floors.
 * - Supports O(1) steady-state reuse, O(Δ) incremental append, O(1) localized edit/swipe repair,
 *   tail truncation, summary/facts metadata incremental re-linking, safe schema-validated rebuild,
 *   cooperative yielding for mobile responsiveness, and abort/stale-run discarding.
 * - Maintains document-frequency (DF) counts over people/places/items/time so high-frequency protagonists
 *   and super-long arcs never monopolize retrieval.
 */
import { getHash, parseList, stripConfiguredTags, stripPostReplyTags, POST_REPLY_TAGS } from '../shared/text.js';
import { createBm25Index, normalizeLexicalText, tokenizeBm25Text } from '../vector/bm25-index.js';
import { analyzeSceneFloorSignals, evaluateNeighborStep } from '../vector/scene-readback.js';
import {
    computeCleaningKey,
    computeHistoryLineageAnchor,
    isHiddenAllowed,
    isIndependentFactCard,
    isIndependentSummary,
    normalizeVariantKey,
} from '../memory/source-validity.js';
import { coversSummaryFloors, summaryFloorCoverage } from '../summary/source-metadata.js';
import { extractStoryTimeFromText } from '../facts/scene-frame.js';
import { allCardMilestones, cardMatchesName, effectiveFieldValue } from '../facts/model.js';
import { resolvePlaceHierarchyWith } from '../facts/place-hierarchy.js';

export const HIERARCHY_SCHEMA_VERSION = 2;
export const MAX_ADAPTIVE_SCENE_FLOORS = 12;
const MAX_DIGEST_CHARS = 160;
const MAX_CROSS_REFS_PER_NODE = 8;

const DEFAULT_STRIP_TAGS = ['bakemono', 'summaryDraft', 'thinking', 'think', 'reasoning', 'script', 'style', ...POST_REPLY_TAGS];

function uniqueStrings(list = [], limit = 24) {
    const out = [];
    const seen = new Set();
    for (const raw of list) {
        const s = String(raw || '').trim();
        if (!s) continue;
        const norm = normalizeLexicalText(s);
        if (!norm || seen.has(norm)) continue;
        seen.add(norm);
        out.push(s);
        if (out.length >= limit) break;
    }
    return out;
}

function compactDigest(text = '', maxChars = MAX_DIGEST_CHARS) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (clean.length <= maxChars) return clean;
    return `${clean.slice(0, maxChars - 1)}…`;
}

function computeSummaryListSignature(state, scope = null) {
    const parts = [];
    for (const [tag, list] of [
        ['e', state?.epicSummaries],
        ['s', state?.stageSummaries],
        ['t', state?.storySummaries],
    ]) {
        const arr = Array.isArray(list) ? list : [];
        parts.push(`${tag}:${arr.length}`);
        for (let i = 0; i < arr.length; i++) {
            const it = arr[i];
            if (!it) continue;
            const contentHash = getHash(`${it.title || ''}|${it.content || ''}`);
            const validFlag = scope ? (scope.validateSummaryForUse(it).valid ? 1 : 0) : 1;
            parts.push(`${it.hash || it.id || i}:${contentHash}:${it.sourceStart ?? ''}-${it.sourceEnd ?? ''}:${Array.isArray(it.sourceMessageIds) ? it.sourceMessageIds.length : 0}:${it.externalImport ? 1 : 0}${it.carriedOver ? 1 : 0}:${validFlag}`);
        }
    }
    return getHash(parts.join('|'));
}

function computeFactsMetaSignature(facts) {
    if (!facts || facts.settings?.enabled === false) return 'facts:off';
    const cards = Array.isArray(facts.cards) ? facts.cards : [];
    const parts = [`r:${Number(facts.revision ?? 0)}`, `n:${cards.length}`];
    for (let i = 0; i < cards.length; i++) {
        const c = cards[i];
        if (!c) continue;
        const msCount = (c.milestones?.length || 0) + (c.milestoneArchive?.length || 0);
        const aliases = Array.isArray(c.aliases) ? c.aliases.join(',') : '';
        const floors = Array.isArray(c.floors) ? c.floors.join(',') : '';
        const causal = Array.isArray(c.causalFloors) ? c.causalFloors.join(',') : '';
        parts.push(`${c.id || i}:${c.kind || ''}:${c.name || ''}:${aliases}:${floors}:${causal}:${msCount}`);
    }
    return getHash(parts.join('|'));
}

function buildCleanExcludes(state) {
    return [...new Set([
        ...DEFAULT_STRIP_TAGS,
        ...parseList(state?.scanRules?.excludeTags || ''),
        ...parseList(state?.vectorMemory?.excludeTags || ''),
        ...parseList(state?.vectorMemory?.summaryTags || ''),
    ])];
}

function cleanFloorTextForDirectory(raw, excludes, getCleanedBody = null, state = null) {
    if (typeof getCleanedBody === 'function') {
        return String(getCleanedBody(raw, state) || '').trim();
    }
    return stripConfiguredTags(stripPostReplyTags(String(raw || '')), excludes, { unpaired: true }).trim();
}

/**
 * Extracts compact per-floor structural metadata (never stores full raw prose!).
 */
function buildFloorSlot(floorId, message, excludes, getCleanedBody, state) {
    const raw = String(message?.mes || '');
    const cleaned = raw.trim() ? cleanFloorTextForDirectory(raw, excludes, getCleanedBody, state) : '';
    const variantKey = normalizeVariantKey(message);
    const speaker = String(message?.name || (message?.is_user ? '用户' : '')).trim();
    const signals = analyzeSceneFloorSignals(cleaned, speaker, {
        isUser: Boolean(message?.is_user),
        isHidden: Boolean(message?.is_system),
    });
    const storyTime = cleaned ? extractStoryTimeFromText(cleaned) : '';
    const rawSnippet = compactDigest(cleaned, 90);
    return {
        floorId,
        empty: !cleaned,
        variantKey,
        rawHash: getHash(raw),
        cleanedHash: getHash(cleaned),
        rawLen: raw.length,
        cleanedLen: cleaned.length,
        speaker: signals.speaker,
        concreteSpeaker: signals.concreteSpeaker,
        isNarrator: signals.isNarrator,
        isUser: signals.isUser,
        isHidden: signals.isHidden,
        leadingLocation: signals.leadingLocation,
        leadingTimeJump: signals.leadingTimeJump,
        explicitDivider: signals.explicitDivider,
        anaphoricStart: signals.anaphoricStart,
        handoffEnd: signals.handoffEnd,
        dialogueDeixis: signals.dialogueDeixis,
        storyTime,
        snippet: rawSnippet,
        terms: [...signals.terms].slice(0, 20),
    };
}

function hydrateSlotTermsIfNeeded(floorSlots, startIdx, endIdx, liveChat = null, excludes = null, getCleanedBody = null, state = null) {
    for (let i = Math.max(0, startIdx); i <= Math.min(floorSlots.length - 1, endIdx); i++) {
        const slot = floorSlots[i];
        if (!slot || slot.empty || Array.isArray(slot.terms)) continue;
        // Re-hydrate full terms from liveChat[i] ONLY when the floor was actually truncated beyond
        // the 90-char `slot.snippet` (`cleanedLen > 90`), so short floors incur 0 extra `getCleanedBody` calls
        // while long floors NEVER lose keywords beyond char 90 during incremental append/edit/truncate!
        let sourceText = slot.snippet || '';
        const liveMsg = (Number(slot.cleanedLen || 0) > 90 && Array.isArray(liveChat)) ? liveChat[i] : null;
        if (liveMsg && typeof liveMsg.mes === 'string' && liveMsg.mes.trim()) {
            sourceText = cleanFloorTextForDirectory(liveMsg.mes, excludes || [], getCleanedBody, state);
        }
        const signals = analyzeSceneFloorSignals(sourceText, slot.speaker, {
            isUser: slot.isUser,
            isHidden: slot.isHidden,
        });
        slot.terms = [...signals.terms].slice(0, 20);
    }
}

function compactSlotTerms(slot) {
    if (slot && Array.isArray(slot.terms)) {
        slot.terms = null;
    }
}

function slotToMeta(slot) {
    return {
        floorId: slot.floorId,
        speaker: slot.speaker,
        concreteSpeaker: slot.concreteSpeaker,
        isNarrator: slot.isNarrator,
        isUser: slot.isUser,
        isHidden: slot.isHidden,
        text: slot.snippet,
        leadingLocation: slot.leadingLocation,
        leadingTimeJump: slot.leadingTimeJump,
        explicitDivider: slot.explicitDivider,
        anaphoricStart: slot.anaphoricStart,
        handoffEnd: slot.handoffEnd,
        dialogueDeixis: slot.dialogueDeixis,
        terms: new Set(Array.isArray(slot.terms) ? slot.terms : []),
    };
}

/**
 * Checks whether `nextSlot` continues `currentGroup` (adaptive scene boundary check).
 */
function canAppendToSceneGroup(groupSlots, nextSlot, { includeHidden = true } = {}) {
    if (!groupSlots.length || !nextSlot || nextSlot.empty) return false;
    if (groupSlots.length >= MAX_ADAPTIVE_SCENE_FLOORS) return false;
    if (!includeHidden && nextSlot.isHidden) return false;
    const prevSlot = groupSlots[groupSlots.length - 1];
    if (!prevSlot || prevSlot.empty) return false;
    if (!includeHidden && prevSlot.isHidden) return false;
    if (nextSlot.floorId !== prevSlot.floorId + 1) return false;
    // Explicit story time jump or new date header starts a new scene (unless matching the scene's own time).
    const sceneTime = groupSlots.find(s => s.storyTime)?.storyTime || '';
    if (nextSlot.storyTime && nextSlot.storyTime !== sceneTime) {
        return false;
    }
    const sceneSpeakers = new Set();
    const sceneLocations = new Set();
    for (let i = 0; i < groupSlots.length; i++) {
        if (groupSlots[i].concreteSpeaker) sceneSpeakers.add(groupSlots[i].speaker);
        if (groupSlots[i].leadingLocation) sceneLocations.add(groupSlots[i].leadingLocation);
    }
    // An explicit leading location header on a new turn starts a new scene when it introduces
    // a place distinct from the current scene (or breaks away from a prior unlocated stretch).
    if (nextSlot.leadingLocation) {
        const sameLoc = sceneLocations.size > 0 && [...sceneLocations].some(loc =>
            loc === nextSlot.leadingLocation || loc.includes(nextSlot.leadingLocation) || nextSlot.leadingLocation.includes(loc),
        );
        if (!sameLoc) return false;
    }
    // Natural RP continuation: an opening narrator scene-setter (e.g. "第3日，雪夜断桥。...") followed immediately
    // by character dialogue/action with NO new time/location/divider belongs to the same scene!
    if (prevSlot.isNarrator && !nextSlot.explicitDivider && !nextSlot.leadingTimeJump && !nextSlot.storyTime && !nextSlot.leadingLocation) {
        return true;
    }
    const verdict = evaluateNeighborStep({
        edge: slotToMeta(prevSlot),
        neighbor: slotToMeta(nextSlot),
        direction: 'right',
        sceneSpeakers,
        sceneLocations,
    });
    return verdict.ok;
}

/**
 * Segments a contiguous slice of floor slots `[startIdx .. endIdx]` into adaptive scene floor groups.
 * Never uses fixed-length window chopping; breaks on natural narrative boundaries and respects
 * `MAX_ADAPTIVE_SCENE_FLOORS` only as a soft safety cap.
 */
function segmentFloorSlotsIntoGroups(floorSlots, startIdx, endIdx, { includeHidden = true, seedGroup = null } = {}) {
    const groups = [];
    let current = Array.isArray(seedGroup) && seedGroup.length ? [...seedGroup] : [];
    for (let i = startIdx; i <= endIdx; i++) {
        const slot = floorSlots[i];
        if (!slot || slot.empty) {
            if (current.length) { groups.push(current); current = []; }
            continue;
        }
        if (!includeHidden && slot.isHidden) {
            if (current.length) { groups.push(current); current = []; }
            continue;
        }
        if (current.length && canAppendToSceneGroup(current, slot, { includeHidden })) {
            current.push(slot);
        } else {
            if (current.length) groups.push(current);
            current = [slot];
        }
    }
    if (current.length) groups.push(current);
    return groups;
}

/**
 * Builds fast lookup tables over `facts.cards` (O(Cards) once per facts revision) so attaching
 * entities/aliases/places/items/milestones to thousands of scenes stays O(sceneTokens) instead of O(Scenes × Cards).
 */
function buildFactEntityLookup(factsState) {
    const byFloor = new Map(); // floorId -> { cards: Set, milestones: Set }
    const tokenToCards = new Map(); // normalizedToken -> Set<card>
    const personCardsByNormName = new Map(); // normalizedName (incl. single-char CJK speaker names) -> Set<card>
    const cardsById = new Map();
    const placeAncestorsByCardId = new Map();

    const cards = Array.isArray(factsState?.cards) ? factsState.cards : [];
    const activeCards = cards.filter(c => c && c.kind !== 'note' && c.name);
    const placeHelper = { cardMatchesName, effectiveFieldValue };

    const addFloorLink = (fl, card, milestone = null) => {
        if (!Number.isInteger(fl) || fl < 0) return;
        let bucket = byFloor.get(fl);
        if (!bucket) { bucket = { cards: new Set(), milestones: new Set() }; byFloor.set(fl, bucket); }
        if (card) bucket.cards.add(card);
        if (milestone) bucket.milestones.add(milestone);
    };
    const addToken = (raw, card) => {
        const norm = normalizeLexicalText(raw);
        if (!norm || norm.length < 2) return;
        const keys = new Set([norm]);
        // Also index BM25 bigrams/tokens of multi-character CJK names/items so entities embedded inside
        // unspaced Chinese prose sentences ("藏着一枚玄冰玉印") are matched in O(tokens) instead of missed!
        const toks = tokenizeBm25Text(raw);
        for (let i = 0; i < toks.length && i < 6; i++) {
            if (toks[i] && toks[i].length >= 2) keys.add(toks[i]);
        }
        for (const key of keys) {
            let set = tokenToCards.get(key);
            if (!set) { set = new Set(); tokenToCards.set(key, set); }
            set.add(card);
        }
    };
    const addPersonNameKey = (raw, card) => {
        const norm = normalizeLexicalText(raw);
        if (!norm) return;
        if (norm.length < 2 && !/^[\u3400-\u9fff]$/.test(norm)) return;
        let set = personCardsByNormName.get(norm);
        if (!set) { set = new Set(); personCardsByNormName.set(norm, set); }
        set.add(card);
    };

    for (const card of activeCards) {
        cardsById.set(card.id, card);
        addToken(card.name, card);
        for (const al of card.aliases || []) addToken(al, card);
        if (card.kind === 'person') {
            addPersonNameKey(card.name, card);
            for (const al of card.aliases || []) addPersonNameKey(al, card);
        }
        if (card.kind === 'place') {
            const hierarchy = resolvePlaceHierarchyWith(card, activeCards, placeHelper);
            if (hierarchy.chain.length) placeAncestorsByCardId.set(card.id, hierarchy.chain);
        }
        if (!isIndependentFactCard(card)) {
            for (const fl of card.floors || []) addFloorLink(Number(fl), card);
            for (const fl of Object.values(card.asOf || {})) addFloorLink(Number(fl), card);
            for (const fl of card.causalFloors || []) addFloorLink(Number(fl), card);
            for (const ms of allCardMilestones(card)) {
                if (ms && !ms.stale && Number.isInteger(ms.floor) && !ms.sourceChatId) {
                    addFloorLink(ms.floor, card, ms);
                }
            }
        }
    }

    return { activeCards, cardsById, byFloor, tokenToCards, personCardsByNormName, placeAncestorsByCardId };
}

function attachFactsAndFacetsToNode(node, textForScan, factLookup) {
    const people = new Set(node.people || []);
    const places = new Set(node.places || []);
    const items = new Set(node.items || []);
    const cardIds = new Set(node.factCardIds || []);
    const milestoneIds = new Set(node.milestoneIds || []);

    const absorbCard = card => {
        if (!card) return;
        cardIds.add(card.id);
        if (card.kind === 'person') {
            people.add(card.name);
            for (const al of card.aliases || []) if (al && al.length >= 2) people.add(al);
        } else if (card.kind === 'place') {
            const chain = factLookup.placeAncestorsByCardId.get(card.id);
            if (chain?.length) {
                for (const seg of chain) places.add(seg);
            } else {
                places.add(card.name);
            }
        } else if (card.kind === 'item') {
            items.add(card.name);
            for (const al of card.aliases || []) if (al && al.length >= 2) items.add(al);
        }
    };

    // 1. Floor-anchored cards & milestones (only for local floor-backed nodes; NEVER for independent imports!)
    if (!node.independent && Array.isArray(node.floors) && node.floors.length) {
        for (let i = 0; i < node.floors.length; i++) {
            const bucket = factLookup.byFloor.get(node.floors[i]);
            if (!bucket) continue;
            for (const card of bucket.cards) absorbCard(card);
            for (const ms of bucket.milestones) milestoneIds.add(`${ms.id}`);
        }
    }

    // 2. Concrete speaker name lookup (supports single-character CJK names like '舟' -> aliases ['老船长'])
    if (factLookup.personCardsByNormName?.size && Array.isArray(node.people) && node.people.length) {
        for (const p of node.people) {
            const pNorm = normalizeLexicalText(p);
            const matchedCards = pNorm ? factLookup.personCardsByNormName.get(pNorm) : null;
            if (!matchedCards) continue;
            for (const card of matchedCards) absorbCard(card);
        }
    }

    // 3. Token-indexed lexical entity recognition (O(tokens), never O(cards)!)
    if (textForScan && factLookup.tokenToCards.size) {
        const tokens = tokenizeBm25Text(textForScan);
        const normText = normalizeLexicalText(textForScan);
        const checked = new Set();
        for (let i = 0; i < tokens.length; i++) {
            const tok = tokens[i];
            if (checked.has(tok)) continue;
            checked.add(tok);
            const matchedCards = factLookup.tokenToCards.get(tok);
            if (!matchedCards) continue;
            for (const card of matchedCards) {
                const nameNorm = normalizeLexicalText(card.name);
                if (nameNorm && normText.includes(nameNorm)) {
                    absorbCard(card);
                    continue;
                }
                for (const al of card.aliases || []) {
                    const alNorm = normalizeLexicalText(al);
                    if (alNorm && alNorm.length >= 2 && normText.includes(alNorm)) {
                        absorbCard(card);
                        break;
                    }
                }
            }
        }
    }

    node.people = uniqueStrings([...people], 20);
    node.places = uniqueStrings([...places], 16);
    node.items = uniqueStrings([...items], 16);
    node.factCardIds = [...cardIds].slice(0, 24);
    node.milestoneIds = [...milestoneIds].slice(0, 24);
}

function buildSceneEventsFromSlots(groupSlots, summaryHint = '') {
    const digestParts = [];
    if (summaryHint) {
        digestParts.push(compactDigest(summaryHint, 110));
    } else {
        for (let i = 0; i < groupSlots.length && digestParts.length < 3; i++) {
            const s = groupSlots[i];
            if (s?.snippet) digestParts.push(s.speaker ? `${s.speaker}:${compactDigest(s.snippet, 48)}` : compactDigest(s.snippet, 56));
        }
    }
    return compactDigest(digestParts.join(' / '), MAX_DIGEST_CHARS);
}

function buildSceneNodeFromGroup(groupSlots, { storySummaryByFloor = null, factLookup = null, indexVersion = 1, cleaningKey = '' } = {}) {
    const floors = groupSlots.map(s => s.floorId);
    const startFloor = floors[0];
    const endFloor = floors[floors.length - 1];
    const speakers = uniqueStrings(groupSlots.filter(s => s.concreteSpeaker).map(s => s.speaker), 8);
    const locations = uniqueStrings(groupSlots.map(s => s.leadingLocation).filter(Boolean), 6);
    const storyTime = groupSlots.find(s => s.storyTime)?.storyTime || '';

    // Check if an existing storySummary covers part/all of this scene for a richer concise digest (without copying full prose).
    let summaryHint = '';
    if (storySummaryByFloor instanceof Map) {
        for (let i = 0; i < floors.length; i++) {
            const hit = storySummaryByFloor.get(floors[i]);
            if (hit) { summaryHint = hit; break; }
        }
    }

    const events = buildSceneEventsFromSlots(groupSlots, summaryHint);

    const titleParts = [];
    if (storyTime) titleParts.push(storyTime);
    if (locations.length) titleParts.push(locations[0]);
    if (speakers.length) titleParts.push(speakers.slice(0, 2).join('·'));
    const rangeTag = startFloor === endFloor ? `#${startFloor}` : `#${startFloor}-#${endFloor}`;
    const title = titleParts.length ? `${titleParts.join(' · ')}（${rangeTag}）` : `场景 ${rangeTag}`;

    const fpParts = groupSlots.map(s => `${s.floorId}:${s.variantKey}:${s.cleanedHash}`).join('|');
    const sourceVersion = getHash(`${cleaningKey}|${fpParts}`);

    // Collect compact distinctive floor terms across ALL floors in this scene (zero full-prose duplication!)
    // so details buried in later turns or omitted from summaries remain discoverable via scene directory BM25.
    const sceneKeywordSet = new Set();
    for (let i = 0; i < groupSlots.length && sceneKeywordSet.size < 40; i++) {
        for (const t of groupSlots[i].terms || []) {
            if (sceneKeywordSet.size >= 40) break;
            sceneKeywordSet.add(t);
        }
    }

    const node = {
        id: `dir:scene:${startFloor}-${endFloor}`,
        level: 'scene',
        title,
        sourceKind: 'liveFloors',
        sourceHash: sourceVersion,
        independent: false,
        parentIds: [],
        childIds: [],
        crossRefs: [],
        startFloor,
        endFloor,
        floors,
        storyTime,
        people: speakers,
        places: locations,
        items: [],
        _basePeople: [...speakers],
        _basePlaces: [...locations],
        _storySummaryHint: summaryHint,
        keywords: [...sceneKeywordSet],
        events,
        factCardIds: [],
        milestoneIds: [],
        sourceVersion,
        updatedAt: new Date().toISOString(),
        indexVersion,
    };

    if (factLookup) {
        const scanText = `${title}\n${events}\n${groupSlots.map(s => s.snippet).join('\n')}\n${node.keywords.join(' ')}`;
        attachFactsAndFacetsToNode(node, scanText, factLookup);
    }
    return node;
}

function buildSummaryNode(summary, level, { factLookup = null, indexVersion = 1, cleaningKey = '' } = {}) {
    const independent = isIndependentSummary(summary);
    const cov = !independent ? summaryFloorCoverage(summary) : null;
    const rangeSpan = cov && !cov.floors ? (cov.end - cov.start + 1) : 0;
    const isLongRange = Boolean(cov && !cov.floors && rangeSpan > 2000);
    const floors = cov
        ? (cov.floors
            ? [...cov.floors].sort((a, b) => a - b)
            : (isLongRange ? [] : Array.from({ length: rangeSpan }, (_, idx) => cov.start + idx)))
        : [];
    const startFloor = cov ? cov.start : -1;
    const endFloor = cov ? cov.end : -1;
    const content = String(summary?.content || '').trim();
    const storyTime = extractStoryTimeFromText(content) || extractStoryTimeFromText(summary?.title || '');
    const title = String(summary?.title || (level === 'epic' ? '长篇总结' : level === 'stage' ? '阶段总结' : '导入剧情')).trim();
    const events = compactDigest(content, MAX_DIGEST_CHARS);
    const idPrefix = independent ? `dir:${level}:indep:` : `dir:${level}:`;
    const stableKey = String(summary?.hash || summary?.id || getHash(`${level}|${title}|${startFloor}-${endFloor}`));
    const node = {
        id: `${idPrefix}${stableKey}`,
        level,
        title,
        sourceKind: summary?.externalImport || summary?.metadata?.externalImport
            ? 'externalImport'
            : (summary?.carriedOver || summary?.metadata?.carriedOver
                ? 'carriedOver'
                : (level === 'epic' ? 'epicSummary' : level === 'stage' ? 'stageSummary' : 'storySummary')),
        sourceHash: String(summary?.hash || ''),
        summaryId: String(summary?.id || ''),
        independent,
        isLongRange,
        parentIds: [],
        childIds: [],
        crossRefs: [],
        startFloor,
        endFloor,
        floors: independent ? [] : floors,
        coverage: cov,
        storyTime,
        people: [],
        places: [],
        items: [],
        events,
        factCardIds: [],
        milestoneIds: [],
        sourceVersion: getHash(`${cleaningKey}|${stableKey}|${title}|${content}|${startFloor}-${endFloor}|${floors.length}`),
        updatedAt: new Date().toISOString(),
        indexVersion,
    };
    if (factLookup) {
        attachFactsAndFacetsToNode(node, `${title}\n${content}`, factLookup);
    }
    node._ownPeople = [...(node.people || [])];
    node._ownPlaces = [...(node.places || [])];
    node._ownItems = [...(node.items || [])];
    return node;
}

function buildNodeSearchText(node) {
    return [
        node.title,
        node.storyTime,
        (node.people || []).join(' '),
        (node.places || []).join(' '),
        (node.items || []).join(' '),
        node.events,
        (node.keywords || []).join(' '),
    ].filter(Boolean).join('\n');
}

function getOrBuildNodeBm25Doc(node) {
    const sig = `${node.sourceVersion || ''}|${(node.people || []).join(',')}|${(node.places || []).join(',')}|${(node.items || []).join(',')}|${getHash(node.events || '')}`;
    if (node._bm25Doc && node._bm25Sig === sig) return node._bm25Doc;
    const doc = {
        id: node.id,
        title: node.title,
        summary: node.events,
        text: buildNodeSearchText(node),
    };
    node._bm25Doc = doc;
    node._bm25Sig = sig;
    return doc;
}

function addToPosting(map, dfMap, rawKey, node, { allowSingleCjk = false } = {}) {
    const key = normalizeLexicalText(rawKey);
    if (!key) return;
    if (key.length < 2 && !(allowSingleCjk && /^[\u3400-\u9fff]$/.test(key))) return;
    let set = map.get(key);
    if (!set) { set = new Set(); map.set(key, set); }
    if (!set.has(node.id)) {
        set.add(node.id);
        if (node.level === 'scene' && dfMap) {
            dfMap.set(key, (dfMap.get(key) || 0) + 1);
        }
    }
}

function removeNodeFromPostings(runtime, node) {
    if (!node) return;
    const dropFrom = (map, dfMap, list) => {
        for (const raw of list || []) {
            const key = normalizeLexicalText(raw);
            const set = map.get(key);
            if (!set) continue;
            if (set.delete(node.id)) {
                if (!set.size) map.delete(key);
                if (node.level === 'scene' && dfMap) {
                    const next = (dfMap.get(key) || 0) - 1;
                    if (next > 0) dfMap.set(key, next);
                    else dfMap.delete(key);
                }
            }
        }
    };
    dropFrom(runtime.personIndex, runtime.personSceneDf, node.people);
    dropFrom(runtime.placeIndex, runtime.placeSceneDf, node.places);
    dropFrom(runtime.itemIndex, runtime.itemSceneDf, node.items);
    if (node.storyTime) dropFrom(runtime.timeIndex, runtime.timeSceneDf, [node.storyTime]);
    if (node.level === 'scene' && !node.independent) {
        for (const fl of node.floors || []) {
            if (runtime.floorToSceneId.get(fl) === node.id) runtime.floorToSceneId.delete(fl);
        }
    }
}

function indexNodeIntoPostings(runtime, node) {
    if (!node) return;
    for (const p of node.people || []) addToPosting(runtime.personIndex, runtime.personSceneDf, p, node, { allowSingleCjk: true });
    for (const pl of node.places || []) addToPosting(runtime.placeIndex, runtime.placeSceneDf, pl, node);
    for (const it of node.items || []) addToPosting(runtime.itemIndex, runtime.itemSceneDf, it, node);
    if (node.storyTime) addToPosting(runtime.timeIndex, runtime.timeSceneDf, node.storyTime, node);
    if (node.level === 'scene' && !node.independent) {
        for (const fl of node.floors || []) runtime.floorToSceneId.set(fl, node.id);
    }
}

function findCoveringStageIdsForScene(runtime, scene) {
    const hits = new Set();
    for (const fl of scene.floors || []) {
        for (const sid of runtime.floorToStageIds.get(fl) || []) hits.add(sid);
    }
    if (scene.startFloor >= 0 && scene.endFloor >= scene.startFloor) {
        for (const st of runtime.stages.values()) {
            if (st.independent || !st.isLongRange || st.startFloor < 0) continue;
            if (scene.startFloor <= st.endFloor && st.startFloor <= scene.endFloor) hits.add(st.id);
        }
    }
    return hits;
}

function findCoveringEpicIdsForScene(runtime, scene) {
    const hits = new Set();
    for (const fl of scene.floors || []) {
        for (const eid of runtime.floorToEpicIds.get(fl) || []) hits.add(eid);
    }
    if (scene.startFloor >= 0 && scene.endFloor >= scene.startFloor) {
        for (const ep of runtime.epics.values()) {
            if (ep.independent || !ep.isLongRange || ep.startFloor < 0) continue;
            if (scene.startFloor <= ep.endFloor && ep.startFloor <= scene.endFloor) hits.add(ep.id);
        }
    }
    return hits;
}

function recomputeStageRollup(runtime, stage, { refreshBm25Slot = false } = {}) {
    if (!stage || stage.level !== 'stage') return;
    removeNodeFromPostings(runtime, stage);
    const people = [...(stage._ownPeople || [])];
    const places = [...(stage._ownPlaces || [])];
    const items = [...(stage._ownItems || [])];
    for (const cid of stage.childIds || []) {
        const sc = runtime.scenes.get(cid);
        if (!sc) continue;
        if (sc.people?.length && people.length < 48) people.push(...sc.people);
        if (sc.places?.length && places.length < 48) places.push(...sc.places);
        if (sc.items?.length && items.length < 48) items.push(...sc.items);
    }
    stage.people = uniqueStrings(people, 20);
    stage.places = uniqueStrings(places, 16);
    stage.items = uniqueStrings(items, 16);
    indexNodeIntoPostings(runtime, stage);
    if (refreshBm25Slot && Array.isArray(runtime.bm25Nodes) && Array.isArray(runtime.bm25Docs)) {
        const idx = runtime.bm25Nodes.findIndex(n => n.id === stage.id);
        if (idx >= 0) {
            runtime.bm25Docs[idx] = getOrBuildNodeBm25Doc(stage);
        }
    }
}

/**
 * Links adaptive hierarchy edges (archive -> epic -> stage -> scene) supporting missing levels
 * and overlapping intervals (`parentIds[]` multi-parent DAG) + builds cross-chapter `crossRefs`.
 */
function rewireHierarchyLinksAndCrossRefs(runtime, factsState = null) {
    const epics = [...runtime.epics.values()];
    const stages = [...runtime.stages.values()];
    const scenes = [...runtime.scenes.values()];

    runtime.floorToStageIds.clear();
    runtime.floorToEpicIds.clear();

    const archive = runtime.archive;
    archive.childIds = [];
    for (const n of [...epics, ...stages, ...scenes]) {
        n.parentIds = [];
        n.childIds = [];
        n.crossRefs = [];
    }

    const addEdge = (parent, child) => {
        if (!parent || !child || parent.id === child.id) return;
        if (!parent.childIds.includes(child.id)) parent.childIds.push(child.id);
        if (!child.parentIds.includes(parent.id)) child.parentIds.push(parent.id);
    };

    // 1. Epics -> archive root + floor lookup
    for (const epic of epics) {
        addEdge(archive, epic);
        if (!epic.independent) {
            for (const fl of epic.floors || []) {
                let arr = runtime.floorToEpicIds.get(fl);
                if (!arr) { arr = []; runtime.floorToEpicIds.set(fl, arr); }
                arr.push(epic.id);
            }
        }
    }

    // 2. Stages -> covering epic(s) or directly to archive root if uncovered; record overlapping stages as crossRefs
    for (const stage of stages) {
        let attached = false;
        if (!stage.independent && stage.coverage) {
            for (const epic of epics) {
                if (epic.independent || !epic.coverage) continue;
                if (coversSummaryFloors(epic.coverage, stage.coverage)
                    || (stage.startFloor >= epic.startFloor && stage.endFloor <= epic.endFloor)) {
                    addEdge(epic, stage);
                    attached = true;
                }
            }
        }
        if (!attached) addEdge(archive, stage);
        if (!stage.independent) {
            for (const fl of stage.floors || []) {
                let arr = runtime.floorToStageIds.get(fl);
                if (!arr) { arr = []; runtime.floorToStageIds.set(fl, arr); }
                arr.push(stage.id);
            }
        }
    }

    // Detect overlapping stage intervals and link them via crossRefs (expresses non-tree overlaps cleanly!)
    for (let i = 0; i < stages.length; i++) {
        const a = stages[i];
        if (a.independent || a.startFloor < 0) continue;
        for (let j = i + 1; j < stages.length; j++) {
            const b = stages[j];
            if (b.independent || b.startFloor < 0) continue;
            if (a.startFloor <= b.endFloor && b.startFloor <= a.endFloor) {
                if (a.crossRefs.length < MAX_CROSS_REFS_PER_NODE) a.crossRefs.push({ targetId: b.id, kind: 'overlap', label: b.title });
                if (b.crossRefs.length < MAX_CROSS_REFS_PER_NODE) b.crossRefs.push({ targetId: a.id, kind: 'overlap', label: a.title });
            }
        }
    }

    // 3. Scenes -> covering stage(s) (or directly to epic(s) if no stage, or archive root if neither)
    for (const scene of scenes) {
        if (scene.independent) {
            addEdge(archive, scene);
            continue;
        }
        const stageHits = findCoveringStageIdsForScene(runtime, scene);
        if (stageHits.size) {
            for (const sid of stageHits) addEdge(runtime.stages.get(sid), scene);
        } else {
            const epicHits = findCoveringEpicIdsForScene(runtime, scene);
            if (epicHits.size) {
                for (const eid of epicHits) addEdge(runtime.epics.get(eid), scene);
            } else {
                addEdge(archive, scene);
            }
        }
    }
    // Recompute stage facet rollups cleanly from `_own*` + current child scenes and keep postings in sync.
    for (const stage of stages) {
        if (!stage.independent) recomputeStageRollup(runtime, stage);
    }

    // 4. Cross-chapter / cross-arc semantic `crossRefs` (rare items, rare secondary characters, causal links)
    // Strictly bounded: ONLY link across DISTINCT scenes/stages via low-DF facets (df >= 2 && df <= 8) so protagonists never explode edges!
    const totalScenes = Math.max(1, scenes.length);
    const maxRareDf = Math.min(8, Math.max(3, Math.floor(totalScenes * 0.12)));
    const addCrossRef = (fromNode, toNode, kind, label) => {
        if (!fromNode || !toNode || fromNode.id === toNode.id) return;
        if (fromNode.independent || toNode.independent) return;
        if (fromNode.crossRefs.length >= MAX_CROSS_REFS_PER_NODE) return;
        if (fromNode.crossRefs.some(r => r.targetId === toNode.id)) return;
        fromNode.crossRefs.push({ targetId: toNode.id, kind, label });
    };

    const linkByRarePosting = (postingMap, kind) => {
        for (const [term, nodeIds] of postingMap.entries()) {
            const sceneIds = [...nodeIds].filter(id => runtime.scenes.has(id));
            if (sceneIds.length < 2 || sceneIds.length > maxRareDf) continue;
            // Chain adjacent chronological appearances & link first <-> last for distant callbacks
            sceneIds.sort((a, b) => (runtime.scenes.get(a)?.startFloor ?? 0) - (runtime.scenes.get(b)?.startFloor ?? 0));
            for (let i = 0; i < sceneIds.length - 1; i++) {
                const a = runtime.scenes.get(sceneIds[i]);
                const b = runtime.scenes.get(sceneIds[i + 1]);
                addCrossRef(a, b, kind, term);
                addCrossRef(b, a, kind, term);
            }
        }
    };
    linkByRarePosting(runtime.itemIndex, 'item');
    linkByRarePosting(runtime.personIndex, 'entity');
    linkByRarePosting(runtime.placeIndex, 'place');

    // Causal & thread floor links from facts cards -> cross-chapter scene links
    for (const card of Array.isArray(factsState?.cards) ? factsState.cards : []) {
        if (!card || card.kind === 'note' || isIndependentFactCard(card)) continue;
        const originFloors = Array.isArray(card.causalFloors) ? card.causalFloors.filter(Number.isInteger) : [];
        const cardFloors = Array.isArray(card.floors) ? card.floors.filter(Number.isInteger) : [];
        if (originFloors.length && cardFloors.length) {
            for (const ofl of originFloors.slice(0, 3)) {
                const originScene = runtime.scenes.get(runtime.floorToSceneId.get(ofl));
                if (!originScene) continue;
                for (const efl of cardFloors.slice(0, 3)) {
                    const effectScene = runtime.scenes.get(runtime.floorToSceneId.get(efl));
                    if (!effectScene || effectScene.id === originScene.id) continue;
                    addCrossRef(effectScene, originScene, 'causal', card.name);
                    addCrossRef(originScene, effectScene, 'causal', card.name);
                }
            }
        }
    }

    // Re-sync compact node-level BM25 index (reusing cached `_bm25Doc` references for O(1) unchanged skips!)
    const allNodes = [...epics, ...stages, ...scenes];
    const bm25Docs = allNodes.map(getOrBuildNodeBm25Doc);
    runtime.bm25Nodes = allNodes;
    runtime.bm25Docs = bm25Docs;
    runtime.allNodesById.clear();
    runtime.allNodesById.set(archive.id, archive);
    for (const n of allNodes) runtime.allNodesById.set(n.id, n);
    return bm25Docs;
}

/**
 * Cooperative time-budgeted async variant of `rewireHierarchyLinksAndCrossRefs` for large cold builds
 * (5,000 - 20,000 floors) so mobile main-thread slices remain bounded by `timeBudgetMs`.
 */
async function rewireHierarchyLinksAndCrossRefsCooperative(runtime, factsState, {
    yieldToUi = null,
    timeBudgetMs = 10,
    checkAlive = () => true,
} = {}) {
    if (!yieldToUi) {
        return { cancelled: false, bm25Docs: rewireHierarchyLinksAndCrossRefs(runtime, factsState) };
    }
    const now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
    let sliceStart = now();
    const maybeYield = async () => {
        if (timeBudgetMs > 0 && now() - sliceStart >= timeBudgetMs) {
            await yieldToUi();
            if (!checkAlive()) return false;
            sliceStart = now();
        }
        return true;
    };

    const archive = runtime.archive;
    archive.childIds = [];
    archive.crossRefs = [];
    runtime.floorToStageIds.clear();
    runtime.floorToEpicIds.clear();

    const epics = [...runtime.epics.values()];
    const stages = [...runtime.stages.values()];
    const scenes = [...runtime.scenes.values()];

    for (const n of [...epics, ...stages, ...scenes]) {
        n.parentIds = [];
        n.childIds = [];
        n.crossRefs = [];
    }

    const addEdge = (parent, child) => {
        if (!parent || !child || parent.id === child.id) return;
        if (!parent.childIds.includes(child.id)) parent.childIds.push(child.id);
        if (!child.parentIds.includes(parent.id)) child.parentIds.push(parent.id);
    };

    for (const epic of epics) {
        addEdge(archive, epic);
        if (!epic.independent) {
            for (const fl of epic.floors || []) {
                let arr = runtime.floorToEpicIds.get(fl);
                if (!arr) { arr = []; runtime.floorToEpicIds.set(fl, arr); }
                arr.push(epic.id);
            }
        }
    }

    for (const stage of stages) {
        let attached = false;
        if (!stage.independent && stage.coverage) {
            for (const epic of epics) {
                if (epic.independent || !epic.coverage) continue;
                if (coversSummaryFloors(epic.coverage, stage.coverage)
                    || (stage.startFloor >= epic.startFloor && stage.endFloor <= epic.endFloor)) {
                    addEdge(epic, stage);
                    attached = true;
                }
            }
        }
        if (!attached) addEdge(archive, stage);
        if (!stage.independent) {
            for (const fl of stage.floors || []) {
                let arr = runtime.floorToStageIds.get(fl);
                if (!arr) { arr = []; runtime.floorToStageIds.set(fl, arr); }
                arr.push(stage.id);
            }
        }
    }

    for (let i = 0; i < stages.length; i++) {
        const a = stages[i];
        if (a.independent || a.startFloor < 0) continue;
        for (let j = i + 1; j < stages.length; j++) {
            const b = stages[j];
            if (b.independent || b.startFloor < 0) continue;
            if (a.startFloor <= b.endFloor && b.startFloor <= a.endFloor) {
                if (a.crossRefs.length < MAX_CROSS_REFS_PER_NODE) a.crossRefs.push({ targetId: b.id, kind: 'overlap', label: b.title });
                if (b.crossRefs.length < MAX_CROSS_REFS_PER_NODE) b.crossRefs.push({ targetId: a.id, kind: 'overlap', label: a.title });
            }
        }
    }
    if (!(await maybeYield())) return { cancelled: true, bm25Docs: [] };

    for (let i = 0; i < scenes.length; i++) {
        const scene = scenes[i];
        if (scene.independent) {
            addEdge(archive, scene);
        } else {
            const stageHits = findCoveringStageIdsForScene(runtime, scene);
            if (stageHits.size) {
                for (const sid of stageHits) addEdge(runtime.stages.get(sid), scene);
            } else {
                const epicHits = findCoveringEpicIdsForScene(runtime, scene);
                if (epicHits.size) {
                    for (const eid of epicHits) addEdge(runtime.epics.get(eid), scene);
                } else {
                    addEdge(archive, scene);
                }
            }
        }
        if ((i & 63) === 63 && !(await maybeYield())) return { cancelled: true, bm25Docs: [] };
    }

    for (let i = 0; i < stages.length; i++) {
        if (!stages[i].independent) recomputeStageRollup(runtime, stages[i]);
        if ((i & 31) === 31 && !(await maybeYield())) return { cancelled: true, bm25Docs: [] };
    }

    const totalScenes = Math.max(1, scenes.length);
    const maxRareDf = Math.min(8, Math.max(3, Math.floor(totalScenes * 0.12)));
    const addCrossRef = (fromNode, toNode, kind, label) => {
        if (!fromNode || !toNode || fromNode.id === toNode.id) return;
        if (fromNode.independent || toNode.independent) return;
        if (fromNode.crossRefs.length >= MAX_CROSS_REFS_PER_NODE) return;
        if (fromNode.crossRefs.some(r => r.targetId === toNode.id)) return;
        fromNode.crossRefs.push({ targetId: toNode.id, kind, label });
    };

    const linkByRarePosting = async (postingMap, kind) => {
        let count = 0;
        for (const [term, nodeIds] of postingMap.entries()) {
            count++;
            if (nodeIds.size >= 2) {
                const sceneIds = [];
                for (const id of nodeIds) {
                    if (runtime.scenes.has(id)) {
                        sceneIds.push(id);
                        if (sceneIds.length > maxRareDf) break;
                    }
                }
                if (sceneIds.length >= 2 && sceneIds.length <= maxRareDf) {
                    sceneIds.sort((a, b) => (runtime.scenes.get(a)?.startFloor ?? 0) - (runtime.scenes.get(b)?.startFloor ?? 0));
                    for (let i = 0; i < sceneIds.length - 1; i++) {
                        const a = runtime.scenes.get(sceneIds[i]);
                        const b = runtime.scenes.get(sceneIds[i + 1]);
                        addCrossRef(a, b, kind, term);
                        addCrossRef(b, a, kind, term);
                    }
                }
            }
            if ((count & 127) === 127 && !(await maybeYield())) return false;
        }
        return true;
    };
    if (!(await linkByRarePosting(runtime.itemIndex, 'item'))) return { cancelled: true, bm25Docs: [] };
    if (!(await linkByRarePosting(runtime.personIndex, 'entity'))) return { cancelled: true, bm25Docs: [] };
    if (!(await linkByRarePosting(runtime.placeIndex, 'place'))) return { cancelled: true, bm25Docs: [] };

    for (const card of Array.isArray(factsState?.cards) ? factsState.cards : []) {
        if (!card || card.kind === 'note' || isIndependentFactCard(card)) continue;
        const originFloors = Array.isArray(card.causalFloors) ? card.causalFloors.filter(Number.isInteger) : [];
        const cardFloors = Array.isArray(card.floors) ? card.floors.filter(Number.isInteger) : [];
        if (originFloors.length && cardFloors.length) {
            for (const ofl of originFloors.slice(0, 3)) {
                const originScene = runtime.scenes.get(runtime.floorToSceneId.get(ofl));
                if (!originScene) continue;
                for (const efl of cardFloors.slice(0, 3)) {
                    const effectScene = runtime.scenes.get(runtime.floorToSceneId.get(efl));
                    if (!effectScene || effectScene.id === originScene.id) continue;
                    addCrossRef(effectScene, originScene, 'causal', card.name);
                    addCrossRef(originScene, effectScene, 'causal', card.name);
                }
            }
        }
    }

    const allNodes = [...epics, ...stages, ...scenes];
    const bm25Docs = new Array(allNodes.length);
    runtime.allNodesById.clear();
    runtime.allNodesById.set(archive.id, archive);
    for (let i = 0; i < allNodes.length; i++) {
        const n = allNodes[i];
        bm25Docs[i] = getOrBuildNodeBm25Doc(n);
        runtime.allNodesById.set(n.id, n);
        if ((i & 127) === 127 && !(await maybeYield())) return { cancelled: true, bm25Docs: [] };
    }
    runtime.bm25Nodes = allNodes;
    runtime.bm25Docs = bm25Docs;
    return { cancelled: false, bm25Docs };
}

/**
 * Fast O(delta) replacement of removed/added local scenes when summaries and facts are unchanged.
 * Used by both `incremental_append` and localized `incremental_edit` so 10k-20k floor chats stay < 10ms!
 */
function replaceLocalScenesInHierarchy(runtime, removedScenes = [], addedScenes = []) {
    const removedIds = new Set();
    const affectedStageIds = new Set();
    for (const removedScene of removedScenes) {
        if (!removedScene) continue;
        removedIds.add(removedScene.id);
        for (const pid of removedScene.parentIds || []) {
            if (runtime.stages.has(pid)) affectedStageIds.add(pid);
            const parent = runtime.allNodesById.get(pid);
            if (parent?.childIds) {
                const idx = parent.childIds.indexOf(removedScene.id);
                if (idx >= 0) parent.childIds.splice(idx, 1);
            }
        }
        for (const ref of removedScene.crossRefs || []) {
            const other = runtime.allNodesById.get(ref.targetId);
            if (other?.crossRefs) {
                other.crossRefs = other.crossRefs.filter(r => r.targetId !== removedScene.id);
            }
        }
        runtime.allNodesById.delete(removedScene.id);
    }

    const addEdge = (parent, child) => {
        if (!parent || !child || parent.id === child.id) return;
        if (!parent.childIds.includes(child.id)) parent.childIds.push(child.id);
        if (!child.parentIds.includes(parent.id)) child.parentIds.push(parent.id);
    };
    const totalScenes = Math.max(1, runtime.scenes.size);
    const maxRareDf = Math.min(8, Math.max(3, Math.floor(totalScenes * 0.12)));
    const addCrossRef = (fromNode, toNode, kind, label) => {
        if (!fromNode || !toNode || fromNode.id === toNode.id) return;
        if (fromNode.independent || toNode.independent) return;
        if (fromNode.crossRefs.length >= MAX_CROSS_REFS_PER_NODE) return;
        if (fromNode.crossRefs.some(r => r.targetId === toNode.id)) return;
        fromNode.crossRefs.push({ targetId: toNode.id, kind, label });
    };

    for (const scene of addedScenes) {
        runtime.allNodesById.set(scene.id, scene);
        const stageHits = findCoveringStageIdsForScene(runtime, scene);
        if (stageHits.size) {
            for (const sid of stageHits) {
                addEdge(runtime.stages.get(sid), scene);
                affectedStageIds.add(sid);
            }
        } else {
            const epicHits = findCoveringEpicIdsForScene(runtime, scene);
            if (epicHits.size) {
                for (const eid of epicHits) addEdge(runtime.epics.get(eid), scene);
            } else {
                addEdge(runtime.archive, scene);
            }
        }
        // Attach rare-facet crossRefs for this local scene only (O(facets)) using scene-only DF!
        const linkRareForNode = (postingMap, dfMap, list, kind) => {
            for (const raw of list || []) {
                const key = normalizeLexicalText(raw);
                const nodeIds = postingMap.get(key);
                const sceneDf = dfMap ? (dfMap.get(key) || 0) : (nodeIds ? [...nodeIds].filter(id => runtime.scenes.has(id)).length : 0);
                if (!nodeIds || sceneDf < 2 || sceneDf > maxRareDf) continue;
                let prevLatest = null;
                for (const nid of nodeIds) {
                    if (nid === scene.id) continue;
                    const candidate = runtime.scenes.get(nid);
                    if (candidate && (!prevLatest || candidate.startFloor > prevLatest.startFloor)) {
                        prevLatest = candidate;
                    }
                }
                if (prevLatest) {
                    addCrossRef(scene, prevLatest, kind, key);
                    addCrossRef(prevLatest, scene, kind, key);
                }
            }
        };
        linkRareForNode(runtime.itemIndex, runtime.itemSceneDf, scene.items, 'item');
        linkRareForNode(runtime.personIndex, runtime.personSceneDf, scene.people, 'entity');
        linkRareForNode(runtime.placeIndex, runtime.placeSceneDf, scene.places, 'place');
    }

    // Recompute affected parent stages' rolled-up facets & BM25 docs so edited/swiped/removed entities NEVER linger in parent nodes!
    for (const sid of affectedStageIds) {
        const st = runtime.stages.get(sid);
        if (st && !st.independent) recomputeStageRollup(runtime, st, { refreshBm25Slot: true });
    }

    // Update cached bm25Nodes / bm25Docs cleanly
    if (removedIds.size) {
        const nextNodes = [];
        const nextDocs = [];
        for (let i = 0; i < runtime.bm25Nodes.length; i++) {
            if (!removedIds.has(runtime.bm25Nodes[i].id)) {
                nextNodes.push(runtime.bm25Nodes[i]);
                nextDocs.push(runtime.bm25Docs[i]);
            }
        }
        runtime.bm25Nodes = nextNodes;
        runtime.bm25Docs = nextDocs;
    }
    for (const scene of addedScenes) {
        runtime.bm25Nodes.push(scene);
        runtime.bm25Docs.push(getOrBuildNodeBm25Doc(scene));
    }
    runtime.bm25.sync(runtime.bm25Docs);
}

function buildStorySummaryByFloor(state, scope = null) {
    const map = new Map();
    for (const s of state?.storySummaries || []) {
        if (!s || !s.content || isIndependentSummary(s)) continue;
        if (scope && !scope.validateSummaryForUse(s).valid) continue;
        const cov = summaryFloorCoverage(s);
        if (!cov || cov.end - cov.start > 3) continue;
        const ids = cov.floors ? [...cov.floors] : Array.from({ length: cov.end - cov.start + 1 }, (_, i) => cov.start + i);
        for (const fl of ids) {
            if (!map.has(fl)) map.set(fl, String(s.content).trim());
        }
    }
    return map;
}

export function createEmptyDirectoryRuntime() {
    return {
        schemaVersion: HIERARCHY_SCHEMA_VERSION,
        chatIdentity: '',
        cleaningKey: '',
        historyAnchor: '',
        lastExcludeMessageId: null,
        lastFloorShiftSeq: 0,
        indexedFloorCount: 0,
        summarySignature: '',
        factsSignature: '',
        indexVersion: 0,
        dirtyFloors: new Set(),
        floorSlots: [],
        archive: {
            id: 'dir:archive',
            level: 'archive',
            title: '完整存档',
            parentIds: [],
            childIds: [],
            crossRefs: [],
            startFloor: 0,
            endFloor: -1,
            floors: [],
            updatedAt: '',
            indexVersion: 0,
        },
        epics: new Map(),
        stages: new Map(),
        scenes: new Map(),
        allNodesById: new Map(),
        floorToSceneId: new Map(),
        floorToStageIds: new Map(),
        floorToEpicIds: new Map(),
        personIndex: new Map(),
        placeIndex: new Map(),
        itemIndex: new Map(),
        timeIndex: new Map(),
        personSceneDf: new Map(),
        placeSceneDf: new Map(),
        itemSceneDf: new Map(),
        timeSceneDf: new Map(),
        bm25: createBm25Index(),
        bm25Nodes: [],
        bm25Docs: [],
        lastBuildMode: 'empty',
        lastBuildMs: 0,
        lastUpdatedAt: '',
    };
}

export function validateDirectoryRuntime(runtime) {
    if (!runtime || typeof runtime !== 'object') return false;
    if (runtime.schemaVersion !== HIERARCHY_SCHEMA_VERSION) return false;
    if (!(runtime.epics instanceof Map) || !(runtime.stages instanceof Map) || !(runtime.scenes instanceof Map)) return false;
    if (!(runtime.floorToSceneId instanceof Map) || !Array.isArray(runtime.floorSlots)) return false;
    if (!runtime.bm25 || typeof runtime.bm25.score !== 'function') return false;
    return true;
}

export function markDirectoryFloorsDirty(runtime, floors = []) {
    if (!validateDirectoryRuntime(runtime)) return;
    for (const fl of Array.isArray(floors) ? floors : [floors]) {
        const n = Number(fl);
        if (Number.isInteger(n) && n >= 0) runtime.dirtyFloors.add(n);
    }
}

export function summarizeDirectoryStats(runtime) {
    if (!validateDirectoryRuntime(runtime)) {
        return {
            ready: false,
            schemaVersion: HIERARCHY_SCHEMA_VERSION,
            epicCount: 0,
            stageCount: 0,
            sceneCount: 0,
            independentCount: 0,
            totalNodes: 0,
            indexedFloors: 0,
            indexVersion: 0,
            lastBuildMode: 'unbuilt',
            lastBuildMs: 0,
            lastUpdatedAt: '',
        };
    }
    let independentCount = 0;
    for (const n of [...runtime.epics.values(), ...runtime.stages.values(), ...runtime.scenes.values()]) {
        if (n.independent) independentCount += 1;
    }
    return {
        ready: runtime.indexVersion > 0,
        schemaVersion: runtime.schemaVersion,
        epicCount: runtime.epics.size,
        stageCount: runtime.stages.size,
        sceneCount: runtime.scenes.size,
        independentCount,
        totalNodes: runtime.epics.size + runtime.stages.size + runtime.scenes.size,
        indexedFloors: runtime.indexedFloorCount,
        indexVersion: runtime.indexVersion,
        lastBuildMode: runtime.lastBuildMode,
        lastBuildMs: runtime.lastBuildMs,
        lastUpdatedAt: runtime.lastUpdatedAt,
    };
}

/**
 * Incrementally synchronizes (or safely builds/rebuilds) the hierarchical story directory.
 *
 * Strictly avoids full-history traversal on hot steady-state turns (O(1)), new message appends (O(Δ)),
 * single-floor edits/swipes (O(1) local window), and tail rollbacks.
 */
export async function syncHierarchyDirectory(runtime, {
    state,
    chat = [],
    chatIdentity = '',
    excludeMessageId = null,
    scope = null,
    scopedFacts = null,
    getCleanedBody = null,
    forceRebuild = false,
    signal = null,
    isCurrent = () => true,
    yieldEvery = 256,
    timeBudgetMs = 10,
    yieldToUi = null,
} = {}) {
    const t0 = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
    const liveChat = Array.isArray(chat) ? chat : [];
    const normIdentity = String(chatIdentity || state?.chatGuard?.ownerChatId || '').trim();
    const cleaningKey = computeCleaningKey(state);
    const historyAnchor = computeHistoryLineageAnchor(liveChat);
    const effectiveFacts = scopedFacts || (scope && state?.facts ? scope.buildScopedFactsState(state.facts) : state?.facts);
    const summarySig = computeSummaryListSignature(state, scope);
    const factsSig = computeFactsMetaSignature(effectiveFacts);
    const floorShiftSeq = Number(state?._floorShiftSeq || 0);
    const includeHidden = isHiddenAllowed(state);
    const excludes = buildCleanExcludes(state);

    const checkAlive = () => {
        if (signal?.aborted || !isCurrent()) return false;
        return true;
    };

    const validRuntime = !forceRebuild && validateDirectoryRuntime(runtime) && runtime.indexVersion > 0;
    const normExclude = Number.isInteger(excludeMessageId) ? excludeMessageId : null;
    // Compute effective dirty floors on a local copy — NEVER mutate live `runtime` before committing an incremental path!
    const effectiveDirtyFloors = new Set(validRuntime ? runtime.dirtyFloors : []);
    if (validRuntime && runtime.lastExcludeMessageId !== normExclude) {
        if (Number.isInteger(runtime.lastExcludeMessageId) && runtime.lastExcludeMessageId >= 0) {
            effectiveDirtyFloors.add(runtime.lastExcludeMessageId);
        }
        if (Number.isInteger(normExclude) && normExclude >= 0) {
            effectiveDirtyFloors.add(normExclude);
        }
    }
    const commitMeta = target => {
        target.lastExcludeMessageId = normExclude;
        target.lastFloorShiftSeq = floorShiftSeq;
        target.dirtyFloors.clear();
    };
    const sameContext = validRuntime
        && runtime.chatIdentity === normIdentity
        && runtime.cleaningKey === cleaningKey
        && (runtime.lastFloorShiftSeq ?? 0) === floorShiftSeq;

    // Helper to verify whether a prefix of `runtime.floorSlots` is still intact at head/mid/tail probes (O(1) with rawHash).
    const prefixIntact = prefixLen => {
        if (prefixLen <= 0) return true;
        const probes = new Set([
            0, 1,
            prefixLen - 1, prefixLen - 2, prefixLen - 3, prefixLen - 4,
            prefixLen >> 1, prefixLen >> 2, (prefixLen * 3) >> 2,
        ]);
        for (const idx of probes) {
            if (idx < 0 || idx >= prefixLen || idx >= liveChat.length) continue;
            const prev = runtime.floorSlots[idx];
            const msg = liveChat[idx];
            if (!prev || !msg) return false;
            const rawStr = String(msg.mes || '');
            if (prev.variantKey !== normalizeVariantKey(msg)) return false;
            if (prev.rawLen !== rawStr.length) return false;
            if (prev.rawHash !== undefined && prev.rawHash !== getHash(rawStr)) return false;
            if (prev.isHidden !== Boolean(msg.is_system)) return false;
        }
        return true;
    };

    // 1. O(1) Steady-State Fast Path: exact same chat, length, lineage anchor, cleaning rules, summaries, facts, and zero dirty floors.
    if (sameContext
        && runtime.indexedFloorCount === liveChat.length
        && runtime.historyAnchor === historyAnchor
        && runtime.summarySignature === summarySig
        && runtime.factsSignature === factsSig
        && effectiveDirtyFloors.size === 0
        && prefixIntact(liveChat.length)) {
        commitMeta(runtime);
        runtime.lastBuildMode = 'cached';
        runtime.lastBuildMs = Number(((typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()) - t0).toFixed(2));
        return { runtime, mode: 'cached', stats: summarizeDirectoryStats(runtime) };
    }

    const factLookup = buildFactEntityLookup(effectiveFacts);
    const storySummaryByFloor = buildStorySummaryByFloor(state, scope);

    const syncUpperSummaries = target => {
        // Rebuild epic, stage, and independent story-summary nodes cleanly (bounded by summary count, typically < 100).
        for (const n of target.epics.values()) removeNodeFromPostings(target, n);
        for (const n of target.stages.values()) removeNodeFromPostings(target, n);
        for (const [id, n] of [...target.scenes.entries()]) {
            if (n.independent) {
                removeNodeFromPostings(target, n);
                target.scenes.delete(id);
            }
        }
        target.epics.clear();
        target.stages.clear();

        for (const ep of state?.epicSummaries || []) {
            if (!ep || !ep.content) continue;
            const node = buildSummaryNode(ep, 'epic', { factLookup, indexVersion: target.indexVersion, cleaningKey });
            target.epics.set(node.id, node);
            indexNodeIntoPostings(target, node);
        }
        for (const st of state?.stageSummaries || []) {
            if (!st || !st.content) continue;
            const node = buildSummaryNode(st, 'stage', { factLookup, indexVersion: target.indexVersion, cleaningKey });
            target.stages.set(node.id, node);
            indexNodeIntoPostings(target, node);
        }
        // Independent external imports / carried-over story summaries become independent scene nodes (never bound to local floor numbers!).
        for (const ss of state?.storySummaries || []) {
            if (!ss || !ss.content || !isIndependentSummary(ss)) continue;
            const node = buildSummaryNode(ss, 'scene', { factLookup, indexVersion: target.indexVersion, cleaningKey });
            target.scenes.set(node.id, node);
            indexNodeIntoPostings(target, node);
        }
    };

    // 2. Incremental Metadata-Only Path (summaries or facts changed, chat floors untouched!)
    if (sameContext
        && runtime.indexedFloorCount === liveChat.length
        && runtime.historyAnchor === historyAnchor
        && effectiveDirtyFloors.size === 0
        && prefixIntact(liveChat.length)) {
        commitMeta(runtime);
        runtime.indexVersion += 1;
        const summaryChanged = runtime.summarySignature !== summarySig;
        const factsChanged = runtime.factsSignature !== factsSig;
        if (summaryChanged || factsChanged) {
            // Re-sync storySummary digests & re-attach updated facts/aliases/places/milestones cleanly from immutable base facets!
            for (const scene of runtime.scenes.values()) {
                if (scene.independent) continue;
                let eventsChanged = false;
                if (summaryChanged) {
                    let nextHint = '';
                    for (const fl of scene.floors || []) {
                        const hit = storySummaryByFloor.get(fl);
                        if (hit) { nextHint = hit; break; }
                    }
                    if (nextHint !== (scene._storySummaryHint || '')) {
                        const groupSlots = (scene.floors || []).map(fl => runtime.floorSlots[fl]).filter(Boolean);
                        scene._storySummaryHint = nextHint;
                        scene.events = buildSceneEventsFromSlots(groupSlots, nextHint);
                        eventsChanged = true;
                    }
                }
                if (factsChanged || eventsChanged) {
                    removeNodeFromPostings(runtime, scene);
                    scene.people = [...(scene._basePeople || [])];
                    scene.places = [...(scene._basePlaces || [])];
                    scene.items = [];
                    scene.factCardIds = [];
                    scene.milestoneIds = [];
                    const slotSnippets = (scene.floors || []).map(fl => runtime.floorSlots[fl]?.snippet || '').filter(Boolean).join('\n');
                    const scanText = `${scene.title}\n${scene.events}\n${slotSnippets}\n${(scene.keywords || []).join(' ')}`;
                    attachFactsAndFacetsToNode(scene, scanText, factLookup);
                    indexNodeIntoPostings(runtime, scene);
                }
            }
        }
        syncUpperSummaries(runtime);
        if (yieldToUi && runtime.scenes.size >= 200) {
            const rewireRes = await rewireHierarchyLinksAndCrossRefsCooperative(runtime, effectiveFacts, {
                yieldToUi,
                timeBudgetMs,
                checkAlive,
            });
            if (rewireRes.cancelled || !checkAlive()) {
                return { runtime: null, cancelled: true, mode: 'cancelled', stats: summarizeDirectoryStats(runtime) };
            }
            const bm25Prepared = await runtime.bm25.prepare(runtime.bm25Docs, {
                yieldEvery: 128,
                timeBudgetMs,
                yieldToUi,
                isCurrent: checkAlive,
            });
            if (!bm25Prepared || !checkAlive()) {
                return { runtime: null, cancelled: true, mode: 'cancelled', stats: summarizeDirectoryStats(runtime) };
            }
        } else {
            rewireHierarchyLinksAndCrossRefs(runtime, effectiveFacts);
            runtime.bm25.sync(runtime.bm25Docs);
        }
        runtime.summarySignature = summarySig;
        runtime.factsSignature = factsSig;
        runtime.lastBuildMode = 'incremental_meta';
        runtime.lastBuildMs = Number(((typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()) - t0).toFixed(2));
        runtime.lastUpdatedAt = new Date().toISOString();
        return { runtime, mode: 'incremental_meta', stats: summarizeDirectoryStats(runtime) };
    }

    // 3. Incremental Append Path (new message(s) appended at tail, prefix unchanged, zero dirty floors inside indexed prefix!)
    const hasDirtyInIndexedPrefix = [...effectiveDirtyFloors].some(fl => fl < runtime.indexedFloorCount);
    if (sameContext
        && liveChat.length > runtime.indexedFloorCount
        && !hasDirtyInIndexedPrefix
        && prefixIntact(runtime.indexedFloorCount)) {
        const oldLen = runtime.indexedFloorCount;
        commitMeta(runtime);
        runtime.indexVersion += 1;

        // Extract ONLY newly appended floors [oldLen .. liveChat.length - 1]
        for (let i = oldLen; i < liveChat.length; i++) {
            runtime.floorSlots[i] = buildFloorSlot(i, liveChat[i], excludes, getCleanedBody, state);
        }
        runtime.floorSlots.length = liveChat.length;

        // Find the last local scene (if any) to see if appended floors continue it
        let seedGroup = null;
        let lastScene = null;
        for (let f = oldLen - 1; f >= 0; f--) {
            const sid = runtime.floorToSceneId.get(f);
            if (sid && runtime.scenes.has(sid)) {
                lastScene = runtime.scenes.get(sid);
                break;
            }
        }
        if (lastScene && !lastScene.independent && lastScene.endFloor === oldLen - 1) {
            hydrateSlotTermsIfNeeded(runtime.floorSlots, lastScene.startFloor, lastScene.endFloor, liveChat, excludes, getCleanedBody, state);
            seedGroup = lastScene.floors.map(fl => runtime.floorSlots[fl]).filter(Boolean);
            removeNodeFromPostings(runtime, lastScene);
            runtime.scenes.delete(lastScene.id);
        }

        const newGroups = segmentFloorSlotsIntoGroups(runtime.floorSlots, oldLen, liveChat.length - 1, { includeHidden, seedGroup });
        const addedScenes = [];
        for (let gi = 0; gi < newGroups.length; gi++) {
            const grp = newGroups[gi];
            const node = buildSceneNodeFromGroup(grp, { storySummaryByFloor, factLookup, indexVersion: runtime.indexVersion, cleaningKey });
            runtime.scenes.set(node.id, node);
            indexNodeIntoPostings(runtime, node);
            addedScenes.push(node);
            // Release per-floor term arrays on finalized non-tail scenes to keep mobile heap compact
            if (gi < newGroups.length - 1) {
                for (let si = 0; si < grp.length; si++) compactSlotTerms(grp[si]);
            }
        }

        if (runtime.summarySignature !== summarySig || runtime.factsSignature !== factsSig) {
            syncUpperSummaries(runtime);
            rewireHierarchyLinksAndCrossRefs(runtime, effectiveFacts);
            runtime.bm25.sync(runtime.bm25Docs);
        } else {
            replaceLocalScenesInHierarchy(runtime, lastScene && !lastScene.independent && lastScene.endFloor === oldLen - 1 ? [lastScene] : [], addedScenes);
        }
        runtime.indexedFloorCount = liveChat.length;
        runtime.historyAnchor = historyAnchor;
        runtime.summarySignature = summarySig;
        runtime.factsSignature = factsSig;
        runtime.archive.endFloor = liveChat.length - 1;
        runtime.archive.indexVersion = runtime.indexVersion;
        runtime.archive.updatedAt = new Date().toISOString();
        runtime.lastBuildMode = 'incremental_append';
        runtime.lastBuildMs = Number(((typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()) - t0).toFixed(2));
        runtime.lastUpdatedAt = runtime.archive.updatedAt;
        return { runtime, mode: 'incremental_append', stats: summarizeDirectoryStats(runtime) };
    }

    // 4. Incremental Localized Edit / Swipe Path (same length, small bounded set of dirty floors <= 16!)
    if (sameContext
        && liveChat.length === runtime.indexedFloorCount
        && effectiveDirtyFloors.size > 0
        && effectiveDirtyFloors.size <= 16) {
        const dirtyList = [...effectiveDirtyFloors].filter(fl => fl >= 0 && fl < liveChat.length).sort((a, b) => a - b);

        // Expand each edited floor to cover [prevScene.start .. nextScene.end] so scene merges/splits stay exact!
        const affectedScenes = new Set();
        let minFloor = dirtyList.length ? dirtyList[0] : 0;
        let maxFloor = dirtyList.length ? dirtyList[dirtyList.length - 1] : -1;
        for (const fl of dirtyList) {
            for (const probe of [fl - 1, fl, fl + 1]) {
                const sid = runtime.floorToSceneId.get(probe);
                if (sid && runtime.scenes.has(sid)) {
                    const sc = runtime.scenes.get(sid);
                    affectedScenes.add(sc);
                    minFloor = Math.min(minFloor, sc.startFloor);
                    maxFloor = Math.max(maxFloor, sc.endFloor);
                }
            }
        }
        // Only if the affected span stays localized (<= 64 floors); otherwise fall through to clean full rebuild without mutating `runtime`!
        if (dirtyList.length > 0 && maxFloor - minFloor <= 64) {
            commitMeta(runtime);
            runtime.indexVersion += 1;
            for (const fl of dirtyList) {
                runtime.floorSlots[fl] = buildFloorSlot(fl, liveChat[fl], excludes, getCleanedBody, state);
            }
            const removedScenes = [];
            for (const sc of affectedScenes) {
                removeNodeFromPostings(runtime, sc);
                runtime.scenes.delete(sc.id);
                removedScenes.push(sc);
            }
            // Also drop any scene overlapping [minFloor .. maxFloor]
            for (const [id, sc] of [...runtime.scenes.entries()]) {
                if (!sc.independent && sc.startFloor <= maxFloor && sc.endFloor >= minFloor) {
                    removeNodeFromPostings(runtime, sc);
                    runtime.scenes.delete(id);
                    removedScenes.push(sc);
                }
            }
            hydrateSlotTermsIfNeeded(runtime.floorSlots, minFloor, maxFloor, liveChat, excludes, getCleanedBody, state);
            const rebuiltGroups = segmentFloorSlotsIntoGroups(runtime.floorSlots, minFloor, maxFloor, { includeHidden });
            const addedScenes = [];
            for (const grp of rebuiltGroups) {
                const node = buildSceneNodeFromGroup(grp, { storySummaryByFloor, factLookup, indexVersion: runtime.indexVersion, cleaningKey });
                runtime.scenes.set(node.id, node);
                indexNodeIntoPostings(runtime, node);
                addedScenes.push(node);
                if (node.endFloor < liveChat.length - 1) {
                    for (let si = 0; si < grp.length; si++) compactSlotTerms(grp[si]);
                }
            }
            if (runtime.summarySignature !== summarySig || runtime.factsSignature !== factsSig) {
                syncUpperSummaries(runtime);
                rewireHierarchyLinksAndCrossRefs(runtime, effectiveFacts);
                runtime.bm25.sync(runtime.bm25Docs);
            } else {
                replaceLocalScenesInHierarchy(runtime, removedScenes, addedScenes);
            }
            runtime.historyAnchor = historyAnchor;
            runtime.summarySignature = summarySig;
            runtime.factsSignature = factsSig;
            runtime.archive.indexVersion = runtime.indexVersion;
            runtime.archive.updatedAt = new Date().toISOString();
            runtime.lastBuildMode = 'incremental_edit';
            runtime.lastBuildMs = Number(((typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()) - t0).toFixed(2));
            runtime.lastUpdatedAt = runtime.archive.updatedAt;
            return { runtime, mode: 'incremental_edit', stats: summarizeDirectoryStats(runtime) };
        }
    }

    // 5. Incremental Tail Truncation / Rollback Path (shorter chat, intact prefix, zero dirty floors before cut!)
    const hasDirtyBeforeCut = [...effectiveDirtyFloors].some(fl => fl < liveChat.length);
    if (sameContext
        && liveChat.length < runtime.indexedFloorCount
        && !hasDirtyBeforeCut
        && prefixIntact(liveChat.length)) {
        const cut = liveChat.length;
        commitMeta(runtime);
        runtime.indexVersion += 1;
        runtime.floorSlots.length = cut;

        // Remove all local scenes touching >= cut, and re-segment only any straddling trailing scene!
        let resegStart = cut;
        const removedScenes = [];
        for (const [id, sc] of [...runtime.scenes.entries()]) {
            if (sc.independent) continue;
            if (sc.endFloor >= cut) {
                if (sc.startFloor < cut) resegStart = Math.min(resegStart, sc.startFloor);
                removeNodeFromPostings(runtime, sc);
                runtime.scenes.delete(id);
                removedScenes.push(sc);
            }
        }
        const addedScenes = [];
        if (resegStart < cut) {
            hydrateSlotTermsIfNeeded(runtime.floorSlots, resegStart, cut - 1, liveChat, excludes, getCleanedBody, state);
            const tailGroups = segmentFloorSlotsIntoGroups(runtime.floorSlots, resegStart, cut - 1, { includeHidden });
            for (let gi = 0; gi < tailGroups.length; gi++) {
                const grp = tailGroups[gi];
                const node = buildSceneNodeFromGroup(grp, { storySummaryByFloor, factLookup, indexVersion: runtime.indexVersion, cleaningKey });
                runtime.scenes.set(node.id, node);
                indexNodeIntoPostings(runtime, node);
                addedScenes.push(node);
                if (gi < tailGroups.length - 1) {
                    for (let si = 0; si < grp.length; si++) compactSlotTerms(grp[si]);
                }
            }
        }
        if (runtime.summarySignature === summarySig && runtime.factsSignature === factsSig && removedScenes.length <= 16) {
            replaceLocalScenesInHierarchy(runtime, removedScenes, addedScenes);
        } else {
            syncUpperSummaries(runtime);
            rewireHierarchyLinksAndCrossRefs(runtime, effectiveFacts);
            runtime.bm25.sync(runtime.bm25Docs);
        }
        runtime.indexedFloorCount = cut;
        runtime.historyAnchor = historyAnchor;
        runtime.summarySignature = summarySig;
        runtime.factsSignature = factsSig;
        runtime.archive.endFloor = cut - 1;
        runtime.archive.indexVersion = runtime.indexVersion;
        runtime.archive.updatedAt = new Date().toISOString();
        runtime.lastBuildMode = 'incremental_truncate';
        runtime.lastBuildMs = Number(((typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()) - t0).toFixed(2));
        runtime.lastUpdatedAt = runtime.archive.updatedAt;
        return { runtime, mode: 'incremental_truncate', stats: summarizeDirectoryStats(runtime) };
    }

    // 6. Full Build / Safe Rebuild (new save, branch switch, mid-chat shift, schema upgrade, or corrupted cache)
    // Stream-segments floors directly into scenes with adaptive time-budgeted cooperative yielding (`timeBudgetMs`)
    // and compacts non-tail `slot.terms` immediately to cut both mobile main-thread long tasks and peak heap!
    const fresh = createEmptyDirectoryRuntime();
    fresh.chatIdentity = normIdentity;
    fresh.cleaningKey = cleaningKey;
    fresh.historyAnchor = historyAnchor;
    fresh.lastExcludeMessageId = normExclude;
    fresh.lastFloorShiftSeq = floorShiftSeq;
    fresh.summarySignature = summarySig;
    fresh.factsSignature = factsSig;
    fresh.indexVersion = (validateDirectoryRuntime(runtime) ? runtime.indexVersion : 0) + 1;
    fresh.floorSlots = new Array(liveChat.length);

    const now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
    let sliceStart = now();
    const shouldYieldSlice = idx => {
        if (!yieldToUi) return false;
        if (timeBudgetMs > 0 && (idx & 15) === 15 && now() - sliceStart >= timeBudgetMs) return true;
        if (yieldEvery > 0 && (idx + 1) % yieldEvery === 0) return true;
        return false;
    };

    let activeGroup = [];
    const flushActiveGroup = ({ keepTailTerms = false } = {}) => {
        if (!activeGroup.length) return;
        const node = buildSceneNodeFromGroup(activeGroup, { storySummaryByFloor, factLookup, indexVersion: fresh.indexVersion, cleaningKey });
        fresh.scenes.set(node.id, node);
        indexNodeIntoPostings(fresh, node);
        if (!keepTailTerms) {
            for (let si = 0; si < activeGroup.length; si++) compactSlotTerms(activeGroup[si]);
        }
        activeGroup = [];
    };

    for (let i = 0; i < liveChat.length; i++) {
        const slot = buildFloorSlot(i, liveChat[i], excludes, getCleanedBody, state);
        fresh.floorSlots[i] = slot;
        if (slot.empty || (!includeHidden && slot.isHidden)) {
            flushActiveGroup();
            compactSlotTerms(slot);
        } else if (activeGroup.length && canAppendToSceneGroup(activeGroup, slot, { includeHidden })) {
            activeGroup.push(slot);
        } else {
            flushActiveGroup();
            activeGroup = [slot];
        }
        if (shouldYieldSlice(i)) {
            await yieldToUi();
            if (!checkAlive()) return { runtime: null, cancelled: true, mode: 'cancelled', stats: summarizeDirectoryStats(runtime) };
            sliceStart = now();
        }
    }
    flushActiveGroup({ keepTailTerms: true });
    if (!checkAlive()) return { runtime: null, cancelled: true, mode: 'cancelled', stats: summarizeDirectoryStats(runtime) };

    syncUpperSummaries(fresh);
    const rewireRes = await rewireHierarchyLinksAndCrossRefsCooperative(fresh, effectiveFacts, {
        yieldToUi,
        timeBudgetMs,
        checkAlive,
    });
    if (rewireRes.cancelled || !checkAlive()) {
        return { runtime: null, cancelled: true, mode: 'cancelled', stats: summarizeDirectoryStats(runtime) };
    }
    if (yieldToUi && fresh.bm25Docs.length > 64) {
        const ok = await fresh.bm25.prepare(fresh.bm25Docs, {
            yieldEvery: 64,
            timeBudgetMs,
            yieldToUi,
            isCurrent: checkAlive,
        });
        if (!ok || !checkAlive()) return { runtime: null, cancelled: true, mode: 'cancelled', stats: summarizeDirectoryStats(runtime) };
    } else {
        fresh.bm25.sync(fresh.bm25Docs);
    }
    fresh.indexedFloorCount = liveChat.length;
    fresh.archive.endFloor = liveChat.length - 1;
    fresh.archive.indexVersion = fresh.indexVersion;
    fresh.archive.updatedAt = new Date().toISOString();
    fresh.lastBuildMode = forceRebuild ? 'safe_rebuild' : 'full_build';
    fresh.lastBuildMs = Number(((typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()) - t0).toFixed(2));
    fresh.lastUpdatedAt = fresh.archive.updatedAt;
    return { runtime: fresh, mode: fresh.lastBuildMode, stats: summarizeDirectoryStats(fresh) };
}

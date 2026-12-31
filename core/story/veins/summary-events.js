/**
 * Phase 4B: Lossless Summary Overlay & Many-to-Many Multi-Event Model.
 * Pure module: no DOM, no host, no persistence, 0 LLM requests, zero regex lookbehinds (iOS < 16.4 safe).
 */
import { getHash } from '../shared/text.js';
import { matchKnownNamesInText } from '../shared/entity-match.js';
import { isAllowedForPerspective } from '../temporal/conflict-epistemic.js';
import {
    SUMMARY_OVERLAY_VERSION,
    QUOTED_TITLE_RE,
    DISTINCT_INSTANCE_MERGE_RE,
    createEmptySummaryOverlay,
    ensureSummaryOverlay,
    clipText,
    normalizeFloorList,
    classifySummarySourceKind,
    resolveSummaryStableIdentity,
    collectKnownEntitiesFromText,
    inheritLiveProseEpistemic,
    extractLocalEventsFromSummary,
} from './event-extraction.js';
import {
    compactSummaryOverlayForPersist,
    pruneSummaryOverlayForScope,
    remapSummaryOverlayFloorShifts,
    resolveValidEpistemicFactsForScope,
} from './overlay-maintenance.js';

export {
    SUMMARY_OVERLAY_VERSION,
    createEmptySummaryOverlay,
    ensureSummaryOverlay,
    classifySummarySourceKind,
    resolveSummaryStableIdentity,
    inheritLiveProseEpistemic,
    extractLocalEventsFromSummary,
    compactSummaryOverlayForPersist,
    pruneSummaryOverlayForScope,
    remapSummaryOverlayFloorShifts,
    resolveValidEpistemicFactsForScope,
};

/**
 * Computes a conservative cross-floor continuation signature so multi-floor occurrences of the SAME ongoing event
 * (e.g. a 3-floor investigation/quest/ceremony sharing an explicit non-generic anchor or >=2 distinctive entities
 * + topic overlap) share a unified `eventId` while keeping each floor's source entry strictly independent.
 *
 * Anti-false-merge guard: never merges solely on a single generic noun or similar object name without shared context.
 */
const MAX_AUTO_MULTI_FLOOR_SOURCES = 40;
const SPECIFIC_ITEM_CASE_MERGE_RE = /(?:钥匙|发卡|玉佩|怀表|铜锁|密匣|船票|账本|密信|印章|徽章|手帕|戒指|项链|匕首|木匣|地图|档案|名单|药方|信封|纸条|合同|契约|计划|协议|水闸|灯塔|密室|地窖|案件|失窃案|交易|行动|誓约|约定)$/;

function findMatchingMultiFloorEventId(existingEvents, candidate, identity, eventIndex = null) {
    if (!candidate || candidate.privacyRestricted) return null;
    const candFloor = identity.primaryFloor;
    const candEnts = new Set((candidate.entities || []).filter(e => e.length >= 2));

    const candAnchorText = `${candidate.title} ${candidate.overview}`;
    const candQuoted = candidate.quotedAnchor || candAnchorText.match(QUOTED_TITLE_RE)?.[1] || '';
    if (candEnts.size < 2 && !(candQuoted && candQuoted.length >= 3 && candEnts.size >= 1)) return null;

    // Indexed candidate narrowing (O(1) bounded window +-80 floors + O(1) quotedAnchor lookup) instead of O(E) scan!
    let pool;
    if (eventIndex) {
        pool = new Set();
        if (candQuoted && candQuoted.length >= 3) {
            const byQ = eventIndex.byQuoted.get(candQuoted);
            if (byQ) for (const ev of byQ) pool.add(ev);
        }
        if (Number.isInteger(candFloor)) {
            const lo = Math.max(0, candFloor - 80);
            const hi = candFloor + 80;
            for (let fl = lo; fl <= hi; fl += 1) {
                const bucket = eventIndex.byFloor.get(fl);
                if (bucket) for (const ev of bucket) pool.add(ev);
            }
        } else {
            for (const ev of eventIndex.floorless) pool.add(ev);
        }
        if (!pool.size) return null;
    } else {
        pool = Object.values(existingEvents || {});
    }

    let bestId = null;
    let bestScore = 0;

    for (const ev of pool) {
        if (!ev || !Array.isArray(ev.sources) || !ev.sources.length) continue;
        // Do not merge two separate events from the EXACT same summary!
        if (ev.sources.some(src => src.summaryKey === identity.summaryKey)) continue;
        // Never merge a private/secret event into a public event.
        if (ev.sources.some(src => src.privacyRestricted)) continue;
        const evOverview = ev.overview || ev.sources[0]?.evidenceSnippet || '';
        const evText = `${ev.title || ''} ${evOverview}`;
        const evQuoted = ev.quotedAnchor || evText.match(QUOTED_TITLE_RE)?.[1] || '';
        const sharedAnchor = Boolean(
            (candQuoted && candQuoted.length >= 3 && evText.includes(candQuoted))
            || (evQuoted && evQuoted.length >= 3 && candAnchorText.includes(evQuoted)),
        );
        // Cap automatic un-quoted multi-floor merges so recurring daily scenes never snowball into a giant bucket;
        // explicit quoted arcs (`『...』`) remain uncapped for long-running arcs.
        if (!sharedAnchor && ev.sources.length >= MAX_AUTO_MULTI_FLOOR_SOURCES) continue;
        // Anti-false-merge guard: never merge distinct instances ("另一枚", "新买的", "仿品", "同款").
        if ((DISTINCT_INSTANCE_MERGE_RE.test(candAnchorText) || DISTINCT_INSTANCE_MERGE_RE.test(evText))
            && !/(?:原来那|当初那|同一|原版)/.test(candAnchorText)) {
            continue;
        }
        // Keep matching bounded to a reasonable story-window distance or explicit quoted arc name.
        let evMaxFloor = -1;
        for (let si = 0; si < ev.sources.length; si += 1) {
            const fl = ev.sources[si]?.floor;
            if (Number.isInteger(fl) && fl > evMaxFloor) evMaxFloor = fl;
        }
        if (candFloor != null && evMaxFloor >= 0 && Math.abs(candFloor - evMaxFloor) > 80 && !sharedAnchor) {
            continue;
        }

        const evEnts = new Set((ev.entities || []).filter(e => e.length >= 2));
        let sharedEnts = 0;
        for (const e of candEnts) {
            if (evEnts.has(e)) sharedEnts += 1;
        }
        if (sharedEnts < 2 && !(sharedAnchor && sharedEnts >= 1)) continue;

        // Require non-trivial ACTION/TOPIC overlap AFTER stripping shared entity names
        // (prevents unrelated scenes like "林晚和沈砚在北塔广场买花" vs "林晚和沈砚在北塔广场避雨" from false-merging!).
        const stripSharedNames = rawStr => {
            let s = String(rawStr || '');
            for (const e of candEnts) {
                if (evEnts.has(e) && e.length >= 2) s = s.split(e).join(' ');
            }
            return s.replace(/[^\p{L}\p{N}]+/gu, '');
        };
        const candBigrams = new Set();
        const normC = stripSharedNames(candAnchorText);
        for (let i = 0; i < normC.length - 1; i += 1) candBigrams.add(normC.slice(i, i + 2));
        const normE = stripSharedNames(evText);
        let sharedBi = 0;
        for (let i = 0; i < normE.length - 1; i += 1) {
            if (candBigrams.has(normE.slice(i, i + 2))) sharedBi += 1;
        }
        const biRatio = candBigrams.size ? sharedBi / Math.max(candBigrams.size, Math.max(1, normE.length - 1)) : 0;

        // Strong guard: require explicit shared quoted event/arc title OR (>=2 shared entities AND >=0.34 non-entity action overlap
        // OR >=3 shared entities including a specific item/case anchor — NOT merely a recurring plaza/cafe — with >=0.20 action overlap).
        const hasSpecificItemOrCaseAnchor = [...candEnts].some(e => evEnts.has(e) && SPECIFIC_ITEM_CASE_MERGE_RE.test(e));
        const qualified = Boolean(
            sharedAnchor
            || (sharedEnts >= 2 && biRatio >= 0.34)
            || (sharedEnts >= 3 && hasSpecificItemOrCaseAnchor && biRatio >= 0.20),
        );
        if (!qualified) continue;

        const score = sharedEnts * 0.25 + biRatio + (sharedAnchor ? 0.5 : 0);
        if (score > bestScore) {
            bestScore = score;
            bestId = ev.eventId;
        }
    }
    return bestId;
}

/**
 * Collects all currently live summary items (saved storySummaries + inline bakemono blocks) with stable identities.
 * Never mutates any original summary object.
 */
export function collectLiveSummaryEntries(state, {
    chat = [],
    chatId = '',
    getSwipeKey = null,
    scope = null,
} = {}) {
    const entries = [];
    const seenKeys = new Set();
    const seenContentFloor = new Set();

    const addItem = (item, summaryType) => {
        if (!item) return;
        if (scope && typeof scope.isSummaryValidForUse === 'function' && !scope.isSummaryValidForUse(item)) {
            return;
        }
        const floors = normalizeFloorList(item);
        const primaryFloor = floors.length ? floors[floors.length - 1] : null;
        const liveSwipe = (typeof getSwipeKey === 'function' && primaryFloor != null && chat[primaryFloor])
            ? String(getSwipeKey(chat[primaryFloor]) || '')
            : String(item.swipeKey || item.provenance?.swipeKey || '');
        const identity = resolveSummaryStableIdentity(item, {
            summaryType,
            chatId,
            swipeVariant: liveSwipe,
        });
        const dedupeFloorContent = `${primaryFloor ?? 'x'}|${identity.sourceRevision}`;
        if (seenKeys.has(identity.summaryKey) || seenContentFloor.has(dedupeFloorContent)) return;
        seenKeys.add(identity.summaryKey);
        seenContentFloor.add(dedupeFloorContent);
        entries.push({ item, identity });
    };

    for (const s of (Array.isArray(state?.storySummaries) ? state.storySummaries : [])) {
        if (String(s?.sourceKind || s?.metadata?.sourceKind || '') === 'raw') continue;
        addItem(s, 'story');
    }
    // Include inline `<bakemono>` blocks from `state.blocks` not already captured in `storySummaries`.
    for (const b of (Array.isArray(state?.blocks) ? state.blocks : [])) {
        if (!b || b.sourceKind === 'raw' || b.isGeneratedSummary) continue;
        if (!String(b.content || '').trim()) continue;
        addItem(b, 'story');
    }
    // Sort chronologically by primaryFloor so multi-floor event linking is deterministic.
    entries.sort((a, b) => {
        const fa = a.identity.primaryFloor ?? Number.MAX_SAFE_INTEGER;
        const fb = b.identity.primaryFloor ?? Number.MAX_SAFE_INTEGER;
        if (fa !== fb) return fa - fb;
        return a.identity.summaryKey.localeCompare(b.identity.summaryKey);
    });
    return entries;
}

/**
 * Incrementally synchronizes `state.summaryOverlay` against live summaries:
 * - Unchanged summaries (`sourceRevision` & `swipeVariant` & `sourceFloors` unchanged) are skipped in O(1)!
 * - Deleted summaries/floors prune ONLY their own `bySummary[key]` and their source entry inside multi-floor events,
 *   leaving remaining valid sources of multi-floor events 100% intact!
 * - Edited or swiped summaries invalidate and locally rebuild ONLY the changed summary entry (preserving any
 *   user-rejected link tombstones and unrelated summaries!).
 */
export function syncSummaryOverlay(state, {
    chat = [],
    chatId = '',
    getSwipeKey = null,
    scope = null,
    knownPeople = null,
    knownEntities = null,
    forceRebuild = false,
} = {}) {
    const overlay = ensureSummaryOverlay(state);
    const cards = Array.isArray(state?.facts?.cards) ? state.facts.cards : [];
    const peopleList = Array.isArray(knownPeople)
        ? knownPeople
        : cards.filter(c => c?.kind === 'person' && c.name).map(c => c.name);
    const entityList = Array.isArray(knownEntities)
        ? knownEntities
        : cards.filter(c => c && c.kind !== 'note' && c.name).map(c => ({ name: c.name, aliases: c.aliases || [] }));
    const placeList = cards.filter(c => c?.kind === 'place' && c.name).map(c => ({ name: c.name, aliases: c.aliases || [] }));

    const liveEntries = collectLiveSummaryEntries(state, { chat, chatId, getSwipeKey, scope });
    const liveKeySet = new Set(liveEntries.map(e => e.identity.summaryKey));

    let added = 0;
    let updated = 0;
    let invalidated = 0;
    const touchedSummaryKeys = [];

    const recomputeEventMetadataFromSources = ev => {
        if (!ev || !Array.isArray(ev.sources) || !ev.sources.length) return;
        ev.overview = ev.sources[0].evidenceSnippet ? clipText(ev.sources[0].evidenceSnippet, 140) : ev.overview;
        ev.time = ev.sources.find(s => s.time)?.time || '';
        ev.location = ev.sources.find(s => s.location)?.location || '';
        const rebuiltEnts = [];
        const seenEnt = new Set();
        for (const s of ev.sources) {
            const srcEnts = Array.isArray(s.entities) && s.entities.length
                ? s.entities
                : collectKnownEntitiesFromText(s.evidenceSnippet || '', [...peopleList, ...entityList]);
            for (const ent of srcEnts) {
                const key = String(ent || '').toLowerCase();
                if (!key || seenEnt.has(key)) continue;
                seenEnt.add(key);
                rebuiltEnts.push(ent);
            }
        }
        ev.entities = rebuiltEnts.slice(0, 16);
    };

    // Maintain lazy O(1) spatial & quotedAnchor event index ONLY when mutations actually occur.
    let eventIndex = null;
    const indexEvent = ev => {
        if (!eventIndex || !ev || !Array.isArray(ev.sources) || !ev.sources.length) return;
        let maxFl = -1;
        for (let i = 0; i < ev.sources.length; i += 1) {
            const fl = ev.sources[i]?.floor;
            if (Number.isInteger(fl) && fl > maxFl) maxFl = fl;
        }
        const prevFl = eventIndex.evFloor.get(ev.eventId);
        if (prevFl !== undefined && prevFl !== maxFl) {
            if (prevFl >= 0) eventIndex.byFloor.get(prevFl)?.delete(ev);
            else eventIndex.floorless.delete(ev);
        }
        eventIndex.evFloor.set(ev.eventId, maxFl);
        if (maxFl >= 0) {
            let bucket = eventIndex.byFloor.get(maxFl);
            if (!bucket) { bucket = new Set(); eventIndex.byFloor.set(maxFl, bucket); }
            bucket.add(ev);
        } else {
            eventIndex.floorless.add(ev);
        }
        const qAnchor = ev.quotedAnchor || `${ev.title || ''} ${ev.overview || ''}`.match(QUOTED_TITLE_RE)?.[1] || '';
        if (qAnchor && qAnchor.length >= 3) {
            let qb = eventIndex.byQuoted.get(qAnchor);
            if (!qb) { qb = new Set(); eventIndex.byQuoted.set(qAnchor, qb); }
            qb.add(ev);
            eventIndex.evQuoted.set(ev.eventId, qAnchor);
        }
    };
    const unindexEvent = ev => {
        if (!eventIndex || !ev) return;
        const prevFl = eventIndex.evFloor.get(ev.eventId);
        if (prevFl !== undefined) {
            if (prevFl >= 0) eventIndex.byFloor.get(prevFl)?.delete(ev);
            else eventIndex.floorless.delete(ev);
            eventIndex.evFloor.delete(ev.eventId);
        }
        const prevQ = eventIndex.evQuoted.get(ev.eventId);
        if (prevQ) {
            eventIndex.byQuoted.get(prevQ)?.delete(ev);
            eventIndex.evQuoted.delete(ev.eventId);
        }
    };
    const ensureEventIndex = () => {
        if (eventIndex) return eventIndex;
        eventIndex = { byFloor: new Map(), byQuoted: new Map(), floorless: new Set(), evFloor: new Map(), evQuoted: new Map() };
        for (const ev of Object.values(overlay.events)) indexEvent(ev);
        return eventIndex;
    };

    const detachSummaryFromEvents = summaryKey => {
        const prevEntry = overlay.bySummary[summaryKey];
        const candidateIds = Array.isArray(prevEntry?.eventIds) && prevEntry.eventIds.length
            ? prevEntry.eventIds
            : Object.keys(overlay.events);
        for (const evId of candidateIds) {
            const ev = overlay.events[evId];
            if (!ev || !Array.isArray(ev.sources)) {
                if (ev) unindexEvent(ev);
                delete overlay.events[evId];
                continue;
            }
            const before = ev.sources.length;
            ev.sources = ev.sources.filter(src => src.summaryKey !== summaryKey);
            if (ev.sources.length !== before) {
                if (!ev.sources.length) {
                    unindexEvent(ev);
                    delete overlay.events[evId];
                } else {
                    // Recompute overview & entities strictly from remaining live sources (deleted floor leaves zero ghost text/entities!).
                    recomputeEventMetadataFromSources(ev);
                    indexEvent(ev);
                }
            }
        }
    };

    // 1. Prune deleted / out-of-scope summaries (and invalidate their links while keeping remaining multi-floor sources!).
    for (const existingKey of Object.keys(overlay.bySummary)) {
        if (forceRebuild || !liveKeySet.has(existingKey)) {
            detachSummaryFromEvents(existingKey);
            delete overlay.bySummary[existingKey];
            invalidated += 1;
            touchedSummaryKeys.push(existingKey);
        }
    }

    // 2. Incrementally add or rebuild changed / swiped / floor-shifted summaries.
    for (const { item, identity } of liveEntries) {
        const prev = overlay.bySummary[identity.summaryKey];
        const floorsSame = prev
            && Array.isArray(prev.sourceFloors)
            && prev.sourceFloors.length === identity.sourceFloors.length
            && prev.sourceFloors.every((fl, i) => fl === identity.sourceFloors[i]);
        const unchanged = Boolean(
            !forceRebuild
            && prev
            && prev.sourceRevision === identity.sourceRevision
            && prev.swipeVariant === identity.swipeVariant
            && floorsSame,
        );
        if (unchanged) continue;

        if (prev) {
            detachSummaryFromEvents(identity.summaryKey);
            updated += 1;
        } else {
            added += 1;
        }
        touchedSummaryKeys.push(identity.summaryKey);

        const backingProse = (!identity.externalImport && !identity.carriedOver && Number.isInteger(identity.primaryFloor) && chat?.[identity.primaryFloor]?.mes)
            ? String(chat[identity.primaryFloor].mes || '')
            : '';
        const extracted = extractLocalEventsFromSummary(item, identity, {
            knownPeople: peopleList,
            knownEntities: entityList,
            knownPlaces: placeList,
            backingProse,
        });

        const evIdx = ensureEventIndex();
        const attachedEventIds = [];
        for (const evCand of extracted.events) {
            const matchedEventId = findMatchingMultiFloorEventId(overlay.events, evCand, identity, evIdx);
            const eventId = matchedEventId || evCand.localEventKey;
            const sourceRecord = {
                summaryKey: identity.summaryKey,
                summaryHash: identity.summaryHash,
                floor: identity.primaryFloor,
                sourceFloors: [...identity.sourceFloors],
                sourceRevision: identity.sourceRevision,
                swipeVariant: identity.swipeVariant,
                saveScope: identity.saveScope,
                evidenceSpan: evCand.evidenceSpan,
                evidenceSnippet: evCand.evidenceSnippet,
                entities: [...evCand.entities],
                time: evCand.time,
                location: evCand.location,
                privacyRestricted: evCand.privacyRestricted,
                knownBy: [...evCand.knownBy],
                hiddenFrom: [...evCand.hiddenFrom],
            };
            if (matchedEventId && overlay.events[matchedEventId]) {
                const targetEv = overlay.events[matchedEventId];
                targetEv.sources.push(sourceRecord);
                if (!targetEv.quotedAnchor && evCand.quotedAnchor) targetEv.quotedAnchor = evCand.quotedAnchor;
                if (!targetEv.time && sourceRecord.time) targetEv.time = sourceRecord.time;
                if (!targetEv.location && sourceRecord.location) targetEv.location = sourceRecord.location;
                // O(1) incremental entity union instead of rescanning all prior sources on append!
                if (Array.isArray(sourceRecord.entities) && sourceRecord.entities.length) {
                    const existingEnts = Array.isArray(targetEv.entities) ? targetEv.entities : (targetEv.entities = []);
                    if (existingEnts.length < 16) {
                        const seenLower = new Set(existingEnts.map(e => String(e || '').toLowerCase()));
                        for (const ent of sourceRecord.entities) {
                            const kl = String(ent || '').toLowerCase();
                            if (!kl || seenLower.has(kl)) continue;
                            seenLower.add(kl);
                            existingEnts.push(ent);
                            if (existingEnts.length >= 16) break;
                        }
                    }
                }
                indexEvent(targetEv);
            } else {
                const createdEv = {
                    eventId,
                    title: evCand.title,
                    ...(evCand.quotedAnchor ? { quotedAnchor: evCand.quotedAnchor } : {}),
                    overview: evCand.overview,
                    entities: [...evCand.entities],
                    time: evCand.time,
                    location: evCand.location,
                    sources: [sourceRecord],
                    derivedBy: 'local',
                };
                overlay.events[eventId] = createdEv;
                indexEvent(createdEv);
            }
            attachedEventIds.push(eventId);
        }

        overlay.bySummary[identity.summaryKey] = {
            summaryKey: identity.summaryKey,
            summaryHash: identity.summaryHash,
            summaryType: identity.summaryType,
            sourceRevision: identity.sourceRevision,
            sourceKind: identity.sourceKind,
            sourceFloors: [...identity.sourceFloors],
            primaryFloor: identity.primaryFloor,
            swipeVariant: identity.swipeVariant,
            saveScope: identity.saveScope,
            hasSyntheticKey: identity.hasSyntheticKey,
            externalImport: identity.externalImport,
            carriedOver: identity.carriedOver,
            derivedBy: 'local',
            title: extracted.title,
            overview: extracted.overview,
            time: extracted.time,
            location: extracted.location,
            participants: extracted.participants,
            eventIds: attachedEventIds,
            searchHints: [],
            verificationHints: [],
            updatedAt: new Date().toISOString(),
        };
    }

    if (added > 0 || updated > 0 || invalidated > 0) {
        overlay.lastSyncRevision = Number(overlay.lastSyncRevision || 0) + 1;
    }

    return {
        overlay,
        added,
        updated,
        invalidated,
        touchedSummaryKeys,
        summaryCount: Object.keys(overlay.bySummary).length,
        eventCount: Object.keys(overlay.events).length,
    };
}

/**
 * Projects isolated event-level recall candidates from `state.summaryOverlay` for multi-event floors
 * (ONLY when a floor/summary contains >= 2 distinct events, or has retrieval-only `searchHints`).
 *
 * Strict isolation guarantees:
 * - Each event projection carries ONLY its own `evidenceSnippet` — NEVER sibling events on the same floor!
 * - `searchHints` contribute ONLY to `embedText` (retrieval matching), NEVER injected into rendered `text`!
 * - Respects explicit character POV (`perspective`) and history cutoffs (`maxFloor`).
 */
export function buildEventRecallProjections(state, {
    maxFloor = Infinity,
    perspective = '',
    knownPeople = [],
    povAliases = [],
    scopedFacts = null,
} = {}) {
    const overlay = state?.summaryOverlay;
    if (!overlay || typeof overlay !== 'object' || !overlay.bySummary || !overlay.events) return [];
    const out = [];
    const povObj = (() => {
        if (!perspective) return null;
        if (typeof perspective === 'string') {
            const p = perspective.trim();
            if (!p || /^(?:omniscient|all|auto|none|global)$/i.test(p)) return null;
            return { mode: 'character', character: p };
        }
        if (typeof perspective === 'object') {
            const mode = String(perspective.mode || '').trim().toLowerCase();
            if (!mode || mode === 'omniscient' || mode === 'all' || mode === 'global') return null;
            if (mode === 'character' || mode === 'group_intersection' || mode === 'public_only') return perspective;
            return { mode: 'public_only' };
        }
        return { mode: 'public_only' };
    })();
    const effectiveScopedFacts = scopedFacts || state?.facts || null;

    for (const entry of Object.values(overlay.bySummary)) {
        if (!entry || !Array.isArray(entry.eventIds) || !entry.eventIds.length) continue;
        // Only project separate event records when a summary holds multiple distinct events (1 floor -> N events)
        // or carries enrichment searchHints; single-event summaries stay compact with zero redundancy.
        const multiEvent = entry.eventIds.length >= 2;
        const hasHints = Array.isArray(entry.searchHints) && entry.searchHints.length > 0;
        if (!multiEvent && !hasHints) continue;

        const floor = Number.isInteger(entry.primaryFloor) ? entry.primaryFloor : null;
        if (floor != null && floor > maxFloor) continue;

        for (const evId of entry.eventIds) {
            const ev = overlay.events[evId];
            if (!ev || !Array.isArray(ev.sources)) continue;
            const src = ev.sources.find(s => s.summaryKey === entry.summaryKey);
            if (!src || !src.evidenceSnippet) continue;
            if (Number.isInteger(src.floor) && src.floor > maxFloor) continue;

            // Perspective isolation: private/secret events hidden from POV are strictly excluded!
            if (povObj) {
                const verdict = isAllowedForPerspective(
                    {
                        text: src.evidenceSnippet,
                        knownBy: src.knownBy || [],
                        uninformedBy: src.hiddenFrom || [],
                        povRestriction: src.privacyRestricted
                            ? { secret: true, restrictedTo: src.knownBy || [], hiddenFrom: src.hiddenFrom || [] }
                            : null,
                    },
                    povObj,
                    { knownPeople, povAliases, scopedFacts: effectiveScopedFacts },
                );
                if (!verdict?.allowed) continue;
            }

            const timePrefix = src.time ? `（${src.time}${src.location ? ` · ${src.location}` : ''}）` : (src.location ? `（${src.location}）` : '');
            const displayTitle = `事件摘要：${ev.title}${timePrefix}`;
            // Rendered `text` contains STRICTLY this single event's isolated snippet (NEVER sibling events, NEVER searchHints!).
            const titleNoEllipsis = String(ev.title || '').replace(/…$/, '');
            const alreadyStartsWithTitle = titleNoEllipsis.length >= 6 && src.evidenceSnippet.startsWith(titleNoEllipsis);
            const renderedText = alreadyStartsWithTitle
                ? `${timePrefix ? `${timePrefix}` : ''}${src.evidenceSnippet}`
                : `${ev.title}${timePrefix}：${src.evidenceSnippet}`;
            // Retrieval-only `embedText` may include `searchHints` for matching, never surfaced as plot facts,
            // and under restricted POV only include searchHints that pass perspective checks.
            const safeHints = hasHints
                ? (povObj
                    ? entry.searchHints.filter(h => isAllowedForPerspective({ text: String(h || '') }, povObj, { knownPeople, povAliases, scopedFacts: effectiveScopedFacts })?.allowed)
                    : entry.searchHints)
                : [];
            const hintTail = safeHints.length ? ` ${safeHints.join(' ')}` : '';

            out.push({
                id: `vec-ev-${entry.summaryKey}-${evId}`,
                kind: 'summary',
                role: 'memory',
                isSavedSummary: true,
                isEventProjection: true,
                eventId: evId,
                summaryKey: entry.summaryKey,
                memoryHash: entry.summaryHash,
                summaryType: 'story',
                sourceRevision: entry.sourceRevision,
                privacyRestricted: Boolean(src.privacyRestricted),
                ...(Array.isArray(src.hiddenFrom) && src.hiddenFrom.length ? { hiddenFrom: [...src.hiddenFrom] } : {}),
                ...(Array.isArray(src.knownBy) && src.knownBy.length ? { knownBy: [...src.knownBy] } : {}),
                messageId: floor != null ? floor : Number.MAX_SAFE_INTEGER,
                sourceStart: entry.sourceFloors.length ? entry.sourceFloors[0] : Number.MAX_SAFE_INTEGER,
                sourceEnd: entry.sourceFloors.length ? entry.sourceFloors[entry.sourceFloors.length - 1] : -1,
                sourceMessageIds: [...entry.sourceFloors],
                title: displayTitle,
                text: renderedText,
                summary: renderedText,
                embedText: `${renderedText}${hintTail}`.slice(0, 600),
                preview: clipText(src.evidenceSnippet, 180),
                entities: [...(ev.entities || [])],
                createdAt: entry.updatedAt || '',
            });
        }
    }
    return out;
}



const nowMsOverlay = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
const defaultYieldOverlay = () => new Promise(resolve => setTimeout(resolve, 0));

/**
 * Fast O(N) lightweight source fingerprint detecting mid-flight same-length edits to `storySummaries`,
 * `blocks`, or `chat` messages during frame-sliced async cold builds.
 */
export function computeAsyncSourceFingerprint(state, chat = []) {
    let h = 0x811c9dc5;
    const mixNum = n => {
        h ^= (n >>> 0);
        h = Math.imul(h, 0x01000193) >>> 0;
    };
    const mixStrEdge = s => {
        const len = s.length;
        mixNum(len);
        if (len === 0) return;
        mixNum(s.charCodeAt(0));
        mixNum(s.charCodeAt(len >> 1));
        mixNum(s.charCodeAt(len - 1));
        if (len > 16) {
            mixNum(s.charCodeAt(len >> 2));
            mixNum(s.charCodeAt((len * 3) >> 2));
        }
    };
    const sums = Array.isArray(state?.storySummaries) ? state.storySummaries : [];
    mixNum(sums.length);
    for (let i = 0; i < sums.length; i += 1) {
        const s = sums[i];
        if (!s) continue;
        mixStrEdge(String(s.content ?? s.text ?? ''));
    }
    const blocks = Array.isArray(state?.blocks) ? state.blocks : [];
    mixNum(blocks.length);
    for (let i = 0; i < blocks.length; i += 1) {
        const b = blocks[i];
        if (!b || b.sourceKind === 'raw' || b.isGeneratedSummary) continue;
        mixStrEdge(String(b.content ?? ''));
    }
    const ch = Array.isArray(chat) ? chat : [];
    mixNum(ch.length);
    // Strided check for huge chats (O(1) <= 256 samples) + exact check for <= 256 messages!
    const step = ch.length > 256 ? Math.max(1, Math.floor(ch.length / 256)) : 1;
    for (let i = 0; i < ch.length; i += step) {
        const m = ch[i];
        if (!m) continue;
        mixNum(Number(m.swipe_id ?? m.swipeId ?? 0) || 0);
        mixStrEdge(String(m.mes || ''));
    }
    if (ch.length > 0 && step > 1) {
        const last = ch[ch.length - 1];
        if (last) mixStrEdge(String(last.mes || ''));
    }
    return `${sums.length}:${blocks.length}:${ch.length}:${h.toString(36)}`;
}

function cloneDetachedOverlayForAsync(existing, forceRebuild = false) {
    const base = createEmptySummaryOverlay();
    if (!existing || typeof existing !== 'object') return base;
    base.rejectedLinks = { ...(existing.rejectedLinks || {}) };
    base.userNotes = { ...(existing.userNotes || {}) };
    base.lastSyncRevision = Number(existing.lastSyncRevision || 0);
    if (forceRebuild || !Object.keys(existing.bySummary || {}).length) {
        return base;
    }
    // Shallow-clone top-level maps & entry/event/source records so the detached draft NEVER mutates live state!
    for (const [k, v] of Object.entries(existing.bySummary || {})) {
        if (!v) continue;
        base.bySummary[k] = {
            ...v,
            sourceFloors: Array.isArray(v.sourceFloors) ? [...v.sourceFloors] : [],
            eventIds: Array.isArray(v.eventIds) ? [...v.eventIds] : [],
            participants: Array.isArray(v.participants) ? [...v.participants] : [],
        };
    }
    for (const [k, ev] of Object.entries(existing.events || {})) {
        if (!ev) continue;
        base.events[k] = {
            ...ev,
            entities: Array.isArray(ev.entities) ? [...ev.entities] : [],
            sources: Array.isArray(ev.sources) ? ev.sources.map(s => ({ ...s })) : [],
        };
    }
    for (const [k, l] of Object.entries(existing.links || {})) {
        if (!l) continue;
        base.links[k] = { ...l };
    }
    if (Number.isFinite(Number(existing.linksSyncedRevision))) {
        base.linksSyncedRevision = Number(existing.linksSyncedRevision);
    }
    return base;
}

/**
 * Phase 5E-4: Frame-sliced, cancellable async cold/incremental overlay build.
 *
 * Hard invariants:
 * - Builds strictly onto a DETACHED draft overlay — NEVER mutates `state.summaryOverlay` mid-build!
 * - Yields cooperatively whenever a micro-batch exceeds `timeBudgetMs` (default 12 ms).
 * - Immediately discards draft on `signal?.aborted`, `!isCurrent()`, or live revision drift.
 * - Atomically swaps `state.summaryOverlay = draft` ONLY after 100% completion and integrity check
 *   (or returns `draftOverlay` uncommitted when `commitToState: false` so `syncPlotVeinLinksAsync`
 *   can finish link computation on the same detached draft before a single atomic swap!).
 */
export async function syncSummaryOverlayAsync(state, {
    chat = [],
    chatId = '',
    getSwipeKey = null,
    scope = null,
    knownPeople = null,
    knownEntities = null,
    forceRebuild = false,
    timeBudgetMs = 12,
    signal = null,
    isCurrent = () => true,
    yieldToUi = defaultYieldOverlay,
    commitToState = true,
    onProgress = null,
} = {}) {
    const startLiveOverlay = state?.summaryOverlay || null;
    const startRev = Number(startLiveOverlay?.lastSyncRevision || 0);
    const startChatLen = Array.isArray(chat) ? chat.length : 0;
    const startSourceFp = computeAsyncSourceFingerprint(state, chat);
    const budget = Math.max(2, Number(timeBudgetMs) || 12);
    const shouldAbort = () => Boolean(
        signal?.aborted
        || !isCurrent()
        || (commitToState && state?.summaryOverlay !== startLiveOverlay && startLiveOverlay !== null)
        || (commitToState && Number(state?.summaryOverlay?.lastSyncRevision || 0) !== startRev)
        || computeAsyncSourceFingerprint(state, chat) !== startSourceFp,
    );
    const cancelledRes = (reason = 'cancelled') => ({
        cancelled: true,
        reason,
        overlay: state?.summaryOverlay || null,
        added: 0,
        updated: 0,
        invalidated: 0,
        touchedSummaryKeys: [],
        summaryCount: Object.keys(state?.summaryOverlay?.bySummary || {}).length,
        eventCount: Object.keys(state?.summaryOverlay?.events || {}).length,
        sliceCount: 0,
        maxSliceMs: 0,
    });

    if (shouldAbort()) return cancelledRes();

    const draft = cloneDetachedOverlayForAsync(startLiveOverlay, forceRebuild);
    const cards = Array.isArray(state?.facts?.cards) ? state.facts.cards : [];
    const peopleList = Array.isArray(knownPeople)
        ? knownPeople
        : cards.filter(c => c?.kind === 'person' && c.name).map(c => c.name);
    const entityList = Array.isArray(knownEntities)
        ? knownEntities
        : cards.filter(c => c && c.kind !== 'note' && c.name).map(c => ({ name: c.name, aliases: c.aliases || [] }));
    const placeList = cards.filter(c => c?.kind === 'place' && c.name).map(c => ({ name: c.name, aliases: c.aliases || [] }));

    let sliceStart = nowMsOverlay();
    let sliceCount = 1;
    let maxSliceMs = 0;
    const maybeYield = async (done, total) => {
        const elapsed = nowMsOverlay() - sliceStart;
        if (elapsed >= budget) {
            if (elapsed > maxSliceMs) maxSliceMs = elapsed;
            onProgress?.({ phase: 'overlay', done, total });
            await yieldToUi();
            sliceCount += 1;
            sliceStart = nowMsOverlay();
            return true;
        }
        return false;
    };

    const liveEntries = collectLiveSummaryEntries(state, { chat, chatId, getSwipeKey, scope });
    if (shouldAbort()) return cancelledRes();
    const liveKeySet = new Set(liveEntries.map(e => e.identity.summaryKey));

    let added = 0;
    let updated = 0;
    let invalidated = 0;
    const touchedSummaryKeys = [];

    const recomputeEventMetadataFromSources = ev => {
        if (!ev || !Array.isArray(ev.sources) || !ev.sources.length) return;
        ev.overview = ev.sources[0].evidenceSnippet ? clipText(ev.sources[0].evidenceSnippet, 140) : ev.overview;
        ev.time = ev.sources.find(s => s.time)?.time || '';
        ev.location = ev.sources.find(s => s.location)?.location || '';
        const rebuiltEnts = [];
        const seenEnt = new Set();
        for (const s of ev.sources) {
            const srcEnts = Array.isArray(s.entities) && s.entities.length
                ? s.entities
                : collectKnownEntitiesFromText(s.evidenceSnippet || '', [...peopleList, ...entityList]);
            for (const ent of srcEnts) {
                const key = String(ent || '').toLowerCase();
                if (!key || seenEnt.has(key)) continue;
                seenEnt.add(key);
                rebuiltEnts.push(ent);
            }
        }
        ev.entities = rebuiltEnts.slice(0, 16);
    };

    let eventIndex = null;
    const indexEvent = ev => {
        if (!eventIndex || !ev || !Array.isArray(ev.sources) || !ev.sources.length) return;
        let maxFl = -1;
        for (let i = 0; i < ev.sources.length; i += 1) {
            const fl = ev.sources[i]?.floor;
            if (Number.isInteger(fl) && fl > maxFl) maxFl = fl;
        }
        const prevFl = eventIndex.evFloor.get(ev.eventId);
        if (prevFl !== undefined && prevFl !== maxFl) {
            if (prevFl >= 0) eventIndex.byFloor.get(prevFl)?.delete(ev);
            else eventIndex.floorless.delete(ev);
        }
        eventIndex.evFloor.set(ev.eventId, maxFl);
        if (maxFl >= 0) {
            let bucketMap = eventIndex.byFloor.get(maxFl);
            if (!bucketMap) { bucketMap = new Set(); eventIndex.byFloor.set(maxFl, bucketMap); }
            bucketMap.add(ev);
        } else {
            eventIndex.floorless.add(ev);
        }
        const qAnchor = ev.quotedAnchor || `${ev.title || ''} ${ev.overview || ''}`.match(QUOTED_TITLE_RE)?.[1] || '';
        if (qAnchor && qAnchor.length >= 3) {
            let qb = eventIndex.byQuoted.get(qAnchor);
            if (!qb) { qb = new Set(); eventIndex.byQuoted.set(qAnchor, qb); }
            qb.add(ev);
            eventIndex.evQuoted.set(ev.eventId, qAnchor);
        }
    };
    const unindexEvent = ev => {
        if (!eventIndex || !ev) return;
        const prevFl = eventIndex.evFloor.get(ev.eventId);
        if (prevFl !== undefined) {
            if (prevFl >= 0) eventIndex.byFloor.get(prevFl)?.delete(ev);
            else eventIndex.floorless.delete(ev);
            eventIndex.evFloor.delete(ev.eventId);
        }
        const prevQ = eventIndex.evQuoted.get(ev.eventId);
        if (prevQ) {
            eventIndex.byQuoted.get(prevQ)?.delete(ev);
            eventIndex.evQuoted.delete(ev.eventId);
        }
    };
    const ensureEventIndex = () => {
        if (eventIndex) return eventIndex;
        eventIndex = { byFloor: new Map(), byQuoted: new Map(), floorless: new Set(), evFloor: new Map(), evQuoted: new Map() };
        for (const ev of Object.values(draft.events)) indexEvent(ev);
        return eventIndex;
    };

    const detachSummaryFromEvents = summaryKey => {
        const prevEntry = draft.bySummary[summaryKey];
        const candidateIds = Array.isArray(prevEntry?.eventIds) && prevEntry.eventIds.length
            ? prevEntry.eventIds
            : Object.keys(draft.events);
        for (const evId of candidateIds) {
            const ev = draft.events[evId];
            if (!ev || !Array.isArray(ev.sources)) {
                if (ev) unindexEvent(ev);
                delete draft.events[evId];
                continue;
            }
            const before = ev.sources.length;
            ev.sources = ev.sources.filter(src => src.summaryKey !== summaryKey);
            if (ev.sources.length !== before) {
                if (!ev.sources.length) {
                    unindexEvent(ev);
                    delete draft.events[evId];
                } else {
                    recomputeEventMetadataFromSources(ev);
                    indexEvent(ev);
                }
            }
        }
    };

    const existingKeys = Object.keys(draft.bySummary);
    for (let i = 0; i < existingKeys.length; i += 1) {
        const existingKey = existingKeys[i];
        if (forceRebuild || !liveKeySet.has(existingKey)) {
            detachSummaryFromEvents(existingKey);
            delete draft.bySummary[existingKey];
            invalidated += 1;
            touchedSummaryKeys.push(existingKey);
        }
        if ((i & 31) === 31) {
            await maybeYield(i, existingKeys.length + liveEntries.length);
            if (shouldAbort()) return cancelledRes();
        }
    }

    for (let i = 0; i < liveEntries.length; i += 1) {
        const { item, identity } = liveEntries[i];
        const prev = draft.bySummary[identity.summaryKey];
        const floorsSame = prev
            && Array.isArray(prev.sourceFloors)
            && prev.sourceFloors.length === identity.sourceFloors.length
            && prev.sourceFloors.every((fl, idx) => fl === identity.sourceFloors[idx]);
        const unchanged = Boolean(
            !forceRebuild
            && prev
            && prev.sourceRevision === identity.sourceRevision
            && prev.swipeVariant === identity.swipeVariant
            && floorsSame,
        );
        if (!unchanged) {
            if (prev) {
                detachSummaryFromEvents(identity.summaryKey);
                updated += 1;
            } else {
                added += 1;
            }
            touchedSummaryKeys.push(identity.summaryKey);
            const backingProse = (!identity.externalImport && !identity.carriedOver && Number.isInteger(identity.primaryFloor) && chat?.[identity.primaryFloor]?.mes)
                ? String(chat[identity.primaryFloor].mes || '')
                : '';
            const extracted = extractLocalEventsFromSummary(item, identity, {
                knownPeople: peopleList,
                knownEntities: entityList,
                knownPlaces: placeList,
                backingProse,
            });
            const evIdx = ensureEventIndex();
            const attachedEventIds = [];
            for (const evCand of extracted.events) {
                const matchedEventId = findMatchingMultiFloorEventId(draft.events, evCand, identity, evIdx);
                const eventId = matchedEventId || evCand.localEventKey;
                const sourceRecord = {
                    summaryKey: identity.summaryKey,
                    summaryHash: identity.summaryHash,
                    floor: identity.primaryFloor,
                    sourceFloors: [...identity.sourceFloors],
                    sourceRevision: identity.sourceRevision,
                    swipeVariant: identity.swipeVariant,
                    saveScope: identity.saveScope,
                    evidenceSpan: evCand.evidenceSpan,
                    evidenceSnippet: evCand.evidenceSnippet,
                    entities: [...evCand.entities],
                    time: evCand.time,
                    location: evCand.location,
                    privacyRestricted: evCand.privacyRestricted,
                    knownBy: [...evCand.knownBy],
                    hiddenFrom: [...evCand.hiddenFrom],
                };
                if (matchedEventId && draft.events[matchedEventId]) {
                    const targetEv = draft.events[matchedEventId];
                    targetEv.sources.push(sourceRecord);
                    if (!targetEv.quotedAnchor && evCand.quotedAnchor) targetEv.quotedAnchor = evCand.quotedAnchor;
                    if (!targetEv.time && sourceRecord.time) targetEv.time = sourceRecord.time;
                    if (!targetEv.location && sourceRecord.location) targetEv.location = sourceRecord.location;
                    if (Array.isArray(sourceRecord.entities) && sourceRecord.entities.length) {
                        const existingEnts = Array.isArray(targetEv.entities) ? targetEv.entities : (targetEv.entities = []);
                        if (existingEnts.length < 16) {
                            const seenLower = new Set(existingEnts.map(e => String(e || '').toLowerCase()));
                            for (const ent of sourceRecord.entities) {
                                const kl = String(ent || '').toLowerCase();
                                if (!kl || seenLower.has(kl)) continue;
                                seenLower.add(kl);
                                existingEnts.push(ent);
                                if (existingEnts.length >= 16) break;
                            }
                        }
                    }
                    indexEvent(targetEv);
                } else {
                    const createdEv = {
                        eventId,
                        title: evCand.title,
                        ...(evCand.quotedAnchor ? { quotedAnchor: evCand.quotedAnchor } : {}),
                        overview: evCand.overview,
                        entities: [...evCand.entities],
                        time: evCand.time,
                        location: evCand.location,
                        sources: [sourceRecord],
                        derivedBy: 'local',
                    };
                    draft.events[eventId] = createdEv;
                    indexEvent(createdEv);
                }
                attachedEventIds.push(eventId);
            }
            draft.bySummary[identity.summaryKey] = {
                summaryKey: identity.summaryKey,
                summaryHash: identity.summaryHash,
                summaryType: identity.summaryType,
                sourceRevision: identity.sourceRevision,
                sourceKind: identity.sourceKind,
                sourceFloors: [...identity.sourceFloors],
                primaryFloor: identity.primaryFloor,
                swipeVariant: identity.swipeVariant,
                saveScope: identity.saveScope,
                hasSyntheticKey: identity.hasSyntheticKey,
                externalImport: identity.externalImport,
                carriedOver: identity.carriedOver,
                derivedBy: 'local',
                title: extracted.title,
                overview: extracted.overview,
                time: extracted.time,
                location: extracted.location,
                participants: extracted.participants,
                eventIds: attachedEventIds,
                searchHints: [],
                verificationHints: [],
                updatedAt: new Date().toISOString(),
            };
        }
        if ((i & 15) === 15) {
            await maybeYield(i + 1, liveEntries.length);
            if (shouldAbort()) return cancelledRes();
        }
    }

    const tailElapsed = nowMsOverlay() - sliceStart;
    if (tailElapsed > maxSliceMs) maxSliceMs = tailElapsed;

    if (shouldAbort() || (Array.isArray(chat) && chat.length !== startChatLen)) {
        return cancelledRes('stale_state');
    }
    if (added > 0 || updated > 0 || invalidated > 0) {
        draft.lastSyncRevision = Number(draft.lastSyncRevision || 0) + 1;
    }
    // Integrity verification before atomic swap:
    if (draft.version !== SUMMARY_OVERLAY_VERSION || typeof draft.bySummary !== 'object' || typeof draft.events !== 'object') {
        return cancelledRes('integrity_failed');
    }
    if (commitToState && state && typeof state === 'object') {
        // Atomic swap: live state NEVER observes a half-built overlay!
        state.summaryOverlay = draft;
    }
    return {
        cancelled: false,
        overlay: draft,
        added,
        updated,
        invalidated,
        touchedSummaryKeys,
        summaryCount: Object.keys(draft.bySummary).length,
        eventCount: Object.keys(draft.events).length,
        sliceCount,
        maxSliceMs: Number(maxSliceMs.toFixed(2)),
    };
}

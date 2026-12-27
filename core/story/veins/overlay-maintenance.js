// Pure summary overlay compaction, scope pruning, floor-shift remapping,
// and epistemic-fact scope resolution extracted verbatim from veins/summary-events.js (R8B).
import { getHash } from '../shared/text.js';
import {
    SUMMARY_OVERLAY_VERSION,
    createEmptySummaryOverlay,
    clipText,
    resolveSummaryStableIdentity,
} from './event-extraction.js';

const PERSIST_LOCAL_SUMMARY_CAP = 250;
const PERSIST_LOCAL_LINK_CAP = 600;

/**
 * Compacts `summaryOverlay` for chat persistence: drops oversized or transient fields without losing
 * user rejections, LLM enrichments, or event attributions, and never copies full prose.
 * For very long chats (>250 summaries or >600 links), ALWAYS keeps 100% of irreplaceable user/LLM
 * enrichments, links, and tombstones while bounding purely locally-recomputable tail caches so
 * `chatMetadata` stays well under ~500 KB even at 50,000 floors (0 API rebuild on reload).
 */
export function compactSummaryOverlayForPersist(overlay) {
    if (!overlay || typeof overlay !== 'object') return createEmptySummaryOverlay();
    const rawBySummary = overlay.bySummary && typeof overlay.bySummary === 'object' ? overlay.bySummary : {};
    const rawEvents = overlay.events && typeof overlay.events === 'object' ? overlay.events : {};
    const rawLinks = overlay.links && typeof overlay.links === 'object' ? overlay.links : {};

    const allSummaryEntries = Object.entries(rawBySummary).filter(([, e]) => e && typeof e === 'object');
    const allLinkEntries = Object.entries(rawLinks).filter(([, l]) => l && typeof l === 'object');
    const needsTrim = allSummaryEntries.length > PERSIST_LOCAL_SUMMARY_CAP || allLinkEntries.length > PERSIST_LOCAL_LINK_CAP;

    let keptSummaryKeySet = null;
    let keptLinkIdSet = null;
    if (needsTrim) {
        keptSummaryKeySet = new Set();
        keptLinkIdSet = new Set();
        const localLinks = [];
        for (const [linkId, link] of allLinkEntries) {
            if (link.establishedBy === 'user' || link.establishedBy === 'llm') {
                keptLinkIdSet.add(linkId);
                if (link.fromSummaryKey) keptSummaryKeySet.add(link.fromSummaryKey);
                if (link.toSummaryKey) keptSummaryKeySet.add(link.toSummaryKey);
            } else {
                localLinks.push([linkId, link]);
            }
        }
        const localSummaries = [];
        for (const [key, entry] of allSummaryEntries) {
            const isIrreplaceable = Boolean(
                entry.derivedBy !== 'local'
                || (Array.isArray(entry.searchHints) && entry.searchHints.length > 0)
                || (Array.isArray(entry.verificationHints) && entry.verificationHints.length > 0)
                || entry.enrichmentMeta
                || keptSummaryKeySet.has(key),
            );
            if (isIrreplaceable) keptSummaryKeySet.add(key);
            else localSummaries.push([key, entry]);
        }
        localSummaries.sort((a, b) => (Number(b[1].primaryFloor ?? -1)) - (Number(a[1].primaryFloor ?? -1)));
        const localBudget = Math.max(0, PERSIST_LOCAL_SUMMARY_CAP - Math.min(50, keptSummaryKeySet.size));
        for (let i = 0; i < Math.min(localBudget, localSummaries.length); i += 1) {
            keptSummaryKeySet.add(localSummaries[i][0]);
        }
        localLinks.sort((a, b) => (Number(b[1].toFloor ?? b[1].establishedAtFloor ?? -1)) - (Number(a[1].toFloor ?? a[1].establishedAtFloor ?? -1)));
        let localLinkAdded = 0;
        const maxLocalLinks = Math.max(0, PERSIST_LOCAL_LINK_CAP - Math.min(100, keptLinkIdSet.size));
        for (const [linkId, link] of localLinks) {
            if (localLinkAdded >= maxLocalLinks) break;
            if (!keptSummaryKeySet.has(link.fromSummaryKey) || !keptSummaryKeySet.has(link.toSummaryKey)) continue;
            keptLinkIdSet.add(linkId);
            localLinkAdded += 1;
        }
    }

    const bySummary = {};
    const referencedEventIds = needsTrim ? new Set() : null;
    for (const [key, entry] of allSummaryEntries) {
        if (keptSummaryKeySet && !keptSummaryKeySet.has(key)) continue;
        const compactEntry = {
            summaryKey: entry.summaryKey || key,
            summaryHash: entry.summaryHash || '',
            summaryType: entry.summaryType || 'story',
            sourceRevision: entry.sourceRevision || '',
            sourceKind: entry.sourceKind || 'generic_summary',
            sourceFloors: Array.isArray(entry.sourceFloors) ? entry.sourceFloors.slice(0, 12) : [],
            primaryFloor: entry.primaryFloor ?? null,
            derivedBy: entry.derivedBy || 'local',
            title: clipText(entry.title || '', 48),
            eventIds: Array.isArray(entry.eventIds) ? entry.eventIds : [],
        };
        if (referencedEventIds) {
            for (const evId of compactEntry.eventIds) referencedEventIds.add(evId);
        }
        if (entry.swipeVariant) compactEntry.swipeVariant = entry.swipeVariant;
        if (entry.saveScope) compactEntry.saveScope = entry.saveScope;
        if (entry.hasSyntheticKey) compactEntry.hasSyntheticKey = true;
        if (entry.externalImport) compactEntry.externalImport = true;
        if (entry.carriedOver) compactEntry.carriedOver = true;
        if (entry.time) compactEntry.time = clipText(entry.time, 32);
        if (entry.location) compactEntry.location = clipText(entry.location, 32);
        if (Array.isArray(entry.participants) && entry.participants.length) compactEntry.participants = entry.participants.slice(0, 10);
        if (entry.derivedBy !== 'local' || compactEntry.eventIds.length >= 2) {
            if (entry.overview) compactEntry.overview = clipText(entry.overview, 120);
        }
        if (Array.isArray(entry.searchHints) && entry.searchHints.length) {
            compactEntry.searchHints = entry.searchHints.slice(0, 8).map(h => clipText(h, 24));
        }
        if (Array.isArray(entry.verificationHints) && entry.verificationHints.length) {
            compactEntry.verificationHints = entry.verificationHints.slice(0, 4);
        }
        if (entry.enrichmentMeta) compactEntry.enrichmentMeta = entry.enrichmentMeta;
        if (entry.epistemicDerivedBy) compactEntry.epistemicDerivedBy = entry.epistemicDerivedBy;
        if (entry.epistemicRevision) compactEntry.epistemicRevision = entry.epistemicRevision;
        bySummary[key] = compactEntry;
    }
    const events = {};
    for (const [evId, ev] of Object.entries(rawEvents)) {
        if (!ev || typeof ev !== 'object' || !Array.isArray(ev.sources) || !ev.sources.length) continue;
        if (referencedEventIds && ev.derivedBy === 'local' && !referencedEventIds.has(evId)) continue;
        const keptSources = keptSummaryKeySet
            ? ev.sources.filter(src => src && (keptSummaryKeySet.has(src.summaryKey) || ev.derivedBy !== 'local'))
            : ev.sources;
        if (!keptSources.length) continue;
        const isMultiOrEnriched = keptSources.length >= 2
            || ev.derivedBy !== 'local'
            || keptSources.some(src => (bySummary[src.summaryKey]?.eventIds?.length || 0) >= 2);
        const compactEv = {
            eventId: ev.eventId || evId,
            title: clipText(ev.title || '', 36),
            entities: Array.isArray(ev.entities) ? ev.entities.slice(0, 10) : [],
            derivedBy: ev.derivedBy || 'local',
            sources: keptSources.map(src => {
                const sOut = {
                    summaryKey: src.summaryKey,
                    summaryHash: src.summaryHash,
                    floor: src.floor ?? null,
                    sourceFloors: Array.isArray(src.sourceFloors) ? src.sourceFloors.slice(0, 12) : [],
                    sourceRevision: src.sourceRevision || '',
                    evidenceSpan: src.evidenceSpan || { start: 0, end: 0 },
                    evidenceSnippet: clipText(src.evidenceSnippet || '', isMultiOrEnriched ? 200 : 88),
                };
                if (isMultiOrEnriched && Array.isArray(src.entities) && src.entities.length) sOut.entities = src.entities.slice(0, 10);
                if (src.swipeVariant) sOut.swipeVariant = src.swipeVariant;
                if (src.saveScope) sOut.saveScope = src.saveScope;
                if (src.time) sOut.time = clipText(src.time, 32);
                if (src.location) sOut.location = clipText(src.location, 32);
                if (src.privacyRestricted) sOut.privacyRestricted = true;
                if (Array.isArray(src.knownBy) && src.knownBy.length) sOut.knownBy = src.knownBy.slice(0, 8);
                if (Array.isArray(src.hiddenFrom) && src.hiddenFrom.length) sOut.hiddenFrom = src.hiddenFrom.slice(0, 8);
                return sOut;
            }),
        };
        if (ev.quotedAnchor) compactEv.quotedAnchor = clipText(ev.quotedAnchor, 28);
        if (ev.time) compactEv.time = clipText(ev.time, 32);
        if (ev.location) compactEv.location = clipText(ev.location, 32);
        if (isMultiOrEnriched && ev.overview && ev.overview !== compactEv.sources[0]?.evidenceSnippet) {
            compactEv.overview = clipText(ev.overview, 120);
        }
        events[evId] = compactEv;
    }
    const compactLinks = {};
    for (const [linkId, link] of allLinkEntries) {
        if (keptLinkIdSet && !keptLinkIdSet.has(linkId)) continue;
        compactLinks[linkId] = {
            ...link,
            ...(link.evidence ? { evidence: clipText(link.evidence, 160) } : {}),
            ...(Array.isArray(link.sharedEntities) ? { sharedEntities: link.sharedEntities.slice(0, 8) } : {}),
        };
    }
    const compactEpistemicFacts = {};
    const rawEpEntries = Object.entries(overlay.epistemicFacts && typeof overlay.epistemicFacts === 'object' ? overlay.epistemicFacts : {})
        .filter(([, ep]) => ep && typeof ep === 'object' && typeof ep.fact === 'string' && ep.fact.trim())
        .sort((a, b) => Number(b[1].primaryFloor ?? b[1].factFloor ?? -1) - Number(a[1].primaryFloor ?? a[1].factFloor ?? -1))
        .slice(0, 160);
    for (const [epId, ep] of rawEpEntries) {
        compactEpistemicFacts[epId] = {
            id: ep.id || epId,
            fact: clipText(ep.fact, 80),
            summaryKey: String(ep.summaryKey || ''),
            summaryHash: String(ep.summaryHash || ''),
            sourceRevision: String(ep.sourceRevision || ''),
            sourceFloors: Array.isArray(ep.sourceFloors) ? ep.sourceFloors.filter(Number.isInteger).slice(-16) : [],
            factFloor: Number.isInteger(ep.factFloor) ? ep.factFloor : (Number.isInteger(ep.primaryFloor) ? ep.primaryFloor : null),
            primaryFloor: Number.isInteger(ep.primaryFloor) ? ep.primaryFloor : (Number.isInteger(ep.factFloor) ? ep.factFloor : null),
            ...(ep.swipeVariant ? { swipeVariant: String(ep.swipeVariant) } : {}),
            ...(ep.saveScope ? { saveScope: String(ep.saveScope) } : {}),
            knowers: (Array.isArray(ep.knowers) ? ep.knowers : []).slice(0, 12).map(k => ({
                person: clipText(k.person || '', 24),
                way: String(k.way || 'witnessed'),
                scope: String(k.scope || 'full'),
                ...(k.knownPart ? { knownPart: clipText(k.knownPart, 64) } : {}),
                ...(k.hiddenPart ? { hiddenPart: clipText(k.hiddenPart, 64) } : {}),
                ...(k.belief ? { belief: clipText(k.belief, 64) } : {}),
                ...(Number.isInteger(k.learnedFloor ?? k.floor) ? { learnedFloor: Number(k.learnedFloor ?? k.floor), floor: Number(k.learnedFloor ?? k.floor) } : {}),
                ...(k.sourceSummaryKey ? { sourceSummaryKey: String(k.sourceSummaryKey) } : {}),
                ...(k.sourceRevision ? { sourceRevision: String(k.sourceRevision) } : {}),
                ...(k.swipeVariant ? { swipeVariant: String(k.swipeVariant) } : {}),
            })),
            hiddenFrom: (Array.isArray(ep.hiddenFrom) ? ep.hiddenFrom : []).slice(0, 12).map(h => clipText(h, 24)).filter(Boolean),
            publicScope: String(ep.publicScope || 'private'),
            ...(Number.isInteger(ep.publicFloor) ? { publicFloor: ep.publicFloor } : {}),
            ...(Array.isArray(ep.history) && ep.history.length ? { history: ep.history.slice(-6) } : {}),
            ...(ep.updatedAt ? { updatedAt: ep.updatedAt } : {}),
        };
    }
    return {
        version: SUMMARY_OVERLAY_VERSION,
        bySummary,
        events,
        epistemicFacts: compactEpistemicFacts,
        links: compactLinks,
        rejectedLinks: overlay.rejectedLinks && typeof overlay.rejectedLinks === 'object' ? overlay.rejectedLinks : {},
        userNotes: overlay.userNotes && typeof overlay.userNotes === 'object' ? overlay.userNotes : {},
        lastSyncRevision: Number(overlay.lastSyncRevision || 0),
        linksSyncedRevision: (!needsTrim && overlay.linksSyncedRevision != null && Number.isFinite(Number(overlay.linksSyncedRevision)))
            ? Number(overlay.linksSyncedRevision)
            : null,
    };
}

/**
 * Prunes out-of-range, diverged, or orphaned entries from `state.summaryOverlay` during
 * chat rewind, truncation, branch divergence, or foreign-save purge. Preserves `rejectedLinks` tombstones.
 */
export function pruneSummaryOverlayForScope(state, {
    maxFloor = Infinity,
    validSummaryHashes = null,
    divergedSummaryHashes = null,
    keepIndependent = true,
} = {}) {
    const overlay = state?.summaryOverlay;
    if (!overlay || typeof overlay !== 'object') return { prunedCount: 0 };
    const bySummary = overlay.bySummary && typeof overlay.bySummary === 'object' ? overlay.bySummary : (overlay.bySummary = {});
    const events = overlay.events && typeof overlay.events === 'object' ? overlay.events : (overlay.events = {});
    const links = overlay.links && typeof overlay.links === 'object' ? overlay.links : (overlay.links = {});
    const validSet = validSummaryHashes instanceof Set ? validSummaryHashes : null;
    const divergedSet = divergedSummaryHashes instanceof Set ? divergedSummaryHashes : new Set(divergedSummaryHashes || []);
    const isFloorOut = fl => Number.isInteger(Number(fl)) && Number(fl) < Number.MAX_SAFE_INTEGER && Number(fl) > maxFloor;

    let prunedCount = 0;
    const droppedKeys = new Set();

    for (const [key, entry] of Object.entries(bySummary)) {
        if (!entry || typeof entry !== 'object') {
            delete bySummary[key];
            droppedKeys.add(key);
            prunedCount += 1;
            continue;
        }
        const independent = Boolean(entry.carriedOver || entry.externalImport);
        if (independent && keepIndependent) continue;
        const hashBad = Boolean(
            (entry.summaryHash && divergedSet.has(entry.summaryHash))
            || (validSet && entry.summaryHash && !validSet.has(entry.summaryHash)),
        );
        const floorBad = isFloorOut(entry.primaryFloor)
            || (Array.isArray(entry.sourceFloors) && entry.sourceFloors.some(isFloorOut));
        if (hashBad || floorBad) {
            delete bySummary[key];
            droppedKeys.add(key);
            prunedCount += 1;
        }
    }

    for (const [evId, ev] of Object.entries(events)) {
        if (!ev || !Array.isArray(ev.sources)) {
            delete events[evId];
            prunedCount += 1;
            continue;
        }
        const before = ev.sources.length;
        ev.sources = ev.sources.filter(src => {
            if (!src || !src.summaryKey) return false;
            if (droppedKeys.has(src.summaryKey) || !bySummary[src.summaryKey]) return false;
            const entry = bySummary[src.summaryKey];
            if (entry && (entry.carriedOver || entry.externalImport) && keepIndependent) return true;
            if (isFloorOut(src.floor)) return false;
            if (Array.isArray(src.sourceFloors) && src.sourceFloors.some(isFloorOut)) return false;
            return true;
        });
        if (ev.sources.length !== before) {
            prunedCount += (before - ev.sources.length);
            if (!ev.sources.length) {
                delete events[evId];
            } else {
                ev.overview = ev.sources[0].evidenceSnippet ? clipText(ev.sources[0].evidenceSnippet, 140) : ev.overview;
                ev.time = ev.sources.find(s => s.time)?.time || '';
                ev.location = ev.sources.find(s => s.location)?.location || '';
                const keptEnts = [];
                const seen = new Set();
                for (const s of ev.sources) {
                    for (const ent of (Array.isArray(s.entities) ? s.entities : [])) {
                        const k = String(ent || '').toLowerCase();
                        if (k && !seen.has(k)) { seen.add(k); keptEnts.push(ent); }
                    }
                }
                if (keptEnts.length) ev.entities = keptEnts.slice(0, 16);
            }
        }
    }

    for (const [linkId, link] of Object.entries(links)) {
        if (!link || typeof link !== 'object') {
            delete links[linkId];
            prunedCount += 1;
            continue;
        }
        const missingEnd = droppedKeys.has(link.fromSummaryKey)
            || droppedKeys.has(link.toSummaryKey)
            || !bySummary[link.fromSummaryKey]
            || !bySummary[link.toSummaryKey];
        const linkFloorOut = isFloorOut(link.fromFloor) || isFloorOut(link.toFloor) || isFloorOut(link.establishedAtFloor);
        if (missingEnd || linkFloorOut) {
            delete links[linkId];
            prunedCount += 1;
        }
    }

    const epistemicFacts = overlay.epistemicFacts && typeof overlay.epistemicFacts === 'object' ? overlay.epistemicFacts : (overlay.epistemicFacts = {});
    for (const [epId, ep] of Object.entries(epistemicFacts)) {
        if (!ep || typeof ep !== 'object') {
            delete epistemicFacts[epId];
            prunedCount += 1;
            continue;
        }
        const backingEntry = ep.summaryKey ? bySummary[ep.summaryKey] : null;
        const independent = Boolean(backingEntry && (backingEntry.carriedOver || backingEntry.externalImport));
        if (independent && keepIndependent) continue;
        const hashBad = Boolean(
            (ep.summaryHash && divergedSet.has(ep.summaryHash))
            || (validSet && ep.summaryHash && !validSet.has(ep.summaryHash)),
        );
        const keyDropped = Boolean(ep.summaryKey && droppedKeys.has(ep.summaryKey));
        const baseFloorBad = isFloorOut(ep.factFloor)
            || isFloorOut(ep.primaryFloor)
            || (Array.isArray(ep.sourceFloors) && ep.sourceFloors.length > 0 && ep.sourceFloors.every(isFloorOut));
        if (hashBad || keyDropped || baseFloorBad) {
            delete epistemicFacts[epId];
            prunedCount += 1;
            continue;
        }
        if (Array.isArray(ep.sourceFloors)) {
            const keptFls = ep.sourceFloors.filter(fl => !isFloorOut(fl));
            if (keptFls.length !== ep.sourceFloors.length) {
                ep.sourceFloors = keptFls;
                prunedCount += 1;
            }
        }
        if (Array.isArray(ep.knowers)) {
            const beforeK = ep.knowers.length;
            ep.knowers = ep.knowers.filter(k => {
                if (!k) return false;
                if (k.sourceSummaryKey && droppedKeys.has(k.sourceSummaryKey)) return false;
                const lf = k.learnedFloor ?? k.floor;
                if (isFloorOut(lf)) return false;
                return true;
            });
            if (ep.knowers.length !== beforeK) prunedCount += (beforeK - ep.knowers.length);
        }
        if (ep.publicScope === 'public' && isFloorOut(ep.publicFloor)) {
            ep.publicScope = 'private';
            delete ep.publicFloor;
            prunedCount += 1;
        }
        if (Array.isArray(ep.history)) {
            const beforeH = ep.history.length;
            ep.history = ep.history.filter(h => h && !isFloorOut(h.floor) && !(h.summaryKey && droppedKeys.has(h.summaryKey)));
            if (ep.history.length !== beforeH) prunedCount += (beforeH - ep.history.length);
        }
    }

    if (prunedCount > 0) {
        overlay.lastSyncRevision = Number(overlay.lastSyncRevision || 0) + 1;
    }
    return { prunedCount };
}

/**
 * Remaps floor indices stored inside `state.summaryOverlay` after mid-chat floor insertion/deletion.
 */
export function remapSummaryOverlayFloorShifts(overlay, shiftMap) {
    if (!overlay || typeof overlay !== 'object' || !(shiftMap instanceof Map) || !shiftMap.size) {
        return { mutated: false };
    }
    let mutated = false;
    const mapFloor = fl => {
        if (!Number.isInteger(fl) || !shiftMap.has(fl)) return fl;
        const mapped = shiftMap.get(fl);
        if (mapped !== fl) mutated = true;
        return mapped;
    };
    for (const entry of Object.values(overlay.bySummary || {})) {
        if (!entry || typeof entry !== 'object') continue;
        if (Array.isArray(entry.sourceFloors)) {
            entry.sourceFloors = entry.sourceFloors.map(mapFloor).filter(Number.isInteger).sort((a, b) => a - b);
        }
        if (Number.isInteger(entry.primaryFloor)) entry.primaryFloor = mapFloor(entry.primaryFloor);
    }
    for (const ev of Object.values(overlay.events || {})) {
        if (!ev || !Array.isArray(ev.sources)) continue;
        for (const src of ev.sources) {
            if (!src) continue;
            if (Number.isInteger(src.floor)) src.floor = mapFloor(src.floor);
            if (Array.isArray(src.sourceFloors)) {
                src.sourceFloors = src.sourceFloors.map(mapFloor).filter(Number.isInteger).sort((a, b) => a - b);
            }
        }
    }
    for (const link of Object.values(overlay.links || {})) {
        if (!link || typeof link !== 'object') continue;
        if (Number.isInteger(link.fromFloor)) link.fromFloor = mapFloor(link.fromFloor);
        if (Number.isInteger(link.toFloor)) link.toFloor = mapFloor(link.toFloor);
        if (Number.isInteger(link.establishedAtFloor)) link.establishedAtFloor = mapFloor(link.establishedAtFloor);
    }
    for (const ep of Object.values(overlay.epistemicFacts || {})) {
        if (!ep || typeof ep !== 'object') continue;
        if (Number.isInteger(ep.factFloor)) ep.factFloor = mapFloor(ep.factFloor);
        if (Number.isInteger(ep.primaryFloor)) ep.primaryFloor = mapFloor(ep.primaryFloor);
        if (Number.isInteger(ep.publicFloor)) ep.publicFloor = mapFloor(ep.publicFloor);
        if (Array.isArray(ep.sourceFloors)) {
            ep.sourceFloors = ep.sourceFloors.map(mapFloor).filter(Number.isInteger).sort((a, b) => a - b);
        }
        if (Array.isArray(ep.knowers)) {
            for (const k of ep.knowers) {
                if (!k) continue;
                if (Number.isInteger(k.learnedFloor)) k.learnedFloor = mapFloor(k.learnedFloor);
                if (Number.isInteger(k.floor)) k.floor = mapFloor(k.floor);
            }
        }
        if (Array.isArray(ep.history)) {
            for (const h of ep.history) {
                if (h && Number.isInteger(h.floor)) h.floor = mapFloor(h.floor);
            }
        }
    }
    if (mutated) {
        overlay.lastSyncRevision = Number(overlay.lastSyncRevision || 0) + 1;
    }
    return { mutated };
}

/**
 * Resolves only verified, in-scope `summaryOverlay.epistemicFacts` entries for runtime audience delivery.
 * Strictly validates save scope, floor bounds (`factFloor` & per-knower `learnedFloor <= maxFloor`),
 * active summary revision match, and live swipe variant so forged, stale, edited, swiped, or future
 * records can NEVER expand restricted-character permission.
 */
export function resolveValidEpistemicFactsForScope(state, {
    maxFloor = Infinity,
    chatId = '',
    validSummaries = [],
    liveSwipeByFloor = null,
} = {}) {
    const rawMap = state?.summaryOverlay?.epistemicFacts;
    if (!rawMap || typeof rawMap !== 'object') return [];
    const activeByHash = new Map();
    const activeByKey = new Map();
    for (const s of (Array.isArray(validSummaries) ? validSummaries : [])) {
        if (!s) continue;
        const content = String(s.content || s.text || '');
        const rev = getHash(content);
        if (s.hash) activeByHash.set(s.hash, rev);
        const identity = resolveSummaryStableIdentity(s, { summaryType: s.type || 'story', chatId });
        if (identity.summaryKey) activeByKey.set(identity.summaryKey, rev);
    }
    const out = [];
    for (const ep of Object.values(rawMap)) {
        if (!ep || typeof ep !== 'object' || typeof ep.fact !== 'string' || !ep.fact.trim()) continue;
        // 1. Save-scope isolation
        if (ep.saveScope && chatId && ep.saveScope !== chatId) continue;
        // 2. Fact floor must be positioned and within current live floor (cannot pre-authorize unpositioned/future facts)
        const factFloor = Number.isInteger(ep.factFloor) ? ep.factFloor : (Number.isInteger(ep.primaryFloor) ? ep.primaryFloor : null);
        if (factFloor === null || factFloor > maxFloor) continue;
        // 3. Backing summary revision must still match an active valid summary (rejects forged/edited/deleted records)
        const liveRev = (ep.summaryKey && activeByKey.has(ep.summaryKey))
            ? activeByKey.get(ep.summaryKey)
            : (ep.summaryHash && activeByHash.has(ep.summaryHash) ? activeByHash.get(ep.summaryHash) : null);
        if (!liveRev || (ep.sourceRevision && ep.sourceRevision !== liveRev)) continue;
        // 4. Swipe isolation (normalize both '0' and 'swipe:0' representations consistently)
        const normSwipe = v => String(v ?? '').trim().replace(/^swipe:/i, '').split(':')[0];
        if (ep.swipeVariant && liveSwipeByFloor instanceof Map && liveSwipeByFloor.has(factFloor)) {
            const liveSwipe = normSwipe(liveSwipeByFloor.get(factFloor));
            if (liveSwipe && liveSwipe !== normSwipe(ep.swipeVariant)) continue;
        }
        // 5. Filter per-knower entries strictly by positioned `learnedFloor <= maxFloor` and revision match
        const activeKnowers = [];
        for (const k of (Array.isArray(ep.knowers) ? ep.knowers : [])) {
            if (!k || typeof k.person !== 'string' || !k.person.trim()) continue;
            const lf = Number.isInteger(k.learnedFloor) ? k.learnedFloor : (Number.isInteger(k.floor) ? k.floor : null);
            if (lf === null || lf > maxFloor) continue;
            if (k.sourceSummaryKey && activeByKey.has(k.sourceSummaryKey) && k.sourceRevision && activeByKey.get(k.sourceSummaryKey) !== k.sourceRevision) {
                continue;
            }
            if (k.swipeVariant && liveSwipeByFloor instanceof Map && liveSwipeByFloor.has(lf)) {
                const liveKSwipe = normSwipe(liveSwipeByFloor.get(lf));
                if (liveKSwipe && liveKSwipe !== normSwipe(k.swipeVariant)) continue;
            }
            activeKnowers.push({ ...k, learnedFloor: lf });
        }
        const effectivePublic = ep.publicScope === 'public' && Number.isInteger(ep.publicFloor) && ep.publicFloor <= maxFloor;
        out.push({
            id: ep.id,
            fact: ep.fact,
            factFloor,
            summaryKey: ep.summaryKey || '',
            summaryHash: ep.summaryHash || '',
            knowers: activeKnowers,
            hiddenFrom: Array.isArray(ep.hiddenFrom) ? [...ep.hiddenFrom] : [],
            publicScope: effectivePublic ? 'public' : 'private',
            effectivePublic,
            publicFloor: effectivePublic ? ep.publicFloor : null,
        });
    }
    return out;
}

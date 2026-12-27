// Mutation-preserving evidence fingerprint audit and monotonic floor-shift remapping.
import {
    factFields,
    text,
    REFLECTION_FIELD_KEYS,
    cardMilestonesCache,
} from './schema.js';
import { isRelationshipContradictedInProse } from './relationship-prose.js';
import {
    sameSwipeVariant,
    isFieldEvidenceStale,
    recoverPriorRelationshipTransition,
    effectiveMilestoneText,
} from './evidence-read.js';

/**
 * Re-verifies persisted fieldEvidence, milestone, timeline, and reflection fingerprints against live chat floors.
 * Uses a per-call fingerprint cache so repeated references to the same floor (including missing floors) only
 * compute clean/hash once within a single audit pass without ever reusing stale state across edits or chats.
 */
export function auditStaleFieldEvidence(facts, fingerprintForFloor) {
    const flagged = [];
    const staleMilestones = [];
    const staleTimeline = [];
    const seenFlaggedKeys = new Set();
    flagged.mutated = false;
    flagged.milestones = staleMilestones;
    flagged.timeline = staleTimeline;
    if (!facts || !Array.isArray(facts.cards) || typeof fingerprintForFloor !== 'function') return flagged;

    let cachedPersonCards = null;
    const getAllPersonCards = () => {
        if (!cachedPersonCards) cachedPersonCards = facts.cards.filter(c => c && c.kind === 'person');
        return cachedPersonCards;
    };
    const fpCache = new Map();
    const getLiveFp = floor => {
        if (fpCache.has(floor)) return fpCache.get(floor);
        const fp = fingerprintForFloor(floor);
        fpCache.set(floor, fp);
        return fp;
    };
    const isRefChanged = ref => {
        if (!ref || ref.sourceChatId || !Number.isInteger(ref.floor) || !ref.textHash) return null;
        const live = getLiveFp(ref.floor);
        return !live
            || live.textHash !== ref.textHash
            || (typeof ref.swipeKey === 'string' && ref.swipeKey && !sameSwipeVariant(ref.swipeKey, live.swipeKey));
    };
    const auditSourceList = list => {
        if (!Array.isArray(list) || !list.length) return false;
        let allStale = true;
        for (const src of list) {
            if (!src) continue;
            const changed = isRefChanged(src);
            if (changed === null) {
                if (!src.stale) allStale = false;
                continue;
            }
            if (!changed) {
                if (src.stale) {
                    delete src.stale;
                    flagged.mutated = true;
                }
                allStale = false;
            } else {
                if (!src.stale) flagged.mutated = true;
                src.stale = true;
            }
        }
        return allStale;
    };
    const auditEvidenceObject = (ev, { locked = false, onStale = null } = {}) => {
        if (!ev || typeof ev !== 'object') return false;
        let localMutated = false;
        if (Array.isArray(ev.segments) && ev.segments.length) {
            let allSegsStale = true;
            for (const seg of ev.segments) {
                if (!seg) continue;
                if (locked || seg.userLocked) {
                    if (seg.stale) { delete seg.stale; localMutated = true; flagged.mutated = true; }
                    allSegsStale = false;
                    continue;
                }
                if (Array.isArray(seg.sources) && seg.sources.length) {
                    const prevMut = flagged.mutated;
                    const segAllStale = auditSourceList(seg.sources);
                    if (flagged.mutated !== prevMut) localMutated = true;
                    if (segAllStale) {
                        if (!seg.stale) { localMutated = true; flagged.mutated = true; }
                        seg.stale = true;
                        onStale?.({ floor: seg.sources[0]?.floor ?? seg.floor ?? null, segment: true });
                    } else {
                        if (seg.stale) { delete seg.stale; localMutated = true; flagged.mutated = true; }
                        allSegsStale = false;
                    }
                    continue;
                }
                const changed = isRefChanged(seg);
                if (changed === null) {
                    if (!seg.stale) allSegsStale = false;
                    continue;
                }
                if (!changed) {
                    if (seg.stale) { delete seg.stale; localMutated = true; flagged.mutated = true; }
                    allSegsStale = false;
                } else {
                    if (!seg.stale) { localMutated = true; flagged.mutated = true; }
                    seg.stale = true;
                    onStale?.({ floor: seg.floor, segment: true });
                }
            }
            if (allSegsStale && !locked) {
                if (!ev.stale) { localMutated = true; flagged.mutated = true; }
                ev.stale = true;
            } else if (ev.stale) {
                delete ev.stale;
                localMutated = true;
                flagged.mutated = true;
            }
            return localMutated;
        }
        if (Array.isArray(ev.sources) && ev.sources.length) {
            if (locked) {
                if (ev.stale) { delete ev.stale; localMutated = true; flagged.mutated = true; }
                return localMutated;
            }
            const prevMut = flagged.mutated;
            const allStale = auditSourceList(ev.sources);
            if (flagged.mutated !== prevMut) localMutated = true;
            if (allStale) {
                if (!ev.stale) { localMutated = true; flagged.mutated = true; }
                ev.stale = true;
                onStale?.({ floor: ev.sources[0]?.floor ?? ev.floor ?? null });
            } else if (ev.stale) {
                delete ev.stale;
                localMutated = true;
                flagged.mutated = true;
            }
            return localMutated;
        }
        const changed = isRefChanged(ev);
        if (changed === null) return false;
        if (!changed) {
            if (ev.stale) {
                delete ev.stale;
                localMutated = true;
                flagged.mutated = true;
            }
            return localMutated;
        }
        if (locked) return false;
        if (!ev.stale) { localMutated = true; flagged.mutated = true; }
        ev.stale = true;
        onStale?.({ floor: ev.floor });
        return localMutated;
    };

    for (const card of facts.cards) {
        if (!card || card.kind === 'note') continue;
        const locked = new Set(Array.isArray(card.userFields) ? card.userFields : []);
        if (card.fieldEvidence && typeof card.fieldEvidence === 'object') {
            for (const [field, ev] of Object.entries(card.fieldEvidence)) {
                auditEvidenceObject(ev, {
                    locked: locked.has(field),
                    onStale: info => {
                        seenFlaggedKeys.add(`${card.id}|${field}|${info.floor ?? ''}`);
                        flagged.push({ cardId: card.id, name: card.name, field, floor: info.floor, ...(info.segment ? { segment: true } : {}) });
                    },
                });
            }
        }
        // Audit both hot milestones and cold archived milestones (single-source, multi-source, segmented, and `fromEvidence`).
        for (const list of [card.milestones, card.milestoneArchive]) {
            if (!Array.isArray(list) || !list.length) continue;
            for (const ms of list) {
                if (!ms) continue;
                let msMutated = false;
                if (Array.isArray(ms.segments) && ms.segments.length) {
                    const segMut = auditEvidenceObject(ms, {
                        locked: false,
                        onStale: info => staleMilestones.push({ cardId: card.id, name: card.name, field: ms.field, floor: info.floor, milestoneId: ms.id, segment: true }),
                    });
                    if (segMut) msMutated = true;
                    const nextBody = effectiveMilestoneText(ms);
                    if (nextBody && ms.text !== nextBody) {
                        ms.text = nextBody;
                        msMutated = true;
                        flagged.mutated = true;
                    }
                } else if (Array.isArray(ms.sources) && ms.sources.length) {
                    const srcMut = auditEvidenceObject(ms, {
                        locked: false,
                        onStale: info => staleMilestones.push({ cardId: card.id, name: card.name, field: ms.field, floor: info.floor, milestoneId: ms.id }),
                    });
                    if (srcMut) msMutated = true;
                } else {
                    const changed = isRefChanged(ms);
                    if (changed === false && ms.stale) {
                        delete ms.stale;
                        msMutated = true;
                        flagged.mutated = true;
                    } else if (changed === true) {
                        if (!ms.stale) { msMutated = true; flagged.mutated = true; }
                        ms.stale = true;
                        staleMilestones.push({ cardId: card.id, name: card.name, field: ms.field, floor: ms.floor, milestoneId: ms.id });
                    }
                }
                const fromEv = ms.fromEvidence;
                if (fromEv && !ms.fromUserLocked) {
                    const fromMut = auditEvidenceObject(fromEv, {
                        locked: false,
                        onStale: info => staleMilestones.push({ cardId: card.id, name: card.name, field: ms.field, floor: info.floor, milestoneId: ms.id, historicalFrom: true }),
                    });
                    if (fromMut) msMutated = true;
                    const nextText = effectiveMilestoneText(ms);
                    if (nextText && ms.text !== nextText) {
                        ms.text = nextText;
                        msMutated = true;
                        flagged.mutated = true;
                    }
                }
                if (msMutated) cardMilestonesCache.delete(card);
            }
        }
        // Audit both `fromEvidence` and `toEvidence` (including per-segment arrays) on historical timeline entries.
        if (Array.isArray(card.timeline) && card.timeline.length) {
            for (const item of card.timeline) {
                if (!item) continue;
                if (item.fromEvidence && !item.fromUserLocked) {
                    auditEvidenceObject(item.fromEvidence, {
                        locked: false,
                        onStale: info => {
                            const entry = { cardId: card.id, name: card.name, field: item.field, floor: info.floor, historical: true };
                            staleTimeline.push(entry);
                            const key = `${card.id}|${item.field}|${info.floor ?? ''}`;
                            if (!seenFlaggedKeys.has(key)) {
                                seenFlaggedKeys.add(key);
                                flagged.push(entry);
                            }
                        },
                    });
                }
                if (item.toEvidence && !item.toUserLocked) {
                    auditEvidenceObject(item.toEvidence, {
                        locked: false,
                        onStale: info => {
                            const entry = { cardId: card.id, name: card.name, field: item.field, floor: info.floor, historicalTo: true };
                            staleTimeline.push(entry);
                            const key = `${card.id}|${item.field}|${info.floor ?? ''}`;
                            if (!seenFlaggedKeys.has(key)) {
                                seenFlaggedKeys.add(key);
                                flagged.push(entry);
                            }
                        },
                    });
                }
            }
        }
        // For relationship cards whose latest `当前关系` evidence became stale, check whether the live edited floor
        // explicitly contradicts the prior state (e.g. rewritten to breakup) so reliable replay never resurrects a broken bond.
        if (card.kind === 'relationship' && card.fieldEvidence?.['当前关系'] && !locked.has('当前关系')) {
            const relEv = card.fieldEvidence['当前关系'];
            if (isFieldEvidenceStale(card, '当前关系')) {
                const refFloor = Number.isInteger(relEv.floor)
                    ? relEv.floor
                    : (Array.isArray(relEv.sources) && Number.isInteger(relEv.sources[0]?.floor) ? relEv.sources[0].floor : null);
                const liveFp = refFloor != null ? getLiveFp(refFloor) : null;
                const priorVal = recoverPriorRelationshipTransition(card)?.value || '';
                const contradicted = Boolean(liveFp?.cleaned && isRelationshipContradictedInProse(liveFp.cleaned, priorVal, {
                    card,
                    allPersonCards: getAllPersonCards(),
                }));
                if (contradicted) {
                    if (!relEv.staleContradicted) {
                        relEv.staleContradicted = true;
                        flagged.mutated = true;
                    }
                } else if (relEv.staleContradicted) {
                    delete relEv.staleContradicted;
                    flagged.mutated = true;
                }
            } else if (relEv.staleContradicted) {
                delete relEv.staleContradicted;
                flagged.mutated = true;
            }
        }
    }
    const refEvMap = facts.reflection?.evidence;
    if (refEvMap && typeof refEvMap === 'object') {
        for (const key of REFLECTION_FIELD_KEYS) {
            const ev = refEvMap[key];
            if (!ev || typeof ev !== 'object' || ev.userLocked) continue;
            let fieldStale = false;
            if (Array.isArray(ev.segments) && ev.segments.length) {
                let allSegsStale = true;
                for (const seg of ev.segments) {
                    if (!seg || !Array.isArray(seg.sources) || !seg.sources.length) {
                        allSegsStale = false;
                        continue;
                    }
                    const segAllStale = auditSourceList(seg.sources);
                    if (segAllStale) {
                        if (!seg.stale) flagged.mutated = true;
                        seg.stale = true;
                    } else {
                        if (seg.stale) {
                            delete seg.stale;
                            flagged.mutated = true;
                        }
                        allSegsStale = false;
                    }
                }
                fieldStale = allSegsStale;
            }
            if (Array.isArray(ev.sources) && ev.sources.length) {
                const srcAllStale = auditSourceList(ev.sources);
                if (!Array.isArray(ev.segments) || !ev.segments.length) {
                    fieldStale = srcAllStale;
                }
            }
            if (fieldStale) {
                if (!ev.stale) flagged.mutated = true;
                ev.stale = true;
                flagged.push({ scope: 'reflection', field: key });
            } else if (ev.stale) {
                delete ev.stale;
                flagged.mutated = true;
            }
        }
    }
    return flagged;
}

/**
 * Remaps local chat floor references across all fact cards, evidence records, timelines, milestones,
 * reflections, conflicts, and history entries using a verified monotonic `shiftMap` (`oldFloor -> newFloor`).
 * Cross-chat references (`sourceChatId` set) are left untouched; existing `stale` flags are never cleared here.
 */
export function remapFactsFloorShifts(facts, shiftMap, { fingerprintForFloor = null, deletedFloors = null } = {}) {
    if (!facts || typeof facts !== 'object' || !(shiftMap instanceof Map) || !shiftMap.size) {
        return { mutated: false, shiftedCount: 0 };
    }
    let shiftedCount = 0;
    const deletedFloorSet = new Set(
        Array.isArray(deletedFloors) || deletedFloors instanceof Set
            ? [...deletedFloors].filter(Number.isInteger)
            : [],
    );
    const downwardShifts = [];
    for (const [oldFl, newFl] of shiftMap.entries()) {
        if (Number.isInteger(oldFl) && Number.isInteger(newFl) && newFl < oldFl) {
            downwardShifts.push([oldFl, newFl]);
        }
    }
    // Under a strictly order-preserving shiftMap, any floor `fl` NOT mapped in `shiftMap`
    // that lies within `[newFl, oldFl)` of a downward shift was deleted and overwritten by shifted-in floors.
    const isFloorDeletedByShift = fl => {
        if (!Number.isInteger(fl)) return false;
        if (deletedFloorSet.has(fl)) return true;
        if (shiftMap.has(fl)) return false;
        for (let i = 0; i < downwardShifts.length; i++) {
            const [oldFl, newFl] = downwardShifts[i];
            if (newFl <= fl && fl < oldFl) return true;
        }
        return false;
    };
    const fpCache = typeof fingerprintForFloor === 'function' ? new Map() : null;
    const getLiveFp = floor => {
        if (!fpCache) return null;
        if (fpCache.has(floor)) return fpCache.get(floor);
        const fp = fingerprintForFloor(floor);
        fpCache.set(floor, fp);
        return fp;
    };
    const matchesLiveFloor = (ref, floor) => {
        if (!ref?.textHash || !fpCache) return false;
        const live = getLiveFp(floor);
        return Boolean(
            live
            && live.textHash === ref.textHash
            && (!ref.swipeKey || sameSwipeVariant(ref.swipeKey, live.swipeKey)),
        );
    };
    const mapFloor = floor => {
        if (!Number.isInteger(floor) || !shiftMap.has(floor)) return floor;
        const next = shiftMap.get(floor);
        if (next !== floor) shiftedCount += 1;
        return next;
    };
    const remapFloorList = list => {
        if (!Array.isArray(list) || !list.length) return list;
        let changed = false;
        const seen = new Set();
        const next = [];
        for (const raw of list) {
            if (!Number.isInteger(raw)) continue;
            const mapped = shiftMap.has(raw) ? shiftMap.get(raw) : raw;
            if (mapped !== raw) { changed = true; shiftedCount += 1; }
            if (!seen.has(mapped)) { seen.add(mapped); next.push(mapped); }
        }
        return changed ? next.sort((a, b) => a - b) : list;
    };
    const remapSourceRef = ref => {
        if (!ref || typeof ref !== 'object' || ref.sourceChatId) return false;
        if (!Number.isInteger(ref.floor) || !shiftMap.has(ref.floor)) return false;
        const next = shiftMap.get(ref.floor);
        if (next === ref.floor) return false;
        // If a previously deleted evidence floor was just re-inserted right back at `ref.floor` and matches live textHash,
        // keep `ref.floor` pinned to the restored message instead of shifting it onto the neighbor.
        if (ref.stale === true && matchesLiveFloor(ref, ref.floor) && !matchesLiveFloor(ref, next)) {
            return false;
        }
        ref.floor = next;
        shiftedCount += 1;
        return true;
    };
    const remapEvidenceObj = ev => {
        if (!ev || typeof ev !== 'object') return false;
        let changed = remapSourceRef(ev);
        if (Array.isArray(ev.sources)) {
            for (const src of ev.sources) {
                if (remapSourceRef(src)) changed = true;
            }
        }
        if (Array.isArray(ev.segments)) {
            for (const seg of ev.segments) {
                if (!seg || typeof seg !== 'object') continue;
                if (remapSourceRef(seg)) changed = true;
                if (Array.isArray(seg.sources)) {
                    for (const src of seg.sources) {
                        if (remapSourceRef(src)) changed = true;
                    }
                }
            }
        }
        return changed;
    };
    const remapAsOfMap = map => {
        if (!map || typeof map !== 'object') return;
        for (const [k, v] of Object.entries(map)) {
            if (Number.isInteger(v) && shiftMap.has(v)) {
                const next = shiftMap.get(v);
                if (next !== v) { map[k] = next; shiftedCount += 1; }
            }
        }
    };
    const remapUserFieldFloorsMap = owner => {
        const map = owner?.userFieldFloors;
        if (!map || typeof map !== 'object') return;
        for (const [k, v] of Object.entries(map)) {
            if (!Number.isInteger(v)) continue;
            if (shiftMap.has(v)) {
                const next = shiftMap.get(v);
                if (next !== v) { map[k] = next; shiftedCount += 1; }
            } else if (isFloorDeletedByShift(v)) {
                delete map[k];
                shiftedCount += 1;
            }
        }
        if (!Object.keys(map).length) delete owner.userFieldFloors;
    };

    if (Number.isInteger(facts.lastIntegratedFloor) && shiftMap.has(facts.lastIntegratedFloor)) {
        facts.lastIntegratedFloor = mapFloor(facts.lastIntegratedFloor);
    }

    for (const card of Array.isArray(facts.cards) ? facts.cards : []) {
        if (!card || typeof card !== 'object') continue;
        if (Array.isArray(card.floors)) card.floors = remapFloorList(card.floors);
        if (Array.isArray(card.causalFloors)) card.causalFloors = remapFloorList(card.causalFloors);
        remapAsOfMap(card.asOf);
        remapUserFieldFloorsMap(card);
        if (card.fieldEvidence && typeof card.fieldEvidence === 'object') {
            for (const ev of Object.values(card.fieldEvidence)) {
                remapEvidenceObj(ev);
            }
        }
        if (Array.isArray(card.timeline)) {
            for (const item of card.timeline) {
                if (!item || typeof item !== 'object') continue;
                if (!item.toEvidence?.sourceChatId && Number.isInteger(item.floor) && shiftMap.has(item.floor)) {
                    item.floor = mapFloor(item.floor);
                }
                if (Array.isArray(item.floors)) item.floors = remapFloorList(item.floors);
                remapEvidenceObj(item.fromEvidence);
                remapEvidenceObj(item.toEvidence);
            }
        }
        let msChanged = false;
        for (const list of [card.milestones, card.milestoneArchive]) {
            if (!Array.isArray(list)) continue;
            for (const ms of list) {
                if (!ms || typeof ms !== 'object') continue;
                if (remapEvidenceObj(ms)) msChanged = true;
                if (remapEvidenceObj(ms.fromEvidence)) msChanged = true;
            }
        }
        if (msChanged) cardMilestonesCache.delete(card);
    }

    if (facts.reflection && typeof facts.reflection === 'object') {
        remapAsOfMap(facts.reflection.asOf);
        if (facts.reflection.evidence && typeof facts.reflection.evidence === 'object') {
            for (const ev of Object.values(facts.reflection.evidence)) {
                remapEvidenceObj(ev);
            }
        }
    }
    if (Array.isArray(facts.conflicts)) {
        for (const conflict of facts.conflicts) {
            if (conflict && Number.isInteger(conflict.floorTo) && shiftMap.has(conflict.floorTo)) {
                conflict.floorTo = mapFloor(conflict.floorTo);
            }
        }
    }
    if (Array.isArray(facts.history)) {
        for (const entry of facts.history) {
            if (!entry || typeof entry !== 'object') continue;
            if (Number.isInteger(entry.floorFrom) && shiftMap.has(entry.floorFrom)) entry.floorFrom = mapFloor(entry.floorFrom);
            if (Number.isInteger(entry.floorTo) && shiftMap.has(entry.floorTo)) entry.floorTo = mapFloor(entry.floorTo);
            if (Number.isInteger(entry.floorAt)) {
                if (shiftMap.has(entry.floorAt)) entry.floorAt = mapFloor(entry.floorAt);
                else if (isFloorDeletedByShift(entry.floorAt)) { delete entry.floorAt; shiftedCount += 1; }
            }
            if (Array.isArray(entry.changes)) {
                for (const ch of entry.changes) {
                    if (ch?.metaBefore?.userFieldFloors) remapUserFieldFloorsMap(ch.metaBefore);
                }
            }
            if (Array.isArray(entry.sources)) {
                for (const s of entry.sources) {
                    if (s && Number.isInteger(s.floorEnd) && shiftMap.has(s.floorEnd)) s.floorEnd = mapFloor(s.floorEnd);
                }
            }
        }
    }

    return { mutated: shiftedCount > 0, shiftedCount };
}


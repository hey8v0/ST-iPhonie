// Pure carry-over & cross-card memory capsule mapping, cutoff pruning, rename alignment, and merges.
// Stateless helpers extracted from host-story.js; save locks, chat identities, and commits stay in host-story.js.
import { getFiniteMessageIds } from '../summary/source-metadata.js';
import { getHash } from '../shared/text.js';
import { effectiveMilestoneText, normalizeName, sameSwipeVariant } from '../facts/model.js';

const clone = value => structuredClone(value);

export function detectCharacterRenameCandidate(capsule, currentCardName, isGroup = false) {
  if (isGroup || !capsule || !Array.isArray(capsule.facts?.cards)) return null;
  const fromCard = String(capsule.sourceCardName || '').trim();
  const toCard = String(currentCardName || '').trim();
  const normFrom = normalizeName(fromCard);
  const normTo = normalizeName(toCard);
  if (!normFrom || !normTo || normFrom === normTo) return null;
  const activePeople = capsule.facts.cards.filter(c => c && c.kind === 'person' && c.status !== 'retired');
  if (activePeople.some(c => normalizeName(c.name) === normTo)) return null;
  const matched = activePeople.find(c => normalizeName(c.name) === normFrom);
  if (!matched) return null;
  return {
    cardId: matched.id,
    fromName: matched.name,
    toName: toCard,
  };
}

export function normalizeCarryCutoffFloor(maxFloor, chatLen) {
  if (maxFloor === null || maxFloor === undefined || maxFloor === '') return null;
  const n = Number(maxFloor);
  if (!Number.isFinite(n) || n < 0) return null;
  if (!chatLen || chatLen <= 0) return Math.floor(n);
  return Math.min(chatLen - 1, Math.floor(n));
}

export function summaryWithinCutoff(item, cutoffFloor) {
  if (cutoffFloor === null || !item || typeof item !== 'object') return true;
  const rawIds = getFiniteMessageIds(item.sourceMessageIds || (Number.isInteger(item.messageId) ? [item.messageId] : []));
  const hasEnd = Number.isInteger(Number(item.sourceEnd)) && Number(item.sourceEnd) > 0;
  const hasStart = Number.isInteger(Number(item.sourceStart)) && Number(item.sourceStart) > 0;
  if (!rawIds.length && !hasEnd && !hasStart) {
    return Boolean(item.carriedOver || item.externalImport || item.metadata?.carriedOver || item.metadata?.externalImport);
  }
  const maxFromIds = rawIds.length ? Math.max(...rawIds) : -1;
  const end = Math.max(maxFromIds, hasEnd ? Number(item.sourceEnd) : -1, hasStart ? Number(item.sourceStart) : -1);
  return end >= 0 && end <= cutoffFloor;
}

export function pruneCarriedFactsAfterFloor(rawFacts, cutoffFloor) {
  if (!rawFacts || typeof rawFacts !== 'object' || cutoffFloor === null) return rawFacts;
  const f = clone(rawFacts);
  const within = fl => !Number.isInteger(fl) || fl <= cutoffFloor;
  const keepEvidence = (ev, locked = false) => {
    if (!ev || typeof ev !== 'object') return null;
    if (locked) return ev;
    if (Number.isInteger(ev.floor) && ev.floor > cutoffFloor) return null;
    const next = { ...ev };
    if (Array.isArray(ev.sources)) {
      next.sources = ev.sources.filter(s => s && within(s.floor));
      if (ev.sources.length && !next.sources.length && !Number.isInteger(ev.floor)) return null;
    }
    if (Array.isArray(ev.segments)) {
      next.segments = ev.segments
        .filter(seg => seg && (seg.userLocked || within(seg.floor)))
        .map(seg => Array.isArray(seg.sources)
          ? { ...seg, sources: seg.sources.filter(s => s && (seg.userLocked || within(s.floor))) }
          : seg);
      if (ev.segments.length && !next.segments.length) return null;
      const lastSeg = [...next.segments].reverse().find(seg => seg?.quote);
      if (lastSeg?.quote) next.quote = lastSeg.quote;
    }
    return next;
  };
  const integratedBeyond = Number.isInteger(f.lastIntegratedFloor) && f.lastIntegratedFloor > cutoffFloor;
  if (f.reflection && typeof f.reflection === 'object') {
    const refUpdatedFloor = Number.isInteger(f.reflection.updatedFloor) ? f.reflection.updatedFloor : null;
    const refAsOf = f.reflection.asOf && typeof f.reflection.asOf === 'object' ? f.reflection.asOf : null;
    const refEv = f.reflection.evidence && typeof f.reflection.evidence === 'object' ? f.reflection.evidence : null;
    const nextRefEv = {};
    const nextRefAsOf = refAsOf ? { ...refAsOf } : null;
    const reflectionFields = ['mainline', 'threads', 'arcs', 'tensions'];
    for (const k of reflectionFields) {
      const hadEv = Boolean(refEv && Object.prototype.hasOwnProperty.call(refEv, k) && refEv[k]);
      const keptEv = hadEv ? keepEvidence(refEv[k], false) : null;
      if (keptEv) nextRefEv[k] = keptEv;
      const asOfFloor = refAsOf && Number.isInteger(refAsOf[k]) ? refAsOf[k] : null;
      const hasValidAsOf = asOfFloor !== null && asOfFloor <= cutoffFloor;
      const futureAsOf = asOfFloor !== null && asOfFloor > cutoffFloor;
      const futureUpdatedWithoutEv = refUpdatedFloor !== null && refUpdatedFloor > cutoffFloor && !keptEv;
      const integratedWithoutGround = integratedBeyond && !keptEv && !hasValidAsOf;
      if ((hadEv && !keptEv) || futureAsOf || futureUpdatedWithoutEv || integratedWithoutGround) {
        f.reflection[k] = '';
        if (nextRefAsOf) delete nextRefAsOf[k];
      }
    }
    if (refEv) {
      for (const [k, ev] of Object.entries(refEv)) {
        if (reflectionFields.includes(k)) continue;
        const kept = keepEvidence(ev, false);
        if (kept) nextRefEv[k] = kept;
      }
      if (Object.keys(nextRefEv).length) f.reflection.evidence = nextRefEv;
      else delete f.reflection.evidence;
    }
    if (nextRefAsOf) {
      if (Object.keys(nextRefAsOf).length) f.reflection.asOf = nextRefAsOf;
      else delete f.reflection.asOf;
    }
    if (refUpdatedFloor !== null && refUpdatedFloor > cutoffFloor) {
      f.reflection.updatedFloor = cutoffFloor;
    }
  }
  if (integratedBeyond) {
    f.lastIntegratedFloor = cutoffFloor;
  }
  const itemWithinAllFloors = item => {
    if (!item || typeof item !== 'object') return false;
    for (const key of ['floor', 'floorTo', 'floorFrom', 'floorAt']) {
      if (Number.isInteger(item[key]) && item[key] > cutoffFloor) return false;
    }
    return true;
  };
  if (Array.isArray(f.history)) {
    f.history = f.history.filter(itemWithinAllFloors);
  }
  if (Array.isArray(f.conflicts)) {
    f.conflicts = f.conflicts.filter(itemWithinAllFloors);
  }
  f.cards = (f.cards || []).map(card => {
    if (!card || typeof card !== 'object') return null;
    if (Number.isInteger(card.firstSeenFloor) && card.firstSeenFloor > cutoffFloor && !card.carriedOver && card.source !== 'user') return null;
    const origFloors = Array.isArray(card.floors) ? card.floors.filter(Number.isInteger) : [];
    const keptFloors = origFloors.filter(within);
    if (origFloors.length > 0 && keptFloors.length === 0 && !card.carriedOver && card.source !== 'user') return null;
    const userFieldSet = new Set(Array.isArray(card.userFields) ? card.userFields : []);
    const timeline = (Array.isArray(card.timeline) ? card.timeline : [])
      .filter(t => t && within(t.floor))
      .map(t => Array.isArray(t.floors) ? { ...t, floors: t.floors.filter(within) } : t);
    const origEv = card.fieldEvidence && typeof card.fieldEvidence === 'object' ? card.fieldEvidence : {};
    const nextEv = {};
    for (const [k, ev] of Object.entries(origEv)) {
      const kept = keepEvidence(ev, userFieldSet.has(k));
      if (kept) nextEv[k] = kept;
    }
    const nextFields = { ...(card.fields || {}) };
    const nextAsOf = {};
    const origAsOf = card.asOf && typeof card.asOf === 'object' ? card.asOf : {};
    for (const [k, fl] of Object.entries(origAsOf)) {
      if (!Number.isInteger(fl) || fl <= cutoffFloor) nextAsOf[k] = fl;
    }
    for (const k of Object.keys(nextFields)) {
      if (userFieldSet.has(k)) continue;
      const futureAsOf = Number.isInteger(origAsOf[k]) && origAsOf[k] > cutoffFloor;
      const hadEvidence = Boolean(Object.prototype.hasOwnProperty.call(origEv, k) && origEv[k]);
      const prunedAllEvidence = hadEvidence && !nextEv[k];
      if (futureAsOf || prunedAllEvidence) {
        const prev = [...timeline].reverse().find(t => t.field === k && String(t.to || '').trim());
        if (prev) {
          nextFields[k] = String(prev.to).trim();
          if (Number.isInteger(prev.floor)) nextAsOf[k] = prev.floor;
        } else {
          delete nextFields[k];
          delete nextAsOf[k];
        }
      }
    }
    const filterMs = list => (Array.isArray(list) ? list : [])
      .filter(ms => ms && within(ms.floor))
      .map(ms => keepEvidence(ms, ms.userLocked === true) || ms)
      .filter(Boolean);
    return {
      ...card,
      fields: nextFields,
      floors: keptFloors,
      ...(Number.isInteger(card.lastFloor) ? { lastFloor: Math.min(card.lastFloor, cutoffFloor) } : {}),
      causalFloors: (Array.isArray(card.causalFloors) ? card.causalFloors : []).filter(within),
      asOf: nextAsOf,
      timeline,
      ...(card.fieldEvidence ? { fieldEvidence: nextEv } : {}),
      ...(Array.isArray(card.milestones) ? { milestones: filterMs(card.milestones) } : {}),
      ...(Array.isArray(card.milestoneArchive) ? { milestoneArchive: filterMs(card.milestoneArchive) } : {}),
    };
  }).filter(Boolean);
  return f;
}

export function pruneCarriedJournalAfterFloor(journal, cutoffFloor) {
  if (!journal || typeof journal !== 'object' || cutoffFloor === null) return journal;
  const extractedBeyond = Number.isInteger(journal.extractedFloor) && journal.extractedFloor > cutoffFloor;
  const within = e => {
    if (!e || typeof e !== 'object') return false;
    const fl = Number.isInteger(e.floor) ? e.floor : (Number.isInteger(e.sourceFloor) ? e.sourceFloor : null);
    if (fl !== null) return fl <= cutoffFloor;
    if (extractedBeyond && e.from === 'extract') return false;
    return true;
  };
  const next = {
    ...journal,
    items: Array.isArray(journal.items) ? journal.items.filter(within) : journal.items,
    quests: Array.isArray(journal.quests) ? journal.quests.filter(within) : journal.quests,
    places: Array.isArray(journal.places) ? journal.places.filter(within) : journal.places,
  };
  if (next.notes && typeof next.notes === 'object') {
    const keptNotes = {};
    for (const [k, v] of Object.entries(next.notes)) {
      if (Number.isInteger(v?.floor) && v.floor > cutoffFloor) continue;
      if (extractedBeyond && v?.from === 'extract' && !Number.isInteger(v?.floor)) continue;
      keptNotes[k] = v;
    }
    next.notes = keptNotes;
  }
  if (next.calendar && typeof next.calendar === 'object') {
    const cal = { ...next.calendar };
    if (Array.isArray(cal.schedules)) cal.schedules = cal.schedules.filter(within);
    if (Array.isArray(cal.invites)) cal.invites = cal.invites.filter(within);
    if (Array.isArray(cal.plotlines)) cal.plotlines = cal.plotlines.filter(within);
    next.calendar = cal;
  }
  if (extractedBeyond) {
    next.extractedFloor = cutoffFloor;
    if (next.world && typeof next.world === 'object') {
      next.world = { time: '', weather: '', location: '' };
    }
  }
  return next;
}

export function remapCarriedFactsPayload(rawCarriedFacts, {
  oldSourceChatId,
  getOldFloorFp,
  getOldFloorStoryTime = () => '',
  carriedFloorMap = new Map(),
  liveFpForNewFloor = () => null,
} = {}) {
  if (!rawCarriedFacts || typeof rawCarriedFacts !== 'object') return null;
  const isEvidenceValidInOldChat = item => {
    if (!item || typeof item !== 'object') return false;
    if (item.stale === true) return false;
    if (!Number.isInteger(item.floor)) return true;
    const oldFp = typeof getOldFloorFp === 'function' ? getOldFloorFp(item.floor) : null;
    if (!oldFp) return false;
    if (item.textHash && oldFp.textHash !== item.textHash) return false;
    if (typeof item.swipeKey === 'string' && item.swipeKey && !sameSwipeVariant(item.swipeKey, oldFp.swipeKey)) {
      return false;
    }
    return true;
  };
  const remapEvidenceOrMilestone = item => {
    if (!item || typeof item !== 'object') return item;
    const next = { ...item };
    if (Number.isInteger(next.floor)) {
      const oldFloor = next.floor;
      if (!next.storyTime && typeof getOldFloorStoryTime === 'function') {
        const resolvedTime = getOldFloorStoryTime(oldFloor);
        if (resolvedTime) next.storyTime = resolvedTime;
      }
      const validBeforeCarry = isEvidenceValidInOldChat(item);
      if (carriedFloorMap.has(oldFloor)) {
        const mappedFloor = carriedFloorMap.get(oldFloor);
        const liveFp = liveFpForNewFloor(mappedFloor);
        if (validBeforeCarry) {
          next.floor = mappedFloor;
          delete next.sourceChatId;
          delete next.sourceFloor;
          delete next.stale;
          if (liveFp) {
            next.textHash = liveFp.textHash;
            next.swipeKey = liveFp.swipeKey;
          }
        } else {
          next.stale = true;
          const wouldAccidentalMatch = Boolean(
            liveFp
            && next.textHash
            && liveFp.textHash === next.textHash
            && (!next.swipeKey || sameSwipeVariant(next.swipeKey, liveFp.swipeKey))
          );
          if (wouldAccidentalMatch) {
            next.sourceChatId = next.sourceChatId || oldSourceChatId;
            next.sourceFloor = Number.isInteger(next.sourceFloor) ? next.sourceFloor : oldFloor;
            next.floor = null;
          } else {
            next.floor = mappedFloor;
            delete next.sourceChatId;
            delete next.sourceFloor;
          }
        }
      } else {
        next.sourceChatId = next.sourceChatId || oldSourceChatId;
        next.sourceFloor = Number.isInteger(next.sourceFloor) ? next.sourceFloor : oldFloor;
        next.floor = null;
        if (!validBeforeCarry) next.stale = true;
      }
    }
    return next;
  };
  const f = clone(rawCarriedFacts);
  f.lastIntegratedFloor = -1;
  f.integrated = {};
  f.history = [];
  f.conflicts = [];
  f.doneStages = [];
  f.deepDoneStages = [];
  f.lastRunAt = null;
  f.lastActivityAt = null;
  if (f.reflection && typeof f.reflection === 'object') {
    if (f.reflection.asOf && typeof f.reflection.asOf === 'object') {
      const nextRefAsOf = {};
      for (const [k, fl] of Object.entries(f.reflection.asOf)) {
        if (Number.isInteger(fl) && carriedFloorMap.has(fl)) nextRefAsOf[k] = carriedFloorMap.get(fl);
      }
      if (Object.keys(nextRefAsOf).length) f.reflection.asOf = nextRefAsOf;
      else delete f.reflection.asOf;
    }
    if (f.reflection.evidence && typeof f.reflection.evidence === 'object') {
      const nextRefEv = {};
      for (const [k, ev] of Object.entries(f.reflection.evidence)) {
        if (!ev || typeof ev !== 'object') continue;
        const nextEv = { ...ev };
        if (Array.isArray(ev.sources)) {
          nextEv.sources = ev.sources.map(remapEvidenceOrMilestone).filter(Boolean);
        }
        if (Array.isArray(ev.segments)) {
          nextEv.segments = ev.segments.map(seg => {
            if (!seg || typeof seg !== 'object') return seg;
            const nextSeg = { ...seg };
            if (Array.isArray(seg.sources)) {
              nextSeg.sources = seg.sources.map(remapEvidenceOrMilestone).filter(Boolean);
              if (nextSeg.sources.length && nextSeg.sources.every(s => s.stale)) nextSeg.stale = true;
              else delete nextSeg.stale;
            }
            return nextSeg;
          });
        }
        if (!nextEv.userLocked) {
          if (Array.isArray(nextEv.segments) && nextEv.segments.length) {
            if (nextEv.segments.every(s => s?.stale)) nextEv.stale = true;
            else delete nextEv.stale;
          } else if (Array.isArray(nextEv.sources) && nextEv.sources.length) {
            if (nextEv.sources.every(s => s?.stale)) nextEv.stale = true;
            else delete nextEv.stale;
          }
        }
        nextRefEv[k] = nextEv;
      }
      if (Object.keys(nextRefEv).length) f.reflection.evidence = nextRefEv;
      else delete f.reflection.evidence;
    }
  }
  const remapFieldEvidenceEntry = (ev, locked = false) => {
    if (!ev || typeof ev !== 'object') return ev;
    const nextEv = remapEvidenceOrMilestone(ev);
    if (Array.isArray(ev.sources) && ev.sources.length) {
      nextEv.sources = ev.sources.map(remapEvidenceOrMilestone).filter(Boolean);
      if (!locked && nextEv.sources.every(s => s?.stale === true)) nextEv.stale = true;
      else delete nextEv.stale;
    }
    if (Array.isArray(ev.segments) && ev.segments.length) {
      nextEv.segments = ev.segments.map(seg => {
        if (!seg || typeof seg !== 'object') return seg;
        const nextSeg = remapEvidenceOrMilestone(seg);
        if (Array.isArray(seg.sources) && seg.sources.length) {
          nextSeg.sources = seg.sources.map(remapEvidenceOrMilestone).filter(Boolean);
          if (!locked && !nextSeg.userLocked && nextSeg.sources.every(s => s?.stale === true)) nextSeg.stale = true;
          else delete nextSeg.stale;
        }
        if (locked || nextSeg.userLocked) delete nextSeg.stale;
        return nextSeg;
      });
      const allSegsStale = !locked && nextEv.segments.every(s => s?.stale === true && !s?.userLocked);
      const latestValidSeg = [...nextEv.segments].reverse().find(s => !(s?.stale === true && !s?.userLocked));
      if (latestValidSeg?.quote) nextEv.quote = latestValidSeg.quote;
      else if (allSegsStale) delete nextEv.quote;
      if (allSegsStale) nextEv.stale = true;
      else delete nextEv.stale;
    }
    return nextEv;
  };
  const remapMilestone = ms => {
    const nextMs = remapFieldEvidenceEntry(ms, false);
    if (nextMs && typeof nextMs === 'object') {
      if (nextMs.fromEvidence && typeof nextMs.fromEvidence === 'object') {
        nextMs.fromEvidence = remapFieldEvidenceEntry(nextMs.fromEvidence, nextMs.fromUserLocked === true);
      }
      const effBody = effectiveMilestoneText(nextMs);
      if (effBody) nextMs.text = effBody;
    }
    return nextMs;
  };
  f.cards = (f.cards || []).map(card => {
    const nextFloors = (card.floors || [])
      .filter(fl => carriedFloorMap.has(fl))
      .map(fl => carriedFloorMap.get(fl));
    const nextCausal = (card.causalFloors || [])
      .filter(fl => carriedFloorMap.has(fl))
      .map(fl => carriedFloorMap.get(fl));
    const nextAsOf = {};
    for (const [k, fl] of Object.entries(card.asOf || {})) {
      if (carriedFloorMap.has(fl)) nextAsOf[k] = carriedFloorMap.get(fl);
    }
    const userFieldSet = new Set(Array.isArray(card.userFields) ? card.userFields : []);
    const nextFieldEvidence = card.fieldEvidence && typeof card.fieldEvidence === 'object'
      ? Object.fromEntries(Object.entries(card.fieldEvidence).map(([k, ev]) => [k, remapFieldEvidenceEntry(ev, userFieldSet.has(k))]))
      : undefined;
    const nextMilestones = Array.isArray(card.milestones)
      ? card.milestones.map(remapMilestone)
      : undefined;
    const nextMilestoneArchive = Array.isArray(card.milestoneArchive)
      ? card.milestoneArchive.map(remapMilestone)
      : undefined;
    return {
      ...card,
      carriedOver: true,
      floors: nextFloors,
      asOf: nextAsOf,
      causalFloors: nextCausal,
      ...(nextFieldEvidence ? { fieldEvidence: nextFieldEvidence } : {}),
      ...(nextMilestones ? { milestones: nextMilestones } : {}),
      ...(nextMilestoneArchive ? { milestoneArchive: nextMilestoneArchive } : {}),
      timeline: (card.timeline || []).map(t => {
        const rawFloors = Array.isArray(t.floors) ? t.floors.filter(Number.isInteger) : [];
        const mappedFloors = [];
        const unmappedFloors = [];
        for (const fl of rawFloors) {
          if (carriedFloorMap.has(fl)) mappedFloors.push(carriedFloorMap.get(fl));
          else unmappedFloors.push(fl);
        }
        const hasLocalFloor = Number.isInteger(t.floor) && carriedFloorMap.has(t.floor);
        const mappedFloor = hasLocalFloor ? carriedFloorMap.get(t.floor) : null;
        const nextT = {
          ...t,
          floor: mappedFloor,
          past: true,
        };
        if (mappedFloors.length) {
          nextT.floors = [...new Set(mappedFloors)].sort((a, b) => a - b);
        } else {
          delete nextT.floors;
        }
        const prevSourceFloors = Array.isArray(t.sourceFloors) ? t.sourceFloors.filter(Number.isInteger) : [];
        const unmappedFloor = Number.isInteger(t.floor) && !hasLocalFloor ? t.floor : null;
        const mergedSourceFloors = [...new Set([...prevSourceFloors, ...unmappedFloors, ...(unmappedFloor != null ? [unmappedFloor] : [])])].sort((a, b) => a - b);
        if (mergedSourceFloors.length || t.sourceChatId) {
          nextT.sourceChatId = t.sourceChatId || oldSourceChatId;
          if (Number.isInteger(t.sourceFloor)) nextT.sourceFloor = t.sourceFloor;
          else if (unmappedFloor != null) nextT.sourceFloor = unmappedFloor;
          if (mergedSourceFloors.length) nextT.sourceFloors = mergedSourceFloors;
        }
        if (t.fromEvidence && typeof t.fromEvidence === 'object') {
          nextT.fromEvidence = remapFieldEvidenceEntry(t.fromEvidence, t.fromUserLocked === true);
        }
        if (t.toEvidence && typeof t.toEvidence === 'object') {
          nextT.toEvidence = remapFieldEvidenceEntry(t.toEvidence, t.toUserLocked === true);
        }
        return nextT;
      }),
    };
  });
  return f;
}

export function applyCrossStageFactsTransform(factsPayload, { sourceChatId = '' } = {}) {
  if (!factsPayload || typeof factsPayload !== 'object') return factsPayload;
  const out = clone(factsPayload);
  out.cards = (out.cards || []).map(card => {
    if (!card || card.kind !== 'person') return card;
    const userFieldSet = new Set(Array.isArray(card.userFields) ? card.userFields : []);
    if (userFieldSet.has('处境')) return card;
    const oldSituation = String(card.fields?.['处境'] || '').trim();
    if (!oldSituation) return card;
    const nextCard = { ...card, fields: { ...(card.fields || {}) } };
    const oldEv = card.fieldEvidence?.['处境'];
    const oldConf = card.fieldConfidence?.['处境'];
    if (!oldEv?.stale) {
      const timeline = Array.isArray(card.timeline) ? [...card.timeline] : [];
      const alreadyArchived = timeline.some(t => t && t.field === '处境' && String(t.from || '').trim() === oldSituation && t.past === true);
      if (!alreadyArchived) {
        timeline.push({
          field: '处境',
          from: oldSituation,
          to: '',
          floor: null,
          past: true,
          ...(sourceChatId ? { sourceChatId } : {}),
          ...(Number.isInteger(oldEv?.sourceFloor) ? { sourceFloor: oldEv.sourceFloor } : {}),
          ...(oldEv && typeof oldEv === 'object' ? { fromEvidence: clone(oldEv) } : {}),
          ...(oldConf ? { fromConfidence: oldConf } : {}),
        });
      }
      nextCard.timeline = timeline;
    }
    delete nextCard.fields['处境'];
    if (nextCard.fieldEvidence && typeof nextCard.fieldEvidence === 'object') {
      nextCard.fieldEvidence = { ...nextCard.fieldEvidence };
      delete nextCard.fieldEvidence['处境'];
    }
    if (nextCard.fieldConfidence && typeof nextCard.fieldConfidence === 'object') {
      nextCard.fieldConfidence = { ...nextCard.fieldConfidence };
      delete nextCard.fieldConfidence['处境'];
    }
    return nextCard;
  });
  return out;
}

export function applyCharacterRenameAlignment(factsPayload, { fromName, toName } = {}) {
  if (!factsPayload || typeof factsPayload !== 'object') return { facts: factsPayload, renamed: false };
  const cleanFrom = String(fromName || '').trim();
  const cleanTo = String(toName || '').trim();
  const normFrom = normalizeName(cleanFrom);
  const normTo = normalizeName(cleanTo);
  if (!normFrom || !normTo || normFrom === normTo) return { facts: factsPayload, renamed: false };
  const out = clone(factsPayload);
  const cards = Array.isArray(out.cards) ? out.cards : [];
  const activePeople = cards.filter(c => c && c.kind === 'person' && c.status !== 'retired');
  if (activePeople.some(c => normalizeName(c.name) === normTo)) return { facts: out, renamed: false };
  const targetPerson = activePeople.find(c => normalizeName(c.name) === normFrom);
  if (!targetPerson) return { facts: out, renamed: false };
  const prevName = targetPerson.name;
  targetPerson.name = cleanTo;
  const aliases = Array.isArray(targetPerson.aliases) ? [...targetPerson.aliases] : [];
  if (!aliases.some(a => normalizeName(a) === normalizeName(prevName))) aliases.unshift(prevName);
  targetPerson.aliases = aliases.filter(a => normalizeName(a) && normalizeName(a) !== normTo);
  for (const card of cards) {
    if (!card || card.kind !== 'relationship') continue;
    if (typeof card.fields?.['双方'] === 'string' && card.fields['双方'].trim()) {
      const parts = card.fields['双方'].split(/(\s*(?:与|和|、|&|\/)\s*)/);
      let changed = false;
      const nextParts = parts.map(part => {
        if (normalizeName(part) === normFrom) { changed = true; return cleanTo; }
        return part;
      });
      if (changed) card.fields['双方'] = nextParts.join('');
    }
    if (typeof card.name === 'string' && card.name.includes(prevName)) {
      const relAliases = Array.isArray(card.aliases) ? [...card.aliases] : [];
      if (!relAliases.some(a => normalizeName(a) === normalizeName(card.name))) relAliases.push(card.name);
      card.name = card.name.split(prevName).join(cleanTo);
      card.aliases = relAliases.filter(a => normalizeName(a) && normalizeName(a) !== normalizeName(card.name));
    }
  }
  return { facts: out, renamed: true, fromName: prevName, toName: cleanTo };
}

export function applyCrossStageJournalTransform(journalPayload) {
  if (!journalPayload || typeof journalPayload !== 'object') return null;
  const out = clone(journalPayload);
  out.world = { time: '', weather: '', location: '' };
  out.extractedFloor = -1;
  delete out.extractedFloorAnchor;
  if (Array.isArray(out.places)) {
    out.places = out.places.map(p => (p && typeof p === 'object' ? { ...p, isCurrent: false } : p));
  }
  return out;
}

export function mergeCarriedSummariesList(existingList = [], carriedList = []) {
  const existing = Array.isArray(existingList) ? existingList : [];
  const carried = Array.isArray(carriedList) ? carriedList : [];
  if (!carried.length) return [...existing];
  const existingHashes = new Set(existing.map(item => item?.hash).filter(Boolean));
  const added = [];
  const seen = new Set();
  for (const item of carried) {
    if (!item || !item.hash || existingHashes.has(item.hash) || seen.has(item.hash)) continue;
    seen.add(item.hash);
    added.push(clone(item));
  }
  return [...added, ...existing];
}

export function mergeCarriedFactsIntoState(existingFacts, carriedFacts) {
  const base = clone(existingFacts || {});
  if (!Array.isArray(base.cards)) base.cards = [];
  if (!carriedFacts || typeof carriedFacts !== 'object') return base;
  const usedIds = new Set(base.cards.map(c => c?.id).filter(Boolean));
  const findExistingCard = incoming => {
    const nName = normalizeName(incoming?.name);
    if (!nName) return null;
    return base.cards.find(c => {
      if (!c || c.kind !== incoming.kind) return false;
      if (normalizeName(c.name) === nName) return true;
      if (['person', 'place', 'item'].includes(c.kind) && Array.isArray(c.aliases)) {
        return c.aliases.some(a => normalizeName(a) === nName);
      }
      return false;
    }) || null;
  };
  for (const incoming of carriedFacts.cards || []) {
    if (!incoming || typeof incoming !== 'object') continue;
    const match = findExistingCard(incoming);
    if (match) {
      const lockedSet = new Set(Array.isArray(match.userFields) ? match.userFields : []);
      if (!match.fields || typeof match.fields !== 'object') match.fields = {};
      for (const [k, v] of Object.entries(incoming.fields || {})) {
        if (lockedSet.has(k)) continue;
        if (String(match.fields[k] || '').trim()) continue;
        if (!String(v || '').trim()) continue;
        match.fields[k] = v;
        if (incoming.fieldEvidence?.[k]) {
          if (!match.fieldEvidence || typeof match.fieldEvidence !== 'object') match.fieldEvidence = {};
          match.fieldEvidence[k] = clone(incoming.fieldEvidence[k]);
        }
        if (incoming.fieldConfidence?.[k]) {
          if (!match.fieldConfidence || typeof match.fieldConfidence !== 'object') match.fieldConfidence = {};
          match.fieldConfidence[k] = incoming.fieldConfidence[k];
        }
      }
      if (Array.isArray(incoming.aliases) && incoming.aliases.length) {
        const curAliases = Array.isArray(match.aliases) ? [...match.aliases] : [];
        for (const a of incoming.aliases) {
          const na = normalizeName(a);
          if (!na || na === normalizeName(match.name) || curAliases.some(x => normalizeName(x) === na)) continue;
          curAliases.push(a);
        }
        match.aliases = curAliases;
      }
      if (Array.isArray(incoming.timeline) && incoming.timeline.length) {
        const curTl = Array.isArray(match.timeline) ? [...match.timeline] : [];
        const tlKey = t => `${t?.field || ''}|${t?.from || ''}|${t?.to || ''}|${t?.sourceChatId || ''}|${t?.sourceFloor ?? ''}`;
        const seenTl = new Set(curTl.map(tlKey));
        const prepended = [];
        for (const t of incoming.timeline) {
          const key = tlKey(t);
          if (seenTl.has(key)) continue;
          seenTl.add(key);
          prepended.push({ ...clone(t), past: true });
        }
        match.timeline = [...prepended, ...curTl];
      }
      for (const listKey of ['milestones', 'milestoneArchive']) {
        if (!Array.isArray(incoming[listKey]) || !incoming[listKey].length) continue;
        const curList = Array.isArray(match[listKey]) ? [...match[listKey]] : [];
        const msKey = m => `${m?.field || ''}|${m?.text || ''}|${m?.sourceChatId || ''}|${m?.sourceFloor ?? ''}`;
        const seenMs = new Set(curList.map(msKey));
        for (const m of incoming[listKey]) {
          const key = msKey(m);
          if (seenMs.has(key)) continue;
          seenMs.add(key);
          curList.push(clone(m));
        }
        match[listKey] = curList;
      }
    } else {
      const copy = clone(incoming);
      copy.carriedOver = true;
      if (!copy.id || usedIds.has(copy.id)) {
        copy.id = `carry-${getHash(`${copy.kind}|${copy.name}|${usedIds.size}`)}`;
      }
      usedIds.add(copy.id);
      base.cards.push(copy);
    }
  }
  if (carriedFacts.reflection && typeof carriedFacts.reflection === 'object') {
    if (!base.reflection || typeof base.reflection !== 'object') base.reflection = {};
    for (const k of ['mainline', 'arcs', 'tensions', 'threads']) {
      if (!String(base.reflection[k] || '').trim() && String(carriedFacts.reflection[k] || '').trim()) {
        base.reflection[k] = carriedFacts.reflection[k];
        if (carriedFacts.reflection.evidence?.[k]) {
          if (!base.reflection.evidence || typeof base.reflection.evidence !== 'object') base.reflection.evidence = {};
          base.reflection.evidence[k] = clone(carriedFacts.reflection.evidence[k]);
        }
      }
    }
  }
  return base;
}

export function mergeCarriedJournalIntoMeta(existingJournal, carriedJournal) {
  if (!carriedJournal || typeof carriedJournal !== 'object') return existingJournal;
  if (!existingJournal || typeof existingJournal !== 'object') return clone(carriedJournal);
  const merged = clone(existingJournal);
  const mergeEntries = (cur = [], inc = [], isPlace = false) => {
    const list = Array.isArray(cur) ? [...cur] : [];
    const keyOf = e => normalizeName(e?.name || e?.title || e?.label || '');
    const seen = new Set(list.map(keyOf).filter(Boolean));
    for (const item of Array.isArray(inc) ? inc : []) {
      if (!item || typeof item !== 'object') continue;
      const k = keyOf(item);
      if (k && seen.has(k)) continue;
      if (k) seen.add(k);
      list.push(isPlace ? { ...clone(item), isCurrent: false } : clone(item));
    }
    return list;
  };
  merged.items = mergeEntries(merged.items, carriedJournal.items, false);
  merged.quests = mergeEntries(merged.quests, carriedJournal.quests, false);
  merged.places = mergeEntries(merged.places, carriedJournal.places, true);
  if (carriedJournal.calendar?.configured) {
    if (!merged.calendar?.configured) {
      merged.calendar = clone(carriedJournal.calendar);
    } else {
      const mergeCalList = (cur = [], inc = [], idFn) => {
        const list = Array.isArray(cur) ? [...cur] : [];
        const seen = new Set(list.map(idFn).filter(Boolean));
        for (const item of Array.isArray(inc) ? inc : []) {
          if (!item || typeof item !== 'object') continue;
          const k = idFn(item);
          if (k && seen.has(k)) continue;
          if (k) seen.add(k);
          list.push(clone(item));
        }
        return list;
      };
      merged.calendar = {
        ...merged.calendar,
        schedules: mergeCalList(merged.calendar.schedules, carriedJournal.calendar.schedules, s => s?.id || `${s?.dateKey || ''}|${normalizeName(s?.title || '')}`),
        invites: mergeCalList(merged.calendar.invites, carriedJournal.calendar.invites, iv => iv?.id || `${iv?.dateKey || ''}|${normalizeName(iv?.title || '')}`),
        plotlines: mergeCalList(merged.calendar.plotlines, carriedJournal.calendar.plotlines, pl => pl?.id || normalizeName(pl?.title || '')),
      };
    }
  }
  if (carriedJournal.notes && typeof carriedJournal.notes === 'object') {
    const curNotes = merged.notes && typeof merged.notes === 'object' ? { ...merged.notes } : {};
    const sigOf = v => normalizeName(`${v?.title || ''}|${v?.text || v?.memo || v?.situation || (typeof v === 'string' ? v : '')}`);
    const seenSigs = new Set(Object.values(curNotes).map(sigOf).filter(Boolean));
    for (const [k, v] of Object.entries(carriedJournal.notes)) {
      if (v == null || Object.prototype.hasOwnProperty.call(curNotes, k)) continue;
      const sig = sigOf(v);
      if (sig && seenSigs.has(sig)) continue;
      if (sig) seenSigs.add(sig);
      curNotes[k] = clone(v);
    }
    merged.notes = curNotes;
  }
  if (carriedJournal.itemPhotos && typeof carriedJournal.itemPhotos === 'object') {
    merged.itemPhotos = { ...clone(carriedJournal.itemPhotos), ...(merged.itemPhotos && typeof merged.itemPhotos === 'object' ? merged.itemPhotos : {}) };
  }
  merged.updatedAt = Date.now();
  return merged;
}

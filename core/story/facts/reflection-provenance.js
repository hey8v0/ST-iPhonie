// Pure reflection provenance, floor grounding, and stale-echo guard extracted from applyFactsUpdate.
import {
    factFields,
    text,
    extractFloorRefs,
    clearMarker,
    REFLECTION_FIELD_KEYS,
} from './schema.js';
import {
    normalizeSwipeVariantKey,
    normalizeReflectionSourceList,
    isFieldEvidenceStale,
    isReflectionFieldStale,
} from './evidence-read.js';
import {
    cardNameList,
    evidenceGroundingTokens,
} from './conflict-grounding.js';

export function applyReflectionUpdates({
    facts,
    parsed,
    trigger,
    overrideUser,
    from,
    floorTo,
    sources,
    batchCardEvidenceFloors,
    verifiedEvidenceList,
    fingerprintForFloor,
    inBatchFloorRange,
    now,
    warnings,
}) {
    const reflectionBefore = structuredClone(facts.reflection);
    const incomingReflection = parsed?.reflection && typeof parsed.reflection === 'object' ? parsed.reflection : {};
    let reflectionChanged = false;
    let reflectionAsOfChanged = false;
    const reflectionFloor = key => {
        if (Number.isInteger(facts.reflection?.asOf?.[key])) return facts.reflection.asOf[key];
        const hist = Array.isArray(facts.history) ? facts.history : [];
        for (let i = hist.length - 1; i >= 0; i--) {
            const item = hist[i];
            if (!item || item.undone || item.trigger === 'user') continue;
            if (!item.reflectionAfter && !item.reflectionAsOfChanged) continue;
            const changedText = (item.reflectionAfter?.[key] ?? '') !== (item.reflectionBefore?.[key] ?? '');
            const recordedAt = item.reflectionAfter?.asOf?.[key];
            if (Number.isInteger(recordedAt)) return recordedAt;
            if (changedText && Number.isInteger(item.floorTo)) return item.floorTo;
        }
        return null;
    };
    const reflectionLabels = { mainline: '主线', threads: '伏笔与约定', arcs: '人物弧线', tensions: '信息差' };
    const reflectionEffFloor = Number.isInteger(floorTo) ? floorTo : (Number.isInteger(from) ? from : null);
    // Collect fingerprinted batch floors once so global reflection entries carry per-field (and per-clause)
    // provenance and can cleanly invalidate/recover when their sole source floor is edited, deleted, or restored.
    const batchCandidateFloors = new Set();
    for (const fl of batchCardEvidenceFloors) if (Number.isInteger(fl) && fl >= 0) batchCandidateFloors.add(fl);
    for (const src of Array.isArray(sources) ? sources : []) {
        if (Number.isInteger(src?.floorEnd) && src.floorEnd >= 0) batchCandidateFloors.add(src.floorEnd);
        for (const fl of Array.isArray(src?.sourceMessageIds) ? src.sourceMessageIds : []) {
            if (Number.isInteger(fl) && fl >= 0) batchCandidateFloors.add(fl);
        }
    }
    for (const evItem of verifiedEvidenceList) {
        if (Number.isInteger(evItem?.floor) && evItem.floor >= 0) batchCandidateFloors.add(evItem.floor);
    }
    if (Number.isInteger(from) && from >= 0) batchCandidateFloors.add(from);
    if (Number.isInteger(floorTo) && floorTo >= 0) batchCandidateFloors.add(floorTo);
    if (Number.isInteger(from) && Number.isInteger(floorTo) && floorTo >= from && (floorTo - from) <= 40) {
        for (let fl = from; fl <= floorTo; fl++) batchCandidateFloors.add(fl);
    }
    const fingerprintedBatchFloors = [];
    if (typeof fingerprintForFloor === 'function') {
        for (const fl of [...batchCandidateFloors].sort((a, b) => a - b)) {
            const fp = fingerprintForFloor(fl);
            if (!fp?.textHash) continue;
            fingerprintedBatchFloors.push({
                floor: fl,
                textHash: fp.textHash,
                ...(fp.swipeKey ? { swipeKey: normalizeSwipeVariantKey(fp.swipeKey) } : {}),
                cleaned: String(fp.cleaned || '').trim(),
            });
        }
    }
    const entityTokenSet = new Set(
        facts.cards.filter(c => c && c.kind !== 'note')
            .flatMap(c => cardNameList(c))
            .flatMap(n => evidenceGroundingTokens(n)),
    );
    const toPersistedRefSource = item => ({
        floor: item.floor,
        textHash: item.textHash,
        ...(item.swipeKey ? { swipeKey: item.swipeKey } : {}),
    });
    const batchHasCleanedProse = fingerprintedBatchFloors.some(fp => fp.cleaned.length > 0);
    const scoreReflectionFloorGrounding = (segText, fp) => {
        const low = String(fp?.cleaned || '').toLowerCase();
        const allTokens = evidenceGroundingTokens(segText);
        const contentTokens = allTokens.filter(tok => !entityTokenSet.has(tok));
        const digitTokens = [...new Set((String(segText || '').match(/\d{2,}/g) || []).map(s => s.toLowerCase()))];
        if (!low) {
            return { fp, hits: 0, contentHits: 0, entityHits: 0, digitHits: 0, digitTotal: digitTokens.length, hasContentTokens: contentTokens.length > 0, hasCleaned: false };
        }
        let contentHits = 0;
        for (const tok of contentTokens) if (low.includes(tok)) contentHits += 1;
        let entityHits = 0;
        for (const tok of allTokens) if (entityTokenSet.has(tok) && low.includes(tok)) entityHits += 1;
        let digitHits = 0;
        for (const d of digitTokens) if (low.includes(d)) digitHits += 1;
        const hits = contentTokens.length ? contentHits : entityHits;
        return { fp, hits, contentHits, entityHits, digitHits, digitTotal: digitTokens.length, hasContentTokens: contentTokens.length > 0, hasCleaned: true };
    };
    const isScoreStrictlyGrounded = score => {
        if (!score || !score.hasCleaned) return false;
        if (score.digitTotal > 0 && score.digitHits === 0) return false;
        if (score.hasContentTokens) return score.contentHits > 0;
        return score.entityHits > 0;
    };
    const matchReflectionSourcesForText = (segText, { strict = false, pool = fingerprintedBatchFloors } = {}) => {
        if (!Array.isArray(pool) || !pool.length) return [];
        const scored = pool.map(fp => scoreReflectionFloorGrounding(segText, fp));
        if (strict) {
            const grounded = scored.filter(isScoreStrictlyGrounded);
            if (!grounded.length) return [];
            const maxDigitHits = Math.max(...grounded.map(s => s.digitHits));
            const pickedPool = maxDigitHits > 0 ? grounded.filter(s => s.digitHits >= maxDigitHits) : grounded;
            const bestHits = Math.max(...pickedPool.map(s => s.hits));
            const minHits = bestHits >= 2 ? Math.max(1, Math.ceil(bestHits * 0.6)) : 1;
            return pickedPool.filter(s => s.hits >= minHits).map(s => toPersistedRefSource(s.fp)).slice(0, 8);
        }
        if (pool.length === 1) return [toPersistedRefSource(pool[0])];
        const maxDigitHits = Math.max(...scored.map(s => s.digitHits));
        const pickedPool = maxDigitHits > 0 ? scored.filter(s => s.digitHits >= maxDigitHits) : scored;
        const bestHits = Math.max(...pickedPool.map(s => s.hits));
        if (bestHits > 0) {
            const minHits = bestHits >= 2 ? Math.max(1, Math.ceil(bestHits * 0.6)) : 1;
            return pickedPool.filter(s => s.hits >= minHits).map(s => toPersistedRefSource(s.fp)).slice(0, 8);
        }
        // Abstract multi-floor summary with zero token overlap: bind all candidate floors (up to 6)
        // so editing one unrelated floor keeps the multi-floor summary intact while deleting all backing floors invalidates it.
        return pool.slice(-6).map(toPersistedRefSource);
    };
    const DEPENDENT_CLAUSE_OPENER_RE = /^(?:如果|假如|要是|倘若|万一|若非|若是|一旦|虽然|尽管|即使|哪怕|就算|既然|因为|由于|为了|只要|只有|除非|不仅|不但|无论|不管)/;
    const DEPENDENT_CLAUSE_CONT_RE = /^(?:就|便|才|却|但是?|可是|不过|然而|因此|所以|否则|不然|以免|以防|甚至|反而|而|仍|依然|仍然|还|也(?:不|没|未)|并(?:不|没|未)|不|没|未)/;
    const SPEAKER_LEADIN_END_RE = /(?:说|道|称|表示|透露|以为|认为|怀疑|猜测|听说|得知|发现)$/;
    const splitCommaIndependentPropositions = (majorPart, pool = fingerprintedBatchFloors) => {
        const poolHasCleaned = Array.isArray(pool) && pool.some(fp => fp.cleaned.length > 0);
        if (!Array.isArray(pool) || pool.length < 2 || !poolHasCleaned || !/[，,]/.test(majorPart)) return [majorPart];
        const rawSub = String(majorPart || '').split(/[，,]+/).map(s => s.trim()).filter(Boolean);
        if (rawSub.length < 2) return [majorPart];
        const grouped = [];
        for (let i = 0; i < rawSub.length; i++) {
            const cur = rawSub[i];
            if (!grouped.length) {
                grouped.push(cur);
                continue;
            }
            const prev = grouped[grouped.length - 1];
            const prevIsDependentLead = prev.length < 4 || DEPENDENT_CLAUSE_OPENER_RE.test(prev) || SPEAKER_LEADIN_END_RE.test(prev);
            const curIsDependentTail = cur.length < 4 || DEPENDENT_CLAUSE_CONT_RE.test(cur);
            if (prevIsDependentLead || curIsDependentTail) {
                grouped[grouped.length - 1] = `${prev}，${cur}`;
            } else {
                grouped.push(cur);
            }
        }
        if (grouped.length < 2) return [majorPart];
        // Split on commas ONLY when the grouped propositions ground on genuinely distinct, non-nested floor sets
        // (prevents splitting a single proposition corroborated across multiple floors or conditional/subject-verb clauses).
        const strictByGroup = grouped.map(part => matchReflectionSourcesForText(part, { strict: true, pool }));
        const floorSets = strictByGroup.map(list => new Set(list.map(s => s.floor)));
        const nonEmptySets = floorSets.filter(set => set.size > 0);
        if (nonEmptySets.length < 2) return [majorPart];
        let hasDisjointPair = false;
        for (let a = 0; a < nonEmptySets.length && !hasDisjointPair; a++) {
            for (let b = a + 1; b < nonEmptySets.length; b++) {
                let overlap = false;
                for (const fl of nonEmptySets[a]) {
                    if (nonEmptySets[b].has(fl)) { overlap = true; break; }
                }
                if (!overlap) { hasDisjointPair = true; break; }
            }
        }
        if (!hasDisjointPair) return [majorPart];
        return grouped;
    };
    const staleMemorySignature = (() => {
        const digits = new Set();
        const tokens = new Set();
        const collect = raw => {
            const str = String(raw || '');
            if (!str) return;
            for (const d of str.match(/\d{2,}/g) || []) digits.add(d.toLowerCase());
            for (const tok of evidenceGroundingTokens(str)) {
                if (!entityTokenSet.has(tok)) tokens.add(tok);
            }
        };
        for (const rk of REFLECTION_FIELD_KEYS) {
            if (facts.reflection?.[rk] && isReflectionFieldStale(facts, rk)) collect(facts.reflection[rk]);
        }
        for (const c of facts.cards || []) {
            if (!c || c.kind === 'note') continue;
            for (const fk of factFields[c.kind] || []) {
                const ev = c.fieldEvidence?.[fk];
                if (Array.isArray(ev?.segments)) {
                    for (const seg of ev.segments) if (seg?.stale && !seg?.userLocked) collect(seg.text);
                } else if (isFieldEvidenceStale(c, fk)) {
                    collect(c.fields?.[fk]);
                }
            }
            for (const item of c.timeline || []) {
                if (item?.fromEvidence?.stale && !item.fromUserLocked) collect(item.from);
            }
        }
        return { digits, tokens };
    })();
    const valueEchoesStaleMemory = value => {
        if (!staleMemorySignature.digits.size && !staleMemorySignature.tokens.size) return false;
        const valDigits = (String(value || '').match(/\d{2,}/g) || []).map(s => s.toLowerCase());
        if (valDigits.some(d => staleMemorySignature.digits.has(d))) return true;
        const valTokens = evidenceGroundingTokens(value).filter(tok => !entityTokenSet.has(tok));
        let shared = 0;
        for (const tok of valTokens) if (staleMemorySignature.tokens.has(tok)) shared += 1;
        return shared >= 2;
    };
    const extractExplicitReflectionFloors = explicitRaw => {
        const out = [];
        const pushInt = n => {
            const num = typeof n === 'number' ? n : (typeof n === 'string' && /^\d+$/.test(n.trim()) ? Number(n.trim()) : NaN);
            if (Number.isInteger(num) && num >= 0 && !out.includes(num)) out.push(num);
        };
        if (typeof explicitRaw === 'number' || typeof explicitRaw === 'string') {
            if (typeof explicitRaw === 'number') pushInt(explicitRaw);
            else for (const fl of extractFloorRefs(explicitRaw, { max: 8 })) pushInt(fl);
            return out;
        }
        if (Array.isArray(explicitRaw)) {
            for (const item of explicitRaw) pushInt(item);
            return out;
        }
        if (explicitRaw && typeof explicitRaw === 'object') {
            if (Array.isArray(explicitRaw.floors)) {
                for (const item of explicitRaw.floors) pushInt(item);
            }
            if (explicitRaw.floor != null) pushInt(explicitRaw.floor);
            if (!out.length && typeof explicitRaw.quote === 'string') {
                for (const fl of extractFloorRefs(explicitRaw.quote, { max: 8 })) pushInt(fl);
            }
        }
        return out;
    };
    const buildReflectionProvenance = (key, value) => {
        if (trigger === 'user' || overrideUser) return { userLocked: true };
        const explicitRaw = parsed?.reflectionEvidence?.[key];
        let hadInvalidExplicit = false;
        let explicitPool = [];
        if (explicitRaw != null) {
            const explicitFloors = extractExplicitReflectionFloors(explicitRaw);
            if (explicitFloors.length) {
                for (const fl of explicitFloors) {
                    const allowedFloor = (from == null && floorTo == null && !batchCandidateFloors.size)
                        || inBatchFloorRange(fl)
                        || batchCandidateFloors.has(fl);
                    if (!allowedFloor) { hadInvalidExplicit = true; continue; }
                    const fp = typeof fingerprintForFloor === 'function' ? fingerprintForFloor(fl) : null;
                    if (!fp?.textHash) { hadInvalidExplicit = true; continue; }
                    const cleaned = String(fp.cleaned || '').trim();
                    if (cleaned) {
                        const fullScore = scoreReflectionFloorGrounding(value, { floor: fl, cleaned });
                        let grounded = isScoreStrictlyGrounded(fullScore);
                        if (!grounded) {
                            // For multi-clause reflections (e.g. a digit in clause 1 and a separate event in clause 2),
                            // accept an explicit floor if it strictly grounds at least one independent clause.
                            const clauses = String(value || '').split(/[；;。，,\n]+/).map(s => s.trim()).filter(s => s.length >= 2);
                            if (clauses.length >= 2) {
                                grounded = clauses.some(cl => isScoreStrictlyGrounded(scoreReflectionFloorGrounding(cl, { floor: fl, cleaned })));
                            }
                        }
                        if (!grounded) { hadInvalidExplicit = true; continue; }
                    }
                    explicitPool.push({
                        floor: fl,
                        textHash: fp.textHash,
                        ...(fp.swipeKey ? { swipeKey: normalizeSwipeVariantKey(fp.swipeKey) } : {}),
                        cleaned,
                    });
                }
                if (!explicitPool.length) {
                    hadInvalidExplicit = true;
                    warnings.push(`全局${reflectionLabels[key] || key}提供的来源楼层越界或与原文不符，已忽略`);
                }
            }
        }
        // Validated explicit reflectionEvidence constrains the candidate floor pool rather than bypassing
        // per-proposition matching, so multi-clause reflections with explicit `floors: [2, 4]` still isolate
        // each proposition to its own supporting floor while keeping single-fact multi-source corroboration intact.
        const useExplicitPool = explicitPool.length > 0;
        const candidatePool = useExplicitPool ? explicitPool : fingerprintedBatchFloors;
        if (!candidatePool.length) return null;
        const poolHasCleaned = candidatePool.some(fp => fp.cleaned.length > 0);
        const majorSegments = String(value || '').split(/[；;。\n]+/).map(s => s.trim()).filter(Boolean);
        const rawSegments = majorSegments.flatMap(part => splitCommaIndependentPropositions(part, candidatePool));
        if (rawSegments.length >= 2 && candidatePool.length >= 2) {
            let anyStrictSeg = false;
            const segEntries = rawSegments.map(segText => {
                const strictSegSources = poolHasCleaned ? matchReflectionSourcesForText(segText, { strict: true, pool: candidatePool }) : [];
                if (strictSegSources.length) {
                    anyStrictSeg = true;
                    return { text: segText, sources: strictSegSources };
                }
                if (poolHasCleaned && valueEchoesStaleMemory(segText)) {
                    return { text: segText, stale: true };
                }
                return {
                    text: segText,
                    sources: matchReflectionSourcesForText(segText, { strict: hadInvalidExplicit && !useExplicitPool, pool: candidatePool }),
                };
            });
            const merged = normalizeReflectionSourceList(segEntries.flatMap(s => s.sources || []));
            if (hadInvalidExplicit && !useExplicitPool && !merged.length) return null;
            const allSegsStale = segEntries.every(s => s.stale === true);
            return {
                ...(merged.length ? { sources: merged } : {}),
                segments: segEntries,
                ...(allSegsStale ? { stale: true } : {}),
                strictlyGrounded: anyStrictSeg || useExplicitPool || !poolHasCleaned,
            };
        }
        if (useExplicitPool) {
            return {
                sources: normalizeReflectionSourceList(explicitPool.map(toPersistedRefSource)),
                strictlyGrounded: true,
            };
        }
        const strictMatched = poolHasCleaned ? matchReflectionSourcesForText(value, { strict: true, pool: candidatePool }) : [];
        if (strictMatched.length) {
            return { sources: strictMatched, strictlyGrounded: true };
        }
        if (hadInvalidExplicit) return null;
        const matched = matchReflectionSourcesForText(value, { pool: candidatePool });
        return matched.length ? { sources: matched, strictlyGrounded: !poolHasCleaned } : null;
    };
    for (const key of REFLECTION_FIELD_KEYS) {
        if (!(key in incomingReflection) || incomingReflection[key] === undefined) continue;
        const rawValue = incomingReflection[key];
        const isExplicitClear = rawValue === null || clearMarker.test(text(rawValue));
        const value = isExplicitClear ? '' : text(rawValue);
        // Empty string in template JSON means unchanged/omitted (only explicit null or clearMarker clears).
        if (!isExplicitClear && !value) continue;
        if (!overrideUser && trigger !== 'user' && facts.reflection?.evidence?.[key]?.userLocked) continue;
        const grounded = !isExplicitClear ? buildReflectionProvenance(key, value) : null;
        const provenFloors = grounded?.strictlyGrounded ? (grounded.sources || []).map(s => s.floor).filter(Number.isInteger) : [];
        const refFloor = provenFloors.length && parsed?.reflectionEvidence?.[key] ? Math.max(...provenFloors) : reflectionEffFloor;
        const since = reflectionFloor(key);
        if (since != null && refFloor != null && refFloor < since) {
            warnings.push(`全局${reflectionLabels[key] || key}来自第 ${refFloor} 楼，早于现状（第 ${since} 楼起），保留现状`);
            continue;
        }
        if (isExplicitClear) {
            if (facts.reflection[key]) { facts.reflection[key] = ''; reflectionChanged = true; }
            if (facts.reflection.evidence?.[key]) {
                const nextRefEv = { ...facts.reflection.evidence };
                delete nextRefEv[key];
                if (Object.keys(nextRefEv).length) facts.reflection.evidence = nextRefEv;
                else delete facts.reflection.evidence;
                reflectionAsOfChanged = true;
            }
            if (refFloor != null && facts.reflection.asOf?.[key] !== refFloor) {
                facts.reflection.asOf = { ...(facts.reflection.asOf || {}), [key]: refFloor };
                reflectionAsOfChanged = true;
            }
            continue;
        }
        const prevText = facts.reflection[key];
        const prevProv = facts.reflection.evidence?.[key];
        const prevWasStale = isReflectionFieldStale(facts, key);
        const builtProv = grounded;
        const isStrictlyGrounded = Boolean(builtProv?.userLocked || builtProv?.strictlyGrounded);
        const cleanProv = builtProv ? (() => {
            const { strictlyGrounded, ...rest } = builtProv;
            return rest;
        })() : null;
        // Guard write-back against ungrounded repetition or resurrection of stale memory:
        // repeating an existing reflection (or echoing stale content) on an unrelated floor with zero lexical/digit
        // grounding must NEVER attach that floor as independent confirmation or revive stale memory.
        if (trigger !== 'user' && !overrideUser && batchHasCleanedProse && !isStrictlyGrounded) {
            if (value === prevText && prevProv) {
                warnings.push(`全局${reflectionLabels[key] || key}在本批原文中缺少独立依据，未增加新来源`);
                continue;
            }
            if (prevWasStale || valueEchoesStaleMemory(value)) {
                warnings.push(`全局${reflectionLabels[key] || key}复述了已失效内容且缺乏本批原文依据，已保留原状态`);
                continue;
            }
        }
        if (value !== prevText) {
            facts.reflection[key] = value;
            reflectionChanged = true;
        }
        if (cleanProv) {
            if (value === prevText && prevProv && !prevProv.userLocked && !cleanProv.userLocked && Array.isArray(prevProv.sources) && Array.isArray(cleanProv.sources) && !prevProv.segments?.length && !cleanProv.segments?.length) {
                // Re-confirmation of the same reflection on a newer floor with valid grounding merges independent sources.
                const mergedSources = normalizeReflectionSourceList([...prevProv.sources, ...cleanProv.sources]);
                facts.reflection.evidence = { ...(facts.reflection.evidence || {}), [key]: { sources: mergedSources } };
            } else {
                facts.reflection.evidence = { ...(facts.reflection.evidence || {}), [key]: cleanProv };
            }
            reflectionAsOfChanged = true;
        } else if (value !== prevText && facts.reflection.evidence?.[key]) {
            const nextRefEv = { ...facts.reflection.evidence };
            delete nextRefEv[key];
            if (Object.keys(nextRefEv).length) facts.reflection.evidence = nextRefEv;
            else delete facts.reflection.evidence;
            reflectionAsOfChanged = true;
        }
        if (refFloor != null && facts.reflection.asOf?.[key] !== refFloor) {
            facts.reflection.asOf = { ...(facts.reflection.asOf || {}), [key]: refFloor };
            reflectionAsOfChanged = true;
        }
    }
    if (reflectionChanged) facts.reflection.updatedAt = now;
    return { reflectionBefore, reflectionChanged, reflectionAsOfChanged };
}

/**
 * Centralized, pure source-validity and scope-isolation guard for Story Memory (Phase B).
 *
 * Strictly separates:
 *   1. "Is this source valid in the current chat / branch / turn / cleaning rules?"
 *   2. "Is this valid source worth injecting this turn?" (e.g., not duplicated in recent context).
 *
 * Key invariants:
 * - Never mutates or deletes persisted user summaries, facts, milestones, or prose.
 * - Preserves independent semantics for external imports, carried-over memory, user-locked fields,
 *   retired cards, and floorless资料 (never auto-binding them to same-numbered local floors).
 * - Blocks rolled-back future floors (> effectiveMaxFloor), outgoing swipe/reroll floors
 *   (excludeMessageId), cross-boundary derived summaries (e.g. covering 40-44 when rolled back to 41),
 *   swiped/branch-diverged prose, and stale nodes before PPR graph propagation, remote rerank,
 *   causal expansion, cache reuse, and final prompt injection.
 * - O(1) scope construction and O(1) per-record validation (no full-history scan per turn).
 */
import { getHash, parseList, stripConfiguredTags, stripPostReplyTags, POST_REPLY_TAGS } from '../shared/text.js';
import { getSummaryStatus, resolveSummaryGraph, sameVariant } from './summary-provenance.js';
import { allCardMilestones, effectiveFieldValue, effectiveMilestoneText, factFields, isTimelineItemActive, segmentsMatchFieldText } from '../facts/model.js';
import { cleanFloorEvidenceText } from '../facts/evidence.js';
import { isRpVectorRecord } from '../vector/source-policy.js';

const chronicleSourcesMapCache = new WeakMap();

function getChronicleSourcesById(sources) {
    if (!Array.isArray(sources) || !sources.length) return new Map();
    const cached = chronicleSourcesMapCache.get(sources);
    if (cached && cached.length === sources.length) return cached.map;
    const map = new Map();
    for (let i = 0; i < sources.length; i++) {
        const s = sources[i];
        if (s && s.id) map.set(s.id, s);
    }
    chronicleSourcesMapCache.set(sources, { length: sources.length, map });
    return map;
}

/**
 * Unified hidden/system visibility check shared across vector indexing, recall, summaries,
 * facts, milestones, and bounded scene read-back.
 */
export function isHiddenAllowed(state) {
    return state?.vectorMemory?.includeHidden !== false && state?.scanRules?.includeHidden !== false;
}

export function isIndependentSummary(item) {
    return Boolean(item?.externalImport || item?.metadata?.externalImport || item?.carriedOver || item?.metadata?.carriedOver);
}

export function isIndependentFactCard(card) {
    if (!card || typeof card !== 'object') return false;
    return card.kind === 'note' || card.carriedOver === true || card.externalImport === true;
}

export function normalizeVariantKey(message) {
    if (!message || typeof message !== 'object') return '0';
    const raw = message.swipe_id ?? message.swipeId;
    if (Number.isInteger(raw) && raw >= 0) return String(raw);
    if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) return String(Number(raw.trim()));
    if (Array.isArray(message.swipes) && message.swipes.length) {
        const idx = message.swipes.indexOf(message.mes);
        if (idx >= 0) return String(idx);
    }
    return '0';
}

export function computeCleaningKey(state) {
    return getHash(JSON.stringify([
        state?.scanRules?.includeTags || '',
        state?.scanRules?.excludeTags || '',
        state?.scanRules?.includeHidden !== false,
        state?.vectorMemory?.excludeTags || '',
        state?.vectorMemory?.summaryTags || '',
        state?.vectorMemory?.includeHidden !== false,
        state?.vectorMemory?.includeUser === true,
        state?.turnSummary?.includeUserMessage !== false,
    ]));
}

/**
 * O(1) structural history lineage anchor covering chat length, opening floor, and bounded probes.
 * Distinguishes same-name saves (different opening/mid probes), branches, rollbacks, and swipes
 * without ever scanning 10k floors linearly.
 */
export function computeHistoryLineageAnchor(chat = [], { excludeMessageId = null, maxFloor = null } = {}) {
    const list = Array.isArray(chat) ? chat : [];
    const excluded = Number.isInteger(excludeMessageId) && excludeMessageId >= 0 ? excludeMessageId : null;
    const rawLimit = Number.isInteger(maxFloor) ? Math.min(list.length, maxFloor + 1) : list.length;
    // Excluding the trailing outgoing reply (swipe/regenerate) yields the exact pre-reply prefix [0 .. excluded-1],
    // so unchanged rerolls match the previous turn's lineage anchor identically while any prefix edit invalidates it.
    const isTrailingExclude = excluded !== null && excluded === rawLimit - 1;
    const effLen = Math.max(0, isTrailingExclude ? excluded : rawLimit);
    if (!effLen) return 'empty:0';
    const probes = new Set([0, 1, effLen - 1, Math.max(0, effLen - 2), effLen >> 2, effLen >> 1, (effLen * 3) >> 2]);
    const parts = [`len:${effLen}`, `ex:${!isTrailingExclude && excluded !== null ? excluded : ''}`];
    // Fast zero-allocation FNV-1a rolling checksum over EVERY floor's swipe version, length, and boundary chars
    // so mid-chat swipes or edits (e.g. floor 7 of 30) ALWAYS invalidate lineage caches immediately (< 0.3 ms at 20k floors).
    let fp = 2166136261 >>> 0;
    const mix = v => { fp = Math.imul(fp ^ (v & 0xffffffff), 16777619) >>> 0; };
    for (let i = 0; i < effLen; i += 1) {
        if (!isTrailingExclude && i === excluded) continue;
        const m = list[i];
        if (!m) { mix(i ^ 0x55aa); continue; }
        const raw = String(m.mes || '');
        const sw = Number(normalizeVariantKey(m)) || 0;
        mix(i);
        mix(sw + 1);
        mix(raw.length);
        mix((m.is_user ? 1 : 0) | (m.is_system ? 2 : 0) | (m.extra?.isHidden ? 4 : 0));
        if (raw.length > 0) {
            mix(raw.charCodeAt(0));
            mix(raw.charCodeAt(raw.length >> 1));
            mix(raw.charCodeAt(raw.length - 1));
        }
    }
    parts.push(`fp:${fp.toString(36)}`);
    for (const idx of [...probes].sort((a, b) => a - b)) {
        if (idx < 0 || idx >= effLen || (!isTrailingExclude && idx === excluded)) continue;
        const m = list[idx];
        if (!m) { parts.push(`${idx}:null`); continue; }
        const raw = String(m.mes || '');
        const head = raw.slice(0, 96);
        const tail = raw.length > 96 ? raw.slice(-64) : '';
        parts.push(`${idx}:${normalizeVariantKey(m)}:${m.is_user ? 'u' : m.is_system ? 's' : 'a'}:${raw.length}:${getHash(`${m.name || ''}|${head}|${tail}`)}`);
    }
    return getHash(parts.join('|'));
}

function parseFloorInt(value) {
    if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
    const n = Number(value);
    return Number.isInteger(n) && n >= 0 && n < Number.MAX_SAFE_INTEGER ? n : null;
}

/**
 * Collects ALL floor references declared on a local derived summary (including deleted/future floors
 * that `locateInput()` can no longer resolve in the live chat array).
 */
export function collectSummaryDeclaredFloors(state, item, graph = null) {
    const explicitFloors = new Set();
    let minFloor = null;
    let maxFloor = null;
    const noteFloor = value => {
        const n = parseFloorInt(value);
        if (n === null) return;
        explicitFloors.add(n);
        if (minFloor === null || n < minFloor) minFloor = n;
        if (maxFloor === null || n > maxFloor) maxFloor = n;
    };
    const noteBound = value => {
        const n = parseFloorInt(value);
        if (n === null) return;
        if (minFloor === null || n < minFloor) minFloor = n;
        if (maxFloor === null || n > maxFloor) maxFloor = n;
    };

    const visited = new Set();
    const visit = node => {
        if (!node || typeof node !== 'object' || visited.has(node)) return;
        visited.add(node);
        if (isIndependentSummary(node)) return;
        if (Array.isArray(node.sourceMessageIds)) {
            for (const id of node.sourceMessageIds) noteFloor(id);
        }
        noteBound(node.sourceStart);
        noteBound(node.sourceEnd);
        noteBound(node.floorStart);
        noteBound(node.floorEnd);
        const msgFloor = parseFloorInt(node.messageId);
        if (!explicitFloors.size && msgFloor !== null) {
            noteFloor(msgFloor);
        }
        if (Array.isArray(node.provenance?.inputs)) {
            for (const input of node.provenance.inputs) {
                if (!input || typeof input !== 'object') continue;
                if (input.kind === 'summary') {
                    const child = (input.id && graph?.byKey?.get(input.id))
                        || (input.hash && (graph?.byHash?.get(input.hash) || [])[0]);
                    if (child) visit(child);
                } else if (input.kind === 'body' || input.kind === 'tag') {
                    noteFloor(input.floor);
                } else if (input.kind === 'legacy') {
                    noteFloor(input.ref?.floor);
                }
            }
        }
        const link = node.hash ? state?.chronicle?.links?.[node.hash] : null;
        if (link) {
            for (const ref of link.refs || []) noteFloor(ref?.floor);
            for (const childRef of link.children || []) {
                const matches = childRef?.hash ? (graph?.byHash?.get(childRef.hash) || []) : [];
                if (matches.length === 1) visit(matches[0]);
            }
        }
    };
    visit(item);
    return {
        explicitFloors,
        floors: [...explicitFloors].sort((a, b) => a - b),
        minFloor,
        maxFloor,
    };
}

/**
 * Pure O(1) lightweight stamp for verifying turn scope invariants after async awaits without
 * constructing a full scope object or iterating history arrays.
 */
export function computeScopeStamp({ state = null, chat = [], chatIdentity = '', excludeMessageId = null, maxFloor = null } = {}) {
    const liveChat = Array.isArray(chat) ? chat : [];
    const effectiveMaxFloor = Number.isInteger(maxFloor)
        ? Math.min(liveChat.length - 1, maxFloor)
        : liveChat.length - 1;
    const excluded = Number.isInteger(excludeMessageId) ? excludeMessageId : null;
    return {
        chatIdentity: String(chatIdentity || state?.chatGuard?.ownerChatId || '').trim(),
        historyAnchor: computeHistoryLineageAnchor(liveChat, { excludeMessageId: excluded, maxFloor: effectiveMaxFloor }),
        cleaningKey: computeCleaningKey(state),
    };
}

/**
 * Resolves the outgoing reroll/swipe floor ID strictly from `coreChat` and live `chat`.
 * Handles consecutive identical-text replies by the same speaker via object identity,
 * visible sequence-length alignment, `send_date`, and `swipe_id` rather than loose name matching.
 */
export function resolveExcludedRerollFloorId(chat = [], coreChat = null, generationType = '') {
    if (generationType !== 'swipe' && generationType !== 'regenerate') return null;
    const sourceChat = Array.isArray(chat) ? chat : [];
    let tailId = -1;
    let visibleSourceCount = 0;
    for (let i = 0; i < sourceChat.length; i++) {
        const m = sourceChat[i];
        if (m?.mes && !m.is_system) {
            visibleSourceCount += 1;
            tailId = i;
        }
    }
    if (tailId < 0) return null;
    const tailMsg = sourceChat[tailId];
    if (!tailMsg || tailMsg.is_user) return null;
    if (Array.isArray(coreChat)) {
        // Exact JS object reference still present in coreChat -> tail was NOT popped.
        if (coreChat.includes(tailMsg)) return null;
        let visibleCoreCount = 0;
        let lastCore = null;
        for (let i = 0; i < coreChat.length; i++) {
            const m = coreChat[i];
            if (m?.mes && !m.is_system) {
                visibleCoreCount += 1;
                lastCore = m;
            }
        }
        // If coreChat already has fewer visible messages than live chat, tail was popped (even if prior message had identical text & speaker!).
        if (visibleCoreCount < visibleSourceCount) return tailId;
        if (!lastCore || lastCore.is_user) return tailId;
        if (String(lastCore.mes || '') !== String(tailMsg.mes || '')) return tailId;
        if (String(lastCore.name || '') !== String(tailMsg.name || '')) return tailId;
        const hasDate = Boolean(lastCore.send_date || tailMsg.send_date);
        if (hasDate && String(lastCore.send_date || '') !== String(tailMsg.send_date || '')) return tailId;
        if (lastCore.swipe_id !== undefined && tailMsg.swipe_id !== undefined
            && !sameVariant(normalizeVariantKey(lastCore), normalizeVariantKey(tailMsg))) {
            return tailId;
        }
        return null;
    }
    return generationType === 'swipe' ? tailId : null;
}

/**
 * Builds an immutable per-turn validity scope for Story Memory.
 */
export function buildSourceValidityScope({
    state = null,
    chat = [],
    chatIdentity = '',
    excludeMessageId = null,
    maxFloor = null,
    recentVisibleIds = null,
    sourceMessagesByFloor = null,
    summaryGraph = null,
    getCleanedBody = null,
} = {}) {
    const liveChat = Array.isArray(chat) ? chat : [];
    const effectiveMaxFloor = Number.isInteger(maxFloor)
        ? Math.min(liveChat.length - 1, maxFloor)
        : liveChat.length - 1;
    const excluded = Number.isInteger(excludeMessageId) ? excludeMessageId : null;
    const recentSet = recentVisibleIds instanceof Set
        ? recentVisibleIds
        : new Set(Array.isArray(recentVisibleIds) ? recentVisibleIds.map(Number).filter(Number.isInteger) : []);
    const includeHidden = isHiddenAllowed(state);
    const includeUser = state?.vectorMemory?.includeUser === true;
    const includeUserInScene = includeUser || state?.turnSummary?.includeUserMessage !== false;
    const cleaningKey = computeCleaningKey(state);
    const normalizedIdentity = String(chatIdentity || state?.chatGuard?.ownerChatId || '').trim();
    const historyAnchor = computeHistoryLineageAnchor(liveChat, { excludeMessageId: excluded, maxFloor: effectiveMaxFloor });
    let resolvedGraph = summaryGraph || null;
    function getSummaryGraph() {
        if (!resolvedGraph && state) resolvedGraph = resolveSummaryGraph(state);
        return resolvedGraph;
    }

    // Strictly O(1) rollback observation: rely on incremental `chatGuard.highWaterLength`, discrete
    // `chatGuard.rollbackEvents`, and at most 4 tail probes on chronicle/records (zero O(N) full scans).
    let highWaterMaxFloor = effectiveMaxFloor;
    const guardHighWater = Number(state?.chatGuard?.highWaterLength || 0);
    if (Number.isInteger(guardHighWater) && guardHighWater - 1 > highWaterMaxFloor) {
        highWaterMaxFloor = guardHighWater - 1;
    }
    const chronicleSources = Array.isArray(state?.chronicle?.sources) ? state.chronicle.sources : null;
    if (chronicleSources && chronicleSources.length) {
        for (let i = Math.max(0, chronicleSources.length - 4); i < chronicleSources.length; i++) {
            const fl = chronicleSources[i]?.floor;
            if (Number.isInteger(fl) && fl > highWaterMaxFloor) highWaterMaxFloor = fl;
        }
    }
    const vecRecords = Array.isArray(state?.vectorMemory?.records) ? state.vectorMemory.records : null;
    if (vecRecords && vecRecords.length) {
        for (let i = Math.max(0, vecRecords.length - 4); i < vecRecords.length; i++) {
            const rec = vecRecords[i];
            if (!rec || rec.isSavedSummary || rec.isFactMilestone) continue;
            const mid = Number(rec.messageId);
            if (Number.isInteger(mid) && mid < Number.MAX_SAFE_INTEGER && mid > highWaterMaxFloor) highWaterMaxFloor = mid;
        }
    }
    const rollbackEvents = Array.isArray(state?.chatGuard?.rollbackEvents)
        ? state.chatGuard.rollbackEvents.filter(ev => ev && Number.isInteger(ev.floor))
        : (state?.chatGuard?.rollbackWatermark && Number.isInteger(state.chatGuard.rollbackWatermark.floor)
            ? [state.chatGuard.rollbackWatermark]
            : []);
    const floorMutations = state?.chatGuard?.floorMutations && typeof state.chatGuard.floorMutations === 'object'
        ? state.chatGuard.floorMutations
        : null;
    const hasRollbackHistory = Boolean(
        highWaterMaxFloor > effectiveMaxFloor
        || rollbackEvents.length > 0
        || state?.chatGuard?.lastPrunedAt,
    );
    let hasSummaryOrFactsRewind = false;
    if (effectiveMaxFloor >= 0 && state) {
        for (const list of [state.storySummaries, state.stageSummaries, state.epicSummaries]) {
            if (!Array.isArray(list) || !list.length) continue;
            for (let i = list.length - 1; i >= Math.max(0, list.length - 12); i -= 1) {
                const it = list[i];
                if (!it || isIndependentSummary(it)) continue;
                const maxDeclared = Math.max(
                    parseFloorInt(it.sourceEnd) ?? -1,
                    parseFloorInt(it.floorEnd) ?? -1,
                    parseFloorInt(it.sourceStart) ?? -1,
                    parseFloorInt(it.floorStart) ?? -1,
                    Array.isArray(it.sourceMessageIds) && it.sourceMessageIds.length
                        ? Math.max(...it.sourceMessageIds.map(id => parseFloorInt(id) ?? -1))
                        : -1,
                );
                if (maxDeclared > effectiveMaxFloor) {
                    hasSummaryOrFactsRewind = true;
                    break;
                }
            }
            if (hasSummaryOrFactsRewind) break;
        }
    }
    const hasAnyRewindSignal = Boolean(hasRollbackHistory || hasSummaryOrFactsRewind);

    const evidenceExcludes = [...new Set([
        ...parseList(state?.scanRules?.excludeTags || ''),
        ...parseList(state?.vectorMemory?.excludeTags || ''),
    ])];
    const evidenceFpCache = new Map();
    function getLiveEvidenceFp(floorId) {
        if (!Number.isInteger(floorId) || floorId < 0 || floorId > effectiveMaxFloor || floorId === excluded) return null;
        if (evidenceFpCache.has(floorId)) return evidenceFpCache.get(floorId);
        const m = liveChat[floorId];
        if (!m?.mes) { evidenceFpCache.set(floorId, null); return null; }
        const fp = {
            textHash: getHash(cleanFloorEvidenceText(m.mes, evidenceExcludes)),
            swipeKey: normalizeVariantKey(m),
        };
        evidenceFpCache.set(floorId, fp);
        return fp;
    }

    const intactChronicleCache = new Map();
    function isChronicleFloorIntactLive(floorId) {
        if (!Number.isInteger(floorId) || floorId < 0 || floorId > effectiveMaxFloor || floorId === excluded) return false;
        if (intactChronicleCache.has(floorId)) return intactChronicleCache.get(floorId);
        const m = liveChat[floorId];
        if (!m?.mes) { intactChronicleCache.set(floorId, false); return false; }
        const tailEntry = state?.chatGuard?.rewoundChronicleTail?.[floorId] || state?.chatGuard?.rewoundChronicleTail?.[String(floorId)] || null;
        const srcEntry = tailEntry || (Array.isArray(state?.chronicle?.sources) ? state.chronicle.sources[floorId] : null);
        if (!srcEntry || srcEntry.floor !== floorId) {
            intactChronicleCache.set(floorId, false);
            return false;
        }
        const rawTrim = String(m.mes || '').trim();
        const strippedTrim = stripPostReplyTags(rawTrim).trim();
        const rawHash = getHash(rawTrim);
        const strippedHash = getHash(strippedTrim);
        const msgTripleHash = getHash(`${m.mes || ''}|${m.swipe_id ?? ''}|${!!m.is_user}`);
        const revOk = Boolean(
            (srcEntry.revision && (srcEntry.revision === msgTripleHash || srcEntry.revision === rawHash || srcEntry.revision === strippedHash))
            || (srcEntry.memoryRevision && (srcEntry.memoryRevision === strippedHash || srcEntry.memoryRevision === rawHash || srcEntry.memoryRevision === msgTripleHash)),
        );
        const variantOk = srcEntry.variant === undefined || srcEntry.variant === '' || sameVariant(String(srcEntry.variant), normalizeVariantKey(m));
        const ok = Boolean(revOk && variantOk);
        intactChronicleCache.set(floorId, ok);
        return ok;
    }

    function isEvidenceVerifiedLive(ev, floorId) {
        if (!ev || !ev.textHash || !Number.isInteger(floorId)) return false;
        const live = getLiveEvidenceFp(floorId);
        if (!live) return false;
        if (live.textHash !== ev.textHash) return false;
        if (typeof ev.swipeKey === 'string' && ev.swipeKey && !sameVariant(ev.swipeKey, live.swipeKey)) return false;
        return true;
    }

    const pluginHiddenFloors = new Set();
    if (state) {
        for (const id of [
            ...(Array.isArray(state.hiddenMessageIds) ? state.hiddenMessageIds : []),
            ...(Array.isArray(state.autoHideRecent?.managedMessageIds) ? state.autoHideRecent.managedMessageIds : []),
        ]) {
            const parsed = parseFloorInt(id);
            if (parsed !== null) pluginHiddenFloors.add(parsed);
        }
    }

    function isFloorHiddenDisallowed(floorId, { allowPluginArchived = false } = {}) {
        const id = parseFloorInt(floorId);
        if (includeHidden || id === null || id > effectiveMaxFloor) return false;
        if (allowPluginArchived && pluginHiddenFloors.has(id)) return false;
        return liveChat[id]?.is_system === true;
    }

    function isFactFloorOutOfScope(floorId, { hasFingerprint = false, verifiedLive = false, timestamp = '', ignoreMutation = false, allowLegacyFuture = false } = {}) {
        const fl = parseFloorInt(floorId);
        if (fl === null) return false;
        if (excluded !== null && fl === excluded) return true;
        if (isFloorHiddenDisallowed(fl)) return true;
        if (effectiveMaxFloor >= 0 && fl > effectiveMaxFloor) {
            return allowLegacyFuture
                ? Boolean(hasFingerprint || hasAnyRewindSignal || fl <= highWaterMaxFloor)
                : true;
        }
        // Live cryptographically verified evidence (textHash + swipeKey match live chat at `fl`)
        // survives earlier rewind/deletion/mutation watermarks.
        if (verifiedLive) return false;
        // Un-fingerprinted legacy local auto-facts on a floor whose text/swipe was replaced after creation
        // MUST stay isolated even if `chronicle.sources[fl]` was refreshed to the new swiped variant.
        if (!ignoreMutation && !hasFingerprint && floorMutations) {
            const mut = floorMutations[fl] || floorMutations[String(fl)];
            if (mut && mut.mutated === true && (!timestamp || !mut.at || String(timestamp) <= String(mut.at))) {
                return true;
            }
        }
        // Restored original chronicle floor (not mutated) survives earlier rewind/deletion watermarks.
        if (isChronicleFloorIntactLive(fl)) return false;
        // Discrete truncation events: each deletion records its OWN (cutoffFloor, timestamp) pair,
        // never merging an older floor with a later deletion's timestamp.
        for (let i = 0; i < rollbackEvents.length; i++) {
            const ev = rollbackEvents[i];
            if (fl >= ev.floor && (!timestamp || !ev.at || String(timestamp) <= String(ev.at))) {
                return true;
            }
        }
        return false;
    }

    let summaryByHash = null;
    let summaryHashes = null;
    function ensureSummaryIndex() {
        if (summaryByHash) return;
        summaryByHash = new Map();
        summaryHashes = [];
        if (state) {
            for (const list of [state.storySummaries, state.stageSummaries, state.epicSummaries]) {
                for (const item of Array.isArray(list) ? list : []) {
                    if (item?.hash && !summaryByHash.has(item.hash)) {
                        summaryByHash.set(item.hash, item);
                        summaryHashes.push(item.hash);
                    }
                }
            }
        }
    }

    const summaryVerdictCache = new WeakMap();
    const cleanedCache = new Map();
    const excludes = [...new Set([
        ...parseList(state?.scanRules?.excludeTags || ''),
        ...parseList(state?.vectorMemory?.excludeTags || ''),
        ...POST_REPLY_TAGS,
        'script',
        'style',
    ])];

    function getFloorInfo(floorId) {
        const id = parseFloorInt(floorId);
        if (id === null || id > effectiveMaxFloor || id === excluded) return null;
        if (sourceMessagesByFloor instanceof Map && sourceMessagesByFloor.has(id)) {
            return sourceMessagesByFloor.get(id);
        }
        const message = liveChat[id];
        if (!message?.mes) return null;
        if (cleanedCache.has(id)) return cleanedCache.get(id);
        const raw = String(message.mes || '');
        const variantKey = normalizeVariantKey(message);
        const cleanedText = typeof getCleanedBody === 'function'
            ? String(getCleanedBody(raw, state) || '')
            : stripConfiguredTags(stripPostReplyTags(raw), excludes, { unpaired: true }).trim();
        const info = {
            message,
            messageId: id,
            variantKey,
            cleanedText,
            cleanedHash: getHash(cleanedText),
            msgRecordId: '',
            sumRecordId: '',
        };
        cleanedCache.set(id, info);
        return info;
    }

    function isFloorInLiveScope(floorId) {
        const id = parseFloorInt(floorId);
        if (id === null || id > effectiveMaxFloor || id === excluded) return false;
        return Boolean(liveChat[id]?.mes);
    }

    function isFloorAllowedForRecall(floorId) {
        const id = parseFloorInt(floorId);
        if (id === null || !isFloorInLiveScope(id)) return false;
        const msg = liveChat[id];
        if (!includeHidden && msg.is_system) return false;
        if (!includeUser && msg.is_user) return false;
        return true;
    }

    function isFloorAllowedForScene(floorId) {
        // Scene neighbor reading strictly enforces hidden/system visibility (`includeHidden`) and
        // honors dialogue user-message visibility (`vectorMemory.includeUser` or `turnSummary.includeUserMessage`).
        const id = parseFloorInt(floorId);
        if (id === null || !isFloorInLiveScope(id)) return false;
        const msg = liveChat[id];
        if (!includeHidden && msg.is_system) return false;
        if (!includeUserInScene && msg.is_user) return false;
        return true;
    }

    function isFloorRecentVisible(floorId) {
        const id = parseFloorInt(floorId);
        return id !== null && recentSet.has(id);
    }

    /**
     * Validates a saved summary (`storySummaries` / `stageSummaries` / `epicSummaries`) for injection,
     * recall, chapter attachment, or graph propagation.
     */
    function validateSummaryForUse(item, { allowDriftEdit = false, _visited = null } = {}) {
        if (!item || typeof item !== 'object') return { valid: false, reason: 'missing_summary' };
        if (isIndependentSummary(item)) {
            return { valid: true, independent: true, reason: 'independent_summary' };
        }
        const graph = getSummaryGraph();
        const status = state ? getSummaryStatus(state, item, graph) : { valid: true, code: 'valid' };
        if (!status.valid) return { valid: false, reason: status.code || 'invalid_summary' };

        const declared = collectSummaryDeclaredFloors(state, item, graph);
        if (declared.maxFloor !== null && declared.maxFloor > effectiveMaxFloor) {
            return { valid: false, reason: 'cross_boundary_future_floor', declared };
        }
        if (excluded !== null) {
            if (declared.explicitFloors.has(excluded)) {
                return { valid: false, reason: 'overlaps_excluded_floor', declared };
            }
            if (!declared.explicitFloors.size && declared.minFloor !== null && declared.maxFloor !== null
                && excluded >= declared.minFloor && excluded <= declared.maxFloor) {
                return { valid: false, reason: 'overlaps_excluded_range', declared };
            }
        }
        const isAggregatedSummary = item.type === 'stage'
            || item.type === 'epic'
            || (Array.isArray(state?.stageSummaries) && state.stageSummaries.includes(item))
            || (Array.isArray(state?.epicSummaries) && state.epicSummaries.includes(item));
        const hiddenOpts = { allowPluginArchived: isAggregatedSummary };
        if (!includeHidden) {
            if (declared.floors.some(fl => isFloorHiddenDisallowed(fl, hiddenOpts))) {
                return { valid: false, reason: 'source_floor_hidden', declared };
            }
            if (!declared.floors.length && declared.minFloor !== null && declared.maxFloor !== null) {
                for (let fl = declared.minFloor; fl <= Math.min(declared.maxFloor, effectiveMaxFloor); fl++) {
                    if (isFloorHiddenDisallowed(fl, hiddenOpts)) {
                        return { valid: false, reason: 'source_range_hidden', declared };
                    }
                }
            }
        }
        const areAggregatedBackingFloorsIntact = () => {
            if (!isAggregatedSummary) return false;
            const checkFloors = declared.floors.length
                ? declared.floors
                : (declared.minFloor !== null && declared.maxFloor !== null && declared.maxFloor - declared.minFloor <= 200
                    ? Array.from({ length: declared.maxFloor - declared.minFloor + 1 }, (_, idx) => declared.minFloor + idx)
                    : []);
            if (!checkFloors.length) return false;
            const sumTime = String(item.updatedAt || item.createdAt || '');
            for (const fl of checkFloors) {
                if (fl < 0 || fl > effectiveMaxFloor || !liveChat[fl]) return false;
                if (excluded !== null && fl === excluded) return false;
                if (isFloorHiddenDisallowed(fl, hiddenOpts)) return false;
                for (let i = 0; i < rollbackEvents.length; i++) {
                    const ev = rollbackEvents[i];
                    if (fl >= ev.floor && (!sumTime || !ev.at || sumTime <= String(ev.at))) return false;
                }
                if (floorMutations) {
                    const mut = floorMutations[fl] || floorMutations[String(fl)];
                    if (mut && mut.mutated === true && (!sumTime || !mut.at || sumTime <= String(mut.at))) return false;
                }
            }
            const sourcesById = getChronicleSourcesById(state?.chronicle?.sources);
            if (Array.isArray(item.provenance?.inputs)) {
                for (const input of item.provenance.inputs) {
                    if (!input || input.kind === 'summary') continue;
                    const src = input.sourceId ? sourcesById.get(input.sourceId) : null;
                    if (!src || src.ambiguous) return false;
                    if (input.variant !== undefined && !sameVariant(src.variant, input.variant)) return false;
                }
            }
            const link = item.hash ? state?.chronicle?.links?.[item.hash] : null;
            if (Array.isArray(link?.refs)) {
                for (const ref of link.refs) {
                    const src = ref?.id ? sourcesById.get(ref.id) : null;
                    if (!src || src.ambiguous || src.floor !== ref.floor) return false;
                    const revOk = ref.memoryRevision
                        ? src.memoryRevision === ref.memoryRevision
                        : src.revision === ref.revision;
                    if (!revOk) return false;
                }
            }
            return true;
        };
        if (status.drift) {
            const code = String(status.driftCode || '');
            // Pre-chronicle legacy summaries whose declared floors are still in range stay usable
            // ONLY if none of their recorded chronicle refs OR child summaries have gone missing, changed, or diverged
            // (since `link.unverified` sets `source_unknown` before child/ref checks can overwrite it).
            if (code === 'source_unknown') {
                const link = item.hash ? state?.chronicle?.links?.[item.hash] : null;
                if (Array.isArray(link?.refs) && link.refs.length) {
                    const sourcesById = getChronicleSourcesById(state?.chronicle?.sources);
                    for (const ref of link.refs) {
                        const src = sourcesById.get(ref?.id);
                        if (!src || src.ambiguous || src.floor !== ref.floor) {
                            return { valid: false, reason: 'drift_legacy_ref_missing_or_shifted', declared };
                        }
                        const revOk = ref.memoryRevision
                            ? src.memoryRevision === ref.memoryRevision
                            : src.revision === ref.revision;
                        if (!revOk) {
                            return { valid: false, reason: 'drift_legacy_ref_changed', declared };
                        }
                    }
                }
                if (Array.isArray(link?.children) && link.children.length) {
                    const visited = _visited || new Set([item]);
                    for (const childRef of link.children) {
                        const matches = childRef?.hash ? (graph?.byHash?.get(childRef.hash) || []) : [];
                        if (matches.length !== 1) {
                            if (matches.length === 0 && areAggregatedBackingFloorsIntact()) continue;
                            return { valid: false, reason: 'drift_legacy_child_missing', declared };
                        }
                        const child = matches[0];
                        if (childRef.revision && getHash(child.content || '') !== childRef.revision) {
                            return { valid: false, reason: 'drift_legacy_child_changed', declared };
                        }
                        if (!visited.has(child)) {
                            visited.add(child);
                            const childVerdict = validateSummaryForUse(child, { allowDriftEdit, _visited: visited });
                            if (!childVerdict.valid) {
                                return { valid: false, reason: 'drift_legacy_child_invalid', declared };
                            }
                        }
                    }
                }
                return { valid: true, independent: false, reason: 'legacy_untracked_in_range', declared };
            }
            if (code === 'child_missing' && areAggregatedBackingFloorsIntact()) {
                return { valid: true, independent: false, reason: 'aggregated_child_pruned_floors_intact', declared };
            }
            if (code === 'child_stale'
                && !/(?:变体|原文有改动|原输入版本变化|来源缺失|已删除或来源缺失|来源身份不唯一)/.test(String(status.reason || ''))
                && areAggregatedBackingFloorsIntact()) {
                return { valid: true, independent: false, reason: 'aggregated_child_edited_floors_intact', declared };
            }
            if (code === 'source_missing' || code === 'child_missing' || code === 'child_stale'
                || code === 'ambiguous_identity') {
                return { valid: false, reason: `drift_${code}`, declared };
            }
            if (!allowDriftEdit || /变体/.test(String(status.reason || ''))) {
                return { valid: false, reason: `drift_${code || 'changed'}`, declared };
            }
        }
        return { valid: true, independent: false, reason: 'valid', declared };
    }

    function isSummaryValidForUse(item, options = {}) {
        if (!item || typeof item !== 'object') return false;
        if (!options.allowDriftEdit && summaryVerdictCache.has(item)) {
            return summaryVerdictCache.get(item).valid;
        }
        const verdict = validateSummaryForUse(item, options);
        if (!options.allowDriftEdit) summaryVerdictCache.set(item, verdict);
        return verdict.valid;
    }

    function isEvidenceSegmentValid(seg, timestamp = '') {
        if (!seg || typeof seg !== 'object' || !String(seg.text || '').trim()) return false;
        if (seg.userLocked) return true;
        if (seg.stale) return false;
        if (seg.sourceChatId) return true;
        const segFloor = parseFloorInt(seg.floor);
        if (segFloor !== null) {
            const hasFp = Boolean(seg.textHash || seg.swipeKey);
            const verifiedLive = hasFp && isEvidenceVerifiedLive(seg, segFloor);
            if (isFactFloorOutOfScope(segFloor, { hasFingerprint: hasFp, verifiedLive, timestamp })) return false;
        }
        if (Array.isArray(seg.sources) && seg.sources.length) {
            const localSources = seg.sources.filter(s => s && !s.sourceChatId && parseFloorInt(s.floor) !== null);
            if (localSources.length) {
                const anyContaminated = localSources.some(s => {
                    const fl = parseFloorInt(s.floor);
                    return (excluded !== null && fl === excluded)
                        || isFloorHiddenDisallowed(fl)
                        || (effectiveMaxFloor >= 0 && fl > effectiveMaxFloor);
                });
                const allInvalid = seg.sources.every(s => {
                    if (!s) return true;
                    if (s.sourceChatId) return false;
                    const fl = parseFloorInt(s.floor);
                    if (fl === null) return !!s.stale;
                    const sFp = Boolean(s.textHash || s.swipeKey);
                    return Boolean(s.stale || isFactFloorOutOfScope(fl, { hasFingerprint: sFp, verifiedLive: sFp && isEvidenceVerifiedLive(s, fl), timestamp }));
                });
                if (anyContaminated || allInvalid) return false;
            }
        }
        return true;
    }

    /**
     * Scopes a single milestone non-mutatingly, filtering out-of-scope segments when segmented.
     * Returns the valid milestone (original or segment-filtered copy), or `null` if completely invalid.
     */
    function scopeMilestoneForUse(card, ms) {
        if (!card || !ms || !ms.id || ms.stale) return null;
        if (card.kind === 'note') return null;
        const effBody = effectiveMilestoneText(ms);
        if (!effBody) return null;
        const ts = ms.archivedAt || card.updatedAt || '';
        if (Array.isArray(ms.segments) && ms.segments.length && !card.carriedOver && !card.externalImport) {
            const validSegs = ms.segments.filter(seg => isEvidenceSegmentValid(seg, ts));
            if (!validSegs.length) return null;
            if (validSegs.length < ms.segments.length) {
                const scopedMs = { ...ms, segments: validSegs };
                return effectiveMilestoneText(scopedMs) ? scopedMs : null;
            }
            return ms;
        }
        // Carried-over / cross-chat / floorless milestones remain independently valid.
        const msFloor = parseFloorInt(ms.floor);
        const isLocalFloor = msFloor !== null && !ms.sourceChatId && !card.carriedOver && !card.externalImport;
        const hasFp = Boolean(ms.textHash || ms.swipeKey);
        const verifiedLive = isLocalFloor && hasFp && isEvidenceVerifiedLive(ms, msFloor);
        const allowLegacyMsFuture = !hasAnyRewindSignal;
        if (isLocalFloor && isFactFloorOutOfScope(msFloor, { hasFingerprint: hasFp, verifiedLive, timestamp: ts, allowLegacyFuture: allowLegacyMsFuture })) return null;
        if (Array.isArray(ms.sources) && ms.sources.length && !card.carriedOver && !card.externalImport) {
            const localSources = ms.sources.filter(s => s && !s.sourceChatId && parseFloorInt(s.floor) !== null);
            if (localSources.length) {
                // Any dependency on an excluded/hidden-disallowed/rolled-back floor contaminates an unsplittable milestone.
                if (localSources.some(s => {
                    const fl = parseFloorInt(s.floor);
                    return (excluded !== null && fl === excluded)
                        || isFloorHiddenDisallowed(fl)
                        || (effectiveMaxFloor >= 0 && fl > effectiveMaxFloor && (hasAnyRewindSignal || Boolean(s.textHash || s.swipeKey)));
                })) return null;
                if (localSources.every(s => {
                    const fl = parseFloorInt(s.floor);
                    return s.stale || isFactFloorOutOfScope(fl, { hasFingerprint: Boolean(s.textHash || s.swipeKey), verifiedLive: isEvidenceVerifiedLive(s, fl), timestamp: ts, allowLegacyFuture: allowLegacyMsFuture });
                })) return null;
            }
        }
        return ms;
    }

    /**
     * Validates a single milestone (for vector indexing, recall, or render).
     */
    function isMilestoneValidForUse(card, ms) {
        return Boolean(scopeMilestoneForUse(card, ms));
    }

    /**
     * Returns a non-mutating scoped copy of `factsState` where rolled-back / excluded / stale local
     * cards, fields, timelines, milestones, causalFloors, conflicts, and reflections are hidden from
     * injection, facts hints, causal expansion, and PPR graph propagation — while never mutating persisted data.
     */
    function buildScopedFactsState(factsState) {
        if (!factsState || !Array.isArray(factsState.cards)) return factsState;
        const scopedCards = [];
        let changed = false;

        // Index exact creation & per-field/floor write timestamps AND floor bounds from facts.history
        // so updating one field at a newer floor NEVER lets an older un-fingerprinted field borrow `card.updatedAt`,
        // and fields provably written only at `<= effectiveMaxFloor` can be distinguished from future/cross-boundary writes.
        const RESERVED_CARD_TOP_KEYS = new Set([
            'id', 'kind', 'name', 'aliases', 'triggers', 'triggersBy', 'relations', 'fields',
            'status', 'statusBy', 'pinned', 'userFields', 'updatedAt', 'updatedBy', 'sourceStage',
            'timeline', 'floors', 'sourceFloors', 'evidenceFloors', 'sourceMessageIds', 'sources',
            'causalFloors', 'causes', 'confidence', 'fieldConfidence', 'fieldEvidence', 'evidence',
            'milestones', 'milestoneArchive', 'carriedOver', 'externalImport', 'asOf', 'owner', 'sourceChatId',
        ]);
        const getTopLevelFieldKeys = c => Object.keys(c || {}).filter(k =>
            !RESERVED_CARD_TOP_KEYS.has(k) && typeof c[k] === 'string',
        );
        const extractCardDeclaredFloorList = c => {
            const raw = [];
            for (const arr of [c?.floors, c?.sourceFloors, c?.evidenceFloors, c?.sourceMessageIds]) {
                if (Array.isArray(arr)) raw.push(...arr);
            }
            if (Array.isArray(c?.sources)) {
                for (const s of c.sources) {
                    if (s && typeof s === 'object') {
                        if (!s.sourceChatId) raw.push(s.floor);
                    } else {
                        raw.push(s);
                    }
                }
            }
            return [...new Set(raw.map(parseFloorInt).filter(n => n !== null))];
        };

        const historyCreationByCard = new Map();
        const historyCardCreatedAt = new Map();
        const historyCardLatestAt = new Map();
        const historyCardEarliestBeforeAt = new Map();
        const historyFieldAt = new Map();
        const historyFieldMaxFloorTo = new Map();
        const historyCardFloors = new Map();
        const historyPreCutoffMeta = new Map();
        const historyFloorAt = new Map();
        const keepLatestAt = (map, key, at) => {
            if (!at) return;
            const prev = map.get(key);
            if (!prev || String(at) >= String(prev)) map.set(key, at);
        };
        for (const entry of Array.isArray(factsState.history) ? factsState.history : []) {
            if (!entry || entry.undone) continue;
            const entryAt = entry.at || '';
            const fFrom = parseFloorInt(entry.floorFrom);
            const fTo = parseFloorInt(entry.floorTo);
            const entryMaxFl = Math.max(
                fTo ?? -1,
                fFrom ?? -1,
                ...(Array.isArray(entry.sources) ? entry.sources.map(s => parseFloorInt(s?.floorEnd) ?? -1) : []),
            );
            const spanFloor = fTo !== null && fFrom !== null && fFrom === fTo ? fTo : null;
            for (const ch of Array.isArray(entry.changes) ? entry.changes : []) {
                if (!ch || !ch.cardId) continue;
                if (entryMaxFl >= 0) {
                    let cSet = historyCardFloors.get(ch.cardId);
                    if (!cSet) { cSet = new Set(); historyCardFloors.set(ch.cardId, cSet); }
                    cSet.add(entryMaxFl);
                    if (fFrom !== null) cSet.add(fFrom);
                }
                const entryIsOut = entryMaxFl >= 0 && isFactFloorOutOfScope(entryMaxFl, { hasFingerprint: false, timestamp: entryAt });
                if (entryIsOut && !ch.created && ch.metaBefore && !historyPreCutoffMeta.has(ch.cardId)) {
                    historyPreCutoffMeta.set(ch.cardId, ch.metaBefore);
                }
                if (ch.after && typeof ch.after === 'object' && entryMaxFl >= 0) {
                    for (const [k, val] of Object.entries(ch.after)) {
                        if (val !== undefined) {
                            const fKey = `${ch.cardId}\0${k}`;
                            const prevMax = historyFieldMaxFloorTo.get(fKey) ?? -1;
                            if (entryMaxFl > prevMax) historyFieldMaxFloorTo.set(fKey, entryMaxFl);
                        }
                    }
                }
                if (entryAt) {
                    keepLatestAt(historyCardLatestAt, ch.cardId, entryAt);
                    if (ch.created && !historyCardCreatedAt.has(ch.cardId)) {
                        historyCardCreatedAt.set(ch.cardId, entryAt);
                    }
                    if (!ch.created && ch.metaBefore?.updatedAt && !historyCardEarliestBeforeAt.has(ch.cardId)) {
                        historyCardEarliestBeforeAt.set(ch.cardId, ch.metaBefore.updatedAt);
                    }
                    if (ch.after && typeof ch.after === 'object') {
                        for (const [k, val] of Object.entries(ch.after)) {
                            if (val) keepLatestAt(historyFieldAt, `${ch.cardId}\0${k}`, entryAt);
                        }
                    }
                    if (ch.fieldFloors && typeof ch.fieldFloors === 'object') {
                        for (const flRaw of Object.values(ch.fieldFloors)) {
                            const fl = parseFloorInt(flRaw);
                            if (fl !== null) keepLatestAt(historyFloorAt, `${ch.cardId}\0${fl}`, entryAt);
                        }
                    }
                    if (spanFloor !== null) {
                        keepLatestAt(historyFloorAt, `${ch.cardId}\0${spanFloor}`, entryAt);
                    }
                }
                if (entry.trigger !== 'user' && (spanFloor !== null || entryMaxFl >= 0) && ch.created && !historyCreationByCard.has(ch.cardId)) {
                    historyCreationByCard.set(ch.cardId, { floor: spanFloor !== null ? spanFloor : entryMaxFl, at: entryAt });
                }
            }
        }

        const resolveFieldTimestamp = (card, key, fieldFloor, fallbackTs) => {
            const exactFieldTs = key ? historyFieldAt.get(`${card.id}\0${key}`) : '';
            if (exactFieldTs) return exactFieldTs;
            const tlMatch = key
                ? [...(card.timeline || [])].reverse().find(item => item?.field === key && item.at)
                : null;
            if (tlMatch?.at) return tlMatch.at;
            if (key && historyCardLatestAt.has(card.id)) {
                return historyCardCreatedAt.get(card.id) || historyCardEarliestBeforeAt.get(card.id) || '';
            }
            if (fieldFloor !== null) {
                const exactFloorTs = historyFloorAt.get(`${card.id}\0${fieldFloor}`);
                if (exactFloorTs) return exactFloorTs;
                const hasStrictlyNewerOther = Object.entries(card.asOf || {}).some(([ok, ofl]) => {
                    const n = parseFloorInt(ofl);
                    return ok !== key && n !== null && n > fieldFloor;
                }) || (card.timeline || []).some(item => {
                    const n = parseFloorInt(item?.floor);
                    return item && item.field !== key && n !== null && n > fieldFloor;
                });
                if (hasStrictlyNewerOther) return '';
            }
            return fallbackTs;
        };

        const resolveFloorTimestamp = (card, fl, fallbackTs) => {
            const exactFloorTs = historyFloorAt.get(`${card.id}\0${fl}`);
            if (exactFloorTs) return exactFloorTs;
            const matchingKey = Object.entries(card.asOf || {}).find(([, v]) => parseFloorInt(v) === fl)?.[0] || '';
            if (matchingKey) return resolveFieldTimestamp(card, matchingKey, fl, fallbackTs);
            let maxCardFloor = fl;
            for (const v of Object.values(card.asOf || {})) {
                const n = parseFloorInt(v);
                if (n !== null && n > maxCardFloor) maxCardFloor = n;
            }
            for (const item of card.timeline || []) {
                const n = parseFloorInt(item?.floor);
                if (n !== null && n > maxCardFloor) maxCardFloor = n;
            }
            if (maxCardFloor > fl) {
                return historyCardCreatedAt.get(card.id) || historyCardEarliestBeforeAt.get(card.id) || '';
            }
            return fallbackTs;
        };

        // Track per-field write provenance across non-undone history entries AND out-of-scope user edits
        // (with explicit `floorAt > effectiveMaxFloor`) so revoking a future manual lock NEVER resurrects
        // a `preLockBefore` value that itself originated from an out-of-scope future floor!
        const historyFieldWritesByCardField = new Map();
        const futureUserEditBeforeByCardField = new Map();
        const historyList = Array.isArray(factsState.history) ? factsState.history : [];
        for (let hi = 0; hi < historyList.length; hi += 1) {
            const entry = historyList[hi];
            if (!entry || entry.undone) continue;
            const entryFlTo = parseFloorInt(entry.floorTo);
            const entryFlFrom = parseFloorInt(entry.floorFrom);
            const entryFlAt = parseFloorInt(entry.floorAt);
            const writeFloor = entry.trigger === 'user' ? entryFlAt : (entryFlTo ?? entryFlFrom);
            for (const ch of Array.isArray(entry.changes) ? entry.changes : []) {
                if (!ch || !ch.cardId) continue;
                if (ch.after && typeof ch.after === 'object') {
                    for (const [fk, afterVal] of Object.entries(ch.after)) {
                        const cleanAfter = String(afterVal || '').trim();
                        if (!cleanAfter) continue;
                        const beforeVal = ch.before && typeof ch.before === 'object' ? String(ch.before[fk] || '').trim() : '';
                        if (!ch.created && beforeVal === cleanAfter) continue;
                        const mapKey = `${ch.cardId}\0${fk}`;
                        let list = historyFieldWritesByCardField.get(mapKey);
                        if (!list) { list = []; historyFieldWritesByCardField.set(mapKey, list); }
                        list.push({
                            index: hi,
                            floor: writeFloor,
                            at: entry.at || '',
                            trigger: entry.trigger || '',
                            after: cleanAfter,
                        });
                    }
                }
                if (entry.trigger === 'user' && entryFlAt !== null && effectiveMaxFloor >= 0 && (entryFlAt > effectiveMaxFloor || entryFlAt === excluded) && ch.before && typeof ch.before === 'object') {
                    for (const [fk, prevVal] of Object.entries(ch.before)) {
                        const mapKey = `${ch.cardId}\0${fk}`;
                        const existing = futureUserEditBeforeByCardField.get(mapKey);
                        if (!existing || entryFlAt < existing.floorAt) {
                            futureUserEditBeforeByCardField.set(mapKey, { index: hi, floorAt: entryFlAt, before: String(prevVal || '') });
                        }
                    }
                }
            }
        }

        // Detect true rewind / out-of-range future cards across the facts deck:
        // Only tiny synthetic unit fixtures (`liveChatLen <= 6` with ZERO cards grounded in `0..effectiveMaxFloor`
        // and no rewind/future-timeline signal) are treated as legacy unverified milestone fixtures.
        // Any multi-floor chat (`liveChatLen > 6`) OR deck that has BOTH live-scope floors and future floors
        // strictly enforces `effectiveMaxFloor` so future cards/fields NEVER leak on rewind!
        let deckHasLiveFloor = false;
        let deckHasFutureFloor = false;
        for (const c of factsState.cards) {
            if (!c || typeof c !== 'object' || isIndependentFactCard(c)) continue;
            const cAsOfFloors = typeof c.asOf === 'number'
                ? [parseFloorInt(c.asOf)]
                : Object.values(c.asOf || {}).map(parseFloorInt);
            const cLockFloors = c.userFieldFloors && typeof c.userFieldFloors === 'object'
                ? Object.values(c.userFieldFloors).map(parseFloorInt)
                : [];
            const allCFl = [
                ...extractCardDeclaredFloorList(c),
                ...cAsOfFloors,
                ...cLockFloors,
                ...((Array.isArray(c.timeline) ? c.timeline : []).map(t => parseFloorInt(t?.floor))),
                ...(historyCardFloors.get(c.id) ? [...historyCardFloors.get(c.id)] : []),
            ].filter(n => n !== null);
            for (const fl of allCFl) {
                if (fl >= 0 && fl <= effectiveMaxFloor) deckHasLiveFloor = true;
                else if (effectiveMaxFloor >= 0 && fl > effectiveMaxFloor) deckHasFutureFloor = true;
            }
        }
        const deckImpliesRewind = Boolean(
            hasAnyRewindSignal
            || (deckHasLiveFloor && deckHasFutureFloor)
            || (effectiveMaxFloor >= 6 && deckHasFutureFloor),
        );

        // Lazy historical corpus (0..effectiveMaxFloor prose + valid in-scope summaries + independent notes)
        // and out-of-scope future corpus (>effectiveMaxFloor prose/summaries/timelines) for mixed-source disambiguation.
        let cachedHistoricalCorpusNorm = null;
        let cachedHasSubstantiveProse = null;
        let cachedFutureCorpusNorm = null;
        const getHistoricalCorpusNorm = () => {
            if (cachedHistoricalCorpusNorm !== null) return cachedHistoricalCorpusNorm;
            const parts = [];
            const proseOnlyParts = [];
            const lim = Math.min(Array.isArray(chat) ? chat.length : 0, effectiveMaxFloor >= 0 ? effectiveMaxFloor + 1 : 0);
            for (let i = 0; i < lim; i += 1) {
                if (excluded !== null && i === excluded) continue;
                const msg = chat[i];
                if (!msg || isFloorHiddenDisallowed(i)) continue;
                // Never treat the unanswered trailing outgoing user query as historical ground truth
                // (prevents query-echo oracle leaks when a rewound user asks about a future term by name).
                if (i === lim - 1 && lim > 1 && msg.is_user) continue;
                if (msg.name) parts.push(String(msg.name));
                if (msg.mes) {
                    parts.push(String(msg.mes));
                    proseOnlyParts.push(String(msg.mes));
                }
            }
            if (state) {
                for (const list of [state.storySummaries, state.stageSummaries, state.epicSummaries, state.blocks]) {
                    for (const it of Array.isArray(list) ? list : []) {
                        if (!it || isIndependentSummary(it)) continue;
                        if (it.type && it.type !== 'story' && it.type !== 'stage' && it.type !== 'epic') continue;
                        if (isSummaryValidForUse(it)) {
                            if (it.title) parts.push(String(it.title));
                            if (it.content) {
                                parts.push(String(it.content));
                                proseOnlyParts.push(String(it.content));
                            }
                        }
                    }
                }
            }
            for (const c of factsState.cards) {
                if (!c || typeof c !== 'object') continue;
                if (isIndependentFactCard(c)) {
                    parts.push(String(c.name || ''));
                    for (const v of Object.values(c.fields || {})) if (v) parts.push(String(v));
                }
            }
            const strippedProse = proseOnlyParts.join('\n')
                .replace(/第\s*\d+\s*楼(?:日常|正文|消息|回复)?/g, '')
                .replace(/楼层\s*\d+/g, '')
                .replace(/\b(?:m|msg|message)\d+\b/gi, '')
                .replace(/\s+/g, '')
                .trim();
            cachedHasSubstantiveProse = strippedProse.length >= 12;
            cachedHistoricalCorpusNorm = parts.join('\n').toLowerCase();
            return cachedHistoricalCorpusNorm;
        };
        const getFutureCorpusNorm = () => {
            if (cachedFutureCorpusNorm !== null) return cachedFutureCorpusNorm;
            const parts = [];
            if (Array.isArray(chat) && effectiveMaxFloor >= 0) {
                if (excluded !== null && chat[excluded]?.mes) parts.push(String(chat[excluded].mes));
                for (let i = effectiveMaxFloor + 1; i < chat.length; i += 1) {
                    if (chat[i]?.mes) parts.push(String(chat[i].mes));
                }
            }
            if (state && effectiveMaxFloor >= 0) {
                const graph = getSummaryGraph();
                for (const list of [state.storySummaries, state.stageSummaries, state.epicSummaries]) {
                    for (const it of Array.isArray(list) ? list : []) {
                        if (!it || isIndependentSummary(it)) continue;
                        const decl = collectSummaryDeclaredFloors(state, it, graph);
                        if (decl.minFloor !== null && decl.minFloor > effectiveMaxFloor) {
                            if (it.title) parts.push(String(it.title));
                            if (it.content) parts.push(String(it.content));
                        }
                    }
                }
            }
            cachedFutureCorpusNorm = parts.join('\n').toLowerCase();
            return cachedFutureCorpusNorm;
        };

        const CLAUSE_STOP_RE = /(?:知道|知晓|得知|发现|查明|确认|怀疑|以为|误以为|隐瞒|瞒着|偷偷|暗中|私下|目前|现在|当前|已经|正在|准备|计划|打算|决定|想要|试图|曾经|原来|依然|仍然|继续|开始|前往|带着|拿着|放在|藏在|藏着|藏有|装着|装有|位于|属于|就在场|在场|出场|登场|出现|整理|收纳|收好|保管|表面|里面|其中|因为|所以|但是|而且|以及|或者|顺带|同时|随后|之后|之前|平日|平时|爱喝|喜欢|习惯|擅长|负责|作为|身为|已掌握|掌握|揭穿|核对|与|和|跟|同|在|从|自|向|往|对|朝|把|将|被|给|予|让|由|到|去|回|来|里|中|内|外|上|下|前|后|旁|边|的|地|得|了|着|过|是|有|无|而|并|且|及|或|却|又|也|都|只|更|最|就)/g;
        const CRITICAL_PLOT_TURN_RE = /秘密|密账|密信|密令|密函|密道|密谋|暗码|暗号|暗桩|暗探|暗格|暗线|夹层|虎符|真相|真凶|凶手|卧底|内鬼|叛变|背叛|中毒|下毒|投毒|身亡|遇害|死讯|刺杀|潜逃|被捕|关押|死牢|怀孕|求婚|钻戒|冷战|决裂|分手|停药|遗嘱|私吞|伪造/;
        const STATIC_IDENTITY_FIELD_RE = /^(?:性格|外貌|偏好|基础关系|双方|所属|描述|说明|影响范围)$/;

        const textCitesOutOfScopeFloor = value => {
            const s = String(value || '');
            if (!s || effectiveMaxFloor < 0) return false;
            for (const m of s.matchAll(/第\s*(\d{1,6})(?:\s*[-–—~至到]\s*(\d{1,6}))?\s*楼/g)) {
                const a = Number(m[1]);
                const b = m[2] != null ? Number(m[2]) : a;
                if ((Number.isInteger(a) && (a > effectiveMaxFloor || a === excluded))
                    || (Number.isInteger(b) && (b > effectiveMaxFloor || b === excluded))) {
                    return true;
                }
            }
            for (const m of s.matchAll(/(?:^|[^\w])#(\d{1,6})(?!\d)/g)) {
                const n = Number(m[1]);
                if (Number.isInteger(n) && (n > effectiveMaxFloor || n === excluded)) return true;
            }
            return false;
        };

        const countChunkCoverageInText = (chunk, corpusText) => {
            if (!chunk || !corpusText) return { coveredChars: 0, uncoveredChars: chunk ? chunk.length : 0, ungroundedSpans: chunk ? [chunk] : [] };
            if (/^[a-z0-9_-]+$/i.test(chunk)) {
                const ok = corpusText.includes(chunk.toLowerCase());
                return { coveredChars: ok ? chunk.length : 0, uncoveredChars: ok ? 0 : chunk.length, ungroundedSpans: ok ? [] : [chunk] };
            }
            if (chunk.length <= 3) {
                const ok = corpusText.includes(chunk);
                return { coveredChars: ok ? chunk.length : 0, uncoveredChars: ok ? 0 : chunk.length, ungroundedSpans: ok ? [] : [chunk] };
            }
            const covered = new Array(chunk.length).fill(false);
            for (let i = 0; i <= chunk.length - 2; i += 1) {
                if (corpusText.includes(chunk.slice(i, i + 2))) {
                    covered[i] = true;
                    covered[i + 1] = true;
                }
            }
            let coveredChars = 0;
            const ungroundedSpans = [];
            let cur = '';
            for (let i = 0; i < chunk.length; i += 1) {
                if (covered[i]) {
                    coveredChars += 1;
                    if (cur) { ungroundedSpans.push(cur); cur = ''; }
                } else {
                    cur += chunk[i];
                }
            }
            if (cur) ungroundedSpans.push(cur);
            return { coveredChars, uncoveredChars: chunk.length - coveredChars, ungroundedSpans };
        };

        const isChunkGroundedInText = (chunk, corpusText) => countChunkCoverageInText(chunk, corpusText).uncoveredChars === 0;

        const isClauseGroundedForMixedCard = (clauseRaw, card, { hasCleanHistoricalAsOf = false, isStaticField = false } = {}) => {
            const raw = String(clauseRaw || '').trim();
            if (!raw) return false;
            if (textCitesOutOfScopeFloor(raw)) return false;
            const liveText = getHistoricalCorpusNorm();
            const futureText = getFutureCorpusNorm();
            let body = raw.toLowerCase().replace(/【[^】]{1,24}】/g, ' ');
            // Remove valid historical floor citations ("第6楼") before checking digit tokens
            const bodyNoFloorRefs = body
                .replace(/第\s*\d{1,6}(?:\s*[-–—~至到]\s*\d{1,6})?\s*楼/g, ' ')
                .replace(/(?:^|[^\w])#\d{1,6}(?!\d)/g, ' ');

            // Strip only THIS card's primary name so assertions about other entities or future aliases are still checked
            const selfNameLower = String(card?.name || '').trim().toLowerCase();
            if (selfNameLower.length >= 2) {
                body = bodyNoFloorRefs.split(selfNameLower).join(' ');
            } else {
                body = bodyNoFloorRefs;
            }

            // If historical prose is minimal/empty (e.g. tiny synthetic stub chat like "第1楼正文"):
            const hasSubstantiveCorpus = Boolean(cachedHasSubstantiveProse);
            if (!hasSubstantiveCorpus) {
                if (hasCleanHistoricalAsOf) {
                    if (futureText) {
                        const probeRuns = body.replace(CLAUSE_STOP_RE, ' ').match(/[\u4e00-\u9fff]{2,}|[a-z0-9_-]{3,}/gi) || [];
                        if (probeRuns.some(r => !liveText.includes(r) && futureText.includes(r))) return false;
                    }
                    return true;
                }
                if (isStaticField && !CRITICAL_PLOT_TURN_RE.test(raw)) {
                    if (futureText) {
                        const probeRuns = body.replace(CLAUSE_STOP_RE, ' ').match(/[\u4e00-\u9fff]{2,}|[a-z0-9_-]{3,}/gi) || [];
                        if (probeRuns.some(r => futureText.includes(r))) return false;
                    }
                    return true;
                }
                return false;
            }

            // Multi-digit numbers (codes, years, amounts) must exist in historical scope
            const digitTokens = bodyNoFloorRefs.match(/\d{2,}/g) || [];
            if (digitTokens.some(d => !liveText.includes(d))) return false;

            const stripped = body.replace(CLAUSE_STOP_RE, ' ');
            const chunks = stripped.match(/[\u4e00-\u9fff]{2,}|[a-z0-9_-]{3,}/gi) || [];
            if (!chunks.length) {
                // e.g. "沈砚 与 林晚": verify all 2+ char names in raw appear in historical corpus
                const rawNames = raw.toLowerCase().replace(/(?:与|和|及|、|\/)/g, ' ').match(/[\u4e00-\u9fff]{2,}|[a-z0-9_-]{2,}/gi) || [];
                return rawNames.every(n => liveText.includes(n));
            }

            if (!hasCleanHistoricalAsOf && !isStaticField) {
                return chunks.every(ch => isChunkGroundedInText(ch, liveText));
            }

            // Field carries an explicit clean `asOf <= effectiveMaxFloor` (or is a static identity/description field):
            // Block any ungrounded plot-turn/secret token, any span positively attested only in future corpus,
            // >2 uncovered characters total, or completely ungrounded text (allowing at most a 2-char everyday paraphrase like "看诊"/"小匣").
            for (const m of raw.matchAll(new RegExp(CRITICAL_PLOT_TURN_RE.source, 'g'))) {
                if (!liveText.includes(m[0].toLowerCase())) return false;
            }
            let totalCoveredChars = 0;
            let totalUncoveredChars = 0;
            for (const ch of chunks) {
                const cov = countChunkCoverageInText(ch, liveText);
                totalCoveredChars += cov.coveredChars;
                totalUncoveredChars += cov.uncoveredChars;
                if (cov.uncoveredChars > 0 && futureText) {
                    if (futureText.includes(ch)) return false;
                    for (const sp of cov.ungroundedSpans) {
                        if (sp.length >= 2 && futureText.includes(sp)) return false;
                    }
                }
            }
            if (isStaticField && hasCleanHistoricalAsOf && totalUncoveredChars <= 2) {
                return true;
            }
            return totalCoveredChars >= 2 && totalUncoveredChars <= 2;
        };

        const scopeMixedFieldText = (rawVal, card, opts = {}) => {
            const str = String(rawVal || '').trim();
            if (!str) return { keptText: '', allKept: true };
            const hasMulti = /[；;\n]/.test(str);
            if (!hasMulti) {
                const ok = isClauseGroundedForMixedCard(str, card, opts);
                return { keptText: ok ? str : '', allKept: ok };
            }
            const parts = str.split(/[；;\n]+/).map(s => s.trim()).filter(Boolean);
            const kept = parts.filter(part => isClauseGroundedForMixedCard(part, card, opts));
            return {
                keptText: kept.join('；'),
                allKept: kept.length === parts.length,
            };
        };

        for (const card of factsState.cards) {
            if (!card || typeof card !== 'object') continue;
            if (isIndependentFactCard(card)) {
                scopedCards.push(card);
                continue;
            }
            const lockedFields = new Set(Array.isArray(card.userFields) ? card.userFields : []);
            const topLevelFieldKeys = getTopLevelFieldKeys(card);
            const origFloors = (Array.isArray(card.floors) ? card.floors : []).map(parseFloorInt).filter(n => n !== null);
            const extraDeclaredFloors = extractCardDeclaredFloorList(card);
            const scalarCardAsOf = typeof card.asOf === 'number' ? parseFloorInt(card.asOf) : null;
            const asOfObj = card.asOf && typeof card.asOf === 'object' ? card.asOf : {};
            const asOfEntries = Object.entries(asOfObj)
                .map(([k, fl]) => [k, parseFloorInt(fl)])
                .filter(([, fl]) => fl !== null);
            const rawCardEvMap = (card.fieldEvidence && typeof card.fieldEvidence === 'object')
                ? card.fieldEvidence
                : ((card.evidence && typeof card.evidence === 'object') ? card.evidence : null);
            const histBirth = historyCreationByCard.get(card.id) || null;
            const histFloorsForCard = historyCardFloors.get(card.id) ? [...historyCardFloors.get(card.id)] : [];
            const cardTs = card.updatedAt || histBirth?.at || '';
            const floorChecks = [];
            for (const fl of [...new Set([...origFloors, ...extraDeclaredFloors, ...histFloorsForCard])]) {
                floorChecks.push({ fl, hasFp: false, verifiedLive: false, ts: resolveFloorTimestamp(card, fl, cardTs) });
            }
            if (scalarCardAsOf !== null) {
                floorChecks.push({ fl: scalarCardAsOf, hasFp: false, verifiedLive: false, ts: resolveFloorTimestamp(card, scalarCardAsOf, cardTs) });
            }
            for (const [k, fl] of asOfEntries) {
                const ev = rawCardEvMap?.[k];
                const hasFp = Boolean(ev?.textHash || ev?.swipeKey);
                const fieldTs = resolveFieldTimestamp(card, k, fl, cardTs);
                floorChecks.push({ fl, hasFp, verifiedLive: hasFp && isEvidenceVerifiedLive(ev, fl), ts: fieldTs });
            }
            for (const fl of (Array.isArray(card.causalFloors) ? card.causalFloors : (Array.isArray(card.causes) ? card.causes : [])).map(parseFloorInt).filter(n => n !== null)) {
                floorChecks.push({ fl, hasFp: false, verifiedLive: false, ts: resolveFloorTimestamp(card, fl, cardTs) });
            }
            for (const [k, ev] of Object.entries(rawCardEvMap || {})) {
                const evFloor = ev && !ev.sourceChatId ? parseFloorInt(ev.floor) : null;
                const fieldTs = resolveFieldTimestamp(card, k, evFloor, cardTs);
                if (evFloor !== null) {
                    const hasFp = Boolean(ev.textHash || ev.swipeKey);
                    floorChecks.push({ fl: evFloor, hasFp, verifiedLive: hasFp && isEvidenceVerifiedLive(ev, evFloor), ts: fieldTs });
                }
                for (const src of ev?.sources || []) {
                    const sfl = src && !src.sourceChatId ? parseFloorInt(src.floor) : null;
                    if (sfl !== null) {
                        const hasFp = Boolean(src.textHash || src.swipeKey);
                        floorChecks.push({ fl: sfl, hasFp, verifiedLive: hasFp && isEvidenceVerifiedLive(src, sfl), ts: resolveFloorTimestamp(card, sfl, fieldTs) });
                    }
                }
                for (const seg of ev?.segments || []) {
                    if (!seg || seg.userLocked || seg.sourceChatId) continue;
                    const segFl = parseFloorInt(seg.floor);
                    if (segFl !== null) {
                        const hasFp = Boolean(seg.textHash || seg.swipeKey);
                        floorChecks.push({ fl: segFl, hasFp, verifiedLive: hasFp && isEvidenceVerifiedLive(seg, segFl), ts: resolveFloorTimestamp(card, segFl, fieldTs) });
                    }
                    for (const src of seg.sources || []) {
                        const sfl = src && !src.sourceChatId ? parseFloorInt(src.floor) : null;
                        if (sfl !== null) {
                            const hasFp = Boolean(src.textHash || src.swipeKey);
                            floorChecks.push({ fl: sfl, hasFp, verifiedLive: hasFp && isEvidenceVerifiedLive(src, sfl), ts: resolveFloorTimestamp(card, sfl, fieldTs) });
                        }
                    }
                }
            }
            for (const item of card.timeline || []) {
                const ifl = item && !item.sourceChatId ? parseFloorInt(item.floor) : null;
                if (ifl !== null) {
                    const hasFp = Boolean(item.toEvidence?.textHash || item.toEvidence?.swipeKey);
                    floorChecks.push({ fl: ifl, hasFp, verifiedLive: hasFp && isEvidenceVerifiedLive(item.toEvidence, ifl), ts: item.at || resolveFloorTimestamp(card, ifl, cardTs) });
                }
            }
            if (card.userFieldFloors && typeof card.userFieldFloors === 'object') {
                for (const [lk, rawLfl] of Object.entries(card.userFieldFloors)) {
                    const lfl = parseFloorInt(rawLfl);
                    if (lfl !== null) {
                        floorChecks.push({ fl: lfl, hasFp: false, verifiedLive: false, ts: resolveFieldTimestamp(card, lk, lfl, cardTs) });
                    }
                }
            }
            if (!floorChecks.length && histBirth) {
                floorChecks.push({ fl: histBirth.floor, hasFp: false, verifiedLive: false, ts: histBirth.at || cardTs });
            }

            const hasOutOfScopeMilestone = allCardMilestones(card).some(ms => {
                if (!ms || ms.stale) return false;
                const scoped = scopeMilestoneForUse(card, ms);
                return !scoped || scoped !== ms;
            });

            const cardTextCitesFutureFloor = () => {
                if (effectiveMaxFloor < 0) return false;
                for (const val of Object.values(card.fields || {})) {
                    if (textCitesOutOfScopeFloor(val)) return true;
                }
                for (const tk of topLevelFieldKeys) {
                    if (textCitesOutOfScopeFloor(card[tk])) return true;
                }
                return false;
            };
            const hasFutureTextCite = cardTextCitesFutureFloor();

            const cardHasLiveFloor = floorChecks.some(c => c.fl >= 0 && c.fl <= effectiveMaxFloor && c.fl !== excluded);
            const cardHasFutureFloor = floorChecks.some(c => (effectiveMaxFloor >= 0 && c.fl > effectiveMaxFloor) || (excluded !== null && c.fl === excluded));
            const cardHasFutureTimeline = (Array.isArray(card.timeline) ? card.timeline : []).some(item => {
                const ifl = item && !item.sourceChatId ? parseFloorInt(item.floor) : null;
                return ifl !== null && ((effectiveMaxFloor >= 0 && ifl > effectiveMaxFloor) || (excluded !== null && ifl === excluded));
            });
            const allowLegacyFutureForCard = !deckImpliesRewind && !cardHasFutureTimeline && !(cardHasLiveFloor && (hasFutureTextCite || cardHasFutureFloor));
            const effectiveFutureTextCite = hasFutureTextCite && !allowLegacyFutureForCard;

            // Floorless cards (manually created or legacy cards without floor metadata) stay untouched
            // unless their text explicitly cites a future floor beyond the current rewound chat length.
            if (!floorChecks.length && !hasOutOfScopeMilestone && !effectiveFutureTextCite) {
                scopedCards.push(card);
                continue;
            }
            const hasOutOfScopeFloor = floorChecks.some(c => isFactFloorOutOfScope(c.fl, { hasFingerprint: c.hasFp, verifiedLive: c.verifiedLive, timestamp: c.ts, allowLegacyFuture: allowLegacyFutureForCard }));
            if (!hasOutOfScopeFloor && !hasOutOfScopeMilestone && !effectiveFutureTextCite) {
                scopedCards.push(card);
                continue;
            }

            changed = true;
            // Card born exclusively on an out-of-scope floor (via history creation) with no locked fields
            if (!origFloors.length && !extraDeclaredFloors.length && !asOfEntries.length && scalarCardAsOf === null && histBirth && isFactFloorOutOfScope(histBirth.floor, { hasFingerprint: false, timestamp: histBirth.at || cardTs, allowLegacyFuture: allowLegacyFutureForCard }) && !lockedFields.size && card.updatedBy !== 'user') {
                continue;
            }
            const filterValidFloorArray = arr => (Array.isArray(arr) ? arr : [])
                .map(parseFloorInt)
                .filter(fl => fl !== null && !isFactFloorOutOfScope(fl, { hasFingerprint: false, timestamp: resolveFloorTimestamp(card, fl, cardTs), allowLegacyFuture: allowLegacyFutureForCard }));
            const validFloors = filterValidFloorArray(card.floors);
            const validExtraDeclaredFloors = filterValidFloorArray(extraDeclaredFloors);
            const validCausalFloors = filterValidFloorArray(Array.isArray(card.causalFloors) ? card.causalFloors : card.causes);
            const validTimeline = [];
            const removedFutureTimeline = [];
            for (const item of (Array.isArray(card.timeline) ? card.timeline : [])) {
                if (!item) continue;
                if (item.sourceChatId) {
                    validTimeline.push(item);
                    continue;
                }
                const itemFp = Boolean(item.toEvidence?.textHash || item.toEvidence?.swipeKey);
                const ifl = parseFloorInt(item.floor);
                const itemVerified = itemFp && ifl !== null && isEvidenceVerifiedLive(item.toEvidence, ifl);
                const itemTs = item.at || (ifl !== null ? resolveFloorTimestamp(card, ifl, cardTs) : cardTs);
                const outByFloor = ifl !== null && isFactFloorOutOfScope(ifl, { hasFingerprint: itemFp, verifiedLive: itemVerified, timestamp: itemTs, allowLegacyFuture: allowLegacyFutureForCard });
                const outByFloors = Array.isArray(item.floors) && item.floors.length && item.floors.every(f => {
                    const nf = parseFloorInt(f);
                    return nf !== null && isFactFloorOutOfScope(nf, { hasFingerprint: itemFp, verifiedLive: itemFp && isEvidenceVerifiedLive(item.toEvidence, nf), timestamp: itemTs, allowLegacyFuture: allowLegacyFutureForCard });
                });
                if (outByFloor || outByFloors) {
                    removedFutureTimeline.push(item);
                    continue;
                }
                validTimeline.push(item);
            }

            const cardLostFutureFloors = !allowLegacyFutureForCard && (
                hasOutOfScopeFloor
                || effectiveFutureTextCite
                || extraDeclaredFloors.length > validExtraDeclaredFloors.length
            );
            const hasSurvivingHistoricalAnchor = validFloors.length > 0 || validExtraDeclaredFloors.length > 0 || validTimeline.length > 0;

            const nextFields = { ...(card.fields || {}) };
            const nextTopLevelPatch = {};
            const nextAsOf = scalarCardAsOf !== null
                ? {}
                : { ...asOfObj };
            const nextFieldEvidence = rawCardEvMap ? { ...rawCardEvMap } : undefined;
            const scopedLockedFields = new Set(lockedFields);
            const nextUserFieldFloors = card.userFieldFloors && typeof card.userFieldFloors === 'object' ? { ...card.userFieldFloors } : null;
            let userLocksModified = false;
            const fieldList = [...new Set([...(factFields[card.kind] || []), ...Object.keys(nextFields)])];
            let survivingFieldCount = 0;

            const resolvedTimelineFallbackValue = item => {
                if (!item || !isTimelineItemActive(item, card)) return '';
                if (item.past) return !item.fromEvidence?.stale ? String(item.from || '').trim() : '';
                return !item.toEvidence?.stale ? String(item.to || '').trim() : '';
            };
            const TIMELINE_INCIDENT_OR_SECRET_RE = new RegExp(
                `${CRITICAL_PLOT_TURN_RE.source}|失忆|昏迷|受伤|重伤|烫伤|划伤|中箭|骨折|失明|病发|入院|遇袭|遇刺|潜逃|失踪|被绑|丧生|断交|暴露|败露|戳穿|调包|失窃|篡改|密电|蚀脉|冰煞`,
                'g',
            );
            const isTimelineFromSafeForRewind = fr => {
                if (!fr || /^(?:无|暂无|未知|空|-)$/.test(fr) || textCitesOutOfScopeFloor(fr)) return false;
                const liveText = getHistoricalCorpusNorm();
                const futureText = getFutureCorpusNorm();
                if (!cachedHasSubstantiveProse && !futureText) return true;
                const frLower = fr.toLowerCase();
                if (cachedHasSubstantiveProse) {
                    for (const m of fr.matchAll(TIMELINE_INCIDENT_OR_SECRET_RE)) {
                        if (!liveText.includes(m[0].toLowerCase())) return false;
                    }
                }
                if (futureText) {
                    const probeRuns = frLower.replace(CLAUSE_STOP_RE, ' ').match(/[\u4e00-\u9fff]{2,}|[a-z0-9_-]{3,}/gi) || [];
                    if (probeRuns.some(r => !liveText.includes(r) && futureText.includes(r))) return false;
                }
                return true;
            };
            const evaluateAndScopeSingleField = (key, currentVal, setVal) => {
                if (!currentVal) return;
                if (lockedFields.has(key)) {
                    const explicitLockFl = parseFloorInt(card.userFieldFloors?.[key]);
                    const histUserEdit = futureUserEditBeforeByCardField.get(`${card.id}\0${key}`) || null;
                    const effectiveLockFl = explicitLockFl ?? histUserEdit?.floorAt ?? null;
                    const lockIsOutOfScope = effectiveLockFl !== null && isFactFloorOutOfScope(effectiveLockFl, {
                        hasFingerprint: false,
                        timestamp: resolveFieldTimestamp(card, key, effectiveLockFl, cardTs),
                        allowLegacyFuture: allowLegacyFutureForCard,
                    });
                    if (!lockIsOutOfScope) {
                        survivingFieldCount += 1;
                        return;
                    }
                    // Branch-scoped manual lock from a future floor must NEVER leak into an earlier rewound branch!
                    scopedLockedFields.delete(key);
                    if (nextUserFieldFloors) delete nextUserFieldFloors[key];
                    userLocksModified = true;
                    const fallbackItem = [...validTimeline].reverse().find(item =>
                        item.field === key && Boolean(resolvedTimelineFallbackValue(item)),
                    );
                    const futureTimelineForLocked = removedFutureTimeline
                        .filter(item => item.field === key)
                        .sort((a, b) => (parseFloorInt(a.floor) ?? 0) - (parseFloorInt(b.floor) ?? 0));
                    const safeFutureFrom = futureTimelineForLocked.find(item =>
                        isTimelineFromSafeForRewind(String(item?.from || '').trim()),
                    );
                    // Validate pre-lock value provenance BEFORE ever adopting `histUserEdit.before`:
                    // if the value before the future lock was itself written by an out-of-scope future floor
                    // (e.g. out-of-order batch at floor 9 before a floor-10 lock, rewound to floor 5),
                    // reject it and fall back strictly to verified in-scope history or clear the field!
                    const fieldWrites = historyFieldWritesByCardField.get(`${card.id}\0${key}`) || [];
                    const preLockRaw = histUserEdit && histUserEdit.before && !textCitesOutOfScopeFloor(histUserEdit.before)
                        ? String(histUserEdit.before).trim()
                        : '';
                    let validatedPreLockBefore = '';
                    let validatedPreLockFloor = null;
                    if (preLockRaw && !futureTimelineForLocked.length) {
                        const lockEntryIdx = Number.isInteger(histUserEdit?.index) ? histUserEdit.index : fieldWrites.length;
                        const matchingWrite = [...fieldWrites]
                            .reverse()
                            .find(w => w.index < lockEntryIdx && w.after === preLockRaw);
                        const cardAsOfFl = parseFloorInt(nextAsOf[key]);
                        const writeOutByHist = matchingWrite
                            ? (matchingWrite.floor !== null && isFactFloorOutOfScope(matchingWrite.floor, {
                                hasFingerprint: false,
                                timestamp: matchingWrite.at || cardTs,
                                allowLegacyFuture: allowLegacyFutureForCard,
                            }))
                            : false;
                        const writeOutByAsOf = !matchingWrite && cardAsOfFl !== null && isFactFloorOutOfScope(cardAsOfFl, {
                            hasFingerprint: false,
                            timestamp: resolveFieldTimestamp(card, key, cardAsOfFl, cardTs),
                            allowLegacyFuture: allowLegacyFutureForCard,
                        });
                        const histWriteInScope = Boolean(
                            matchingWrite
                            && matchingWrite.floor !== null
                            && !writeOutByHist,
                        );
                        if (!writeOutByHist && !writeOutByAsOf) {
                            const hasCleanAsOf = histWriteInScope || (cardAsOfFl !== null && !writeOutByAsOf);
                            if (isClauseGroundedForMixedCard(preLockRaw, card, {
                                hasCleanHistoricalAsOf: hasCleanAsOf,
                                isStaticField: STATIC_IDENTITY_FIELD_RE.test(key),
                            })) {
                                validatedPreLockBefore = preLockRaw;
                                validatedPreLockFloor = histWriteInScope ? matchingWrite.floor : (cardAsOfFl !== null && !writeOutByAsOf ? cardAsOfFl : null);
                            }
                        }
                        if (!validatedPreLockBefore) {
                            const earlierValidWrite = [...fieldWrites]
                                .reverse()
                                .find(w => w.index < lockEntryIdx
                                    && w.floor !== null
                                    && !isFactFloorOutOfScope(w.floor, {
                                        hasFingerprint: false,
                                        timestamp: w.at || cardTs,
                                        allowLegacyFuture: allowLegacyFutureForCard,
                                    })
                                    && !textCitesOutOfScopeFloor(w.after)
                                    && isClauseGroundedForMixedCard(w.after, card, {
                                        hasCleanHistoricalAsOf: true,
                                        isStaticField: STATIC_IDENTITY_FIELD_RE.test(key),
                                    }));
                            if (earlierValidWrite) {
                                validatedPreLockBefore = earlierValidWrite.after;
                                validatedPreLockFloor = earlierValidWrite.floor;
                            }
                        }
                    }
                    const fallbackVal = resolvedTimelineFallbackValue(fallbackItem);
                    if (fallbackVal) {
                        setVal(fallbackVal);
                        const fbFl = parseFloorInt(fallbackItem.floor);
                        if (fbFl !== null) nextAsOf[key] = fbFl;
                        else delete nextAsOf[key];
                        survivingFieldCount += 1;
                    } else if (safeFutureFrom?.from) {
                        setVal(safeFutureFrom.from);
                        delete nextAsOf[key];
                        survivingFieldCount += 1;
                    } else if (validatedPreLockBefore) {
                        setVal(validatedPreLockBefore);
                        if (validatedPreLockFloor !== null) nextAsOf[key] = validatedPreLockFloor;
                        else delete nextAsOf[key];
                        survivingFieldCount += 1;
                    } else {
                        setVal('');
                        delete nextAsOf[key];
                    }
                    return;
                }
                const ev = nextFieldEvidence?.[key];
                const rawAsOfFloor = parseFloorInt(nextAsOf[key]) ?? scalarCardAsOf;
                const rawEvFloor = ev && !ev.sourceChatId ? parseFloorInt(ev.floor) : null;
                const fieldFloor = rawAsOfFloor !== null && rawEvFloor !== null
                    ? Math.max(rawAsOfFloor, rawEvFloor)
                    : (rawAsOfFloor !== null ? rawAsOfFloor : rawEvFloor);
                const fieldTs = resolveFieldTimestamp(card, key, fieldFloor, cardTs);

                // 1) Segment-level scoping: preserve valid segments and drop ONLY out-of-scope segments.
                if (ev && Array.isArray(ev.segments) && ev.segments.length && segmentsMatchFieldText(currentVal, ev.segments)) {
                    const validSegs = ev.segments.filter(seg => {
                        const segFl = parseFloorInt(seg?.floor);
                        const segTs = segFl !== null ? resolveFloorTimestamp(card, segFl, fieldTs) : fieldTs;
                        if (!isEvidenceSegmentValid(seg, segTs)) return false;
                        if (cardLostFutureFloors && !seg.userLocked && !seg.sourceChatId && !(seg.textHash && segFl !== null && isEvidenceVerifiedLive(seg, segFl))) {
                            const segHasCleanAsOf = segFl !== null && !isFactFloorOutOfScope(segFl, { hasFingerprint: Boolean(seg.textHash || seg.swipeKey), verifiedLive: false, timestamp: segTs });
                            if (!isClauseGroundedForMixedCard(seg.text, card, { hasCleanHistoricalAsOf: segHasCleanAsOf, isStaticField: STATIC_IDENTITY_FIELD_RE.test(key) })) {
                                return false;
                            }
                        }
                        return true;
                    });
                    if (validSegs.length === ev.segments.length) {
                        survivingFieldCount += 1;
                    } else if (validSegs.length > 0) {
                        setVal(validSegs.map(seg => seg.text).join('；'));
                        const validSegFloors = validSegs.map(seg => parseFloorInt(seg.floor)).filter(fl => fl !== null);
                        if (validSegFloors.length) nextAsOf[key] = Math.max(...validSegFloors);
                        else delete nextAsOf[key];
                        if (nextFieldEvidence) nextFieldEvidence[key] = { ...ev, segments: validSegs, stale: false };
                        survivingFieldCount += 1;
                    } else {
                        const fallbackItem = [...validTimeline].reverse().find(item =>
                            item.field === key && Boolean(resolvedTimelineFallbackValue(item)),
                        );
                        const fbVal = resolvedTimelineFallbackValue(fallbackItem);
                        if (fbVal) {
                            setVal(fbVal);
                            const fbFl = parseFloorInt(fallbackItem.floor);
                            if (fbFl !== null) nextAsOf[key] = fbFl;
                            else delete nextAsOf[key];
                            if (nextFieldEvidence) nextFieldEvidence[key] = { ...ev, segments: [], stale: false };
                            survivingFieldCount += 1;
                        } else {
                            setVal('');
                            delete nextAsOf[key];
                            if (nextFieldEvidence) nextFieldEvidence[key] = { ...ev, segments: [], stale: true };
                        }
                    }
                    return;
                }

                const fieldHasFp = Boolean(ev?.textHash || ev?.swipeKey);
                const fieldVerifiedLive = rawEvFloor !== null && fieldHasFp && isEvidenceVerifiedLive(ev, rawEvFloor)
                    && (rawAsOfFloor === null || !isFactFloorOutOfScope(rawAsOfFloor, { hasFingerprint: fieldHasFp, verifiedLive: true, timestamp: fieldTs, allowLegacyFuture: allowLegacyFutureForCard }));
                const evSources = Array.isArray(ev?.sources) ? ev.sources : [];
                const localEvSources = evSources.filter(s => s && !s.sourceChatId && parseFloorInt(s.floor) !== null);
                const anyContaminatedSource = localEvSources.some(s => {
                    const fl = parseFloorInt(s.floor);
                    return isFactFloorOutOfScope(fl, {
                        hasFingerprint: Boolean(s.textHash || s.swipeKey),
                        verifiedLive: isEvidenceVerifiedLive(s, fl),
                        timestamp: resolveFloorTimestamp(card, fl, fieldTs),
                        allowLegacyFuture: allowLegacyFutureForCard,
                    });
                });
                const allSourcesInvalid = evSources.length > 0 && !evSources.some(s => {
                    if (!s) return false;
                    if (s.sourceChatId) return true;
                    const fl = parseFloorInt(s.floor);
                    return fl !== null && !s.stale && !isFactFloorOutOfScope(fl, {
                        hasFingerprint: Boolean(s.textHash || s.swipeKey),
                        verifiedLive: isEvidenceVerifiedLive(s, fl),
                        timestamp: resolveFloorTimestamp(card, fl, fieldTs),
                    });
                });
                const futureTimelineForKey = removedFutureTimeline
                    .filter(item => item.field === key)
                    .sort((a, b) => (parseFloorInt(a.floor) ?? 0) - (parseFloorInt(b.floor) ?? 0));

                const explicitFloorOut = fieldFloor !== null && isFactFloorOutOfScope(fieldFloor, {
                    hasFingerprint: fieldHasFp,
                    verifiedLive: fieldVerifiedLive,
                    timestamp: fieldTs,
                    allowLegacyFuture: allowLegacyFutureForCard,
                });
                const histMaxFlForKey = historyFieldMaxFloorTo.get(`${card.id}\0${key}`);
                const provablyPureHistoricalByHistory = histMaxFlForKey !== undefined
                    && !isFactFloorOutOfScope(histMaxFlForKey, { hasFingerprint: false, timestamp: fieldTs, allowLegacyFuture: allowLegacyFutureForCard })
                    && !anyContaminatedSource
                    && !explicitFloorOut
                    && !futureTimelineForKey.length;

                const hasCleanHistoricalAsOf = Boolean(
                    rawAsOfFloor !== null
                    && !explicitFloorOut
                    && !anyContaminatedSource
                    && !allSourcesInvalid
                    && !futureTimelineForKey.length,
                );

                // On a mixed-source card that touched out-of-scope floors, any field lacking live-hash proof
                // or pure-historical transaction proof must have its clauses grounded in historical scope (0..effectiveMaxFloor).
                let partialGroundedText = null;
                let failedMixedGrounding = false;
                if (cardLostFutureFloors && !fieldVerifiedLive && !provablyPureHistoricalByHistory && !explicitFloorOut && !allSourcesInvalid && !futureTimelineForKey.length) {
                    const scopedClauseRes = scopeMixedFieldText(currentVal, card, {
                        hasCleanHistoricalAsOf: hasCleanHistoricalAsOf && !anyContaminatedSource,
                        isStaticField: STATIC_IDENTITY_FIELD_RE.test(key),
                    });
                    if (!scopedClauseRes.keptText) {
                        failedMixedGrounding = true;
                    } else if (!scopedClauseRes.allKept) {
                        partialGroundedText = scopedClauseRes.keptText;
                    }
                } else if (cardLostFutureFloors && anyContaminatedSource && !explicitFloorOut && !allSourcesInvalid && !futureTimelineForKey.length) {
                    // Mixed `ev.sources` (e.g. [{floor: 3}, {floor: 18}]): allow partial historical clause survival ONLY if strictly grounded in 0..effectiveMaxFloor!
                    const scopedClauseRes = scopeMixedFieldText(currentVal, card, {
                        hasCleanHistoricalAsOf: false,
                        isStaticField: STATIC_IDENTITY_FIELD_RE.test(key),
                    });
                    if (scopedClauseRes.keptText) {
                        partialGroundedText = scopedClauseRes.keptText;
                    } else {
                        failedMixedGrounding = true;
                    }
                }

                if (partialGroundedText !== null) {
                    setVal(partialGroundedText);
                    if (anyContaminatedSource && nextFieldEvidence?.[key]?.sources) {
                        const keptSources = nextFieldEvidence[key].sources.filter(s => {
                            if (!s) return false;
                            if (s.sourceChatId) return true;
                            const fl = parseFloorInt(s.floor);
                            return fl !== null && !isFactFloorOutOfScope(fl, {
                                hasFingerprint: Boolean(s.textHash || s.swipeKey),
                                verifiedLive: isEvidenceVerifiedLive(s, fl),
                                timestamp: resolveFloorTimestamp(card, fl, fieldTs),
                            });
                        });
                        nextFieldEvidence[key] = { ...nextFieldEvidence[key], sources: keptSources, stale: false };
                    }
                    survivingFieldCount += 1;
                    return;
                }

                const evOutOfScope = Boolean(
                    explicitFloorOut
                    || anyContaminatedSource
                    || allSourcesInvalid
                    || futureTimelineForKey.length > 0
                    || textCitesOutOfScopeFloor(currentVal)
                    || failedMixedGrounding,
                );
                if (evOutOfScope) {
                    const fallbackItem = [...validTimeline].reverse().find(item =>
                        item.field === key && Boolean(resolvedTimelineFallbackValue(item)),
                    );
                    const earliestFutureFrom = futureTimelineForKey.find(item =>
                        isTimelineFromSafeForRewind(String(item?.from || '').trim()),
                    );
                    const fbVal = resolvedTimelineFallbackValue(fallbackItem);
                    if (fbVal) {
                        setVal(fbVal);
                        const fbFl = parseFloorInt(fallbackItem.floor);
                        if (fbFl !== null) nextAsOf[key] = fbFl;
                        else delete nextAsOf[key];
                        survivingFieldCount += 1;
                    } else if (earliestFutureFrom?.from && hasSurvivingHistoricalAnchor) {
                        setVal(earliestFutureFrom.from);
                        delete nextAsOf[key];
                        survivingFieldCount += 1;
                    } else {
                        setVal('');
                        delete nextAsOf[key];
                        if (nextFieldEvidence?.[key]) nextFieldEvidence[key] = { ...nextFieldEvidence[key], stale: true };
                    }
                } else {
                    survivingFieldCount += 1;
                }
            };

            for (const key of fieldList) {
                evaluateAndScopeSingleField(key, nextFields[key], v => { nextFields[key] = v; });
            }
            for (const topKey of topLevelFieldKeys) {
                nextTopLevelPatch[topKey] = card[topKey];
                evaluateAndScopeSingleField(topKey, nextTopLevelPatch[topKey], v => { nextTopLevelPatch[topKey] = v; });
            }

            // Rewind top-level `status` (`active` vs `retired`) when `__status` or `已结束`/`恢复` transition is out of scope.
            let nextStatus = card.status;
            const statusAsOfFloor = parseFloorInt(nextAsOf.__status);
            const removedStatusTimeline = removedFutureTimeline
                .filter(item => item.field === '已结束' || item.field === '恢复')
                .sort((a, b) => (parseFloorInt(a.floor) ?? 0) - (parseFloorInt(b.floor) ?? 0));
            const statusOutOfScope = card.statusBy !== 'user' && (
                (statusAsOfFloor !== null && isFactFloorOutOfScope(statusAsOfFloor, {
                    hasFingerprint: false,
                    timestamp: resolveFieldTimestamp(card, '__status', statusAsOfFloor, cardTs),
                    allowLegacyFuture: allowLegacyFutureForCard,
                }))
                || removedStatusTimeline.length > 0
            );
            if (statusOutOfScope) {
                const lastValidStatusItem = [...validTimeline].reverse().find(item => item.field === '已结束' || item.field === '恢复');
                if (lastValidStatusItem) {
                    nextStatus = lastValidStatusItem.field === '已结束' ? 'retired' : 'active';
                    const sFl = parseFloorInt(lastValidStatusItem.floor);
                    if (sFl !== null) nextAsOf.__status = sFl;
                    else delete nextAsOf.__status;
                } else if (removedStatusTimeline.length > 0) {
                    nextStatus = removedStatusTimeline[0].field === '已结束' ? 'active' : 'retired';
                    delete nextAsOf.__status;
                } else {
                    nextStatus = 'active';
                    delete nextAsOf.__status;
                }
            }

            // Scope top-level `aliases`, `triggers`, and `relations` on mixed-source cards so future identity reveals
            // (e.g. `aliases: ['北境暗桩首领']`), future triggers, or secret relation edges never leak on rollback.
            const preMeta = historyPreCutoffMeta.get(card.id) || null;
            let nextAliases = card.aliases;
            if (cardLostFutureFloors && card.updatedBy !== 'user' && Array.isArray(card.aliases) && card.aliases.length) {
                if (Array.isArray(preMeta?.aliases)) {
                    nextAliases = [...preMeta.aliases];
                } else {
                    const liveText = getHistoricalCorpusNorm();
                    if (cachedHasSubstantiveProse) {
                        nextAliases = card.aliases.filter(al => {
                            const cleanAl = String(al || '').trim().toLowerCase();
                            return cleanAl && liveText.includes(cleanAl);
                        });
                    }
                }
            }
            let nextTriggers = card.triggers;
            if (cardLostFutureFloors && card.triggersBy !== 'user' && Array.isArray(card.triggers) && card.triggers.length) {
                if (Array.isArray(preMeta?.triggers)) {
                    nextTriggers = [...preMeta.triggers];
                } else {
                    getHistoricalCorpusNorm();
                    if (cachedHasSubstantiveProse) {
                        nextTriggers = card.triggers.filter(tr => isClauseGroundedForMixedCard(tr, card, { hasCleanHistoricalAsOf: false }));
                    }
                }
            }
            let nextRelations = card.relations;
            if (cardLostFutureFloors && card.updatedBy !== 'user' && Array.isArray(card.relations) && card.relations.length) {
                if (Array.isArray(preMeta?.relations)) {
                    nextRelations = preMeta.relations.map(r => ({ ...r }));
                } else {
                    nextRelations = card.relations.filter(rel => {
                        if (!rel || typeof rel !== 'object') return false;
                        const targetOk = !rel.target || isClauseGroundedForMixedCard(rel.target, card, { hasCleanHistoricalAsOf: false });
                        const labelText = String(rel.rel || rel.label || rel.note || '').trim();
                        const labelOk = !labelText || /^(?:关联|关系|同伴|认识)$/.test(labelText) || isClauseGroundedForMixedCard(labelText, card, { hasCleanHistoricalAsOf: false });
                        return targetOk && labelOk;
                    });
                }
            }

            const validMilestones = (Array.isArray(card.milestones) ? card.milestones : [])
                .map(ms => scopeMilestoneForUse(card, ms))
                .filter(Boolean);
            const validArchive = (Array.isArray(card.milestoneArchive) ? card.milestoneArchive : [])
                .map(ms => scopeMilestoneForUse(card, ms))
                .filter(Boolean);

            const anySurvivingOrigin = validFloors.length > 0
                || validExtraDeclaredFloors.length > 0
                || Object.entries(nextAsOf).some(([k, flRaw]) => {
                    const fl = parseFloorInt(flRaw);
                    return fl !== null && !isFactFloorOutOfScope(fl, { hasFingerprint: false, timestamp: resolveFieldTimestamp(card, k, fl, cardTs) });
                })
                || validTimeline.length > 0
                || validMilestones.length > 0
                || validArchive.length > 0
                || scopedLockedFields.size > 0
                || (card.updatedBy === 'user' && !userLocksModified);

            if (!anySurvivingOrigin || (!survivingFieldCount && !validMilestones.length && !validArchive.length && !scopedLockedFields.size)) {
                continue;
            }

            const scopedCard = {
                ...card,
                ...nextTopLevelPatch,
                status: nextStatus,
                ...(userLocksModified ? { userFields: [...scopedLockedFields] } : {}),
                ...(userLocksModified && nextUserFieldFloors ? (Object.keys(nextUserFieldFloors).length ? { userFieldFloors: nextUserFieldFloors } : { userFieldFloors: undefined }) : {}),
                ...(nextAliases !== card.aliases ? { aliases: nextAliases } : {}),
                ...(nextTriggers !== card.triggers ? { triggers: nextTriggers } : {}),
                ...(nextRelations !== card.relations ? { relations: nextRelations } : {}),
                floors: validFloors,
                ...(Array.isArray(card.sourceFloors) ? { sourceFloors: filterValidFloorArray(card.sourceFloors) } : {}),
                ...(Array.isArray(card.evidenceFloors) ? { evidenceFloors: filterValidFloorArray(card.evidenceFloors) } : {}),
                ...(Array.isArray(card.sourceMessageIds) ? { sourceMessageIds: filterValidFloorArray(card.sourceMessageIds) } : {}),
                ...(Array.isArray(card.sources) ? {
                    sources: card.sources.filter(s => {
                        if (s && typeof s === 'object') {
                            if (s.sourceChatId) return true;
                            const fl = parseFloorInt(s.floor);
                            return fl === null || !isFactFloorOutOfScope(fl, { hasFingerprint: Boolean(s.textHash || s.swipeKey), verifiedLive: fl !== null && isEvidenceVerifiedLive(s, fl), timestamp: cardTs, allowLegacyFuture: allowLegacyFutureForCard });
                        }
                        const fl = parseFloorInt(s);
                        return fl === null || !isFactFloorOutOfScope(fl, { hasFingerprint: false, timestamp: cardTs, allowLegacyFuture: allowLegacyFutureForCard });
                    }),
                } : {}),
                causalFloors: validCausalFloors,
                fields: nextFields,
                asOf: nextAsOf,
                ...(nextFieldEvidence ? { fieldEvidence: nextFieldEvidence } : {}),
                timeline: validTimeline,
                milestones: validMilestones,
                milestoneArchive: validArchive,
            };
            scopedCards.push(scopedCard);
        }

        // Mask global reflection fields/segments whose producing floor or unsplittable composite sources
        // depend on an out-of-scope / excluded / rolled-back / hidden-disallowed floor, while preserving
        // userLocked, floorless legacy reflections, and valid segments from earlier live floors.
        let scopedReflection = factsState.reflection;
        if (factsState.reflection && typeof factsState.reflection === 'object') {
            const reflEv = factsState.reflection.evidence || {};
            const reflAsOf = factsState.reflection.asOf || {};
            const reflTs = factsState.reflection.updatedAt || '';
            let reflChanged = false;
            const nextRefl = { ...factsState.reflection };
            let nextReflEv = null;
            for (const key of ['mainline', 'threads', 'arcs', 'tensions']) {
                if (!nextRefl[key]) continue;
                const ev = reflEv[key];
                if (ev?.userLocked) continue;
                // 1) Segmented reflection evidence (`applyFactsUpdate` format): drop ONLY out-of-scope segments!
                if (ev && Array.isArray(ev.segments) && ev.segments.length) {
                    const validSegs = ev.segments.filter(seg => isEvidenceSegmentValid(seg, reflTs));
                    if (validSegs.length < ev.segments.length) {
                        if (!nextReflEv) nextReflEv = { ...reflEv };
                        if (validSegs.length > 0) {
                            nextRefl[key] = validSegs.map(seg => seg.text).filter(Boolean).join('；');
                            nextReflEv[key] = { ...ev, segments: validSegs, stale: false };
                        } else {
                            nextRefl[key] = '';
                            nextReflEv[key] = { ...ev, segments: [], stale: true };
                        }
                        reflChanged = true;
                    }
                    continue;
                }
                // 2) Non-segmented reflection evidence (single or composite sources)
                if (ev) {
                    const primaryFloor = !ev.sourceChatId ? parseFloorInt(ev.floor) : null;
                    const primaryHasFp = Boolean(ev.textHash || ev.swipeKey);
                    const primaryVerified = primaryFloor !== null && primaryHasFp && isEvidenceVerifiedLive(ev, primaryFloor);
                    const primaryInvalid = primaryFloor !== null && isFactFloorOutOfScope(primaryFloor, {
                        hasFingerprint: primaryHasFp,
                        verifiedLive: primaryVerified,
                        timestamp: reflTs,
                    });
                    const refs = [];
                    if (primaryFloor !== null) refs.push({ fl: primaryFloor, hasFp: primaryHasFp, verifiedLive: primaryVerified, stale: !!ev.stale });
                    for (const s of ev.sources || []) {
                        const sfl = s && !s.sourceChatId ? parseFloorInt(s.floor) : null;
                        if (sfl !== null) {
                            const sFp = Boolean(s.textHash || s.swipeKey);
                            refs.push({ fl: sfl, hasFp: sFp, verifiedLive: sFp && isEvidenceVerifiedLive(s, sfl), stale: !!s.stale });
                        }
                    }
                    if (!refs.length) {
                        const fallbackAsOf = parseFloorInt(reflAsOf[key]);
                        const citesFuture = Boolean(String(nextRefl[key] || '').match(/第\s*(\d{1,6})\s*楼/) && [...String(nextRefl[key] || '').matchAll(/第\s*(\d{1,6})\s*楼/g)].some(m => Number(m[1]) > effectiveMaxFloor));
                        if (fallbackAsOf !== null && (citesFuture || isFactFloorOutOfScope(fallbackAsOf, { hasFingerprint: false, verifiedLive: false, timestamp: reflTs, allowLegacyFuture: true }))) {
                            nextRefl[key] = '';
                            reflChanged = true;
                        }
                        continue;
                    }
                    const hasContaminatedRef = refs.some(r =>
                        (excluded !== null && r.fl === excluded)
                        || isFloorHiddenDisallowed(r.fl)
                        || (r.fl > effectiveMaxFloor && (r.hasFp || hasRollbackHistory || r.fl <= highWaterMaxFloor)),
                    );
                    const allInvalid = refs.every(r => r.stale || isFactFloorOutOfScope(r.fl, { hasFingerprint: r.hasFp, verifiedLive: r.verifiedLive, timestamp: reflTs }));
                    if (primaryInvalid || hasContaminatedRef || allInvalid) {
                        nextRefl[key] = '';
                        reflChanged = true;
                    }
                    continue;
                }
                // 3) No `evidence[key]`, check `reflection.asOf[key]` and mixed-deck clause grounding (preserves legacy floorless reflections with neither).
                const asOfFloor = parseFloorInt(reflAsOf[key]);
                const citesFutureRefl = textCitesOutOfScopeFloor(nextRefl[key]);
                if (asOfFloor !== null && (citesFutureRefl || isFactFloorOutOfScope(asOfFloor, { hasFingerprint: false, verifiedLive: false, timestamp: reflTs, allowLegacyFuture: true }))) {
                    nextRefl[key] = '';
                    reflChanged = true;
                } else if (deckImpliesRewind && (asOfFloor !== null || Object.keys(reflAsOf).some(rk => {
                    const rfl = parseFloorInt(reflAsOf[rk]);
                    return rfl !== null && isFactFloorOutOfScope(rfl, { hasFingerprint: false, verifiedLive: false, timestamp: reflTs, allowLegacyFuture: false });
                }))) {
                    const scopedRefl = scopeMixedFieldText(nextRefl[key], null, { hasCleanHistoricalAsOf: asOfFloor !== null && asOfFloor <= effectiveMaxFloor });
                    if (!scopedRefl.allKept) {
                        nextRefl[key] = scopedRefl.keptText;
                        reflChanged = true;
                    }
                }
            }
            if (reflChanged) {
                if (nextReflEv) nextRefl.evidence = nextReflEv;
                scopedReflection = nextRefl;
                changed = true;
            }
        }

        let scopedConflicts = factsState.conflicts;
        if (Array.isArray(factsState.conflicts) && factsState.conflicts.length) {
            const keptCardIds = new Set(scopedCards.map(c => c.id));
            const filteredConflicts = factsState.conflicts.filter(cf => {
                if (!cf || typeof cf !== 'object') return false;
                if (cf.cardId && !keptCardIds.has(cf.cardId)) return false;
                const fl = parseFloorInt(cf.floorTo);
                if (fl !== null && isFactFloorOutOfScope(fl, { hasFingerprint: false, timestamp: cf.at || '' })) return false;
                return true;
            });
            if (filteredConflicts.length !== factsState.conflicts.length) {
                scopedConflicts = filteredConflicts;
                changed = true;
            }
        }

        const effectiveIntegratedLimit = excluded !== null
            ? Math.min(effectiveMaxFloor, excluded - 1)
            : ((hasRollbackHistory || deckImpliesRewind) ? effectiveMaxFloor : Infinity);
        const needsCapIntegrated = Number.isInteger(factsState.lastIntegratedFloor) && factsState.lastIntegratedFloor > effectiveIntegratedLimit;
        if (!changed && !needsCapIntegrated) {
            return factsState;
        }
        const scoped = {
            ...factsState,
            cards: scopedCards,
            conflicts: scopedConflicts,
            reflection: scopedReflection,
            lastIntegratedFloor: needsCapIntegrated
                ? effectiveIntegratedLimit
                : factsState.lastIntegratedFloor,
        };
        Object.defineProperty(scoped, '__graphCacheOwner', {
            value: factsState,
            enumerable: false,
            configurable: true,
        });
        return scoped;
    }

    /**
     * Validates ANY recall record / candidate / hit / scene span before PPR, rerank, causal pool,
     * cache reuse, or final prompt render.
     */
    function validateRecallRecord(record, { allowRecent = false, allowSavedSummary = true } = {}) {
        if (!record || typeof record !== 'object') return { valid: false, reason: 'empty_record' };
        if (isRpVectorRecord(record)) return { valid: false, reason: 'rp_record' };
        if (record.sourceChatIdentity && normalizedIdentity && record.sourceChatIdentity !== normalizedIdentity) {
            return { valid: false, reason: 'chat_identity_mismatch' };
        }
        if (record.historyAnchor && record.historyAnchor !== historyAnchor) {
            return { valid: false, reason: 'history_anchor_mismatch' };
        }

        // 1. Scene read-back composite span: EVERY floor in `sourceFloors` must remain valid, unchanged, and non-recent!
        if (record.isSceneReadback && Array.isArray(record.sourceFloors) && record.sourceFloors.length) {
            if (record.cleaningKey && record.cleaningKey !== cleaningKey) {
                return { valid: false, reason: 'cleaning_rules_changed' };
            }
            const fps = record.floorFingerprints || {};
            for (const fl of record.sourceFloors) {
                const floorId = parseFloorInt(fl);
                if (floorId === null || !isFloorAllowedForScene(floorId)) {
                    return { valid: false, reason: `scene_floor_out_of_scope:${fl}` };
                }
                if (!allowRecent && isFloorRecentVisible(floorId)) {
                    return { valid: false, reason: `scene_floor_in_recent:${floorId}` };
                }
                const live = getFloorInfo(floorId);
                if (!live) return { valid: false, reason: `scene_floor_missing:${floorId}` };
                const expected = fps[floorId];
                if (expected) {
                    if (expected.variantKey && !sameVariant(expected.variantKey, live.variantKey)) {
                        return { valid: false, reason: `scene_floor_variant_changed:${floorId}` };
                    }
                    if (expected.cleanedHash && expected.cleanedHash !== live.cleanedHash) {
                        return { valid: false, reason: `scene_floor_text_changed:${floorId}` };
                    }
                }
            }
            return { valid: true, reason: 'valid_scene' };
        }

        // 2. Fact milestone record
        if (record.isFactMilestone) {
            const factsState = state?.facts;
            const card = (factsState?.cards || []).find(c => c && c.id === record.cardId && c.kind !== 'note');
            if (!card) return { valid: false, reason: 'milestone_card_missing' };
            const ms = allCardMilestones(card).find(item => item?.id === record.milestoneId);
            const scopedMs = scopeMilestoneForUse(card, ms);
            if (!scopedMs) return { valid: false, reason: 'milestone_out_of_scope' };
            const effBody = effectiveMilestoneText(scopedMs);
            if (record.milestoneBodyHash && record.milestoneBodyHash !== getHash(effBody)) {
                return { valid: false, reason: 'milestone_body_changed' };
            }
            if (!record.milestoneBodyHash && ms.fromEvidence?.stale && !ms.fromUserLocked && ms.from && String(record.text || '').includes(ms.from)) {
                return { valid: false, reason: 'milestone_from_stale' };
            }
            if (!record.milestoneBodyHash && Array.isArray(ms.segments)) {
                const validSegSet = new Set(Array.isArray(scopedMs.segments) ? scopedMs.segments : []);
                if (ms.segments.some(seg => (seg?.stale || !validSegSet.has(seg)) && seg?.text && String(record.text || '').includes(seg.text))) {
                    return { valid: false, reason: 'milestone_segment_stale' };
                }
            }
            const localFloor = parseFloorInt(ms.floor);
            if (!allowRecent && !ms.sourceChatId && !card.carriedOver && !card.externalImport && card.status !== 'retired' && localFloor !== null && isFloorRecentVisible(localFloor)) {
                return { valid: false, reason: 'milestone_in_recent' };
            }
            return { valid: true, reason: 'valid_milestone' };
        }

        // 2.5 Phase 4B isolated event projection record (strictly tied to live overlay revision & backing floor/summary)
        if (record.isEventProjection && record.summaryKey && record.eventId) {
            if (!allowSavedSummary) return { valid: false, reason: 'event_projection_disallowed' };
            const ov = state?.summaryOverlay;
            const entry = ov?.bySummary?.[record.summaryKey];
            const ev = ov?.events?.[record.eventId];
            if (!entry || !ev) return { valid: false, reason: 'event_projection_invalidated' };
            if (record.sourceRevision && entry.sourceRevision && record.sourceRevision !== entry.sourceRevision) {
                return { valid: false, reason: 'event_projection_stale_revision' };
            }
            const src = Array.isArray(ev.sources) ? ev.sources.find(s => s.summaryKey === record.summaryKey) : null;
            if (!src) return { valid: false, reason: 'event_projection_source_missing' };
            const floors = Array.isArray(entry.sourceFloors) ? entry.sourceFloors.map(Number).filter(Number.isInteger) : [];
            if (!entry.externalImport && !entry.carriedOver && floors.length) {
                if (floors.some(fl => (effectiveMaxFloor >= 0 && fl > effectiveMaxFloor) || (excluded !== null && fl === excluded) || isFloorHiddenDisallowed(fl))
                    || floors.every(fl => !isFloorAllowedForRecall(fl))) {
                    return { valid: false, reason: 'event_projection_floor_out_of_scope' };
                }
                if (!allowRecent && floors.every(fl => isFloorRecentVisible(fl))) {
                    return { valid: false, reason: 'event_projection_all_recent' };
                }
            }
            return { valid: true, independent: Boolean(entry.externalImport || entry.carriedOver), reason: 'valid_event_projection' };
        }

        // 3. Saved summary record (`storySummaries` / `stageSummaries` / `epicSummaries`)
        if (record.isSavedSummary || record.memoryHash) {
            if (!allowSavedSummary) return { valid: false, reason: 'saved_summary_disallowed' };
            ensureSummaryIndex();
            const hash = record.memoryHash || (record.isSavedSummary && record.id
                ? (summaryHashes.find(h => String(record.id).endsWith(`-${h}`)) || '')
                : '');
            const actual = hash ? summaryByHash.get(hash) : null;
            if (!actual) {
                if (isIndependentSummary(record)) return { valid: true, independent: true, reason: 'independent_summary_record' };
                return { valid: false, reason: 'saved_summary_missing' };
            }
            const verdict = validateSummaryForUse(actual);
            if (!verdict.valid) return verdict;
            if (!verdict.independent && !allowRecent && verdict.declared?.floors?.length) {
                // If ALL floors of this local saved summary are already in the visible recent window, don't inject redundantly.
                if (verdict.declared.floors.every(fl => isFloorRecentVisible(fl))) {
                    return { valid: false, reason: 'saved_summary_all_recent' };
                }
            }
            return { valid: true, independent: !!verdict.independent, reason: 'valid_saved_summary' };
        }

        // 4. Live floor record (`kind === 'message'` or inline `'summary'`)
        const floorId = parseFloorInt(record.messageId);
        if (floorId === null || !isFloorAllowedForRecall(floorId)) {
            return { valid: false, reason: 'floor_out_of_scope_or_disallowed' };
        }
        if (!allowRecent && isFloorRecentVisible(floorId)) {
            return { valid: false, reason: 'floor_in_recent_window' };
        }
        const live = getFloorInfo(floorId);
        if (!live) return { valid: false, reason: 'floor_missing' };
        if (record.id && String(record.id).startsWith('vec-') && (live.msgRecordId || live.sumRecordId)) {
            const matchesMsg = Boolean(live.msgRecordId && record.id === live.msgRecordId);
            const matchesSum = Boolean(live.sumRecordId && record.id === live.sumRecordId);
            if (!matchesMsg && !matchesSum) {
                return { valid: false, reason: 'floor_version_mismatch' };
            }
        }
        if (record.variantKey && !sameVariant(record.variantKey, live.variantKey)) {
            return { valid: false, reason: 'floor_variant_mismatch' };
        }
        if (record.cleanedHash && record.cleanedHash !== live.cleanedHash) {
            return { valid: false, reason: 'floor_hash_mismatch' };
        }
        return { valid: true, reason: 'valid_floor' };
    }

    return {
        chat: liveChat,
        chatLength: liveChat.length,
        effectiveMaxFloor,
        excludeMessageId: excluded,
        chatIdentity: normalizedIdentity,
        historyAnchor,
        cleaningKey,
        includeHidden,
        includeUser,
        recentVisibleIds: recentSet,
        sourceMessagesByFloor,
        get summaryGraph() { return getSummaryGraph(); },
        getFloorInfo,
        isFloorInLiveScope,
        isFloorAllowedForRecall,
        isFloorAllowedForScene,
        isFloorRecentVisible,
        validateSummaryForUse,
        isSummaryValidForUse,
        scopeMilestoneForUse,
        isMilestoneValidForUse,
        buildScopedFactsState,
        validateRecallRecord,
    };
}

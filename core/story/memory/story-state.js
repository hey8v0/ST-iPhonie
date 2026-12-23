import { getHash, stripConfiguredTags, parseList, POST_REPLY_TAGS, stripPostReplyTags } from '../shared/text.js';
import { registerSummaryChat, resolveSummaryGraph, getSummaryStatus, swipeSpellings, registerCapturedSourcesDigest } from './summary-provenance.js';

export const semanticKinds = ['text', 'person', 'item', 'plan', 'location'];
const clone = value => JSON.parse(JSON.stringify(value));
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const uid = prefix => `${prefix}-${globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
const runtime = new WeakMap();
const pending = new WeakMap();
const blockedKeys = new Set(['__proto__', 'prototype', 'constructor']);

export function ensureTableIdentity(table) {
    table.id ||= uid('table');
    table.columnIds = (table.columns || []).map((_, i) => table.columnIds?.[i] || uid('column'));
    table.rowIds = (table.rows || []).map((_, i) => table.rowIds?.[i] || uid('row'));
    table.columnKinds = (table.columns || []).map((_, i) => semanticKinds.includes(table.columnKinds?.[i]) ? table.columnKinds[i] : 'text');
    table.cellRefs ||= {};
    if (table.semanticOverrides) for (const key of Object.keys(table.semanticOverrides)) {
        const index = table.columnIds.indexOf(key);
        if (index < 0 || table.semanticOverrides[key]?.name !== table.columns[index]) delete table.semanticOverrides[key];
    }
    const validCells = new Set(table.rowIds.flatMap(row => table.columnIds.map(column => `${row}:${column}`)));
    for (const key of Object.keys(table.cellRefs)) if (!validCells.has(key)) delete table.cellRefs[key];
    return table;
}

export function messageRevision(message) {
    return getHash(`${message?.mes || ''}|${message?.swipe_id ?? ''}|${!!message?.is_user}`);
}

// Hashing every floor is the slow part of a source check, and it runs several times per click on long chats.
// Remember each message's hashes until its text, swipe, role or the excluded tags change.
const hashCache = new WeakMap();
const capturedSourcesMeta = new WeakMap();

function fnvMixSourceEntry(h, s) {
    const str = `${s.id || ''}:${s.floor ?? ''}:${s.revision || ''}:${s.memoryRevision || ''}:${s.variant ?? ''}:${s.ambiguous ? 1 : 0}|`;
    for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}

/**
 * Returns the exact cached FNV-1a rolling digest of a `captureSources()` array when intact,
 * or `null` if the array was constructed/mutated externally.
 */
export function getCapturedSourcesDigest(sources) {
    if (!Array.isArray(sources)) return null;
    const meta = capturedSourcesMeta.get(sources);
    if (!meta || meta.length !== sources.length) return null;
    if (sources.length > 0 && (sources[0] !== meta.firstSource || sources[sources.length - 1] !== meta.lastSource)) {
        return null;
    }
    return meta.digest;
}

function messageHashes(message, excludes, excludeKey) {
    const hit = message && typeof message === 'object' ? hashCache.get(message) : null;
    if (hit && hit.mes === message.mes && hit.swipe === message.swipe_id && hit.user === !!message.is_user
        && hit.date === message.send_date && hit.name === message.name && hit.excludeKey === excludeKey) return hit;
    const entry = { mes: message?.mes, swipe: message?.swipe_id, user: !!message?.is_user, date: message?.send_date, name: message?.name, excludeKey,
        revision: messageRevision(message),
        // The same reply as recorded before SillyTavern filled in swipe_id 0.
        bareRevision: swipeSpellings(message).length > 1 ? messageRevision({ ...message, swipe_id: undefined }) : '',
        memoryRevision: messageRevision({ ...message, mes: stripConfiguredTags(stripPostReplyTags(message?.mes || ''), excludes, { unpaired: true }).trim() }),
        anchor: getHash(JSON.stringify([message?.send_date || '', message?.name || '', !!message?.is_user])) };
    if (message && typeof message === 'object') hashCache.set(message, entry);
    return entry;
}

function captureSources(previous = [], chat = [], state = {}) {
    const prevList = Array.isArray(previous) ? previous : [];
    const liveChat = Array.isArray(chat) ? chat : [];
    const excludes = [...new Set([...parseList(state.scanRules?.excludeTags), ...parseList(state.vectorMemory?.excludeTags), ...POST_REPLY_TAGS, 'script', 'style'])];
    const excludeKey = excludes.join('|');

    // Exact O(N) pointer+field fast-path (no hash/Map/object allocation):
    // 1. If every floor in [0..prevLen-1] is byte-identical & lengths match, return `prevList` directly.
    // 2. If append-only (new tail messages), reuse `prevList[0..prevLen-1]` verbatim and only hash new tail floors.
    const prevMeta = capturedSourcesMeta.get(prevList);
    if (prevMeta && prevMeta.excludeKey === excludeKey && prevList.length > 0 && liveChat.length >= prevList.length) {
        const prevLen = prevList.length;
        let prefixIntact = true;
        for (let i = 0; i < prevLen; i++) {
            const m = liveChat[i];
            if (m !== prevMeta.msgs[i]
                || m?.mes !== prevMeta.mes[i]
                || m?.swipe_id !== prevMeta.swipe[i]
                || !!m?.is_user !== prevMeta.user[i]
                || m?.send_date !== prevMeta.date[i]
                || m?.name !== prevMeta.name[i]) {
                prefixIntact = false;
                break;
            }
        }
        if (prefixIntact) {
            if (liveChat.length === prevLen) return prevList;
            // Append-only fast-path: preserve exact identity and ambiguity counts across existing prefix + new tail.
            const sources = prevList.slice();
            const msgs = prevMeta.msgs.slice();
            const mes = prevMeta.mes.slice();
            const swipe = prevMeta.swipe.slice();
            const user = prevMeta.user.slice();
            const date = prevMeta.date.slice();
            const name = prevMeta.name.slice();
            const nextKeyCounts = new Map(prevMeta.keyCounts);
            let digest = prevMeta.digest;
            let rebuiltDigestNeeded = false;
            for (let floor = prevLen; floor < liveChat.length; floor++) {
                const message = liveChat[floor];
                const { revision, bareRevision, memoryRevision, anchor } = messageHashes(message, excludes, excludeKey);
                const k1 = `${anchor}:${revision}`;
                const k2 = bareRevision ? `${anchor}:${bareRevision}` : '';
                const existingCount = (nextKeyCounts.get(k1) || 0) + (k2 ? (nextKeyCounts.get(k2) || 0) : 0);
                const ambiguous = existingCount > 0;
                if (ambiguous) {
                    // Mark colliding earlier floor(s) ambiguous in place without rebuilding all 20k sources!
                    for (let j = 0; j < sources.length; j++) {
                        const s = sources[j];
                        if (!s.ambiguous && s.anchor === anchor && (s.revision === revision || (bareRevision && s.revision === bareRevision))) {
                            sources[j] = { ...s, ambiguous: true };
                            rebuiltDigestNeeded = true;
                        }
                    }
                }
                const variant = String(message?.swipe_id ?? message?.swipeId ?? (Array.isArray(message?.swipes) ? message.swipes.indexOf(message.mes) : ''));
                const src = { id: uid('source'), floor, anchor, revision, memoryRevision, variant, ambiguous };
                sources.push(src);
                msgs.push(message);
                mes.push(message?.mes);
                swipe.push(message?.swipe_id);
                user.push(!!message?.is_user);
                date.push(message?.send_date);
                name.push(message?.name);
                nextKeyCounts.set(k1, (nextKeyCounts.get(k1) || 0) + 1);
                if (!rebuiltDigestNeeded) digest = fnvMixSourceEntry(digest, src);
            }
            if (rebuiltDigestNeeded) {
                digest = 2166136261;
                for (let j = 0; j < sources.length; j++) digest = fnvMixSourceEntry(digest, sources[j]);
            }
            capturedSourcesMeta.set(sources, {
                excludeKey,
                length: sources.length,
                firstSource: sources[0] || null,
                lastSource: sources[sources.length - 1] || null,
                digest,
                msgs,
                mes,
                swipe,
                user,
                date,
                name,
                keyCounts: nextKeyCounts,
            });
            registerCapturedSourcesDigest(sources, digest);
            return sources;
        }
    }

    const used = new Set();
    const exact = new Map(), exactPos = new Map(), anchors = new Map(), anchorUnusedCount = new Map();
    for (let i = 0; i < prevList.length; i++) {
        const item = prevList[i];
        const key = `${item.anchor}:${item.revision}`;
        let exList = exact.get(key);
        if (!exList) { exList = []; exact.set(key, exList); exactPos.set(key, 0); }
        exList.push(item);
        let anList = anchors.get(item.anchor);
        if (!anList) { anList = []; anchors.set(item.anchor, anList); }
        anList.push(item);
        anchorUnusedCount.set(item.anchor, (anchorUnusedCount.get(item.anchor) || 0) + 1);
    }
    const markUsed = item => {
        used.add(item.id);
        anchorUnusedCount.set(item.anchor, (anchorUnusedCount.get(item.anchor) || 0) - 1);
    };
    const takeExact = key => {
        const list = exact.get(key);
        if (!list) return null;
        let idx = exactPos.get(key) || 0;
        while (idx < list.length && used.has(list[idx].id)) idx++;
        exactPos.set(key, idx);
        return idx < list.length ? list[idx] : null;
    };
    const msgs = new Array(liveChat.length);
    const mes = new Array(liveChat.length);
    const swipe = new Array(liveChat.length);
    const user = new Array(liveChat.length);
    const date = new Array(liveChat.length);
    const name = new Array(liveChat.length);
    const keyCounts = new Map();
    let digest = 2166136261;
    const sources = liveChat.map((message, floor) => {
        msgs[floor] = message;
        mes[floor] = message?.mes;
        swipe[floor] = message?.swipe_id;
        user[floor] = !!message?.is_user;
        date[floor] = message?.send_date;
        name[floor] = message?.name;
        const { revision, bareRevision, memoryRevision, anchor } = messageHashes(message, excludes, excludeKey);
        const k1 = `${anchor}:${revision}`;
        const k2 = bareRevision ? `${anchor}:${bareRevision}` : '';
        const k1Count = exact.get(k1)?.length || 0;
        const k2Count = k2 ? (exact.get(k2)?.length || 0) : 0;
        // O(1) in-place fast-path when this floor matches its previous source unambiguously.
        const prevAtFloor = prevList[floor];
        let match = null;
        if (prevAtFloor && !used.has(prevAtFloor.id) && prevAtFloor.anchor === anchor
            && (prevAtFloor.revision === revision || (bareRevision && prevAtFloor.revision === bareRevision))
            && k1Count <= 1 && k2Count <= 1) {
            match = prevAtFloor;
        } else {
            match = takeExact(k1) || (k2 ? takeExact(k2) : null);
        }
        // Strictly O(1) check before scanning: only match by anchor alone when exactly 1 unused source shares this anchor.
        if (!match && anchorUnusedCount.get(anchor) === 1) {
            const list = anchors.get(anchor) || [];
            for (let i = 0; i < list.length; i++) {
                if (!used.has(list[i].id)) { match = list[i]; break; }
            }
        }
        if (match) markUsed(match);
        const id = match?.id || uid('source');
        if (!match) used.add(id);
        const variant = String(message?.swipe_id ?? message?.swipeId ?? (Array.isArray(message?.swipes) ? message.swipes.indexOf(message.mes) : ''));
        const src = { id, floor, anchor, revision, memoryRevision, variant,
            ambiguous: k1Count > 1 || k2Count > 1 };
        keyCounts.set(k1, (keyCounts.get(k1) || 0) + 1);
        digest = fnvMixSourceEntry(digest, src);
        return src;
    });
    capturedSourcesMeta.set(sources, {
        excludeKey,
        length: sources.length,
        firstSource: sources[0] || null,
        lastSource: sources[sources.length - 1] || null,
        digest,
        msgs,
        mes,
        swipe,
        user,
        date,
        name,
        keyCounts,
    });
    registerCapturedSourcesDigest(sources, digest);
    return sources;
}

function sourceExcludesForState(state) {
    const excludes = [...new Set([...parseList(state?.scanRules?.excludeTags), ...parseList(state?.vectorMemory?.excludeTags), ...POST_REPLY_TAGS, 'script', 'style'])];
    return { excludes, excludeKey: excludes.join('|') };
}

function sameSourceHash(prev, live) {
    if (!prev || !live) return false;
    if (prev.revision && (prev.revision === live.revision || (live.bareRevision && prev.revision === live.bareRevision))) {
        return true;
    }
    return Boolean(prev.memoryRevision && live.memoryRevision && prev.memoryRevision === live.memoryRevision);
}

/**
 * O(1) probe to decide whether `previous` chronicle sources may have experienced a floor shift relative to `chat`.
 */
export function mayHaveFloorShift(previous = [], chat = [], state = {}) {
    const prevLen = Array.isArray(previous) ? previous.length : 0;
    const liveLen = Array.isArray(chat) ? chat.length : 0;
    if (!prevLen || !liveLen) return false;
    if (prevLen !== liveLen) return true;
    const { excludes, excludeKey } = sourceExcludesForState(state);
    const probes = liveLen >= 3 ? [liveLen - 2, liveLen >> 1] : [liveLen - 1];
    for (const idx of probes) {
        if (!sameSourceHash(previous[idx], messageHashes(chat[idx], excludes, excludeKey))) {
            return true;
        }
    }
    return false;
}

/**
 * Computes a strictly order-preserving (monotonic) floor-index shift map from `previous` chronicle sources to `chat`.
 * Handles mid-chat deletions and insertions cleanly in O(N) for prefix/suffix alignment and Patience LIS for multi-edit spans,
 * while strictly rejecting duplicate-text hijacking, isolated in-place swaps, and tail truncations.
 */
export function computeMonotonicFloorShiftMap(previous = [], chat = [], state = {}) {
    const prevLen = Array.isArray(previous) ? previous.length : 0;
    const liveLen = Array.isArray(chat) ? chat.length : 0;
    if (!prevLen || !liveLen) return new Map();

    const { excludes, excludeKey } = sourceExcludesForState(state);
    const liveHashAt = idx => messageHashes(chat[idx], excludes, excludeKey);

    // 1. Common unchanged prefix (delta = 0).
    let prefix = 0;
    const minLen = Math.min(prevLen, liveLen);
    while (prefix < minLen && sameSourceHash(previous[prefix], liveHashAt(prefix))) {
        prefix += 1;
    }
    if (prefix === prevLen) return new Map();

    // 2. Common shifted suffix (uniform delta = liveLen - prevLen).
    let prevEnd = prevLen - 1;
    let liveEnd = liveLen - 1;
    while (prevEnd >= prefix && liveEnd >= prefix && sameSourceHash(previous[prevEnd], liveHashAt(liveEnd))) {
        prevEnd -= 1;
        liveEnd -= 1;
    }

    const shiftMap = new Map();
    const suffixDelta = liveLen - prevLen;
    if (suffixDelta !== 0) {
        for (let oldFloor = prevEnd + 1; oldFloor < prevLen; oldFloor++) {
            shiftMap.set(oldFloor, oldFloor + suffixDelta);
        }
    }

    // 3. Unmatched middle span: align strictly unique content revisions in strictly increasing order (Patience LIS).
    const prevSpanLen = prevEnd - prefix + 1;
    const liveSpanLen = liveEnd - prefix + 1;
    if (prevSpanLen > 0 && liveSpanLen > 0) {
        const revKey = entry => entry?.memoryRevision || entry?.revision || '';
        const prevCounts = new Map();
        for (let i = prefix; i <= prevEnd; i++) {
            const key = revKey(previous[i]);
            if (key) prevCounts.set(key, (prevCounts.get(key) || 0) + 1);
        }
        const liveCounts = new Map();
        const livePos = new Map();
        const liveHashes = new Array(liveSpanLen);
        for (let j = prefix; j <= liveEnd; j++) {
            const h = liveHashAt(j);
            liveHashes[j - prefix] = h;
            const key = revKey(h);
            if (!key) continue;
            liveCounts.set(key, (liveCounts.get(key) || 0) + 1);
            if (!livePos.has(key)) livePos.set(key, j);
        }

        const anchors = [];
        for (let i = prefix; i <= prevEnd; i++) {
            const key = revKey(previous[i]);
            if (!key || prevCounts.get(key) !== 1 || liveCounts.get(key) !== 1) continue;
            const j = livePos.get(key);
            if (sameSourceHash(previous[i], liveHashes[j - prefix])) {
                anchors.push([i, j]);
            }
        }

        if (anchors.length) {
            const tails = [];
            const tailIdx = [];
            const parent = new Array(anchors.length).fill(-1);
            for (let k = 0; k < anchors.length; k++) {
                const target = anchors[k][1];
                let lo = 0;
                let hi = tails.length;
                while (lo < hi) {
                    const mid = (lo + hi) >> 1;
                    if (tails[mid] < target) lo = mid + 1;
                    else hi = mid;
                }
                tails[lo] = target;
                tailIdx[lo] = k;
                if (lo > 0) parent[k] = tailIdx[lo - 1];
            }
            const chain = [];
            for (let cur = tailIdx[tails.length - 1]; cur >= 0; cur = parent[cur]) {
                chain.push(anchors[cur]);
            }
            chain.reverse();

            // Expand verified LIS anchors along contiguous identical neighbors within strict monotonic bounds.
            const aligned = new Map();
            const bounds = [
                [prefix - 1, prefix - 1],
                ...chain,
                [prevEnd + 1, liveEnd + 1],
            ];
            for (let b = 1; b < bounds.length - 1; b++) {
                const [oldFloor, newFloor] = bounds[b];
                const [minOld, minNew] = bounds[b - 1];
                const [maxOld, maxNew] = bounds[b + 1];
                aligned.set(oldFloor, newFloor);
                let oi = oldFloor - 1;
                let ni = newFloor - 1;
                while (oi > minOld && ni > minNew && !aligned.has(oi) && sameSourceHash(previous[oi], liveHashes[ni - prefix])) {
                    aligned.set(oi, ni);
                    oi -= 1;
                    ni -= 1;
                }
                oi = oldFloor + 1;
                ni = newFloor + 1;
                while (oi < maxOld && ni < maxNew && !aligned.has(oi) && sameSourceHash(previous[oi], liveHashes[ni - prefix])) {
                    aligned.set(oi, ni);
                    oi += 1;
                    ni += 1;
                }
            }

            // Require either a contiguous shifted run (>= 2 adjacent floors) or a span-length change,
            // rejecting isolated 1-floor copy-paste swaps inside an unshifted span.
            const sortedAligned = [...aligned.entries()].sort((a, b) => a[0] - b[0]);
            const spanChangedLen = prevSpanLen !== liveSpanLen;
            let runStart = 0;
            while (runStart < sortedAligned.length) {
                const delta = sortedAligned[runStart][1] - sortedAligned[runStart][0];
                let runEnd = runStart;
                while (
                    runEnd + 1 < sortedAligned.length
                    && sortedAligned[runEnd + 1][0] === sortedAligned[runEnd][0] + 1
                    && sortedAligned[runEnd + 1][1] === sortedAligned[runEnd][1] + 1
                ) {
                    runEnd += 1;
                }
                const runLen = runEnd - runStart + 1;
                if (delta !== 0 && (runLen >= 2 || (spanChangedLen && runLen === 1))) {
                    for (let r = runStart; r <= runEnd; r++) {
                        shiftMap.set(sortedAligned[r][0], sortedAligned[r][1]);
                    }
                }
                runStart = runEnd + 1;
            }
        }
    }

    return shiftMap;
}

/**
 * Cheaply appends newly arrived tail messages to `state.chronicle.sources` when the existing prefix is unchanged.
 */
export function syncChronicleSourcesTail(state, chat = []) {
    const sources = state?.chronicle?.sources;
    if (!Array.isArray(sources) || !Array.isArray(chat) || chat.length <= sources.length) return false;
    const { excludes, excludeKey } = sourceExcludesForState(state);
    const tailStart = sources.length;
    if (tailStart > 0 && !sameSourceHash(sources[tailStart - 1], messageHashes(chat[tailStart - 1], excludes, excludeKey))) {
        return false;
    }
    for (let floor = tailStart; floor < chat.length; floor++) {
        const message = chat[floor];
        const { revision, memoryRevision, anchor } = messageHashes(message, excludes, excludeKey);
        const variant = String(message?.swipe_id ?? message?.swipeId ?? (Array.isArray(message?.swipes) ? message.swipes.indexOf(message.mes) : ''));
        sources.push({ id: uid('source'), floor, anchor, revision, memoryRevision, variant, ambiguous: false });
    }
    return true;
}

/**
 * Remaps non-fact floor references (summaries, chronicle links, hidden IDs, vector records, and chronicle sources)
 * according to a verified monotonic `shiftMap`.
 */
export function remapChronicleAndSummaryFloorShifts(state, shiftMap, chat = []) {
    if (!state || !(shiftMap instanceof Map) || !shiftMap.size) return { mutated: false, shiftedCount: 0 };
    let shiftedCount = 0;
    const mapFloor = id => {
        const n = Number(id);
        if (!Number.isInteger(n) || !shiftMap.has(n)) return id;
        const next = shiftMap.get(n);
        if (next !== n) shiftedCount += 1;
        return next;
    };
    const remapIdList = list => {
        if (!Array.isArray(list) || !list.length) return list;
        let changed = false;
        const seen = new Set();
        const out = [];
        for (const raw of list) {
            const n = Number(raw);
            if (!Number.isInteger(n)) continue;
            const mapped = shiftMap.has(n) ? shiftMap.get(n) : n;
            if (mapped !== n) { changed = true; shiftedCount += 1; }
            if (!seen.has(mapped)) { seen.add(mapped); out.push(mapped); }
        }
        return changed ? out.sort((a, b) => a - b) : list;
    };
    const remapSummaryItem = item => {
        if (!item || typeof item !== 'object' || item.carriedOver || item.metadata?.carriedOver || item.externalImport || item.metadata?.externalImport) return;
        if (Number.isInteger(item.messageId) && shiftMap.has(item.messageId)) {
            item.messageId = mapFloor(item.messageId);
        }
        if (Array.isArray(item.sourceMessageIds) && item.sourceMessageIds.length) {
            item.sourceMessageIds = remapIdList(item.sourceMessageIds);
            item.sourceStart = item.sourceMessageIds[0];
            item.sourceEnd = item.sourceMessageIds[item.sourceMessageIds.length - 1];
        } else {
            if (Number.isInteger(item.sourceStart) && shiftMap.has(item.sourceStart)) item.sourceStart = mapFloor(item.sourceStart);
            if (Number.isInteger(item.sourceEnd) && shiftMap.has(item.sourceEnd)) item.sourceEnd = mapFloor(item.sourceEnd);
        }
        if (Array.isArray(item.provenance?.inputs)) {
            for (const input of item.provenance.inputs) {
                if (!input || typeof input !== 'object') continue;
                if (Number.isInteger(input.floor) && shiftMap.has(input.floor)) {
                    input.floor = mapFloor(input.floor);
                }
                if (input.ref && Number.isInteger(input.ref.floor) && shiftMap.has(input.ref.floor)) {
                    input.ref.floor = mapFloor(input.ref.floor);
                }
            }
        }
    };

    for (const key of ['blocks', 'scanPreview', 'storySummaries', 'stageSummaries', 'epicSummaries']) {
        for (const item of Array.isArray(state[key]) ? state[key] : []) remapSummaryItem(item);
    }
    for (const key of ['hiddenMessageIds', 'customHiddenMessageIds']) {
        if (Array.isArray(state[key])) state[key] = remapIdList(state[key]);
    }
    if (Array.isArray(state.autoHideRecent?.managedMessageIds)) {
        state.autoHideRecent.managedMessageIds = remapIdList(state.autoHideRecent.managedMessageIds);
    }
    if (Array.isArray(state.autoSummaryTransactions)) {
        for (const tx of state.autoSummaryTransactions) {
            if (!tx || typeof tx !== 'object') continue;
            if (Array.isArray(tx.sourceMessageIds)) tx.sourceMessageIds = remapIdList(tx.sourceMessageIds);
            if (Array.isArray(tx.hiddenMessageIds)) tx.hiddenMessageIds = remapIdList(tx.hiddenMessageIds);
        }
    }
    if (Number.isInteger(state.turnSummary?.lastProcessedMessageId) && shiftMap.has(state.turnSummary.lastProcessedMessageId)) {
        state.turnSummary.lastProcessedMessageId = mapFloor(state.turnSummary.lastProcessedMessageId);
    }
    if (Number.isInteger(state.inlineGeneration?.lastProcessedMessageId) && shiftMap.has(state.inlineGeneration.lastProcessedMessageId)) {
        state.inlineGeneration.lastProcessedMessageId = mapFloor(state.inlineGeneration.lastProcessedMessageId);
    }
    if (state.vectorMemory && typeof state.vectorMemory === 'object') {
        let vecShifted = false;
        for (const list of [state.vectorMemory.records, state.vectorMemory.lastHits]) {
            for (const entry of Array.isArray(list) ? list : []) {
                if (entry && Number.isInteger(entry.messageId) && shiftMap.has(entry.messageId)) {
                    entry.messageId = mapFloor(entry.messageId);
                    vecShifted = true;
                }
            }
        }
        if (vecShifted) {
            state.vectorMemory.dirty = true;
            state.vectorMemory.dirtyReason = '检测到中间楼层增删，已重绑索引楼号';
            state.vectorMemory.lastIndexedSignature = '';
        }
    }
    if (state.chronicle && typeof state.chronicle === 'object') {
        if (state.chronicle.links && typeof state.chronicle.links === 'object') {
            for (const link of Object.values(state.chronicle.links)) {
                for (const ref of Array.isArray(link?.refs) ? link.refs : []) {
                    if (ref && Number.isInteger(ref.floor) && shiftMap.has(ref.floor)) {
                        ref.floor = mapFloor(ref.floor);
                    }
                }
            }
        }
        if (Array.isArray(chat) && chat.length) {
            state.chronicle.sources = captureSources(state.chronicle.sources, chat, state);
            registerSummaryChat(state, chat);
        }
    }
    if (state.chatGuard?.floorMutations && typeof state.chatGuard.floorMutations === 'object') {
        const targetFloors = new Set(shiftMap.values());
        const liveLen = Array.isArray(chat) ? chat.length : Infinity;
        const nextMuts = {};
        let mutShifted = false;
        for (const [k, v] of Object.entries(state.chatGuard.floorMutations)) {
            const n = Number(k);
            if (!Number.isInteger(n) || n < 0) continue;
            if (shiftMap.has(n)) {
                const mapped = shiftMap.get(n);
                if (mapped >= 0 && mapped < liveLen) {
                    nextMuts[mapped] = v;
                    if (mapped !== n) {
                        mutShifted = true;
                        shiftedCount += 1;
                    }
                } else {
                    mutShifted = true;
                }
            } else if (!targetFloors.has(n) && n < liveLen) {
                nextMuts[n] = v;
            } else {
                mutShifted = true;
            }
        }
        if (mutShifted) {
            state.chatGuard.floorMutations = nextMuts;
        }
    }
    const nextSeq = Number(state._floorShiftSeq || 0) + 1;
    Object.defineProperty(state, '_floorShiftSeq', {
        value: nextSeq,
        enumerable: false,
        configurable: true,
        writable: true,
    });
    return { mutated: shiftedCount > 0 || shiftMap.size > 0, shiftedCount };
}

function projection(state) {
    const db = state.tableDatabase || {};
    const profiles = clone(db.profileRows || {});
    const activeKey = `${db.schemaScope || 'chat'}:${db.activeProfileId || 'default'}`;
    profiles[`active:${activeKey}`] = clone(db.tables || []);
    return { profiles, clock: clone(state.chronicle.clock), entities: clone(state.chronicle.entities) };
}

export function ensureChronicle(state, chat = []) {
    if (!state || !state.tableDatabase) return null;
    if (state.chronicle && state.chronicle.version !== 1) throw new Error('不支持的剧情状态版本，请更新插件后再保存。');
    if (!state.chronicle) {
        (state.tableDatabase.tables || []).forEach(ensureTableIdentity);
        state.chronicle = { version: 1, clock: { label: '', date: '', precision: 'unknown' }, entities: [],
            sources: captureSources([], chat, state), links: {}, events: [], checkpoints: [], baselineFloor: chat.length - 1 };
        state.chronicle.baseline = projection(state);
        state.chronicle.createdAt = new Date().toISOString();
    } else {
        if (!state.chronicle.clock || typeof state.chronicle.clock !== 'object') state.chronicle.clock = { label: '', date: '', precision: 'unknown' };
        if (!Array.isArray(state.chronicle.entities)) state.chronicle.entities = [];
        if (!Array.isArray(state.chronicle.sources)) state.chronicle.sources = [];
        if (!state.chronicle.links || typeof state.chronicle.links !== 'object') state.chronicle.links = {};
        if (!Array.isArray(state.chronicle.events)) state.chronicle.events = [];
        if (!Array.isArray(state.chronicle.checkpoints)) state.chronicle.checkpoints = [];
        if (!Number.isFinite(Number(state.chronicle.baselineFloor))) state.chronicle.baselineFloor = 0;
        if (!state.chronicle.baseline || typeof state.chronicle.baseline !== 'object' || !state.chronicle.baseline.profiles) {
            state.chronicle.baseline = projection(state);
        }
    }
    if (!runtime.has(state) || runtime.get(state).owner !== state.chronicle) {
        const restored = replayChronicle(state.chronicle).state;
        const key = `active:${state.tableDatabase.schemaScope || 'chat'}:${state.tableDatabase.activeProfileId || 'default'}`;
        if (restored.profiles[key]) state.tableDatabase.tables = clone(restored.profiles[key]);
        state.chronicle.clock = clone(restored.clock);
        state.chronicle.entities = clone(restored.entities);
        runtime.set(state, { owner: state.chronicle, current: restored });
    }
    registerSummaryChat(state, chat);
    return state.chronicle;
}

export function diffState(before, after, path = [], result = []) {
    if (equal(before, after)) return result;
    if (before && after && typeof before === 'object' && typeof after === 'object'
        && !Array.isArray(before) && !Array.isArray(after)) {
        for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
            if (blockedKeys.has(key)) throw new Error('不安全的状态字段');
            diffState(before[key], after[key], [...path, key], result);
        }
    } else if (Array.isArray(before) && Array.isArray(after)) {
        const common = Math.min(before.length, after.length);
        for (let i = 0; i < common; i++) diffState(before[i], after[i], [...path, i], result);
        if (before.length !== after.length) result.push({ path, op: 'splice', index: common, before: clone(before.slice(common)), after: clone(after.slice(common)) });
    } else {
        result.push({ path, hadBefore: before !== undefined, hasAfter: after !== undefined,
            before: before === undefined ? null : clone(before), after: after === undefined ? null : clone(after) });
    }
    return result;
}

export function applyDeltas(document, deltas) {
    for (const delta of deltas) {
        if (!Array.isArray(delta.path) || !delta.path.length || delta.path.some(key => blockedKeys.has(String(key)))) throw new Error('非法 Delta 路径');
        if (delta.op === 'splice') {
            let array = document;
            for (const key of delta.path) {
                if (!array || !Object.hasOwn(array, key)) throw new Error('Delta 缺少前置状态');
                array = array[key];
            }
            if (!Array.isArray(array) || !Number.isInteger(delta.index) || delta.index < 0 || !Array.isArray(delta.before) || !Array.isArray(delta.after)
                || array.length !== delta.index + delta.before.length || !equal(array.slice(delta.index), delta.before)) throw new Error('Delta 前置数组不一致');
            array.splice(delta.index, delta.before.length);
            for (const value of clone(delta.after)) array.push(value);
            continue;
        }
        if (delta.op) throw new Error('未知 Delta 操作');
        let parent = document;
        for (const key of delta.path.slice(0, -1)) {
            if (!parent || !Object.hasOwn(parent, key)) throw new Error('Delta 缺少前置状态');
            parent = parent[key];
        }
        const key = delta.path.at(-1);
        if (!parent || Object.hasOwn(parent, key) !== delta.hadBefore || (delta.hadBefore && !equal(parent[key], delta.before))) throw new Error('Delta 前置值不一致，未重放');
        if (delta.hasAfter) parent[key] = clone(delta.after);
        else delete parent[key];
    }
    return document;
}

export function replayChronicle(chronicle, { sequence = Infinity, floor = Infinity } = {}) {
    const baseFloor = Number.isFinite(Number(chronicle?.baselineFloor)) ? Number(chronicle.baselineFloor) : 0;
    if (floor < baseFloor) throw new Error(`只能查看迁移基线（第 ${baseFloor} 楼）之后的历史。`);
    // Floor is the observation cursor, not the story date or a backfilled source floor.
    const rawEvents = Array.isArray(chronicle?.events) ? chronicle.events : [];
    const rawCheckpoints = Array.isArray(chronicle?.checkpoints) ? chronicle.checkpoints : [];
    const events = rawEvents.filter(event => event && event.sequence <= sequence && event.observedFloor <= floor);
    const last = events.at(-1)?.sequence || 0;
    const checkpoint = [...rawCheckpoints].reverse().find(item => item && item.sequence <= last);
    const fallbackState = chronicle?.baseline || { profiles: {}, clock: { label: '', date: '', precision: 'unknown' }, entities: [] };
    const state = clone(checkpoint?.state || fallbackState);
    for (const event of events) if (event.sequence > (checkpoint?.sequence || 0)) applyDeltas(state, event.deltas);
    return { state, sequence: last, baselineFloor: baseFloor };
}

export function markStoryChange(state, { label = '手动修改', sourceMessageIds = [], mode = 'manual', storyTime = null } = {}) {
    if (!state.chronicle) return;
    pending.set(state, { label, sourceMessageIds, mode, storyTime });
}

export function summaryItems(state) {
    return ['storySummaries', 'stageSummaries', 'epicSummaries'].flatMap(key => (state[key] || []).map(item => ({ ...item, memoryKind: key })));
}

export function refreshMemoryLinks(state, chat = []) {
    const c = state.chronicle;
    if (!c) return {};
    c.sources = captureSources(c.sources, chat, state);
    const items = summaryItems(state);
    const linkKeys = c.links ? Object.keys(c.links) : [];
    registerSummaryChat(state, chat);
    // Fast-path when there are no saved summaries or legacy links to maintain: skip 20k-entry Map build!
    if (!items.length && !linkKeys.length) {
        return c.links;
    }
    const byHash = new Map(items.filter(item => item.hash).map(item => [item.hash, item]));
    for (const item of items) {
        if (!item.hash) continue;
        const revision = getHash(item.content || '');
        const previous = c.links[item.hash];
        if (!previous && !item.provenance) {
            const ids = item.sourceMessageIds?.length ? item.sourceMessageIds : Number.isInteger(item.messageId) ? [item.messageId] : [];
            c.links[item.hash] = { revision, refs: ids.map(floor => c.sources[floor] || { id: `missing:${floor}`, floor, revision: null }).map(clone),
                children: [...new Set([...(item.sourceHashes || []), ...(item.sourceStageHashes || [])])].filter(hash => byHash.has(hash)).map(hash => ({ hash, revision: getHash(byHash.get(hash).content || '') })),
                recordedAt: new Date().toISOString(), storyTime: clone(c.clock), stale: false, unverified: !!item.createdAt };
            c.links[item.hash].binding = clone({refs:c.links[item.hash].refs,children:c.links[item.hash].children});
        }
    }
    // Upgrade only an unchanged legacy source; build `current` Map ONLY if any legacy ref lacks `memoryRevision`.
    const linkValues = Object.values(c.links);
    const needsLegacyUpgrade = linkValues.some(link => (link.refs || []).some(ref => ref && !ref.memoryRevision));
    if (needsLegacyUpgrade) {
        const current = new Map(c.sources.map(source => [source.id, source]));
        for (const link of linkValues) for (const ref of link.refs || []) {
            if (!ref || ref.memoryRevision) continue;
            const source = current.get(ref.id);
            if (source?.revision === ref.revision) ref.memoryRevision = source.memoryRevision;
        }
    }
    const graph = resolveSummaryGraph(state);
    for (const node of graph.nodes.filter(item => item.saved)) {
        const status = graph.result.get(node.key);
        if (c.links[node.hash]) Object.assign(c.links[node.hash], {stale:!status.valid,reasonCode:status.code});
    }
    for (const hash of Object.keys(c.links)) if (!byHash.has(hash)) c.links[hash].stale = true;
    return c.links;
}

export function isMemoryCurrent(state, item, graph) {
    return getSummaryStatus(state, item, graph).valid;
}

export function activeStoryCoverage(state) {
    return resolveSummaryGraph(state).coveredStoryHashes;
}

export function captureChronicle(state, chat = []) {
    const c = ensureChronicle(state, chat);
    if (!c) return null;
    (state.tableDatabase.tables || []).forEach(ensureTableIdentity);
    for (const table of state.tableDatabase.tables || []) {
        table.rows.forEach((row, i) => table.columns.forEach((_, j) => {
            const key = `${table.rowIds[i]}:${table.columnIds[j]}`;
            const ref = table.cellRefs[key];
            const value = String(row[j] ?? '');
            if (ref && ref.value === value && resolveEntity(state, table.columnKinds[j], '', ref.entityId)) return;
            delete table.cellRefs[key];
            const entity = resolveEntity(state, table.columnKinds[j], value);
            if (entity) table.cellRefs[key] = { entityId: entity.id, value };
        }));
    }
    refreshMemoryLinks(state, chat);
    const next = projection(state);
    const cached = runtime.get(state);
    const deltas = diffState(cached.current, next);
    const metadata = pending.get(state) || { label: '表格 / 状态修改', sourceMessageIds: [], mode: 'manual' };
    pending.delete(state);
    if (!deltas.length) return null;
    const last = c.events.at(-1);
    const event = { id: uid('delta'), sequence: (last?.sequence || 0) + 1,
        observedFloor: Math.max(c.baselineFloor, last?.observedFloor ?? -1, chat.length - 1),
        actualFloor: chat.length - 1, recordedAt: new Date().toISOString(), label: metadata.label, mode: metadata.mode,
        sources: metadata.sourceMessageIds.map(floor => c.sources[floor]).filter(Boolean).map(clone),
        storyTime: clone(metadata.storyTime || c.clock), deltas };
    c.events.push(event);
    cached.current = next;
    if (event.sequence % 50 === 0) {
        c.checkpoints.push({ sequence: event.sequence, state: clone(next) });
        c.checkpoints = c.checkpoints.slice(-4);
    }
    return event;
}

export function setStoryTime(state, { label = '', date = '', relativeDays = null, flashback = false, sourceMessageIds = [] } = {}) {
    const c = state.chronicle;
    if (!c) throw new Error('剧情状态尚未初始化');
    let nextDate = String(date).trim();
    if (relativeDays !== null) {
        if (!c.clock.date || !Number.isInteger(Number(relativeDays)) || Math.abs(Number(relativeDays)) > 365000) throw new Error('相对日期需要明确日期锚点和有效天数');
        const anchor = new Date(`${c.clock.date}T00:00:00Z`);
        anchor.setUTCDate(anchor.getUTCDate() + Number(relativeDays));
        nextDate = anchor.toISOString().slice(0, 10);
    }
    if (nextDate && (!/^\d{4}-\d{2}-\d{2}$/.test(nextDate) || !Number.isFinite(Date.parse(`${nextDate}T00:00:00Z`)) || new Date(`${nextDate}T00:00:00Z`).toISOString().slice(0, 10) !== nextDate)) throw new Error('日期无效，请使用 YYYY-MM-DD；架空时间可填写时间描述');
    if (String(label).length > 500) throw new Error('剧情时间描述请控制在 500 字以内');
    const time = { label: String(label).trim(), date: nextDate, precision: nextDate ? 'day' : label ? 'approximate' : 'unknown' };
    if (flashback) {
        c.clock = { ...c.clock, lastFlashback: time };
        markStoryChange(state, { label: '记录回忆时间（当前时钟未前进）', sourceMessageIds, mode: 'flashback', storyTime: time });
    } else {
        c.clock = { ...time, lastFlashback: c.clock.lastFlashback || null };
        markStoryChange(state, { label: '更新当前剧情时间', sourceMessageIds });
    }
    return time;
}

export function upsertEntity(state, { id = '', kind, name, aliases = [] }) {
    if (!semanticKinds.includes(kind) || kind === 'text' || !String(name).trim()) throw new Error('请选择实体类型并填写名称');
    const entities = state.chronicle.entities;
    let entity = id ? entities.find(item => item.id === id) : null;
    if (id && !entity) throw new Error('实体不存在');
    if (entity && entity.kind !== kind) throw new Error('已有实体不能直接更改类型，请新建另一实体');
    if (String(name).length > 200 || aliases.length > 30 || aliases.some(value => String(value).length > 200)) throw new Error('实体名称或别名过长');
    if (!entity) { entity = { id: uid(kind), kind }; entities.push(entity); }
    Object.assign(entity, { name: String(name).trim(), aliases: [...new Set(aliases.map(String).map(value => value.trim()).filter(Boolean))] });
    markStoryChange(state, { label: '更新语义实体' });
    return entity;
}

export function resolveEntity(state, kind, value, explicitId = '') {
    const entities = state.chronicle?.entities || [];
    if (explicitId) return entities.find(item => item.id === explicitId && item.kind === kind) || null;
    const matches = entities.filter(item => item.kind === kind && [item.name, ...(item.aliases || [])].includes(String(value).trim()));
    return matches.length === 1 ? matches[0] : null;
}

export function bindCellEntity(state, table, rowIndex, colIndex, entityId) {
    ensureTableIdentity(table);
    const kind = table.columnKinds[colIndex];
    const entity = resolveEntity(state, kind, '', entityId);
    if (!entity || !table.rows[rowIndex]) throw new Error('字段类型与实体不匹配，或数据行不存在');
    const key = `${table.rowIds[rowIndex]}:${table.columnIds[colIndex]}`;
    table.cellRefs[key] = { entityId: entity.id, value: String(table.rows[rowIndex][colIndex] || '') };
    markStoryChange(state, { label: '绑定表格语义实体' });
}

export function getCurrentStateRows(state, tables = state.tableDatabase?.tables || []) {
    return tables.flatMap(table => (table.rows || []).map((row, i) => ({ table: table.name, rowId: table.rowIds?.[i] || '',
        fields: (table.columns || []).map((name, j) => {
            const kind = table.columnKinds?.[j] || 'text';
            const ref = table.cellRefs?.[`${table.rowIds?.[i]}:${table.columnIds?.[j]}`];
            const entity = resolveEntity(state, kind, row[j], ref?.value === String(row[j] || '') ? ref.entityId : '');
            return { name, kind, value: entity?.name || String(row[j] ?? ''), entityId: entity?.id || '', unresolved: kind !== 'text' && !entity };
        }) })));
}

export function storyTimeContext(state) {
    const time = state.chronicle?.clock;
    if (!time || (!time.date && !time.label)) return '';
    return `当前剧情时间：${[time.date, time.label].filter(Boolean).join(' · ')}。回忆不改变当前时钟。`;
}

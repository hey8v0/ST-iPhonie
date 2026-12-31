const recoveryStateKeys = [
    'rpCore',
    'economyLedger',
    'chronicle',
    'facts',
    'storySummaries',
    'stageSummaries',
    'epicSummaries',
    'summaryOverlay',
    'drafts',
    'history',
    'coveredBlockHashes',
    'coveredStageHashes',
    'hiddenMessageIds',
    'customHiddenMessageIds',
    'autoHideRecent',
    'autoSummaryTransactions',
    'taskQueue',
    'taskQueuePaused',
    'turnSummary',
    'tableDatabase',
];

const essentialRecoveryStateKeys = new Set([
    'rpCore',
    'economyLedger',
    'chronicle',
    'facts',
    'storySummaries',
    'stageSummaries',
    'epicSummaries',
    'summaryOverlay',
    'drafts',
    'coveredBlockHashes',
    'coveredStageHashes',
    'hiddenMessageIds',
    'customHiddenMessageIds',
    'autoHideRecent',
    'turnSummary',
    'tableDatabase',
]);

function cloneSerializable(value) {
    if (value === undefined) return undefined;
    if (typeof structuredClone === 'function') return structuredClone(value);
    return JSON.parse(JSON.stringify(value));
}

function stableHash(value) {
    const source = String(value || '');
    let hash = 2166136261;
    for (let index = 0; index < source.length; index++) {
        hash ^= source.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
}

function stableValueHash(value) {
    let hash = 2166136261;
    const update = text => {
        const source = String(text);
        for (let index = 0; index < source.length; index++) {
            hash ^= source.charCodeAt(index);
            hash = Math.imul(hash, 16777619);
        }
    };
    const visit = item => {
        if (item === null) return update('null');
        if (item === undefined) return update('undefined');
        if (Array.isArray(item)) {
            update('[');
            for (const value of item) {
                visit(value);
                update(',');
            }
            return update(']');
        }
        if (typeof item === 'object') {
            update('{');
            for (const key of Object.keys(item).sort()) {
                update(key);
                update(':');
                visit(item[key]);
                update(',');
            }
            return update('}');
        }
        update(`${typeof item}:${String(item)}`);
    };
    visit(value);
    return (hash >>> 0).toString(16).padStart(8, '0');
}

function isQuotaExceededError(error) {
    const name = String(error?.name || '');
    const message = String(error?.message || error || '');
    return name === 'QuotaExceededError'
        || Number(error?.code) === 22
        || Number(error?.code) === 1014
        || /quota|exceed|storage.{0,12}full/i.test(message);
}

function compactRecoveryHistory(value) {
    return (Array.isArray(value) ? value : []).slice(0, 40).map((entry, index) => {
        if (!entry || typeof entry !== 'object') return entry;
        const compact = { ...entry };
        if (entry.draft && typeof entry.draft === 'object') {
            compact.draft = { ...entry.draft, prompt: index < 8 ? entry.draft.prompt : '' };
        }
        if (entry.summary && typeof entry.summary === 'object') {
            compact.summary = { ...entry.summary };
            if (compact.draft?.content && compact.summary.content === compact.draft.content) {
                delete compact.summary.content;
            }
        }
        return compact;
    });
}

function compactRecoveryTasks(value) {
    const source = Array.isArray(value) ? value : [];
    const active = source.filter(task => ['queued', 'running', 'failed', 'partial'].includes(task?.status));
    const completedLimit = Math.max(0, 80 - active.length);
    const completed = completedLimit
        ? source.filter(task => !['queued', 'running', 'failed', 'partial'].includes(task?.status)).slice(-completedLimit)
        : [];
    return [...active, ...completed].map(task => task?.status === 'done'
        ? { ...task, prompt: '', blocks: [], rawResult: '' }
        : task);
}

function hasLegacyTableDatabaseContent(value) {
    if (!value || typeof value !== 'object') return false;
    return Boolean(
        (Array.isArray(value.tables) && value.tables.length > 0)
        || (Array.isArray(value.editDrafts) && value.editDrafts.length > 0)
        || (Array.isArray(value.history) && value.history.length > 0)
        || (Array.isArray(value.undoStack) && value.undoStack.length > 0)
        || (Array.isArray(value.redoStack) && value.redoStack.length > 0)
        || (Array.isArray(value.rollbackHistory) && value.rollbackHistory.length > 0)
    );
}

function compactRecoveryTableDatabase(value, recoveryLevel = 'full') {
    if (!value || typeof value !== 'object') return {};
    if (recoveryLevel !== 'essential') return value;
    return {
        ...value,
        editDrafts: Array.isArray(value.editDrafts) ? value.editDrafts : [],
        history: [],
        undoStack: [],
        redoStack: [],
        rollbackHistory: [],
    };
}

function isIrreplaceableOverlayLink(link) {
    if (!link || typeof link !== 'object') return false;
    return link.establishedBy === 'user' || link.establishedBy === 'llm';
}

function isIrreplaceableOverlaySummary(entry) {
    if (!entry || typeof entry !== 'object') return false;
    return Boolean(
        (entry.derivedBy && entry.derivedBy !== 'local')
        || entry.enrichmentMeta
        || (Array.isArray(entry.searchHints) && entry.searchHints.length > 0)
        || (Array.isArray(entry.verificationHints) && entry.verificationHints.length > 0),
    );
}

function isIrreplaceableOverlayEvent(ev) {
    if (!ev || typeof ev !== 'object') return false;
    return Boolean(ev.derivedBy && ev.derivedBy !== 'local');
}

function compactRecoverySummaryOverlay(value, recoveryLevel = 'full') {
    const out = {
        version: Number(value?.version || 1),
        bySummary: {},
        events: {},
        links: {},
        rejectedLinks: {},
        userNotes: {},
    };
    if (!value || typeof value !== 'object') return out;

    // 1. Always preserve user rejection tombstones (prevents manual unlinks from resurrecting after crash).
    if (value.rejectedLinks && typeof value.rejectedLinks === 'object') {
        const entries = Object.entries(value.rejectedLinks).filter(([, v]) => v && typeof v === 'object');
        entries.sort((a, b) => String(b[1].rejectedAt || '').localeCompare(String(a[1].rejectedAt || '')));
        for (const [k, v] of entries.slice(0, 600)) {
            out.rejectedLinks[k] = {
                pairKey: String(v.pairKey || k),
                fromSummaryKey: String(v.fromSummaryKey || ''),
                toSummaryKey: String(v.toSummaryKey || ''),
                type: String(v.type || ''),
                reason: String(v.reason || '').slice(0, 64),
                rejectedAt: String(v.rejectedAt || ''),
            };
        }
    }

    // 2. Always preserve user notes.
    if (value.userNotes && typeof value.userNotes === 'object') {
        for (const [k, v] of Object.entries(value.userNotes).slice(0, 400)) {
            if (typeof v === 'string' && v.trim()) out.userNotes[k] = v.slice(0, 400);
            else if (v && typeof v === 'object') out.userNotes[k] = v;
        }
    }

    // 3. Preserve ONLY irreplaceable user/LLM links; NEVER dump locally-recomputable bulk links into WAL.
    const linkCap = recoveryLevel === 'essential' ? 200 : 400;
    if (value.links && typeof value.links === 'object') {
        const irreplaceableLinks = Object.entries(value.links).filter(([, link]) => isIrreplaceableOverlayLink(link));
        irreplaceableLinks.sort((a, b) => {
            const userDiff = (a[1].establishedBy === 'user' ? 0 : 1) - (b[1].establishedBy === 'user' ? 0 : 1);
            if (userDiff !== 0) return userDiff;
            return String(b[1].updatedAt || '').localeCompare(String(a[1].updatedAt || ''));
        });
        for (const [linkId, link] of irreplaceableLinks.slice(0, linkCap)) {
            out.links[linkId] = {
                ...link,
                ...(typeof link.evidence === 'string' ? { evidence: link.evidence.slice(0, 160) } : {}),
                ...(Array.isArray(link.sharedEntities) ? { sharedEntities: link.sharedEntities.slice(0, 8) } : {}),
            };
        }
    }

    // 4. Preserve ONLY non-local LLM/user enriched summary/event metadata (skip purely local rebuildable caches).
    // Even in 'essential' recovery mode, retain the most recent 40 irreplaceable LLM/user entries so paid work is never wiped.
    const metaCap = recoveryLevel === 'essential' ? 40 : 120;
    if (value.bySummary && typeof value.bySummary === 'object') {
        const irreplaceableSummaries = Object.entries(value.bySummary)
            .filter(([, entry]) => isIrreplaceableOverlaySummary(entry));
        const keptEntries = irreplaceableSummaries.slice(-metaCap);
        for (const [key, entry] of keptEntries) {
            out.bySummary[key] = {
                summaryKey: entry.summaryKey || key,
                derivedBy: entry.derivedBy || 'llm',
                ...(entry.summaryHash ? { summaryHash: entry.summaryHash } : {}),
                ...(entry.summaryType && entry.summaryType !== 'story' ? { summaryType: entry.summaryType } : {}),
                ...(entry.sourceRevision ? { sourceRevision: entry.sourceRevision } : {}),
                ...(entry.sourceKind && entry.sourceKind !== 'generic_summary' ? { sourceKind: entry.sourceKind } : {}),
                ...(Array.isArray(entry.sourceFloors) && entry.sourceFloors.length ? { sourceFloors: entry.sourceFloors.slice(0, 12) } : {}),
                ...(entry.primaryFloor != null ? { primaryFloor: entry.primaryFloor } : {}),
                ...(entry.title ? { title: String(entry.title).slice(0, 48) } : {}),
                ...(Array.isArray(entry.eventIds) && entry.eventIds.length ? { eventIds: entry.eventIds.slice(0, 12) } : {}),
                ...(entry.overview ? { overview: String(entry.overview).slice(0, 120) } : {}),
                ...(Array.isArray(entry.searchHints) && entry.searchHints.length ? { searchHints: entry.searchHints.slice(0, 8) } : {}),
                ...(Array.isArray(entry.verificationHints) && entry.verificationHints.length ? { verificationHints: entry.verificationHints.slice(0, 4) } : {}),
                ...(entry.enrichmentMeta ? { enrichmentMeta: entry.enrichmentMeta } : {}),
            };
        }
    }
    if (value.events && typeof value.events === 'object') {
        const irreplaceableEvents = Object.entries(value.events)
            .filter(([, ev]) => isIrreplaceableOverlayEvent(ev));
        for (const [evId, ev] of irreplaceableEvents.slice(-metaCap)) {
            out.events[evId] = ev;
        }
    }
    if (value.epistemicFacts && typeof value.epistemicFacts === 'object') {
        const efCap = recoveryLevel === 'essential' ? 60 : 200;
        const efEntries = Object.entries(value.epistemicFacts).filter(([, ef]) => ef && typeof ef === 'object');
        if (efEntries.length) {
            out.epistemicFacts = {};
            for (const [efKey, ef] of efEntries.slice(-efCap)) {
                out.epistemicFacts[efKey] = cloneSerializable(ef);
            }
        }
    }
    return out;
}

function mergeRecoveredSummaryOverlay(currentOverlay, recoveredOverlay) {
    const base = currentOverlay && typeof currentOverlay === 'object' ? cloneSerializable(currentOverlay) : {};
    const rec = recoveredOverlay && typeof recoveredOverlay === 'object' ? cloneSerializable(recoveredOverlay) : {};
    const nextRejected = rec.rejectedLinks && typeof rec.rejectedLinks === 'object' ? rec.rejectedLinks : {};
    const nextUserNotes = rec.userNotes && typeof rec.userNotes === 'object' ? rec.userNotes : {};
    const nextBySummary = {
        ...(base.bySummary && typeof base.bySummary === 'object' ? base.bySummary : {}),
        ...(rec.bySummary && typeof rec.bySummary === 'object' ? rec.bySummary : {}),
    };
    const nextEvents = {
        ...(base.events && typeof base.events === 'object' ? base.events : {}),
        ...(rec.events && typeof rec.events === 'object' ? rec.events : {}),
    };
    const hasEpistemic = (base.epistemicFacts && typeof base.epistemicFacts === 'object')
        || (rec.epistemicFacts && typeof rec.epistemicFacts === 'object');
    const nextEpistemicFacts = hasEpistemic
        ? {
            ...(base.epistemicFacts && typeof base.epistemicFacts === 'object' ? base.epistemicFacts : {}),
            ...(rec.epistemicFacts && typeof rec.epistemicFacts === 'object' ? rec.epistemicFacts : {}),
        }
        : undefined;
    const nextLinks = {};
    const isRejected = link => {
        if (!link || typeof link !== 'object') return true;
        const fromKey = String(link.fromSummaryKey || '');
        const toKey = String(link.toSummaryKey || '');
        const pairKey = String(link.pairKey || `${fromKey}->${toKey}|${String(link.type || '')}`);
        const wildcardKey = `${fromKey}->${toKey}|*`;
        return Boolean(nextRejected[pairKey] || nextRejected[wildcardKey]);
    };
    // Keep existing non-rejected local links, drop any link invalidated by recovered rejection tombstones,
    // and replace irreplaceable user/LLM links authoritatively from WAL.
    for (const [linkId, link] of Object.entries(base.links && typeof base.links === 'object' ? base.links : {})) {
        if (!link || typeof link !== 'object') continue;
        if (isRejected(link)) continue;
        if (isIrreplaceableOverlayLink(link) && !Object.hasOwn(rec.links || {}, linkId)) continue;
        nextLinks[linkId] = link;
    }
    for (const [linkId, link] of Object.entries(rec.links && typeof rec.links === 'object' ? rec.links : {})) {
        if (!link || typeof link !== 'object') continue;
        if (isRejected(link)) continue;
        nextLinks[linkId] = link;
    }
    return {
        version: Number(rec.version || base.version || 1),
        bySummary: nextBySummary,
        events: nextEvents,
        links: nextLinks,
        rejectedLinks: nextRejected,
        userNotes: nextUserNotes,
        ...(nextEpistemicFacts !== undefined ? { epistemicFacts: nextEpistemicFacts } : {}),
        lastSyncRevision: Math.max(0, Number(base.lastSyncRevision || 0)) + 1,
        linksSyncedRevision: null,
    };
}

function makeRecoveryState(state, { clone = true, recoveryLevel = 'full' } = {}) {
    const snapshot = {};
    for (const key of recoveryStateKeys) {
        if (recoveryLevel === 'essential' && !essentialRecoveryStateKeys.has(key)) continue;
        const value = state?.[key];
        if (value === undefined) continue;
        // Skip retired empty tableDatabase shells in WAL serialization & hashing while preserving legacy saves that still carry tables.
        if (key === 'tableDatabase' && !hasLegacyTableDatabaseContent(value)) continue;
        const selected = key === 'taskQueuePaused' ? value === true : key === 'history'
            ? compactRecoveryHistory(value)
            : key === 'taskQueue'
                ? compactRecoveryTasks(value)
                : key === 'tableDatabase'
                    ? compactRecoveryTableDatabase(value, recoveryLevel)
                    : key === 'summaryOverlay'
                        ? compactRecoverySummaryOverlay(value, recoveryLevel)
                : value ?? (['chronicle', 'rpCore'].includes(key) ? null : key === 'turnSummary' ? {} : []);
        snapshot[key] = clone ? cloneSerializable(selected) : selected;
    }
    snapshot.persistenceRevision = Math.max(0, Number(state?.persistenceRevision || 0));
    return snapshot;
}

function makeMessagePatches(chat, messageIds = []) {
    return [...new Set((messageIds || []).map(Number).filter(Number.isFinite))]
        .filter(messageId => chat?.[messageId])
        .map(messageId => ({
            messageId,
            mes: String(chat[messageId]?.mes || ''),
            swipes: cloneSerializable(chat[messageId]?.swipes),
        }));
}

export const DEFAULT_WAL_MAX_FULL_BYTES = 320 * 1024;
export const DEFAULT_WAL_MAX_OTHER_CHATS = 3;

export function createSummaryRecoveryJournal({
    storage = null,
    getStorage = null,
    getChatId = () => '',
    getChatIntegrity = () => '',
    getChatScope = () => '',
    getChatAnchor = () => '',
    keyPrefix = 'bakemono-memory-summary-recovery-v1',
    maxFullBytes = DEFAULT_WAL_MAX_FULL_BYTES,
    maxOtherChats = DEFAULT_WAL_MAX_OTHER_CHATS,
} = {}) {
    const baselineSignatures = new WeakMap();
    const pendingStateRevisions = new WeakMap();

    function makeSignature(state, messagePatches = [], recoveryLevel = 'full') {
        const recoveryState = makeRecoveryState(state, { clone: false, recoveryLevel });
        recoveryState.persistenceRevision = 0;
        return stableValueHash({ state: recoveryState, messagePatches });
    }

    function rememberBaseline(state) {
        if (state && typeof state === 'object') {
            baselineSignatures.set(state, makeSignature(state));
        }
    }

    function resolveStorage() {
        try {
            return typeof getStorage === 'function' ? getStorage() : storage;
        } catch {
            return null;
        }
    }

    function getKey() {
        const chatId = String(getChatId?.() || '').trim();
        return chatId ? `${keyPrefix}:${stableHash(chatId)}` : '';
    }

    function read() {
        const target = resolveStorage();
        const key = getKey();
        if (!target || !key) return null;
        try {
            const parsed = JSON.parse(target.getItem(key) || 'null');
            return parsed && typeof parsed === 'object' ? parsed : null;
        } catch {
            return null;
        }
    }

    function remove() {
        const target = resolveStorage();
        const key = getKey();
        if (!target || !key) return false;
        try {
            target.removeItem(key);
            return true;
        } catch {
            return false;
        }
    }

    function listOtherKeys(target, key) {
        let keys = [];
        try {
            keys = typeof target.keys === 'function' ? target.keys()
                : Number.isInteger(target.length) && typeof target.key === 'function' ? Array.from({ length: target.length }, (_, i) => target.key(i)) : [];
        } catch { keys = []; }
        return keys.filter(item => typeof item === 'string' && item.startsWith(keyPrefix + ':') && item !== key);
    }

    // Copies left by other chats stay until that chat is opened again, and they fill the browser's small local
    // space. When the current chat's copy does not fit, those go first.
    function dropOtherChats(target, key) {
        const others = listOtherKeys(target, key);
        for (const item of others) { try { target.removeItem(item); } catch { /* keep going */ } }
        return others.length;
    }

    // Proactively keep at most `keepCount` most recent other-chat WAL entries so shared localStorage never fills up.
    function pruneOtherChats(target, key, keepCount = maxOtherChats) {
        const cap = Math.max(0, Number.isFinite(Number(keepCount)) ? Math.floor(Number(keepCount)) : DEFAULT_WAL_MAX_OTHER_CHATS);
        const others = listOtherKeys(target, key);
        if (others.length <= cap) return 0;
        const ranked = others.map(item => {
            let ts = -1;
            try {
                const parsed = JSON.parse(target.getItem(item) || 'null');
                const parsedTs = Date.parse(parsed?.updatedAt || '');
                ts = Number.isFinite(parsedTs) ? parsedTs : 0;
            } catch {
                ts = -1;
            }
            return { item, ts };
        });
        ranked.sort((a, b) => b.ts - a.ts || a.item.localeCompare(b.item));
        let removed = 0;
        for (const entry of ranked.slice(cap)) {
            try { target.removeItem(entry.item); removed++; } catch { /* keep going */ }
        }
        return removed;
    }

    function stage(state, chat = [], options = {}) {
        const target = resolveStorage();
        const key = getKey();
        if (!target || !key) return { status: 'unavailable', revision: Number(state?.persistenceRevision || 0) };

        const currentRevision = Math.max(0, Number(state?.persistenceRevision || 0));
        const existing = read();
        if (Number(existing?.revision || 0) > currentRevision) {
            const curIntegrity = String(getChatIntegrity?.() || '').trim();
            const exIntegrity = String(existing?.chatIntegrity || '').trim();
            const curScope = String(getChatScope?.() || '').trim();
            const exScope = String(existing?.chatScope || '').trim();
            const curAnchor = String(getChatAnchor?.() || '').trim();
            const exAnchor = String(existing?.chatAnchor || '').trim();
            const sameAnchorAndScope = Boolean(curAnchor && exAnchor && curAnchor === exAnchor && (!curScope || !exScope || curScope === exScope));
            const foreignJournal = (curIntegrity && exIntegrity && curIntegrity !== exIntegrity && !sameAnchorAndScope)
                || ((curScope && exScope && curScope !== exScope) || (curAnchor && exAnchor && curAnchor !== exAnchor));
            // A stale/mismatched journal entry under the same key must not permanently deadlock future saves; overwrite it cleanly.
            if (!foreignJournal) {
                return { status: 'pending-recovery', revision: Number(existing.revision) };
            }
        }

        const patchById = new Map((existing?.messagePatches || []).map(patch => [Number(patch.messageId), patch]));
        for (const patch of makeMessagePatches(chat, options.messageIds || [])) patchById.set(Number(patch.messageId), patch);
        const messagePatches = [...patchById.values()].sort((a, b) => a.messageId - b.messageId);
        // Always attempt 'full' first so a transient payload spike never permanently locks WAL in 'essential' mode.
        const buildSnapshot = recoveryLevel => {
            const recoveryState = makeRecoveryState(state, { clone: false, recoveryLevel });
            recoveryState.persistenceRevision = 0;
            const sig = stableValueHash({ state: recoveryState, messagePatches });
            return { recoveryState, sig };
        };
        const primary = buildSnapshot('full');
        const signature = primary.sig;
        if (existing?.recoveryLevel !== 'essential' && existing?.signature === signature && Number(existing?.revision || 0) === currentRevision) {
            return { status: 'unchanged', revision: currentRevision };
        }
        if (!existing && baselineSignatures.get(state) === signature) {
            return { status: 'unchanged', revision: currentRevision };
        }

        const revision = Math.max(currentRevision, Number(existing?.revision || 0)) + 1;
        const previousRevision = currentRevision;
        const chatIdHash = stableHash(String(getChatId?.() || ''));
        const chatIntegrity = String(getChatIntegrity?.() || '').trim();
        const chatScope = String(getChatScope?.() || '').trim();
        const chatAnchor = String(getChatAnchor?.() || '').trim();
        const updatedAt = new Date().toISOString();
        const assemblePayload = (recoveryLevel, snapshot) => ({
            schemaVersion: 1,
            recoveryLevel,
            chatIdHash,
            chatIntegrity,
            chatScope,
            chatAnchor,
            revision,
            signature: snapshot.sig,
            updatedAt,
            state: { ...snapshot.recoveryState, persistenceRevision: revision },
            messagePatches,
        });

        let chosenLevel = 'full';
        let serialized = JSON.stringify(assemblePayload('full', primary));
        const byteCap = Number.isFinite(Number(maxFullBytes)) && Number(maxFullBytes) > 0 ? Number(maxFullBytes) : DEFAULT_WAL_MAX_FULL_BYTES;
        if (serialized.length * 2 > byteCap) {
            const compactSnap = buildSnapshot('essential');
            if (existing?.recoveryLevel === 'essential' && existing?.signature === compactSnap.sig && Number(existing?.revision || 0) === currentRevision) {
                return { status: 'unchanged', revision: currentRevision };
            }
            chosenLevel = 'essential';
            serialized = JSON.stringify(assemblePayload('essential', compactSnap));
        }
        state.persistenceRevision = revision;
        pruneOtherChats(target, key, maxOtherChats);

        const tryWriteLevel = (level, snapObj) => {
            const data = JSON.stringify(assemblePayload(level, snapObj));
            try { target.setItem(key, data); }
            catch (writeErr) {
                if (!isQuotaExceededError(writeErr) || !dropOtherChats(target, key)) throw writeErr;
                target.setItem(key, data);
            }
            return true;
        };
        const buildBareSnapshot = () => {
            const baseSnap = buildSnapshot('essential');
            const bareState = {};
            for (const k of ['storySummaries', 'stageSummaries', 'epicSummaries', 'facts', 'taskQueue', 'taskQueuePaused']) {
                if (Object.hasOwn(baseSnap.state, k)) bareState[k] = baseSnap.state[k];
            }
            return { state: bareState, patches: baseSnap.patches, sig: `${baseSnap.sig}|bare` };
        };

        try {
            try {
                target.setItem(key, serialized);
            } catch (writeError) {
                if (chosenLevel === 'essential' && isQuotaExceededError(writeError) && dropOtherChats(target, key)) {
                    target.setItem(key, serialized);
                } else {
                    throw writeError;
                }
            }
            pendingStateRevisions.set(state, revision);
            return { status: chosenLevel === 'essential' ? 'staged-compact' : 'staged', revision };
        } catch (error) {
            if (isQuotaExceededError(error)) {
                if (chosenLevel === 'full') {
                    try {
                        tryWriteLevel('essential', buildSnapshot('essential'));
                        pendingStateRevisions.set(state, revision);
                        return { status: 'staged-compact', revision };
                    } catch (compactError) {
                        if (!isQuotaExceededError(compactError)) {
                            state.persistenceRevision = previousRevision;
                            return { status: 'error', revision: previousRevision, error: compactError };
                        }
                    }
                }
                // Final bare fallback: keep core summaries, facts, and task queue even when summaryOverlay/chronicle exceeds quota.
                try {
                    tryWriteLevel('bare', buildBareSnapshot());
                    pendingStateRevisions.set(state, revision);
                    return { status: 'staged-compact', revision };
                } catch (bareError) {
                    state.persistenceRevision = previousRevision;
                    return {
                        status: isQuotaExceededError(bareError) ? 'quota-exceeded' : 'error',
                        revision: previousRevision,
                        error: bareError,
                    };
                }
            }
            state.persistenceRevision = previousRevision;
            return {
                status: 'error',
                revision: previousRevision,
                error,
            };
        }
    }

    function reconcile(state, chat = []) {
        const payload = read();
        if (!payload) {
            rememberBaseline(state);
            return { status: 'none', revision: Number(state?.persistenceRevision || 0) };
        }
        const currentIntegrity = String(getChatIntegrity?.() || '').trim();
        const payloadIntegrity = String(payload.chatIntegrity || '').trim();
        const sameIntegrity = Boolean(currentIntegrity && payloadIntegrity && currentIntegrity === payloadIntegrity);
        const currentScope = String(getChatScope?.() || '').trim();
        const payloadScope = String(payload.chatScope || '').trim();
        const currentAnchor = String(getChatAnchor?.() || '').trim();
        const payloadAnchor = String(payload.chatAnchor || '').trim();
        const sameAnchorAndScope = Boolean(currentAnchor && payloadAnchor && currentAnchor === payloadAnchor && (!currentScope || !payloadScope || currentScope === payloadScope));
        if (currentIntegrity && payloadIntegrity && currentIntegrity !== payloadIntegrity && !sameAnchorAndScope) {
            rememberBaseline(state);
            return { status: 'integrity-mismatch', revision: Number(state?.persistenceRevision || 0) };
        }
        if (!sameIntegrity && currentScope && payloadScope && currentScope !== payloadScope) {
            rememberBaseline(state);
            return { status: 'scope-mismatch', revision: Number(state?.persistenceRevision || 0) };
        }
        if (!sameIntegrity && currentAnchor && payloadAnchor && currentAnchor !== payloadAnchor) {
            rememberBaseline(state);
            return { status: 'anchor-mismatch', revision: Number(state?.persistenceRevision || 0) };
        }
        const savedRevision = Math.max(0, Number(state?.persistenceRevision || 0));
        const pendingRevision = Math.max(0, Number(payload.revision || 0));
        if (pendingRevision <= savedRevision) {
            if (Number(pendingStateRevisions.get(state) || 0) >= pendingRevision) {
                return { status: 'pending-verification', revision: savedRevision };
            }
            remove();
            rememberBaseline(state);
            return { status: pendingRevision === savedRevision ? 'verified' : 'stale', revision: savedRevision };
        }

        const payloadLevel = payload.recoveryLevel === 'essential' ? 'essential' : 'full';
        const changedStateKeys = recoveryStateKeys.filter(key => (
            Object.hasOwn(payload.state || {}, key)
            && stableValueHash(key === 'taskQueuePaused' ? payload.state[key] === true : payload.state[key])
                !== stableValueHash(
                    key === 'taskQueuePaused'
                        ? state?.[key] === true
                        : key === 'summaryOverlay'
                            ? compactRecoverySummaryOverlay(state?.[key], payloadLevel)
                            : ['chronicle', 'rpCore'].includes(key)
                                ? state?.[key] ?? null
                                : state?.[key],
                )
        ));
        const changedMessageIds = [];
        for (const patch of payload.messagePatches || []) {
            const message = chat?.[Number(patch.messageId)];
            if (!message) continue;
            if (
                String(message.mes || '') !== String(patch.mes || '')
                || stableValueHash(message.swipes) !== stableValueHash(patch.swipes)
            ) {
                changedMessageIds.push(Number(patch.messageId));
            }
        }
        for (const key of [...recoveryStateKeys, 'persistenceRevision']) {
            if (!Object.hasOwn(payload.state || {}, key)) continue;
            if (key === 'summaryOverlay') {
                state.summaryOverlay = mergeRecoveredSummaryOverlay(state.summaryOverlay, payload.state.summaryOverlay);
            } else {
                state[key] = cloneSerializable(payload.state[key]);
            }
        }
        for (const patch of payload.messagePatches || []) {
            const message = chat?.[Number(patch.messageId)];
            if (!message) continue;
            message.mes = String(patch.mes || '');
            if (patch.swipes === undefined) delete message.swipes;
            else message.swipes = cloneSerializable(patch.swipes);
        }
        pendingStateRevisions.set(state, pendingRevision);
        const summaryItems = ['storySummaries', 'stageSummaries', 'epicSummaries', 'drafts']
            .reduce((sum, key) => sum + (Array.isArray(payload.state?.[key]) ? payload.state[key].length : 0), 0);
        const tableRows = (payload.state?.tableDatabase?.tables || [])
            .reduce((sum, table) => sum + (Array.isArray(table?.rows) ? table.rows.length : 0), 0);
        const changed = changedStateKeys.length > 0 || changedMessageIds.length > 0;
        return {
            status: changed ? 'recovered' : 'revision-only',
            revision: pendingRevision,
            patchedMessages: changedMessageIds.length,
            summaryItems,
            tableRows,
            changedStateKeys,
        };
    }

    function markCommitted(state, committedRevision = null) {
        const existing = read();
        const savedRev = Math.max(0, Number(committedRevision ?? state?.persistenceRevision ?? 0));
        if (existing && Number(existing.revision || 0) <= savedRev) {
            remove();
        }
        if (state && typeof state === 'object') {
            pendingStateRevisions.delete(state);
            rememberBaseline(state);
        }
        return true;
    }

    return {
        getKey,
        markCommitted,
        peek: read,
        reconcile,
        remove,
        stage,
    };
}

import {
    computeMonotonicFloorShiftMap,
    ensureChronicle,
    mayHaveFloorShift,
    messageRevision,
    remapChronicleAndSummaryFloorShifts,
    syncChronicleSourcesTail,
} from '../memory/story-state.js';
import {
    anchorMatchesChat,
    computeChatAnchor,
    computeLooseChatAnchor,
    detachedChatState,
    floorIdentityAnchor,
    isDetachedChatState,
    normalizeChatId,
    resolveChatId,
    resolveChatScope,
    sameNormalizedChatId,
} from './chat-ready.js';
import { getHash, proseStillIntact, stripPostReplyTags } from '../shared/text.js';
import { removeRpVectorCache } from '../vector/source-policy.js';
import { migrateLegacyRuleDefaults } from '../config/legacy-rule-defaults.js';
import { cleanFloorEvidenceText } from '../facts/evidence.js';
import { cardCausalFloors, cardMentions, normalizeFacts, remapFactsFloorShifts, undoFactsUpdate } from '../facts/model.js';
import { buildSourceValidityScope } from '../memory/source-validity.js';
import { pruneSummaryOverlayForScope, remapSummaryOverlayFloorShifts } from '../veins/summary-events.js';
import { migrateLegacySmartEnhanceDefaults } from './config-sync.js';
import {
    buildLiveFloorSnapshotMap,
    hasActiveEconomyState,
    isEventSourceActiveInLiveChat,
    normalizeEconomyLedger,
    rebaseEconomyLedgerForBranch,
    remapEconomyFloorShifts,
} from '../economy/index.js';

export function ensureCurrentChatStateSlot({
    getChatMetadata,
    chatMetadata,
    storageKey,
    createState,
} = {}) {
    const currentChatMetadata = getChatMetadata?.() || chatMetadata;
    if (!currentChatMetadata || typeof currentChatMetadata !== 'object') {
        throw new Error('Current SillyTavern chat metadata is unavailable');
    }
    const isNewChatState = !currentChatMetadata[storageKey];
    if (isNewChatState) {
        currentChatMetadata[storageKey] = createState();
    }
    return {
        chatMetadata: currentChatMetadata,
        isNewChatState,
        state: currentChatMetadata[storageKey],
    };
}

// While SillyTavern is still reading the chat, nothing is attached to its metadata (see chat-ready.js).
export function resolveChatStateSlot({ isChatReady, getChatMetadata, chatMetadata, storageKey, createState } = {}) {
    if (typeof isChatReady === 'function' && !isChatReady()) {
        const detached = detachedChatState(getChatMetadata?.() || chatMetadata, createState);
        return { isNewChatState: detached.created, state: detached.state, detached: true };
    }
    return ensureCurrentChatStateSlot({ getChatMetadata, chatMetadata, storageKey, createState });
}

export function shouldSanitizeChatState(previousLength, chatLength) {
    return Number.isFinite(previousLength) && chatLength < previousLength;
}

export function createChatStateService({
    defaultState,
    chatMetadata,
    getChatMetadata,
    storageKey,
    extensionSettings,
    getContext,
    getFallbackChat,
    applyGlobalActiveConfigToState,
    fillMissingDefaults,
    migrateBuiltInInjectionDefaults,
    legacyInjectionTemplate,
    defaultInjectionTemplate,
    migrateGenerationPrompts,
    defaultStoryGenerationPrompt,
    defaultGenericStoryGenerationPrompt,
    defaultMissingSummaryPrompt,
    defaultStageGenerationPrompt,
    defaultGenericStageGenerationPrompt,
    defaultEpicGenerationPrompt,
    defaultGenericEpicGenerationPrompt,
    migrateBuiltInStructuredPrompt,
    migrateStagePromptTimeSpan,
    migrateEpicPromptTimeSpan,
    normalizeArrayFields,
    getSummaryLevel,
    blockTypes,
    sortSummariesBySource,
    normalizeInjectionMemoryBody,
    renderInjectionContent,
    saveState,
    getFiniteMessageIds,
    ensureObjectField,
    normalizeWorkflowState,
    defaultAutomation,
    defaultGenerationTargets,
    migrateTurnSummaryPrompt,
    defaultTurnSummaryPrompt,
    ensureGlobalSettings,
    migrateInlineSummaryPrompt,
    defaultInlineSummaryPrompt,
    defaultVectorMemory,
    migrateVectorQueryRewritePrompt,
    unique,
    getActiveCoveredStageHashes,
    getInjectionMemoryParts,
    installCompactStateSerializer,
    isChatReady,
} = {}) {
    const sanitizedChatLengths = new WeakMap();
    const lastFullChatDigests = new WeakMap();
    const preRewindCheckpoints = new WeakMap();
    const floorDigestCache = new WeakMap();
    const fnvMixText = (hash, text) => {
        let h = hash;
        const s = String(text || '');
        for (let i = 0; i < s.length; i += 1) {
            h ^= s.charCodeAt(i);
            h = Math.imul(h, 16777619);
        }
        return h;
    };
    const getFloorDigest = m => {
        if (!m || typeof m !== 'object') return 0x811c9dc5;
        const name = String(m.name || '');
        const isUser = Boolean(m.is_user);
        const isSystem = Boolean(m.is_system);
        const swipeId = String(m.swipe_id ?? m.swipeId ?? '');
        const mes = String(m.mes || '');
        const cached = floorDigestCache.get(m);
        if (cached && cached.name === name && cached.isUser === isUser && cached.isSystem === isSystem && cached.swipeId === swipeId && cached.mes === mes) {
            return cached.hash;
        }
        let h = 2166136261;
        h = fnvMixText(h, name);
        h = Math.imul(h ^ 0x1e, 16777619);
        h = Math.imul(h ^ (isUser ? 1 : 0), 16777619);
        h = Math.imul(h ^ (isSystem ? 2 : 0), 16777619);
        h = Math.imul(h ^ 0x1d, 16777619);
        h = fnvMixText(h, swipeId);
        h = Math.imul(h ^ 0x1f, 16777619);
        h = fnvMixText(h, mes);
        const hash = h >>> 0;
        floorDigestCache.set(m, { name, isUser, isSystem, swipeId, mes, hash });
        return hash;
    };
    const computeExactTimelineDigest = chatArr => {
        if (!Array.isArray(chatArr) || !chatArr.length) return '';
        let h1 = Math.imul(2166136261 ^ chatArr.length, 16777619);
        let h2 = 0x9e3779b9 ^ chatArr.length;
        for (let i = 0; i < chatArr.length; i += 1) {
            const fh = getFloorDigest(chatArr[i]);
            h1 = Math.imul(h1 ^ (fh ^ (i + 1)), 16777619);
            h2 = Math.imul(h2 ^ fh, 2246822519);
            h2 ^= (h2 >>> 13);
        }
        return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
    };
    const normalizedFactsSet = new WeakSet();
    const isAlreadyNormalizedFacts = facts => Boolean(
        facts
        && normalizedFactsSet.has(facts)
        && facts.settings && typeof facts.settings === 'object'
        && facts.reflection && typeof facts.reflection === 'object'
        && Array.isArray(facts.cards)
        && Array.isArray(facts.history)
        && Array.isArray(facts.conflicts)
        && facts.cards.every(c => c && typeof c.id === 'string' && c.fields && Array.isArray(c.userFields) && Array.isArray(c.aliases)),
    );
    const maxStoredScanPreviewItems = 240;

    function cloneDefaultState() {
        return structuredClone(defaultState);
    }
    
    const messageAnchorOf = message => message && typeof message === 'object'
        ? getHash(JSON.stringify([message.send_date || '', message.name || '', !!message.is_user]))
        : '';

    function collectSummaryFloors(item, state) {
        if (!item) return [];
        const out = [...getFiniteMessageIds(item.sourceMessageIds || [])];
        if (item.messageId !== undefined && item.messageId !== null) {
            const n = Number(item.messageId);
            if (Number.isInteger(n)) out.push(n);
        }
        if (Array.isArray(item.provenance?.inputs)) {
            for (const input of item.provenance.inputs) {
                if (!input) continue;
                const f = input.kind === 'legacy' ? input.ref?.floor : input.floor;
                if (Number.isInteger(f)) out.push(f);
            }
        }
        const linkRefs = item.hash ? state?.chronicle?.links?.[item.hash]?.refs : null;
        if (Array.isArray(linkRefs)) {
            for (const ref of linkRefs) {
                if (Number.isInteger(ref?.floor)) out.push(ref.floor);
            }
        }
        return out;
    }

    function hasOutOfRangeData(state, maxId) {
        if (!Number.isInteger(maxId) || maxId < 0) return false;
        const beyond = id => Number.isInteger(Number(id)) && Number(id) < Number.MAX_SAFE_INTEGER && Number(id) > maxId;
        const listHasBeyond = list => Array.isArray(list) && list.some(item => {
            if (!item || item.carriedOver || item.metadata?.carriedOver || item.externalImport || item.metadata?.externalImport) return false;
            return collectSummaryFloors(item, state).some(beyond);
        });
        if (listHasBeyond(state.blocks) || listHasBeyond(state.storySummaries) || listHasBeyond(state.stageSummaries) || listHasBeyond(state.epicSummaries)) return true;
        if ((state.hiddenMessageIds || []).some(beyond) || (state.customHiddenMessageIds || []).some(beyond)) return true;
        if ((state.vectorMemory?.records || []).some(r => beyond(r?.messageId))) return true;
        if (beyond(state.turnSummary?.lastProcessedMessageId) || beyond(state.inlineGeneration?.lastProcessedMessageId)) return true;
        if (state.facts && typeof state.facts === 'object') {
            if (Number.isInteger(state.facts.lastIntegratedFloor) && state.facts.lastIntegratedFloor > maxId) return true;
            for (const entry of state.facts.history || []) {
                if (!entry || entry.undone || entry.trigger === 'user') continue;
                if (beyond(entry.floorTo) || beyond(entry.floorFrom)) return true;
                if ((entry.sources || []).some(s => beyond(s?.floorEnd))) return true;
            }
            for (const card of state.facts.cards || []) {
                if ((card.floors || []).some(beyond)) return true;
                if (Object.values(card.asOf || {}).some(beyond)) return true;
                if ((card.timeline || []).some(t => beyond(t?.floor))) return true;
                if (cardCausalFloors(card).some(beyond)) return true;
            }
        }
        if (state.summaryOverlay && typeof state.summaryOverlay === 'object') {
            for (const entry of Object.values(state.summaryOverlay.bySummary || {})) {
                if (!entry || entry.carriedOver || entry.externalImport) continue;
                if (beyond(entry.primaryFloor)) return true;
                if (Array.isArray(entry.sourceFloors) && entry.sourceFloors.some(beyond)) return true;
            }
            for (const ev of Object.values(state.summaryOverlay.events || {})) {
                if (!ev || !Array.isArray(ev.sources)) continue;
                if (ev.sources.some(src => !src?.carriedOver && !src?.externalImport && (beyond(src?.floor) || (Array.isArray(src?.sourceFloors) && src.sourceFloors.some(beyond))))) {
                    return true;
                }
            }
        }
        if (state.economyLedger && typeof state.economyLedger === 'object') {
            if ((state.economyLedger.events || []).some(ev => beyond(ev?.source?.floor))) return true;
            if ((state.economyLedger.decisions || []).some(d => beyond(d?.floor))) return true;
            if ((state.economyLedger.pending || []).some(p => beyond(p?.source?.floor))) return true;
        }
        return false;
    }

    /**
     * Detects when a branched chat has diverged from its parent chat at some floor `<= maxId`
     * (including branches that have already grown longer than the parent chat or were opened on an older plugin version).
     */
    function detectBranchDivergence(state, sourceChat, { isBranch = false } = {}) {
        const divergedSummaryHashes = new Set();
        if (!Array.isArray(sourceChat) || !sourceChat.length) {
            return { diverged: false, cutoffFloor: -1, divergedSummaryHashes };
        }
        const maxId = sourceChat.length - 1;
        let cutoffFloor = maxId;
        let diverged = false;

        // 1. Compare recorded chronicle.sources against current messages.
        // Distinguish a true branch tail-replacement from mid-chat floor deletion/insertion, persona rename, or last-floor swipe/regen.
        const prevSources = Array.isArray(state.chronicle?.sources) ? state.chronicle.sources : [];
        const strippedRevOf = msg => messageRevision({ ...msg, mes: stripPostReplyTags(msg?.mes || '').trim() });
        if (prevSources.length > 1) {
            let prevAnchors = null;
            let prevRevs = null;
            const ensurePrevLookups = () => {
                if (prevAnchors) return;
                prevAnchors = new Set();
                prevRevs = new Set();
                for (let k = 1; k < prevSources.length; k++) {
                    const s = prevSources[k];
                    if (s?.anchor) prevAnchors.add(s.anchor);
                    if (s?.revision) prevRevs.add(s.revision);
                    if (s?.memoryRevision) prevRevs.add(s.memoryRevision);
                }
            };
            const matchesAnyPrev = msg => {
                if (!msg) return false;
                ensurePrevLookups();
                const a = messageAnchorOf(msg);
                if (a && prevAnchors.has(a)) return true;
                const r1 = messageRevision(msg), r2 = strippedRevOf(msg);
                return prevRevs.has(r1) || prevRevs.has(r2);
            };
            const limit = Math.min(prevSources.length, sourceChat.length);
            for (let i = 1; i < limit; i++) {
                const prev = prevSources[i];
                const msg = sourceChat[i];
                if (!prev || !msg) continue;
                const hasDate = Boolean(String(msg.send_date || '').trim());
                const sameDateAndRole = hasDate && String(prev.date || '') === String(msg.send_date || '') && Boolean(prev.user) === Boolean(msg.is_user);
                if (sameDateAndRole && !isBranch) continue;
                const curAnchor = messageAnchorOf(msg);
                const anchorDiff = !!(prev.anchor && curAnchor && prev.anchor !== curAnchor && !sameDateAndRole && (isBranch || hasDate));
                const noDateRevDiff = isBranch && !hasDate && !!(prev.revision && prev.revision !== messageRevision(msg) && prev.memoryRevision !== strippedRevOf(msg));
                if (anchorDiff || noDateRevDiff) {
                    // If current message or any subsequent message in sourceChat still matches an existing floor in prevSources,
                    // this is a mid-chat deletion/insertion/edit/rename in the same timeline — NOT a branch cutoff at i - 1.
                    let laterMatches = false;
                    for (let j = i; j < sourceChat.length; j++) {
                        if (matchesAnyPrev(sourceChat[j])) { laterMatches = true; break; }
                    }
                    if (laterMatches) continue;
                    // On a non-branch chat, regenerating/replacing the very last floor alone is normal turn editing, not a branch.
                    if (!isBranch && i === prevSources.length - 1 && sourceChat.length === prevSources.length) continue;
                    diverged = true;
                    cutoffFloor = Math.min(cutoffFloor, i - 1);
                    break;
                }
            }
        }

        // 2. On confirmed branches, also check summary provenance & chronicle.links refs against the current branch floors.
        let sourceById = null;
        const ensureSourceById = () => {
            if (!sourceById) {
                sourceById = new Map();
                for (let k = 0; k < prevSources.length; k++) {
                    if (prevSources[k]?.id) sourceById.set(prevSources[k].id, prevSources[k]);
                }
            }
            return sourceById;
        };
        const markDiverged = (hash, floor) => {
            diverged = true;
            if (hash) divergedSummaryHashes.add(hash);
            if (Number.isInteger(floor) && floor >= 0 && floor <= maxId) {
                cutoffFloor = Math.min(cutoffFloor, floor - 1);
            }
        };
        if (isBranch || diverged) {
            for (const list of [state.storySummaries, state.stageSummaries, state.epicSummaries]) {
                for (const item of Array.isArray(list) ? list : []) {
                    if (!item || item.carriedOver || item.metadata?.carriedOver || item.externalImport || item.metadata?.externalImport) continue;
                    for (const input of item.provenance?.inputs || []) {
                        if (!input) continue;
                        if (input.kind === 'legacy' && input.ref) {
                            const f = input.ref.floor;
                            if (Number.isInteger(f) && f > maxId && isBranch) markDiverged(item.hash, null);
                            else if (isBranch && Number.isInteger(f) && sourceChat[f] && input.ref.anchor && messageAnchorOf(sourceChat[f]) !== refAnchorOf(input.ref, sourceChat[f], isBranch)) {
                                markDiverged(item.hash, f);
                            }
                        } else if (isBranch && (input.kind === 'body' || input.kind === 'tag')) {
                            const f = input.floor;
                            if (Number.isInteger(f) && f > maxId) {
                                markDiverged(item.hash, null);
                            } else if (Number.isInteger(f) && sourceChat[f] && ensureSourceById().size > 0 && input.sourceId && !ensureSourceById().has(input.sourceId)) {
                                const curText = String(sourceChat[f].mes || '').trim();
                                const strippedText = stripPostReplyTags(curText).trim();
                                if (!input.revision || (getHash(curText) !== input.revision && getHash(strippedText) !== (input.strippedRevision || input.revision))) {
                                    markDiverged(item.hash, f);
                                }
                            }
                        }
                    }
                    const linkRefs = item.hash ? state.chronicle?.links?.[item.hash]?.refs : null;
                    for (const ref of Array.isArray(linkRefs) ? linkRefs : []) {
                        if (!ref || !Number.isInteger(ref.floor)) continue;
                        if (ref.floor > maxId && isBranch) {
                            markDiverged(item.hash, null);
                        } else if (isBranch && sourceChat[ref.floor]) {
                            const hasDate = Boolean(String(sourceChat[ref.floor].send_date || '').trim());
                            if (ref.anchor && (isBranch || hasDate) && messageAnchorOf(sourceChat[ref.floor]) !== ref.anchor) {
                                markDiverged(item.hash, ref.floor);
                            } else if (ensureSourceById().size > 0 && ref.id && !String(ref.id).startsWith('missing:') && !ensureSourceById().has(ref.id)
                                && ref.revision && messageRevision(sourceChat[ref.floor]) !== ref.revision
                                && (!ref.memoryRevision || strippedRevOf(sourceChat[ref.floor]) !== ref.memoryRevision)) {
                                markDiverged(item.hash, ref.floor);
                            }
                        }
                    }
                }
            }
            // P0-2 (D-07): Check floor-bound economy events on branches (including equal-length forks where
            // chronicle/summaries may not have diverged or been created yet).
            if (isBranch && hasActiveEconomyState(state.economyLedger) && Array.isArray(state.economyLedger.events)) {
                const ecoLiveMap = buildLiveFloorSnapshotMap(sourceChat, state.chronicle?.sources || null);
                for (const ev of state.economyLedger.events) {
                    if (!ev || ev.status !== 'confirmed') continue;
                    const fl = Number(ev.source?.floor);
                    if (!Number.isInteger(fl) || fl < 0) continue;
                    if (fl > maxId) {
                        diverged = true;
                    } else if (!isEventSourceActiveInLiveChat(ev, ecoLiveMap, { asOfFloor: maxId })) {
                        markDiverged(null, fl);
                    }
                }
            }
        }

        // 3. Check scanned inline blocks whose text no longer exists in the branch floor at that index.
        if (isBranch) {
            for (const block of Array.isArray(state.blocks) ? state.blocks : []) {
                if (!block || !Number.isInteger(block.messageId) || block.messageId > maxId || !sourceChat[block.messageId]) continue;
                const snippet = String(block.content || '').trim().slice(0, 40);
                if (snippet.length >= 12 && !String(sourceChat[block.messageId].mes || '').includes(snippet)) {
                    markDiverged(block.hash, block.messageId);
                }
            }
        }

        cutoffFloor = Math.max(-1, Math.min(maxId, cutoffFloor));
        return { diverged, cutoffFloor, divergedSummaryHashes };
    }
    const refAnchorOf = (ref, msg, isBranch) => (isBranch || Boolean(String(msg?.send_date || '').trim())) ? ref.anchor : messageAnchorOf(msg);

    function hasPositiveTimelineOverlap(state, sourceChat) {
        if (state?.carriedOver || !Array.isArray(sourceChat) || sourceChat.length < 2) return false;
        const datedAnchors = new Set();
        const currentRevisions = new Set();
        for (let i = 1; i < Math.min(sourceChat.length, 40); i++) {
            const m = sourceChat[i];
            if (!m) continue;
            const date = String(m.send_date || '').trim();
            if (date) {
                datedAnchors.add(getHash(JSON.stringify([date, m.name || '', !!m.is_user])));
            }
            currentRevisions.add(messageRevision(m));
            currentRevisions.add(messageRevision({ ...m, mes: stripPostReplyTags(m.mes || '').trim() }));
        }
        const prevSources = Array.isArray(state?.chronicle?.sources) ? state.chronicle.sources : [];
        for (let i = 1; i < Math.min(prevSources.length, 24); i++) {
            const src = prevSources[i];
            if (!src) continue;
            if (src.anchor && datedAnchors.has(src.anchor)) return true;
            const srcDate = String(src.date || '').trim();
            if (srcDate && sourceChat[i] && String(sourceChat[i].send_date || '').trim() === srcDate && Boolean(sourceChat[i].user ?? sourceChat[i].is_user) === Boolean(src.user)) {
                return true;
            }
            if ((src.revision && currentRevisions.has(src.revision)) || (src.memoryRevision && currentRevisions.has(src.memoryRevision))) {
                return true;
            }
        }
        for (const list of [state?.storySummaries, state?.stageSummaries, state?.epicSummaries]) {
            for (const item of Array.isArray(list) ? list : []) {
                if (!item || item.carriedOver || item.metadata?.carriedOver) continue;
                for (const input of item.provenance?.inputs || []) {
                    if (!input || !Number.isInteger(input.floor) || input.floor < 1) continue;
                    const msg = sourceChat[input.floor];
                    if (!msg?.mes) continue;
                    const raw = String(msg.mes || '').trim();
                    const stripped = stripPostReplyTags(raw).trim();
                    if ((input.revision && getHash(raw) === input.revision)
                        || (input.strippedRevision && getHash(stripped) === input.strippedRevision)
                        || ((input.proseRevision || input.proseAnchors?.length) && proseStillIntact(raw, input))) {
                        return true;
                    }
                }
            }
        }
        return false;
    }

    function hasLegacyChronicleMismatch(state, sourceChat) {
        if (state?.carriedOver || !Array.isArray(sourceChat) || sourceChat.length < 2) return false;
        const prevSources = state?.chronicle?.sources;
        if (!Array.isArray(prevSources) || prevSources.length < 2) return false;
        const prevPostGreeting = prevSources.slice(1, Math.min(prevSources.length, 24)).filter(Boolean);
        if (!prevPostGreeting.length) return false;
        return !hasPositiveTimelineOverlap(state, sourceChat);
    }

    function purgeForeignSaveData(state) {
        const isCarried = item => !!(item?.carriedOver || item?.metadata?.carriedOver || item?.externalImport || item?.metadata?.externalImport);
        let prunedCount = 0;
        const filterKeepCarried = arr => {
            const src = Array.isArray(arr) ? arr : [];
            const kept = src.filter(isCarried);
            prunedCount += Math.max(0, src.length - kept.length);
            return kept;
        };
        prunedCount += (state.blocks?.length || 0) + (state.scanPreview?.length || 0);
        state.blocks = [];
        state.scanPreview = [];
        state.storySummaries = filterKeepCarried(state.storySummaries);
        state.stageSummaries = filterKeepCarried(state.stageSummaries);
        state.epicSummaries = filterKeepCarried(state.epicSummaries);
        state.coveredBlockHashes = [];
        state.coveredStageHashes = [...getActiveCoveredStageHashes(state)];
        state.hiddenMessageIds = [];
        state.customHiddenMessageIds = [];
        if (state.autoHideRecent && typeof state.autoHideRecent === 'object') state.autoHideRecent.managedMessageIds = [];
        state.autoSummaryTransactions = [];
        state.drafts = [];
        state.history = [];
        state.taskQueue = [];
        state.memoryRecords = [];
        state.chronicle = null;
        if (state.vectorMemory && typeof state.vectorMemory === 'object') {
            prunedCount += (state.vectorMemory.records?.length || 0);
            state.vectorMemory.records = [];
            state.vectorMemory.lastHits = [];
            delete state.vectorMemory.sidecar;
            delete state.vectorMemory.localSidecar;
            state.vectorMemory.dirty = true;
            state.vectorMemory.dirtyReason = '检测到跨档串入，已清空旧对话向量索引';
            state.vectorMemory.lastIndexedSignature = '';
        }
        if (state.facts && typeof state.facts === 'object') {
            const prevCards = Array.isArray(state.facts.cards) ? state.facts.cards : [];
            const keptCards = prevCards.filter(c => c && c.carriedOver === true);
            prunedCount += Math.max(0, prevCards.length - keptCards.length);
            state.facts.cards = keptCards;
            state.facts.lastIntegratedFloor = -1;
            state.facts.integrated = {};
            state.facts.doneStages = [];
            state.facts.deepDoneStages = [];
            state.facts.conflicts = [];
            state.facts.history = [];
            if (!state.carriedOver && state.facts.reflection) {
                state.facts.reflection = { mainline: '', threads: '', arcs: '', tensions: '', updatedAt: null };
            }
        }
        if (state.summaryOverlay && typeof state.summaryOverlay === 'object') {
            const validKeptHashes = new Set([
                ...(state.storySummaries || []).map(s => s?.hash).filter(Boolean),
                ...(state.stageSummaries || []).map(s => s?.hash).filter(Boolean),
                ...(state.epicSummaries || []).map(s => s?.hash).filter(Boolean),
            ]);
            prunedCount += pruneSummaryOverlayForScope(state, {
                maxFloor: -1,
                validSummaryHashes: validKeptHashes,
                keepIndependent: true,
            }).prunedCount;
        }
        if (state.economyLedger && typeof state.economyLedger === 'object') {
            if (hasActiveEconomyState(state.economyLedger)) {
                const snap = state.economyLedger.baseline?.snapshot || {};
                prunedCount += Math.max(
                    1,
                    (state.economyLedger.events?.length || 0)
                    + Object.keys(snap.wallets || {}).length
                    + Object.keys(snap.stacks || {}).length
                    + Object.keys(snap.instances || {}).length
                    + Object.keys(state.economyLedger.bindings || {}).length
                    + (state.economyLedger.pending?.length || 0),
                );
            }
            delete state.economyLedger;
        }
        const parts = getInjectionMemoryParts(state);
        state.generatedMemory = parts.memory;
        state.injection.content = renderInjectionContent(state);
        return prunedCount;
    }

    function sanitizeChatStateWhenStructureChanges(state) {
        // Never purge or prune while the chat is detached / mid-load or when identity is transiently uncertain.
        if (isDetachedChatState(state) || isChatReady?.() === false) {
            return;
        }
        const context = getContext();
        const sourceChat = context.chat || getFallbackChat() || [];
        const chatLength = Array.isArray(sourceChat) ? sourceChat.length : 0;
        const hasStoredMemory = Boolean(
            state.storySummaries?.length
            || state.stageSummaries?.length
            || state.epicSummaries?.length
            || state.facts?.cards?.length
            || state.drafts?.length
            || state.chronicle?.sources?.length
            || hasActiveEconomyState(state.economyLedger)
        );
        // Reloading a chat momentarily empties `chat` while keeping metadata: pause cleanup until floors arrive.
        if (chatLength === 0 && hasStoredMemory) {
            return;
        }
        const previousLength = sanitizedChatLengths.get(state);
        const maxId = chatLength - 1;
        const rawMeta = getChatMetadata?.() || chatMetadata || null;
        const currentIntegrity = String(rawMeta?.integrity || '').trim();
        const currentChatId = normalizeChatId(resolveChatId(context));
        const currentScope = resolveChatScope(context);
        const currentAnchor = computeChatAnchor(sourceChat);
        const currentLooseAnchor = computeLooseChatAnchor(sourceChat);
        const currentFloor1Id = floorIdentityAnchor(sourceChat, 1);
        const mainChat = normalizeChatId(rawMeta?.main_chat);
        let guard = state.chatGuard && typeof state.chatGuard === 'object' ? state.chatGuard : (state.chatGuard = {});
        const guardChatId = normalizeChatId(guard.ownerChatId);
        const isMetadataBranch = Boolean(mainChat && (!currentChatId || !sameNormalizedChatId(mainChat, currentChatId)));
        const uncleanedMetadataBranch = isMetadataBranch && normalizeChatId(guard.branchCleanedFor) !== (currentChatId || mainChat);

        const sameIntegrity = Boolean(currentIntegrity && guard.ownerIntegrity && guard.ownerIntegrity === currentIntegrity);
        const sameOwnChatId = Boolean(currentChatId && guardChatId && sameNormalizedChatId(guardChatId, currentChatId));
        const timelineOverlap = () => hasPositiveTimelineOverlap(state, sourceChat);
        const anchorMatched = !currentAnchor || !guard.ownerAnchor || anchorMatchesChat(guard.ownerAnchor, sourceChat, {
            savedLooseAnchor: guard.ownerLooseAnchor,
            savedFloorIdAnchor: guard.ownerFloorIdAnchor,
        });
        const rawScopeMismatch = Boolean(currentScope && guard.ownerScope && guard.ownerScope !== currentScope);
        const rawAnchorMismatch = !anchorMatched;
        // Optimistic-concurrency hosts (e.g. Luker) rotate `chat_metadata.integrity` on every save of the same chat.
        const integrityOnlyRotatedOnSameChat = Boolean(
            currentIntegrity && guard.ownerIntegrity && guard.ownerIntegrity !== currentIntegrity
            && sameOwnChatId
            && !rawScopeMismatch
            && !uncleanedMetadataBranch
            && anchorMatched
            && (Boolean(guard.ownerAnchor && currentAnchor) || chatLength <= 1 || timelineOverlap())
        );
        const explicitForeignOwner = Boolean(
            (currentChatId && guardChatId && !sameNormalizedChatId(guardChatId, currentChatId))
            || (currentIntegrity && guard.ownerIntegrity && guard.ownerIntegrity !== currentIntegrity && !integrityOnlyRotatedOnSameChat)
        );
        const hasAutoTimelineData = Boolean(
            (state.storySummaries || []).some(s => s && !s.carriedOver && !s.metadata?.carriedOver)
            || (state.stageSummaries || []).some(s => s && !s.carriedOver && !s.metadata?.carriedOver)
            || (state.epicSummaries || []).some(s => s && !s.carriedOver && !s.metadata?.carriedOver)
            || (state.facts?.cards || []).some(c => c && !c.carriedOver && c.updatedBy !== 'user')
            || hasActiveEconomyState(state.economyLedger)
        );
        const onlyHandwrittenOrEmpty = !hasAutoTimelineData && !explicitForeignOwner && !rawScopeMismatch;

        // Renaming a character card changes `avatar` (`scope`), and editing/adding punctuation to floor 1 changes `anchor` —
        // neither is a cross-save leak when `integrity`, `chatId`, floor-1 date/loose-prose anchor, or timeline overlap confirms the same save.
        const scopeMismatch = rawScopeMismatch && !sameIntegrity && !(sameOwnChatId && (!rawAnchorMismatch || timelineOverlap())) && !(Boolean(guard.ownerAnchor && currentAnchor && anchorMatched) && !explicitForeignOwner);
        const anchorMismatch = rawAnchorMismatch && !sameIntegrity && !sameOwnChatId && !timelineOverlap() && !onlyHandwrittenOrEmpty;
        const legacyMismatch = previousLength === undefined && !guard.ownerAnchor && !sameIntegrity && !sameOwnChatId && hasLegacyChronicleMismatch(state, sourceChat);
        const foreignSave = scopeMismatch || anchorMismatch || legacyMismatch;
        const guardBranch = !foreignSave && explicitForeignOwner;
        const branchedCopy = !foreignSave && (guardBranch || uncleanedMetadataBranch);
        if (foreignSave) {
            const prunedCount = purgeForeignSaveData(state);
            state.chatGuard = {
                ...(state.chatGuard || {}),
                ownerIntegrity: currentIntegrity || '',
                ownerChatId: currentChatId || '',
                ownerScope: currentScope || '',
                ownerAnchor: currentAnchor || '',
                ownerLooseAnchor: currentLooseAnchor || '',
                ownerFloorIdAnchor: currentFloor1Id || '',
                ...(isMetadataBranch ? { branchCleanedFor: currentChatId || mainChat } : {}),
                lastPrunedAt: new Date().toISOString(),
                lastPrunedCount: prunedCount,
                lastPrunedReason: '检测到当前聊天与旧存档不属于同一对话，已自动清理串入的旧记忆与剧情事实',
            };
            if (isChatReady?.() !== false) saveState();
            preRewindCheckpoints.delete(state);
            lastFullChatDigests.delete(state);
            sanitizedChatLengths.set(state, chatLength);
            return;
        }
        let floorShiftApplied = false;
        if (!branchedCopy && chatLength > 0 && Array.isArray(state.chronicle?.sources) && state.chronicle.sources.length > 0) {
            const prevSources = state.chronicle.sources;
            if (previousLength !== chatLength || mayHaveFloorShift(prevSources, sourceChat, state)) {
                const shiftMap = computeMonotonicFloorShiftMap(prevSources, sourceChat, state);
                if (shiftMap.size > 0) {
                    const excludeTags = state.scanRules?.excludeTags;
                    const fingerprintForFloor = floor => {
                        const msg = Number.isInteger(floor) && floor >= 0 && floor < sourceChat.length ? sourceChat[floor] : null;
                        if (!msg || typeof msg.mes !== 'string') return null;
                        const cleaned = cleanFloorEvidenceText(msg.mes, excludeTags);
                        const rawId = msg.swipe_id ?? msg.swipeId;
                        const swipeKey = Number.isInteger(rawId) && rawId >= 0 ? `swipe:${rawId}` : 'swipe:0';
                        return { textHash: getHash(cleaned), swipeKey };
                    };
                    const factsRes = remapFactsFloorShifts(state.facts, shiftMap, { fingerprintForFloor });
                    const stateRes = remapChronicleAndSummaryFloorShifts(state, shiftMap, sourceChat);
                    const overlayRes = remapSummaryOverlayFloorShifts(state.summaryOverlay, shiftMap);
                    const ecoRes = state.economyLedger ? remapEconomyFloorShifts(state.economyLedger, shiftMap) : { mutated: false };
                    floorShiftApplied = Boolean(factsRes.mutated || stateRes.mutated || overlayRes.mutated || ecoRes.mutated);
                } else if (sourceChat.length > prevSources.length) {
                    syncChronicleSourcesTail(state, sourceChat);
                }
            }
        }
        if (previousLength === chatLength && !branchedCopy) {
            if (isChatReady?.() !== false) {
                if (currentIntegrity && (!guard.ownerIntegrity || integrityOnlyRotatedOnSameChat)) guard.ownerIntegrity = currentIntegrity;
                if (currentChatId && !guardChatId) guard.ownerChatId = currentChatId;
                if (currentScope && (!guard.ownerScope || guard.ownerScope !== currentScope)) guard.ownerScope = currentScope;
                if (currentAnchor && (!guard.ownerAnchor || guard.ownerAnchor !== currentAnchor)) guard.ownerAnchor = currentAnchor;
                if (currentLooseAnchor) guard.ownerLooseAnchor = currentLooseAnchor;
                if (currentFloor1Id) guard.ownerFloorIdAnchor = currentFloor1Id;
                if (floorShiftApplied) saveState();
            }
            if (chatLength > 0) {
                lastFullChatDigests.set(state, {
                    length: chatLength,
                    digest: computeExactTimelineDigest(sourceChat),
                });
            }
            return;
        }
        const branchCheck = detectBranchDivergence(state, sourceChat, { isBranch: branchedCopy });
        const effectiveMaxId = branchCheck.diverged ? branchCheck.cutoffFloor : maxId;

        // If returning to the exact pre-rewind non-diverged timeline (same chat, same length & exact message digest,
        // no mid-chat floor shift, and no new facts revision written on an alternate continuation), restore checkpoint cleanly!
        let restoredPreRewindCheckpoint = false;
        let cpMap = preRewindCheckpoints.get(state) || null;
        if (floorShiftApplied || branchedCopy || branchCheck.diverged) {
            preRewindCheckpoints.delete(state);
            cpMap = null;
        } else if (cpMap && cpMap.has(chatLength)) {
            const existingCp = cpMap.get(chatLength);
            const curDigest = computeExactTimelineDigest(sourceChat);
            const curRev = state.facts?.revision ?? 0;
            if (curDigest && curDigest === existingCp.digest && curRev === existingCp.postSanitizeFactsRevision) {
                state.facts = structuredClone(existingCp.facts);
                normalizedFactsSet.add(state.facts);
                state.storySummaries = structuredClone(existingCp.storySummaries);
                state.stageSummaries = structuredClone(existingCp.stageSummaries);
                state.epicSummaries = structuredClone(existingCp.epicSummaries);
                if (Array.isArray(existingCp.coveredBlockHashes)) {
                    state.coveredBlockHashes = structuredClone(existingCp.coveredBlockHashes);
                }
                if (Array.isArray(existingCp.coveredStageHashes)) {
                    state.coveredStageHashes = structuredClone(existingCp.coveredStageHashes);
                }
                if (existingCp.summaryOverlay !== undefined) {
                    state.summaryOverlay = structuredClone(existingCp.summaryOverlay);
                }
                if (existingCp.archiveView !== undefined) {
                    state.archiveView = structuredClone(existingCp.archiveView);
                }
                if (existingCp.economyLedger !== undefined) {
                    state.economyLedger = structuredClone(existingCp.economyLedger);
                }
                if (existingCp.chatGuard && typeof existingCp.chatGuard === 'object') {
                    const liveGuard = state.chatGuard && typeof state.chatGuard === 'object' ? state.chatGuard : {};
                    const restoredGuard = structuredClone(existingCp.chatGuard);
                    if (liveGuard.ownerIntegrity) restoredGuard.ownerIntegrity = liveGuard.ownerIntegrity;
                    if (liveGuard.ownerChatId) restoredGuard.ownerChatId = liveGuard.ownerChatId;
                    if (liveGuard.ownerScope) restoredGuard.ownerScope = liveGuard.ownerScope;
                    if (liveGuard.ownerAnchor) restoredGuard.ownerAnchor = liveGuard.ownerAnchor;
                    restoredGuard.lastKnownLength = chatLength;
                    state.chatGuard = restoredGuard;
                    guard = state.chatGuard;
                }
                if (Array.isArray(existingCp.chronicleSources)) {
                    state.chronicle = state.chronicle && typeof state.chronicle === 'object' ? state.chronicle : {};
                    state.chronicle.sources = structuredClone(existingCp.chronicleSources);
                }
                restoredPreRewindCheckpoint = true;
                const restoredRev = state.facts?.revision ?? 0;
                cpMap.delete(chatLength);
                for (const [lenKey, cp] of cpMap.entries()) {
                    if (lenKey <= chatLength) {
                        cpMap.delete(lenKey);
                    } else if (cp.postSanitizeFactsRevision === curRev) {
                        cp.postSanitizeFactsRevision = restoredRev;
                    }
                }
                if (!cpMap.size) { preRewindCheckpoints.delete(state); cpMap = null; }
            } else {
                // Alternate continuation at same length: discard this and longer checkpoints so alternate branch cannot restore stale memory.
                for (const lenKey of [...cpMap.keys()]) {
                    if (lenKey >= chatLength) cpMap.delete(lenKey);
                }
                if (!cpMap.size) { preRewindCheckpoints.delete(state); cpMap = null; }
            }
        }

        const prevFull = lastFullChatDigests.get(state);
        const shouldSnapshotPreRewind = !floorShiftApplied && !branchedCopy && !branchCheck.diverged
            && Number.isInteger(previousLength) && chatLength > 0 && chatLength < previousLength
            && prevFull && prevFull.length === previousLength;
        const preSanitizeFactsRevision = state.facts?.revision ?? 0;
        const pendingPreRewindBase = shouldSnapshotPreRewind
            ? {
                length: previousLength,
                digest: prevFull.digest,
                facts: structuredClone(state.facts),
                storySummaries: structuredClone(state.storySummaries),
                stageSummaries: structuredClone(state.stageSummaries),
                epicSummaries: structuredClone(state.epicSummaries),
                coveredBlockHashes: structuredClone(state.coveredBlockHashes || []),
                coveredStageHashes: structuredClone(state.coveredStageHashes || []),
                ...(state.summaryOverlay ? { summaryOverlay: structuredClone(state.summaryOverlay) } : {}),
                ...(state.archiveView ? { archiveView: structuredClone(state.archiveView) } : {}),
                ...(state.economyLedger ? { economyLedger: structuredClone(state.economyLedger) } : {}),
                ...(state.chatGuard ? { chatGuard: structuredClone(state.chatGuard) } : {}),
                ...(Array.isArray(state.chronicle?.sources) ? { chronicleSources: structuredClone(state.chronicle.sources) } : {}),
            }
            : null;

        // Record `sanitizedChatLengths` BEFORE `sanitizeCurrentChatState` / `getInjectionMemoryParts`
        // because `getInjectionMemoryParts` -> `sendTrim.skippedIds()` re-enters `ensureState()`!
        sanitizedChatLengths.set(state, chatLength);
        const liveEcoChatId = currentChatId || currentIntegrity;
        const liveEcoScope = liveEcoChatId ? `${currentScope || 'character:unknown'}|chat:${liveEcoChatId}` : '';
        const economyNeedsBranchRebase = Boolean(
            hasActiveEconomyState(state.economyLedger)
            && (
                branchedCopy
                || (liveEcoScope && state.economyLedger.chatScope && state.economyLedger.chatScope !== liveEcoScope)
            ),
        );
        let sanitized = false;
        if (shouldSanitizeChatState(previousLength, chatLength) || branchCheck.diverged || economyNeedsBranchRebase || (chatLength > 0 && hasOutOfRangeData(state, effectiveMaxId))) {
            sanitized = sanitizeCurrentChatState(state, {
                branchedCopy: branchedCopy || branchCheck.diverged || economyNeedsBranchRebase,
                cutoffFloor: effectiveMaxId,
                divergedSummaryHashes: branchCheck.divergedSummaryHashes,
            });
            const postRev = state.facts?.revision ?? 0;
            if (cpMap && !branchedCopy && !branchCheck.diverged && Number.isInteger(previousLength) && chatLength < previousLength) {
                for (const cp of cpMap.values()) {
                    if (cp.postSanitizeFactsRevision === preSanitizeFactsRevision) {
                        cp.postSanitizeFactsRevision = postRev;
                    }
                }
            }
            if (pendingPreRewindBase) {
                if (!cpMap) {
                    cpMap = new Map();
                    preRewindCheckpoints.set(state, cpMap);
                }
                cpMap.set(pendingPreRewindBase.length, {
                    ...pendingPreRewindBase,
                    postSanitizeFactsRevision: postRev,
                });
                if (cpMap.size > 6) {
                    const keys = [...cpMap.keys()].sort((a, b) => a - b);
                    while (cpMap.size > 6 && keys.length) cpMap.delete(keys.shift());
                }
            }
        } else if (restoredPreRewindCheckpoint) {
            const parts = getInjectionMemoryParts(state);
            state.generatedMemory = parts.memory;
            state.injection.content = renderInjectionContent(state);
            sanitized = true;
            if (isChatReady?.() !== false) saveState();
        }
        if (!branchedCopy && !branchCheck.diverged && chatLength > 0) {
            lastFullChatDigests.set(state, {
                length: chatLength,
                digest: computeExactTimelineDigest(sourceChat),
            });
        }
        if (floorShiftApplied && !sanitized && isChatReady?.() !== false) {
            saveState();
        }
        if (isChatReady?.() !== false) {
            if (currentIntegrity) guard.ownerIntegrity = currentIntegrity;
            if (currentChatId) guard.ownerChatId = currentChatId;
            if (currentScope) guard.ownerScope = currentScope;
            if (currentAnchor) guard.ownerAnchor = currentAnchor;
            if (currentLooseAnchor) guard.ownerLooseAnchor = currentLooseAnchor;
            if (currentFloor1Id) guard.ownerFloorIdAnchor = currentFloor1Id;
            if (isMetadataBranch && chatLength > 0) guard.branchCleanedFor = currentChatId || mainChat;
        }
    }
    
    function ensureState() {
        const { isNewChatState, state } = resolveChatStateSlot({
            isChatReady,
            getChatMetadata,
            chatMetadata,
            storageKey,
            createState: cloneDefaultState,
        });
        installCompactStateSerializer?.(state);
        state.persistenceRevision = Math.max(0, Number(state.persistenceRevision || 0));
        if (isNewChatState) {
            applyGlobalActiveConfigToState(state);
            // A new chat never gets used to every chapter going out. A chat from before keeps that until the user opts in.
            state.injection.stageOnDemand = true;
            state.sendTrim = { ...state.sendTrim, skipCovered: true, stripBlocks: true };
        } else if (state.configInitialized === undefined) {
            state.configInitialized = true;
        }
        fillMissingDefaults(state, defaultState);
        fillMissingDefaults(state.injection, defaultState.injection);
        migrateBuiltInInjectionDefaults(state.injection, legacyInjectionTemplate, defaultInjectionTemplate);
        if (!state.generationPrompts) {
            state.generationPrompts = structuredClone(defaultState.generationPrompts);
        }
        fillMissingDefaults(state.generationPrompts, defaultState.generationPrompts);
        migrateGenerationPrompts(state.generationPrompts, {
            story: defaultStoryGenerationPrompt,
            genericStory: defaultGenericStoryGenerationPrompt,
            missing: defaultMissingSummaryPrompt,
            stage: defaultStageGenerationPrompt,
            genericStage: defaultGenericStageGenerationPrompt,
            epic: defaultEpicGenerationPrompt,
            genericEpic: defaultGenericEpicGenerationPrompt,
        }, {
            migrateBuiltInStructuredPrompt,
            migrateStagePromptTimeSpan,
            migrateEpicPromptTimeSpan,
        });
        for (const key of ['scanRules', 'classificationRules', 'previewLayouts']) {
            if (!state[key]) {
                state[key] = structuredClone(defaultState[key]);
            }
            fillMissingDefaults(state[key], defaultState[key]);
        }
        migrateLegacyRuleDefaults(state, { classification: defaultState.classificationRules, layouts: defaultState.previewLayouts });
    
        normalizeArrayFields(state, ['blocks', 'storySummaries', 'stageSummaries', 'epicSummaries']);
        state.storySummaries.forEach(summary => { summary.level = getSummaryLevel({ ...summary, type: blockTypes.STORY }); });
        state.stageSummaries.forEach(summary => { summary.level = getSummaryLevel({ ...summary, type: blockTypes.STAGE }); });
        state.epicSummaries.forEach(summary => { summary.level = getSummaryLevel({ ...summary, type: blockTypes.EPIC }); });
        sortSummariesBySource(state.storySummaries);
        sortSummariesBySource(state.stageSummaries);
        sortSummariesBySource(state.epicSummaries);
        normalizeArrayFields(state, ['drafts', 'history', 'taskQueue', 'autoSummaryTransactions', 'memoryRecords']);
        state.scanPreview = (Array.isArray(state.scanPreview) ? state.scanPreview : []).slice(-maxStoredScanPreviewItems);
        const rawGeneratedMemory = String(state.generatedMemory || state.injection?.content || '');
        state.generatedMemory = normalizeInjectionMemoryBody(rawGeneratedMemory, state.injection?.template, defaultInjectionTemplate);
        if (rawGeneratedMemory.trim() && rawGeneratedMemory.trim() !== state.generatedMemory) {
            state.injection.content = renderInjectionContent(state);
            if (!isDetachedChatState(state) && isChatReady?.() !== false) saveState();
        }
        normalizeArrayFields(state, ['coveredBlockHashes', 'coveredStageHashes', 'hiddenMessageIds', 'customHiddenMessageIds']);
        ensureObjectField(state, 'autoHideRecent', defaultState.autoHideRecent);
        fillMissingDefaults(state.autoHideRecent, defaultState.autoHideRecent);
        state.autoHideRecent.preserveRecent = Math.max(2, Number(state.autoHideRecent.preserveRecent ?? defaultState.autoHideRecent.preserveRecent));
        state.autoHideRecent.managedMessageIds = getFiniteMessageIds(state.autoHideRecent.managedMessageIds || []);
        normalizeWorkflowState(state);
        ensureObjectField(state, 'automation', defaultAutomation);
        fillMissingDefaults(state.automation, defaultAutomation);
        ensureObjectField(state.automation, 'customApi', defaultAutomation.customApi);
        fillMissingDefaults(state.automation.customApi, defaultAutomation.customApi);
        ensureObjectField(state, 'generationTargets', defaultGenerationTargets);
        for (const [kind, defaults] of Object.entries(defaultGenerationTargets)) {
            ensureObjectField(state.generationTargets, kind, defaults);
            fillMissingDefaults(state.generationTargets[kind], defaults);
        }
        if (!isAlreadyNormalizedFacts(state.facts)) {
            state.facts = normalizeFacts(state.facts);
            normalizedFactsSet.add(state.facts);
        }
        ensureObjectField(state, 'turnSummary', defaultState.turnSummary);
        fillMissingDefaults(state.turnSummary, defaultState.turnSummary);
        migrateTurnSummaryPrompt(state.turnSummary, defaultTurnSummaryPrompt, migrateBuiltInStructuredPrompt);
        ensureObjectField(state, 'tableDatabase', defaultState.tableDatabase);
        fillMissingDefaults(state.tableDatabase, defaultState.tableDatabase);
        // Older chats keep their table rows for the 剧情事实 import; nothing reads or writes them otherwise.
        normalizeArrayFields(state.tableDatabase, ['tables', 'editDrafts', 'history']);
        ensureObjectField(state, 'inlineGeneration', defaultState.inlineGeneration);
        // v1.32.0: tables are no longer written per turn; 剧情事实 records facts per stage instead.
        state.inlineGeneration.tableEnabled = false;
        if (state.turnSummary && ['table', 'both'].includes(state.turnSummary.processingMode)) state.turnSummary.processingMode = 'summary';
        // Auto-heal legacy `'standard'` summaryLength value to `'balanced'` so Stage/Epic length targets apply.
        if (state.generationPrompts?.summaryLength === 'standard') {
            state.generationPrompts.summaryLength = 'balanced';
        }
        // Sync rerankMode with rerankEnabled so the UI toggle actually controls /v1/rerank.
        if (state.vectorMemory && typeof state.vectorMemory.rerankEnabled === 'boolean') {
            state.vectorMemory.rerankMode = state.vectorMemory.rerankEnabled ? 'api' : 'hybrid';
        }
        // but auto/saveMode stayed false/'draft' (and an invalid `mode` key was stored).
        if (state.turnSummary && state.turnSummary.enabled === true && state.turnSummary.auto !== true
            && (Object.hasOwn(state.turnSummary, 'mode') || (state.workflowMode === 'generic' && state.automation?.autoCommit === true))) {
            state.turnSummary.auto = true;
            if (state.automation?.autoCommit === true && state.turnSummary.saveMode === 'draft') {
                state.turnSummary.saveMode = 'commit';
            }
            delete state.turnSummary.mode;
        }
        fillMissingDefaults(state.inlineGeneration, defaultState.inlineGeneration);
        migrateInlineSummaryPrompt(state.inlineGeneration, defaultInlineSummaryPrompt, migrateBuiltInStructuredPrompt);
        ensureObjectField(state, 'vectorMemory', defaultVectorMemory);
        migrateLegacySmartEnhanceDefaults(state.vectorMemory);
        fillMissingDefaults(state.vectorMemory, defaultVectorMemory);
        // Migrate untouched legacy tier caps (4/2) from older defaults so UI Top-K controls recall count.
        if (state.vectorMemory.explicitTierLimits !== true
            && state.vectorMemory.maxSummaryRecall === 4
            && state.vectorMemory.fullRecallCount === 2) {
            state.vectorMemory.maxSummaryRecall = null;
            state.vectorMemory.fullRecallCount = null;
        }
        migrateVectorQueryRewritePrompt(state.vectorMemory, defaultVectorMemory.queryRewritePrompt);
        ensureObjectField(state.vectorMemory, 'customApi', defaultVectorMemory.customApi);
        fillMissingDefaults(state.vectorMemory.customApi, defaultVectorMemory.customApi);
        ensureObjectField(state.vectorMemory, 'queryCustomApi', defaultVectorMemory.queryCustomApi);
        fillMissingDefaults(state.vectorMemory.queryCustomApi, defaultVectorMemory.queryCustomApi);
        normalizeArrayFields(state.vectorMemory, ['records', 'lastHits', 'lastEmbeddingCandidates', 'lastRerankCandidates']);
        removeRpVectorCache(state.vectorMemory);
        ensureObjectField(state.vectorMemory, 'embeddingCache', {});
        if (state.economyLedger && typeof state.economyLedger === 'object') {
            state.economyLedger = normalizeEconomyLedger(state.economyLedger);
        }
        ensureObjectField(state, 'chatGuard', defaultState.chatGuard);
        sanitizeChatStateWhenStructureChanges(state);
        if (!isDetachedChatState(state) && isChatReady?.() !== false) {
            ensureChronicle(state, getContext().chat || getFallbackChat?.() || []);
        }
        return state;
    }
    
    function getCurrentChatMessageMap() {
        const context = getContext();
        const sourceChat = context.chat || getFallbackChat() || [];
        if (!Array.isArray(sourceChat) || !sourceChat.length) {
            return null;
        }
        const ids = new Set();
        sourceChat.forEach((message, messageId) => {
            if (message) {
                ids.add(Number(messageId));
            }
        });
        return {
            ids,
            sourceChat,
            maxId: sourceChat.length - 1,
        };
    }
    
    function isCurrentMessageId(messageId, messageMap) {
        const id = Number(messageId);
        if (!Number.isFinite(id)) {
            return true;
        }
        if (id >= Number.MAX_SAFE_INTEGER) {
            return true;
        }
        return messageMap.ids.has(id);
    }
    
    function hasCurrentSourceMessages(item, messageMap) {
        const ids = getFiniteMessageIds(item?.sourceMessageIds || []);
        if (ids.length) {
            return ids.every(id => isCurrentMessageId(id, messageMap));
        }
        if (item?.messageId !== undefined && item.messageId !== null) {
            return isCurrentMessageId(item.messageId, messageMap);
        }
        return true;
    }
    
    function hasExplicitCurrentSourceMessages(item, messageMap) {
        const ids = getFiniteMessageIds(item?.sourceMessageIds || []);
        return ids.length > 0 && ids.every(id => isCurrentMessageId(id, messageMap));
    }
    
    function isAllowedVectorMessage(messageId, role, state, messageMap) {
        if (!isCurrentMessageId(messageId, messageMap)) {
            return false;
        }
        if (state.vectorMemory?.includeUser === true) {
            return true;
        }
        const id = Number(messageId);
        const message = Number.isFinite(id) ? messageMap.sourceChat?.[id] : null;
        if (message?.is_user) {
            return false;
        }
        return String(role || '').toLowerCase() !== 'user';
    }
    
    function filterByHashList(values = [], validHashes = new Set()) {
        return unique((Array.isArray(values) ? values : []).filter(hash => validHashes.has(hash)));
    }
    
    function sanitizeCurrentChatState(state, { branchedCopy = false, cutoffFloor = null, divergedSummaryHashes = null } = {}) {
        const messageMap = getCurrentChatMessageMap();
        if (!messageMap) {
            return false;
        }
        const maxId = Number.isInteger(cutoffFloor) ? Math.min(messageMap.maxId, cutoffFloor) : messageMap.maxId;
        const divergedSet = divergedSummaryHashes instanceof Set ? divergedSummaryHashes : new Set(divergedSummaryHashes || []);
        const isWithinCutoff = messageId => {
            const id = Number(messageId);
            if (!Number.isFinite(id) || id >= Number.MAX_SAFE_INTEGER) return true;
            return id <= maxId && messageMap.ids.has(id);
        };
        const isCurrentItem = item => {
            if (!item) return false;
            if (item.hash && divergedSet.has(item.hash)) return false;
            const ids = getFiniteMessageIds(item.sourceMessageIds || []);
            if (ids.length && !ids.every(isWithinCutoff)) return false;
            if (item.messageId !== undefined && item.messageId !== null && !isWithinCutoff(item.messageId)) return false;
            if (branchedCopy) {
                const provFloors = collectSummaryFloors(item, state);
                if (provFloors.length && !provFloors.every(isWithinCutoff)) return false;
            }
            return true;
        };
        const hasExplicitWithinCutoff = item => {
            const ids = getFiniteMessageIds(item?.sourceMessageIds || []);
            return ids.length > 0 && ids.every(isWithinCutoff);
        };
        const provenanceChildIdsOf = item => (Array.isArray(item?.provenance?.inputs) ? item.provenance.inputs : [])
            .filter(input => input?.kind === 'summary' && input.id)
            .map(input => input.id);
    
        let prunedCount = 0;
        const countPruned = (before, after) => {
            prunedCount += Math.max(0, before - after);
        };
        const filterArray = (items, predicate) => {
            const source = Array.isArray(items) ? items : [];
            const filtered = source.filter(predicate);
            countPruned(source.length, filtered.length);
            return filtered;
        };
        const isCarried = item => !!(item?.carriedOver || item?.metadata?.carriedOver || item?.externalImport || item?.metadata?.externalImport);
    
        const isStrictlyFutureSummary = item => {
            const floors = collectSummaryFloors(item, state);
            return floors.length > 0 && floors.every(f => f > maxId);
        };
        const preserveProvenance = item => !branchedCopy && !isStrictlyFutureSummary(item) && (item.provenance || state.chronicle?.links?.[item.hash]);
    
        state.blocks = filterArray(state.blocks, block => isCurrentItem(block));
        state.scanPreview = filterArray(state.scanPreview, item => isCurrentItem(item));
        state.storySummaries = filterArray(state.storySummaries, summary =>
            isCarried(summary) || preserveProvenance(summary) || isCurrentItem(summary)
        );
        const validStoryHashes = new Set([
            ...state.blocks.map(block => block.hash).filter(Boolean),
            ...state.storySummaries.map(summary => summary.hash).filter(Boolean),
        ]);
        const validStoryIds = new Set([
            ...state.blocks.map(block => block.id).filter(Boolean),
            ...state.storySummaries.map(summary => summary.id).filter(Boolean),
        ]);
    
        state.stageSummaries = filterArray(state.stageSummaries, summary => {
            if (isCarried(summary)) return true;
            if (preserveProvenance(summary)) return true;
            if (!isCurrentItem(summary)) {
                return false;
            }
            if (branchedCopy) {
                const childIds = provenanceChildIdsOf(summary);
                if (childIds.length && !childIds.every(id => validStoryIds.has(id))) return false;
            }
            if (hasExplicitWithinCutoff(summary)) {
                const sourceHashes = Array.isArray(summary.sourceHashes) ? summary.sourceHashes.filter(Boolean) : [];
                if (branchedCopy && sourceHashes.length && sourceHashes.some(hash => divergedSet.has(hash))) return false;
                return true;
            }
            const sourceHashes = Array.isArray(summary.sourceHashes) ? summary.sourceHashes.filter(Boolean) : [];
            return !sourceHashes.length || sourceHashes.every(hash => validStoryHashes.has(hash));
        });
        const validStageHashes = new Set(state.stageSummaries.map(summary => summary.hash).filter(Boolean));
        const validStageIds = new Set(state.stageSummaries.map(summary => summary.id).filter(Boolean));
    
        state.epicSummaries = filterArray(state.epicSummaries, summary => {
            if (isCarried(summary)) return true;
            if (preserveProvenance(summary)) return true;
            if (!isCurrentItem(summary)) {
                return false;
            }
            if (branchedCopy) {
                const childIds = provenanceChildIdsOf(summary);
                if (childIds.length && !childIds.every(id => validStageIds.has(id) || validStoryIds.has(id))) return false;
            }
            if (hasExplicitWithinCutoff(summary)) {
                const sourceStageHashes = Array.isArray(summary.sourceStageHashes) ? summary.sourceStageHashes.filter(Boolean) : [];
                if (branchedCopy && sourceStageHashes.length && sourceStageHashes.some(hash => !validStageHashes.has(hash))) return false;
                return true;
            }
            const sourceStageHashes = Array.isArray(summary.sourceStageHashes) ? summary.sourceStageHashes.filter(Boolean) : [];
            const sourceHashes = Array.isArray(summary.sourceHashes) ? summary.sourceHashes.filter(Boolean) : [];
            const stageOk = !sourceStageHashes.length || sourceStageHashes.every(hash => validStageHashes.has(hash));
            const storyOk = !sourceHashes.length || sourceHashes.every(hash => validStoryHashes.has(hash) || validStageHashes.has(hash));
            return stageOk && storyOk;
        });
        const validEpicHashes = new Set(state.epicSummaries.map(summary => summary.hash).filter(Boolean));
    
        const previousCoveredBlockCount = state.coveredBlockHashes.length;
        state.coveredBlockHashes = filterByHashList(state.coveredBlockHashes, validStoryHashes);
        countPruned(previousCoveredBlockCount, state.coveredBlockHashes.length);
        const previousCoveredStageCount = state.coveredStageHashes.length;
        state.coveredStageHashes = [...getActiveCoveredStageHashes(state)];
        countPruned(previousCoveredStageCount, state.coveredStageHashes.length);
    
        for (const key of ['hiddenMessageIds', 'customHiddenMessageIds']) {
            const previous = Array.isArray(state[key]) ? state[key] : [];
            state[key] = unique(previous.filter(id => isWithinCutoff(id)));
            countPruned(previous.length, state[key].length);
        }
        if (state.autoHideRecent && typeof state.autoHideRecent === 'object') {
            const previous = Array.isArray(state.autoHideRecent.managedMessageIds) ? state.autoHideRecent.managedMessageIds : [];
            state.autoHideRecent.managedMessageIds = unique(previous.filter(id => isWithinCutoff(id)));
            countPruned(previous.length, state.autoHideRecent.managedMessageIds.length);
        }
        if (Array.isArray(state.autoSummaryTransactions)) {
            const previous = state.autoSummaryTransactions;
            state.autoSummaryTransactions = previous
                .map(transaction => ({
                    ...transaction,
                    sourceMessageIds: unique(getFiniteMessageIds(transaction.sourceMessageIds || []).filter(id => isWithinCutoff(id))),
                    hiddenMessageIds: unique(getFiniteMessageIds(transaction.hiddenMessageIds || []).filter(id => isWithinCutoff(id))),
                }))
                .filter(transaction => transaction.summaryHash && transaction.status !== 'rolled_back' && (!branchedCopy || validStoryHashes.has(transaction.summaryHash)));
            countPruned(previous.length, state.autoSummaryTransactions.length);
        }
        if (state.turnSummary && Number.isInteger(state.turnSummary.lastProcessedMessageId) && state.turnSummary.lastProcessedMessageId > maxId) {
            state.turnSummary.lastProcessedMessageId = maxId >= 0 ? maxId : null;
            state.turnSummary.lastProcessedSignature = '';
            prunedCount += 1;
        }
        if (state.inlineGeneration && Number.isInteger(state.inlineGeneration.lastProcessedMessageId) && state.inlineGeneration.lastProcessedMessageId > maxId) {
            state.inlineGeneration.lastProcessedMessageId = maxId >= 0 ? maxId : null;
            prunedCount += 1;
        }
    
        if (state.vectorMemory && typeof state.vectorMemory === 'object') {
            const previousRecordCount = Array.isArray(state.vectorMemory.records) ? state.vectorMemory.records.length : 0;
            state.vectorMemory.records = filterArray(state.vectorMemory.records, record => isWithinCutoff(record?.messageId) && isAllowedVectorMessage(record?.messageId, record?.role, state, messageMap));
            state.vectorMemory.lastHits = filterArray(state.vectorMemory.lastHits, hit => isWithinCutoff(hit?.messageId) && isAllowedVectorMessage(hit?.messageId, hit?.role, state, messageMap));
            if (previousRecordCount !== state.vectorMemory.records.length) {
                state.vectorMemory.dirty = true;
                state.vectorMemory.dirtyReason = '当前聊天分支已清理越界索引';
                state.vectorMemory.lastIndexedSignature = '';
            }
        }
    
        const validMemoryHashes = new Set([...validStoryHashes, ...validStageHashes, ...validEpicHashes]);
        state.memoryRecords = filterArray(state.memoryRecords, record => !record?.hash || validMemoryHashes.has(record.hash));
        if (state.summaryOverlay && typeof state.summaryOverlay === 'object') {
            prunedCount += pruneSummaryOverlayForScope(state, {
                maxFloor: maxId,
                validSummaryHashes: validMemoryHashes,
                divergedSummaryHashes: divergedSet,
                keepIndependent: true,
            }).prunedCount;
        }
        if (state.archiveView && typeof state.archiveView === 'object') {
            for (const bucketKey of ['bookmarks', 'motifOverrides']) {
                const bucket = state.archiveView[bucketKey];
                if (!bucket || typeof bucket !== 'object') continue;
                for (const [k, entry] of Object.entries(bucket)) {
                    if (!entry || typeof entry !== 'object') {
                        delete bucket[k];
                        prunedCount += 1;
                        continue;
                    }
                    const floors = Array.isArray(entry.sourceFloors) ? entry.sourceFloors.map(Number).filter(Number.isInteger) : [];
                    const hasOutFloor = floors.some(fl => !isWithinCutoff(fl));
                    const hashInvalid = Boolean(
                        entry.summaryHash
                        && !entry.carriedOver
                        && !entry.externalImport
                        && (divergedSet.has(entry.summaryHash) || !validMemoryHashes.has(entry.summaryHash))
                    );
                    if (hasOutFloor || hashInvalid) {
                        delete bucket[k];
                        prunedCount += 1;
                    }
                }
            }
        }
        if (branchedCopy && state.chronicle && typeof state.chronicle === 'object') {
            if (state.chronicle.links && typeof state.chronicle.links === 'object') {
                for (const hash of Object.keys(state.chronicle.links)) {
                    if (!validMemoryHashes.has(hash)) { delete state.chronicle.links[hash]; prunedCount += 1; }
                }
            }
            if (Array.isArray(state.chronicle.sources) && state.chronicle.sources.length > Math.max(0, maxId + 1)) {
                state.chronicle.sources = state.chronicle.sources.slice(0, Math.max(0, maxId + 1));
                prunedCount += 1;
            }
        }

        // Rewind & prune out-of-range 剧情事实 cards, history & reflection (e.g. SillyTavern branch/checkpoint copies).
        if (state.facts && typeof state.facts === 'object' && Array.isArray(state.facts.cards)) {
            const facts = state.facts;
            const prevCardCount = facts.cards.length;
            const hadFutureIntegration = Number.isInteger(facts.lastIntegratedFloor) && facts.lastIntegratedFloor > maxId;

            // 1. Rewind facts.history entries that occurred after `maxId` or consumed pruned/diverged summaries,
            // restoring pre-branch cards (and reflection) cleanly back to their exact branch-point values.
            let rewoundHistory = 0;
            const rewoundEntryIds = new Set();
            const historyList = Array.isArray(facts.history) ? [...facts.history].reverse() : [];
            for (const entry of historyList) {
                if (!entry || entry.undone || entry.trigger === 'user') continue;
                const beyondFloor = (Number.isInteger(entry.floorTo) && entry.floorTo > maxId)
                    || (Number.isInteger(entry.floorFrom) && entry.floorFrom > maxId);
                const badSource = (entry.sources || []).some(s =>
                    (Number.isInteger(s?.floorEnd) && s.floorEnd > maxId)
                    || (s?.hash && divergedSet.has(s.hash))
                    || (branchedCopy && s?.hash && !validStoryHashes.has(s.hash))
                );
                const badStage = (entry.stageHash && !validStageHashes.has(entry.stageHash))
                    || (Array.isArray(entry.deepStages) && entry.deepStages.some(h => !validStageHashes.has(h)));
                if (beyondFloor || badSource || badStage) {
                    if (undoFactsUpdate(facts, entry.id)) {
                        rewoundHistory += 1;
                        rewoundEntryIds.add(entry.id);
                        prunedCount += 1;
                    }
                }
            }
            if (branchedCopy && rewoundEntryIds.size && Array.isArray(facts.history)) {
                facts.history = facts.history.filter(entry => !rewoundEntryIds.has(entry?.id));
            }

            // 2. Fallback card-level sweep for legacy cards, mixed-floor cards, or entries beyond the 60-entry history cap:
            // Apply `buildSourceValidityScope` BEFORE pruning `card.floors` so mixed-source future secrets
            // (missing `asOf`, batch-start `asOf`, custom/top-level fields, aliases, triggers, relations, status)
            // are NEVER laundered into historical floors on a branch copy!
            const branchValidityScope = buildSourceValidityScope({
                state: {
                    ...state,
                    chatGuard: {
                        ...(state.chatGuard || {}),
                        highWaterLength: Math.max(
                            Number(state.chatGuard?.highWaterLength || 0),
                            Number(facts.lastIntegratedFloor ?? -1) + 1,
                            maxId + 2,
                        ),
                    },
                },
                chat: messageMap.sourceChat.slice(0, Math.max(0, maxId + 1)),
                maxFloor: maxId,
            });
            const preScopedFacts = branchValidityScope.buildScopedFactsState(facts);
            if (preScopedFacts !== facts) {
                facts.cards = preScopedFacts.cards.map(c => structuredClone(c));
                facts.reflection = preScopedFacts.reflection ? structuredClone(preScopedFacts.reflection) : facts.reflection;
                facts.conflicts = Array.isArray(preScopedFacts.conflicts) ? structuredClone(preScopedFacts.conflicts) : facts.conflicts;
                prunedCount += 1;
            }

            const keptContextText = branchedCopy
                ? [
                    ...messageMap.sourceChat.slice(0, Math.max(0, maxId + 1)).map(m => String(m?.mes || '')),
                    ...(state.storySummaries || []).map(s => String(s?.content || '')),
                    ...(state.stageSummaries || []).map(s => String(s?.content || '')),
                    ...(state.epicSummaries || []).map(s => String(s?.content || '')),
                ].join('\n')
                : '';
            const hasAnyValidAutoSummary = (state.blocks || []).length > 0
                || (state.storySummaries || []).some(s => !isCarried(s))
                || (state.stageSummaries || []).some(s => !isCarried(s))
                || (state.epicSummaries || []).some(s => !isCarried(s));

            const keptCards = [];
            for (const card of facts.cards) {
                if (!card) continue;
                const origFloors = Array.isArray(card.floors) ? card.floors.filter(Number.isInteger) : [];
                const origAsOf = Object.values(card.asOf || {}).filter(Number.isInteger);
                const origTimelineFloors = (card.timeline || []).map(item => item?.floor).filter(Number.isInteger);
                const origCausalFloors = cardCausalFloors(card);
                const allOriginFloors = [...origFloors, ...origAsOf, ...origTimelineFloors, ...origCausalFloors];
                const isUserOwned = card.updatedBy === 'user' || card.kind === 'note' || card.carriedOver === true;
                // Drop auto-extracted cards whose entire history only occurred in floors beyond this chat/branch.
                if (!isUserOwned && allOriginFloors.length > 0 && allOriginFloors.every(f => f > maxId)) {
                    prunedCount += 1;
                    continue;
                }
                // Drop auto-extracted cards tied to a pruned stage summary when they have no surviving pre-branch floors.
                if (!isUserOwned && card.sourceStage && !validStageHashes.has(card.sourceStage) && !allOriginFloors.some(f => f <= maxId)) {
                    prunedCount += 1;
                    continue;
                }
                // On a pruned branch, drop floorless auto-extracted cards (e.g. rule/place/relationship) that never appear in 0..maxId.
                if (!isUserOwned && branchedCopy && allOriginFloors.length === 0 && (hadFutureIntegration || prunedCount > 0)) {
                    const mentioned = keptContextText ? cardMentions(card, keptContextText) > 0 : false;
                    if (!mentioned || (!hasAnyValidAutoSummary && !state.carriedOver && maxId <= 0)) {
                        prunedCount += 1;
                        continue;
                    }
                }
                if (origFloors.some(f => f > maxId)) {
                    card.floors = origFloors.filter(f => f <= maxId);
                    prunedCount += 1;
                }
                if (Array.isArray(card.causalFloors) && card.causalFloors.some(f => f > maxId)) {
                    card.causalFloors = card.causalFloors.filter(f => f <= maxId);
                    if (!card.causalFloors.length) delete card.causalFloors;
                    prunedCount += 1;
                }
                const origTimeline = Array.isArray(card.timeline) ? card.timeline : [];
                const removedFutureTimeline = origTimeline
                    .filter(t => Number.isInteger(t?.floor) && t.floor > maxId)
                    .sort((a, b) => (a.floor || 0) - (b.floor || 0));
                const keptTimeline = origTimeline.filter(t => !Number.isInteger(t?.floor) || t.floor <= maxId);
                const fieldCitesFutureFloor = val => {
                    const s = String(val || '');
                    for (const m of s.matchAll(/第\s*(\d{1,6})\s*楼/g)) {
                        const n = Number(m[1]);
                        if (Number.isInteger(n) && n > maxId) return true;
                    }
                    return false;
                };
                // Rewind out-of-range card fields BEFORE pruning `asOf`/`timeline` so future values are NEVER
                // permanently baked into a rewound/branched chat!
                if (card.fields && typeof card.fields === 'object') {
                    const userLockedKeys = new Set(Array.isArray(card.userFields) ? card.userFields : []);
                    const allKeys = new Set([
                        ...Object.keys(card.fields),
                        ...Object.keys(card.asOf || {}),
                        ...removedFutureTimeline.map(t => t?.field).filter(Boolean),
                    ]);
                    for (const k of allKeys) {
                        if (userLockedKeys.has(k)) continue;
                        const asOfFl = Number.isInteger(card.asOf?.[k]) ? card.asOf[k] : null;
                        const evFl = Number.isInteger(card.fieldEvidence?.[k]?.floor) ? card.fieldEvidence[k].floor : null;
                        const futureTlForK = removedFutureTimeline.filter(t => t?.field === k);
                        const isOut = Boolean(
                            (asOfFl !== null && asOfFl > maxId)
                            || (evFl !== null && evFl > maxId)
                            || futureTlForK.length > 0
                            || fieldCitesFutureFloor(card.fields[k]),
                        );
                        if (!isOut) continue;
                        const prevValid = [...keptTimeline].reverse().find(t => t?.field === k && t.to && !t.toEvidence?.stale);
                        const earliestFutureFrom = futureTlForK.find(t => {
                            const fr = String(t?.from || '').trim();
                            return fr && !/^(?:无|暂无|未知|空|-)$/.test(fr) && !fieldCitesFutureFloor(fr);
                        });
                        if (prevValid?.to) {
                            card.fields[k] = prevValid.to;
                            if (card.asOf && Number.isInteger(prevValid.floor)) card.asOf[k] = prevValid.floor;
                            else if (card.asOf) delete card.asOf[k];
                        } else if (earliestFutureFrom?.from && (card.floors || []).length > 0) {
                            card.fields[k] = earliestFutureFrom.from;
                            if (card.asOf) delete card.asOf[k];
                        } else if (card.fields[k]) {
                            card.fields[k] = '';
                            if (card.asOf) delete card.asOf[k];
                        }
                        if (card.fieldEvidence?.[k] && (evFl === null || evFl > maxId)) {
                            delete card.fieldEvidence[k];
                        }
                        prunedCount += 1;
                    }
                }
                if (card.asOf && typeof card.asOf === 'object') {
                    for (const [k, f] of Object.entries(card.asOf)) {
                        if (Number.isInteger(f) && f > maxId) { delete card.asOf[k]; prunedCount += 1; }
                    }
                }
                if (removedFutureTimeline.length) {
                    card.timeline = keptTimeline;
                    prunedCount += 1;
                }
                for (const msKey of ['milestones', 'milestoneArchive']) {
                    if (Array.isArray(card[msKey]) && card[msKey].some(ms => Number.isInteger(ms?.floor) && ms.floor > maxId)) {
                        card[msKey] = card[msKey].filter(ms => !Number.isInteger(ms?.floor) || ms.floor <= maxId);
                        prunedCount += 1;
                    }
                }
                keptCards.push(card);
            }
            facts.cards = keptCards;
            if (Number.isInteger(facts.lastIntegratedFloor) && facts.lastIntegratedFloor > maxId) {
                facts.lastIntegratedFloor = maxId;
                prunedCount += 1;
            }
            if (facts.integrated && typeof facts.integrated === 'object') {
                for (const hash of Object.keys(facts.integrated)) {
                    if (!validStoryHashes.has(hash)) { delete facts.integrated[hash]; prunedCount += 1; }
                }
            }
            if (Array.isArray(facts.doneStages)) {
                const prev = facts.doneStages.length;
                facts.doneStages = facts.doneStages.filter(h => validStageHashes.has(h));
                countPruned(prev, facts.doneStages.length);
            }
            if (Array.isArray(facts.deepDoneStages)) {
                const prev = facts.deepDoneStages.length;
                facts.deepDoneStages = facts.deepDoneStages.filter(h => validStageHashes.has(h));
                countPruned(prev, facts.deepDoneStages.length);
            }
            if (Array.isArray(facts.conflicts)) {
                const keptIds = new Set(keptCards.map(c => c.id));
                const prev = facts.conflicts.length;
                facts.conflicts = facts.conflicts.filter(c => !c.cardId || keptIds.has(c.cardId));
                countPruned(prev, facts.conflicts.length);
            }
            // Clear stale future-floor reflection when branching/truncating past lastIntegratedFloor (unless rewound cleanly or intentionally carried over).
            const allAutoPruned = prevCardCount > 0 && keptCards.filter(c => c.updatedBy !== 'user' && c.kind !== 'note' && c.carriedOver !== true).length === 0;
            if ((allAutoPruned || (hadFutureIntegration && rewoundHistory === 0 && !state.carriedOver && (branchedCopy || prevCardCount > keptCards.length))) && facts.reflection) {
                const r = facts.reflection;
                if (r.mainline || r.threads || r.arcs || r.tensions) {
                    facts.reflection = { mainline: '', threads: '', arcs: '', tensions: '', updatedAt: null };
                    prunedCount += 1;
                }
            }
        }
    
        if (state.economyLedger && typeof state.economyLedger === 'object') {
            const ctxNow = getContext?.() || {};
            const liveChatIdNow = normalizeChatId(resolveChatId(ctxNow)) || String(ctxNow?.chatMetadata?.integrity || '').trim();
            const liveScopeNow = resolveChatScope(ctxNow) || 'character:unknown';
            const nextEcoScope = liveChatIdNow ? `${liveScopeNow}|chat:${liveChatIdNow}` : '';
            const rebased = rebaseEconomyLedgerForBranch(state.economyLedger, {
                maxFloor: maxId,
                liveChat: messageMap.sourceChat,
                chronicleSources: state.chronicle?.sources || null,
                newChatScope: branchedCopy ? nextEcoScope : '',
                branchName: branchedCopy ? (liveChatIdNow || 'branch') : '',
                branchedCopy,
            });
            if (rebased.prunedCount > 0 || rebased.scopeRebound || (branchedCopy && nextEcoScope && rebased.ledger?.chatScope !== state.economyLedger.chatScope)) {
                state.economyLedger = rebased.ledger;
                prunedCount += Math.max(1, rebased.prunedCount);
            }
        }

        if (prunedCount > 0) {
            state.chatGuard = {
                ...(state.chatGuard || {}),
                lastPrunedAt: new Date().toISOString(),
                lastPrunedCount: prunedCount,
                lastPrunedReason: branchedCopy
                    ? '检测到分支分叉点，已自动回滚并清理来自原存档后续楼层的记忆与剧情事实'
                    : '当前聊天缺少部分来源楼层，已清理继承的旧记忆与越界事实',
            };
            const parts = getInjectionMemoryParts(state);
            state.generatedMemory = parts.memory;
            state.injection.content = renderInjectionContent(state);
            saveState();
        }
        return prunedCount > 0;
    }

    return {
        ensureState,
        maxStoredScanPreviewItems,
        sanitizeCurrentChatState,
    };
}

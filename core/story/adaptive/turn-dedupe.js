/**
 * Phase 3C-2.4: Session / Branch / Swipe / Perspective-Scoped Multi-Turn Recall Deduplication.
 *
 * Softly down-weights memories already presented verbatim in recent turns so consecutive RP turns
 * do not mechanically repeat identical history blocks, while NEVER deleting records and immediately
 * re-enabling full recall on any of the 6 explicit bypass conditions:
 *   1. Explicit user follow-up / deeper probe
 *   2. Verbatim quote / original dialogue request
 *   3. Source floor / entity state changed since last injection
 *   4. Previously injected memory scrolled out of active context window
 *   5. Active character perspective changed
 *   6. Current question asks for a genuinely different detail (`>= 2` new specific terms)
 *
 * Strictly scoped by `(state, chatIdentity, perspectiveKey)` and auto-reset on branch rewind / swipe.
 * Pure module: no DOM, no host, no persistence, 0 LLM requests.
 */
import { normalizeLexicalText, tokenizeBm25Text } from '../vector/bm25-index.js';

const MAX_TRACKED_KEYS = 80;
const QUOTE_SPAN_RE = /[「『“"]([^「」『』“”"\n]{4,120})[」』”"]/g;

function estimateRoughTokens(text = '') {
    const s = String(text || '');
    if (!s) return 0;
    let cjk = 0;
    for (let i = 0; i < s.length; i += 1) {
        if (s.charCodeAt(i) > 0x2e80) cjk += 1;
    }
    return Math.ceil(cjk * 0.72 + (s.length - cjk) * 0.28);
}

/**
 * Computes which messages and payloads are ACTUALLY visible to the model on THIS turn
 * from the live outgoing `coreChat` array and `contextSize` token budget.
 * Never assumes prior turns' transient `extensionPrompts` are still visible!
 */
export function buildCurrentVisibleContext(coreChat, {
    contextSize = 0,
    excludeMessageId = null,
    directVisibleText = '',
    maxMessages = Infinity,
} = {}) {
    if (!Array.isArray(coreChat)) {
        return { known: false, visibleFloorIndices: new Set(), visibleHashes: new Set(), priorVisibleText: '', directVisibleNorm: '' };
    }
    const maxTokens = Number(contextSize) > 0 ? Math.max(256, Math.floor(Number(contextSize) * 0.78)) : Infinity;
    const msgCap = Number.isFinite(Number(maxMessages)) && Number(maxMessages) > 0 ? Math.floor(Number(maxMessages)) : Infinity;
    // Exclude the newest trailing user prompt from "model already saw the answer" text!
    let lastIdx = coreChat.length - 1;
    if (lastIdx >= 0 && coreChat[lastIdx]?.is_user) lastIdx -= 1;

    let usedTokens = 0;
    const visibleFloorIndices = new Set();
    const visibleHashes = new Set();
    const priorChunks = [];

    for (let i = lastIdx; i >= 0 && priorChunks.length < msgCap; i -= 1) {
        if (excludeMessageId !== null && i === excludeMessageId) continue;
        const msg = coreChat[i];
        if (!msg || msg.is_system) continue;
        const raw = String(msg.mes || '').trim();
        if (!raw) continue;
        const toks = estimateRoughTokens(raw) + 8;
        if (Number.isFinite(maxTokens) && usedTokens + toks > maxTokens && priorChunks.length > 0) {
            break;
        }
        usedTokens += toks;
        visibleFloorIndices.add(i);
        visibleHashes.add(fastTextHash(raw));
        priorChunks.push(raw);
    }

    return {
        known: true,
        visibleFloorIndices,
        visibleHashes,
        priorVisibleText: normalizeLexicalText(priorChunks.join('\n')),
        directVisibleNorm: normalizeLexicalText(directVisibleText || ''),
    };
}

/**
 * Checks whether equivalent distinctive evidence from `group` is genuinely visible in THIS turn's context.
 */
export function isEvidenceVisibleInCurrentContext(group, visibleCtx, bodies = null) {
    if (!group || !visibleCtx?.known) return false;
    const rawText = String(group.bodyText || group.summaryText || group.text || '').trim();
    if (!rawText) return false;

    // 1. Direct floor prose is literally inside the live outgoing `coreChat` within `contextSize`!
    const fl = Number(group.messageId);
    if (Number.isInteger(fl) && !group.isSavedSummary && !group.isFactMilestone && !group.isDerivedStateChain) {
        const bodyRaw = bodies?.has?.(fl) ? String(bodies.get(fl) || '') : rawText;
        const bodyNorm = normalizeLexicalText(bodyRaw);
        if (visibleCtx.visibleHashes.has(fastTextHash(bodyRaw))) return true;
        if (bodyNorm.length >= 16 && visibleCtx.priorVisibleText.includes(bodyNorm.slice(0, Math.min(48, bodyNorm.length)))) {
            return true;
        }
    }

    // 2. Check combined visible text (prior visible `coreChat` + this turn's direct-injected summaries).
    const combinedVisible = visibleCtx.directVisibleNorm
        ? `${visibleCtx.priorVisibleText}\n${visibleCtx.directVisibleNorm}`
        : visibleCtx.priorVisibleText;
    if (!combinedVisible) return false;

    // 2a. If candidate contains an explicit verbatim quote, check if that exact quote is already visible.
    const quotes = [];
    QUOTE_SPAN_RE.lastIndex = 0;
    let qm;
    while ((qm = QUOTE_SPAN_RE.exec(rawText))) {
        const q = normalizeLexicalText(qm[1] || '');
        if (q.length >= 4) quotes.push(q);
    }
    if (quotes.length > 0) {
        return quotes.some(q => combinedVisible.includes(q));
    }

    // 2b. Check distinctive lexical token overlap (must cover >= 55% of distinctive tokens and >= 3 tokens).
    const toks = [...new Set(tokenizeBm25Text(rawText, { scrub: true, includeShortUnigrams: false }).filter(t => t.length >= 2))];
    if (!toks.length) return false;
    let matched = 0;
    for (const t of toks) {
        if (combinedVisible.includes(t)) matched += 1;
    }
    const minNeeded = Math.min(toks.length, Math.max(2, Math.ceil(toks.length * 0.55)));
    return matched >= minNeeded;
}

function fastTextHash(text = '') {
    const s = normalizeLexicalText(text);
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return `${s.length}:${h.toString(36)}`;
}

function canonicalBodyHash(item, bodies = null) {
    if (!item) return fastTextHash('');
    const fl = Number(item.messageId);
    if (Number.isInteger(fl) && !item.isSavedSummary && !item.isFactMilestone && !item.isDerivedStateChain && bodies?.has?.(fl)) {
        return fastTextHash(bodies.get(fl) || '');
    }
    return fastTextHash(item.bodyText || item.summaryText || item.text || '');
}

function queryTermSet(queryProfile) {
    const raw = [
        ...(queryProfile?.predicateTerms || []),
        ...(queryProfile?.primaryClues || []),
    ];
    const out = new Set();
    for (const t of raw) {
        const clean = normalizeLexicalText(t);
        if (clean.length >= 2) out.add(clean);
    }
    return out;
}

export function createTurnDedupeStore() {
    const byState = new WeakMap(); // state -> Map<scopeKey, { turn, lastChatLen, lastAnchor, lastReplyFloor, lastReplySwipeId, lastReplyHash, entries: Map }>
    const pendingByState = new WeakMap(); // state -> { scopeKey, chatLen, historyAnchor, queryProfile, hits, bodies }

    function inspectReplyAt(liveChat, replyFloor) {
        if (!Array.isArray(liveChat) || !Number.isInteger(replyFloor) || replyFloor < 0 || replyFloor >= liveChat.length) {
            return null;
        }
        const msg = liveChat[replyFloor];
        if (!msg || msg.is_user) return null;
        return {
            swipeId: Number(msg.swipe_id ?? msg.swipeId ?? 0) || 0,
            textHash: fastTextHash(msg.mes || ''),
        };
    }

    function getScopeBucket(state, scopeKey, { chatLen = 0, historyAnchor = '', liveChat = null } = {}) {
        if (!state || typeof state !== 'object') return null;
        let stateMap = byState.get(state);
        if (!stateMap) {
            stateMap = new Map();
            byState.set(state, stateMap);
        }
        let bucket = stateMap.get(scopeKey);
        if (!bucket) {
            bucket = { turn: 0, lastChatLen: chatLen, lastAnchor: historyAnchor, lastReplyFloor: -1, lastReplySwipeId: 0, lastReplyHash: '', prevSnapshot: null, entries: new Map() };
            stateMap.set(scopeKey, bucket);
            // Keep max 4 perspective buckets per state
            while (stateMap.size > 4) {
                const oldest = stateMap.keys().next().value;
                stateMap.delete(oldest);
            }
            return bucket;
        }
        // Check if the assistant reply produced right after the last recorded turn was swiped (forward OR backward) or edited!
        let replySwipedOrEdited = false;
        if (liveChat && bucket.lastReplyFloor >= 0) {
            const info = inspectReplyAt(liveChat, bucket.lastReplyFloor);
            if (info) {
                if (info.swipeId !== bucket.lastReplySwipeId || (bucket.lastReplyHash && info.textHash !== bucket.lastReplyHash)) {
                    replySwipedOrEdited = true;
                }
            }
        }
        // Branch rewind, message deletion, swipe switch, or rollback invalidates prior dedupe memory immediately!
        if (replySwipedOrEdited
            || chatLen < bucket.lastChatLen
            || (chatLen === bucket.lastChatLen && historyAnchor && bucket.lastAnchor && historyAnchor !== bucket.lastAnchor)) {
            bucket.entries.clear();
            bucket.turn = 0;
            bucket.lastChatLen = chatLen;
            bucket.lastAnchor = historyAnchor;
            bucket.lastReplyFloor = -1;
            bucket.lastReplySwipeId = 0;
            bucket.lastReplyHash = '';
        }
        return bucket;
    }

    function clearState(state) {
        if (state && typeof state === 'object') {
            byState.delete(state);
            pendingByState.delete(state);
        }
    }

    /**
     * Stages planned hits for the current generation BEFORE budget trimming and generation completion.
     * Call `updatePendingHits(state, actualKeptHits)` after `planMemoryBudget`, then `commitPendingTurn(state)`
     * on successful completion or `discardPendingTurn(state)` on abort/failure/reroll.
     */
    function stageTurn(payload) {
        if (!payload?.state || payload.queryProfile?.isExplicit) return;
        pendingByState.set(payload.state, {
            ...payload,
            hits: Array.isArray(payload.hits) ? payload.hits : [],
        });
    }

    function updatePendingHits(state, actualKeptHits = []) {
        if (!state || !pendingByState.has(state)) return;
        const pending = pendingByState.get(state);
        pending.hits = Array.isArray(actualKeptHits) ? actualKeptHits : [];
    }

    function discardPendingTurn(state) {
        if (state && typeof state === 'object') pendingByState.delete(state);
    }

    /**
     * Phase C (C-04): Restores the pre-turn dedupe snapshot when a generation is retried (`regenerate`/`swipe`),
     * so retrying Turn N after Turn N already committed never inherits Turn N's dedupe penalty!
     */
    function rollbackTurnForRetry(state, { scopeKey = '', chatLen = null } = {}) {
        discardPendingTurn(state);
        if (!state || typeof state !== 'object') return false;
        const stateMap = byState.get(state);
        if (!stateMap || !stateMap.size) return false;
        let rolledBack = false;
        const targets = scopeKey && stateMap.has(scopeKey)
            ? [stateMap.get(scopeKey)]
            : [...stateMap.values()];
        for (const bucket of targets) {
            if (!bucket?.prevSnapshot) continue;
            if (chatLen !== null && Number.isInteger(Number(chatLen))) {
                const effLen = Number(chatLen);
                if (bucket.lastChatLen < effLen && bucket.lastReplyFloor < effLen) continue;
            }
            const snap = bucket.prevSnapshot;
            bucket.turn = snap.turn;
            bucket.lastChatLen = snap.lastChatLen;
            bucket.lastAnchor = snap.lastAnchor;
            bucket.lastReplyFloor = snap.lastReplyFloor;
            bucket.lastReplySwipeId = snap.lastReplySwipeId;
            bucket.lastReplyHash = snap.lastReplyHash;
            bucket.entries = new Map(snap.entries);
            bucket.prevSnapshot = null;
            rolledBack = true;
        }
        return rolledBack;
    }

    function commitPendingTurn(state, { liveChat = null } = {}) {
        if (!state || !pendingByState.has(state)) return false;
        const pending = pendingByState.get(state);
        pendingByState.delete(state);
        if (!pending || !Array.isArray(pending.hits) || !pending.hits.length) return false;
        recordTurn({ ...pending, liveChat });
        return true;
    }

    /**
     * Evaluates recent-turn deduplication over candidate groups before slot selection.
     * Does NOT mutate caller's group objects in place.
     */
    function applyDeduplication({
        state,
        scopeKey = '',
        chatLen = 0,
        historyAnchor = '',
        queryProfile = null,
        groups = [],
        bodies = null,
        liveChat = null,
        coreChat = null,
        contextSize = 0,
        excludeMessageId = null,
        directVisibleText = '',
        visibilityChecked = false,
        recentVisibleText = '',
        contextWindowMessages = 8,
        previewOnly = false,
        ablation = {},
    } = {}) {
        if (ablation?.disableTurnDedupe || !state || !Array.isArray(groups) || !groups.length || queryProfile?.isExplicit) {
            return {
                groups,
                diagnostics: { enabled: !ablation?.disableTurnDedupe, visibilityChecked: Boolean(visibilityChecked), dedupedCount: 0, bypassedCount: 0, allCoveredByRecentProse: false, dedupedItems: [], bypassedItems: [] },
            };
        }
        // Phase C (C-04): Preview queries (`previewOnly === true`) MUST be strictly read-only —
        // NEVER consume `pendingByState` and NEVER mutate `bucket`!
        if (!previewOnly) {
            // If a previous turn had staged post-budget hits and the chat moved forward cleanly (not aborted, not swiped),
            // auto-commit it now so callers that don't explicitly invoke `generationEnded()` still get exact post-budget dedupe!
            const pending = pendingByState.get(state);
            if (pending) {
                pendingByState.delete(state);
                const replyInfo = inspectReplyAt(liveChat, pending.chatLen);
                const replyWasSwiped = Boolean(replyInfo && replyInfo.swipeId > 0);
                if (pending.scopeKey === scopeKey && chatLen > pending.chatLen && !replyWasSwiped && pending.hits.length > 0) {
                    recordTurn({ ...pending, liveChat });
                } else if (replyWasSwiped) {
                    const stMap = byState.get(state);
                    stMap?.get(scopeKey)?.entries?.clear();
                }
            }
        }
        const bucket = previewOnly
            ? (byState.get(state)?.get(scopeKey) || null)
            : getScopeBucket(state, scopeKey, { chatLen, historyAnchor, liveChat });
        const visibleCtx = visibilityChecked
            ? buildCurrentVisibleContext(coreChat, { contextSize, excludeMessageId, directVisibleText })
            : null;
        const recentWindowCtx = visibilityChecked
            ? buildCurrentVisibleContext(coreChat, {
                contextSize,
                excludeMessageId,
                directVisibleText: '',
                maxMessages: Math.max(2, Number(contextWindowMessages || 8)),
            })
            : null;
        const canCheckFirstTurnRecentCoverage = Boolean(
            visibilityChecked
            && recentWindowCtx?.known
            && recentWindowCtx.visibleFloorIndices.size > 0
            && !queryProfile?.hasQuestionMark
            && !queryProfile?.wantsVerbatimQuote
            && !queryProfile?.explicitFollowUp
            && !queryProfile?.topicInheritance?.isProgressionFollowUp,
        );
        if ((!bucket || !bucket.entries.size) && !canCheckFirstTurnRecentCoverage) {
            return {
                groups,
                diagnostics: { enabled: true, visibilityChecked: Boolean(visibilityChecked), dedupedCount: 0, bypassedCount: 0, allCoveredByRecentProse: false, dedupedItems: [], bypassedItems: [] },
            };
        }
        const windowTurns = Math.max(2, Math.min(5, Math.floor(Math.max(4, Number(contextWindowMessages || 8)) / 2)));
        const curTerms = queryTermSet(queryProfile);
        const recentVisNorm = normalizeLexicalText(recentVisibleText || '');
        const dedupedItems = [];
        const bypassedItems = [];

        const updated = groups.map(group => {
            if (!group) return group;
            const key = group.sourceGroup || group.id || '';
            const prev = (bucket && key) ? bucket.entries.get(key) : null;
            if (!prev) {
                // Phase C (C-05): Even on the first turn a candidate appears, if this is a non-question / non-verbatim
                // continuation and equivalent content is ALREADY visibly covered inside THIS turn's `coreChat`,
                // mark it covered so we never re-inject redundant history just to fill budget!
                if (canCheckFirstTurnRecentCoverage && !group.isDerivedStateChain && isEvidenceVisibleInCurrentContext(group, recentWindowCtx, bodies)) {
                    const rawScore = Number(group.rerankScore ?? group.score ?? 0);
                    const penalized = Number((rawScore * 0.62).toFixed(4));
                    dedupedItems.push({
                        key: key || String(group.messageId ?? ''),
                        floor: group.messageId ?? null,
                        ageTurns: 0,
                        prevTier: 'visible_recent',
                        fromScore: Number(rawScore.toFixed(4)),
                        toScore: penalized,
                        suppressDuplicateFull: true,
                        reason: 'already_covered_by_recent_prose',
                    });
                    return {
                        ...group,
                        rerankScore: penalized,
                        score: penalized,
                        hybridScore: penalized,
                        dedupedRecent: true,
                        dedupeSuppressFull: true,
                        alreadyCoveredByRecentProse: true,
                    };
                }
                return group;
            }

            const age = bucket.turn - prev.turn;
            const curHash = canonicalBodyHash(group, bodies);

            // Check explicit re-recall bypass conditions!
            // Phase 5E core rule: prior injection NEVER proves current visibility or current relevance!
            // Under live visibility-checked mode (`visibilityChecked === true`):
            // - Never decay or suppress on active questions, follow-ups, verbatim quotes, state changes, or new details.
            // - When actual outgoing context (`coreChat`) is unknown, NEVER assume prior injection is still visible.
            // - Only suppress redundant re-injection when equivalent evidence is GENUINELY visible in THIS turn's `coreChat`!
            let bypassReason = '';
            if (queryProfile?.wantsVerbatimQuote) {
                bypassReason = 'verbatim_quote';
            } else if (queryProfile?.explicitFollowUp) {
                bypassReason = 'explicit_followup';
            } else if (curHash !== prev.textHash) {
                bypassReason = 'state_changed';
            } else if (visibilityChecked && (queryProfile?.hasQuestionMark || queryProfile?.topicInheritance?.isProgressionFollowUp)) {
                bypassReason = 'active_question_or_followup';
            } else if (visibilityChecked && !visibleCtx?.known) {
                bypassReason = 'unknown_current_context';
            } else if (visibilityChecked && !isEvidenceVisibleInCurrentContext(group, visibleCtx, bodies)) {
                bypassReason = 'not_visible_in_current_context';
            } else if (!visibilityChecked && (age >= windowTurns || (chatLen - prev.chatLen) >= Math.max(4, Number(contextWindowMessages || 8)))) {
                bypassReason = 'context_scrolled_out';
            } else {
                // Only count genuinely NEW detail terms that exist inside this candidate's text AND were neither
                // in the prior turn's query NOR already quoted/visible in the immediately visible recent replies!
                const candNorm = normalizeLexicalText(`${group.title || ''} ${group.bodyText || ''} ${group.summaryText || ''} ${group.text || ''}`);
                const prevQueryNorm = prev.queryTextNorm || '';
                let newDetailInMemory = 0;
                for (const t of curTerms) {
                    if (prev.queryTerms.has(t)) continue;
                    if (prevQueryNorm && prevQueryNorm.includes(t)) continue;
                    if (!queryProfile?.hasQuestionMark && ((recentVisNorm && recentVisNorm.includes(t)) || (visibleCtx?.priorVisibleText && visibleCtx.priorVisibleText.includes(t)))) continue;
                    if (candNorm.includes(t)) newDetailInMemory++;
                }
                if (newDetailInMemory >= 2 || (queryProfile?.hasQuestionMark && newDetailInMemory >= 1)) {
                    bypassReason = 'different_detail';
                }
            }

            if (bypassReason) {
                bypassedItems.push({ key, floor: group.messageId ?? null, reason: bypassReason });
                return group;
            }

            // Softly down-weight ONLY genuinely redundant memories confirmed visible in current context (or legacy unit mode).
            const rawScore = Number(group.rerankScore ?? group.score ?? 0);
            const decay = prev.tier === 'full' ? 0.68 : 0.78;
            const penalized = Number((rawScore * decay).toFixed(4));
            const suppressDuplicateFull = prev.tier === 'full' && !queryProfile?.hasQuestionMark && !queryProfile?.wantsVerbatimQuote && !queryProfile?.explicitFollowUp;
            dedupedItems.push({
                key,
                floor: group.messageId ?? null,
                ageTurns: age,
                prevTier: prev.tier,
                fromScore: Number(rawScore.toFixed(4)),
                toScore: penalized,
                suppressDuplicateFull,
                ...(visibilityChecked ? { reason: 'visible_in_current_context' } : {}),
            });
            return {
                ...group,
                rerankScore: penalized,
                score: penalized,
                hybridScore: penalized,
                dedupedRecent: true,
                dedupePreferSummary: prev.tier === 'full' && Boolean(group.summaryText),
                dedupeSuppressFull: suppressDuplicateFull,
            };
        });

        // Safety belt (mainly for legacy `!visibilityChecked` mode): if a floor's prose (`floor:N`)
        // was decayed, do not leave a standalone single-floor saved summary for the exact same floor `N`
        // untouched at 1.0 to outrank or substitute for its own penalized floor.
        const penalizedFloorSet = new Set();
        for (const item of dedupedItems) {
            if (typeof item?.key === 'string' && item.key.startsWith('floor:') && Number.isInteger(Number(item.floor))) {
                penalizedFloorSet.add(Number(item.floor));
            }
        }
        const finalGroups = penalizedFloorSet.size > 0
            ? updated.map(group => {
                if (!group || group.dedupedRecent || !group.isSavedSummary || group.summaryType !== 'story' || group.externalImport || group.carriedOver) {
                    return group;
                }
                let sumFloor = null;
                if (Array.isArray(group.sourceMessageIds) && group.sourceMessageIds.length === 1 && Number.isInteger(Number(group.sourceMessageIds[0]))) {
                    sumFloor = Number(group.sourceMessageIds[0]);
                } else if (group.sourceStart != null && group.sourceEnd != null && Number(group.sourceStart) === Number(group.sourceEnd) && Number.isInteger(Number(group.sourceStart))) {
                    sumFloor = Number(group.sourceStart);
                } else if (Number.isInteger(Number(group.messageId))) {
                    sumFloor = Number(group.messageId);
                }
                if (sumFloor === null || !penalizedFloorSet.has(sumFloor)) return group;
                const rawScore = Number(group.rerankScore ?? group.score ?? 0);
                const penalized = Number((rawScore * 0.78).toFixed(4));
                dedupedItems.push({
                    key: group.sourceGroup || group.id || `memory:${sumFloor}`,
                    floor: sumFloor,
                    ageTurns: 0,
                    prevTier: 'summary',
                    fromScore: Number(rawScore.toFixed(4)),
                    toScore: penalized,
                    suppressDuplicateFull: false,
                    reason: 'paired_with_penalized_floor',
                });
                return {
                    ...group,
                    rerankScore: penalized,
                    score: penalized,
                    hybridScore: penalized,
                    dedupedRecent: true,
                };
            })
            : updated;

        // Re-sort softly so non-deduped fresh candidates rank ahead of recently repeated ones
        if (dedupedItems.length > 0) {
            finalGroups.sort((a, b) =>
                Number(!!a?.dedupedRecent) - Number(!!b?.dedupedRecent)
                || Number(b?.rerankScore ?? b?.score ?? 0) - Number(a?.rerankScore ?? a?.score ?? 0),
            );
        }

        const nonDowngraded = finalGroups.filter(g => g && !g.falsePremiseDowngraded);
        const allCoveredByRecentProse = Boolean(
            canCheckFirstTurnRecentCoverage
            && nonDowngraded.length > 0
            && nonDowngraded.every(g => g.alreadyCoveredByRecentProse === true),
        );

        return {
            groups: finalGroups,
            diagnostics: {
                enabled: true,
                visibilityChecked: Boolean(visibilityChecked),
                windowTurns,
                dedupedCount: dedupedItems.length,
                bypassedCount: bypassedItems.length,
                allCoveredByRecentProse,
                dedupedItems: dedupedItems.slice(0, 8),
                bypassedItems: bypassedItems.slice(0, 8),
            },
        };
    }

    /**
     * Records actually injected hits for this turn (scoped to chatIdentity + perspectiveKey).
     */
    function recordTurn({
        state,
        scopeKey = '',
        chatLen = 0,
        historyAnchor = '',
        queryProfile = null,
        hits = [],
        bodies = null,
        liveChat = null,
    } = {}) {
        if (!state || queryProfile?.isExplicit) return;
        const bucket = getScopeBucket(state, scopeKey, { chatLen, historyAnchor, liveChat });
        if (!bucket) return;
        // Snapshot prior state before mutating so `rollbackTurnForRetry` can undo this turn cleanly on regenerate/swipe.
        bucket.prevSnapshot = {
            turn: bucket.turn,
            lastChatLen: bucket.lastChatLen,
            lastAnchor: bucket.lastAnchor,
            lastReplyFloor: bucket.lastReplyFloor,
            lastReplySwipeId: bucket.lastReplySwipeId,
            lastReplyHash: bucket.lastReplyHash,
            entries: new Map(bucket.entries),
        };
        // Advance turn counter when chat progressed (do not advance on duplicate reroll of same chatLen+anchor),
        // and ALWAYS bind `lastReplyFloor` on the very first recorded turn so Turn 1 -> Turn 2 swipe checks work!
        if (chatLen !== bucket.lastChatLen || historyAnchor !== bucket.lastAnchor) {
            bucket.turn += 1;
            bucket.lastChatLen = chatLen;
            bucket.lastAnchor = historyAnchor;
            const replyInfo = inspectReplyAt(liveChat, chatLen);
            bucket.lastReplyFloor = chatLen;
            bucket.lastReplySwipeId = replyInfo ? replyInfo.swipeId : 0;
            bucket.lastReplyHash = replyInfo ? replyInfo.textHash : '';
        } else if (bucket.lastReplyFloor < 0) {
            const replyInfo = inspectReplyAt(liveChat, chatLen);
            bucket.lastReplyFloor = chatLen;
            bucket.lastReplySwipeId = replyInfo ? replyInfo.swipeId : 0;
            bucket.lastReplyHash = replyInfo ? replyInfo.textHash : '';
        }
        const qTerms = queryTermSet(queryProfile);
        const queryTextNorm = normalizeLexicalText(queryProfile?.evidenceQuery || queryProfile?.effectivePrimaryText || '');
        for (const hit of Array.isArray(hits) ? hits : []) {
            if (!hit || hit.isDerivedStateChain) continue;
            const key = hit.sourceGroup || hit.id || '';
            if (!key) continue;
            const hash = canonicalBodyHash(hit, bodies);
            bucket.entries.delete(key);
            bucket.entries.set(key, {
                turn: bucket.turn,
                chatLen,
                textHash: hash,
                tier: hit.recallTier || 'summary',
                queryTerms: qTerms,
                queryTextNorm,
            });
            // Also track individual floors covered by an expanded scene read-back
            if (hit.isSceneReadback && Array.isArray(hit.sourceFloors)) {
                for (const fl of hit.sourceFloors) {
                    if (!Number.isInteger(fl)) continue;
                    const fk = `floor:${fl}`;
                    if (fk === key) continue;
                    const flHash = bodies?.has?.(fl) ? fastTextHash(bodies.get(fl) || '') : hash;
                    bucket.entries.delete(fk);
                    bucket.entries.set(fk, {
                        turn: bucket.turn,
                        chatLen,
                        textHash: flHash,
                        tier: 'full',
                        queryTerms: qTerms,
                        queryTextNorm,
                    });
                }
            }
        }
        while (bucket.entries.size > MAX_TRACKED_KEYS) {
            const oldest = bucket.entries.keys().next().value;
            bucket.entries.delete(oldest);
        }
    }

    return {
        applyDeduplication,
        recordTurn,
        stageTurn,
        updatePendingHits,
        commitPendingTurn,
        discardPendingTurn,
        rollbackTurnForRetry,
        clearState,
    };
}

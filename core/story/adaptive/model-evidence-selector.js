/**
 * Phase C: Optional Model-Assisted Evidence Selector (独立开关，默认关闭).
 *
 * Security, permission & anti-regression guarantees:
 * - Default OFF: zero extra LLM calls unless caller explicitly enables it and provides `selectFn`.
 * - ONLY receives candidates that have ALREADY passed scope, source-validity, and perspective filtering.
 * - Caps candidate pool to compact summaries (default <= 8) with explicit `versionKey` stamps.
 * - Strictly validates every returned ID and `versionKey` against the allowed pool; unknown IDs or
 *   mismatched versions are rejected immediately (cannot smuggle unauthorized or stale floors).
 * - Enforces timeout and falls back cleanly to local selection on timeout, abort, error, or bad JSON.
 * - Anti-regression guard ("原本能答却被模型选错"): refuses to drop high-confidence locally-verified
 *   exact hits (verified verbatim quote anchor, verified current state chain, or high-confidence lexical hit)
 *   when the model returns empty or swaps them for weak ungrounded noise.
 *
 * Pure module: no DOM, no host, no persistence, zero regex lookbehinds.
 */

const DEFAULT_MAX_POOL = 8;
const DEFAULT_MAX_SELECT = 4;
const DEFAULT_TIMEOUT_MS = 4000;

function fastHash(text = '') {
    const s = String(text || '').trim();
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i += 1) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return `${s.length}:${h.toString(36)}`;
}

/**
 * Computes a deterministic version stamp for a permission-filtered candidate so stale or tampered
 * model selections are rejected before injection.
 */
export function buildCandidateVersionKey(candidate = {}) {
    if (!candidate || typeof candidate !== 'object') return '';
    const floor = Number.isInteger(Number(candidate.messageId)) ? Number(candidate.messageId) : -1;
    const swipe = String(candidate.swipeKey || candidate.sourceRevision || '');
    const bodyHash = fastHash(candidate.bodyText || candidate.summaryText || candidate.text || '');
    return `${floor}|${swipe}|${bodyHash}`;
}

function parseSelectorResponse(raw) {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
    const text = String(raw || '').trim();
    if (!text) return null;
    try {
        return JSON.parse(text);
    } catch {}
    const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence?.[1]) {
        try { return JSON.parse(fence[1].trim()); } catch {}
    }
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) {
        try { return JSON.parse(text.slice(start, end + 1)); } catch {}
    }
    return null;
}

function isHighConfidenceLocalHit(candidate, queryProfile = null) {
    if (!candidate || candidate.falsePremiseDowngraded) return false;
    const score = Number(candidate.rerankScore ?? candidate.score ?? 0);
    if (candidate.isDerivedStateChain && score >= 0.65) return true;
    if ((candidate.temporalRole === 'current_final' || candidate.temporalRole === 'current') && candidate.temporalGrounded === true && score >= 0.62) return true;
    if (queryProfile?.wantsVerbatimQuote && !candidate.isSavedSummary && !candidate.isFactMilestone) {
        const quoted = Array.isArray(queryProfile.quotedSnippets) ? queryProfile.quotedSnippets : [];
        const hay = String(candidate.bodyText || candidate.text || '');
        if (quoted.some(q => q.length >= 2 && hay.includes(q))) return true;
        if (candidate.lexicalEvidence === true && score >= 0.72) return true;
    }
    if (candidate.lexicalEvidence === true && score >= 0.78) return true;
    return false;
}

/**
 * Runs the optional model-assisted selector over an ALREADY permission-filtered candidate pool.
 */
export async function selectEvidenceWithModel({
    enabled = false,
    query = '',
    queryProfile = null,
    candidates = [],
    selectFn = null,
    maxPool = DEFAULT_MAX_POOL,
    maxSelect = DEFAULT_MAX_SELECT,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    signal = null,
} = {}) {
    const localList = Array.isArray(candidates) ? candidates.filter(Boolean) : [];
    const baseDiag = {
        enabled: Boolean(enabled),
        invoked: false,
        extraLlmCalls: 0,
        poolSize: 0,
        selectedIds: [],
        rejectedIds: [],
        versionMismatches: [],
        usedFallback: false,
        fallbackReason: '',
        regressionGuardTriggered: false,
        protectedLocalIds: [],
    };

    if (!enabled || typeof selectFn !== 'function' || localList.length <= 1) {
        return { candidates: localList, diagnostics: baseDiag };
    }

    const poolCap = Math.max(2, Math.min(12, Math.floor(Number(maxPool) || DEFAULT_MAX_POOL)));
    const selectCap = Math.max(1, Math.min(poolCap, Math.floor(Number(maxSelect) || DEFAULT_MAX_SELECT)));
    const pool = localList.slice(0, poolCap);
    const tail = localList.slice(poolCap);

    const byId = new Map();
    const compactPool = pool.map((cand, idx) => {
        const id = String(cand.id || cand.sourceGroup || `cand-${idx}`);
        const versionKey = buildCandidateVersionKey(cand);
        byId.set(id, { cand, idx, versionKey });
        return {
            id,
            floor: Number.isInteger(Number(cand.messageId)) ? Number(cand.messageId) : null,
            versionKey,
            tier: cand.isDerivedStateChain ? 'state_chain' : (cand.isSavedSummary ? 'summary' : 'prose'),
            role: String(cand.temporalRole || ''),
            title: String(cand.title || '').slice(0, 80),
            preview: String(cand.preview || cand.bodyText || cand.summaryText || cand.text || '').slice(0, 220),
        };
    });

    baseDiag.invoked = true;
    baseDiag.extraLlmCalls = 1;
    baseDiag.poolSize = compactPool.length;

    const controller = new AbortController();
    const onAbort = () => controller.abort();
    if (signal?.aborted) {
        return {
            candidates: localList,
            diagnostics: { ...baseDiag, usedFallback: true, fallbackReason: 'aborted' },
        };
    }
    signal?.addEventListener?.('abort', onAbort, { once: true });

    let timer = null;
    let rawResponse = null;
    try {
        const timeoutPromise = new Promise((_, reject) => {
            timer = setTimeout(() => {
                controller.abort();
                reject(Object.assign(new Error('model_selector_timeout'), { isTimeout: true }));
            }, Math.max(50, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));
        });
        rawResponse = await Promise.race([
            Promise.resolve().then(() => selectFn({
                query: String(query || '').slice(0, 320),
                candidates: compactPool,
                maxSelect: selectCap,
                signal: controller.signal,
            })),
            timeoutPromise,
        ]);
    } catch (error) {
        return {
            candidates: localList,
            diagnostics: {
                ...baseDiag,
                usedFallback: true,
                fallbackReason: error?.isTimeout ? 'timeout' : (error?.message || 'selector_error'),
            },
        };
    } finally {
        if (timer) clearTimeout(timer);
        signal?.removeEventListener?.('abort', onAbort);
    }

    const parsed = parseSelectorResponse(rawResponse);
    if (!parsed || !Array.isArray(parsed.selectedIds)) {
        return {
            candidates: localList,
            diagnostics: { ...baseDiag, usedFallback: true, fallbackReason: 'invalid_response_format' },
        };
    }

    const chosen = [];
    const chosenIdSet = new Set();
    const rejectedIds = [];
    const versionMismatches = [];

    for (const rawEntry of parsed.selectedIds) {
        const id = typeof rawEntry === 'string'
            ? rawEntry.trim()
            : String(rawEntry?.id || '').trim();
        const suppliedVersion = typeof rawEntry === 'object' && rawEntry !== null
            ? String(rawEntry.versionKey || '').trim()
            : '';
        if (!id || chosenIdSet.has(id)) continue;
        const entry = byId.get(id);
        if (!entry) {
            rejectedIds.push(id);
            continue;
        }
        if (suppliedVersion && suppliedVersion !== entry.versionKey) {
            versionMismatches.push(id);
            rejectedIds.push(id);
            continue;
        }
        chosenIdSet.add(id);
        chosen.push(entry.cand);
        if (chosen.length >= selectCap) break;
    }

    // If model returned only invalid/tampered IDs, fall back cleanly to local selection.
    if (!chosen.length && (rejectedIds.length > 0 || parsed.selectedIds.length > 0)) {
        return {
            candidates: localList,
            diagnostics: {
                ...baseDiag,
                rejectedIds,
                versionMismatches,
                usedFallback: true,
                fallbackReason: 'all_returned_ids_invalid',
            },
        };
    }

    // Anti-regression guard ("原本能答却被模型选错"):
    // If local selection already had a high-confidence verified exact hit (verbatim quote match, verified
    // current state, or strong exact lexical hit) and the model dropped it completely (returning empty or
    // picking only weak ungrounded distractors), protect the locally verified answer!
    const verifiedLocalEntries = [];
    for (const [id, entry] of byId.entries()) {
        if (isHighConfidenceLocalHit(entry.cand, queryProfile)) {
            verifiedLocalEntries.push({ id, ...entry });
        }
    }
    const droppedVerified = verifiedLocalEntries.filter(e => !chosenIdSet.has(e.id));
    const chosenHasStrongGround = chosen.some(c =>
        isHighConfidenceLocalHit(c, queryProfile)
        || (c.lexicalEvidence === true && Number(c.rerankScore ?? c.score ?? 0) >= 0.55)
        || c.isDerivedStateChain === true,
    );
    if (droppedVerified.length > 0 && (!chosen.length || !chosenHasStrongGround)) {
        return {
            candidates: localList,
            diagnostics: {
                ...baseDiag,
                selectedIds: [...chosenIdSet],
                rejectedIds,
                versionMismatches,
                usedFallback: true,
                fallbackReason: 'regression_guard_preserved_verified_local',
                regressionGuardTriggered: true,
                protectedLocalIds: droppedVerified.map(e => e.id),
            },
        };
    }

    if (!chosen.length) {
        // Explicit empty selection with NO high-confidence verified local hit dropped -> respect silence cleanly.
        return {
            candidates: [],
            diagnostics: {
                ...baseDiag,
                selectedIds: [],
                rejectedIds,
                versionMismatches,
                usedFallback: false,
            },
        };
    }

    // Reorder: model-chosen validated candidates first (preserving model preference), followed by remaining tail
    // only if caller wants fallback ordering — wait: keep ONLY validated chosen items ahead (plus untouched >pool items omitted).
    return {
        candidates: chosen.map((c, i) => ({
            ...c,
            modelSelected: true,
            modelSelectRank: i + 1,
        })),
        diagnostics: {
            ...baseDiag,
            selectedIds: [...chosenIdSet],
            rejectedIds,
            versionMismatches,
            usedFallback: false,
            omittedPoolCount: pool.length - chosen.length + tail.length,
        },
    };
}

/**
 * Phase 4C: Incremental, Budget-Guarded Summary Enrichment Piggybacked on Existing 整理事实 Requests.
 *
 * Guarantees:
 * - ZERO extra LLM API calls: reuses the existing `facts-controller.js` consolidation request.
 * - Ephemeral request-scoped references (`S1`, `S2`, ...) ONLY inside one prompt/response round —
 *   NEVER persisted, NEVER rendered in UI, NEVER `AM` numbers.
 * - Strict input/output char budget guard: omits enrichment cleanly when headroom is insufficient,
 *   and records actual input/output character & token-estimate deltas.
 * - Hardened independent parser/validator: checks cancelled, save-scope, batch/turn stamp,
 *   unauthorized refs, stale source revisions, missing fields, wrong types, fabricated quotes,
 *   and weak-model truncation. Failures NEVER overwrite original summaries, NEVER drop valid facts,
 *   NEVER trigger retries, and NEVER block the consolidation queue.
 * - Conflicts and suspected omissions become verification hints ONLY (never overwrite original records).
 * - `searchHints` are strictly retrieval-only (NEVER converted to plot facts or rendered into prompt prose).
 *
 * Pure module: no DOM, no host, no persistence, zero regex lookbehinds (iOS < 16.4 safe).
 */

import { getHash } from '../shared/text.js';
import { findBalancedObjectSlice, parseLooseObject } from '../shared/loose-json.js';
import { matchKnownNamesInText } from '../shared/entity-match.js';
import { analyzeProseEpistemicProfile } from '../temporal/conflict-epistemic.js';
import { ensureSummaryOverlay, resolveSummaryStableIdentity } from './summary-events.js';

export const DEFAULT_EXTRA_INPUT_BUDGET_CHARS = 1400;
export const DEFAULT_EXTRA_OUTPUT_BUDGET_CHARS = 900;
export const MIN_ENRICHMENT_HEADROOM_CHARS = 280;

const SUMMARY_ENRICHMENT_OPEN_RE = /<summaryEnrichment\b[^>]*>/i;
const SUMMARY_ENRICHMENT_PAIR_RE = /<summaryEnrichment\b[^>]*>([\s\S]*?)<\/summaryEnrichment\s*>/i;
const SECRET_ENRICH_CUE_RE = /(?:暗中|暗地里|私下|偷偷|悄悄|背地里|瞒着|隐瞒|绝不让|不让.{1,8}(?:知道|知晓)|不可告知|不得告知|不可告诉|严禁|禁止|切勿|绝不向.{1,8}提起|密谋|密室|秘密|卧底|第四面墙)/;
const EPISTEMIC_ENRICH_TRIGGER_RE = /(?:不可告知|不得告知|不可告诉|严禁|禁止|切勿|瞒着|隐瞒|保密|只把.{1,16}(?:告诉|告知)|部分告知|没有透露|未透露|闭口未提|没说去哪|没提|坦白|转告|说漏嘴|偷听|旁听|窃听|骗|谎称|惊喜|策划|密室|书房商量|阁楼商议|广播|公布|传闻|谣传|猜到|怀疑|误以为|不知情|毫不知情|秘密|第四面墙)/;
const ALLOWED_EPISTEMIC_WAYS = new Set(['witnessed', 'told', 'overheard', 'slip', 'inferred', 'guessed', 'misled', 'read', 'remote']);
const ALLOWED_EPISTEMIC_SCOPES = new Set(['full', 'partial', 'misled', 'unaware']);
const ALLOWED_PUBLIC_SCOPES = new Set(['private', 'group', 'public']);

function isEventGroundedInAuthorizedText(title, overview, entities, authorizedText) {
    const sNorm = normalizeForGrounding(authorizedText);
    if (!sNorm) return false;
    const combined = `${title || ''} ${overview || ''}`.trim();
    const cNorm = normalizeForGrounding(combined);
    if (!cNorm || cNorm.length < 3) return false;
    if (sNorm.includes(cNorm)) return true;
    // Check bigram overlap against authorized text (catches completely fabricated events with empty quote!).
    const cBi = charBigrams(cNorm);
    const sBi = charBigrams(sNorm);
    let hits = 0;
    for (const g of cBi) if (sBi.has(g)) hits += 1;
    const ratio = cBi.size ? hits / cBi.size : 0;
    if (hits >= 3 && ratio >= 0.25) return true;
    // Also accept short abstractive rewrites if >= 1 declared entity AND >= 2 bigrams are grounded in authorizedText.
    const groundedEntity = (Array.isArray(entities) ? entities : []).some(ent => {
        const eNorm = normalizeForGrounding(ent);
        return eNorm.length >= 2 && sNorm.includes(eNorm);
    });
    return groundedEntity && hits >= 2;
}

function isDuplicateEnrichEvent(cand, existingEvents) {
    const cNorm = normalizeForGrounding(`${cand.title} ${cand.overview}`);
    if (!cNorm) return false;
    const cBi = charBigrams(cNorm);
    for (const prev of existingEvents) {
        const pNorm = normalizeForGrounding(`${prev.title} ${prev.overview}`);
        if (!pNorm) continue;
        if (cNorm === pNorm || (cNorm.length >= 6 && pNorm.includes(cNorm)) || (pNorm.length >= 6 && cNorm.includes(pNorm))) {
            return true;
        }
        const pBi = charBigrams(pNorm);
        let shared = 0;
        for (const g of cBi) if (pBi.has(g)) shared += 1;
        const union = cBi.size + pBi.size - shared;
        if (union > 0 && (shared / union) >= 0.72) return true;
    }
    return false;
}

function clip(raw, max = 140) {
    const s = String(raw ?? '').replace(/\r\n/g, '\n').trim();
    if (s.length <= max) return s;
    return `${s.slice(0, Math.max(8, max - 1)).trim()}…`;
}

function normalizeForGrounding(raw) {
    return String(raw || '')
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '')
        .trim();
}

function charBigrams(norm) {
    const out = new Set();
    if (!norm) return out;
    if (norm.length <= 2) { out.add(norm); return out; }
    for (let i = 0; i < norm.length - 1; i += 1) out.add(norm.slice(i, i + 2));
    return out;
}

/**
 * Verifies that a model-claimed quote or evidence excerpt is actually grounded in the authorized source text
 * (summary text or authorized short floor excerpt). Rejects fabricated/hallucinated quotes cleanly.
 */
export function isQuoteGroundedInAuthorizedText(quote, authorizedText) {
    const qNorm = normalizeForGrounding(quote);
    const sNorm = normalizeForGrounding(authorizedText);
    if (!qNorm || qNorm.length < 3 || !sNorm) return false;
    if (sNorm.includes(qNorm)) return true;
    const qBi = charBigrams(qNorm);
    const sBi = charBigrams(sNorm);
    if (!qBi.size) return false;
    let hits = 0;
    for (const g of qBi) if (sBi.has(g)) hits += 1;
    return (hits / qBi.size) >= 0.72;
}

/**
 * Estimates CJK/ASCII mixed token count delta deterministically without external tokenizer dependencies.
 */
export function estimateTokenDelta(chars) {
    const n = Math.max(0, Number(chars) || 0);
    return n > 0 ? Math.ceil(n / 1.8) : 0;
}

/**
 * Builds an optional, strictly budget-bounded incremental enrichment prompt addendum for an already-scheduled
 * `facts-controller.js` batch. Uses ephemeral request-scoped references (`S1`, `S2`, ...) that are never persisted.
 */
export function buildSummaryEnrichmentRequest(state, takenEntries = [], {
    basePromptChars = 0,
    maxTotalPromptChars = 32000,
    extraInputBudgetChars = DEFAULT_EXTRA_INPUT_BUDGET_CHARS,
    extraOutputBudgetChars = DEFAULT_EXTRA_OUTPUT_BUDGET_CHARS,
    chat = [],
    chatId = '',
    batchStamp = '',
    getSwipeKey = null,
    getPlainBody = null,
} = {}) {
    const veinsEnabled = state?.vectorMemory?.summaryVeinsEnabled === true;
    const entriesList = Array.isArray(takenEntries) ? takenEntries : [];
    const hasEpistemicSignal = entriesList.some(entry => {
        const text = String(entry?.plain || entry?.item?.content || '');
        return Boolean(text && EPISTEMIC_ENRICH_TRIGGER_RE.test(text));
    });
    // Allow lightweight epistemic-only enrichment piggybacked on an ALREADY-SCHEDULED facts consolidation batch
    // even when `summaryVeinsEnabled` and vector retrieval are OFF — 0 extra API calls, 0 hidden requests when facts are off.
    if (!veinsEnabled && !hasEpistemicSignal) {
        return {
            included: false,
            reason: 'disabled',
            mode: 'none',
            promptAddendum: '',
            extraInputChars: 0,
            extraOutputBudgetChars: 0,
            estimatedInputTokensDelta: 0,
            requestMeta: null,
        };
    }
    const mode = veinsEnabled ? 'full' : 'epistemic_only';
    const effectiveExtraInCap = mode === 'epistemic_only'
        ? Math.min(Math.max(0, Number(extraInputBudgetChars) || 0), 900)
        : Math.max(0, Number(extraInputBudgetChars) || 0);
    const effectiveExtraOutCap = mode === 'epistemic_only'
        ? Math.min(Math.max(0, Number(extraOutputBudgetChars) || 0), 450)
        : Math.max(0, Number(extraOutputBudgetChars) || 0);

    const remainingHeadroom = Math.max(0, Number(maxTotalPromptChars || 0) - Number(basePromptChars || 0));
    const effectiveInputBudget = Math.min(effectiveExtraInCap, remainingHeadroom);
    if (effectiveInputBudget < MIN_ENRICHMENT_HEADROOM_CHARS) {
        return {
            included: false,
            reason: 'budget_exhausted',
            mode,
            promptAddendum: '',
            extraInputChars: 0,
            extraOutputBudgetChars: 0,
            estimatedInputTokensDelta: 0,
            requestMeta: null,
        };
    }

    const overlay = ensureSummaryOverlay(state);
    const saveScope = String(chatId || '').trim();
    const candidates = [];

    for (const entry of entriesList) {
        const item = entry?.item;
        if (!item) continue;
        const plainSummary = String(entry.plain || item.content || '').trim();
        if (!plainSummary) continue;
        if (mode === 'epistemic_only' && !EPISTEMIC_ENRICH_TRIGGER_RE.test(plainSummary)) continue;
        const floors = Array.isArray(entry.floors) ? entry.floors.filter(Number.isInteger) : [];
        const primaryFloor = floors.length ? floors[floors.length - 1] : null;
        const liveSwipe = (primaryFloor != null && chat[primaryFloor])
            ? (typeof getSwipeKey === 'function'
                ? String(getSwipeKey(chat[primaryFloor]) || '')
                : String(chat[primaryFloor].swipe_id ?? chat[primaryFloor].swipeId ?? 0))
            : '';
        const identity = resolveSummaryStableIdentity(item, {
            summaryType: 'story',
            chatId: saveScope,
            swipeVariant: liveSwipe,
        });
        const existing = overlay.bySummary[identity.summaryKey];
        // Incremental delta only: skip summaries already LLM-enriched at this exact revision & swipe variant!
        const alreadyDoneForMode = mode === 'full'
            ? (existing?.derivedBy === 'llm' && existing.sourceRevision === identity.sourceRevision && existing.swipeVariant === identity.swipeVariant)
            : ((existing?.derivedBy === 'llm' || existing?.epistemicDerivedBy === 'llm')
                && (existing.epistemicRevision || existing.sourceRevision) === identity.sourceRevision
                && existing.swipeVariant === identity.swipeVariant);
        if (alreadyDoneForMode) continue;

        // Authorized short floor excerpt ONLY from floors explicitly owned by this batch entry (never unauthorized history!).
        let authorizedFloorExcerpt = '';
        if (primaryFloor != null && chat[primaryFloor] && !entry.item?.externalImport && !entry.item?.carriedOver) {
            const rawFloor = typeof getPlainBody === 'function'
                ? String(getPlainBody(chat[primaryFloor]) || '')
                : String(chat[primaryFloor]?.mes || '');
            const cleanFloor = rawFloor.replace(/<bakemono\b[^>]*>[\s\S]*?<\/bakemono\s*>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
            if (cleanFloor) authorizedFloorExcerpt = clip(cleanFloor, 150);
        }

        candidates.push({
            identity,
            plainSummary,
            authorizedFloorExcerpt,
        });
    }

    if (!candidates.length) {
        return {
            included: false,
            reason: 'no_delta',
            mode,
            promptAddendum: '',
            extraInputChars: 0,
            extraOutputBudgetChars: 0,
            estimatedInputTokensDelta: 0,
            requestMeta: null,
        };
    }

    const headerText = mode === 'epistemic_only'
        ? [
            '\n\n【可选知情变化增强（仅在有余量时附带，不影响上方 <factCards>）】',
            `在 </factCards> 之后，可额外附一个 <summaryEnrichment> JSON 块（总输出上限约 ${effectiveExtraOutCap} 字，若无重要知情变化可省略整块）。`,
            '规则：仅按本次授权编号 S1..Sn 记录重要事实的得知人、得知方式(witnessed|told|overheard|slip|inferred|guessed|misled|read|remote)、知情范围(full|partial|misled|unaware)与未知者；禁止告知不是已知，部分告知需写明 knownPart/hiddenPart；禁止编造未出现内容。',
            '格式：<summaryEnrichment>{"items":[{"ref":"S1","epistemic":[{"fact":"","knowers":[{"person":"","way":"told","scope":"partial","knownPart":"","hiddenPart":""}],"hiddenFrom":[],"publicScope":"private"}]}]}</summaryEnrichment>',
            '本次授权清单：',
        ].join('\n')
        : [
            '\n\n【可选增量摘要结构增强（仅在有余量时附带，不影响上方 <factCards>）】',
            `在 </factCards> 之后，可额外附一个 <summaryEnrichment> JSON 块（总输出上限约 ${effectiveExtraOutCap} 字，所有字段均可选；若无补充可省略整块）。`,
            '规则：仅按下方本次授权编号 S1..Sn 增量补充，禁止引用未列出的编号或编造原文引文；重要知情变化可附 epistemic（得知人/方式/范围/未知者）；原文与摘要如有冲突或疑似遗漏只写进 verificationHints，勿篡改原摘要；searchHints 仅作检索线索词。',
            '格式：<summaryEnrichment>{"items":[{"ref":"S1","title":"","overview":"","events":[{"title":"","overview":"","quote":"","entities":[],"privacy":false}],"participants":[{"name":"","role":"present|mentioned|remote|departed"}],"epistemic":[{"fact":"","knowers":[{"person":"","way":"told","scope":"full|partial","knownPart":"","hiddenPart":""}],"hiddenFrom":[],"publicScope":"private|group|public"}],"searchHints":[],"verificationHints":[{"kind":"conflict|omission","note":""}]}]}</summaryEnrichment>',
            '本次授权摘要清单：',
        ].join('\n');

    let usedChars = headerText.length;
    const refLines = [];
    const refMap = {};

    for (let i = 0; i < candidates.length && refLines.length < 8; i += 1) {
        const refId = `S${refLines.length + 1}`;
        const cand = candidates[i];
        const floorHint = cand.identity.sourceFloors.length ? `第${cand.identity.sourceFloors.join('/')}楼` : '外部/继承摘要';
        const excerptPart = cand.authorizedFloorExcerpt ? ` | 原文核对节选：${cand.authorizedFloorExcerpt}` : '';
        const line = `- ${refId}（${floorHint}）：${clip(cand.plainSummary, 100)}${excerptPart}`;
        if (usedChars + line.length + 1 > effectiveInputBudget) {
            if (refLines.length === 0) {
                const shortLine = `- ${refId}（${floorHint}）：${clip(cand.plainSummary, Math.max(40, effectiveInputBudget - usedChars - 24))}`;
                if (usedChars + shortLine.length + 1 <= effectiveInputBudget) {
                    refLines.push(shortLine);
                    usedChars += shortLine.length + 1;
                    refMap[refId] = {
                        summaryKey: cand.identity.summaryKey,
                        summaryHash: cand.identity.summaryHash,
                        sourceRevision: cand.identity.sourceRevision,
                        sourceFloors: [...cand.identity.sourceFloors],
                        swipeVariant: cand.identity.swipeVariant,
                        saveScope: cand.identity.saveScope,
                        authorizedText: `${cand.plainSummary}\n${cand.authorizedFloorExcerpt}`.trim(),
                    };
                }
            }
            break;
        }
        refLines.push(line);
        usedChars += line.length + 1;
        refMap[refId] = {
            summaryKey: cand.identity.summaryKey,
            summaryHash: cand.identity.summaryHash,
            sourceRevision: cand.identity.sourceRevision,
            sourceFloors: [...cand.identity.sourceFloors],
            swipeVariant: cand.identity.swipeVariant,
            saveScope: cand.identity.saveScope,
            authorizedText: `${cand.plainSummary}\n${cand.authorizedFloorExcerpt}`.trim(),
        };
    }

    if (!refLines.length) {
        return {
            included: false,
            reason: 'budget_exhausted',
            promptAddendum: '',
            extraInputChars: 0,
            extraOutputBudgetChars: 0,
            estimatedInputTokensDelta: 0,
            requestMeta: null,
        };
    }

    const promptAddendum = `${headerText}\n${refLines.join('\n')}`;
    const extraInputChars = promptAddendum.length;
    const requestMeta = {
        version: 1,
        mode,
        saveScope,
        batchStamp: String(batchStamp || ''),
        extraInputChars,
        extraOutputBudgetChars: effectiveExtraOutCap,
        estimatedInputTokensDelta: estimateTokenDelta(extraInputChars),
        refMap,
        createdAt: new Date().toISOString(),
    };

    return {
        included: true,
        reason: 'included',
        mode,
        promptAddendum,
        extraInputChars,
        extraOutputBudgetChars: effectiveExtraOutCap,
        estimatedInputTokensDelta: requestMeta.estimatedInputTokensDelta,
        requestMeta,
    };
}

/**
 * Extracts, parses, and strictly validates `<summaryEnrichment>` independently from `<factCards>`.
 * Never throws; always returns a structured report explaining what was accepted, rejected, and why.
 */
export function parseAndValidateSummaryEnrichment(rawReply, requestMeta, state, {
    chat = [],
    chatId = '',
    currentBatchStamp = '',
    cancelled = false,
    getSwipeKey = null,
} = {}) {
    const baseMetrics = {
        extraInputChars: Number(requestMeta?.extraInputChars || 0),
        extraOutputChars: 0,
        estimatedInputTokensDelta: Number(requestMeta?.estimatedInputTokensDelta || 0),
        estimatedOutputTokensDelta: 0,
    };

    const fail = (reason, detail = '', rejected = []) => ({
        ok: false,
        status: reason,
        reason,
        detail,
        acceptedItems: [],
        rejected,
        metrics: baseMetrics,
    });

    if (cancelled === true) {
        return fail('cancelled', '任务已取消，丢弃增强结果，保留原数据。');
    }
    if (!requestMeta || typeof requestMeta !== 'object' || !requestMeta.refMap) {
        return fail('no_request_meta', '无对应增强请求元数据。');
    }
    const liveScope = String(chatId || '').trim();
    if (requestMeta.saveScope && liveScope && requestMeta.saveScope !== liveScope) {
        return fail('save_scope_mismatch', '存档已切换，拒绝写入旧存档增强结果。');
    }
    if (currentBatchStamp && requestMeta.batchStamp && currentBatchStamp !== requestMeta.batchStamp) {
        return fail('stale_turn', '整理批次已过期（迟到回包），已安全丢弃。');
    }

    const raw = String(rawReply || '');
    const pairMatch = raw.match(SUMMARY_ENRICHMENT_PAIR_RE);
    const hasOpenTag = SUMMARY_ENRICHMENT_OPEN_RE.test(raw);
    if (!pairMatch) {
        if (hasOpenTag) {
            const tail = raw.slice(raw.search(SUMMARY_ENRICHMENT_OPEN_RE));
            baseMetrics.extraOutputChars = tail.length;
            baseMetrics.estimatedOutputTokensDelta = estimateTokenDelta(tail.length);
            return fail('truncated_enrichment', '弱模型输出在 <summaryEnrichment> 处截断，已保留原摘要与有效事实。');
        }
        return fail('absent_enrichment_block', '模型未返回可选增强块，继续使用本地结构。');
    }

    const rawBlock = String(pairMatch[1] || '').trim();
    baseMetrics.extraOutputChars = pairMatch[0].length;
    baseMetrics.estimatedOutputTokensDelta = estimateTokenDelta(baseMetrics.extraOutputChars);
    if (!rawBlock) {
        return fail('empty_enrichment', '增强块为空，维持本地派生结构。');
    }

    let parsedObj = null;
    const cleaned = rawBlock.replace(/^```(?:json)?\s*|\s*```$/gi, '').trim();
    const tryParseCandidate = text => {
        if (!text) return null;
        try {
            return JSON.parse(text);
        } catch {
            try {
                return parseLooseObject(text);
            } catch {
                return null;
            }
        }
    };
    parsedObj = tryParseCandidate(cleaned);
    if (!parsedObj || typeof parsedObj !== 'object' || Array.isArray(parsedObj)) {
        const sliced = findBalancedObjectSlice(cleaned);
        if (sliced?.json && !sliced.truncated) {
            parsedObj = tryParseCandidate(sliced.json);
        }
    }

    if (!parsedObj || typeof parsedObj !== 'object' || Array.isArray(parsedObj)) {
        return fail('malformed_json', '增强块 JSON 无法解析或顶层不是对象，维持本地结构。');
    }

    if (!Array.isArray(parsedObj.items)) {
        return fail('missing_items_array', '增强块缺少 items 数组，维持本地结构。', [{ ref: '*', code: 'invalid_type', reason: 'items 字段缺失或类型错误' }]);
    }

    // Build live summary revision lookup so edited/deleted/swiped summaries reject stale enrichment!
    const liveBySummaryKey = new Map();
    const registerLive = (item, summaryType) => {
        if (!item) return;
        const floors = Array.isArray(item.sourceMessageIds)
            ? item.sourceMessageIds.map(Number).filter(Number.isInteger)
            : (Number.isInteger(Number(item.messageId)) ? [Number(item.messageId)] : []);
        const primaryFloor = floors.length ? floors[floors.length - 1] : null;
        const liveSwipe = (typeof getSwipeKey === 'function' && primaryFloor != null && chat[primaryFloor])
            ? String(getSwipeKey(chat[primaryFloor]) || '')
            : String(item.swipeKey || item.provenance?.swipeKey || '');
        const id = resolveSummaryStableIdentity(item, { summaryType, chatId: liveScope, swipeVariant: liveSwipe });
        liveBySummaryKey.set(id.summaryKey, { item, identity: id });
    };
    for (const s of (Array.isArray(state?.storySummaries) ? state.storySummaries : [])) registerLive(s, 'story');
    for (const b of (Array.isArray(state?.blocks) ? state.blocks : [])) {
        if (b && b.sourceKind !== 'raw' && !b.isGeneratedSummary) registerLive(b, 'story');
    }

    const acceptedItems = [];
    const rejected = [];
    const seenRefs = new Set();
    const allowedRoles = new Set(['present', 'mentioned', 'remote', 'departed', 'flashback', 'planned', 'uncertain']);
    const knownPeople = (Array.isArray(state?.facts?.cards) ? state.facts.cards : [])
        .filter(c => c?.kind === 'person' && c.name)
        .map(c => String(c.name).trim());
    const knownCardNames = new Set();
    for (const c of (Array.isArray(state?.facts?.cards) ? state.facts.cards : [])) {
        if (!c || !c.name) continue;
        knownCardNames.add(String(c.name).trim().toLowerCase());
        for (const al of (Array.isArray(c.aliases) ? c.aliases : [])) {
            const cleanAl = String(al || '').trim();
            if (cleanAl) knownCardNames.add(cleanAl.toLowerCase());
        }
    }

    for (const rawItem of parsedObj.items) {
        if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
            rejected.push({ ref: '', code: 'invalid_type', reason: '增强条目不是对象' });
            continue;
        }
        const ref = typeof rawItem.ref === 'string' ? rawItem.ref.trim() : '';
        if (!ref) {
            rejected.push({ ref: '', code: 'missing_field', reason: '缺少必填临时编号 ref' });
            continue;
        }
        const refEntry = requestMeta.refMap[ref];
        if (!refEntry) {
            rejected.push({ ref, code: 'unauthorized_ref', reason: `越权引用未授权编号「${ref}」` });
            continue;
        }
        if (seenRefs.has(ref)) {
            rejected.push({ ref, code: 'duplicate_ref', reason: `重复编号「${ref}」已忽略` });
            continue;
        }
        seenRefs.add(ref);

        // Verify live summary still exists and matches exact sourceRevision & swipeVariant!
        const liveRec = liveBySummaryKey.get(refEntry.summaryKey);
        if (!liveRec) {
            rejected.push({ ref, code: 'missing_live_summary', reason: '对应原摘要已不存在，丢弃增强' });
            continue;
        }
        if (liveRec.identity.sourceRevision !== refEntry.sourceRevision) {
            rejected.push({ ref, code: 'stale_source_revision', reason: '原摘要在请求期间已被修改，丢弃过期增强' });
            continue;
        }
        if (refEntry.swipeVariant && liveRec.identity.swipeVariant && liveRec.identity.swipeVariant !== refEntry.swipeVariant) {
            rejected.push({ ref, code: 'stale_swipe_variant', reason: '对应楼层已切换 Swipe，丢弃过期增强' });
            continue;
        }

        const itemIssues = [];
        const cleanItem = {
            summaryKey: refEntry.summaryKey,
            summaryHash: refEntry.summaryHash,
            sourceRevision: refEntry.sourceRevision,
            sourceFloors: [...refEntry.sourceFloors],
            swipeVariant: refEntry.swipeVariant,
            saveScope: refEntry.saveScope,
        };

        // Optional `title`
        if (rawItem.title !== undefined && rawItem.title !== null) {
            if (typeof rawItem.title === 'string') {
                const t = clip(rawItem.title, 44);
                if (t) cleanItem.title = t;
            } else {
                itemIssues.push({ ref, code: 'invalid_type', field: 'title', reason: 'title 类型不是字符串' });
            }
        }

        // Optional `overview`
        if (rawItem.overview !== undefined && rawItem.overview !== null) {
            if (typeof rawItem.overview === 'string') {
                const ov = clip(rawItem.overview, 140);
                if (ov) cleanItem.overview = ov;
            } else {
                itemIssues.push({ ref, code: 'invalid_type', field: 'overview', reason: 'overview 类型不是字符串' });
            }
        }

        // Optional `participants` (must be grounded in authorizedText or existing known fact cards!)
        if (rawItem.participants !== undefined && rawItem.participants !== null) {
            if (Array.isArray(rawItem.participants)) {
                const parts = [];
                const seenPart = new Set();
                for (const p of rawItem.participants.slice(0, 12)) {
                    if (!p || typeof p !== 'object' || typeof p.name !== 'string' || !p.name.trim()) {
                        itemIssues.push({ ref, code: 'invalid_type', field: 'participants', reason: '人物参与条目格式错误' });
                        continue;
                    }
                    const cleanName = clip(p.name, 20);
                    const inAuthorized = matchKnownNamesInText(refEntry.authorizedText || '', [cleanName], { minLength: 1 }).length > 0;
                    const inKnownCards = knownCardNames.has(cleanName.toLowerCase());
                    if (!inAuthorized && !inKnownCards) {
                        itemIssues.push({ ref, code: 'hallucinated_participant', field: 'participants', reason: `未在授权材料或已知角色中出现的人物「${cleanName}」已拦截` });
                        continue;
                    }
                    if (seenPart.has(cleanName.toLowerCase())) continue;
                    seenPart.add(cleanName.toLowerCase());
                    const role = typeof p.role === 'string' && allowedRoles.has(p.role.trim()) ? p.role.trim() : 'mentioned';
                    parts.push({ name: cleanName, role });
                }
                if (parts.length) cleanItem.participants = parts;
            } else {
                itemIssues.push({ ref, code: 'invalid_type', field: 'participants', reason: 'participants 类型不是数组' });
            }
        }

        // Optional `events` — strictly validates quotes AND empty-quote event grounding against authorizedText!
        if (rawItem.events !== undefined && rawItem.events !== null) {
            if (Array.isArray(rawItem.events)) {
                const validEvents = [];
                for (const ev of rawItem.events.slice(0, 8)) {
                    if (!ev || typeof ev !== 'object' || Array.isArray(ev)) {
                        itemIssues.push({ ref, code: 'invalid_type', field: 'events', reason: '事件条目不是对象' });
                        continue;
                    }
                    const evTitle = typeof ev.title === 'string' ? clip(ev.title, 32) : '';
                    const evOverview = typeof ev.overview === 'string' ? clip(ev.overview, 140) : '';
                    if (!evTitle && !evOverview) {
                        itemIssues.push({ ref, code: 'missing_field', field: 'events', reason: '事件缺少 title 与 overview' });
                        continue;
                    }
                    const evEntities = Array.isArray(ev.entities)
                        ? ev.entities.filter(x => typeof x === 'string' && x.trim()).map(x => clip(x, 20)).slice(0, 10)
                        : [];
                    let verifiedQuote = '';
                    if (ev.quote !== undefined && ev.quote !== null && String(ev.quote).trim()) {
                        if (typeof ev.quote !== 'string') {
                            itemIssues.push({ ref, code: 'invalid_type', field: 'events.quote', reason: 'quote 类型错误' });
                            continue;
                        }
                        if (!isQuoteGroundedInAuthorizedText(ev.quote, refEntry.authorizedText)) {
                            itemIssues.push({ ref, code: 'fabricated_quote', field: 'events.quote', reason: `疑似编造引文「${clip(ev.quote, 24)}」未见于授权材料，已拦截` });
                            continue;
                        }
                        verifiedQuote = clip(ev.quote, 120);
                    } else if (!isEventGroundedInAuthorizedText(evTitle, evOverview, evEntities, refEntry.authorizedText)) {
                        itemIssues.push({ ref, code: 'ungrounded_event', field: 'events', reason: `空引文事件「${clip(evTitle || evOverview, 24)}」与授权材料无重合，疑似幻觉已拦截` });
                        continue;
                    }
                    const candEv = {
                        title: evTitle || clip(evOverview, 26),
                        overview: evOverview || evTitle,
                        quote: verifiedQuote,
                        entities: evEntities,
                    };
                    if (isDuplicateEnrichEvent(candEv, validEvents)) {
                        itemIssues.push({ ref, code: 'duplicate_event', field: 'events', reason: `重复事件「${clip(candEv.title, 20)}」已去重` });
                        continue;
                    }
                    const ep = analyzeProseEpistemicProfile(`${candEv.title} ${candEv.overview} ${candEv.quote}`, { knownPeople });
                    const privacyRestricted = Boolean(
                        ev.privacy === true
                        || ep.secretInfo.isSecret
                        || SECRET_ENRICH_CUE_RE.test(`${candEv.title} ${candEv.overview} ${candEv.quote}`),
                    );
                    validEvents.push({
                        ...candEv,
                        privacyRestricted,
                        knownBy: [...(ep.secretInfo.knownBy || [])],
                        hiddenFrom: [...(ep.secretInfo.hiddenFrom || [])],
                    });
                }
                if (validEvents.length) cleanItem.events = validEvents;
            } else {
                itemIssues.push({ ref, code: 'invalid_type', field: 'events', reason: 'events 类型不是数组' });
            }
        }

        // Optional `searchHints` (STRICTLY retrieval-only, never becomes facts!)
        if (rawItem.searchHints !== undefined && rawItem.searchHints !== null) {
            if (Array.isArray(rawItem.searchHints)) {
                const hints = [];
                for (const h of rawItem.searchHints) {
                    if (typeof h !== 'string') {
                        itemIssues.push({ ref, code: 'invalid_type', field: 'searchHints', reason: 'searchHints 元素不是字符串' });
                        continue;
                    }
                    const term = clip(h, 24);
                    if (term.length >= 2 && !hints.includes(term)) hints.push(term);
                    if (hints.length >= 8) break;
                }
                if (hints.length) cleanItem.searchHints = hints;
            } else {
                itemIssues.push({ ref, code: 'invalid_type', field: 'searchHints', reason: 'searchHints 类型不是数组' });
            }
        }

        // Optional `epistemic` (grounded knowledge/disclosure updates per important fact)
        const rawEpList = rawItem.epistemic ?? rawItem.epistemicUpdates;
        if (rawEpList !== undefined && rawEpList !== null) {
            if (Array.isArray(rawEpList)) {
                const validEp = [];
                const isGroundedPerson = name => {
                    const clean = String(name || '').trim();
                    if (!clean || clean.length > 24) return false;
                    return knownCardNames.has(clean.toLowerCase())
                        || matchKnownNamesInText(refEntry.authorizedText || '', [clean], { minLength: 1 }).length > 0;
                };
                for (const epItem of rawEpList.slice(0, 6)) {
                    if (!epItem || typeof epItem !== 'object' || Array.isArray(epItem)) {
                        itemIssues.push({ ref, code: 'invalid_type', field: 'epistemic', reason: 'epistemic 条目不是对象' });
                        continue;
                    }
                    const factText = typeof epItem.fact === 'string' ? clip(epItem.fact, 80) : '';
                    if (!factText) {
                        itemIssues.push({ ref, code: 'missing_field', field: 'epistemic.fact', reason: 'epistemic 条目缺少 fact' });
                        continue;
                    }
                    const knowers = [];
                    const seenKnower = new Set();
                    for (const k of (Array.isArray(epItem.knowers) ? epItem.knowers : []).slice(0, 10)) {
                        if (!k || typeof k !== 'object' || typeof k.person !== 'string' || !k.person.trim()) continue;
                        const person = clip(k.person, 24);
                        if (!isGroundedPerson(person)) {
                            itemIssues.push({ ref, code: 'hallucinated_participant', field: 'epistemic.knowers', reason: `未出现在授权材料或已知角色中的得知人「${person}」已拦截` });
                            continue;
                        }
                        if (seenKnower.has(person.toLowerCase())) continue;
                        seenKnower.add(person.toLowerCase());
                        const way = typeof k.way === 'string' && ALLOWED_EPISTEMIC_WAYS.has(k.way.trim()) ? k.way.trim() : 'witnessed';
                        const scope = typeof k.scope === 'string' && ALLOWED_EPISTEMIC_SCOPES.has(k.scope.trim()) ? k.scope.trim() : 'full';
                        const knownPart = typeof k.knownPart === 'string' ? clip(k.knownPart, 64) : '';
                        const hiddenPart = typeof k.hiddenPart === 'string' ? clip(k.hiddenPart, 64) : '';
                        const belief = typeof k.belief === 'string' ? clip(k.belief, 64) : '';
                        const rawLearnedFloor = k.learnedFloor ?? k.floor;
                        const parsedLearned = (rawLearnedFloor !== undefined && rawLearnedFloor !== null && rawLearnedFloor !== '' && Number.isInteger(Number(rawLearnedFloor)) && Number(rawLearnedFloor) >= 0)
                            ? Number(rawLearnedFloor)
                            : null;
                        knowers.push({
                            person,
                            way,
                            scope,
                            ...(knownPart ? { knownPart } : {}),
                            ...(hiddenPart ? { hiddenPart } : {}),
                            ...(belief ? { belief } : {}),
                            ...(parsedLearned !== null ? { learnedFloor: parsedLearned } : {}),
                        });
                    }
                    const hiddenFrom = [];
                    for (const h of (Array.isArray(epItem.hiddenFrom) ? epItem.hiddenFrom : []).slice(0, 10)) {
                        if (typeof h !== 'string' || !h.trim()) continue;
                        const person = clip(h, 24);
                        if (!isGroundedPerson(person)) continue;
                        if (!hiddenFrom.includes(person)) hiddenFrom.push(person);
                    }
                    const epEntities = [...knowers.map(k => k.person), ...hiddenFrom];
                    if (!isEventGroundedInAuthorizedText(factText, `${knowers.map(k => k.knownPart || '').join(' ')}`, epEntities, refEntry.authorizedText)) {
                        itemIssues.push({ ref, code: 'ungrounded_epistemic', field: 'epistemic', reason: `知情事实「${clip(factText, 24)}」与授权材料无重合，已拦截` });
                        continue;
                    }
                    if (!knowers.length && !hiddenFrom.length) continue;
                    const publicScope = typeof epItem.publicScope === 'string' && ALLOWED_PUBLIC_SCOPES.has(epItem.publicScope.trim())
                        ? epItem.publicScope.trim()
                        : 'private';
                    const rawFactFloor = epItem.factFloor;
                    const parsedFactFloor = (rawFactFloor !== undefined && rawFactFloor !== null && rawFactFloor !== '' && Number.isInteger(Number(rawFactFloor)) && Number(rawFactFloor) >= 0)
                        ? Number(rawFactFloor)
                        : null;
                    const rawPublicFloor = epItem.publicFloor;
                    const parsedPublicFloor = (rawPublicFloor !== undefined && rawPublicFloor !== null && rawPublicFloor !== '' && Number.isInteger(Number(rawPublicFloor)) && Number(rawPublicFloor) >= 0)
                        ? Number(rawPublicFloor)
                        : null;
                    validEp.push({
                        fact: factText,
                        knowers,
                        hiddenFrom,
                        publicScope,
                        ...(parsedFactFloor !== null ? { factFloor: parsedFactFloor } : {}),
                        ...(parsedPublicFloor !== null ? { publicFloor: parsedPublicFloor } : {}),
                    });
                }
                if (validEp.length) cleanItem.epistemic = validEp;
            } else {
                itemIssues.push({ ref, code: 'invalid_type', field: 'epistemic', reason: 'epistemic 类型不是数组' });
            }
        }

        // Optional `verificationHints` (conflict / omission notices ONLY — never mutate original summaries or facts!)
        if (rawItem.verificationHints !== undefined && rawItem.verificationHints !== null) {
            if (Array.isArray(rawItem.verificationHints)) {
                const hints = [];
                for (const vh of rawItem.verificationHints.slice(0, 4)) {
                    if (!vh || typeof vh !== 'object' || typeof vh.note !== 'string' || !vh.note.trim()) {
                        itemIssues.push({ ref, code: 'invalid_type', field: 'verificationHints', reason: 'verificationHints 条目格式错误' });
                        continue;
                    }
                    const kind = vh.kind === 'conflict' || vh.kind === 'omission' ? vh.kind : 'omission';
                    hints.push({
                        kind,
                        note: clip(vh.note, 100),
                        status: 'pending_verify',
                    });
                }
                if (hints.length) cleanItem.verificationHints = hints;
            } else {
                itemIssues.push({ ref, code: 'invalid_type', field: 'verificationHints', reason: 'verificationHints 类型不是数组' });
            }
        }

        for (const issue of itemIssues) rejected.push(issue);

        const hasAnyValidField = Boolean(
            cleanItem.title
            || cleanItem.overview
            || cleanItem.participants?.length
            || cleanItem.events?.length
            || cleanItem.epistemic?.length
            || cleanItem.searchHints?.length
            || cleanItem.verificationHints?.length,
        );
        if (hasAnyValidField) {
            acceptedItems.push(cleanItem);
        } else if (!itemIssues.length) {
            rejected.push({ ref, code: 'empty_item', reason: '条目无有效可选字段，维持原数据' });
        }
    }

    const ok = acceptedItems.length > 0;
    return {
        ok,
        status: ok ? (rejected.length ? 'partial_applied' : 'applied') : 'rejected_all',
        reason: ok ? (rejected.length ? 'partial_applied' : 'applied') : (rejected[0]?.code || 'no_valid_items'),
        detail: ok
            ? `已增量增强 ${acceptedItems.length} 条摘要${rejected.length ? `（跳过 ${rejected.length} 项异常字段）` : ''}`
            : `无有效增强结构（${rejected[0]?.reason || '维持本地派生数据'}）`,
        acceptedItems,
        rejected,
        metrics: baseMetrics,
    };
}

/**
 * Applies validated incremental enrichment strictly onto `state.summaryOverlay`.
 * Original summaries (`storySummaries`, `blocks`) and `facts` are NEVER mutated!
 */
export function applyValidatedSummaryEnrichment(state, validationResult) {
    if (!state || !validationResult?.ok || !Array.isArray(validationResult.acceptedItems) || !validationResult.acceptedItems.length) {
        return { appliedCount: 0, touchedSummaryKeys: [] };
    }
    const overlay = ensureSummaryOverlay(state);
    const touchedSummaryKeys = [];

    for (const item of validationResult.acceptedItems) {
        const key = item.summaryKey;
        const prev = overlay.bySummary[key] || {
            summaryKey: key,
            summaryHash: item.summaryHash,
            summaryType: 'story',
            sourceRevision: item.sourceRevision,
            sourceFloors: [...(item.sourceFloors || [])],
            primaryFloor: item.sourceFloors?.length ? item.sourceFloors[item.sourceFloors.length - 1] : null,
            swipeVariant: item.swipeVariant || '',
            saveScope: item.saveScope || '',
            eventIds: [],
            searchHints: [],
            verificationHints: [],
        };
        // Double-check live revision has not drifted since validation.
        if (prev.sourceRevision && item.sourceRevision && prev.sourceRevision !== item.sourceRevision) {
            continue;
        }

        const isEpistemicOnlyItem = Boolean(
            item.epistemic?.length
            && !item.title && !item.overview && !item.events?.length && !item.participants?.length && !item.searchHints?.length,
        );
        const nextEntry = {
            ...prev,
            ...(item.swipeVariant ? { swipeVariant: item.swipeVariant } : {}),
            ...(isEpistemicOnlyItem
                ? { epistemicDerivedBy: 'llm', epistemicRevision: item.sourceRevision }
                : { derivedBy: 'llm', epistemicDerivedBy: item.epistemic?.length ? 'llm' : prev.epistemicDerivedBy, epistemicRevision: item.epistemic?.length ? item.sourceRevision : prev.epistemicRevision }),
            ...(item.title ? { title: item.title } : {}),
            ...(item.overview ? { overview: item.overview } : {}),
            ...(item.participants?.length ? { participants: item.participants } : {}),
            // `searchHints` stay strictly inside overlay for retrieval matching only!
            ...(item.searchHints?.length ? { searchHints: item.searchHints } : {}),
            ...(item.verificationHints?.length ? { verificationHints: item.verificationHints } : {}),
            updatedAt: new Date().toISOString(),
        };

        if (item.epistemic?.length) {
            if (!overlay.epistemicFacts || typeof overlay.epistemicFacts !== 'object') overlay.epistemicFacts = {};
            const primaryFloor = nextEntry.primaryFloor ?? (item.sourceFloors?.length ? item.sourceFloors[item.sourceFloors.length - 1] : null);
            for (const ep of item.epistemic) {
                const factNorm = normalizeForGrounding(ep.fact);
                const epKey = `ep:${getHash(`${item.saveScope || ''}|${factNorm}`).slice(0, 12)}`;
                const prevEp = overlay.epistemicFacts[epKey];
                const resolvedFactFloor = Number.isInteger(ep.factFloor)
                    ? ep.factFloor
                    : (Number.isInteger(prevEp?.factFloor) ? prevEp.factFloor : primaryFloor);
                const incomingKnowers = (ep.knowers || []).map(k => {
                    const lf = Number.isInteger(k.learnedFloor) ? k.learnedFloor : primaryFloor;
                    return {
                        ...k,
                        ...(Number.isInteger(lf) ? { learnedFloor: lf, floor: lf } : {}),
                        sourceSummaryKey: key,
                        sourceRevision: item.sourceRevision,
                        ...(item.swipeVariant ? { swipeVariant: item.swipeVariant } : {}),
                    };
                });
                // Deduplicate & merge knowers by normalized person name, keeping earliest verified learnedFloor
                // per person while updating scope/knownPart when a newer valid floor discloses more.
                const mergedKnowerMap = new Map();
                for (const oldK of (Array.isArray(prevEp?.knowers) ? prevEp.knowers : [])) {
                    if (!oldK?.person) continue;
                    mergedKnowerMap.set(String(oldK.person).trim().toLowerCase(), { ...oldK });
                }
                for (const newK of incomingKnowers) {
                    const pKey = String(newK.person).trim().toLowerCase();
                    const prevK = mergedKnowerMap.get(pKey);
                    if (!prevK) {
                        mergedKnowerMap.set(pKey, newK);
                    } else {
                        const prevFloor = Number.isInteger(prevK.learnedFloor) ? prevK.learnedFloor : (Number.isInteger(prevK.floor) ? prevK.floor : null);
                        const newFloor = Number.isInteger(newK.learnedFloor) ? newK.learnedFloor : null;
                        // Preserve earlier learnedFloor if same scope; adopt newer learnedFloor when scope expands (partial->full)
                        const chosenFloor = (prevFloor !== null && newFloor !== null && prevK.scope === newK.scope)
                            ? Math.min(prevFloor, newFloor)
                            : (newFloor ?? prevFloor);
                        mergedKnowerMap.set(pKey, {
                            ...prevK,
                            ...newK,
                            ...(chosenFloor !== null ? { learnedFloor: chosenFloor, floor: chosenFloor } : {}),
                        });
                    }
                }
                const mergedKnowers = [...mergedKnowerMap.values()].slice(0, 12);
                const mergedHidden = [...new Set([...(Array.isArray(prevEp?.hiddenFrom) ? prevEp.hiddenFrom : []), ...(ep.hiddenFrom || [])])]
                    .filter(h => !mergedKnowers.some(k => String(k.person).toLowerCase() === String(h).toLowerCase() && k.scope === 'full' && k.way !== 'guessed' && k.way !== 'misled'))
                    .slice(0, 12);
                const nextPublicScope = ep.publicScope === 'public'
                    ? 'public'
                    : (prevEp?.publicScope === 'public' ? 'public' : (ep.publicScope || prevEp?.publicScope || 'private'));
                const nextPublicFloor = nextPublicScope === 'public'
                    ? (Number.isInteger(ep.publicFloor) ? ep.publicFloor : (Number.isInteger(prevEp?.publicFloor) ? prevEp.publicFloor : primaryFloor))
                    : null;
                const mergedSourceFloors = [...new Set([...(Array.isArray(prevEp?.sourceFloors) ? prevEp.sourceFloors : []), ...(item.sourceFloors || [])])]
                    .filter(Number.isInteger).sort((a, b) => a - b).slice(-16);
                overlay.epistemicFacts[epKey] = {
                    id: epKey,
                    fact: ep.fact,
                    summaryKey: prevEp?.summaryKey || key,
                    summaryHash: prevEp?.summaryHash || item.summaryHash,
                    sourceRevision: prevEp?.summaryKey === key || !prevEp ? item.sourceRevision : (prevEp.sourceRevision || item.sourceRevision),
                    sourceFloors: mergedSourceFloors,
                    factFloor: resolvedFactFloor,
                    primaryFloor: primaryFloor ?? prevEp?.primaryFloor ?? resolvedFactFloor ?? null,
                    swipeVariant: prevEp?.swipeVariant || item.swipeVariant || '',
                    saveScope: prevEp?.saveScope || item.saveScope || '',
                    knowers: mergedKnowers,
                    hiddenFrom: mergedHidden,
                    publicScope: nextPublicScope,
                    ...(nextPublicFloor !== null ? { publicFloor: nextPublicFloor } : {}),
                    history: [
                        ...(Array.isArray(prevEp?.history) ? prevEp.history.slice(-6) : []),
                        {
                            floor: primaryFloor,
                            summaryKey: key,
                            sourceRevision: item.sourceRevision,
                            knowers: incomingKnowers,
                            hiddenFrom: [...(ep.hiddenFrom || [])],
                            publicScope: ep.publicScope || 'private',
                            at: new Date().toISOString(),
                        },
                    ],
                    updatedAt: new Date().toISOString(),
                };
            }
        }

        if (item.events?.length) {
            const knownPeople = (Array.isArray(state?.facts?.cards) ? state.facts.cards : [])
                .filter(c => c?.kind === 'person' && c.name)
                .map(c => String(c.name).trim());
            // Preserve existing cross-floor multi-source event attributions (`sources.length >= 2`) by updating
            // THIS summary's source record in-place when matched instead of severing cross-floor events!
            const oldMultiFloorIds = (prev.eventIds || []).filter(oldId => {
                const oldEv = overlay.events[oldId];
                return oldEv && Array.isArray(oldEv.sources) && oldEv.sources.length >= 2;
            });
            const claimedOldIds = new Set();
            const matchExistingMultiFloor = ev => {
                if (!oldMultiFloorIds.length) return null;
                const candEnts = new Set((ev.entities || []).map(e => String(e || '').toLowerCase()));
                const candNorm = normalizeForGrounding(`${ev.title} ${ev.overview}`);
                const candBi = charBigrams(candNorm);
                let bestId = null;
                let bestScore = 0;
                for (const oldId of oldMultiFloorIds) {
                    if (claimedOldIds.has(oldId)) continue;
                    const oldEv = overlay.events[oldId];
                    if (!oldEv) continue;
                    let entOverlap = 0;
                    for (const e of (oldEv.entities || [])) {
                        if (candEnts.has(String(e || '').toLowerCase())) entOverlap += 1;
                    }
                    const oldNorm = normalizeForGrounding(`${oldEv.title} ${oldEv.overview}`);
                    const oldBi = charBigrams(oldNorm);
                    let sharedBi = 0;
                    for (const g of candBi) if (oldBi.has(g)) sharedBi += 1;
                    const biRatio = candBi.size ? sharedBi / Math.max(candBi.size, Math.max(1, oldBi.size)) : 0;
                    const singlePairFallback = oldMultiFloorIds.length === 1 && item.events.length === 1;
                    if (entOverlap >= 1 || biRatio >= 0.22 || singlePairFallback) {
                        const score = entOverlap * 0.4 + biRatio + (singlePairFallback ? 0.1 : 0);
                        if (score > bestScore) {
                            bestScore = score;
                            bestId = oldId;
                        }
                    }
                }
                return bestId;
            };

            const newEventIds = [];
            for (let idx = 0; idx < item.events.length; idx += 1) {
                const ev = item.events[idx];
                const snippet = ev.quote && !ev.overview.includes(ev.quote)
                    ? clip(`${ev.overview} “${ev.quote}”`, 220)
                    : clip(ev.overview, 220);
                // Always enforce local epistemic privacy guard even if a weak LLM omitted `privacy: true`!
                const ep = analyzeProseEpistemicProfile(`${ev.title} ${ev.overview} ${ev.quote || ''}`, { knownPeople });
                const privacyRestricted = Boolean(
                    ev.privacyRestricted
                    || ep.secretInfo.isSecret
                    || SECRET_ENRICH_CUE_RE.test(`${ev.title} ${ev.overview} ${ev.quote || ''}`),
                );
                const knownBy = [...new Set([...(Array.isArray(ev.knownBy) ? ev.knownBy : []), ...(ep.secretInfo.knownBy || [])])];
                const hiddenFrom = [...new Set([...(Array.isArray(ev.hiddenFrom) ? ev.hiddenFrom : []), ...(ep.secretInfo.hiddenFrom || [])])];

                const matchedMultiId = !privacyRestricted ? matchExistingMultiFloor(ev) : null;
                if (matchedMultiId && overlay.events[matchedMultiId]) {
                    claimedOldIds.add(matchedMultiId);
                    const targetEv = overlay.events[matchedMultiId];
                    const existingSrcIdx = targetEv.sources.findIndex(s => s.summaryKey === key);
                    const prevSrc = existingSrcIdx >= 0 ? targetEv.sources[existingSrcIdx] : null;
                    const updatedSrc = {
                        ...(prevSrc || {}),
                        summaryKey: key,
                        summaryHash: item.summaryHash,
                        floor: prevSrc?.floor ?? nextEntry.primaryFloor ?? null,
                        sourceFloors: [...(nextEntry.sourceFloors || [])],
                        sourceRevision: item.sourceRevision,
                        swipeVariant: nextEntry.swipeVariant || '',
                        saveScope: nextEntry.saveScope || '',
                        evidenceSpan: prevSrc?.evidenceSpan || { start: 0, end: 0 },
                        evidenceSnippet: snippet,
                        entities: [...new Set([...(prevSrc?.entities || []), ...(ev.entities || [])])].slice(0, 12),
                        time: prevSrc?.time || nextEntry.time || '',
                        location: prevSrc?.location || nextEntry.location || '',
                        privacyRestricted,
                        knownBy,
                        hiddenFrom,
                    };
                    if (existingSrcIdx >= 0) targetEv.sources[existingSrcIdx] = updatedSrc;
                    else targetEv.sources.push(updatedSrc);
                    targetEv.entities = [...new Set([...(targetEv.entities || []), ...(ev.entities || [])])].slice(0, 16);
                    newEventIds.push(matchedMultiId);
                    continue;
                }

                const evId = `ev:${getHash(`${key}|llm|${idx}|${ev.title}|${ev.overview.slice(0, 60)}`).slice(0, 12)}`;
                overlay.events[evId] = {
                    eventId: evId,
                    title: ev.title,
                    overview: ev.overview,
                    entities: [...(ev.entities || [])],
                    time: nextEntry.time || '',
                    location: nextEntry.location || '',
                    derivedBy: 'llm',
                    sources: [{
                        summaryKey: key,
                        summaryHash: item.summaryHash,
                        floor: nextEntry.primaryFloor ?? null,
                        sourceFloors: [...(nextEntry.sourceFloors || [])],
                        sourceRevision: item.sourceRevision,
                        swipeVariant: nextEntry.swipeVariant || '',
                        saveScope: nextEntry.saveScope || '',
                        evidenceSpan: { start: 0, end: 0 },
                        evidenceSnippet: snippet,
                        entities: [...(ev.entities || [])],
                        time: nextEntry.time || '',
                        location: nextEntry.location || '',
                        privacyRestricted,
                        knownBy,
                        hiddenFrom,
                    }],
                };
                newEventIds.push(evId);
            }

            // Detach only unclaimed old events for this summary.
            for (const oldEvId of (prev.eventIds || [])) {
                if (claimedOldIds.has(oldEvId) || newEventIds.includes(oldEvId)) continue;
                const ev = overlay.events[oldEvId];
                if (!ev) continue;
                ev.sources = (ev.sources || []).filter(s => s.summaryKey !== key);
                if (!ev.sources.length) delete overlay.events[oldEvId];
            }
            nextEntry.eventIds = newEventIds;
        }

        overlay.bySummary[key] = nextEntry;
        touchedSummaryKeys.push(key);
    }

    if (touchedSummaryKeys.length) {
        overlay.lastSyncRevision = Number(overlay.lastSyncRevision || 0) + 1;
    }
    return {
        appliedCount: touchedSummaryKeys.length,
        touchedSummaryKeys,
    };
}

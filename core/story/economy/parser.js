/**
 * Phase D — Safe Structured Inline Settlement Block Parser, Prose Modality Classifier, and Cleaner.
 *
 * Pure module: zero DOM, zero network, zero regex lookbehinds.
 * - Handles streaming half-blocks (unclosed tags ignored until finalized).
 * - Handles duplicate blocks, malformed/truncated JSON (records MALFORMED_PAYLOAD pending, NEVER zeroes balances).
 * - Strips model-supplied `scope`, `source`, `authority`, `status` fields so local code always owns provenance.
 * - Classifies free-prose modality (dream / quote / cancelled / hypothetical / question) so non-factual
 *   text NEVER settles balances or inventory.
 */

import { hasDangerousKeys, parseSafeNonNegInt, parseSafePositiveInt, sanitizePlainObject } from './schema.js';

const INLINE_ECONOMY_BLOCK_RE = /<(economyEvents|storySettlement)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi;
const INLINE_ECONOMY_UNCLOSED_OPEN_RE = /<(economyEvents|storySettlement)\b[^>]*>[\s\S]*$/i;

const OOC_PREFIX_RE = /^\s*(?:[\(\[（【]+\s*(?:ooc\b|场外)|(?:ooc|场外)\s*[:：]|\/\/\s*(?:ooc\b|场外))/i;
const DREAM_RE = /(?:梦中|梦里|在梦里|做梦|梦境|幻觉|幻象|恍惚梦见|梦见)/;
const CANCELLED_RE = /(?:临时取消|取消了|取消购买|作罢|放弃购买|放弃了|决定不买|决定不喝|没有买|没买下|没买|没喝|没付钱|收回了手|退回了|算了不买|打消了念头|改主意不买|并未购买|没有购买|并未喝|没饮)/;
const QUOTE_RE = /(?:报价|标价|开价|问价|定价|叫价|售价为|卖价|多少钱|几枚金币|几文|怎么卖)/;
const HYPOTHETICAL_RE = /(?:如果|要是|假如|倘若|打算|想要买|想买|准备买|准备喝|计划买|也许会买|或许买|希望买|要是有钱就|要是能买)/;
const QUESTION_RE = /(?:能不能|可不可以|能否|够不够|买得起吗|可以[^，,。！？!?\n]{0,16}吗|能[^，,。！？!?\n]{0,16}(?:买|购|喝|换|借|用)[^，,。！？!?\n]{0,12}吗|行不行|吗[？?]?$|[？?]\s*$)/;
const FINALIZED_PURCHASE_RE = /(?:买下了?|购买了?|买了|成交|付清|付了.{0,12}(?:买|购))/;
const FINALIZED_CONSUME_RE = /(?:喝了|喝下|喝掉|饮下|饮尽|服下|服用|用掉了?|消耗了?)/;

const CN_DIGIT_MAP = { 零: 0, 〇: 0, 一: 1, 两: 2, 俩: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

function parseSmallCountToken(raw) {
    const s = String(raw || '').trim();
    if (!s) return null;
    if (/^\d+$/.test(s)) return parseSafePositiveInt(s);
    if (Object.prototype.hasOwnProperty.call(CN_DIGIT_MAP, s)) {
        const v = CN_DIGIT_MAP[s];
        return v > 0 ? v : null;
    }
    const tens = s.match(/^([一二三四五六七八九])?十([一二三四五六七八九])?$/);
    if (tens) {
        const hi = tens[1] ? CN_DIGIT_MAP[tens[1]] : 1;
        const lo = tens[2] ? CN_DIGIT_MAP[tens[2]] : 0;
        const n = hi * 10 + lo;
        return n > 0 ? n : null;
    }
    return null;
}

/**
 * Strips completed (and optional trailing unclosed) inline economy settlement blocks from prose
 * so they never pollute rendered text, TTS audio, summaries, or downstream fact extraction.
 */
export function stripEconomyBlocks(text = '', { stripUnclosed = false } = {}) {
    let out = String(text || '');
    if (!out) return '';
    out = out.replace(/(?:[ \t]*\r?\n)?<(economyEvents|storySettlement)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
    if (stripUnclosed) {
        out = out.replace(/(?:[ \t]*\r?\n)?<(economyEvents|storySettlement)\b[^>]*>[\s\S]*$/i, '');
    }
    return out.trim();
}

/**
 * Detects whether text contains an unclosed (streaming half-packet) settlement block.
 */
export function hasUnclosedEconomyBlock(text = '') {
    const strippedCompleted = String(text || '').replace(INLINE_ECONOMY_BLOCK_RE, '');
    return INLINE_ECONOMY_UNCLOSED_OPEN_RE.test(strippedCompleted);
}

/**
 * Parses all finalized `<economyEvents>...</economyEvents>` / `<storySettlement>...</storySettlement>`
 * blocks in a floor.
 * - Never trusts model-provided `scope`, `source`, `authority`, `status`, or `opKey`.
 * - Deduplicates repeated identical blocks inside the same message by operation slot.
 * - Returns `{ proposals, issues, hasBlocks, hasUnclosed }`; malformed JSON yields a `MALFORMED_PAYLOAD`
 *   issue without throwing or corrupting existing balances.
 */
export function parseInlineEconomyBlocks(text = '') {
    const src = String(text || '');
    const proposals = [];
    const issues = [];
    const hasUnclosed = hasUnclosedEconomyBlock(src);
    let blockCount = 0;
    const seenOpFingerprints = new Set();

    for (const match of src.matchAll(INLINE_ECONOMY_BLOCK_RE)) {
        blockCount += 1;
        const rawBody = String(match[2] || '').trim()
            .replace(/^```(?:json)?\s*/i, '')
            .replace(/\s*```$/i, '')
            .trim();
        if (!rawBody) {
            issues.push({
                code: 'MALFORMED_PAYLOAD',
                reason: `第 ${blockCount} 个结构化结算块内容为空`,
                suggestion: '原有余额保持不变；可检查模型输出格式后手动补录。',
                excerpt: '',
            });
            continue;
        }
        let parsed = null;
        try {
            parsed = JSON.parse(rawBody);
        } catch (error) {
            issues.push({
                code: 'MALFORMED_PAYLOAD',
                reason: `第 ${blockCount} 个结构化结算块 JSON 损坏，已忽略本次解析（未清零或改动已有资产）`,
                suggestion: '请核对原文后手动确认或修正，无需重做历史。',
                excerpt: rawBody.slice(0, 140),
            });
            continue;
        }
        if (!parsed || typeof parsed !== 'object' || hasDangerousKeys(parsed)) {
            issues.push({
                code: 'MALFORMED_PAYLOAD',
                reason: `第 ${blockCount} 个结构化结算块结构非法或包含危险键`,
                suggestion: '已安全忽略，原有资产未受影响。',
                excerpt: rawBody.slice(0, 140),
            });
            continue;
        }
        const list = Array.isArray(parsed)
            ? parsed
            : (Array.isArray(parsed.events) ? parsed.events : (parsed.action ? [parsed] : null));
        if (!list) {
            issues.push({
                code: 'MALFORMED_PAYLOAD',
                reason: `第 ${blockCount} 个结构化结算块缺少 events 数组或 action 字段`,
                suggestion: '已忽略并保留原余额。',
                excerpt: rawBody.slice(0, 140),
            });
            continue;
        }

        for (let idx = 0; idx < list.length; idx += 1) {
            const item = list[idx];
            if (!item || typeof item !== 'object' || Array.isArray(item) || hasDangerousKeys(item)) {
                issues.push({
                    code: 'MALFORMED_PAYLOAD',
                    reason: `结算块 #${blockCount} 第 ${idx + 1} 条事件结构无效`,
                    suggestion: '该条目已进入待核实，不影响已有余额。',
                    excerpt: JSON.stringify(item ?? null).slice(0, 120),
                });
                continue;
            }
            const cleanItem = sanitizePlainObject(item);
            // Strip any model-forged authority/provenance & privileged bypass fields (P0-1)!
            delete cleanItem.scope;
            delete cleanItem.source;
            delete cleanItem.authority;
            delete cleanItem.status;
            delete cleanItem.opKey;
            delete cleanItem.slotKey;
            delete cleanItem.overrideLock;
            delete cleanItem.allowDowngrade;
            delete cleanItem.overwriteNames;
            delete cleanItem.force;
            delete cleanItem.bypassLock;
            const cleanArgs = cleanItem.args && typeof cleanItem.args === 'object' && !Array.isArray(cleanItem.args)
                ? { ...cleanItem.args }
                : {};
            delete cleanArgs.overrideLock;
            delete cleanArgs.allowDowngrade;
            delete cleanArgs.overwriteNames;
            delete cleanArgs.force;
            delete cleanArgs.bypassLock;

            const operation = typeof cleanItem.operation === 'string' && cleanItem.operation.trim()
                ? cleanItem.operation.trim().slice(0, 64)
                : `inline-${blockCount}-${idx + 1}`;

            // Deduplicate identical repeated blocks emitted twice in the same assistant reply
            const dedupSig = cleanItem.operation
                ? `op:${operation}`
                : `body:${cleanItem.action || ''}|${JSON.stringify(cleanArgs)}`;
            if (seenOpFingerprints.has(dedupSig) && blockCount > 1) continue;
            seenOpFingerprints.add(dedupSig);

            const prosePrefixIsOoc = OOC_PREFIX_RE.test(stripEconomyBlocks(src, { stripUnclosed: true }));
            proposals.push({
                operation,
                actor: cleanItem.actor,
                action: cleanItem.action,
                args: cleanArgs,
                narrativeContext: prosePrefixIsOoc ? 'ooc' : (cleanItem.narrativeContext || 'current'),
                origin: 'inline_proposal',
            });
        }
    }

    if (hasUnclosed) {
        issues.push({
            code: 'INCOMPLETE_STREAM_BLOCK',
            reason: '检测到未闭合的结构化结算标签（可能流式截断），已跳过未闭合片段并保留原资产',
            suggestion: '等待回复完整或补全标签后再处理。',
            excerpt: '',
        });
    }

    return {
        proposals,
        issues,
        hasBlocks: blockCount > 0,
        hasUnclosed,
    };
}

/**
 * Classifies narrative modality of a prose snippet BEFORE attempting any economy extraction.
 * Guarantees dreams, quotes, cancellations, hypotheticals, and questions NEVER auto-settle (`D-08`).
 */
export function classifyProseEconomyModality(text = '') {
    const clean = stripEconomyBlocks(text, { stripUnclosed: true }).replace(/\s+/g, ' ').trim();
    if (!clean) return 'current';
    if (OOC_PREFIX_RE.test(clean)) return 'ooc';
    if (DREAM_RE.test(clean)) return 'dream';
    if (CANCELLED_RE.test(clean)) return 'cancelled';
    if (QUESTION_RE.test(clean)) return 'question';
    if (HYPOTHETICAL_RE.test(clean) && !FINALIZED_PURCHASE_RE.test(clean) && !FINALIZED_CONSUME_RE.test(clean)) {
        return 'hypothetical';
    }
    if (QUOTE_RE.test(clean) && !FINALIZED_PURCHASE_RE.test(clean)) {
        return 'quote';
    }
    return 'current';
}

/**
 * Conservative free-prose economy candidate detector.
 * - Never auto-settles ambiguous, dream, quote, cancelled, hypothetical, or question prose.
 * - Produces structured candidates marked with `narrativeContext` so non-factual inputs produce
 *   visible ignored/pending reasons without touching balances.
 */
export function extractProseEconomyCandidates(text = '', { actor = 'me', defaultCurrency = '金币' } = {}) {
    const clean = stripEconomyBlocks(text, { stripUnclosed: true }).trim();
    if (!clean) return [];
    const clauses = (clean.match(/[^。！？!?\n]+[。！？!?]?/g) || [])
        .map(s => s.trim())
        .filter(Boolean);
    const out = [];
    let idx = 0;

    for (const sentence of clauses) {
        const modality = classifyProseEconomyModality(sentence);
        const mentionsMoneyOrTrade = /(?:购买|买下|买了|买药|买|花(?:了|费)|单价|金币|银币|铜币|喝(?:了|下|掉)|饮下|用掉|消耗|药水|报价|买得起)/.test(sentence);
        if (!mentionsMoneyOrTrade) continue;

        // If non-factual modality was detected, emit an explicit non-factual candidate so audit/pending can record WHY it was not settled!
        if (modality !== 'current') {
            idx += 1;
            out.push({
                operation: `prose-nonfactual-${idx}`,
                actor,
                action: 'purchase',
                args: { excerpt: sentence.slice(0, 120) },
                narrativeContext: modality,
                origin: 'prose_candidate',
                excerpt: sentence.slice(0, 120),
            });
            continue;
        }

        // Pattern A: clear purchase with count & unit price or total price
        // e.g. "买下两瓶治疗药水，单价15金币" / "花30金币买了两瓶药水"
        const buyMatch = sentence.match(/(?:买下了?|购买了?|买了)\s*([0-9]+|[一二两俩三四五六七八九十]+)\s*(?:瓶|个|件|份|把|张|支)?\s*([\u4e00-\u9fffA-Za-z0-9_-]{1,20})/);
        if (buyMatch) {
            const count = parseSmallCountToken(buyMatch[1]);
            const itemName = String(buyMatch[2] || '').replace(/(?:花|付|单价|共|每|用).*$/, '').trim();
            const unitPriceMatch = sentence.match(/(?:单价|每(?:瓶|个|件|份))\s*(\d+)\s*(金币|银币|铜币|金|银|铜|元)?/);
            const totalPriceMatch = sentence.match(/(?:花(?:了|费)?|付(?:了)?|共(?:计)?|支付(?:了)?)\s*(\d+)\s*(金币|银币|铜币|金|银|铜|元)/);
            let unitPrice = null;
            let currency = defaultCurrency;
            if (unitPriceMatch) {
                unitPrice = parseSafeNonNegInt(unitPriceMatch[1]);
                if (unitPriceMatch[2]) currency = unitPriceMatch[2];
            } else if (totalPriceMatch && count && count > 0) {
                const total = parseSafeNonNegInt(totalPriceMatch[1]);
                if (total !== null && total % count === 0) {
                    unitPrice = total / count;
                    currency = totalPriceMatch[2];
                }
            }
            if (itemName && count) {
                idx += 1;
                out.push({
                    operation: `prose-purchase-${idx}`,
                    actor,
                    action: 'purchase',
                    args: {
                        item: itemName,
                        count,
                        ...(unitPrice !== null ? { unitPrice } : {}),
                        currency,
                    },
                    narrativeContext: 'current',
                    origin: 'prose_candidate',
                    excerpt: sentence.slice(0, 120),
                });
                continue;
            }
        }

        // Pattern B: clear consumption
        // e.g. "喝了一瓶药水" / "饮下1瓶治疗药水"
        const consumeMatch = sentence.match(/(?:喝了|喝下|喝掉|饮下|服下|用掉了?|消耗了?)\s*([0-9]+|[一二两俩三四五六七八九十]+)\s*(?:瓶|个|件|份|支)?\s*([\u4e00-\u9fffA-Za-z0-9_-]{1,20})/);
        if (consumeMatch) {
            const count = parseSmallCountToken(consumeMatch[1]);
            const itemName = String(consumeMatch[2] || '').trim();
            if (itemName && count) {
                idx += 1;
                out.push({
                    operation: `prose-consume-${idx}`,
                    actor,
                    action: 'consume',
                    args: { item: itemName, count },
                    narrativeContext: 'current',
                    origin: 'prose_candidate',
                    excerpt: sentence.slice(0, 120),
                });
            }
        }
    }

    return out;
}

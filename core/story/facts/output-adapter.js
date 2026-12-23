/**
 * Unified Model Output Adapter for 整理事实 & 深度对账.
 *
 * Pipeline:
 * 1. API response normalization (reuses shared/model-answer.js)
 * 2. Final answer extraction & deterministic syntax recovery (reuses parser.js + shared/loose-json.js)
 * 3. Deterministic structural normalization with full repair audit trail
 * 4. Operation-unit decomposition & per-operation validation
 * 5. Cross-operation dependency analysis
 * 6. Strict canonical internal plan + quarantined operations (never silently drops questionable ops)
 */
import { findBalancedObjectSlice, hasUnclosedReasoningBlock, parseLooseObject, stripHtmlCommentShell, stripReasoningBlocks } from '../shared/loose-json.js';
import { modelAnswer } from '../shared/model-answer.js';
import { factFields, findCard, findCards, normalizeConfidence, normalizeName } from './model.js';
import {
    ARRAY_TOP_LEVEL_KEYS,
    CARD_ALLOWED_TOP_KEYS,
    CARD_COMPAT_TOP_KEYS,
    CONFLICT_NAME_ALIASES,
    CONFLICT_SAYS_ALIASES,
    CONFLICT_SPECIAL_FIELDS,
    KIND_GROUP,
    MERGE_FROM_ALIASES,
    MERGE_INTO_ALIASES,
    PLACEHOLDER_CARD_NAME_RE,
    REFLECTION_IGNORABLE_META_KEYS,
    REFLECTION_KEYS,
    RELATION_REL_ALIASES,
    RELATION_TARGET_ALIASES,
    RESOLVE_REASON_ALIASES,
    TOP_LEVEL_IGNORABLE_META_KEYS,
    TOP_LEVEL_KEYS,
    isCardReadonlyMetadataKey,
    isValidFieldForKind,
    normalizeCompatMode,
    normalizeKind,
    normalizeThreadStatusValue,
    normalizeVerdict,
    parseStrictFloorInt,
} from './protocol.js';

const isRecord = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));

function makeOutputLimitError() {
    const error = new Error('模型的回复在中途断了，多半是到了输出上限；本次没有改动任何卡片。这批不再自动重试，可以点“整理事实”把它减半，模型带思考的话先关掉思考。');
    error.code = 'output_limit';
    error.stage = 'parse';
    return error;
}

function makeParseError(code, message) {
    return Object.assign(new Error(message), {
        code,
        stage: code === 'invalid_fields' || code === 'empty_update' || code === 'needs_review' ? 'validation' : 'parse',
    });
}

// Only normalize fullwidth JSON delimiters outside quoted data. Keep original for diagnostics and review.
function normalizeOuterPunctuation(text) {
    const map = { '｛': '{', '｝': '}', '［': '[', '］': ']', '：': ':', '，': ',' };
    let out = '';
    let quote = '';
    for (let i = 0; i < text.length; ++i) {
        const ch = text[i];
        if (quote) {
            if (ch === '\\' && i + 1 < text.length) { out += ch + text[++i]; continue; }
            out += ch === '”' && quote === '”' ? '"' : ch;
            if (ch === quote) quote = '';
        } else {
            if (ch === '"' || ch === "'" || ch === '“') quote = ch === '“' ? '”' : ch;
            out += ch === '“' ? '"' : map[ch] || ch;
        }
    }
    return out;
}

const NO_CHANGE_TAG_BODY_RE = /^(?:[（(]?\s*(?:无|无变化|没有变化|无需更新|没有需要更新的内容?|暂无变化|暂无更新|未发现变化|none|null|no\s*changes?)\s*[）)]?[。.!！]*)$/i;

export function extractFactCardsBlock(raw, diagnostic = {}, { mode = 'smart' } = {}) {
    const compatMode = normalizeCompatMode(mode);
    const strict = compatMode === 'strict';
    const source = modelAnswer(raw);
    if (hasUnclosedReasoningBlock(source)) throw makeOutputLimitError();
    const final = stripReasoningBlocks(source)
        .replace(/<summaryEnrichment\b[^>]*>[\s\S]*?(?:<\/summaryEnrichment\s*>|$)/gi, ' ')
        .trim();
    if (!final) throw makeParseError('reasoning_only', '模型只返回了思考，没有最终回答。');
    const tagPairRe = strict
        ? /<(factCards)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi
        : /<(fact[-_]?cards?)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi;
    const tagUnclosedRe = strict ? /<\/?factCards\b/i : /<\/?fact[-_]?cards?\b/i;
    const tagNestedRe = strict ? /<factCards\b/i : /<fact[-_]?cards?\b/i;
    const matchedBlocks = [];
    let hadExplicitEmptyTag = false;
    let usedVariantTag = false;
    const outside = final.replace(tagPairRe, (_, tagName, body, offset) => {
        const trimmed = String(body || '').trim();
        const isExample = /(?:示例|样例|example)\s*[:：]?\s*$/i.test(final.slice(0, offset));
        if (!/^factCards$/i.test(tagName)) usedVariantTag = true;
        if (!trimmed || (!strict && NO_CHANGE_TAG_BODY_RE.test(trimmed))) {
            if (!isExample) hadExplicitEmptyTag = true;
            return ' ';
        }
        matchedBlocks.push({ body, isExample });
        return ' ';
    });
    const realBlocks = matchedBlocks.filter(item => !item.isExample);
    const keptSingleExample = !strict && !realBlocks.length && matchedBlocks.length === 1;
    const blocks = realBlocks.length
        ? realBlocks.map(item => item.body)
        : keptSingleExample
            ? [matchedBlocks[0].body]
            : [];
    if (tagUnclosedRe.test(outside) || blocks.some(s => tagNestedRe.test(s))) throw makeOutputLimitError();
    if (!strict && !blocks.length && hadExplicitEmptyTag && !/[｛{]/.test(outside)) {
        diagnostic.candidates = 1;
        diagnostic.recovery = [usedVariantTag && '兼容变体标签', '空标签按无变化处理'].filter(Boolean);
        diagnostic.syntaxRepairs = [
            ...(usedVariantTag ? [{ stage: 'syntax', path: '$', from: '变体标签', to: '<factCards>', reason: '兼容常见标签写法' }] : []),
            { stage: 'syntax', path: '$', from: '<factCards></factCards>', to: '{"cards":[],"noChange":true}', reason: '显式空标签或无变化声明按无变化处理' },
        ];
        return '{"cards":[],"noChange":true}';
    }
    const ambiguous = () => makeParseError('ambiguous_json', '回答含有多份或不明确的 JSON，未选择其中任何一份。');
    diagnostic.candidates = blocks.length || Number(/[｛{]/.test(outside));
    if (blocks.length > 1 || (blocks.length && /[｛{]/.test(outside))) throw ambiguous();
    const body = stripHtmlCommentShell((blocks[0] || outside).trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''));
    if (/^\s*[［\[]/.test(body)) throw makeParseError('invalid_structure', '事实整理需要一个 JSON 对象，收到了数组。');
    const text = strict ? body : normalizeOuterPunctuation(body);
    const extracted = findBalancedObjectSlice(text);
    if (extracted.truncated) throw makeOutputLimitError();
    if (!extracted.json) {
        if (/抱歉|无法协助|不能提供|I (?:cannot|can't)/i.test(final)) throw makeParseError('refusal', '模型拒绝了本次事实整理。');
        const flat = final.replace(/\s+/g, ' ').trim();
        const preview = flat.slice(0, 60);
        if (preview) diagnostic.preview = preview;
        const hint = preview
            ? `（模型实际回复：「${preview}${flat.length > 60 ? '…' : ''}」；可在「请求日志」查看完整原文）`
            : '';
        throw makeParseError('missing_json', `没有找到 <factCards> 里的 JSON 内容${hint}。`);
    }
    const tail = text.slice(extracted.end).trim();
    const hasTrailingBrace = tail.includes('}') && /^[}\s]+$/.test(tail);
    if (tail.includes('{') || /[\[\]]/.test(tail) || (tail.includes('}') && (!hasTrailingBrace || strict))) {
        diagnostic.candidates += Number(tail.includes('{'));
        throw ambiguous();
    }
    diagnostic.recovery = [
        usedVariantTag && '兼容变体标签',
        keptSingleExample && '保留带示例前缀的唯一块',
        text !== body && '全角标点',
        hasTrailingBrace && '忽略末尾孤立右括号',
    ].filter(Boolean);
    diagnostic.syntaxRepairs = [
        ...(usedVariantTag ? [{ stage: 'syntax', path: '$', from: '变体标签', to: '<factCards>', reason: '兼容常见标签写法' }] : []),
        ...(keptSingleExample ? [{ stage: 'syntax', path: '$', from: '示例前缀块', to: '唯一事实块', reason: '仅有一个结果块时不按示例误过滤' }] : []),
        ...(text !== body ? [{ stage: 'syntax', path: '$', from: '全角JSON标点', to: '半角JSON标点', reason: '规范化引号外全角标点' }] : []),
        ...(hasTrailingBrace ? [{ stage: 'syntax', path: '$', from: tail, to: '', reason: '忽略完整 JSON 对象末尾孤立右括号' }] : []),
    ];
    return extracted.json;
}

function extractFloorsFromProse(str) {
    const found = [];
    for (const m of String(str || '').matchAll(/第\s*(\d{1,6})\s*楼/g)) {
        const n = Number(m[1]);
        if (Number.isInteger(n) && n >= 0 && !found.includes(n)) found.push(n);
    }
    for (const m of String(str || '').matchAll(/(?:^|[^\w])#(\d{1,6})(?!\d)/g)) {
        const n = Number(m[1]);
        if (Number.isInteger(n) && n >= 0 && !found.includes(n)) found.push(n);
    }
    return found;
}

function normalizeReflectionEvidenceEntry(rawItem, path, { strict = false } = {}) {
    if (rawItem == null) return { empty: true };
    const repairs = [];
    const floors = [];
    let quote = '';
    const pushFloor = (val, floorPath) => {
        const parsed = parseStrictFloorInt(val, { strict });
        if (!parsed) return false;
        if (parsed.coerced) {
            repairs.push({ stage: 'structure', path: floorPath, from: String(val), to: String(parsed.value), reason: '规范化字符串楼层为整数' });
        }
        if (!floors.includes(parsed.value)) floors.push(parsed.value);
        return true;
    };
    if (typeof rawItem === 'number') {
        if (!pushFloor(rawItem, path)) return { ok: false, reason: `反思证据楼层「${rawItem}」无效` };
    } else if (typeof rawItem === 'string') {
        const trimmed = rawItem.trim();
        if (!trimmed) return { empty: true };
        const direct = parseStrictFloorInt(trimmed, { strict });
        if (direct) {
            pushFloor(trimmed, path);
        } else if (!strict) {
            for (const fl of extractFloorsFromProse(trimmed)) {
                if (!floors.includes(fl)) floors.push(fl);
            }
            if (!floors.length) return { ok: false, reason: `反思证据「${trimmed.slice(0, 32)}」缺少有效楼层号` };
            quote = trimmed.slice(0, 64);
            repairs.push({ stage: 'structure', path, from: trimmed.slice(0, 32), to: `floors:[${floors.join(',')}]`, reason: '从反思证据文本提取楼层号' });
        } else {
            return { ok: false, reason: `严格模式下反思证据「${trimmed.slice(0, 32)}」需使用对象或整数楼层` };
        }
    } else if (Array.isArray(rawItem)) {
        if (!rawItem.length) return { empty: true };
        for (let idx = 0; idx < rawItem.length; idx++) {
            if (!pushFloor(rawItem[idx], `${path}[${idx}]`)) {
                return { ok: false, reason: `反思证据楼层数组包含无效项「${String(rawItem[idx])}」` };
            }
        }
    } else if (isRecord(rawItem)) {
        const keys = Object.keys(rawItem);
        if (!keys.length) return { empty: true };
        const allowedKeys = new Set(['floor', 'floors', 'quote', 'note', 'reason', 'text']);
        const unknownKeys = keys.filter(k => !allowedKeys.has(k.trim()));
        if (unknownKeys.length) {
            return { ok: false, reason: `反思证据包含未知字段「${unknownKeys.join('、')}」` };
        }
        if ('floors' in rawItem && rawItem.floors != null) {
            if (!Array.isArray(rawItem.floors)) {
                if (!strict && pushFloor(rawItem.floors, `${path}.floors`)) {
                    repairs.push({ stage: 'structure', path: `${path}.floors`, from: String(rawItem.floors), to: `[${floors.at(-1)}]`, reason: '将单个楼层转为 floors 数组' });
                } else {
                    return { ok: false, reason: '反思证据 floors 格式无效' };
                }
            } else {
                for (let idx = 0; idx < rawItem.floors.length; idx++) {
                    if (!pushFloor(rawItem.floors[idx], `${path}.floors[${idx}]`)) {
                        return { ok: false, reason: `反思证据 floors[${idx}] 无效` };
                    }
                }
            }
        }
        if ('floor' in rawItem && rawItem.floor != null) {
            if (!pushFloor(rawItem.floor, `${path}.floor`)) {
                return { ok: false, reason: `反思证据 floor「${String(rawItem.floor)}」无效` };
            }
        }
        const rawQuote = typeof rawItem.quote === 'string'
            ? rawItem.quote
            : (!strict && typeof (rawItem.text ?? rawItem.note ?? rawItem.reason) === 'string' ? (rawItem.text ?? rawItem.note ?? rawItem.reason) : '');
        if (rawQuote && rawQuote.trim()) {
            quote = rawQuote.trim().slice(0, 64);
            if (!('quote' in rawItem) && !strict) {
                const aliasKey = ['text', 'note', 'reason'].find(k => typeof rawItem[k] === 'string' && rawItem[k].trim());
                if (aliasKey) repairs.push({ stage: 'structure', path: `${path}.${aliasKey}`, from: aliasKey, to: 'quote', reason: '规范化反思证据引文字段' });
            }
        }
        if (!floors.length && quote && !strict) {
            for (const fl of extractFloorsFromProse(quote)) {
                if (!floors.includes(fl)) floors.push(fl);
            }
        }
        if (!floors.length) return { ok: false, reason: '反思证据缺少有效楼层号' };
    } else {
        return { ok: false, reason: '反思证据格式不受支持' };
    }
    return {
        ok: true,
        repairs,
        value: {
            ...(floors.length === 1 ? { floor: floors[0] } : {}),
            floors,
            ...(quote ? { quote } : {}),
        },
    };
}

function sameReflectionEvidence(a, b) {
    if (!a || !b) return false;
    const af = [...(a.floors || [])].sort((x, y) => x - y);
    const bf = [...(b.floors || [])].sort((x, y) => x - y);
    if (af.length !== bf.length || af.some((v, idx) => v !== bf[idx])) return false;
    if (a.quote && b.quote && a.quote.trim() !== b.quote.trim()) return false;
    return true;
}

function formatReflectionEvBrief(ev) {
    if (!ev) return '空';
    const fl = (ev.floors || []).join('、');
    return `第${fl}楼${ev.quote ? `(${ev.quote.slice(0, 16)})` : ''}`;
}

function normalizeTrimmedObjectMap(obj, mapPath, { strict = false } = {}) {
    const out = {};
    const repairs = [];
    const collisions = [];
    for (const [rawKey, value] of Object.entries(obj)) {
        const trimmed = rawKey.trim();
        if (!trimmed) {
            collisions.push({ key: rawKey, reason: `${mapPath} 包含空白字段名` });
            continue;
        }
        if (trimmed !== rawKey) {
            if (strict) {
                collisions.push({ key: rawKey, reason: `${mapPath} 字段名「${rawKey}」含多余空格` });
                continue;
            }
            repairs.push({ stage: 'structure', path: `${mapPath}.${rawKey}`, from: rawKey, to: trimmed, reason: '去除字段名两端空格', label: '去除字段名两端空格' });
        }
        if (Object.hasOwn(out, trimmed)) {
            if (out[trimmed] === value && !strict) {
                repairs.push({ stage: 'structure', path: `${mapPath}.${rawKey}`, from: rawKey, to: trimmed, reason: `去重重复字段「${trimmed}」`, label: '去重重复字段' });
                continue;
            }
            collisions.push({ key: trimmed, reason: `去除空格后有重名字段「${trimmed}」，值不一致，未自动覆盖` });
            continue;
        }
        out[trimmed] = value;
    }
    return { map: out, repairs, collisions };
}

function pickSingleAlias(obj, canonical, aliases, path, { strict = false, reasonLabel = '' } = {}) {
    const canonicalPresent = Object.hasOwn(obj, canonical) && typeof obj[canonical] === 'string' && obj[canonical].trim();
    const canonicalVal = canonicalPresent ? obj[canonical].trim() : '';
    const extraAliases = aliases.filter(k => k !== canonical && Object.hasOwn(obj, k) && typeof obj[k] === 'string' && obj[k].trim());
    if (canonicalPresent) {
        const conflicting = extraAliases.filter(k => obj[k].trim() !== canonicalVal);
        if (conflicting.length) {
            return { conflict: true, reason: `${path} 同时存在 ${canonical} 与不同内容的 ${conflicting.join('/')}，需人工确认` };
        }
        const repairs = extraAliases.length && !strict
            ? [{ stage: 'structure', path: `${path}.${extraAliases[0]}`, from: extraAliases[0], to: canonical, reason: `去重与 ${canonical} 一致的别名字段`, label: `规范化 ${canonical} 别名` }]
            : [];
        return { value: canonicalVal, repairs };
    }
    if (strict || !extraAliases.length) {
        return { value: '', repairs: [] };
    }
    const distinctValues = [...new Set(extraAliases.map(k => obj[k].trim()))];
    if (distinctValues.length > 1) {
        return { conflict: true, reason: `${path} 存在多个不一致的别名字段（${extraAliases.join('/')}），未擅自选择` };
    }
    const chosenKey = extraAliases[0];
    return {
        value: distinctValues[0],
        repairs: [{
            stage: 'structure',
            path: `${path}.${chosenKey}`,
            from: chosenKey,
            to: canonical,
            reason: reasonLabel || `将别名字段 ${chosenKey} 转为标准字段 ${canonical}`,
            label: `${chosenKey} → ${canonical}`,
        }],
    };
}

/**
 * Full Model Output Adapter.
 * Never mutates `currentFacts`; always outputs a strict canonical internal plan + per-op statuses + audit trail.
 */
export function adaptFactOutput(raw, {
    mode = 'smart',
    currentFacts = null,
    deep = false,
    requireConfirmation = false,
    diagnostic = {},
} = {}) {
    const compatMode = normalizeCompatMode(mode);
    const strict = compatMode === 'strict';
    const isCompat = compatMode === 'compat';

    // Stages 1–2: Normalize API response & extract balanced JSON candidate
    const json = extractFactCardsBlock(raw, diagnostic, { mode: compatMode });

    // Stage 3: Strict JSON parse with deterministic loose fallback (disabled in strict mode)
    let data;
    try {
        data = JSON.parse(json);
    } catch (error) {
        diagnostic.position = Number(error.message.match(/position (\d+)/)?.[1] ?? -1);
        if (strict) {
            throw makeParseError('json_syntax', '严格模式下 JSON 语法错误' + (diagnostic.position >= 0 ? `（位置 ${diagnostic.position}）` : '') + '。');
        }
        try {
            data = parseLooseObject(json);
            diagnostic.recovery.push('宽松语法');
            diagnostic.syntaxRepairs.push({ stage: 'syntax', path: '$', from: '宽松JSON语法', to: '标准JSON', reason: '宽松 JSON 语法恢复' });
        } catch {
            throw makeParseError('json_syntax', '整理结果的 JSON 无法解析' + (diagnostic.position >= 0 ? `（位置 ${diagnostic.position}）` : '') + '，本次没有改动任何卡片。');
        }
    }

    if (!isRecord(data)) throw makeParseError('invalid_structure', '整理结果不是一个对象。');

    const repairs = [...(diagnostic.syntaxRepairs || [])];
    const recoveryLabels = new Set(diagnostic.recovery || []);
    const addRepair = repair => {
        repairs.push(repair);
        if (repair.label) recoveryLabels.add(repair.label);
        else if (repair.reason) recoveryLabels.add(repair.reason);
    };

    const operations = [];
    let opSeq = 0;
    const pushOp = op => {
        const entry = {
            id: `op-${++opSeq}`,
            repairs: [],
            entityKey: '',
            entityName: '',
            reason: '',
            code: '',
            ...op,
        };
        operations.push(entry);
        return entry;
    };

    // Stage 4: Top-level structural normalization
    const topKeys = Object.keys(data);
    const working = { ...data };
    if (isCompat) {
        if (!('cards' in working) && Array.isArray(working.updates)) {
            working.cards = working.updates;
            delete working.updates;
            addRepair({ stage: 'structure', path: 'updates', from: 'updates', to: 'cards', reason: '高兼容模式：将 updates 映射为 cards', label: 'updates → cards' });
        }
        const flatRefKeys = REFLECTION_KEYS.filter(k => k in working && (typeof working[k] === 'string' || working[k] === null));
        if (flatRefKeys.length) {
            const baseRef = isRecord(working.reflection) ? { ...working.reflection } : {};
            for (const k of flatRefKeys) {
                if (!(k in baseRef)) {
                    baseRef[k] = working[k];
                    addRepair({ stage: 'structure', path: k, from: k, to: `reflection.${k}`, reason: '高兼容模式：将顶层反思字段收入 reflection', label: '规范化顶层反思字段' });
                }
                delete working[k];
            }
            working.reflection = baseRef;
        }
    }

    const recognizedTopKeys = Object.keys(working).filter(k => TOP_LEVEL_KEYS.includes(k));
    if (!recognizedTopKeys.length) {
        throw makeParseError('invalid_structure', '整理结果里没有 cards、retired 或 reflection 等有效字段。');
    }

    for (const key of Object.keys(working)) {
        if (TOP_LEVEL_KEYS.includes(key)) continue;
        if (!strict && TOP_LEVEL_IGNORABLE_META_KEYS.has(key)) {
            pushOp({
                type: 'metadata_ignored',
                status: 'ignored',
                path: key,
                summary: `忽略非语义元数据「${key}」`,
                reason: `顶层字段「${key}」为辅助元信息，不影响事实语义`,
                raw: working[key],
            });
            addRepair({ stage: 'structure', path: key, from: key, to: '(ignored)', reason: `忽略非语义顶层元数据「${key}」`, label: '忽略非语义元数据' });
        } else {
            pushOp({
                type: 'unknown_top_key',
                status: 'needs_review',
                path: key,
                summary: `未知顶层字段「${key}」`,
                reason: `顶层出现协议外的未知字段「${key}」，程序未擅自猜测`,
                code: 'unknown_top_key',
                raw: working[key],
            });
        }
    }

    // Coerce single object <-> single-element array for top-level arrays (smart/compat only)
    const coercedArrays = {};
    for (const key of ARRAY_TOP_LEVEL_KEYS) {
        if (!(key in working) || working[key] === undefined) {
            coercedArrays[key] = [];
            continue;
        }
        const val = working[key];
        if (Array.isArray(val)) {
            coercedArrays[key] = val;
            continue;
        }
        if (val === null && key !== 'cards' && !strict) {
            coercedArrays[key] = [];
            addRepair({ stage: 'structure', path: key, from: 'null', to: '[]', reason: `可选数组 ${key} 为 null，已归一化为空数组`, label: '归一化空数组' });
            continue;
        }
        if (!strict) {
            if ((key === 'retired' || key === 'revived') && ((typeof val === 'string' && val.trim()) || (isRecord(val) && typeof val.name === 'string'))) {
                coercedArrays[key] = [val];
                addRepair({ stage: 'structure', path: key, from: typeof val, to: 'array', reason: `将单个 ${key} 转为单元素数组`, label: '单对象转数组' });
                continue;
            }
            if (isRecord(val)) {
                coercedArrays[key] = [val];
                addRepair({ stage: 'structure', path: key, from: 'object', to: 'array', reason: `将单个 ${key} 对象转为单元素数组`, label: '单对象转数组' });
                continue;
            }
        }
        throw makeParseError('invalid_structure', `${key} 应为数组，未应用本次结果。`);
    }

    let explicitNoChange = working.noChange === true;
    if (!explicitNoChange && !strict && typeof working.noChange === 'string' && working.noChange.trim().toLowerCase() === 'true') {
        explicitNoChange = true;
        addRepair({ stage: 'structure', path: 'noChange', from: working.noChange, to: 'true', reason: '规范化字符串布尔值 noChange', label: '规范化布尔标记' });
    }

    // Helper: lookup existing card in currentFacts (if provided)
    const existingCards = Array.isArray(currentFacts?.cards) ? currentFacts.cards : [];
    const hasFactsContext = Boolean(currentFacts && Array.isArray(currentFacts.cards));

    // Stage 5 & 6: Process Cards
    const validCards = [];
    const createdCardNames = new Map(); // normalizedName -> { name, kind }

    for (let i = 0; i < coercedArrays.cards.length; i++) {
        const rawCard = coercedArrays.cards[i];
        const cardPath = `cards[${i}]`;
        if (!isRecord(rawCard)) {
            pushOp({
                type: 'card_update',
                status: 'rejected',
                path: cardPath,
                summary: `第 ${i + 1} 张卡片格式无效`,
                reason: '卡片条目不是有效的 JSON 对象',
                code: 'invalid_card_object',
                raw: rawCard,
            });
            continue;
        }

        const cardRepairs = [];
        const recordCardRepair = r => { cardRepairs.push(r); addRepair(r); };

        const rawName = typeof rawCard.name === 'string'
            ? rawCard.name
            : (isCompat && typeof rawCard.title === 'string' ? rawCard.title : '');
        if (isCompat && !rawCard.name && typeof rawCard.title === 'string') {
            recordCardRepair({ stage: 'structure', path: `${cardPath}.title`, from: 'title', to: 'name', reason: '高兼容模式：将卡片 title 转为 name', label: 'title → name' });
        }
        const name = String(rawName || '').trim();
        if (!name) {
            pushOp({
                type: 'card_update',
                status: 'rejected',
                path: cardPath,
                summary: `第 ${i + 1} 张卡片缺少名称`,
                reason: '事实卡片缺少有效名称 name',
                code: 'missing_card_name',
                raw: rawCard,
            });
            continue;
        }
        if (PLACEHOLDER_CARD_NAME_RE.test(name)) {
            pushOp({
                type: 'card_update',
                status: 'rejected',
                path: cardPath,
                entityKey: normalizeName(name),
                entityName: name,
                summary: `拦截模板占位卡片「${name}」`,
                reason: `卡片名称「${name}」像模板占位词，未写入`,
                code: 'placeholder_name',
                raw: rawCard,
            });
            continue;
        }

        // Resolve kind
        const rawKindVal = 'kind' in rawCard ? rawCard.kind : (isCompat && 'type' in rawCard ? rawCard.type : undefined);
        if (isCompat && !('kind' in rawCard) && 'type' in rawCard) {
            recordCardRepair({ stage: 'structure', path: `${cardPath}.type`, from: 'type', to: 'kind', reason: '高兼容模式：将卡片 type 转为 kind', label: 'type → kind' });
        }
        let resolvedKind = null;
        if (rawKindVal !== undefined && rawKindVal !== null && rawKindVal !== '') {
            const normK = normalizeKind(rawKindVal, { strict });
            if (!normK) {
                pushOp({
                    type: 'card_update',
                    status: 'rejected',
                    path: `${cardPath}.kind`,
                    entityKey: normalizeName(name),
                    entityName: name,
                    summary: `卡片「${name}」类型「${String(rawKindVal)}」无效`,
                    reason: `非法卡片类型「${String(rawKindVal)}」，程序未擅自猜测`,
                    code: 'invalid_card_kind',
                    raw: rawCard,
                });
                continue;
            }
            resolvedKind = normK.kind;
            if (normK.coerced) {
                recordCardRepair({ stage: 'structure', path: `${cardPath}.kind`, from: String(rawKindVal), to: resolvedKind, reason: `规范化卡片类型「${rawKindVal}」为 ${resolvedKind}`, label: '规范化卡片类型' });
            }
        }

        // Resolve existing card in currentFacts if available
        const existingMatches = hasFactsContext ? findCards(existingCards, name, resolvedKind) : [];
        const existingCard = existingMatches.length === 1
            ? existingMatches[0]
            : (existingMatches.find(c => normalizeName(c.name) === normalizeName(name)) || existingMatches[0] || null);
        const targetKind = existingCard?.kind || resolvedKind || null;

        if (targetKind === 'note' || existingCard?.kind === 'note') {
            pushOp({
                type: 'card_update',
                status: 'rejected',
                path: cardPath,
                entityKey: normalizeName(name),
                entityName: name,
                summary: `拒绝修改便签「${name}」`,
                reason: `「${name}」是用户只读便签，模型不能修改`,
                code: 'readonly_note_card',
                raw: rawCard,
            });
            continue;
        }
        if (hasFactsContext && !existingCard && !targetKind) {
            pushOp({
                type: 'card_create',
                status: 'rejected',
                path: cardPath,
                entityKey: normalizeName(name),
                entityName: name,
                summary: `新建卡片「${name}」缺少类型 kind`,
                reason: `「${name}」在现有档案中不存在且未提供有效卡片类型 kind`,
                code: 'missing_card_kind',
                raw: rawCard,
            });
            continue;
        }

        // Check unknown or read-only metadata keys at card top level
        for (const k of Object.keys(rawCard)) {
            if (isCompat && CARD_COMPAT_TOP_KEYS.has(k)) continue;
            if (CARD_ALLOWED_TOP_KEYS.has(k)) {
                if (isCardReadonlyMetadataKey(k)) {
                    pushOp({
                        type: 'metadata_ignored',
                        status: 'ignored',
                        path: `${cardPath}.${k}`,
                        entityKey: normalizeName(name),
                        entityName: name,
                        summary: `忽略卡片「${name}」只读元数据「${k}」`,
                        reason: `「${k}」是程序维护的只读元数据，已自动忽略`,
                        raw: rawCard[k],
                    });
                    recordCardRepair({ stage: 'structure', path: `${cardPath}.${k}`, from: k, to: '(ignored)', reason: `忽略卡片回写的只读元数据「${k}」`, label: '忽略只读元数据' });
                }
                continue;
            }
            pushOp({
                type: 'card_update',
                status: 'needs_review',
                path: `${cardPath}.${k}`,
                entityKey: normalizeName(name),
                entityName: name,
                summary: `卡片「${name}」存在未知属性「${k}」`,
                reason: `卡片「${name}」包含协议外属性「${k}」，未擅自写入`,
                code: 'unknown_card_property',
                raw: { [k]: rawCard[k] },
            });
        }

        // Process fields & add
        const rawFieldsSource = 'fields' in rawCard ? rawCard.fields : (isCompat && isRecord(rawCard.set) ? rawCard.set : undefined);
        if (isCompat && !('fields' in rawCard) && isRecord(rawCard.set)) {
            recordCardRepair({ stage: 'structure', path: `${cardPath}.set`, from: 'set', to: 'fields', reason: '高兼容模式：将 card.set 转为 fields', label: 'set → fields' });
        }
        const rawAddSource = rawCard.add;

        const cleanFields = {};
        const cleanAdd = {};
        const extraUnknownFields = [];
        let usableFieldMutations = 0;
        let cardFatalError = null;
        let hadIgnoredMetadataInFields = false;
        let hadFieldIssues = false;

        const processFieldMap = (source, bucket, mapKey) => {
            if (source === undefined) return;
            if (!isRecord(source)) {
                hadFieldIssues = true;
                cardFatalError = `${cardPath}.${mapKey} 格式异常，应为对象`;
                pushOp({
                    type: mapKey === 'add' ? 'card_field_add' : 'card_update',
                    status: 'rejected',
                    path: `${cardPath}.${mapKey}`,
                    entityKey: normalizeName(name),
                    entityName: name,
                    summary: `卡片「${name}」的 ${mapKey} 不是对象`,
                    reason: cardFatalError,
                    code: 'invalid_fields_object',
                    raw: source,
                });
                return;
            }
            const { map, repairs: mapRepairs, collisions } = normalizeTrimmedObjectMap(source, `${cardPath}.${mapKey}`, { strict });
            for (const r of mapRepairs) recordCardRepair(r);
            for (const col of collisions) {
                hadFieldIssues = true;
                cardFatalError = col.reason;
                pushOp({
                    type: mapKey === 'add' ? 'card_field_add' : 'card_update',
                    status: 'rejected',
                    path: `${cardPath}.${mapKey}.${col.key}`,
                    entityKey: normalizeName(name),
                    entityName: name,
                    summary: `卡片「${name}」字段重名冲突`,
                    reason: col.reason,
                    code: 'duplicate_field_collision',
                    raw: source,
                });
            }
            if (collisions.length) return;
            for (const [k, rawVal] of Object.entries(map)) {
                if (isCardReadonlyMetadataKey(k)) {
                    hadIgnoredMetadataInFields = true;
                    pushOp({
                        type: 'metadata_ignored',
                        status: 'ignored',
                        path: `${cardPath}.${mapKey}.${k}`,
                        entityKey: normalizeName(name),
                        entityName: name,
                        summary: `忽略「${name}」只读元数据字段「${k}」`,
                        reason: `「${k}」属于只读卡片元数据，不可作为业务字段写入`,
                        raw: rawVal,
                    });
                    recordCardRepair({ stage: 'structure', path: `${cardPath}.${mapKey}.${k}`, from: k, to: '(ignored)', reason: `剥离误入 ${mapKey} 的只读元数据「${k}」`, label: '忽略只读元数据' });
                    continue;
                }
                if (rawVal !== null && typeof rawVal !== 'string') {
                    hadFieldIssues = true;
                    pushOp({
                        type: mapKey === 'add' ? 'card_field_add' : 'card_update',
                        status: 'rejected',
                        path: `${cardPath}.${mapKey}.${k}`,
                        entityKey: normalizeName(name),
                        entityName: name,
                        summary: `「${name}」字段「${k}」值类型无效`,
                        reason: `字段「${k}」应为文本或 null，收到 ${Array.isArray(rawVal) ? '数组' : typeof rawVal}`,
                        code: 'invalid_field_value_type',
                        raw: { [k]: rawVal },
                    });
                    continue;
                }
                if (targetKind && !isValidFieldForKind(targetKind, k)) {
                    extraUnknownFields.push({ mapKey, bucket, key: k, rawVal });
                    continue;
                }
                let finalVal = rawVal;
                if (targetKind === 'thread' && k === '状态' && typeof rawVal === 'string') {
                    const normStatus = normalizeThreadStatusValue(rawVal, { strict });
                    if (normStatus.coerced) {
                        finalVal = normStatus.value;
                        recordCardRepair({ stage: 'structure', path: `${cardPath}.${mapKey}.${k}`, from: rawVal, to: finalVal, reason: `规范化线索状态「${rawVal}」为「${finalVal}」`, label: '规范化枚举值' });
                    }
                }
                bucket[k] = finalVal;
                if (finalVal === null || finalVal.trim()) usableFieldMutations++;
            }
        };

        processFieldMap(rawFieldsSource, cleanFields, 'fields');
        processFieldMap(rawAddSource, cleanAdd, 'add');

        // Handle unknown string fields on a card: never guess/remap them; if the card has usable fields
        // alongside them (e.g. model adds an extra descriptive key), ignore in controller context (never written to DB)
        // or reject the card when it has no usable fields at all.
        if (extraUnknownFields.length) {
            if (usableFieldMutations > 0 && !strict) {
                diagnostic.ignoredFields = (diagnostic.ignoredFields || 0) + extraUnknownFields.length;
                for (const item of extraUnknownFields) {
                    if (!hasFactsContext) {
                        item.bucket[item.key] = item.rawVal;
                    }
                    pushOp({
                        type: 'metadata_ignored',
                        status: 'ignored',
                        path: `${cardPath}.${item.mapKey}.${item.key}`,
                        entityKey: normalizeName(name),
                        entityName: name,
                        summary: `忽略「${name}」协议外字段「${item.key}」`,
                        reason: `${targetKind} 类型卡片不包含字段「${item.key}」，已跳过且未写入`,
                        raw: { [item.key]: item.rawVal },
                    });
                }
            } else {
                hadFieldIssues = true;
                for (const item of extraUnknownFields) {
                    pushOp({
                        type: item.mapKey === 'add' ? 'card_field_add' : 'card_update',
                        status: 'rejected',
                        path: `${cardPath}.${item.mapKey}.${item.key}`,
                        entityKey: normalizeName(name),
                        entityName: name,
                        summary: `「${name}」不存在字段「${item.key}」`,
                        reason: `${targetKind} 类型卡片不支持字段「${item.key}」，未擅自写入`,
                        code: 'unknown_card_field',
                        raw: { [item.key]: item.rawVal },
                    });
                }
            }
        }

        // Process aliases & triggers (allow single string -> array in smart/compat)
        const normalizeStringListField = (propName, opType) => {
            if (!(propName in rawCard) || rawCard[propName] === undefined) return undefined;
            const val = rawCard[propName];
            if (val === null) return undefined;
            if (typeof val === 'string' && !strict) {
                const trimmed = val.trim();
                if (!trimmed) return [];
                recordCardRepair({ stage: 'structure', path: `${cardPath}.${propName}`, from: val, to: `[${trimmed}]`, reason: `将单个 ${propName} 转为数组`, label: '单值转数组' });
                return [trimmed];
            }
            if (!Array.isArray(val)) {
                hadFieldIssues = true;
                pushOp({
                    type: opType,
                    status: 'needs_review',
                    path: `${cardPath}.${propName}`,
                    entityKey: normalizeName(name),
                    entityName: name,
                    summary: `「${name}」的 ${propName} 格式异常`,
                    reason: `${propName} 应为字符串数组`,
                    code: `invalid_${propName}`,
                    raw: val,
                });
                return undefined;
            }
            const cleaned = [];
            for (let idx = 0; idx < val.length; idx++) {
                if (typeof val[idx] !== 'string') {
                    hadFieldIssues = true;
                    pushOp({
                        type: opType,
                        status: 'needs_review',
                        path: `${cardPath}.${propName}[${idx}]`,
                        entityKey: normalizeName(name),
                        entityName: name,
                        summary: `「${name}」的 ${propName} 包含非文本项`,
                        reason: `${propName}[${idx}] 应为字符串`,
                        code: `invalid_${propName}_item`,
                        raw: val[idx],
                    });
                    continue;
                }
                const trimmed = val[idx].trim();
                if (trimmed && !cleaned.includes(trimmed)) cleaned.push(trimmed);
            }
            return cleaned;
        };

        const cleanAliases = normalizeStringListField('aliases', 'card_aliases');
        const cleanTriggers = normalizeStringListField('triggers', 'card_triggers');

        // Process relations (preserve explicit null for clearing!)
        let cleanRelations;
        let hasValidRelations = false;
        if ('relations' in rawCard && rawCard.relations !== undefined) {
            if (rawCard.relations === null) {
                cleanRelations = null;
                hasValidRelations = true;
            } else {
                let rawRelList = rawCard.relations;
                if (isRecord(rawRelList) && !strict) {
                    rawRelList = [rawRelList];
                    recordCardRepair({ stage: 'structure', path: `${cardPath}.relations`, from: 'object', to: 'array', reason: '将单条关联对象转为数组', label: '单对象转数组' });
                }
                if (!Array.isArray(rawRelList)) {
                    hadFieldIssues = true;
                    pushOp({
                        type: 'card_relations',
                        status: 'rejected',
                        path: `${cardPath}.relations`,
                        entityKey: normalizeName(name),
                        entityName: name,
                        summary: `「${name}」的 relations 不是数组`,
                        reason: '卡片关联 relations 应为数组或 null',
                        code: 'invalid_relations',
                        raw: rawCard.relations,
                    });
                } else {
                    const normalizedRels = [];
                    for (let rIdx = 0; rIdx < rawRelList.length; rIdx++) {
                        const relItem = rawRelList[rIdx];
                        const relPath = `${cardPath}.relations[${rIdx}]`;
                        if (typeof relItem === 'string' && !strict) {
                            const cleanStr = relItem.trim();
                            const sep = cleanStr.match(/^([^:：→>-]{1,18})\s*[:：]\s*(.+)$/);
                            const arrow = !sep ? cleanStr.match(/^(.+?)\s*(?:->|→)\s*(.+)$/) : null;
                            if (sep || arrow) {
                                const m = sep || arrow;
                                const relVal = m[1].trim();
                                const targetVal = m[2].trim();
                                if (targetVal) {
                                    recordCardRepair({ stage: 'structure', path: relPath, from: cleanStr, to: `${relVal}→${targetVal}`, reason: '规范化简写字符串关联为标准对象', label: '规范化关联简写' });
                                    normalizedRels.push({ target: targetVal, rel: relVal || '关联' });
                                    continue;
                                }
                            }
                        }
                        if (!isRecord(relItem)) {
                            hadFieldIssues = true;
                            pushOp({
                                type: 'card_relations',
                                status: 'rejected',
                                path: relPath,
                                entityKey: normalizeName(name),
                                entityName: name,
                                summary: `「${name}」第 ${rIdx + 1} 条关联格式无效`,
                                reason: '关联条目必须是对象',
                                code: 'invalid_relation_item',
                                raw: relItem,
                            });
                            continue;
                        }
                        const pickedTarget = pickSingleAlias(relItem, 'target', RELATION_TARGET_ALIASES, relPath, { strict, reasonLabel: '规范化关联目标字段为 target' });
                        if (pickedTarget.conflict || !pickedTarget.value) {
                            hadFieldIssues = true;
                            pushOp({
                                type: 'card_relations',
                                status: 'rejected',
                                path: relPath,
                                entityKey: normalizeName(name),
                                entityName: name,
                                summary: `「${name}」第 ${rIdx + 1} 条关联缺少有效 target`,
                                reason: pickedTarget.conflict ? pickedTarget.reason : '卡片关联缺少有效目标 target',
                                code: 'invalid_relation_target',
                                raw: relItem,
                            });
                            continue;
                        }
                        for (const r of pickedTarget.repairs) recordCardRepair(r);
                        let relVal;
                        const hasNullRel = relItem.rel === null || (!strict && (relItem.relation === null || relItem.label === null || relItem.type === null));
                        if (hasNullRel) {
                            relVal = null;
                        } else {
                            const hasAnyRelKey = RELATION_REL_ALIASES.some(k => Object.hasOwn(relItem, k));
                            const pickedRel = pickSingleAlias(relItem, 'rel', RELATION_REL_ALIASES, relPath, { strict, reasonLabel: '规范化关联关系字段为 rel' });
                            if (pickedRel.conflict) {
                                hadFieldIssues = true;
                                pushOp({
                                    type: 'card_relations',
                                    status: 'needs_review',
                                    path: relPath,
                                    entityKey: normalizeName(name),
                                    entityName: name,
                                    summary: `「${name}」关联关系字段冲突`,
                                    reason: pickedRel.reason,
                                    code: 'conflicting_relation_rel',
                                    raw: relItem,
                                });
                                continue;
                            }
                            if (hasAnyRelKey && !pickedRel.value) {
                                const rawRelBad = relItem.rel ?? relItem.relation ?? relItem.label ?? relItem.type;
                                if (typeof rawRelBad !== 'string') {
                                    hadFieldIssues = true;
                                    pushOp({
                                        type: 'card_relations',
                                        status: 'rejected',
                                        path: relPath,
                                        entityKey: normalizeName(name),
                                        entityName: name,
                                        summary: `「${name}」关联关系 rel 类型无效`,
                                        reason: '卡片关联的 rel 应为文本或 null',
                                        code: 'invalid_relation_rel',
                                        raw: relItem,
                                    });
                                    continue;
                                }
                            }
                            for (const r of pickedRel.repairs) recordCardRepair(r);
                            relVal = pickedRel.value;
                        }
                        normalizedRels.push({ target: pickedTarget.value, rel: relVal });
                    }
                    if (normalizedRels.length) {
                        cleanRelations = normalizedRels;
                        hasValidRelations = true;
                    }
                }
            }
        }

        // Process confidence & fieldConfidence (never auto-upgrade confidence!)
        let cleanConfidence;
        let hasValidConfidence = false;
        if ('confidence' in rawCard && rawCard.confidence !== undefined) {
            if (rawCard.confidence === null) {
                cleanConfidence = null;
                hasValidConfidence = true;
            } else if (typeof rawCard.confidence === 'string') {
                const normC = normalizeConfidence(rawCard.confidence);
                if (normC) {
                    if (normC !== rawCard.confidence.trim() && strict) {
                        hadFieldIssues = true;
                        pushOp({ type: 'card_update', status: 'rejected', path: `${cardPath}.confidence`, entityKey: normalizeName(name), entityName: name, summary: `「${name}」置信度格式不严格`, reason: `严格模式下 confidence 应为 fact|claim|guess`, code: 'invalid_confidence', raw: rawCard.confidence });
                    } else {
                        if (normC !== rawCard.confidence) {
                            recordCardRepair({ stage: 'structure', path: `${cardPath}.confidence`, from: rawCard.confidence, to: normC, reason: `规范化置信度「${rawCard.confidence}」为 ${normC}`, label: '规范化枚举值' });
                        }
                        cleanConfidence = normC;
                        hasValidConfidence = true;
                    }
                } else if (rawCard.confidence.trim()) {
                    hadFieldIssues = true;
                    pushOp({ type: 'card_update', status: 'needs_review', path: `${cardPath}.confidence`, entityKey: normalizeName(name), entityName: name, summary: `「${name}」置信度「${rawCard.confidence}」无法识别`, reason: `无法识别置信度「${rawCard.confidence}」，未擅自修改`, code: 'unknown_confidence', raw: rawCard.confidence });
                }
            } else {
                hadFieldIssues = true;
                pushOp({ type: 'card_update', status: 'needs_review', path: `${cardPath}.confidence`, entityKey: normalizeName(name), entityName: name, summary: `「${name}」置信度类型异常`, reason: 'confidence 应为字符串或 null', code: 'invalid_confidence', raw: rawCard.confidence });
            }
        }

        let cleanFieldConf;
        if ('fieldConfidence' in rawCard && rawCard.fieldConfidence !== undefined) {
            if (isRecord(rawCard.fieldConfidence)) {
                const { map, repairs: fcRepairs, collisions } = normalizeTrimmedObjectMap(rawCard.fieldConfidence, `${cardPath}.fieldConfidence`, { strict });
                for (const r of fcRepairs) recordCardRepair(r);
                if (collisions.length) {
                    hadFieldIssues = true;
                    for (const col of collisions) pushOp({ type: 'card_update', status: 'rejected', path: `${cardPath}.fieldConfidence`, entityKey: normalizeName(name), entityName: name, summary: `「${name}」fieldConfidence 重名`, reason: col.reason, code: 'duplicate_field_collision', raw: rawCard.fieldConfidence });
                } else {
                    const outFc = {};
                    for (const [k, v] of Object.entries(map)) {
                        if (isCardReadonlyMetadataKey(k)) {
                            recordCardRepair({ stage: 'structure', path: `${cardPath}.fieldConfidence.${k}`, from: k, to: '(ignored)', reason: `忽略 fieldConfidence 中的只读元数据「${k}」`, label: '忽略只读元数据' });
                            continue;
                        }
                        if (targetKind && !isValidFieldForKind(targetKind, k)) {
                            hadFieldIssues = true;
                            pushOp({ type: 'card_update', status: 'needs_review', path: `${cardPath}.fieldConfidence.${k}`, entityKey: normalizeName(name), entityName: name, summary: `「${name}」fieldConfidence 指向未知字段「${k}」`, reason: `字段「${k}」不属于 ${targetKind}`, code: 'unknown_field_confidence', raw: { [k]: v } });
                            continue;
                        }
                        const normC = normalizeConfidence(v);
                        if (!normC) {
                            hadFieldIssues = true;
                            pushOp({ type: 'card_update', status: 'needs_review', path: `${cardPath}.fieldConfidence.${k}`, entityKey: normalizeName(name), entityName: name, summary: `「${name}」字段「${k}」置信度无效`, reason: `无法识别置信度「${String(v)}」`, code: 'unknown_confidence', raw: { [k]: v } });
                            continue;
                        }
                        if (normC !== v) recordCardRepair({ stage: 'structure', path: `${cardPath}.fieldConfidence.${k}`, from: String(v), to: normC, reason: `规范化字段置信度为 ${normC}`, label: '规范化枚举值' });
                        outFc[k] = normC;
                    }
                    if (Object.keys(outFc).length) {
                        cleanFieldConf = outFc;
                        hasValidConfidence = true;
                    }
                }
            } else if (rawCard.fieldConfidence !== null) {
                hadFieldIssues = true;
                pushOp({ type: 'card_update', status: 'needs_review', path: `${cardPath}.fieldConfidence`, entityKey: normalizeName(name), entityName: name, summary: `「${name}」fieldConfidence 格式异常`, reason: 'fieldConfidence 应为对象', code: 'invalid_field_confidence', raw: rawCard.fieldConfidence });
            }
        }

        // Process evidence / fieldEvidence
        const normalizeEvidenceMap = (rawEv, propName) => {
            if (rawEv === undefined || rawEv === null) return undefined;
            if (typeof rawEv === 'string') return rawEv;
            if (!isRecord(rawEv)) {
                hadFieldIssues = true;
                pushOp({ type: 'card_update', status: 'needs_review', path: `${cardPath}.${propName}`, entityKey: normalizeName(name), entityName: name, summary: `「${name}」的 ${propName} 格式异常`, reason: `${propName} 应为对象或文本`, code: 'invalid_evidence', raw: rawEv });
                return undefined;
            }
            const { map, repairs: evRepairs, collisions } = normalizeTrimmedObjectMap(rawEv, `${cardPath}.${propName}`, { strict });
            for (const r of evRepairs) recordCardRepair(r);
            if (collisions.length) {
                hadFieldIssues = true;
                for (const col of collisions) pushOp({ type: 'card_update', status: 'rejected', path: `${cardPath}.${propName}`, entityKey: normalizeName(name), entityName: name, summary: `「${name}」${propName} 重名`, reason: col.reason, code: 'duplicate_field_collision', raw: rawEv });
                return undefined;
            }
            const outEv = {};
            for (const [k, v] of Object.entries(map)) {
                if (isCardReadonlyMetadataKey(k)) {
                    recordCardRepair({ stage: 'structure', path: `${cardPath}.${propName}.${k}`, from: k, to: '(ignored)', reason: `忽略 ${propName} 中的只读元数据「${k}」`, label: '忽略只读元数据' });
                    continue;
                }
                if (targetKind && !isValidFieldForKind(targetKind, k)) {
                    hadFieldIssues = true;
                    pushOp({ type: 'card_update', status: 'needs_review', path: `${cardPath}.${propName}.${k}`, entityKey: normalizeName(name), entityName: name, summary: `「${name}」${propName} 指向未知字段「${k}」`, reason: `字段「${k}」不属于 ${targetKind}`, code: 'unknown_evidence_field', raw: { [k]: v } });
                    continue;
                }
                if (isRecord(v) && 'floor' in v && v.floor != null) {
                    const parsedFloor = parseStrictFloorInt(v.floor, { strict });
                    if (!parsedFloor) {
                        hadFieldIssues = true;
                        pushOp({ type: 'card_update', status: 'needs_review', path: `${cardPath}.${propName}.${k}.floor`, entityKey: normalizeName(name), entityName: name, summary: `「${name}」字段「${k}」证据楼层无效`, reason: `证据楼层「${String(v.floor)}」不是有效整数`, code: 'invalid_evidence_floor', raw: v });
                        continue;
                    }
                    if (parsedFloor.coerced) {
                        recordCardRepair({ stage: 'structure', path: `${cardPath}.${propName}.${k}.floor`, from: String(v.floor), to: String(parsedFloor.value), reason: '规范化字符串证据楼层为整数', label: '规范化楼层数字' });
                        outEv[k] = { ...v, floor: parsedFloor.value };
                    } else {
                        outEv[k] = v;
                    }
                } else {
                    outEv[k] = v;
                }
            }
            return Object.keys(outEv).length ? outEv : undefined;
        };

        const cleanEvidence = normalizeEvidenceMap(rawCard.evidence, 'evidence');
        const cleanFieldEvidence = normalizeEvidenceMap(rawCard.fieldEvidence, 'fieldEvidence');

        // Process causes / causalFloors
        let cleanCauses;
        const rawCauses = rawCard.causes ?? rawCard.causalFloors;
        if (rawCauses !== undefined && rawCauses !== null) {
            const list = Array.isArray(rawCauses) ? rawCauses : (!strict ? [rawCauses] : null);
            if (!list) {
                hadFieldIssues = true;
                pushOp({ type: 'card_update', status: 'needs_review', path: `${cardPath}.causes`, entityKey: normalizeName(name), entityName: name, summary: `「${name}」因果楼层格式无效`, reason: 'causes 应为整数数组', code: 'invalid_causes', raw: rawCauses });
            } else {
                const parsedFloors = [];
                for (let cIdx = 0; cIdx < list.length; cIdx++) {
                    const pf = parseStrictFloorInt(list[cIdx], { strict });
                    if (!pf) {
                        hadFieldIssues = true;
                        pushOp({ type: 'card_update', status: 'needs_review', path: `${cardPath}.causes[${cIdx}]`, entityKey: normalizeName(name), entityName: name, summary: `「${name}」因果楼层无效`, reason: `楼层「${String(list[cIdx])}」不是有效非负整数`, code: 'invalid_cause_floor', raw: list[cIdx] });
                        continue;
                    }
                    if (pf.coerced) recordCardRepair({ stage: 'structure', path: `${cardPath}.causes[${cIdx}]`, from: String(list[cIdx]), to: String(pf.value), reason: '规范化因果楼层数字', label: '规范化楼层数字' });
                    if (!parsedFloors.includes(pf.value)) parsedFloors.push(pf.value);
                }
                if (parsedFloors.length) cleanCauses = parsedFloors;
            }
        }

        const hasUsableContent = usableFieldMutations > 0
            || (cleanAliases && cleanAliases.length > 0)
            || (cleanTriggers && cleanTriggers.length > 0)
            || hasValidRelations
            || hasValidConfidence
            || Boolean(cleanCauses?.length);

        if (cardFatalError && !hasUsableContent) continue;

        if (!hasUsableContent) {
            if (hadFieldIssues) continue;
            if (hadIgnoredMetadataInFields) {
                // Card echoed only read-only metadata with no business fields.
                pushOp({
                    type: 'card_update',
                    status: 'rejected',
                    path: cardPath,
                    entityKey: normalizeName(name),
                    entityName: name,
                    summary: `卡片「${name}」仅包含只读元数据，无有效改动`,
                    reason: `「${name}」只回写了只读元数据字段，没有可写入的业务更新`,
                    code: 'readonly_only_card',
                    raw: rawCard,
                });
                continue;
            }
            pushOp({
                type: 'card_update',
                status: 'rejected',
                path: cardPath,
                entityKey: normalizeName(name),
                entityName: name,
                summary: `卡片「${name}」没有可用字段`,
                reason: `返回了没有可用字段的卡片「${name}」，请检查卡片类型和字段名`,
                code: 'empty_card_update',
                raw: rawCard,
            });
            continue;
        }

        const canonicalCard = {
            ...(targetKind ? { kind: targetKind } : {}),
            name,
            ...(cleanAliases?.length ? { aliases: cleanAliases } : {}),
            ...(cleanTriggers?.length ? { triggers: cleanTriggers } : {}),
            ...(hasValidRelations ? { relations: cleanRelations } : {}),
            ...(Object.keys(cleanFields).length ? { fields: cleanFields } : {}),
            ...(Object.keys(cleanAdd).length ? { add: cleanAdd } : {}),
            ...(cleanConfidence !== undefined ? { confidence: cleanConfidence } : {}),
            ...(cleanFieldConf ? { fieldConfidence: cleanFieldConf } : {}),
            ...(cleanEvidence !== undefined ? { evidence: cleanEvidence } : {}),
            ...(cleanFieldEvidence !== undefined ? { fieldEvidence: cleanFieldEvidence } : {}),
            ...(cleanCauses?.length ? { causes: cleanCauses } : {}),
        };

        const opType = hasFactsContext && !existingCard ? 'card_create' : 'card_update';
        if (opType === 'card_create' && targetKind) {
            createdCardNames.set(normalizeName(name), { name, kind: targetKind });
        }
        const op = pushOp({
            type: opType,
            status: cardRepairs.length ? 'recovered' : 'valid',
            path: cardPath,
            entityKey: normalizeName(name),
            entityName: name,
            summary: `${opType === 'card_create' ? '新建' : '更新'}「${name}」`,
            repairs: cardRepairs,
            raw: rawCard,
            payload: canonicalCard,
        });
        validCards.push({ op, card: canonicalCard });
    }

    // Helper: find card in existingFacts OR newly created in this batch
    const lookupCardInBatch = (name, kind = null) => {
        if (hasFactsContext) {
            const found = findCard(existingCards, name, kind);
            if (found) return found;
        }
        const created = createdCardNames.get(normalizeName(name));
        if (created && (!kind || KIND_GROUP[created.kind] === KIND_GROUP[kind])) return created;
        return null;
    };

    // Process merge[]
    const validMerges = [];
    for (let i = 0; i < coercedArrays.merge.length; i++) {
        const rawItem = coercedArrays.merge[i];
        const path = `merge[${i}]`;
        if (!isRecord(rawItem)) {
            pushOp({ type: 'merge', status: 'rejected', path, summary: `第 ${i + 1} 条合并格式无效`, reason: 'merge 条目必须是对象', code: 'invalid_merge', raw: rawItem });
            continue;
        }
        const intoPick = pickSingleAlias(rawItem, 'into', MERGE_INTO_ALIASES, path, { strict, reasonLabel: '规范化合并保留目标字段为 into' });
        const fromPick = pickSingleAlias(rawItem, 'from', MERGE_FROM_ALIASES, path, { strict, reasonLabel: '规范化合并来源字段为 from' });
        if (intoPick.conflict || fromPick.conflict || !intoPick.value || !fromPick.value) {
            pushOp({
                type: 'merge',
                status: 'rejected',
                path,
                summary: `第 ${i + 1} 条合并缺少明确对象`,
                reason: intoPick.conflict ? intoPick.reason : fromPick.conflict ? fromPick.reason : '合并操作缺少有效的 into 或 from',
                code: 'invalid_merge_targets',
                raw: rawItem,
            });
            continue;
        }
        if (normalizeName(intoPick.value) === normalizeName(fromPick.value)) {
            pushOp({
                type: 'merge',
                status: 'rejected',
                path,
                entityKey: normalizeName(intoPick.value),
                entityName: intoPick.value,
                summary: `忽略自合并「${intoPick.value}」`,
                reason: '合并操作的 into 与 from 不能指向同一名称',
                code: 'self_merge',
                raw: rawItem,
            });
            continue;
        }
        const itemRepairs = [...intoPick.repairs, ...fromPick.repairs];
        for (const r of itemRepairs) addRepair(r);
        if (hasFactsContext) {
            const keep = findCard(existingCards, intoPick.value);
            const remove = keep ? findCard(existingCards, fromPick.value, keep.kind) : findCard(existingCards, fromPick.value);
            if (!keep || !remove || keep.id === remove.id || keep.kind === 'note' || remove.kind === 'note' || KIND_GROUP[keep.kind] !== KIND_GROUP[remove.kind]) {
                pushOp({
                    type: 'merge',
                    status: 'rejected',
                    path,
                    entityKey: normalizeName(intoPick.value),
                    entityName: intoPick.value,
                    summary: `合并「${fromPick.value} → ${intoPick.value}」目标无效`,
                    reason: '合并目标不存在、已相同或卡片类型不匹配',
                    code: 'unresolved_merge_target',
                    raw: rawItem,
                });
                continue;
            }
        }
        const payload = { into: intoPick.value, from: fromPick.value };
        const op = pushOp({
            type: 'merge',
            status: itemRepairs.length ? 'recovered' : 'valid',
            path,
            entityKey: normalizeName(payload.into),
            entityName: payload.into,
            fromKey: normalizeName(payload.from),
            fromName: payload.from,
            summary: `合并「${payload.from}」→「${payload.into}」`,
            repairs: itemRepairs,
            raw: rawItem,
            payload,
        });
        validMerges.push({ op, item: payload });
    }

    // Process retired[] & revived[]
    const processStatusList = (list, key, opType, verb) => {
        const valid = [];
        for (let i = 0; i < list.length; i++) {
            const rawItem = list[i];
            const path = `${key}[${i}]`;
            const rawName = typeof rawItem === 'string'
                ? rawItem
                : (isRecord(rawItem) && typeof rawItem.name === 'string' ? rawItem.name : '');
            const name = rawName.trim();
            if (!name) {
                pushOp({ type: opType, status: 'rejected', path, summary: `${key}[${i}] 缺少名称`, reason: `${key} 包含无效或空白条目`, code: `invalid_${key}_item`, raw: rawItem });
                continue;
            }
            const itemRepairs = [];
            if (isRecord(rawItem) && !strict) {
                const r = { stage: 'structure', path, from: '{name}', to: name, reason: `提取 ${key} 对象中的卡片名称`, label: `规范化 ${key} 名称` };
                itemRepairs.push(r);
                addRepair(r);
            }
            if (hasFactsContext) {
                const target = findCard(existingCards, name);
                if (!target || target.kind === 'note') {
                    pushOp({
                        type: opType,
                        status: 'rejected',
                        path,
                        entityKey: normalizeName(name),
                        entityName: name,
                        summary: `${verb}目标「${name}」不存在`,
                        reason: `找不到可更新状态的事实卡「${name}」`,
                        code: 'unresolved_status_target',
                        raw: rawItem,
                    });
                    continue;
                }
            }
            const op = pushOp({
                type: opType,
                status: itemRepairs.length ? 'recovered' : 'valid',
                path,
                entityKey: normalizeName(name),
                entityName: name,
                summary: `${verb}「${name}」`,
                repairs: itemRepairs,
                raw: rawItem,
                payload: name,
            });
            valid.push({ op, name });
        }
        return valid;
    };

    const validRetired = processStatusList(coercedArrays.retired, 'retired', 'retire', '退场');
    const validRevived = processStatusList(coercedArrays.revived, 'revived', 'revive', '恢复');

    // Process conflicts[]
    const validConflicts = [];
    for (let i = 0; i < coercedArrays.conflicts.length; i++) {
        const rawItem = coercedArrays.conflicts[i];
        const path = `conflicts[${i}]`;
        if (!isRecord(rawItem)) {
            pushOp({ type: 'conflict', status: 'rejected', path, summary: `第 ${i + 1} 条冲突格式无效`, reason: 'conflicts 条目必须是对象', code: 'invalid_conflict', raw: rawItem });
            continue;
        }
        const namePick = pickSingleAlias(rawItem, 'name', CONFLICT_NAME_ALIASES, path, { strict, reasonLabel: '规范化冲突目标卡片字段为 name' });
        if (namePick.conflict || !namePick.value) {
            pushOp({
                type: 'conflict',
                status: 'rejected',
                path,
                summary: `第 ${i + 1} 条冲突缺少卡片名`,
                reason: namePick.conflict ? namePick.reason : 'conflicts 条目缺少卡片名 name',
                code: 'missing_conflict_name',
                raw: rawItem,
            });
            continue;
        }
        const saysPick = pickSingleAlias(rawItem, 'says', CONFLICT_SAYS_ALIASES, path, { strict, reasonLabel: '将冲突说明别名转为标准字段 says' });
        if (saysPick.conflict) {
            pushOp({
                type: 'conflict',
                status: 'needs_review',
                path,
                entityKey: normalizeName(namePick.value),
                entityName: namePick.value,
                summary: `「${namePick.value}」冲突说明字段冲突`,
                reason: saysPick.reason,
                code: 'conflicting_conflict_says',
                raw: rawItem,
            });
            continue;
        }
        if (!saysPick.value) {
            pushOp({
                type: 'conflict',
                status: 'rejected',
                path,
                entityKey: normalizeName(namePick.value),
                entityName: namePick.value,
                summary: `「${namePick.value}」冲突缺少说明 says`,
                reason: 'conflicts 条目缺少有效的冲突说明 says',
                code: 'missing_conflict_says',
                raw: rawItem,
            });
            continue;
        }
        const itemRepairs = [...namePick.repairs, ...saysPick.repairs];
        for (const r of itemRepairs) addRepair(r);

        if ('field' in rawItem && rawItem.field !== null && rawItem.field !== undefined && typeof rawItem.field !== 'string') {
            pushOp({
                type: 'conflict',
                status: 'rejected',
                path: `${path}.field`,
                entityKey: normalizeName(namePick.value),
                entityName: namePick.value,
                summary: `「${namePick.value}」冲突 field 类型无效`,
                reason: 'conflicts.field 应为字段名字符串',
                code: 'invalid_conflict_field_type',
                raw: rawItem,
            });
            continue;
        }
        const field = typeof rawItem.field === 'string' ? rawItem.field.trim() : '';
        if (field && isCardReadonlyMetadataKey(field)) {
            pushOp({
                type: 'conflict',
                status: 'needs_review',
                path,
                entityKey: normalizeName(namePick.value),
                entityName: namePick.value,
                summary: `「${namePick.value}」冲突指向只读元数据「${field}」`,
                reason: `冲突字段「${field}」属于卡片只读元数据，不可作为业务字段写入，请人工核对或修正字段名`,
                code: 'conflict_readonly_metadata_field',
                repairs: itemRepairs,
                raw: rawItem,
                candidate: { name: namePick.value, field, says: saysPick.value },
            });
            continue;
        }
        if (hasFactsContext) {
            const target = lookupCardInBatch(namePick.value);
            if (!target) {
                pushOp({
                    type: 'conflict',
                    status: 'needs_review',
                    path,
                    entityKey: normalizeName(namePick.value),
                    entityName: namePick.value,
                    summary: `冲突指向不存在的卡片「${namePick.value}」`,
                    reason: `当前档案与本批新建卡中均找不到「${namePick.value}」，冲突暂隔离待审`,
                    code: 'conflict_missing_card',
                    repairs: itemRepairs,
                    raw: rawItem,
                    candidate: { name: namePick.value, field, says: saysPick.value },
                });
                continue;
            }
            if (field && !isValidFieldForKind(target.kind, field) && !CONFLICT_SPECIAL_FIELDS.includes(field)) {
                pushOp({
                    type: 'conflict',
                    status: 'needs_review',
                    path,
                    entityKey: normalizeName(target.name),
                    entityName: target.name,
                    summary: `「${target.name}」不存在冲突字段「${field}」`,
                    reason: `${target.kind} 类型卡片没有业务字段「${field}」，请核对后决定是否保留`,
                    code: 'conflict_unknown_field',
                    repairs: itemRepairs,
                    raw: rawItem,
                    candidate: { name: target.name, field, says: saysPick.value },
                });
                continue;
            }
        }
        const payload = { name: namePick.value, field, says: saysPick.value };
        const op = pushOp({
            type: 'conflict',
            status: itemRepairs.length ? 'recovered' : 'valid',
            path,
            entityKey: normalizeName(payload.name),
            entityName: payload.name,
            summary: `记录冲突「${payload.name}${payload.field ? `·${payload.field}` : ''}」`,
            repairs: itemRepairs,
            raw: rawItem,
            payload,
        });
        validConflicts.push({ op, item: payload });
    }

    // Process resolveConflicts[]
    const validResolves = [];
    for (let i = 0; i < coercedArrays.resolveConflicts.length; i++) {
        const rawItem = coercedArrays.resolveConflicts[i];
        const path = `resolveConflicts[${i}]`;
        if (!isRecord(rawItem)) {
            pushOp({ type: 'resolve_conflict', status: 'rejected', path, summary: `第 ${i + 1} 条冲突裁决格式无效`, reason: 'resolveConflicts 条目必须是对象', code: 'invalid_resolve_conflict', raw: rawItem });
            continue;
        }
        const id = typeof rawItem.id === 'string' ? rawItem.id.trim() : '';
        const name = typeof rawItem.name === 'string' ? rawItem.name.trim() : '';
        const field = typeof rawItem.field === 'string' ? rawItem.field.trim() : '';
        if (!id && !name) {
            pushOp({ type: 'resolve_conflict', status: 'rejected', path, summary: `第 ${i + 1} 条冲突裁决缺少目标`, reason: 'resolveConflicts 需要提供 id 或 name', code: 'missing_resolve_target', raw: rawItem });
            continue;
        }
        const rawVerdict = rawItem.verdict ?? (!strict ? (rawItem.choice ?? rawItem.action ?? rawItem.decision) : undefined);
        const normV = normalizeVerdict(rawVerdict, { strict });
        if (!normV) {
            pushOp({
                type: 'resolve_conflict',
                status: 'rejected',
                path,
                entityKey: normalizeName(name),
                entityName: name || id,
                summary: `「${name || id}」冲突裁决结论无效`,
                reason: `无法识别裁决结论「${String(rawVerdict ?? '')}」，应为 accept 或 dismiss`,
                code: 'invalid_resolve_verdict',
                raw: rawItem,
            });
            continue;
        }
        const itemRepairs = [];
        if (normV.coerced || !('verdict' in rawItem)) {
            const r = { stage: 'structure', path: `${path}.verdict`, from: String(rawVerdict), to: normV.verdict, reason: `规范化裁决结论为 ${normV.verdict}`, label: '规范化枚举值' };
            itemRepairs.push(r);
            addRepair(r);
        }
        if (field && isCardReadonlyMetadataKey(field)) {
            pushOp({
                type: 'resolve_conflict',
                status: 'needs_review',
                path,
                entityKey: normalizeName(name),
                entityName: name || id,
                summary: `「${name || id}」裁决指向只读元数据「${field}」`,
                reason: `只读元数据字段「${field}」不能作为业务冲突裁决目标`,
                code: 'resolve_readonly_metadata_field',
                raw: rawItem,
            });
            continue;
        }
        const reasonPick = pickSingleAlias(rawItem, 'reason', RESOLVE_REASON_ALIASES, path, { strict, reasonLabel: '规范化裁决依据字段为 reason' });
        for (const r of reasonPick.repairs || []) { itemRepairs.push(r); addRepair(r); }
        const value = typeof rawItem.value === 'string' ? rawItem.value : undefined;
        const payload = {
            ...(id ? { id } : {}),
            name,
            field,
            verdict: normV.verdict,
            ...(value !== undefined ? { value } : {}),
            ...(reasonPick.value ? { reason: reasonPick.value } : {}),
        };
        const op = pushOp({
            type: 'resolve_conflict',
            status: itemRepairs.length ? 'recovered' : 'valid',
            path,
            entityKey: normalizeName(name),
            entityName: name || id,
            field,
            summary: `裁决冲突「${name || id}${field ? `·${field}` : ''}」(${normV.verdict})`,
            repairs: itemRepairs,
            raw: rawItem,
            payload,
        });
        validResolves.push({ op, item: payload });
    }

    // Process reflection & reflectionEvidence (including lifting safely nested reflection.reflectionEvidence)
    const validReflection = {};
    const reflectionOps = new Map();
    const nestedEvCandidates = {};
    const topEvSource = isRecord(working.reflectionEvidence) ? working.reflectionEvidence : null;

    if ('reflectionEvidence' in working && working.reflectionEvidence !== undefined && working.reflectionEvidence !== null && !topEvSource) {
        pushOp({
            type: 'reflection_evidence',
            status: 'needs_review',
            path: 'reflectionEvidence',
            summary: 'reflectionEvidence 格式无效',
            reason: '顶层 reflectionEvidence 应为对象',
            code: 'invalid_reflection_evidence_root',
            raw: working.reflectionEvidence,
        });
    }

    if ('reflection' in working && working.reflection !== undefined && working.reflection !== null) {
        if (!isRecord(working.reflection)) {
            pushOp({
                type: 'reflection',
                status: 'rejected',
                path: 'reflection',
                summary: '反思字段格式异常',
                reason: 'reflection 应为对象，未写入',
                code: 'invalid_reflection_object',
                raw: working.reflection,
            });
        } else {
            for (const [rawKey, val] of Object.entries(working.reflection)) {
                const key = rawKey.trim();
                if (key === 'reflectionEvidence' || (key === 'evidence' && isRecord(val) && Object.keys(val).some(k => REFLECTION_KEYS.includes(k.trim())))) {
                    if (strict) {
                        pushOp({
                            type: 'reflection_evidence',
                            status: 'rejected',
                            path: `reflection.${rawKey}`,
                            summary: 'reflectionEvidence 不可嵌套在 reflection 内部',
                            reason: '严格模式下 reflectionEvidence 必须放在顶层',
                            code: 'nested_reflection_evidence',
                            raw: val,
                        });
                    } else if (!isRecord(val)) {
                        pushOp({
                            type: 'reflection_evidence',
                            status: 'needs_review',
                            path: `reflection.${rawKey}`,
                            summary: '嵌套的 reflectionEvidence 不是对象',
                            reason: 'reflection 内嵌套的 reflectionEvidence 格式异常',
                            code: 'invalid_nested_reflection_evidence',
                            raw: val,
                        });
                    } else {
                        for (const [ek, evVal] of Object.entries(val)) {
                            nestedEvCandidates[ek.trim()] = { raw: evVal, sourcePath: `reflection.${rawKey}.${ek}` };
                        }
                    }
                    continue;
                }
                if (REFLECTION_IGNORABLE_META_KEYS.has(key) && !strict) {
                    pushOp({
                        type: 'metadata_ignored',
                        status: 'ignored',
                        path: `reflection.${rawKey}`,
                        summary: `忽略反思只读元数据「${key}」`,
                        reason: `reflection.${key} 为只读元数据，已忽略`,
                        raw: val,
                    });
                    addRepair({ stage: 'structure', path: `reflection.${rawKey}`, from: `reflection.${rawKey}`, to: '(ignored)', reason: `忽略反思只读元数据「${key}」`, label: '忽略只读元数据' });
                    continue;
                }
                if (!REFLECTION_KEYS.includes(key)) {
                    pushOp({
                        type: 'reflection',
                        status: 'needs_review',
                        path: `reflection.${rawKey}`,
                        summary: `反思包含未知字段「${rawKey}」`,
                        reason: `reflection 包含未知字段「${rawKey}」，未自动写入`,
                        code: 'unknown_reflection_key',
                        raw: { [rawKey]: val },
                    });
                    continue;
                }
                if (val === null) {
                    validReflection[key] = null;
                    reflectionOps.set(key, pushOp({
                        type: 'reflection',
                        status: 'valid',
                        path: `reflection.${key}`,
                        reflectionKey: key,
                        summary: `清空反思「${key}」`,
                        raw: val,
                        payload: { key, value: null },
                    }));
                } else if (typeof val === 'string') {
                    if (val.trim()) {
                        validReflection[key] = val;
                        reflectionOps.set(key, pushOp({
                            type: 'reflection',
                            status: 'valid',
                            path: `reflection.${key}`,
                            reflectionKey: key,
                            summary: `更新反思「${key}」`,
                            raw: val,
                            payload: { key, value: val },
                        }));
                    } else {
                        // Empty string in reflection means unchanged/omitted (preserved for model.js compat)
                        validReflection[key] = '';
                    }
                } else if (!strict && isRecord(val) && typeof (val.text ?? val.value) === 'string') {
                    const textVal = String(val.text ?? val.value);
                    const allowedInlineKeys = new Set(['text', 'value', 'floor', 'floors', 'quote']);
                    if (Object.keys(val).some(k => !allowedInlineKeys.has(k))) {
                        pushOp({
                            type: 'reflection',
                            status: 'needs_review',
                            path: `reflection.${key}`,
                            reflectionKey: key,
                            summary: `反思「${key}」对象包含未知键`,
                            reason: `反思字段「${key}」的对象结构包含未知键，未自动展开`,
                            code: 'invalid_reflection_value',
                            raw: val,
                        });
                        continue;
                    }
                    const r = { stage: 'structure', path: `reflection.${key}`, from: 'object', to: 'string', reason: `展开反思「${key}」中的文本与证据`, label: '展开反思对象' };
                    addRepair(r);
                    if (textVal.trim()) {
                        validReflection[key] = textVal;
                        reflectionOps.set(key, pushOp({
                            type: 'reflection',
                            status: 'recovered',
                            path: `reflection.${key}`,
                            reflectionKey: key,
                            summary: `更新反思「${key}」`,
                            repairs: [r],
                            raw: val,
                            payload: { key, value: textVal },
                        }));
                    }
                    if (val.floor != null || val.floors != null || val.quote) {
                        nestedEvCandidates[key] = {
                            raw: { ...(val.floor != null ? { floor: val.floor } : {}), ...(val.floors != null ? { floors: val.floors } : {}), ...(val.quote ? { quote: val.quote } : {}) },
                            sourcePath: `reflection.${key}`,
                        };
                    }
                } else {
                    pushOp({
                        type: 'reflection',
                        status: 'rejected',
                        path: `reflection.${key}`,
                        reflectionKey: key,
                        summary: `反思字段「${key}」值格式异常`,
                        reason: `反思字段「${key}」应为文本或 null，收到 ${Array.isArray(val) ? '数组' : typeof val}`,
                        code: 'invalid_reflection_value',
                        raw: val,
                    });
                }
            }
        }
    }

    // Reconcile top-level reflectionEvidence vs lifted nested reflectionEvidence
    const validReflectionEvidence = {};
    const reflectionEvidenceIssues = new Set();
    const allEvKeys = new Set([
        ...Object.keys(topEvSource || {}).map(k => k.trim()),
        ...Object.keys(nestedEvCandidates),
    ]);
    for (const k of allEvKeys) {
        const hasTop = Boolean(topEvSource && Object.keys(topEvSource).some(tk => tk.trim() === k));
        const topRawKey = hasTop ? Object.keys(topEvSource).find(tk => tk.trim() === k) : '';
        const topRaw = hasTop ? topEvSource[topRawKey] : undefined;
        const nestEntry = nestedEvCandidates[k];

        if (!REFLECTION_KEYS.includes(k)) {
            pushOp({
                type: 'reflection_evidence',
                status: 'needs_review',
                path: hasTop ? `reflectionEvidence.${topRawKey}` : nestEntry.sourcePath,
                summary: `反思证据包含未知键「${k}」`,
                reason: `reflectionEvidence 不支持键「${k}」，未自动写入`,
                code: 'unknown_reflection_evidence_key',
                raw: hasTop ? topRaw : nestEntry.raw,
            });
            continue;
        }

        const topNorm = hasTop ? normalizeReflectionEvidenceEntry(topRaw, `reflectionEvidence.${k}`, { strict }) : { empty: true };
        const nestNorm = nestEntry ? normalizeReflectionEvidenceEntry(nestEntry.raw, nestEntry.sourcePath, { strict }) : { empty: true };

        if (topNorm.ok === false || nestNorm.ok === false) {
            reflectionEvidenceIssues.add(k);
            pushOp({
                type: 'reflection_evidence',
                status: 'needs_review',
                path: topNorm.ok === false ? `reflectionEvidence.${k}` : nestEntry.sourcePath,
                reflectionKey: k,
                summary: `反思证据「${k}」格式异常`,
                reason: topNorm.ok === false ? topNorm.reason : nestNorm.reason,
                code: 'invalid_reflection_evidence_entry',
                raw: topNorm.ok === false ? topRaw : nestEntry.raw,
            });
            continue;
        }
        if (topNorm.empty && nestNorm.empty) continue;

        if (!topNorm.empty && !nestNorm.empty) {
            if (sameReflectionEvidence(topNorm.value, nestNorm.value)) {
                const merged = {
                    ...topNorm.value,
                    ...(topNorm.value.quote || nestNorm.value.quote ? { quote: topNorm.value.quote || nestNorm.value.quote } : {}),
                };
                const dedupRepair = {
                    stage: 'structure',
                    path: nestEntry.sourcePath,
                    from: nestEntry.sourcePath,
                    to: `reflectionEvidence.${k}`,
                    reason: `顶层与嵌套 reflectionEvidence.${k} 一致，已自动去重`,
                    label: '去重嵌套反思证据',
                };
                const itemRepairs = [...(topNorm.repairs || []), ...(nestNorm.repairs || []), dedupRepair];
                for (const r of itemRepairs) addRepair(r);
                validReflectionEvidence[k] = merged;
                pushOp({
                    type: 'reflection_evidence',
                    status: 'recovered',
                    path: `reflectionEvidence.${k}`,
                    reflectionKey: k,
                    summary: `去重反思证据「${k}」(${formatReflectionEvBrief(merged)})`,
                    repairs: itemRepairs,
                    raw: { top: topRaw, nested: nestEntry.raw },
                    payload: merged,
                });
            } else {
                // Conflicting top-level and nested evidence -> DO NOT GUESS!
                reflectionEvidenceIssues.add(k);
                pushOp({
                    type: 'reflection_evidence',
                    status: 'needs_review',
                    path: `reflectionEvidence.${k}`,
                    reflectionKey: k,
                    summary: `反思证据「${k}」顶层与嵌套冲突`,
                    reason: `顶层 reflectionEvidence.${k}（${formatReflectionEvBrief(topNorm.value)}）与 reflection 内部嵌套值（${formatReflectionEvBrief(nestNorm.value)}）冲突，未擅自选择`,
                    code: 'conflicting_reflection_evidence',
                    raw: { top: topRaw, nested: nestEntry.raw },
                });
            }
            continue;
        }

        if (!nestNorm.empty) {
            const liftRepair = {
                stage: 'structure',
                path: nestEntry.sourcePath,
                from: nestEntry.sourcePath,
                to: `reflectionEvidence.${k}`,
                reason: '提升误嵌套在 reflection 内的反思证据至顶层',
                label: '提升嵌套 reflectionEvidence',
            };
            const itemRepairs = [liftRepair, ...(nestNorm.repairs || [])];
            for (const r of itemRepairs) addRepair(r);
            validReflectionEvidence[k] = nestNorm.value;
            pushOp({
                type: 'reflection_evidence',
                status: 'recovered',
                path: `reflectionEvidence.${k}`,
                reflectionKey: k,
                summary: `提升反思证据「${k}」(${formatReflectionEvBrief(nestNorm.value)})`,
                repairs: itemRepairs,
                raw: nestEntry.raw,
                payload: nestNorm.value,
            });
            continue;
        }

        const itemRepairs = topNorm.repairs || [];
        for (const r of itemRepairs) addRepair(r);
        validReflectionEvidence[k] = topNorm.value;
        pushOp({
            type: 'reflection_evidence',
            status: itemRepairs.length ? 'recovered' : 'valid',
            path: `reflectionEvidence.${k}`,
            reflectionKey: k,
            summary: `反思证据「${k}」(${formatReflectionEvBrief(topNorm.value)})`,
            repairs: itemRepairs,
            raw: topRaw,
            payload: topNorm.value,
        });
    }

    // Stage 7: Cross-Operation Dependency Analysis
    const demoteOpToReview = (op, reason, code) => {
        if (!op || op.status === 'needs_review' || op.status === 'rejected') return;
        op.status = 'needs_review';
        op.reason = reason;
        op.code = code;
    };

    // 7.1 Reflection <-> ReflectionEvidence dependency:
    // If reflectionEvidence[k] has an unresolved issue (e.g., top vs nested conflict), hold reflection[k] with it.
    for (const k of reflectionEvidenceIssues) {
        const refOp = reflectionOps.get(k);
        if (refOp) {
            demoteOpToReview(refOp, `反思「${k}」对应的 reflectionEvidence 存在冲突或异常，已一并转入待审`, 'dependent_reflection_evidence');
            delete validReflection[k];
        }
    }

    // 7.2 Retired vs Revived mutual contradiction on same entity
    const retiredByKey = new Map();
    for (const item of validRetired) retiredByKey.set(item.op.entityKey, item);
    for (const item of validRevived) {
        const key = item.op.entityKey;
        if (key && retiredByKey.has(key)) {
            const retItem = retiredByKey.get(key);
            demoteOpToReview(retItem.op, `「${retItem.name}」同时出现在 retired 和 revived，存在状态冲突`, 'retire_revive_conflict');
            demoteOpToReview(item.op, `「${item.name}」同时出现在 retired 和 revived，存在状态冲突`, 'retire_revive_conflict');
        }
    }

    // 7.3 Merge dependencies:
    // - If a merge(from -> into) is valid, `from` cannot simultaneously be retired/revived.
    // - If a merge(from -> into) was rejected, hold dependent updates/relations referencing `from` so partial entity mutation never corrupts state.
    const failedMergeFromKeys = new Map();
    for (const op of operations) {
        if (op.type === 'merge' && (op.status === 'rejected' || op.status === 'needs_review') && isRecord(op.raw)) {
            const fromRaw = String(op.raw.from ?? op.raw.remove ?? op.raw.source ?? '').trim();
            const intoRaw = String(op.raw.into ?? op.raw.keep ?? op.raw.target ?? '').trim();
            const fk = normalizeName(fromRaw);
            if (fk) failedMergeFromKeys.set(fk, `${fromRaw} → ${intoRaw || '?'}`);
        }
    }
    for (const m of validMerges) {
        const fromKey = m.op.fromKey;
        const retConflict = validRetired.find(r => r.op.entityKey === fromKey && r.op.status !== 'needs_review');
        const revConflict = validRevived.find(r => r.op.entityKey === fromKey && r.op.status !== 'needs_review');
        if (retConflict || revConflict) {
            const msg = `合并源卡「${m.item.from}」同时出现在状态变更中，需人工确认执行顺序`;
            demoteOpToReview(m.op, msg, 'merge_status_conflict');
            if (retConflict) demoteOpToReview(retConflict.op, msg, 'merge_status_conflict');
            if (revConflict) demoteOpToReview(revConflict.op, msg, 'merge_status_conflict');
        }
    }
    if (failedMergeFromKeys.size) {
        for (const vc of validCards) {
            if (vc.op.status === 'needs_review' || vc.op.status === 'rejected') continue;
            if (failedMergeFromKeys.has(vc.op.entityKey)) {
                demoteOpToReview(vc.op, `依赖的合并操作「${failedMergeFromKeys.get(vc.op.entityKey)}」未通过校验，相关卡片更新已一并转入待审`, 'dependent_failed_merge');
                continue;
            }
            const rels = Array.isArray(vc.card.relations) ? vc.card.relations : [];
            const badRel = rels.find(r => failedMergeFromKeys.has(normalizeName(r.target)));
            if (badRel) {
                demoteOpToReview(vc.op, `卡片「${vc.card.name}」关联引用了合并失败的目标「${badRel.target}」，已一并转入待审`, 'dependent_failed_merge');
            }
        }
        for (const vr of [...validRetired, ...validRevived]) {
            if (vr.op.status === 'needs_review' || vr.op.status === 'rejected') continue;
            if (failedMergeFromKeys.has(vr.op.entityKey)) {
                demoteOpToReview(vr.op, `依赖的合并操作「${failedMergeFromKeys.get(vr.op.entityKey)}」未通过校验，状态变更已转入待审`, 'dependent_failed_merge');
            }
        }
    }

    // 7.4 Duplicate card entries for the same entity in a single response
    const cardGroups = new Map();
    for (const vc of validCards) {
        if (vc.op.status === 'needs_review' || vc.op.status === 'rejected') continue;
        const gKey = `${vc.op.entityKey}|${KIND_GROUP[vc.card.kind] || '*'}`;
        if (!cardGroups.has(gKey)) cardGroups.set(gKey, []);
        cardGroups.get(gKey).push(vc);
    }
    for (const group of cardGroups.values()) {
        if (group.length < 2) continue;
        // Check if field values conflict across duplicate entries for the same card
        const seenFields = new Map();
        let hasConflict = false;
        for (const item of group) {
            for (const [fk, fv] of Object.entries(item.card.fields || {})) {
                if (seenFields.has(fk) && seenFields.get(fk) !== fv) {
                    hasConflict = true;
                    break;
                }
                seenFields.set(fk, fv);
            }
            if (hasConflict) break;
        }
        if (hasConflict) {
            for (const item of group) {
                demoteOpToReview(item.op, `本批结果对同一卡片「${item.card.name}」给出了相互冲突的重复更新，请人工核对`, 'duplicate_card_conflict');
            }
        } else if (!strict) {
            // Safely merge non-conflicting duplicate entries for the same card into the first one
            const primary = group[0];
            for (let g = 1; g < group.length; g++) {
                const dup = group[g];
                primary.card.fields = { ...(primary.card.fields || {}), ...(dup.card.fields || {}) };
                if (dup.card.add) primary.card.add = { ...(primary.card.add || {}), ...dup.card.add };
                if (dup.card.aliases?.length) primary.card.aliases = [...new Set([...(primary.card.aliases || []), ...dup.card.aliases])];
                if (dup.card.triggers?.length) primary.card.triggers = [...new Set([...(primary.card.triggers || []), ...dup.card.triggers])];
                if (Array.isArray(dup.card.relations)) primary.card.relations = [...(Array.isArray(primary.card.relations) ? primary.card.relations : []), ...dup.card.relations];
                dup.op.status = 'ignored';
                dup.op.reason = `与 ${primary.op.path} 同卡无冲突，已合并去重`;
                addRepair({ stage: 'structure', path: dup.op.path, from: dup.op.path, to: primary.op.path, reason: `合并同批无冲突的重复卡片「${primary.card.name}」`, label: '合并同批重复卡片' });
            }
        }
    }

    // 7.5 Failed resolveConflicts + card overwrite on the same disputed field
    if (hasFactsContext) {
        const failedResolveTargets = new Set();
        for (const op of operations) {
            if (op.type === 'resolve_conflict' && (op.status === 'rejected' || op.status === 'needs_review') && op.entityKey) {
                const fld = String(op.field || op.raw?.field || '').trim();
                failedResolveTargets.add(`${op.entityKey}|${fld}`);
            }
        }
        if (failedResolveTargets.size) {
            for (const vc of validCards) {
                if (vc.op.status === 'needs_review' || vc.op.status === 'rejected') continue;
                const keys = [...Object.keys(vc.card.fields || {}), ...Object.keys(vc.card.add || {})];
                const hit = keys.find(k => failedResolveTargets.has(`${vc.op.entityKey}|${k}`) || failedResolveTargets.has(`${vc.op.entityKey}|`));
                if (hit) {
                    demoteOpToReview(vc.op, `「${vc.card.name}·${hit}」同批的冲突裁决未通过校验，卡片对应更新已一并转入待审`, 'dependent_failed_resolve');
                }
            }
        }
    }

    // Stage 8: Assemble strict canonical internal plan & quarantine list
    const planCards = validCards.filter(x => x.op.status === 'valid' || x.op.status === 'recovered').map(x => x.card);
    const planMerge = validMerges.filter(x => x.op.status === 'valid' || x.op.status === 'recovered').map(x => x.item);
    const planRetired = validRetired.filter(x => x.op.status === 'valid' || x.op.status === 'recovered').map(x => x.name);
    const planRevived = validRevived.filter(x => x.op.status === 'valid' || x.op.status === 'recovered').map(x => x.name);
    const planConflicts = validConflicts.filter(x => x.op.status === 'valid' || x.op.status === 'recovered').map(x => x.item);
    const planResolves = validResolves.filter(x => x.op.status === 'valid' || x.op.status === 'recovered').map(x => x.item);

    const hasReflectionMutation = Object.values(validReflection).some(v => v === null || (typeof v === 'string' && v.trim()));
    const hasValidMutations = Boolean(
        planCards.length
        || planMerge.length
        || planRetired.length
        || planRevived.length
        || planConflicts.length
        || planResolves.length
        || hasReflectionMutation,
    );

    if (explicitNoChange && hasValidMutations) {
        throw makeParseError('invalid_fields', '回答同时声明没有变化和更新事实，未写入。');
    }

    const quarantined = operations.filter(op => op.status === 'needs_review' || op.status === 'rejected');
    const validOps = operations.filter(op => op.status === 'valid' || op.status === 'recovered');
    const ignoredOps = operations.filter(op => op.status === 'ignored');

    const plan = {
        cards: planCards,
        merge: planMerge,
        retired: planRetired,
        revived: planRevived,
        reflection: validReflection,
        ...(Object.keys(validReflectionEvidence).length ? { reflectionEvidence: validReflectionEvidence } : {}),
        conflicts: planConflicts,
        resolveConflicts: planResolves,
    };

    const hasValidResult = hasValidMutations || explicitNoChange;
    const isEmpty = !hasValidMutations && !quarantined.length;
    if (isEmpty && !explicitNoChange && !Array.isArray(working.cards) && !('cards' in working)) {
        throw makeParseError('invalid_structure', '整理结果里没有 cards、retired 或 reflection 等有效字段。');
    }
    let verdict = 'ok';
    if (!hasValidResult && quarantined.length > 0) {
        verdict = 'failed';
    } else if (hasValidResult && quarantined.length > 0) {
        verdict = 'partial_review';
    } else if (isEmpty && !explicitNoChange && requireConfirmation) {
        verdict = 'empty_unconfirmed';
    }

    diagnostic.mode = compatMode;
    diagnostic.empty = isEmpty;
    diagnostic.explicit = explicitNoChange;
    diagnostic.recovery = [...recoveryLabels];
    diagnostic.repairs = repairs;
    diagnostic.verdict = verdict;
    diagnostic.validOpCount = validOps.length;
    diagnostic.ignoredOpCount = ignoredOps.length;
    diagnostic.quarantinedCount = quarantined.length;
    if (quarantined.length) {
        diagnostic.quarantined = quarantined.map(op => ({
            id: op.id,
            type: op.type,
            status: op.status,
            path: op.path,
            summary: op.summary,
            reason: op.reason,
            code: op.code,
        }));
    }

    return {
        mode: compatMode,
        verdict,
        plan,
        operations,
        validOps,
        ignoredOps,
        quarantined,
        repairs,
        hasValidResult,
        hasValidMutations,
        empty: isEmpty,
        explicitNoChange,
        deep: !!deep,
        diagnostic,
    };
}

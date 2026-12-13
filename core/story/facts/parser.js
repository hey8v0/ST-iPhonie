/**
 * Reads the model's <factCards> block. Tolerates reasoning prefixes (<think>, <think_nya>), code fences,
 * text around the block, trailing commas, single-quoted keys, and unescaped inner quotes; anything truncated
 * or unrecoverable fails the whole run so no half-read result reaches the cards.
 */
import { findBalancedObjectSlice, stripReasoningBlocks, stripHtmlCommentShell, hasUnclosedReasoningBlock, parseLooseObject } from '../shared/loose-json.js';
import { modelAnswer } from '../shared/model-answer.js';

function makeOutputLimitError() {
    const error = new Error('模型的回复在中途断了，多半是到了输出上限；本次没有改动任何卡片。这批不再自动重试，可以点“整理事实”把它减半，模型带思考的话先关掉思考。');
    error.code = 'output_limit';
    return error;
}

function invalid(code, message) {
    return Object.assign(new Error(message), {code, stage:code === 'invalid_fields' || code === 'empty_update' ? 'validation' : 'parse'});
}

// Only normalize punctuation outside quoted data. Keep the original for diagnostics and review.
function punctuation(text) {
    const map = {'｛':'{','｝':'}','［':'[','］':']','：':':','，':','};
    let out = '', quote = '';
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

export function extractFactCardsBlock(raw, diagnostic = {}) {
    const source = modelAnswer(raw);
    if (hasUnclosedReasoningBlock(source)) throw makeOutputLimitError();
    const final = stripReasoningBlocks(source);
    if (!final) throw invalid('reasoning_only','模型只返回了思考，没有最终回答。');
    const blocks = [];
    const outside = final.replace(/<factCards\b[^>]*>([\s\S]*?)<\/factCards\s*>/gi, (_, body, offset) => {
        if (body.trim() && !/(?:示例|样例|example)\s*[:：]?\s*$/i.test(final.slice(0, offset))) blocks.push(body);
        return ' ';
    });
    if (/<\/?factCards\b/i.test(outside) || blocks.some(s => /<factCards\b/i.test(s))) throw makeOutputLimitError();
    const ambiguous = () => invalid('ambiguous_json','回答含有多份或不明确的 JSON，未选择其中任何一份。');
    diagnostic.candidates = blocks.length || Number(/[｛{]/.test(outside));
    if (blocks.length > 1 || (blocks.length && /[｛{]/.test(outside))) throw ambiguous();
    const body = stripHtmlCommentShell((blocks[0] || outside).trim().replace(/^```(?:json)?\s*|\s*```$/gi,''));
    if (/^\s*[［\[]/.test(body)) throw invalid('invalid_structure','事实整理需要一个 JSON 对象，收到了数组。');
    const text = punctuation(body);
    const extracted = findBalancedObjectSlice(text);
    if (extracted.truncated) throw makeOutputLimitError();
    if (!extracted.json) {
        if (/抱歉|无法协助|不能提供|I (?:cannot|can't)/i.test(final)) throw invalid('refusal','模型拒绝了本次事实整理。');
        throw invalid('missing_json','没有找到 <factCards> 里的 JSON 内容。');
    }
    const tail = text.slice(extracted.end).trim();
    if (tail.includes('{') || /[\[\]]/.test(tail) || (tail.includes('}') && !/^[}\s]+$/.test(tail))) {
        diagnostic.candidates += Number(tail.includes('{'));
        throw ambiguous();
    }
    diagnostic.recovery = [text !== body && '全角标点', tail.includes('}') && '忽略末尾孤立右括号'].filter(Boolean);
    return extracted.json;
}

const REFLECTION_EVIDENCE_KEYS = ['mainline', 'threads', 'arcs', 'tensions'];

function parseReflectionEvidence(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out = {};
    const extractFloorsFromString = str => {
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
    };
    const pushInt = (arr, val) => {
        const n = typeof val === 'number'
            ? val
            : (typeof val === 'string' && /^\d+$/.test(val.trim()) ? Number(val.trim()) : NaN);
        if (Number.isInteger(n) && n >= 0 && !arr.includes(n)) arr.push(n);
    };
    for (const key of REFLECTION_EVIDENCE_KEYS) {
        const item = raw[key];
        if (item == null) continue;
        const floors = [];
        let quote = '';
        if (typeof item === 'number') {
            pushInt(floors, item);
        } else if (typeof item === 'string') {
            const trimmed = item.trim();
            if (/^\d+$/.test(trimmed)) {
                pushInt(floors, Number(trimmed));
            } else {
                for (const fl of extractFloorsFromString(trimmed)) pushInt(floors, fl);
                if (trimmed) quote = trimmed.slice(0, 64);
            }
        } else if (Array.isArray(item)) {
            for (const entry of item) pushInt(floors, entry);
        } else if (typeof item === 'object') {
            if (Array.isArray(item.floors)) {
                for (const entry of item.floors) pushInt(floors, entry);
            }
            if (item.floor != null) pushInt(floors, item.floor);
            if (typeof item.quote === 'string' && item.quote.trim()) quote = item.quote.trim().slice(0, 64);
            if (!floors.length && quote) {
                for (const fl of extractFloorsFromString(quote)) pushInt(floors, fl);
            }
        }
        if (!floors.length) continue;
        out[key] = {
            ...(floors.length === 1 ? { floor: floors[0] } : {}),
            floors,
            ...(quote ? { quote } : {}),
        };
    }
    return out;
}

export function parseFactCards(raw, diagnostic = {}) {
    const json = extractFactCardsBlock(raw, diagnostic);
    let data;
    try { data = JSON.parse(json); }
    catch (error) {
        diagnostic.position = Number(error.message.match(/position (\d+)/)?.[1] ?? -1);
        try { data = parseLooseObject(json); diagnostic.recovery.push('宽松语法'); }
        catch { throw invalid('json_syntax', '整理结果的 JSON 无法解析' + (diagnostic.position >= 0 ? '（位置 ' + diagnostic.position + '）' : '') + '，本次没有改动任何卡片。'); }
    }
    const record = value => value && typeof value === 'object' && !Array.isArray(value);
    if (!record(data)) throw invalid('invalid_structure','整理结果不是一个对象。');
    for (const key of ['cards','retired','revived','merge','conflicts','resolveConflicts']) {
        if (key in data && !Array.isArray(data[key])) throw invalid('invalid_structure',key + ' 应为数组，未应用本次结果。');
    }
    for (const card of data.cards || []) {
        if (!record(card) || typeof card.name !== 'string' || !card.name.trim() ||
            ['fields','add'].some(k => k in card && (!record(card[k]) || Object.values(card[k]).some(v => v !== null && typeof v !== 'string'))))
            throw invalid('invalid_fields','事实卡片缺少名称或字段格式异常，未写入。');
        for (const key of ['fields','add','fieldConfidence','fieldEvidence','evidence']) {
            if (!record(card[key])) continue;
            const entries = Object.entries(card[key]);
            if (!entries.some(([name]) => name.trim() !== name)) continue;
            const cleaned = Object.fromEntries(entries.map(([name,v]) => [name.trim(),v]));
            if (Object.keys(cleaned).length !== entries.length) throw invalid('invalid_fields','去除空格后有重名字段，未应用。');
            card[key] = cleaned;
            diagnostic.recovery.push('去除字段名两端空格');
        }
    }
    // Field values stay as written: a string replaces, null clears, a missing field keeps (the model decides).
    const cards = Array.isArray(data.cards) ? data.cards.filter(card => card && typeof card === 'object') : [];
    const names = list => (Array.isArray(list) ? list : []).map(item => typeof item === 'string' ? item : item?.name).filter(name => typeof name === 'string');
    const retired = names(data.retired);
    // Cards that ended and come back (a revival, a reopened task): only when the result names them.
    const revived = names(data.revived);
    const reflection = data.reflection && typeof data.reflection === 'object' ? data.reflection : {};
    const reflectionEvidence = parseReflectionEvidence(data.reflectionEvidence);
    // What the model could not settle: { name, field, says }, left to the user.
    const conflicts = (Array.isArray(data.conflicts) ? data.conflicts : [])
        .filter(item => item && typeof item === 'object' && typeof item.name === 'string' && typeof item.says === 'string')
        .map(item => ({ name: item.name, field: typeof item.field === 'string' ? item.field : '', says: item.says }));
    // Deep consolidation conflict adjudication against raw-text evidence: { id?, name, field, verdict: 'accept'|'dismiss', value?, reason? }.
    const resolveConflicts = (Array.isArray(data.resolveConflicts) ? data.resolveConflicts : [])
        .filter(item => item && typeof item === 'object' && (typeof item.name === 'string' || typeof item.id === 'string'))
        .map(item => {
            const rawVerdict = String(item.verdict ?? item.choice ?? item.action ?? '').trim().toLowerCase();
            const verdict = rawVerdict === 'accept' || rawVerdict === '采用' || rawVerdict === '采纳' ? 'accept'
                : rawVerdict === 'dismiss' || rawVerdict === 'keep' || rawVerdict === '保留' || rawVerdict === '驳回' ? 'dismiss'
                : '';
            return {
                ...(typeof item.id === 'string' && item.id ? { id: item.id } : {}),
                name: typeof item.name === 'string' ? item.name : '',
                field: typeof item.field === 'string' ? item.field : '',
                verdict,
                ...(typeof item.value === 'string' ? { value: item.value } : {}),
                ...(typeof item.reason === 'string' ? { reason: item.reason } : {}),
            };
        })
        .filter(item => item.verdict);
    // Two cards confirmed to be the same entity (e.g. an early alias/disguise revealed later): { into, from }.
    const merge = (Array.isArray(data.merge) ? data.merge : [])
        .filter(item => item && typeof item === 'object' && typeof item.into === 'string' && typeof item.from === 'string')
        .map(item => ({ into: item.into, from: item.from }));
    if ([...retired, ...revived].some(n => !n.trim()) || conflicts.some(c => !c.name.trim() || !c.says.trim())
        || merge.some(m => !m.into.trim() || !m.from.trim() || m.into.trim() === m.from.trim()))
        throw invalid('invalid_fields','合并、冲突或状态变更缺少明确对象。');
    for (const [key, list] of Object.entries({retired,revived,merge,conflicts,resolveConflicts})) {
        if (list.length !== (data[key]?.length || 0)) throw invalid('invalid_fields',key + ' 包含无效条目，未写入。');
    }
    if ('reflection' in data && (!record(data.reflection) || Object.entries(reflection).some(([k,v]) =>
        !REFLECTION_EVIDENCE_KEYS.includes(k) || (v !== null && typeof v !== 'string')))) throw invalid('invalid_fields','反思字段格式异常，未写入。');
    const changed = cards.length || merge.length || retired.length || revived.length || Object.values(reflection).some(v => v === null || v.trim()) || conflicts.length || resolveConflicts.length;
    if (data.noChange === true && changed) throw invalid('invalid_fields','回答同时声明没有变化和更新事实，未写入。');
    if (!changed && !Array.isArray(data.cards) && data.noChange !== true) throw invalid('invalid_structure','整理结果里没有 cards、retired 或 reflection 等有效字段。');
    diagnostic.empty = !changed;
    diagnostic.explicit = data.noChange === true;
    return {
        cards,
        merge,
        retired,
        revived,
        reflection,
        ...(Object.keys(reflectionEvidence).length ? { reflectionEvidence } : {}),
        conflicts,
        resolveConflicts,
    };
}

/**
 * Reads the model's <factCards> block. Tolerates reasoning prefixes (<think>, <think_nya>), code fences,
 * text around the block, trailing commas, single-quoted keys, and unescaped inner quotes; anything truncated
 * or unrecoverable fails the whole run so no half-read result reaches the cards.
 */
import { extractJsonObjectSlice, hasUnclosedReasoningBlock, parseLooseObject } from '../shared/loose-json.js';

function makeOutputLimitError() {
    const error = new Error('模型的回复在中途断了，多半是到了输出上限；本次没有改动任何卡片。这批不再自动重试，可以点“整理事实”把它减半，模型带思考的话先关掉思考。');
    error.code = 'output_limit';
    return error;
}

// The opening tag with no closing one, or unclosed thinking/JSON block: the reply stopped in the middle.
function cutOff(source, extracted = null) {
    if ((/<factCards\b/i.test(source) && !/<\/factCards\s*>/i.test(source))
        || hasUnclosedReasoningBlock(source)
        || extracted?.truncated) {
        return makeOutputLimitError();
    }
    return null;
}

export function extractFactCardsBlock(raw) {
    const source = String(raw || '');
    const extracted = extractJsonObjectSlice(source, { tagName: 'factCards' });
    if (!extracted.json) {
        throw cutOff(source, extracted) || new Error('没有找到 <factCards> 里的 JSON 内容。');
    }
    return extracted.json;
}

export function parseFactCards(raw) {
    const source = String(raw || '');
    const extracted = extractJsonObjectSlice(source, { tagName: 'factCards' });
    if (!extracted.json) {
        throw cutOff(source, extracted) || new Error('没有找到 <factCards> 里的 JSON 内容。');
    }
    const json = extracted.json;
    let data;
    try { data = JSON.parse(json); }
    catch {
        try { data = parseLooseObject(json); }
        catch { throw cutOff(source, extracted) || new Error('整理结果的 JSON 无法解析，本次没有改动任何卡片；可以重试。'); }
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('整理结果不是一个对象。');
    // Field values stay as written: a string replaces, null clears, a missing field keeps (the model decides).
    const cards = Array.isArray(data.cards) ? data.cards.filter(card => card && typeof card === 'object') : [];
    const names = list => (Array.isArray(list) ? list : []).map(item => typeof item === 'string' ? item : item?.name).filter(name => typeof name === 'string');
    const retired = names(data.retired);
    // Cards that ended and come back (a revival, a reopened task): only when the result names them.
    const revived = names(data.revived);
    const reflection = data.reflection && typeof data.reflection === 'object' ? data.reflection : {};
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
    if (!Array.isArray(data.cards) && !merge.length && !retired.length && !revived.length && !Object.keys(reflection).length && !conflicts.length && !resolveConflicts.length) throw new Error('整理结果里没有 cards、retired 或 reflection。');
    return { cards, merge, retired, revived, reflection, conflicts, resolveConflicts };
}

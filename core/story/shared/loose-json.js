// JSON as models write it: reasoning wrappers (<think>, <think_nya>), code fences, single quotes, bare keys,
// trailing commas, raw newlines or unescaped inner quotes inside prose strings, and HTML comment shells.
const COMPLETE_REASONING_RE = /<(think_nya|report_nya|think|thinking|reasoning|thought|analysis)~?(?=[\s>/])[^>]*>[\s\S]*?<\/\1~?\s*>/gi;
const OPEN_REASONING_RE = /<(think_nya|report_nya|think|thinking|reasoning|thought|analysis)~?(?=[\s>])[^>]*>/i;

export function stripHtmlCommentShell(value) {
    return String(value || '').trim().replace(/^<!--\s*/, '').replace(/\s*-->$/, '').trim();
}

export function stripReasoningBlocks(value) {
    return String(value || '').replace(COMPLETE_REASONING_RE, '').trim();
}

export function hasUnclosedReasoningBlock(value) {
    const afterComplete = stripReasoningBlocks(value);
    return OPEN_REASONING_RE.test(afterComplete);
}

function findBalancedObjectSlice(body) {
    const start = body.indexOf('{');
    if (start < 0) return { json: '', truncated: false, foundStart: false };
    let depth = 0;
    let inQuote = '';
    for (let i = start; i < body.length; i++) {
        const ch = body[i];
        if (inQuote) {
            if (ch === '\\') {
                i++;
            } else if (ch === inQuote) {
                if (inQuote === "'" || isLikelyStringClose(body, i)) {
                    inQuote = '';
                }
            }
            continue;
        }
        if (ch === '"' || ch === "'") {
            inQuote = ch;
        } else if (ch === '{') {
            depth++;
        } else if (ch === '}') {
            depth--;
            if (depth === 0) {
                const rest = body.slice(i + 1);
                const lastBrace = body.lastIndexOf('}');
                // If there are no further braces, return this exact balanced object; otherwise fall back to outer span if valid.
                if (!/[{}]/.test(rest)) {
                    return { json: body.slice(start, i + 1), truncated: false, foundStart: true };
                }
                return { json: body.slice(start, lastBrace + 1), truncated: false, foundStart: true };
            }
        }
    }
    const fallbackEnd = body.lastIndexOf('}');
    if (fallbackEnd > start && depth <= 0) {
        return { json: body.slice(start, fallbackEnd + 1), truncated: false, foundStart: true };
    }
    return { json: '', truncated: true, foundStart: true };
}

export function extractJsonObjectSlice(raw, { tagName = '' } = {}) {
    const source = String(raw || '');
    if (tagName) {
        const tagRe = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}\\s*>`, 'i');
        const openOnlyRe = new RegExp(`<${tagName}\\b`, 'i');
        const closeRe = new RegExp(`<\\/${tagName}\\s*>`, 'i');
        const tagged = source.match(tagRe);
        if (tagged) {
            const inner = stripReasoningBlocks(tagged[1]).replace(/```(?:json)?/gi, '').trim();
            return findBalancedObjectSlice(stripHtmlCommentShell(inner));
        }
        if (openOnlyRe.test(source) && !closeRe.test(source)) {
            return { json: '', truncated: true, foundStart: true };
        }
    }
    const stripped = stripReasoningBlocks(source);
    if (hasUnclosedReasoningBlock(source)) {
        return { json: '', truncated: true, foundStart: false, unclosedReasoning: true };
    }
    const fences = [...stripped.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)];
    for (let idx = fences.length - 1; idx >= 0; idx--) {
        const candidate = stripHtmlCommentShell(fences[idx][1]);
        if (candidate.includes('{')) {
            const res = findBalancedObjectSlice(candidate);
            if (res.json || res.truncated) return res;
        }
    }
    if (/```(?:json)?\s*\{[\s\S]*$/i.test(stripped) && fences.length === 0) {
        const unfenced = stripped.replace(/^[\s\S]*?```(?:json)?/i, '').trim();
        return findBalancedObjectSlice(unfenced);
    }
    const body = stripHtmlCommentShell(stripped.replace(/```(?:json)?/gi, '').trim());
    return findBalancedObjectSlice(body);
}

function isLikelyStringClose(text, quoteIdx) {
    const rest = text.slice(quoteIdx + 1);
    if (/^\s*(?:[:,}\]]|$)/.test(rest)) return true;
    // Allow missing-comma newline before the next property key or closing bracket.
    if (/^\s*\r?\n\s*["'\p{L}_$\d\]\}]/u.test(rest)) return true;
    return false;
}

function readDoubleQuotedLoose(text, start) {
    let inner = '';
    for (let i = start + 1; i < text.length; i++) {
        const ch = text[i];
        if (ch === '\\') {
            const next = text[++i];
            if (next === undefined) throw new Error('字符串转义未结束。');
            if (next === "'") inner += "'";
            else inner += '\\' + next;
        } else if (ch === '"') {
            if (isLikelyStringClose(text, i)) {
                return { literal: `"${inner}"`, end: i + 1 };
            }
            inner += '\\"';
        } else if (ch === '\r') {
            continue;
        } else if (ch === '\n') {
            inner += '\\n';
        } else if (ch === '\t') {
            inner += '\\t';
        } else {
            inner += ch;
        }
    }
    throw new Error('字符串缺少结束引号。');
}

export function parseLooseObject(value) {
    const text = stripHtmlCommentShell(stripReasoningBlocks(value));
    try {
        return JSON.parse(text);
    } catch { /* fall through to loose tokenizer */ }
    let cleaned = '';
    for (let i = 0; i < text.length;) {
        const char = text[i];
        if (char === '"') {
            const { literal, end } = readDoubleQuotedLoose(text, i);
            if (/^\s*:/.test(text.slice(end)) && /"\s*$/.test(cleaned)) cleaned += ',';
            cleaned += literal;
            i = end;
        } else if (char === "'") {
            const end = stringEnd(text, i);
            let literal = text.slice(i, end);
            let inner = '';
            for (let j = 1; j < literal.length - 1; j++) {
                if (literal[j] === '\\') {
                    const next = literal[++j];
                    inner += next === "'" ? "'" : '\\' + next;
                } else if (literal[j] === '\r') {
                    continue;
                } else if (literal[j] === '\n') {
                    inner += '\\n';
                } else if (literal[j] === '\t') {
                    inner += '\\t';
                } else {
                    inner += literal[j] === '"' ? '\\"' : literal[j];
                }
            }
            literal = '"' + inner + '"';
            if (/^\s*:/.test(text.slice(end)) && /"\s*$/.test(cleaned)) cleaned += ',';
            cleaned += literal;
            i = end;
        } else if (char === ',' && /^,\s*[}\]]/.test(text.slice(i))) {
            i++;
        } else {
            const key = /^[\p{L}_$\d][\p{L}\p{N}_$]*(?=\s*:)/u.exec(text.slice(i));
            if (key && /[{,]\s*$/.test(cleaned)) {
                cleaned += JSON.stringify(key[0]);
                i += key[0].length;
            } else { cleaned += char; i++; }
        }
    }
    return JSON.parse(cleaned);
}

export function stringEnd(text, start) {
    const quote = text[start];
    for (let i = start + 1; i < text.length; i++) {
        if (text[i] === '\\') i++;
        else if (text[i] === quote) return i + 1;
    }
    throw new Error('字符串缺少结束引号。');
}

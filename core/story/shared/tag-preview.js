import { escapeRegExp, parseList, parseTagRule, POST_REPLY_TAGS, stripConfiguredTags, stripPostReplyTags } from './text.js';

export function tagRules(input) {
    const keys = new Map();
    for (const raw of parseList(String(input || '').replace(/>\s*</g, '>,<'))) {
        const key = parseTagRule(raw).key;
        if (key) keys.set(key.toLowerCase(), key);
    }
    return [...keys.values()];
}

export function tagRuleConflicts(includeRule, excludeRule) {
    const inc = parseTagRule(includeRule);
    const exc = parseTagRule(excludeRule);
    if (!inc.name || !exc.name) return false;
    if (inc.key.toLowerCase() === exc.key.toLowerCase()) return true;
    // Excluding bare `<details>` strips every `<details>` before `details:标题` can be read.
    return inc.kind === 'xml' && exc.kind === 'xml' && !exc.title && exc.name.toLowerCase() === inc.name.toLowerCase();
}

const NON_XML_START_END_RE = /(\[|【|={2,}|-{3,}|#{2,})?([A-Za-z][A-Za-z0-9_-]{1,40})_(START|BEGIN)(\]|】|\1)?/gi;
const NON_XML_DECO_OPEN_RE = /([▧▨▤▥▦▣◈◆◇❖✦✧★☆■□▪▫▸▹►§¤※]+)([A-Za-z_\u3400-\u9fff][\w.\-\u3400-\u9fff]{1,32})(\1|[:：])?/g;
const NON_XML_FRAME_OPEN_RE = /(={3,}|-{3,}|\*{3,})\s*([A-Za-z_\u3400-\u9fff][\w.\-\u3400-\u9fff]{1,24})\s*\1/g;
const NON_XML_BRACKET_OPEN_RE = /(\[|【)([A-Za-z_\u3400-\u9fff][\w.\-\u3400-\u9fff]{1,32})(\]|】)/g;

const matchingCloseWrap = open => open === '[' ? ']' : open === '【' ? '】' : (open || '');

function recordFoundTag(found, ruleName, exampleText, floor) {
    const key = ruleName.toLowerCase();
    if (!found.has(key)) {
        if (found.size >= 80) return;
        found.set(key, {
            name: ruleName,
            example: String(exampleText || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(0, 90),
            count: 0,
            floor,
        });
    }
    found.get(key).count++;
}

function scanNonXmlBlocks(clean, floor, found) {
    // 1. Asymmetric `*_START ... *_END` / `*_BEGIN ... *_END` blocks (optionally wrapped in [], 【】, ===, ---).
    const startEndRe = new RegExp(NON_XML_START_END_RE.source, 'gi');
    let m;
    while ((m = startEndRe.exec(clean))) {
        const [openTok, openWrap = '', base, , closeWrap = ''] = m;
        // Skip if wrapped in <...> (handled by XML scan) or mismatched bracket wrapper.
        const before = m.index > 0 ? clean[m.index - 1] : '';
        if (before === '<' || before === '/') continue;
        if (openWrap && closeWrap !== matchingCloseWrap(openWrap)) continue;
        if (!openWrap && closeWrap) continue;
        const endTokPattern = `${escapeRegExp(openWrap)}${escapeRegExp(base)}_END${escapeRegExp(closeWrap)}`;
        const endRe = new RegExp(endTokPattern, 'i');
        const rest = clean.slice(startEndRe.lastIndex);
        const endMatch = endRe.exec(rest);
        if (!endMatch) continue;
        const closeTok = endMatch[0];
        recordFoundTag(found, `${openTok} -> ${closeTok}`, rest.slice(0, endMatch.index), floor);
        startEndRe.lastIndex += endMatch.index + closeTok.length;
    }

    // 2. Decorative-symbol blocks like `▧VOICE_NOTE: ... ▧VOICE_NOTE▧` or `▧MEMO▧ ... ▧MEMO▧`.
    const decoRe = new RegExp(NON_XML_DECO_OPEN_RE.source, 'g');
    while ((m = decoRe.exec(clean))) {
        const [openTok, sym, label] = m;
        const closeRe = new RegExp(`${escapeRegExp(sym)}${escapeRegExp(label)}(?:${escapeRegExp(sym)})?`, 'i');
        const rest = clean.slice(decoRe.lastIndex);
        const endMatch = closeRe.exec(rest);
        if (!endMatch) continue;
        const closeTok = endMatch[0];
        const ruleName = openTok.toLowerCase() === closeTok.toLowerCase() ? openTok : `${openTok} -> ${closeTok}`;
        recordFoundTag(found, ruleName, rest.slice(0, endMatch.index), floor);
        decoRe.lastIndex += endMatch.index + closeTok.length;
    }

    // 3. Repeated ASCII frame delimiters like `===STATUS=== ... ===STATUS===` or `---NOTE--- ... ---/NOTE---`.
    const frameRe = new RegExp(NON_XML_FRAME_OPEN_RE.source, 'g');
    while ((m = frameRe.exec(clean))) {
        const [openTok, bar, label] = m;
        if (/_(?:START|BEGIN|END)$/i.test(label)) continue;
        const closeRe = new RegExp(`${escapeRegExp(bar)}\\s*\\/?${escapeRegExp(label)}\\s*${escapeRegExp(bar)}`, 'i');
        const rest = clean.slice(frameRe.lastIndex);
        const endMatch = closeRe.exec(rest);
        if (!endMatch) continue;
        const closeTok = endMatch[0];
        const ruleName = openTok.toLowerCase() === closeTok.toLowerCase() ? openTok : `${openTok} -> ${closeTok}`;
        recordFoundTag(found, ruleName, rest.slice(0, endMatch.index), floor);
        frameRe.lastIndex += endMatch.index + closeTok.length;
    }

    // 4. Explicitly closed bracket tags like `[VOICE_NOTE]...[/VOICE_NOTE]` or `【小剧场】...【/小剧场】`.
    const bracketRe = new RegExp(NON_XML_BRACKET_OPEN_RE.source, 'g');
    while ((m = bracketRe.exec(clean))) {
        const [openTok, openB, label, closeB] = m;
        if (closeB !== matchingCloseWrap(openB)) continue;
        if (/_(?:START|BEGIN|END)$/i.test(label)) continue;
        const closeRe = new RegExp(`${escapeRegExp(openB)}\\/${escapeRegExp(label)}${escapeRegExp(closeB)}`, 'i');
        const rest = clean.slice(bracketRe.lastIndex);
        const endMatch = closeRe.exec(rest);
        if (!endMatch) continue;
        recordFoundTag(found, openTok, rest.slice(0, endMatch.index), floor);
        bracketRe.lastIndex += endMatch.index + endMatch[0].length;
    }
}

// Local only. Count distinct floors as well as occurrences. Never treat chat markup as HTML.
export function previewTags(chat, state, draft, extract, bodyText) {
    const include = tagRules(draft.includeTags), exclude = tagRules(draft.excludeTags);
    const rules = { ...state.scanRules, mode: 'tag', includeTags: include.join(','), excludeTags: exclude.join(',') };
    const proposed = { ...state, scanRules: rules };
    const found = new Map(), samples = [];
    const start = Math.max(0, chat.length - 50);
    let matched = 0;
    for (let id = chat.length - 1; id >= start; id--) {
        const message = chat[id];
        if (!message?.mes || (message.is_system && rules.includeHidden === false)) continue;
        const raw = String(message.mes);
        const clean = stripPostReplyTags(raw);
        for (const match of clean.matchAll(/<([a-zA-Z_\u3400-\u9fff][\w.\-\u3400-\u9fff]{0,63})(?=[\s/>])[^>]*>/g)) {
            const name = match[1], key = name.toLowerCase();
            if (POST_REPLY_TAGS.includes(key) || ['br','hr','img','script','style'].includes(key)) continue;
            if (!found.has(key)) {
                if (found.size >= 80) continue;
                const closeRe = new RegExp(`</${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*>`, 'i');
                const example = clean.slice(match.index + match[0].length, match.index + match[0].length + 250)
                    .split(closeRe)[0].replace(/<[^>]*>/g, '').trim().slice(0, 90);
                found.set(key, { name, example, count: 0, floor: id });
            }
            found.get(key).count++;
        }
        scanNonXmlBlocks(clean, id, found);
        const segments = extract(raw, rules);
        matched += segments.length;
        const stripped = stripConfiguredTags(clean, exclude);
        const body = bodyText(raw, proposed);
        samples.push({ id, user: !!message.is_user, length: raw.length, removed: Math.max(0, raw.length - stripped.length),
            count: segments.length, summary: segments.map(s => s.content).join('\n').slice(0, 1800),
            body: body.slice(0, 1800), bodyLength: body.length });
    }
    return { tags: [...found.values()].sort((a,b) => b.count - a.count), samples, matched };
}

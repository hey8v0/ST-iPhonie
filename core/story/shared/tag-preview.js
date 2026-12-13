import { parseList, parseTagRule, POST_REPLY_TAGS, stripConfiguredTags, stripPostReplyTags } from './text.js';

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
    return !exc.title && exc.name.toLowerCase() === inc.name.toLowerCase();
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

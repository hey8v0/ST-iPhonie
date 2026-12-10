/**
 * Shared text helpers.
 *
 * Keep this module free of DOM, SillyTavern state, persistence and UI side
 * effects so the same transformations can be reused and verified in isolation.
 */

export function getHash(text) {
    let hash = 2166136261;
    for (let index = 0; index < text.length; index++) {
        hash ^= text.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
}

export function parseList(value) {
    return String(value || '')
        .split(/[,，\n]/)
        .map(item => item.trim())
        .filter(Boolean);
}

export function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function normalizeTagName(value) {
    const source = String(value || '').trim();
    const bracketed = source.match(/^<\/?\s*([^\s/>]+)/);
    if (bracketed?.[1]) {
        return bracketed[1].trim();
    }
    return source.replace(/^\/?/, '').replace(/\/?\s*>$/, '').trim();
}

// A tag rule may name a title after a colon: `details:章节摘要` is a <details> block whose own <summary> contains
// 章节摘要. Replies often hold several blocks of one tag (summary, options, feedback) that differ only in title.
export function parseTagRule(value) {
    const source = String(value || '').trim();
    const split = source.match(/^([^:：]+?)\s*[:：]\s*(.+)$/);
    const name = normalizeTagName(split ? split[1] : source);
    const title = split ? split[2].trim() : '';
    return { name, title, key: name && title ? `${name}:${title}` : name };
}

// The block's own title: the first <summary> inside it, without markup.
export function readBlockTitle(block) {
    const match = String(block || '').match(/<summary\b[^>]*>([\s\S]*?)<\/summary\s*>/i);
    return match ? match[1].replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim() : '';
}

function titleMatches(block, title) {
    return !title || readBlockTitle(block).toLowerCase().includes(title.toLowerCase());
}

const TAG_RE_CACHE = new Map();
function tagPatterns(tagName) {
    let entry = TAG_RE_CACHE.get(tagName);
    if (entry) return entry;
    const escapedTag = escapeRegExp(tagName);
    entry = {
        paired: new RegExp(`<${escapedTag}(?=\\s|>)[^>]*>[\\s\\S]*?<\\/${escapedTag}\\s*>`, 'gi'),
        selfClosing: new RegExp(`<${escapedTag}(?=\\s|/?>)[^>]*\\/\\s*>`, 'gi'),
        unpaired: new RegExp(`<\\/?${escapedTag}(?=\\s|/?>)[^>]*>`, 'gi'),
        tagged: new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'i'),
        allTagged: new RegExp(`<${tagName}[^>]*>[\\s\\S]*?<\\/${tagName}>`, 'gi'),
    };
    if (TAG_RE_CACHE.size > 256) TAG_RE_CACHE.delete(TAG_RE_CACHE.keys().next().value);
    TAG_RE_CACHE.set(tagName, entry);
    return entry;
}

// `unpaired` also drops a leftover opening or closing tag, such as an HTML <img src="…"> that has no end tag.
export function stripConfiguredTags(text, tags, { unpaired = false } = {}) {
    let result = String(text || '');
    for (const tag of tags) {
        const { name: tagName, title } = parseTagRule(tag);
        if (!tagName) continue;
        const p = tagPatterns(tagName);
        // A titled rule removes only the blocks with that title; the other blocks of the tag stay whole.
        if (title) {
            result = result.replace(p.paired, block => titleMatches(block, title) ? '' : block);
            continue;
        }
        result = result.replace(p.paired, '').replace(p.selfClosing, '');
        if (unpaired) result = result.replace(p.unpaired, '');
    }
    return result;
}

export function extractConfiguredTagBlocks(text, tags) {
    const source = String(text || '');
    const blocks = [];
    tags.forEach(tag => {
        const { name: tagName, title, key } = parseTagRule(tag);
        if (!tagName) return;
        const p = tagPatterns(tagName);
        const matches = (source.match(p.paired) || []).filter(content => titleMatches(content, title));
        matches.forEach(content => {
            // The rule itself, so a later re-read (source checks) finds the same blocks in the same order.
            blocks.push({ content: content.trim(), matchedTag: key });
        });
    });
    return blocks.filter(block => block.content);
}

export function filterTextByConfiguredTags(text, options = {}) {
    const excludeTags = Array.isArray(options.excludeTags) ? options.excludeTags : [];
    const includeTags = Array.isArray(options.includeTags) ? options.includeTags : [];
    const stripped = stripConfiguredTags(text, excludeTags);
    if (!includeTags.length) {
        return stripped.trim();
    }
    return extractConfiguredTagBlocks(stripped, includeTags)
        .map(block => block.content)
        .filter(Boolean)
        .join('\n\n')
        .trim();
}

export function extractTaggedContent(text, tagName) {
    const match = String(text || '').match(tagPatterns(tagName).tagged);
    return match ? match[1].trim() : '';
}

export function extractAllTaggedBlocks(text, tagName) {
    return String(text || '').match(tagPatterns(tagName).allTagged) || [];
}

export function removeExactTextBlock(text, block) {
    const source = String(text || '');
    const target = String(block || '');
    const index = source.indexOf(target);
    if (!target || index < 0) return null;
    const before = source.slice(0, index);
    let after = source.slice(index + target.length);
    if (/\r?\n$/.test(before) && /^\r?\n/.test(after)) after = after.replace(/^\r?\n/, '');
    return `${before}${after}`
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

export const POST_REPLY_TAGS = Object.freeze([
    'sfx', 'ambience', 'bgm', 'i-img', 'phone', 'iphone', 'iphonie', 'outfit',
]);

/**
 * Strips tags injected asynchronously after a story reply finishes (separate voice, sound, BGM, picture planning,
 * phone delivery, wardrobe tags) while keeping dialogue text intact even for tag-only voice formats.
 */
export function stripPostReplyTags(text) {
    let out = String(text || '');
    if (!out) return '';
    // Strip optional newline right before standalone post-reply tags so appended `\n<sfx>...` restores exact prose.
    out = out.replace(/(?:[ \t]*\r?\n)?<(sfx|ambience|bgm|i-img|phone|iphone|iphonie|outfit)(?=\s|>)[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
    out = stripConfiguredTags(out, POST_REPLY_TAGS, { unpaired: true });
    // Standard voice format appends <tts>...</tts> right after a quoted translation: drop the appended tag cleanly.
    out = out.replace(/([”」』"])\s*<(?:i-tts|tts)\b[^>]*>[\s\S]*?<\/(?:i-tts|tts)\s*>/gi, '$1');
    // Standalone / tag-only voice tags without preceding quotes: keep the spoken text field so prose isn't emptied.
    out = out.replace(/<(?:i-tts|tts)\b[^>]*>(?:[^|<]*\|[^|<]*\|)?([\s\S]*?)<\/(?:i-tts|tts)\s*>/gi, '$1');
    return out;
}

/**
 * Plugin-agnostic narrative prose extractor: strips code fences, HTML comments, thinking/script/style/details blocks
 * and [NAME_START]...[NAME_END] status panels, then unwraps any remaining XML/HTML tags (preserving prose inside
 * outer wrappers like <game> or <content>).
 */
export function extractCoreProse(text) {
    let out = stripPostReplyTags(text);
    if (!out) return '';
    out = out
        .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
        .replace(/^[ \t]*(`{3,}|~{3,})[^\r\n]*(?:\r?\n|$)[\s\S]*?(?:^[ \t]*\1[ \t]*\r?$|(?![\s\S]))/gm, ' ')
        .replace(/<(style|script|details|think_nya|report_nya|think|thinking|reasoning|thought|analysis)~?(?=[\s>/])[^>]*>[\s\S]*?(?:<\/\1~?\s*>|$)/gi, ' ')
        .replace(/\[([A-Za-z][\w-]*)_START\][\s\S]*?(?:\[\1_END\]|$)/g, ' ')
        .replace(/<\/?[A-Za-z\u4e00-\u9fff][\w\u4e00-\u9fff:-]*(?:\s[^<>]*)?>/g, ' ');
    return out.replace(/\s+/g, ' ').trim();
}

/**
 * Builds a compact (<150 B) fingerprint + 4 ordered checkpoint slices of the core prose so third-party plugins
 * injecting arbitrary unknown tags (小剧场, 生图提示词, 状态栏, 选项, 变量块) anywhere around or after the story
 * never trigger false "正文发生变化" errors on the same swipe.
 */
export function buildProseAnchors(text) {
    const prose = extractCoreProse(text);
    if (!prose) return { proseRevision: getHash(''), proseLength: 0, proseAnchors: [] };
    const anchors = [];
    if (prose.length < 48) {
        anchors.push(prose);
    } else {
        const count = prose.length < 96 ? 2 : 4;
        const win = Math.min(28, Math.floor(prose.length / count));
        const maxStart = prose.length - win;
        for (let i = 0; i < count; i++) {
            const at = Math.round((maxStart * i) / (count - 1));
            const slice = prose.slice(at, at + win);
            if (slice && anchors.at(-1) !== slice) anchors.push(slice);
        }
    }
    return {
        proseRevision: getHash(prose),
        proseLength: prose.length,
        proseAnchors: anchors,
    };
}

export function proseStillIntact(currentText, expected) {
    if (!expected || (!expected.proseRevision && !Array.isArray(expected.proseAnchors))) return false;
    const current = extractCoreProse(currentText);
    if (expected.proseRevision && getHash(current) === expected.proseRevision) return true;
    const anchors = Array.isArray(expected.proseAnchors) ? expected.proseAnchors.filter(Boolean) : [];
    if (!anchors.length || !current) return false;
    if ((expected.proseLength ?? anchors[0].length) < 8) {
        const needle = anchors[0];
        return current === needle || current.startsWith(`${needle} `) || current.endsWith(` ${needle}`);
    }
    let cursor = 0;
    let matched = 0;
    for (const anchor of anchors) {
        const idx = current.indexOf(anchor, cursor);
        if (idx >= 0) {
            matched += 1;
            cursor = idx + 1;
        }
    }
    const required = anchors.length <= 2 ? anchors.length : Math.max(2, anchors.length - 1);
    return matched >= required;
}

export function stripTableEditTags(text) {
    return String(text || '')
        .replace(/<tableThink>[\s\S]*?<\/tableThink>/gi, '')
        .replace(/<tableEdit>[\s\S]*?<\/tableEdit>/gi, '')
        .trim();
}

export function matchesAnyKeyword(text, keywords) {
    const source = String(text || '').toLowerCase();
    return keywords.some(keyword => source.includes(String(keyword).toLowerCase()));
}

export function normalizeSearchText(value) {
    return String(value || '')
        .toLowerCase()
        .replace(/\s+/g, '')
        .replace(/[：:：]/g, ':')
        .trim();
}

export function countKeywordHits(text, keywords = []) {
    const source = String(text || '').toLowerCase();
    return keywords.reduce((count, keyword) => {
        const needle = String(keyword || '').trim().toLowerCase();
        return needle && source.includes(needle) ? count + 1 : count;
    }, 0);
}

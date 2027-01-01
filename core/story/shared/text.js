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

export function normalizeChineseWeekdays(value = '') {
    return String(value || '')
        .replace(/(?:星期|礼拜)([一二三四五六日天])/g, (_, d) => `周${d === '天' ? '日' : d}`)
        .replace(/周天/g, '周日');
}

const PAIR_RULE_RE = /^(.+?)\s*(?:->|→)\s*(.+)$/;
const XML_TAG_NAME_RE = /^[a-zA-Z_\u3400-\u9fff][\w.\-\u3400-\u9fff]*$/;
const DECORATIVE_DELIM_RE = /^([▧▨▤▥▦▣◈◆◇❖✦✧★☆■□▪▫▸▹►§¤※]+)([A-Za-z_\u3400-\u9fff][\w.\-\u3400-\u9fff]{0,63})\1$/;

export function normalizeTagName(value) {
    const source = String(value || '').trim();
    const bracketed = source.match(/^<\/?\s*([^\s/>]+)/);
    if (bracketed?.[1]) {
        return bracketed[1].trim();
    }
    return source.replace(/^\/?/, '').replace(/\/?\s*>$/, '').trim();
}

// Supports:
// 1. Asymmetric custom start/end markers: `INS_CHAT_START -> INS_CHAT_END`, `▧VOICE_NOTE: -> ▧VOICE_NOTE▧`
// 2. Titled XML blocks: `details:章节摘要` (a <details> block whose own <summary> contains 章节摘要)
// 3. Standard XML/HTML tags: `think`, `<status>`, `小剧场`
// 4. Non-XML custom delimiters: `▧VOICE_NOTE▧`, `▧VOICE_NOTE`, `===NOTE===`, `[VOICE_NOTE]`, `【小剧场】`
export function parseTagRule(value) {
    const source = String(value || '').trim();
    if (!source) return { kind: 'xml', name: '', title: '', key: '' };

    const pair = source.match(PAIR_RULE_RE);
    if (pair) {
        const start = pair[1].trim();
        const end = pair[2].trim();
        if (start && end) {
            const key = `${start} -> ${end}`;
            return { kind: 'pair', start, end, name: key, title: '', key };
        }
    }

    const split = source.match(/^([^:：]+?)\s*[:：]\s*(.+)$/);
    if (split) {
        const candidate = normalizeTagName(split[1]);
        if (candidate && XML_TAG_NAME_RE.test(candidate)) {
            const title = split[2].trim();
            return { kind: 'xml', name: candidate, title, key: title ? `${candidate}:${title}` : candidate };
        }
    }

    const xmlCandidate = normalizeTagName(source);
    if (xmlCandidate && (source.startsWith('<') || source.endsWith('>') || XML_TAG_NAME_RE.test(xmlCandidate))) {
        return { kind: 'xml', name: xmlCandidate, title: '', key: xmlCandidate };
    }

    return { kind: 'delimiter', marker: source, name: source, title: '', key: source };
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

const CUSTOM_RE_CACHE = new Map();
function customRulePatterns(rule) {
    const cacheKey = `${rule.kind}:${rule.key}`;
    let entry = CUSTOM_RE_CACHE.get(cacheKey);
    if (entry) return entry;

    if (rule.kind === 'pair') {
        const escStart = escapeRegExp(rule.start);
        const escEnd = escapeRegExp(rule.end);
        const parts = [];
        if (rule.start.length >= 2) parts.push(escStart);
        if (rule.end.length >= 2 && rule.end.toLowerCase() !== rule.start.toLowerCase()) parts.push(escEnd);
        entry = {
            paired: new RegExp(`${escStart}[\\s\\S]*?${escEnd}`, 'gi'),
            unpaired: parts.length ? new RegExp(`(?:${parts.join('|')})`, 'gi') : null,
        };
    } else {
        const marker = rule.marker || rule.name;
        const sq = marker.match(/^\[([^\]]+)\]$/);
        const cn = marker.match(/^【([^】]+)】$/);
        const deco = marker.match(DECORATIVE_DELIM_RE);
        if (sq) {
            const inner = escapeRegExp(sq[1].replace(/^\/+/, '').trim());
            entry = {
                paired: new RegExp(`\\[${inner}\\][\\s\\S]*?\\[\\/?${inner}\\]`, 'gi'),
                unpaired: inner ? new RegExp(`\\[\\/?${inner}\\]`, 'gi') : null,
            };
        } else if (cn) {
            const inner = escapeRegExp(cn[1].replace(/^\/+/, '').trim());
            entry = {
                paired: new RegExp(`【${inner}】[\\s\\S]*?【\\/?${inner}】`, 'gi'),
                unpaired: inner ? new RegExp(`【\\/?${inner}】`, 'gi') : null,
            };
        } else if (deco) {
            // e.g. `▧VOICE_NOTE▧`: matches both `▧VOICE_NOTE▧...▧VOICE_NOTE▧` and `▧VOICE_NOTE:...▧VOICE_NOTE▧`
            const sym = escapeRegExp(deco[1]);
            const body = escapeRegExp(deco[2]);
            const full = `${sym}${body}${sym}`;
            const open = `(?:${full}|${sym}${body}[:：])`;
            entry = {
                paired: new RegExp(`${open}[\\s\\S]*?${full}`, 'gi'),
                unpaired: new RegExp(`(?:${full}|${sym}${body}[:：])`, 'gi'),
            };
        } else {
            const esc = escapeRegExp(marker);
            const lead = marker.match(/^([^\w\u3400-\u9fff\s<>]+)/)?.[1] || '';
            const closeTail = lead && !marker.endsWith(lead) ? `(?:${escapeRegExp(lead)})?` : '';
            entry = {
                paired: new RegExp(`${esc}[\\s\\S]*?${esc}${closeTail}`, 'gi'),
                unpaired: marker.length >= 2 ? new RegExp(`${esc}${closeTail}`, 'gi') : null,
            };
        }
    }

    if (CUSTOM_RE_CACHE.size > 256) CUSTOM_RE_CACHE.delete(CUSTOM_RE_CACHE.keys().next().value);
    CUSTOM_RE_CACHE.set(cacheKey, entry);
    return entry;
}

// `unpaired` also drops a leftover opening or closing tag, such as an HTML <img src="…"> that has no end tag.
export function stripConfiguredTags(text, tags, { unpaired = false } = {}) {
    let result = String(text || '');
    for (const tag of tags) {
        const rule = parseTagRule(tag);
        if (!rule.name) continue;
        if (rule.kind === 'xml') {
            const p = tagPatterns(rule.name);
            // A titled rule removes only the blocks with that title; the other blocks of the tag stay whole.
            if (rule.title) {
                result = result.replace(p.paired, block => titleMatches(block, rule.title) ? '' : block);
                continue;
            }
            result = result.replace(p.paired, '').replace(p.selfClosing, '');
            if (unpaired) result = result.replace(p.unpaired, '');
            continue;
        }
        const p = customRulePatterns(rule);
        result = result.replace(p.paired, '');
        if (unpaired && p.unpaired) result = result.replace(p.unpaired, '');
    }
    return result;
}

export function extractConfiguredTagBlocks(text, tags) {
    const source = String(text || '');
    const blocks = [];
    tags.forEach(tag => {
        const rule = parseTagRule(tag);
        if (!rule.name) return;
        const p = rule.kind === 'xml' ? tagPatterns(rule.name) : customRulePatterns(rule);
        const matches = (source.match(p.paired) || []).filter(content => rule.kind !== 'xml' || titleMatches(content, rule.title));
        matches.forEach(content => {
            // The rule itself, so a later re-read (source checks) finds the same blocks in the same order.
            blocks.push({ content: content.trim(), matchedTag: rule.key });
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
    'sfx', 'ambience', 'bgm', 'i-img', 'phone', 'iphone', 'iphonie', 'outfit', 'economyEvents', 'storySettlement',
]);

// Strips ST-iPhonie / structured picture-prompt blocks while keeping genuine HTML <img src="..."> tags intact.
const PICTURE_PROMPT_FIELD_START_RE = /^\s*(?:[-•·*]\s*)?(?:\*\*)?(?:位置|画幅|尺寸|场景|基础|描述|角色|人物|主角|新外貌|登记|外貌变化)(?:\*\*)?\s*[:：]/;
const FENCED_PIC_PROMPT_RE = /(?:[ \t]*\r?\n)?```(?:img|i-img|xml|html)?[ \t]*\r?\n\s*<(img|i-img|img-prompt|img_prompt)(?=[\s/>])([^<>]*)>([\s\S]*?)<\/\1\s*>\s*\r?\n```/gi;
const PAIRED_PIC_PROMPT_RE = /(?:[ \t]*\r?\n)?<(img|img-prompt|img_prompt)(?=[\s/>])([^<>]*)>((?:(?!<\/?(?:img|img-prompt|img_prompt)(?=[\s/>]))[\s\S])*?)<\/\1\s*>/gi;
const ESCAPED_PIC_PROMPT_RE = /(?:[ \t]*\r?\n)?&lt;(i-img|img|img-prompt|img_prompt)(?=[\s/&])((?:(?!&gt;)[\s\S])*)&gt;((?:(?!&lt;\/?(?:i-img|img|img-prompt|img_prompt)(?=[\s/&]))[\s\S])*?)&lt;\/\1\s*&gt;/gi;
const SINGLE_PIC_PROMPT_RE = /(?:[ \t]*\r?\n)?<(?:i-img|img)(?=[\s/>])([^<>]*\bprompt\s*=[^<>]*)\/?>/gi;
const ESCAPED_SINGLE_PIC_PROMPT_RE = /(?:[ \t]*\r?\n)?&lt;(?:i-img|img)(?=[\s/&])((?:(?!&gt;)[\s\S])*\bprompt\s*=(?:(?!&gt;)[\s\S])*)\/?&gt;/gi;
const TRAILING_UNCLOSED_IMG_PROMPT_RE = /(?:[ \t]*\r?\n)?<img(?=[\s>])([^<>]*)>([\s\S]*)$/i;

/**
 * Strips tags injected asynchronously after a story reply finishes (separate voice, sound, BGM, picture planning,
 * phone delivery, wardrobe tags, inline economy settlement blocks) while keeping dialogue text intact even for tag-only voice formats.
 */
export function stripPostReplyTags(text) {
    let out = String(text || '');
    if (!out) return '';
    // Strip picture-prompt blocks (<img>...</img>, <img prompt="...">, fenced or HTML-escaped) without touching real HTML <img src="...">.
    out = out.replace(FENCED_PIC_PROMPT_RE, (full, tag, attrs) => /\bsrc\s*=/i.test(attrs || '') ? full : '');
    out = out.replace(PAIRED_PIC_PROMPT_RE, (full, tag, attrs) => tag.toLowerCase() === 'img' && /\bsrc\s*=/i.test(attrs || '') ? full : '');
    out = out.replace(ESCAPED_PIC_PROMPT_RE, (full, tag, attrs) => tag.toLowerCase() === 'img' && /\bsrc\s*=/i.test(attrs || '') ? full : '');
    out = out.replace(SINGLE_PIC_PROMPT_RE, (full, attrs) => /\bsrc\s*=/i.test(attrs || '') ? full : '');
    out = out.replace(ESCAPED_SINGLE_PIC_PROMPT_RE, (full, attrs) => /\bsrc\s*=/i.test(attrs || '') ? full : '');
    out = out.replace(TRAILING_UNCLOSED_IMG_PROMPT_RE, (full, attrs, body) => (
        !/\bsrc\s*=/i.test(attrs || '') && PICTURE_PROMPT_FIELD_START_RE.test(body || '') ? '' : full
    ));
    // Strip optional newline right before standalone post-reply tags so appended `\n<sfx>...` restores exact prose.
    out = out.replace(/(?:[ \t]*\r?\n)?<(sfx|ambience|bgm|i-img|phone|iphone|iphonie|outfit|economyEvents|storySettlement)(?=\s|>)[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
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

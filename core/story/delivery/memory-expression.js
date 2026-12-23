/**
 * Phase 5B: Structured Memory Expression & Temporal/Source Boundaries.
 *
 * Design principles:
 * - Build provenance-bearing structured memory items FIRST, then serialize concisely.
 * - Clearly distinguish current scene, ongoing facts, past experiences (summaries),
 *   historical verbatim excerpts, and open/pending matters; omit empty categories.
 * - Wrap historical verbatim excerpts in explicit start/end boundaries (`<history_excerpt>`)
 *   with 100% lossless escaping of pseudo-closing tags and frame markers (never mutating chat).
 * - Separate event occurrence time, recollection/flashback time, and current time;
 *   never derive days from floor counts; never let historical frames overwrite current scene.
 * - Never package summaries as direct verbatim quotes; never expose internal scoring numbers
 *   (`重排`/`相似度`) or internal `AM` identifiers to the generation model.
 * - Atomic clipping guard: never leave an unclosed tag or strip temporal/source qualifiers.
 * - Supports clean `'legacy'` mode for dev/test A/B comparison & rollback (without ever
 *   weakening Phase 5C POV or timeline isolation).
 *
 * Pure module: no DOM, no host, no persistence, 0 LLM requests, zero regex lookbehinds.
 */

export const EXPRESSION_MODES = Object.freeze({
    STRUCTURED: 'structured',
    LEGACY: 'legacy',
});

export const MEMORY_ITEM_CATEGORIES = Object.freeze({
    CURRENT_SCENE: 'current_scene',
    ONGOING_FACT: 'ongoing_fact',
    PAST_EXPERIENCE: 'past_experience',
    VERBATIM_EXCERPT: 'verbatim_excerpt',
    OPEN_MATTER: 'open_matter',
});

export const HISTORY_EXCERPT_OPEN = '<history_excerpt>';
export const HISTORY_EXCERPT_CLOSE = '</history_excerpt>';
export const VECTOR_SECTION_HEADING = '## 向量召回记忆\n';
export const AMBIGUITY_GUARD_LINE = '（以下存在多条可能相关的历史记录，未能唯一对应，人物可按自身所知自然确认，无需强行下结论。）\n';

const FLASHBACK_CONTENT_RE = /(?:回忆起?|回想起?|想起(?:当年|从前|过去|去年|前年|昔日|曾经|那年|那晚|那天|往事)|翻出[^，,。！？!?]{0,12}(?:旧信|旧日记)|(?:旧信|旧日记)(?:中|里)(?:写着|记着)|多年前|三年前|五年前|十年前|回忆中|回忆里|倒叙|\b(?:flashback|remembered\s+when|recalled\s+how)\b)/i;
const PRESENT_ACTION_ANCHOR_RE = /(?:此刻|眼下|如今已|后来已|实际已|所以今天|随即|当即|单膝跪地|向[^，,。！？!?\n]{1,6}求婚|当场|今天决定|亲手把|亲手递)/;
const DREAM_CONTENT_RE = /(?:做了?(?:一个|个|场)?(?:噩梦|美梦|怪梦|长梦|梦)|梦里|梦中|梦境|惊醒后发现|从梦中惊醒|原来是一场梦|南柯一梦|\b(?:nightmare|in\s+a\s+dream|woke\s+up\s+from\s+a\s+dream)\b)/i;
const JOKE_OR_PLAY_RE = /(?:开玩笑(?:说|道)?|纯属戏言|只是戏言|戏言|玩笑话|逗(?:他|她|你)玩|戏中戏|排演时[^，,。！？!?\n]{0,16}假装|台词里假装|在舞台上假装|假装背叛|笑作一团|\b(?:just\s+joking|kidding|play-within-a-play)\b)/i;
const PLAN_UNCONFIRMED_RE = /(?:原计划|原本打算|打算(?:刻|送|去|买|给|交|藏|换)|准备(?:刻|送|去|买|给|交|藏|换|明天|明日|次日|之后)|计划(?:要|把|将|刻|送|去|在)|约定(?:明天|明日|次日|日后|之后|满月前|月底前)|承诺(?:日后|以后|会|将|一定)|答应(?:明天|明日|日后|以后|会|将)|\b(?:planned\s+to|intended\s+to|promised\s+to)\b)/i;
const PLAN_EXECUTED_OR_CANCELLED_RE = /(?:已经(?:刻|送|完成|兑现|归还|交付|取消|作废)|最后(?:实刻|实际|改刻|改为|只刻|取消|放弃)|实际(?:刻了|改刻|改为|去|交|送)|如约|按约|兑现(?:了)?|履行(?:了)?|取消(?:了)?|作废|毁约|没去成|改成了)/i;
const RUMOR_OR_SPEC_RE = /(?:【(?:推测|传闻)】|传闻|谣传|谣言|传言|未经证实|尚未证实|坊间传|道听途说|纯粹猜测|只是推测|疑似(?:被|遭|为|是))/;
const HEARSAY_CLAIM_RE = /(?:【自述】|口口声声|转述|听人说|听别人说|据[^，,。！？!?\n]{1,6}声称)/;
const REFUTED_RE = /(?:已被反驳|已被澄清|纯属谣言|子虚乌有|绝无此事|已推翻|证伪)/;
const DISPUTED_RE = /(?:存在争议|存在分歧|说法不一|尚未证实谁对)/;
const OPEN_MATTER_RE = /(?:未回收伏笔|未解|待办|尚未兑现|约定|承诺|期限|截止|待查|未了)/;
const EXPLICIT_TIME_IN_TITLE_RE = /(?:第[一二三四五六七八九十百千0-9]+[天日夜周月年]|(?:1\d|20)\d{2}年\d{1,2}月\d{1,2}日(?:\s*\d{1,2}:\d{2})?|(?:正|二|三|四|五|六|七|八|九|十|冬|腊|\d{1,2})月(?:初[一二三四五六七八九十]|十[一二三四五六七八九]|廿[一二三四五六七八九]?|三十|\d{1,2}[日号])|清明|谷雨|立春|立夏|立秋|立冬|夏至|冬至|中秋|除夕|初春|深秋|寒冬|盛夏|次日|翌日|当晚|清晨|午后|傍晚|深夜)/;
const INTERNAL_AM_ID_RE = /\bAM[-_#]?\d+\b/g;

export function resolveExpressionMode(configOrState = null) {
    const mode = configOrState?.memoryExpressionMode
        ?? configOrState?.expressionMode
        ?? configOrState?.vectorMemory?.memoryExpressionMode;
    return mode === EXPRESSION_MODES.LEGACY ? EXPRESSION_MODES.LEGACY : EXPRESSION_MODES.STRUCTURED;
}

function escapeRegExpLiteral(str = '') {
    return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeCustomMarkers(customMarkers = []) {
    if (!Array.isArray(customMarkers) || !customMarkers.length) return [];
    const seen = new Set();
    const out = [];
    for (const raw of customMarkers) {
        const m = String(raw || '').trim();
        if (!m || m.length < 3 || m === '{{memory}}' || seen.has(m)) continue;
        seen.add(m);
        out.push(m);
    }
    return out;
}

/**
 * 100% lossless escaping for historical excerpt content so pseudo-closing tags,
 * pseudo-section headings, pseudo item headers (`- 来源：`), or custom template delimiters
 * inside historical dialogue/prose can NEVER break out of `<history_excerpt>` or outer memory blocks,
 * without modifying saved chat.
 */
export function escapeHistoryExcerpt(raw = '', { customMarkers = [] } = {}) {
    let text = String(raw || '');
    if (!text) return '';
    // 1. Escape existing entity-like forms of our target markers so unescape is strictly bijective.
    text = text.replace(/&((?:amp;)*)lt;(\/?history_excerpt\b)/gi, '&$1amp;lt;$2');
    text = text.replace(/&((?:amp;)*)#x3010;(剧情剪辑台[：:])/g, '&$1amp;#x3010;$2');
    text = text.replace(/(^|\n)&((?:amp;)*)#x2d;(\s*来源[：:])/g, '$1&$2amp;#x2d;$3');
    text = text.replace(/(^|\n)&((?:amp;)*)#x23;(#\s*(?:向量召回记忆|普通剧情摘要|阶段总结|剧情事实|主线与伏笔))/g, '$1&$2amp;#x23;$3');
    // 2. Neutralize literal opening/closing history_excerpt tags, outer frame markers, and pseudo section/item lines.
    text = text.replace(/<(\/?history_excerpt\b)/gi, '&lt;$1');
    text = text.replace(/【(剧情剪辑台[：:])/g, '&#x3010;$1');
    text = text.replace(/(^|\n)-(\s*来源[：:])/g, '$1&#x2d;$2');
    text = text.replace(/(^|\n)#(#\s*(?:向量召回记忆|普通剧情摘要|阶段总结|剧情事实|主线与伏笔))/g, '$1&#x23;$2');
    // 3. Neutralize any custom template boundary markers losslessly via first-char hex entity.
    for (const marker of normalizeCustomMarkers(customMarkers)) {
        const firstHex = marker.codePointAt(0).toString(16);
        const tailEsc = escapeRegExpLiteral(marker.slice(1));
        const existingRe = new RegExp(`&((?:amp;)*)#x${firstHex};(${tailEsc})`, 'g');
        text = text.replace(existingRe, `&$1amp;#x${firstHex};$2`);
        const litRe = new RegExp(escapeRegExpLiteral(marker), 'g');
        text = text.replace(litRe, `&#x${firstHex};${marker.slice(1)}`);
    }
    return text;
}

/**
 * Lossless inverse of `escapeHistoryExcerpt`.
 * Invariant: `unescapeHistoryExcerpt(escapeHistoryExcerpt(s, opts), opts) === s` for all strings `s`.
 */
export function unescapeHistoryExcerpt(escaped = '', { customMarkers = [] } = {}) {
    let text = String(escaped || '');
    if (!text) return '';
    for (const marker of [...normalizeCustomMarkers(customMarkers)].reverse()) {
        const firstHex = marker.codePointAt(0).toString(16);
        const tailEsc = escapeRegExpLiteral(marker.slice(1));
        const litRe = new RegExp(`&#x${firstHex};(${tailEsc})`, 'g');
        text = text.replace(litRe, `${marker[0]}$1`);
        const ampRe = new RegExp(`&((?:amp;)*)amp;#x${firstHex};(${tailEsc})`, 'g');
        text = text.replace(ampRe, `&$1#x${firstHex};$2`);
    }
    text = text.replace(/&lt;(\/?history_excerpt\b)/gi, '<$1');
    text = text.replace(/&#x3010;(剧情剪辑台[：:])/g, '【$1');
    text = text.replace(/(^|\n)&#x2d;(\s*来源[：:])/g, '$1-$2');
    text = text.replace(/(^|\n)&#x23;(#\s*(?:向量召回记忆|普通剧情摘要|阶段总结|剧情事实|主线与伏笔))/g, '$1#$2');
    text = text.replace(/&((?:amp;)*)amp;lt;(\/?history_excerpt\b)/gi, '&$1lt;$2');
    text = text.replace(/&((?:amp;)*)amp;#x3010;(剧情剪辑台[：:])/g, '&$1#x3010;$2');
    text = text.replace(/(^|\n)&((?:amp;)*)amp;#x2d;(\s*来源[：:])/g, '$1&$2#x2d;$3');
    text = text.replace(/(^|\n)&((?:amp;)*)amp;#x23;(#\s*(?:向量召回记忆|普通剧情摘要|阶段总结|剧情事实|主线与伏笔))/g, '$1&$2#x23;$3');
    return text;
}

/**
 * Strips internal AM-numbered IDs and redundant internal anchor noise from display titles
 * while preserving explicit dates, scene completeness labels, and user-meaningful titles.
 */
export function sanitizeDisplayTitle(rawTitle = '', fallback = '历史记录') {
    let title = String(rawTitle || '').replace(INTERNAL_AM_ID_RE, '').replace(/\s{2,}/g, ' ').trim();
    // Remove verbose `(锚点 #N)` suffix while keeping `#start-#end` / date / event title intact.
    title = title.replace(/（锚点\s*#\d+）/g, '').trim();
    return title || fallback;
}

/**
 * Extracts explicit in-story time if recorded; NEVER derives days/months from floor numbers.
 */
export function extractExplicitDisplayTime(hit = {}) {
    const direct = String(hit?.storyTime || hit?.time || '').trim();
    if (direct && !/^未知$/.test(direct)) return direct;
    const title = String(hit?.title || '');
    const mTitle = title.match(EXPLICIT_TIME_IN_TITLE_RE);
    if (mTitle) return mTitle[0];
    return '';
}

/**
 * Classifies a recall hit into structured provenance, temporal status, and verbatim eligibility.
 */
export function classifyHitExpressionMeta(hit = {}, options = {}) {
    const wantsVerbatimQuote = Boolean(options?.wantsVerbatimQuote);
    const rawText = String(hit?.text || '');
    const isStateChain = Boolean(hit?.isDerivedStateChain);
    const isSceneMulti = Boolean(hit?.isSceneReadback && Array.isArray(hit?.sourceFloors) && hit.sourceFloors.length > 1);
    const isVerbatim = !isStateChain && !hit?.isSavedSummary && !hit?.isFactMilestone && !hit?.isEventProjection
        && (hit?.recallTier === 'full' || hit?.isSceneReadback === true);
    const isChapter = Boolean(hit?.recallTier === 'event' || (hit?.isSavedSummary && ['stage', 'epic'].includes(hit?.summaryType)));

    let category = MEMORY_ITEM_CATEGORIES.PAST_EXPERIENCE;
    if (isStateChain) category = MEMORY_ITEM_CATEGORIES.ONGOING_FACT;
    else if (isVerbatim) category = MEMORY_ITEM_CATEGORIES.VERBATIM_EXCERPT;
    else if (hit?.isOpenMatter || (hit?.isFactMilestone && OPEN_MATTER_RE.test(rawText) && !/已了|已兑现|已完成|已取消|已归还/.test(rawText))) {
        category = MEMORY_ITEM_CATEGORIES.OPEN_MATTER;
    }

    let tierLabel = '摘要';
    if (isStateChain) tierLabel = '状态链摘要';
    else if (isSceneMulti) tierLabel = hit.sceneComplete ? '场景回读·完整' : '场景回读·局部';
    else if (isVerbatim) tierLabel = '历史原文';
    else if (isChapter) tierLabel = '阶段摘要';
    else if (hit?.isFactMilestone) tierLabel = '历程记录';
    else if (hit?.isEventProjection) tierLabel = wantsVerbatimQuote ? '事件摘要·非原话' : '事件摘要';
    else if (wantsVerbatimQuote) tierLabel = '摘要·非原话';

    const temporalTag = String(hit?.temporalTag || '').trim();
    const temporalRole = String(hit?.temporalRole || '').trim();
    const temporalNote = String(hit?.temporalNote || '').trim();

    const unquotedText = rawText.replace(/[「『“"][^「」『』“”"\n]{1,180}[」』”"]/g, ' ');
    let temporalStatus = '';
    if (isStateChain) {
        temporalStatus = '状态演变';
    } else if (temporalTag === '已被反驳' || temporalRole === 'refuted' || REFUTED_RE.test(temporalTag)) {
        temporalStatus = '已被反驳';
    } else if (temporalTag === '状态存在争议' || temporalRole === 'disputed' || DISPUTED_RE.test(temporalTag)) {
        temporalStatus = '存在分歧';
    } else if (DREAM_CONTENT_RE.test(unquotedText)) {
        temporalStatus = '梦境片段，非现实事实';
    } else if (JOKE_OR_PLAY_RE.test(rawText)) {
        temporalStatus = '玩笑/假定，非现实事实';
    } else if (temporalTag === '尚未证实' || temporalRole === 'rumor' || RUMOR_OR_SPEC_RE.test(unquotedText)) {
        temporalStatus = '未证实';
    } else if (temporalTag === '角色认知' || temporalRole === 'belief' || HEARSAY_CLAIM_RE.test(unquotedText)) {
        temporalStatus = '角色转述';
    } else if (temporalTag === '已失效' || temporalRole === 'invalidated') {
        temporalStatus = '已失效';
    } else if (FLASHBACK_CONTENT_RE.test(unquotedText) && !PRESENT_ACTION_ANCHOR_RE.test(rawText)) {
        temporalStatus = '回忆片段，非当前状态';
    } else if (PLAN_UNCONFIRMED_RE.test(unquotedText) && !PLAN_EXECUTED_OR_CANCELLED_RE.test(rawText)) {
        temporalStatus = '当时计划，未确认落实';
    } else if (temporalTag === '历史状态' || temporalRole === 'historical' || temporalRole === 'origin' || temporalRole === 'intermediate') {
        temporalStatus = '此前状态，已更新';
    } else if (temporalTag === '当前有效' || temporalRole === 'current') {
        temporalStatus = '当前有效';
    } else if (isVerbatim) {
        temporalStatus = '此前情境';
    } else if (!extractExplicitDisplayTime(hit)) {
        temporalStatus = '此前';
    }

    const explicitTime = extractExplicitDisplayTime(hit);
    const sourceFloors = Array.isArray(hit?.sourceFloors) && hit.sourceFloors.length
        ? hit.sourceFloors.filter(Number.isInteger)
        : (Number.isInteger(Number(hit?.messageId)) && Number(hit.messageId) < Number.MAX_SAFE_INTEGER
            ? [Number(hit.messageId)]
            : []);

    const sourceTitle = sanitizeDisplayTitle(
        hit?.title,
        explicitTime ? `${explicitTime} 剧情记录` : '此前剧情记录',
    );

    // Compact temporal note only if it carries distinct information beyond the header tag.
    let compactNote = '';
    if (temporalNote && !isStateChain) {
        const redundant = temporalNote === '历史旧状态'
            || temporalNote === temporalStatus
            || temporalNote === temporalTag;
        if (!redundant) {
            compactNote = temporalNote.replace(INTERNAL_AM_ID_RE, '').trim();
        }
    }

    return {
        category,
        tierLabel,
        temporalStatus,
        explicitTime,
        timeLabel: explicitTime || '此前',
        isVerbatim,
        isStateChain,
        isSceneMulti,
        sourceTitle,
        sourceFloors,
        compactNote,
    };
}

/**
 * Builds structured, provenance-bearing memory items from raw recall hits before serialization.
 */
export function buildStructuredMemoryItems(hits = [], options = {}) {
    if (!Array.isArray(hits) || !hits.length) return [];
    return hits.filter(Boolean).map(hit => {
        const meta = classifyHitExpressionMeta(hit, options);
        return {
            id: String(hit.id || ''),
            memoryHash: String(hit.memoryHash || ''),
            sourceGroup: String(hit.sourceGroup || ''),
            ...meta,
            rawText: String(hit.text || '').trim(),
            hit,
        };
    });
}

export function formatStructuredHitHeader(item) {
    const tags = [item.tierLabel];
    if (item.isVerbatim && item.isSceneMulti) {
        tags.push('历史原文');
    }
    if (item.temporalStatus) {
        tags.push(item.temporalStatus);
    } else if (!item.isStateChain) {
        tags.push(item.timeLabel || '此前');
    }
    // Explicitly prevent historical frames from being inherited as current location/presence/injury/outfit/mood,
    // except when the item itself explicitly represents current valid state or state-evolution summary.
    if (!item.isStateChain && item.temporalStatus !== '当前有效' && (item.isVerbatim || item.temporalStatus.includes('此前状态') || item.temporalStatus.includes('回忆'))) {
        tags.push('不覆盖当前场景');
    }
    if (item.compactNote) {
        tags.push(item.compactNote);
    }
    return `- 来源：${item.sourceTitle}（${tags.join('，')}）\n`;
}

export function formatStructuredHit(item, options = {}) {
    const header = formatStructuredHitHeader(item);
    const escOpts = { customMarkers: options?.customTemplateMarkers || options?.customMarkers || [] };
    const body = item.isVerbatim
        ? `${HISTORY_EXCERPT_OPEN}\n${escapeHistoryExcerpt(item.rawText, escOpts)}\n${HISTORY_EXCERPT_CLOSE}`
        : escapeHistoryExcerpt(item.rawText, escOpts);
    return header + body;
}

const TRAILING_BROKEN_NEGATION_RE = /(?:绝不|不会|并不|并非|绝非|没有|并未|并没|未曾|切勿|不要|不能|不可|绝无|尚未|还没|不再|不是|从未|决不|绝|未|不|没)$/;

function trimSafeBoundary(rawSlice, fullText) {
    let clipped = String(rawSlice || '').trimEnd();
    // Avoid splitting an escape entity (`&lt;`, `&#x3010;`, `&#x2d;`, `&amp;`) in the middle.
    clipped = clipped.replace(/&(?:amp;|lt|#x[0-9a-fA-F]+)?[a-zA-Z0-9#]*$/, '').trimEnd();
    // Prefer snapping back to a clean sentence or clause boundary when available in the latter half.
    if (clipped.length < String(fullText || '').length) {
        const minKeep = Math.max(12, Math.floor(clipped.length * 0.55));
        let bestEnd = -1;
        for (let i = clipped.length - 1; i >= minKeep; i -= 1) {
            if (/[。！？!?\n；;]/.test(clipped[i])) { bestEnd = i + 1; break; }
        }
        if (bestEnd < 0) {
            for (let i = clipped.length - 1; i >= minKeep; i -= 1) {
                if (/[，,、]/.test(clipped[i])) { bestEnd = i; break; }
            }
        }
        if (bestEnd >= minKeep) {
            clipped = clipped.slice(0, bestEnd).trimEnd();
        } else if (TRAILING_BROKEN_NEGATION_RE.test(clipped)) {
            // Never end on a dangling negation word ("绝不…", "不会…") that flips or breaks polarity!
            clipped = clipped.replace(TRAILING_BROKEN_NEGATION_RE, '').replace(/[，,、；;：:\s]+$/, '').trimEnd();
        }
    }
    return clipped;
}

/**
 * Atomically clips a rendered structured entry if a strict outer cap is ever applied:
 * - NEVER strips the leading `- 来源：...` temporal/source qualifier line.
 * - NEVER leaves an unclosed `<history_excerpt>` without `</history_excerpt>`.
 * - Snaps to sentence/clause boundaries and avoids severing negation phrases.
 * - Returns `''` if the entry cannot preserve both qualifier and minimal meaningful content.
 */
export function clipStructuredEntryAtomically(renderedEntry = '', maxChars = Infinity) {
    const text = String(renderedEntry || '');
    if (!text) return '';
    if (!Number.isFinite(maxChars) || text.length <= maxChars) return text;
    const nl = text.indexOf('\n');
    if (nl < 0) return '';
    const header = text.slice(0, nl + 1);
    const body = text.slice(nl + 1);
    const isExcerpt = body.startsWith(`${HISTORY_EXCERPT_OPEN}\n`) && body.endsWith(`\n${HISTORY_EXCERPT_CLOSE}`);
    if (isExcerpt) {
        const inner = body.slice(HISTORY_EXCERPT_OPEN.length + 1, body.length - HISTORY_EXCERPT_CLOSE.length - 1);
        const overhead = header.length + HISTORY_EXCERPT_OPEN.length + 1 + 1 + HISTORY_EXCERPT_CLOSE.length + 1; // +1 for '…'
        const avail = maxChars - overhead;
        if (avail < 16) return '';
        const clipped = trimSafeBoundary(inner.slice(0, avail), inner);
        if (clipped.length < 12) return '';
        return `${header}${HISTORY_EXCERPT_OPEN}\n${clipped}…\n${HISTORY_EXCERPT_CLOSE}`;
    }
    const avail = maxChars - header.length - 1;
    if (avail < 16) return '';
    const clipped = trimSafeBoundary(body.slice(0, avail), body);
    if (clipped.length < 12) return '';
    return `${header}${clipped}…`;
}

/**
 * Legacy Phase 4 header/renderer retained ONLY for A/B comparison & safe rollback (`expressionMode: 'legacy'`).
 */
export function legacyRecallHitHeader(hit) {
    const tier = hit.isDerivedStateChain
        ? '状态链摘要'
        : (hit.isSceneReadback && Array.isArray(hit.sourceFloors) && hit.sourceFloors.length > 1
            ? (hit.sceneComplete ? '场景回读·完整' : '场景回读·局部')
            : (hit.recallTier === 'full' ? '全文' : hit.recallTier === 'event' ? '整段' : '摘要'));
    const temporalLabel = hit?.temporalTag && !hit.isDerivedStateChain ? `，${hit.temporalTag}` : '';
    return `- 来源：${hit.title}（${tier}${temporalLabel}，重排 ${hit.rerankScore ?? hit.score ?? 0}，相似度 ${hit.similarity ?? 0}）\n`;
}

export function legacyRecallHitTemporalPrefix(hit) {
    const note = String(hit?.temporalNote || '').trim();
    return note ? `> [状态说明] ${note}\n` : '';
}

export function renderSingleRecallHit(hit, options = {}) {
    if (!hit) return '';
    const mode = resolveExpressionMode(options);
    if (mode === EXPRESSION_MODES.LEGACY) {
        return legacyRecallHitHeader(hit) + legacyRecallHitTemporalPrefix(hit) + String(hit.text || '');
    }
    const item = buildStructuredMemoryItems([hit], options)[0];
    return item ? formatStructuredHit(item, options) : '';
}

export function renderStructuredRecallPlan(hits = [], options = {}) {
    if (!Array.isArray(hits) || !hits.length) return '';
    const mode = resolveExpressionMode(options);
    if (mode === EXPRESSION_MODES.LEGACY) {
        return VECTOR_SECTION_HEADING + hits.map(hit => renderSingleRecallHit(hit, { ...options, expressionMode: EXPRESSION_MODES.LEGACY })).join('\n\n');
    }
    const items = buildStructuredMemoryItems(hits, options);
    const ambiguityPrefix = options?.ambiguityStatus === 'ambiguous_multiple' && items.length >= 2
        ? AMBIGUITY_GUARD_LINE
        : '';
    return VECTOR_SECTION_HEADING + ambiguityPrefix + items.map(it => formatStructuredHit(it, options)).join('\n\n');
}

/**
 * Composes an optional multi-section structured memory bundle omitting empty sections
 * and merging compactly when multiple sections are absent.
 */
export function formatStructuredMemoryBundle({
    currentScene = '',
    ongoingFacts = '',
    pastExperiences = [],
    verbatimExcerpts = [],
    openMatters = [],
} = {}) {
    const sections = [];
    const pushIf = (heading, body) => {
        const clean = String(body || '').trim();
        if (clean) sections.push(heading ? `${heading}\n${clean}` : clean);
    };
    pushIf('## 当前场景', currentScene);
    pushIf('## 持续事实', ongoingFacts);
    if (Array.isArray(pastExperiences) && pastExperiences.length) {
        pushIf('## 过去经历', pastExperiences.filter(Boolean).join('\n\n'));
    }
    if (Array.isArray(verbatimExcerpts) && verbatimExcerpts.length) {
        const formatted = verbatimExcerpts
            .filter(Boolean)
            .map(item => (typeof item === 'string'
                ? `${HISTORY_EXCERPT_OPEN}\n${escapeHistoryExcerpt(item)}\n${HISTORY_EXCERPT_CLOSE}`
                : formatStructuredHit({
                    ...classifyHitExpressionMeta({ ...item, recallTier: 'full' }),
                    isVerbatim: true,
                    rawText: String(item.text || '').trim(),
                })));
        pushIf('## 历史原文片段', formatted.join('\n\n'));
    }
    if (Array.isArray(openMatters) && openMatters.length) {
        pushIf('## 未决事项', openMatters.filter(Boolean).join('\n'));
    }
    return sections.join('\n\n');
}

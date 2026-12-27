// Pure source hashing, text chunking, tag extraction, milestone/event source collection,
// and saved floor-summary mapping extracted from vector-memory-service.js (6B).
import { POST_REPLY_TAGS, getHash, stripPostReplyTags } from '../shared/text.js';
import { getClippedVectorText } from './storage.js';
import { allCardMilestones, effectiveMilestoneExcerpt, effectiveMilestoneText } from '../facts/model.js';
import { resolveFloorStoryTime } from '../facts/scene-frame.js';
import { milestoneCopy, milestoneTime } from './milestone-time.js';
import { perspectiveCacheKey } from '../shared/entity-match.js';

export function fnv32Str(seed, text) {
    let h = seed >>> 0;
    const s = String(text ?? '');
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h;
}

export function fnvMixInt(h, n) {
    h ^= (n >>> 0);
    return Math.imul(h, 0x01000193) >>> 0;
}

export function fnvStep(hash, text) {
    let h = hash >>> 0;
    const s = String(text ?? '');
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h;
}

export function buildSourceDigest(count, firstId, lastId, h1, h2) {
    return `src2:${count}:${firstId}:${lastId}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}

export function computeFloorSigHashes(messageId, variantKey, cleanedHash, summaryHash) {
    const token = `${messageId}:${variantKey}:${cleanedHash}:${summaryHash}`;
    return {
        sigH1: fnv32Str(0x811c9dc5, token),
        sigH2: fnv32Str(0x9e3779b1, token),
    };
}

export function splitTextIntoChunks(text, chunkSize, overlap, { defaultChunkSize = 600, normalizeLineEndings, stripHtml } = {}) {
    const clean = normalizeLineEndings(stripHtml(text)).replace(/\n{3,}/g, '\n\n').trim();
    if (!clean) {
        return [];
    }
    const safeChunk = Math.max(240, Number(chunkSize || defaultChunkSize));
    const safeOverlap = Math.min(Math.max(0, Number(overlap || 0)), Math.floor(safeChunk / 2));
    const chunks = [];
    let start = 0;
    while (start < clean.length) {
        let end = Math.min(clean.length, start + safeChunk);
        if (end < clean.length) {
            const naturalBreak = Math.max(clean.lastIndexOf('\n', end), clean.lastIndexOf('。', end), clean.lastIndexOf('！', end), clean.lastIndexOf('？', end));
            if (naturalBreak > start + safeChunk * 0.55) {
                end = naturalBreak + 1;
            }
        }
        const chunk = clean.slice(start, end).trim();
        if (chunk) {
            chunks.push({ text: chunk, start, end });
        }
        if (end >= clean.length) {
            break;
        }
        start = Math.max(end - safeOverlap, start + 1);
    }
    return chunks;
}

export function getVectorSummaryTagsPure(state, { defaultVectorMemory, parseList, unique }) {
    const reserved = /^(content|thinking|think|reasoning|tableedit|tablethink|rpevents|rpstate)$/i;
    return unique([...parseList(state.scanRules?.includeTags || ''), ...parseList(state.vectorMemory.summaryTags || defaultVectorMemory.summaryTags)].filter(tag => !reserved.test(tag)));
}

export function extractVectorSummaryTextPure(text, state, { defaultVectorMemory, parseList, unique, stripConfiguredTags, extractConfiguredTagBlocks, normalizeLineEndings }) {
    const summaryTags = getVectorSummaryTagsPure(state, { defaultVectorMemory, parseList, unique });
    text = stripConfiguredTags(stripPostReplyTags(text), unique([...parseList(state.scanRules?.excludeTags || ''), ...parseList(state.vectorMemory.excludeTags || defaultVectorMemory.excludeTags), ...POST_REPLY_TAGS]), { unpaired: true });
    const source = /<rpEvents\b/i.test(String(text || '')) ? stripConfiguredTags(text, ['rpEvents']) : text;
    const blocks = extractConfiguredTagBlocks(source, summaryTags.length ? summaryTags : ['bakemono', 'summaryDraft'])
        .map(block => block.content)
        .filter(Boolean);
    if (!blocks.length) {
        return '';
    }
    return normalizeLineEndings(blocks.join('\n\n')).replace(/\n{3,}/g, '\n\n').trim();
}

export function getVectorBodyTextPure(text, state, { defaultVectorMemory, parseList, unique, stripConfiguredTags, stripHtml, normalizeLineEndings }) {
    const excludeTags = unique([
        ...parseList(state.scanRules?.excludeTags || ''),
        ...parseList(state.vectorMemory.excludeTags || defaultVectorMemory.excludeTags),
        ...POST_REPLY_TAGS,
    ]);
    const summaryTags = getVectorSummaryTagsPure(state, { defaultVectorMemory, parseList, unique });
    return normalizeLineEndings(stripHtml(stripConfiguredTags(stripPostReplyTags(text), unique([...excludeTags, ...summaryTags, 'script', 'style', 'rpEvents']), { unpaired: true }))).trim();
}

export function makeVectorRecordSummaryPure(text, maxChars, { defaultSummaryMaxChars = 240, normalizeLineEndings, stripHtml } = {}) {
    const clean = normalizeLineEndings(stripHtml(text)).replace(/\n{3,}/g, '\n\n').trim();
    if (!clean) {
        return '';
    }

    const hasSummaryEnvelope = /<bakemono\b|<summary\b|剧情摘要|阶段总结|多次总结|剧集终了|长期总览|纪元回溯|正文摘要/i.test(text);
    const sectionLines = clean
        .split(/\n+/)
        .map(line => line.trim())
        .filter(line => line.length >= 12)
        .filter(line => (
            /摘要|总结|事件|关系|线索|伏笔|暗线|第四面墙|角色|地点|时间/.test(line)
            && (/[:：]|[【】\[\]]|^[-*➤]/.test(line) || /摘要|总结/.test(line))
        ));

    if (sectionLines.length) {
        return getClippedVectorText(sectionLines.slice(0, 8).join('\n'), Math.max(120, Number(maxChars || defaultSummaryMaxChars)));
    }

    if (!hasSummaryEnvelope) {
        return '';
    }

    return getClippedVectorText(clean, Math.max(120, Number(maxChars || defaultSummaryMaxChars)));
}

export function buildVectorFactMilestoneSources({ state, factsState, scope, sourceChat = [], toPlainPreview }) {
    if (!factsState || factsState?.settings?.enabled === false) return [];
    const cards = Array.isArray(factsState.cards) ? factsState.cards : [];
    const floorTimeCache = new Map();
    const storyTimeForFloor = fl => {
        if (!Number.isInteger(fl) || fl < 0) return '';
        if (floorTimeCache.has(fl)) return floorTimeCache.get(fl);
        const t = resolveFloorStoryTime(state, fl, sourceChat);
        floorTimeCache.set(fl, t);
        return t;
    };
    const sources = [];
    for (const card of cards) {
        if (!card || card.kind === 'note' || !card.name) continue;
        const list = allCardMilestones(card);
        for (const ms of list) {
            const scopedMs = scope.scopeMilestoneForUse ? scope.scopeMilestoneForUse(card, ms) : (scope.isMilestoneValidForUse(card, ms) ? ms : null);
            if (!scopedMs) continue;
            const rawBody = effectiveMilestoneText(scopedMs);
            if (!rawBody) continue;
            const fromStale = !!(ms.fromEvidence?.stale === true && !ms.fromUserLocked);
            const floor = Number.isInteger(ms.floor) ? ms.floor : null;
            const sourceFloor = Number.isInteger(ms.sourceFloor) ? ms.sourceFloor : null;
            const isCarried = floor == null && sourceFloor != null;
            const storyTime = milestoneTime(ms, storyTimeForFloor);
            const lookup = isCarried ? () => '' : storyTimeForFloor;
            const copy = value => milestoneCopy(value, floor ?? sourceFloor, lookup);
            const body = copy(rawBody);
            if (!body) continue;
            const timeTag = storyTime
                ? (isCarried ? ` · 前情 ${storyTime}` : ` · ${storyTime}`)
                : (isCarried ? ' · 前情记忆' : (floor != null ? ' · 早先' : ''));
            const titleTime = storyTime
                ? `（${isCarried ? `前情 ${storyTime}` : storyTime}）`
                : (isCarried ? '（前情）' : '');
            const confTag = ms.confidence === 'guess' ? '【推测】' : (ms.confidence === 'claim' ? '【自述】' : '');
            const isVerifiedProse = ms.excerptSource === 'prose' || (!ms.excerptSource && ms.verified === true);
            const rawExcerpt = effectiveMilestoneExcerpt(ms);
            const hideUnverifiedStaleFromExcerpt = fromStale && !isVerifiedProse && ms.from && String(rawExcerpt || '').includes(ms.from);
            const effExcerpt = hideUnverifiedStaleFromExcerpt ? '' : copy(rawExcerpt);
            const excerptTag = effExcerpt && !body.includes(effExcerpt)
                ? (isVerifiedProse ? `（原句：${effExcerpt}）` : `（整理时的说法，待核对：${effExcerpt}）`)
                : '';
            const text = `${card.name}（${ms.field || '历程'}${timeTag}）：${confTag}${body}${excerptTag}`;
            sources.push({
                id: `vec-ms-${card.id}-${ms.id}`,
                kind: 'summary',
                isFactMilestone: true,
                cardId: card.id,
                milestoneId: ms.id,
                milestoneBodyHash: getHash(rawBody),
                fromStale,
                immutable: !!ms.immutable,
                verified: !!ms.verified,
                confidence: ms.confidence || '',
                excerptSource: ms.excerptSource || '',
                ...(storyTime ? { storyTime } : {}),
                ...(ms.sourceChatId ? { sourceChatId: ms.sourceChatId } : {}),
                ...(sourceFloor != null ? { sourceFloor } : {}),
                cardRetired: card.status === 'retired',
                messageId: floor != null ? floor : -1,
                sourceMessageIds: floor != null ? [floor] : [],
                role: 'memory',
                isHidden: false,
                isSavedSummary: false,
                title: `历史里程碑：${card.name}·${ms.field || '历程'}${titleTime}`,
                text,
                summary: text,
                embedText: text,
                preview: toPlainPreview(text, 180),
                createdAt: ms.archivedAt || '',
            });
        }
    }
    return sources;
}

export function computeEventProjectionMemoKeyPure(state, rawChat, explicitPov, chatIdentity = '') {
    const stories = Array.isArray(state?.storySummaries) ? state.storySummaries : [];
    const blocks = Array.isArray(state?.blocks) ? state.blocks : [];
    let h = 0x811c9dc5;
    h = fnvMixInt(h, stories.length);
    for (let i = 0; i < stories.length; i++) {
        const s = stories[i];
        const c = String(s?.content || '');
        h = fnvMixInt(h, c.length);
        if (c.length) {
            h = fnvMixInt(h, c.charCodeAt(0));
            h = fnvMixInt(h, c.charCodeAt(c.length >> 1));
            h = fnvMixInt(h, c.charCodeAt(c.length - 1));
        }
        const fl = Array.isArray(s?.sourceMessageIds) ? s.sourceMessageIds.length : 0;
        h = fnvMixInt(h, fl);
    }
    h = fnvMixInt(h, blocks.length);
    for (let i = 0; i < blocks.length; i++) {
        const b = blocks[i];
        if (b?.isGeneratedSummary) continue;
        const c = String(b?.content || '');
        h = fnvMixInt(h, c.length);
        if (c.length) h = fnvMixInt(h, c.charCodeAt(c.length >> 1));
    }
    const chatLen = Array.isArray(rawChat) ? rawChat.length : 0;
    const factsRev = Number(state?.facts?.revision || 0);
    const factsCardLen = Array.isArray(state?.facts?.cards) ? state.facts.cards.length : 0;
    const overlayRev = Number(state?.summaryOverlay?.lastSyncRevision || 0);
    return `${chatIdentity}|${h.toString(36)}|c${chatLen}|f${factsRev}:${factsCardLen}|o${overlayRev}|p${perspectiveCacheKey(explicitPov)}`;
}

export function buildSavedFloorSummaryMapPure({ savedSummarySources = [], sourceChat = [], blockTypes }) {
    const map = new Map();
    for (const source of savedSummarySources) {
        if (source.type !== blockTypes.STORY || !source.text || source.sourceEnd - source.sourceStart > 1) continue;
        const ids = Array.isArray(source.sourceMessageIds)
            ? source.sourceMessageIds.map(Number).filter(n => Number.isInteger(n) && n >= 0)
            : [];
        let floorId = null;
        if (ids.length === 1) {
            floorId = ids[0];
        } else if (ids.length === 2) {
            const aiIds = ids.filter(id => sourceChat[id] && !sourceChat[id].is_user);
            if (aiIds.length === 1) {
                floorId = aiIds[0];
            } else if (!sourceChat[ids[0]] && !sourceChat[ids[1]] && ids[1] - ids[0] === 1) {
                floorId = ids[1];
            }
        } else if (Number.isInteger(source.sourceStart) && source.sourceStart < Number.MAX_SAFE_INTEGER) {
            if (source.sourceStart === source.sourceEnd) {
                floorId = Number(source.sourceStart);
            } else if (Number.isInteger(source.sourceEnd) && source.sourceEnd - source.sourceStart === 1) {
                const a = Number(source.sourceStart), b = Number(source.sourceEnd);
                if (sourceChat[a]?.is_user && sourceChat[b] && !sourceChat[b].is_user) floorId = b;
            }
        }
        if (Number.isInteger(floorId) && !map.has(floorId)) {
            map.set(floorId, { text: source.text, title: source.title, hash: source.hash });
        }
    }
    return map;
}

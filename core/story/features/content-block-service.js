import { POST_REPLY_TAGS, stripPostReplyTags } from '../shared/text.js';

export function createContentBlockService({
    documentRef,
    getState,
    parseList,
    stripConfiguredTags,
    extractConfiguredTagBlocks,
    parseTagRule = tag => ({ name: String(tag || '').trim(), key: String(tag || '').trim() }),
    matchesAnyKeyword,
    blockTypes,
    workflowModes,
    stageSourceModes,
    getBlockSortKey,
}) {
    const HTML_ENTITIES = { nbsp: ' ', lt: '<', gt: '>', quot: '"', apos: "'", amp: '&', mdash: '—', ndash: '–', hellip: '…', ldquo: '“', rdquo: '”' };
    function stripHtml(value) {
        const raw = String(value ?? '');
        if (!raw) return '';
        if (!raw.includes('<') && !raw.includes('&')) return raw;
        return raw
            .replace(/<script[\s\S]*?<\/script>/gi, '')
            .replace(/<style[\s\S]*?<\/style>/gi, '')
            .replace(/<[^>]+>/g, '')
            .replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (m, dec, hex, name) => {
                if (dec) { const cp = Number(dec); return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m; }
                if (hex) { const cp = parseInt(hex, 16); return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m; }
                const hit = HTML_ENTITIES[name.toLowerCase()];
                return hit !== undefined ? hit : m;
            });
    }

    function toPlainPreview(value, maxLength = 420) {
        const text = stripHtml(value).replace(/\n{3,}/g, '\n\n').trim();
        return text.length > maxLength ? `${text.slice(0, maxLength)}...` : text;
    }

    function getBlockPlainText(block) {
        const raw = String(block || '');
        const hasDetails = /<details\b/i.test(raw);
        const withoutWrapper = hasDetails
            ? raw
                .replace(/<\/?(bakemono|details)[^>]*>/gi, '')
                .replace(/<summary[^>]*>[\s\S]*?<\/summary>/i, '')
            : raw.replace(/<\/?(bakemono|details|summary)[^>]*>/gi, '');
        return stripHtml(withoutWrapper)
            .replace(/\r\n/g, '\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
    }

    // 补写缺失摘要 writes <bakemono> blocks into the floor, and 补写 counts them as the floor's summary. Read them
    // even when the reading tags name another format, unless they overlap a block those tags did read.
    function withWrittenSummaries(text, segments, includeTags) {
        if (!includeTags.length || includeTags.some(tag => parseTagRule(tag).name.toLowerCase() === 'bakemono')) return segments;
        const written = extractConfiguredTagBlocks(text, ['bakemono'])
            .filter(block => !segments.some(segment => segment.content.includes(block.content) || block.content.includes(segment.content)));
        return [...segments, ...written];
    }

    function extractConfiguredSegments(text, rules = getState().scanRules) {
        if (!text) {
            return [];
        }

        const includeTags = parseList(rules.includeTags);
        const excludeTags = parseList(rules.excludeTags);
        const includeNames = new Set(includeTags.map(tag => parseTagRule(tag).name.toLowerCase()).filter(Boolean));
        const builtInTags = POST_REPLY_TAGS.filter(tag => !includeNames.has(tag));
        const cleanedBuiltIn = builtInTags.length === POST_REPLY_TAGS.length && !includeNames.has('i-tts') && !includeNames.has('tts')
            ? stripPostReplyTags(text)
            : stripConfiguredTags(text, builtInTags, { unpaired: true });
        const stripped = stripConfiguredTags(cleanedBuiltIn, excludeTags);
        const mode = rules.mode === 'full' ? 'full' : 'tag';

        if (mode === 'tag') {
            return withWrittenSummaries(stripped, extractConfiguredTagBlocks(stripped, includeTags.length ? includeTags : ['bakemono']), includeTags)
                .map(segment => ({ ...segment, mode }));
        }

        if (includeTags.length) {
            const tagSegments = withWrittenSummaries(stripped, extractConfiguredTagBlocks(stripped, includeTags), includeTags);
            if (tagSegments.length) {
                return tagSegments.map(segment => ({ ...segment, mode }));
            }
        }

        const minLength = Math.max(0, Number(rules.fullTextMinLength || 0));
        const content = stripped.trim();
        return content.length >= minLength ? [{ content, matchedTag: '全文', mode }] : [];
    }

    function extractBakemonoBlocks(text) {
        if (!text) {
            return [];
        }

        const matches = String(text).match(/<bakemono\b[^>]*>[\s\S]*?<\/bakemono>/gi);
        return matches ? matches.map(block => block.trim()).filter(Boolean) : [];
    }

    function classifyBlock(block) {
        const state = getState();
        const raw = String(block || '');
        const summaryHeader = /<details\b/i.test(raw)
            ? stripHtml(raw.match(/<summary[^>]*>([\s\S]*?)<\/summary>/i)?.[1] || '').trim()
            : '';
        const text = stripHtml(raw);
        const firstLine = (text.split(/\r?\n/).map(l => l.trim()).find(Boolean) || '').slice(0, 120);
        const head = [summaryHeader, firstLine].filter(Boolean).join(' ');
        const epicRules = parseList(state.classificationRules?.epic);
        const stageRules = parseList(state.classificationRules?.stage);
        const storyRules = parseList(state.classificationRules?.story);
        if (matchesAnyKeyword(head, epicRules) || /纪元回溯|史诗简史/.test(head)) {
            return blockTypes.EPIC;
        }
        if (matchesAnyKeyword(head, stageRules)) {
            return blockTypes.STAGE;
        }
        if (storyRules.length && matchesAnyKeyword(head, storyRules)) {
            return blockTypes.STORY;
        }
        // Fallback for headerless blocks: check the top 160 chars so ordinary prose mentioning "角色变化" later doesn't misclassify.
        const lead = text.slice(0, 160);
        if (matchesAnyKeyword(lead, epicRules) || /纪元回溯|史诗简史/.test(lead)) {
            return blockTypes.EPIC;
        }
        if (matchesAnyKeyword(lead, stageRules)) {
            return blockTypes.STAGE;
        }
        return blockTypes.STORY;
    }

    function isGenericFoldOrCategoryTitle(text) {
        const core = String(text || '')
            .replace(/^[\s\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\uFE0F★☆👑🪐📋📖📚🎬🎞️]+/gu, '')
            .replace(/^[【\[（(]+|[】\]）)]+$/g, '')
            .trim();
        if (!core) return true;
        if (/^(?:剧情摘要|正文摘要|本轮摘要|阶段总结|多次总结|再总结|长期总览|纪元回溯|史诗简史|章节总结|剧集终了|本幕完|剧情记录|剧情长焦|摘要|总结)(?:[·・\-—:：\s/／]*(?:点击回看|点击展开|点击查看|展开查看|展开回看|长期总览|回顾|总览))?$/.test(core)) {
            return true;
        }
        if (/(?:点击回看|点击展开|点击查看|展开回看|展开查看)/.test(core)
            && !/『[^』\n]+』|第[一二三四五六七八九十百千万零〇两\d]+\s*[卷章幕篇集回节楼]/.test(core)) {
            return true;
        }
        return false;
    }

    function extractSpecificBodyTitle(bodyText) {
        const body = String(bodyText || '');
        if (!body) return '';
        for (const match of body.matchAll(/『([^』\n]{2,60})』/g)) {
            const inner = String(match[1] || '').trim();
            if (inner && !/^(?:正文摘要|自定义名称|自定义标题)$/.test(inner)) {
                return inner;
            }
        }
        const plain = stripHtml(body).trim();
        const headingMatch = plain.match(/^#{1,3}\s+([^\r\n]{2,60})/m);
        if (headingMatch?.[1]) {
            const heading = headingMatch[1].trim();
            if (!/(?:自定义名称|自定义标题)$/.test(heading) && !isGenericFoldOrCategoryTitle(heading)) {
                return heading;
            }
        }
        const volMatch = plain.slice(0, 260).match(/(第[一二三四五六七八九十百千万零〇两\d]+\s*[卷章幕篇集回节楼]\s*[:：·・—\-]\s*[^\r\n★☆】』]{1,42})/);
        if (volMatch?.[1]) {
            return volMatch[1].trim();
        }
        return '';
    }

    function getBlockTitle(block, fallback) {
        const raw = String(block || '');
        const summaryMatch = raw.match(/<summary[^>]*>([\s\S]*?)<\/summary>/i);
        if (summaryMatch?.[1]) {
            const candidate = stripHtml(summaryMatch[1]).trim();
            const restRaw = raw.replace(summaryMatch[0], '');
            const restPlain = stripHtml(restRaw).trim();
            const inlineQuoted = candidate.match(/『([^』\n]{2,60})』/);
            if (inlineQuoted?.[1] && !/^(?:正文摘要|自定义名称|自定义标题)$/.test(inlineQuoted[1].trim())) {
                return inlineQuoted[1].trim();
            }
            if (/<details\b/i.test(raw)) {
                if (candidate && !isGenericFoldOrCategoryTitle(candidate)) {
                    return candidate;
                }
                const bodyTitle = extractSpecificBodyTitle(restRaw);
                if (bodyTitle) return bodyTitle;
                return candidate || fallback;
            }
            if (candidate && candidate.length <= 48 && restPlain.length > 0) {
                if (!isGenericFoldOrCategoryTitle(candidate)) {
                    return candidate;
                }
                const bodyTitle = extractSpecificBodyTitle(restRaw);
                if (bodyTitle) return bodyTitle;
                return candidate;
            }
        }

        const bodyTitle = extractSpecificBodyTitle(raw);
        if (bodyTitle) {
            return bodyTitle;
        }

        const titleMatch = raw.match(/【([^】\n★☆]{1,60})】/);
        if (titleMatch?.[1]) {
            const bracketed = titleMatch[1].trim();
            if (bracketed && !isGenericFoldOrCategoryTitle(bracketed)) {
                return bracketed;
            }
        }

        const fallbackBracket = raw.match(/【([^】\n]{1,60})】/);
        if (fallbackBracket?.[1]) {
            return fallbackBracket[1].trim();
        }

        return fallback;
    }

    function getMessageVariantKey(message) {
        if (!message || typeof message !== 'object') {
            return '';
        }
        if (message.swipe_id !== undefined && message.swipe_id !== null && message.swipe_id !== '') {
            return `swipe:${message.swipe_id}`;
        }
        if (message.swipeId !== undefined && message.swipeId !== null && message.swipeId !== '') {
            return `swipe:${message.swipeId}`;
        }
        if (Array.isArray(message.swipes) && message.mes) {
            const index = message.swipes.indexOf(message.mes);
            if (index >= 0) {
                return `swipe:${index}`;
            }
        }
        return 'swipe:0';
    }

    function getSegmentSourceKind(segment) {
        if (segment?.mode !== 'full') {
            return 'tag';
        }
        const includeTags = parseList(getState().scanRules.includeTags).map(tag => parseTagRule(tag).key.toLowerCase());
        const matchedTag = String(segment.matchedTag || '').toLowerCase();
        return includeTags.includes(matchedTag) || matchedTag === 'bakemono' ? 'tag' : 'raw';
    }

    function shouldPersistScannedBlock(block, state = getState()) {
        if (block.sourceKind !== 'raw') {
            return true;
        }
        return state.workflowMode !== workflowModes.GENERIC
            || [stageSourceModes.RAW, stageSourceModes.MIXED, stageSourceModes.AUTO].includes(state.stageSourceMode);
    }

    function summaryHashSet(state = getState()) {
        return new Set([
            ...(state.storySummaries || []),
            ...(state.stageSummaries || []),
            ...(state.epicSummaries || []),
        ].map(summary => summary.hash));
    }

    function isPersistentMemoryBlock(block, state = getState(), summaryHashes = null) {
        const hashes = summaryHashes || summaryHashSet(state);
        return !!block?.isGeneratedSummary
            || hashes.has(block?.hash)
            || (Number(block?.messageId) >= Number.MAX_SAFE_INTEGER && ((block?.sourceHashes || []).length || (block?.sourceStageHashes || []).length));
    }

    function mergeBlocks(existing, scanned, state = getState(), options = {}) {
        const scannedByHash = new Map(scanned.map(block => [block.hash, block]));
        const scannedByLegacyContent = new Map(scanned.map(block => [block.content, block]));
        const summaryHashes = options.replaceScanned ? summaryHashSet(state) : null;
        const merged = [];
        const seen = new Set();

        for (const block of existing) {
            const fresh = scannedByHash.get(block.hash) || (!block.matchedTag ? scannedByLegacyContent.get(block.content) : null);
            if (fresh) {
                merged.push({ ...block, ...fresh });
                seen.add(block.hash);
                seen.add(fresh.hash);
            } else if (!options.replaceScanned || isPersistentMemoryBlock(block, state, summaryHashes)) {
                merged.push(block);
                seen.add(block.hash);
            }
        }

        for (const block of scanned) {
            if (!seen.has(block.hash)) {
                merged.push(block);
            }
        }

        return merged.sort((a, b) => (getBlockSortKey(a) - getBlockSortKey(b)) || (a.blockIndex - b.blockIndex));
    }

    function getBlocksByType(type) {
        return getState().blocks.filter(block => block.type === type);
    }

    return {
        classifyBlock,
        extractBakemonoBlocks,
        extractConfiguredSegments,
        getBlockPlainText,
        getBlocksByType,
        getBlockTitle,
        getMessageVariantKey,
        getSegmentSourceKind,
        isPersistentMemoryBlock,
        mergeBlocks,
        shouldPersistScannedBlock,
        stripHtml,
        toPlainPreview,
    };
}

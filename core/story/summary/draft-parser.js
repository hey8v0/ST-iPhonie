import { extractTaggedContent } from '../shared/text.js';

const CLOSING_FLOOR_MARKER = /={2,}\s*(?:楼层|消息|message|floor)\s*#?\s*\d+\s*(?:结束|end)?\s*={2,}/gi;
const cleanSegment = value => String(value || '').replace(CLOSING_FLOOR_MARKER, '').trim();

export function parseMissingSummaryBatchResult(result, task, normalizeContent = value => value) {
    const text = String(result || '')
        .replace(/<think(?:ing)?[\s>][\s\S]*?<\/think(?:ing)?>/gi, '')
        .trim();
    const segments = text.split(/={2,}\s*(?:楼层|消息|message|floor)\s*#?\s*(\d+)\s*={2,}/gi);
    const parsed = [];
    const expected = new Map((task.metadata?.missingTargets || []).map(target => [Number(target.messageId), target]));

    if (segments.length > 1) {
        for (let index = 1; index < segments.length; index += 2) {
            const messageId = Number(segments[index]);
            const target = expected.get(messageId);
            const rawContent = cleanSegment(segments[index + 1]);
            if (!target || !rawContent) {
                continue;
            }
            const legacyContent = extractTaggedContent(rawContent, 'summaryDraft');
            parsed.push({ target, content: normalizeContent(legacyContent || rawContent, { forceTag: true }) });
        }
    }

    if (!parsed.length && expected.size === 1 && text) {
        const [target] = expected.values();
        const cleaned = cleanSegment(text);
        const legacyContent = extractTaggedContent(cleaned, 'summaryDraft');
        if (cleaned) {
            parsed.push({ target, content: normalizeContent(legacyContent || cleaned, { forceTag: true }) });
        }
    }

    return parsed;
}

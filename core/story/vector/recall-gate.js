/**
 * On-demand active recall gate (按需主动回忆门控). Pure.
 * Skips vector recall (and avoids query-rewrite / embedding / rerank API calls) on ultra-short routine
 * acknowledgements or filler turns that carry no question, no memory/callback cue, no named/triggered
 * semantic card, and no configured keyword trigger.
 */

import { tokenizeBm25Text } from './bm25-index.js';

const meaningfulText = value => String(value || '').replace(/[\s\p{P}\p{S}]/gu, '');

const recallIntentCue = /[?？]|吗|呢|吧\?|谁|哪(?:里|儿|个|些|边)|什么|怎么|为何|为什么|几时|何时|多少|还记得|记不记得|记得|想起|提起|说起|当初|当年|那天|那晚|那夜|那次|以前|上次|上回|从前|过去|曾经|约定|答应|承诺|发誓|秘密|真相|来历|下落|线索|原因|起因|后果/;

const routineFillerPattern = /^(?:嗯+|哦+|噢+|啊+|好(?:的|呀|吧|嘞|啊)?|行(?:吧|啊)?|可以|没问题|知道了|明白|收到|原来如此|这样啊|是吗|哈哈+|嘿嘿+|呵呵+|晚安|早安|早上好|下午好|晚上好|再见|拜拜|谢谢|多谢|辛苦了|继续|往下写|接着写|(?:[我她他])?(?:只是|轻轻|微微|默默|静静|缓缓|顺手|随手)?(?:点点头|点了点头|摇摇头|摇了摇头|笑了笑|轻笑一声|叹了口气|眨了眨眼|眨眨眼|抿了口茶|放下茶杯|沉默不语|没有说话|看着你|看着他|看着她|抱住你|握住你的手|嗯了一声|应了一声))$/;

const GENERIC_SHORT_ACTION_TERMS = new Set([
    '打开', '关闭', '合上', '拿起', '放下', '拿出', '取出', '收起', '归还', '交出', '交给', '递给', '接过', '查看', '检查', '翻看', '推开', '拉上',
    '走进', '走出', '进入', '离开', '回到', '转身', '起身', '坐下', '站起', '抬头', '低头', '点头', '摇头', '伸手', '说话', '开口', '走去', '回来',
    '出去', '进去', '起来', '下来', '过来', '过去', '一下', '一声', '一会', '自己', '我们', '你们', '他们', '她们', '随便', '继续', '看看', '听听',
]);

/**
 * Checks locally (0 API cost) whether a short non-filler action phrase (e.g. "打开密匣", "归还玉佩")
 * matches a specific term/object in recallable older records so foreshadowed actions aren't silently gated out.
 * Reuses the chat's incremental BM25 posting index when provided so long chats do O(k) posting lookups
 * instead of re-concatenating and scanning all older record strings on every short turn.
 */
export function hasShortActionLexicalHit(compactText = '', records = [], { lexicalIndex = null } = {}) {
    const compact = meaningfulText(compactText).toLowerCase();
    if (compact.length < 2) return false;
    const rawTerms = tokenizeBm25Text(compact);
    if (compact.length >= 3 && compact.length <= 4 && /^[\u3400-\u9fff]+$/.test(compact)) {
        rawTerms.push(compact.slice(-2));
    }
    const specificTerms = [...new Set(rawTerms)]
        .filter(term => term && term.length >= 2 && !GENERIC_SHORT_ACTION_TERMS.has(term));

    if (lexicalIndex && typeof lexicalIndex.termDocumentFrequency === 'function') {
        if (Array.isArray(records) && records.length && typeof lexicalIndex.sync === 'function') {
            lexicalIndex.sync(records);
        }
        const docCount = Number(lexicalIndex.stats?.().documents) || 0;
        if (docCount > 0) {
            const maxDf = docCount <= 5 ? docCount : Math.max(3, Math.floor(docCount * 0.45));
            if (specificTerms.length) {
                for (const term of specificTerms) {
                    const df = lexicalIndex.termDocumentFrequency(term);
                    if (df >= 1 && df <= maxDf) return true;
                }
                return false;
            }
            if (typeof lexicalIndex.hasSubstringMatch === 'function') {
                return lexicalIndex.hasSubstringMatch(compact);
            }
        }
    }

    if (!Array.isArray(records) || !records.length) return false;
    const docs = records.map(r => `${r?.title || ''}\n${r?.summary || ''}\n${r?.text || ''}`.toLowerCase());
    for (const doc of docs) {
        if (doc.includes(compact)) return true;
    }
    if (!specificTerms.length) return false;
    const maxDf = docs.length <= 5 ? docs.length : Math.max(3, Math.floor(docs.length * 0.45));
    for (const term of specificTerms) {
        let df = 0;
        for (const doc of docs) {
            if (doc.includes(term)) df += 1;
        }
        if (df >= 1 && df <= maxDf) return true;
    }
    return false;
}

export function shouldSkipRoutineRecall({
    explicitQuery = '',
    gateEnabled = true,
    userLines = [],
    factsHints = null,
    keywordTriggers = [],
    recallRecords = null,
    lexicalIndex = null,
    hasLocalLexicalHit = null,
} = {}) {
    if (!gateEnabled) return { skip: false, reason: '' };
    if (String(explicitQuery || '').trim()) return { skip: false, reason: '' };

    const lines = (Array.isArray(userLines) ? userLines : []).map(line => String(line || '').trim()).filter(Boolean);
    if (!lines.length) return { skip: false, reason: '' };

    const joined = lines.join('\n');
    if (recallIntentCue.test(joined)) return { skip: false, reason: '' };

    if (factsHints) {
        if ((factsHints.keywords?.length || 0) > 0 || (factsHints.floors?.length || 0) > 0 || (factsHints.named?.length || 0) > 0 || (factsHints.causalFloors?.length || 0) > 0) {
            return { skip: false, reason: '' };
        }
    }

    const triggers = (Array.isArray(keywordTriggers) ? keywordTriggers : []).map(w => String(w || '').trim().toLowerCase()).filter(Boolean);
    if (triggers.length) {
        const lower = joined.toLowerCase();
        if (triggers.some(word => lower.includes(word))) return { skip: false, reason: '' };
    }

    const compact = meaningfulText(joined);
    if (!compact) {
        return { skip: true, reason: '本轮发言不含可检索词句，已跳过旧记忆召回。' };
    }
    if (routineFillerPattern.test(compact)) {
        return { skip: true, reason: '本轮为简短寒暄或动作承接，无需翻找旧记忆。' };
    }
    if (compact.length <= 4) {
        const localHit = typeof hasLocalLexicalHit === 'boolean'
            ? hasLocalLexicalHit
            : hasShortActionLexicalHit(compact, recallRecords, { lexicalIndex });
        if (localHit) return { skip: false, reason: '' };
        return { skip: true, reason: '本轮为简短寒暄或动作承接，无需翻找旧记忆。' };
    }
    return { skip: false, reason: '' };
}

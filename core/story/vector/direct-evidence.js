import { normalizeChineseWeekdays } from '../shared/text.js';

// Refine only already visible, live prose. Never probe extra floors or change scores.
const uncertain = /[?？]|如果|假如|要是|或许|可能|打算|考虑|提议|建议|听说|据说|传闻|谣言|误以为|并未|没有|不曾|尚未|别把|不会|不要|是否|想把|准备把|并非|未必|本来想|可以把|能否|要不要|还没|不再|并不|梦见|梦里|梦中|假设|玩笑|谎称|误传|尚未证实|并没有/;
const change = /改到|改至|改在|改期至|推迟到|提前到|挪到|移至/;
const day = /周[一二三四五六日]|\d{1,2}月\d{1,2}[日号]/g;
const score = g => Number(g.rerankScore ?? g.score ?? 0);

function usable(g, threshold) {
    return Number.isInteger(g.messageId) && g.role !== 'user' && g.bodyText && g.lexicalEvidence
        && !g.summaryOnlyMatch && !g.isSavedSummary && !g.memoryHash && !g.isFactMilestone
        && !g.dedupeSuppressFull && !g.falsePremiseDowngraded && !g.isEchoQuestion
        && !['rumor', 'refuted', 'disputed', 'invalidated', 'historical'].includes(g.temporalRole)
        && !(g.temporalPriorityBucket < 0) && score(g) >= Math.max(.30, threshold * .7)
        && (g.apiRerankScore == null || g.apiRerankScore >= threshold);
}

function sharedPrefix(a, b) {
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    return a.slice(0, i);
}

function revision(groups, query, threshold) {
    if (!/还算数|还有效|还作数|照旧吗|还按原|如期|改期了吗/.test(query)
        || /最初|当时|原话|假如|如果/.test(query)) return;
    const dates = query.match(day);
    if (dates?.length !== 1) return;
    const date = dates[0];
    const place = query.split(date)[1].match(/^[^，。？]{0,10}?在([\p{Script=Han}\d]{3,18})/u)?.[1];
    if (!place) return;

    const originals = groups.filter(g => score(g) >= threshold && usable(g, threshold)
        && normalizeChineseWeekdays(g.bodyText).includes(date) && g.bodyText.includes(place.slice(0, 3))
        && !uncertain.test(g.bodyText) && /约定|说好|定好|相约/.test(g.bodyText) && !change.test(g.bodyText));
    if (originals.length !== 1) return;
    const original = originals[0];
    // Require a named participant in addition to the requested date and venue.
    const people = original.bodyText.split(/约定|说好|定好|相约/)[0].split(/[：:，。]/).pop()
        .split(/、|和|与|跟/).filter(name => /^[\p{Script=Han}]{2,5}$/u.test(name) && !/他们|大家|我们|两人/.test(name));
    const location = sharedPrefix(place, normalizeChineseWeekdays(original.bodyText).split(date).pop().split('在')[1] || '');
    if (location.length < 3 || !people.length) return;

    const updates = groups.filter(g => g.messageId > original.messageId && g.bodyText
        && normalizeChineseWeekdays(g.bodyText).split(/[。！\n]/).some(line => {
            const [before, after, extra] = line.split(change);
            if (!after || extra != null || uncertain.test(line) || /[不未别想拟要]$/.test(before)) return false;
            if (people.filter(name => before.includes(name)).length < Math.min(2, people.length)) return false;
            if (!before.includes(date) && !after.includes('原定' + date + '取消')) return false;
            if (!after.split(/[，,]/)[0].match(day) || /取消了|作废|撤回|被否决/.test(after)) return false;
            const pos = before.indexOf(location.slice(0, 3));
            if (pos < 0) return false;
            const tail = before.slice(pos);
            const shared = sharedPrefix(location, tail);
            // The original and question may share a trailing activity ("广场排练").
            // Reject similar but distinct venues like "广场东门" vs "广场西门".
            if (shared !== location && tail !== shared && !/^(?:的|停电|关闭|封闭|停运)/.test(tail.slice(shared.length))) return false;
            const activity = before.slice(-2);
            return (query.includes(activity) && original.bodyText.includes(activity))
                || /(?:会面|约会|见面|集合)$/.test(before) && /原定.+取消/.test(after);
        }));
    if (updates.length !== 1 || !usable(updates[0], threshold)) return;
    // A subsequent reversal needs the temporal resolver, not this pairwise shortcut.
    if (groups.some(g => g.messageId > updates[0].messageId && g.bodyText
        && /取消|作废|撤回|照旧|恢复原|改回/.test(g.bodyText)
        && people.some(name => g.bodyText.includes(name)))) return;
    return groups.map(g => g === updates[0]
        ? { ...g, temporalGrounded: true, temporalPriorityBucket: 2, temporalTag: '改约记录', adaptiveOrder: -1, revisedPlan: true }
        : g === original ? { ...g, temporalPriorityBucket: -1, temporalTag: '历史状态', supersededPlan: true } : g);
}

export function refineDirectEvidence(groups, query, config) {
    if (!query || query.length > 160 || !groups.length) return groups;
    const threshold = Number(config.rerankThreshold ?? .45);
    // Respect manually tightened gates and an already resolved temporal target.
    if (threshold > .45 || groups.some(g => g.temporalPriorityBucket >= 2)) return groups;
    if (config.temporalResolutionEnabled === true) {
        const revised = revision(groups, normalizeChineseWeekdays(query), threshold);
        if (revised) return revised;
    }
    const asked = query.match(/^[那这][块枚件本把张封只颗个条份串盒袋]([\p{Script=Han}]{2,10}?)(?:如今|现在|目前|后来)?(?:被|又)?(埋|藏|放|收|存)[在到于]?(?:哪儿|哪里|什么地方|何处)[?？]?$/u);
    if (!asked) return groups;
    const action = /埋|藏/.test(asked[2]) ? '(?:埋藏?|藏)' : '(?:存放?|放|收)';
    const relation = new RegExp('(?:把|将|[，。：]|^)' + asked[1] + '(?:被|已|就)?' + action + '[在到于][^，。？\\n]{2,}', 'u');
    const matches = groups.filter(g => g.bodyText && relation.test(g.bodyText) && !uncertain.test(g.bodyText));
    if (matches.length !== 1 || !usable(matches[0], threshold) || score(matches[0]) >= threshold) return groups;
    return groups.map(g => g === matches[0] ? { ...g, directLocationEvidence: true } : g);
}

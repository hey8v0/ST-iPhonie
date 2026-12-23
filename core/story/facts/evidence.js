/**
 * Raw-text evidence verification (回翻原文纠错) for Deep Consolidation (深度整理).
 * Selects a small bounded set of disputed, high-churn, epistemic-sensitive, or causal-origin floors
 * and extracts cleaned raw chat prose centered around the relevant entities so summary-induced drift
 * can be verified and corrected without extra API calls. Pure: no DOM, no host, no persistence.
 */
import { parseList, stripConfiguredTags, POST_REPLY_TAGS, stripPostReplyTags } from '../shared/text.js';
import { cardCausalFloors, clip, effectiveFieldConfidence, effectiveFieldValue, factFields, findCard, hearsayMarker, isOpenThread, isTimelineItemActive, latestFloor } from './model.js';
export { verifyFieldEvidenceContent, EVIDENCE_VERIFICATION_LEVELS } from './evidence-verify.js';

const builtInStripTags = ['bakemono', 'summaryDraft', 'thinking', 'think', 'reasoning', 'rpEvents', 'tableThink', 'tableEdit', 'script', 'style', ...POST_REPLY_TAGS];

export function cleanFloorEvidenceText(rawMes, excludeTags = []) {
    const extra = Array.isArray(excludeTags) ? excludeTags : parseList(String(excludeTags || ''));
    const tags = [...new Set([...builtInStripTags, ...extra.filter(Boolean)])];
    const stripped = stripConfiguredTags(stripPostReplyTags(String(rawMes || '')), tags, { unpaired: true });
    return stripped
        .replace(/<details\b[^>]*>[\s\S]*?<\/details\s*>/gi, match => /剧情摘要|剧集终了|长期总览|正文摘要/.test(match) ? ' ' : match)
        .replace(/<\/?(?:i-tts|tts)\b[^>]*>/gi, '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\r\n/g, '\n')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{2,}/g, '\n')
        .trim();
}

function excerptAroundTerms(text, terms = [], maxChars = 560) {
    if (text.length <= maxChars) return text;
    const validTerms = [...new Set(terms.map(t => String(t || '').trim()).filter(t => t.length >= 2))];
    let hitIndex = -1;
    for (const term of validTerms) {
        const idx = text.indexOf(term);
        if (idx >= 0 && (hitIndex < 0 || idx < hitIndex)) hitIndex = idx;
    }
    if (hitIndex < 0) return clip(text, maxChars);
    const half = Math.floor(maxChars / 2);
    const start = Math.max(0, Math.min(text.length - maxChars, hitIndex - half));
    const slice = text.slice(start, start + maxChars);
    return `${start > 0 ? '…' : ''}${slice}${start + maxChars < text.length ? '…' : ''}`;
}

export function selectEvidenceSnippets(facts, chat = [], { excludeTags = [], maxFloors = null, perFloorChars = 560, maxTotalChars = null, minFloorChars = 12 } = {}) {
    if (!facts || !Array.isArray(chat) || !chat.length) return [];
    const candidates = new Map();
    const conflictFloorSet = new Set();
    const bump = (floor, score, reason, terms = []) => {
        if (!Number.isInteger(floor) || floor < 0 || floor >= chat.length) return;
        const existing = candidates.get(floor) || { floor, score: 0, reasons: [], terms: [] };
        existing.score = Math.max(existing.score, score) + 4;
        if (reason && !existing.reasons.includes(reason)) existing.reasons.push(reason);
        for (const term of terms) if (term && !existing.terms.includes(term)) existing.terms.push(term);
        candidates.set(floor, existing);
    };

    // 1. Open conflicts left unresolved by shallow consolidation.
    for (const conflict of facts.conflicts || []) {
        if (conflict?.status !== 'open') continue;
        const card = facts.cards?.find(item => item.id === conflict.cardId) || findCard(facts.cards || [], conflict.name);
        const terms = [conflict.name, ...(card?.aliases || []), conflict.field];
        const reason = `核对冲突「${conflict.name}·${conflict.field}」`;
        if (Number.isInteger(conflict.floorTo) && conflict.floorTo >= 0 && conflict.floorTo < chat.length) {
            bump(conflict.floorTo, 100, reason, terms);
            conflictFloorSet.add(conflict.floorTo);
        }
        const recentCardFloors = (card?.floors || []).slice(-2).filter(f => Number.isInteger(f) && f >= 0 && f < chat.length);
        for (const f of recentCardFloors) bump(f, 92, reason, terms);
        if (!(Number.isInteger(conflict.floorTo) && conflict.floorTo >= 0 && conflict.floorTo < chat.length) && recentCardFloors.length) {
            conflictFloorSet.add(recentCardFloors.at(-1));
        }
    }

    // When multiple open conflicts span > 4 floors, gently expand default floor budget up to 6 so more conflicts get real raw evidence.
    const effectiveMaxFloors = Number.isInteger(maxFloors) && maxFloors > 0
        ? maxFloors
        : Math.min(6, Math.max(4, conflictFloorSet.size));
    const effectiveMaxChars = Number.isInteger(maxTotalChars) && maxTotalChars > 0
        ? maxTotalChars
        : (effectiveMaxFloors > 4 ? 2800 : 2200);

    const activeCards = (facts.cards || []).filter(card => card.status === 'active' && card.kind !== 'note');
    for (const card of activeCards) {
        const terms = [card.name, ...(card.aliases || []), ...(card.triggers || [])];
        const timeline = (Array.isArray(card.timeline) ? card.timeline : []).filter(item => isTimelineItemActive(item, card));

        // 2. Rapid or repeated state/epistemic flips, or backfilled past discrepancies.
        if (timeline.length >= 2 || timeline.some(item => item.past)) {
            const recentItems = timeline.slice(-2);
            for (const item of recentItems) {
                if (item.sourceChatId && !item.floors?.length && !Number.isInteger(item.floor)) continue;
                const reason = `核对变更「${card.name}·${item.field}」`;
                const targetFloors = item.floors?.length ? item.floors.slice(-1) : (Number.isInteger(item.floor) ? [item.floor] : []);
                for (const f of targetFloors) bump(f, item.past ? 80 : 65 + Math.min(20, timeline.length * 4), reason, terms);
            }
        }

        // 3. Epistemic blind spots (认知), low-confidence guesses/claims, or hearsay/secret markers in notes.
        const hasEpistemic = card.kind === 'person' && !!effectiveFieldValue(card, '认知');
        const lowConfFields = (factFields[card.kind] || []).filter(k => {
            const lvl = effectiveFieldConfidence(card, k);
            return lvl === 'guess' || lvl === 'claim';
        });
        const isLowConf = card.confidence === 'guess' || card.confidence === 'claim' || lowConfFields.length > 0;
        const hasHearsay = (factFields[card.kind] || []).some(k => hearsayMarker.test(effectiveFieldValue(card, k)));
        if (isLowConf) {
            const evFloors = lowConfFields.map(k => card.fieldEvidence?.[k]?.floor).filter(Number.isInteger);
            const fallbackFloor = (card.floors || []).at(-1) ?? latestFloor(card);
            const targets = evFloors.length ? evFloors.slice(-2) : (fallbackFloor >= 0 ? [fallbackFloor] : []);
            for (const f of targets) bump(f, 56, `复核待确认推测「${card.name}${lowConfFields.length ? `·${lowConfFields[0]}` : ''}」`, terms);
        }
        if (hasEpistemic || hasHearsay) {
            const last = (card.floors || []).at(-1) ?? latestFloor(card);
            bump(last, hasEpistemic ? 50 : 42, `核对${hasEpistemic ? '认知边界' : '传闻隐情'}「${card.name}」`, terms);
        }

        // 4. Open threads with explicit causal origin floors.
        if (isOpenThread(card)) {
            const causeFloors = card.carriedOver
                ? (Array.isArray(card.causalFloors) ? card.causalFloors.filter(Number.isInteger) : [])
                : cardCausalFloors(card);
            for (const causeFloor of causeFloors.slice(-2)) {
                bump(causeFloor, 38, `核对线索起因「${card.name}」`, terms);
            }
        }
    }

    const ranked = [...candidates.values()].sort((a, b) => b.score - a.score || b.floor - a.floor);
    const out = [];
    let usedChars = 0;
    for (const cand of ranked) {
        if (out.length >= effectiveMaxFloors) break;
        const msg = chat[cand.floor];
        if (!msg?.mes) continue;
        const cleaned = cleanFloorEvidenceText(msg.mes, excludeTags);
        if (cleaned.length < minFloorChars) continue;
        const excerpt = excerptAroundTerms(cleaned, cand.terms, perFloorChars);
        if (out.length && usedChars + excerpt.length > effectiveMaxChars) continue;
        usedChars += excerpt.length;
        out.push({
            floor: cand.floor,
            role: msg.is_user ? '用户' : '正文',
            reason: cand.reasons.slice(0, 2).join('；'),
            text: excerpt,
        });
    }
    return out.sort((a, b) => a.floor - b.floor);
}

const HIGH_IMPACT_OWNERSHIP_RE = /(?:交给|交予|递给|托付|暂借|借给|借出|归还|还给|送修|修理|取回|收回|拿走|保管|持有|藏在|暗箱|查出|调查)/;
const HIGH_IMPACT_EPISTEMIC_RE = /(?:不可告知|不得告知|瞒着|隐瞒|保密|告知|告诉|透露|坦白|说漏嘴|骗|谎称|惊喜|策划|传闻|谣传|误以为|不知|隐情|秘密)/;
const HIGH_IMPACT_REL_THREAD_RE = /(?:分手|绝交|相恋|暗恋|告白|订婚|约定|承诺|取消|作废|违约|毁约|单方面)/;

/**
 * Selects a small, strictly budget-bounded set of raw-prose floor excerpts for an already-scheduled
 * normal fact consolidation batch (`facts-controller.js:enqueueBatch`).
 * Only picks floors whose summary touches high-impact state (ownership/custody, epistemic boundary,
 * relationship/promise changes) or is very terse, adding 0 extra API calls and never duplicating
 * prose across mundane floors.
 */
export function selectBatchEvidenceExcerpts(takenEntries = [], chat = [], {
    excludeTags = [],
    maxFloors = 3,
    perFloorChars = 240,
    maxTotalChars = 720,
    minFloorChars = 16,
} = {}) {
    if (!Array.isArray(takenEntries) || !takenEntries.length || !Array.isArray(chat) || !chat.length) return [];
    const cap = Math.max(0, Math.floor(Number(maxTotalChars) || 0));
    if (cap < 60) return [];
    const ranked = [];
    const seenFloors = new Set();

    for (const entry of takenEntries) {
        if (!entry?.item || entry.item.externalImport || entry.item.carriedOver) continue;
        const plain = String(entry.plain || entry.item.content || '').trim();
        const floors = Array.isArray(entry.floors) ? entry.floors.filter(f => Number.isInteger(f) && f >= 0 && f < chat.length) : [];
        if (!floors.length) continue;
        const primaryFloor = floors[floors.length - 1];
        if (seenFloors.has(primaryFloor)) continue;
        seenFloors.add(primaryFloor);

        let score = 0;
        const reasons = [];
        if (HIGH_IMPACT_OWNERSHIP_RE.test(plain)) { score += 50; reasons.push('归属/保管变动'); }
        if (HIGH_IMPACT_EPISTEMIC_RE.test(plain)) { score += 45; reasons.push('知情/传闻边界'); }
        if (HIGH_IMPACT_REL_THREAD_RE.test(plain)) { score += 40; reasons.push('关系/约定变化'); }
        if (plain.length < 95) { score += 20; reasons.push('摘要较简略'); }
        if (score <= 0) continue;

        const msg = chat[primaryFloor];
        if (!msg?.mes) continue;
        const cleaned = cleanFloorEvidenceText(msg.mes, excludeTags);
        if (cleaned.length < minFloorChars) continue;
        // Skip if the summary already contains virtually the full prose verbatim.
        if (plain.length >= cleaned.length && plain.includes(cleaned.slice(0, Math.min(40, cleaned.length)))) continue;

        const terms = (plain.match(/[\u4e00-\u9fff]{2,8}|[A-Za-z][A-Za-z0-9_-]{2,}/g) || []).slice(0, 8);
        const excerpt = excerptAroundTerms(cleaned, terms, perFloorChars);
        if (!excerpt) continue;
        ranked.push({
            floor: primaryFloor,
            role: msg.is_user ? '用户' : '正文',
            reason: reasons.slice(0, 2).join('、'),
            text: excerpt,
            score,
        });
    }

    ranked.sort((a, b) => b.score - a.score || a.floor - b.floor);
    const out = [];
    let used = 0;
    for (const item of ranked) {
        if (out.length >= maxFloors) break;
        const lineLen = item.text.length + 28;
        if (out.length > 0 && used + lineLen > cap) continue;
        if (used + lineLen > cap) {
            const avail = cap - 28;
            if (avail < 48) break;
            out.push({ floor: item.floor, role: item.role, reason: item.reason, text: clip(item.text, avail) });
            used += avail + 28;
            break;
        }
        out.push({ floor: item.floor, role: item.role, reason: item.reason, text: item.text });
        used += lineLen;
    }
    return out.sort((a, b) => a.floor - b.floor);
}

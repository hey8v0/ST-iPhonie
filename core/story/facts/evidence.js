/**
 * Raw-text evidence verification (回翻原文纠错) for Deep Consolidation (深度整理).
 * Selects a small bounded set of disputed, high-churn, epistemic-sensitive, or causal-origin floors
 * and extracts cleaned raw chat prose centered around the relevant entities so summary-induced drift
 * can be verified and corrected without extra API calls. Pure: no DOM, no host, no persistence.
 */
import { parseList, stripConfiguredTags, POST_REPLY_TAGS, stripPostReplyTags } from '../shared/text.js';
import { cardCausalFloors, clip, effectiveFieldConfidence, effectiveFieldValue, factFields, findCard, hearsayMarker, isOpenThread, isTimelineItemActive, latestFloor } from './model.js';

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

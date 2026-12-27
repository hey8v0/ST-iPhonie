// Conflict evidence matching, prose snippet grounding, ownership transfer verification,
// milestone grounding, and distinct-entity heuristics.
import {
    clip,
    normalizeName,
    cardMatchesName,
    findCard,
    cardMentions,
    escapeRegExp,
    normalizeChineseWeekdays,
} from './schema.js';
import {
    effectiveFieldValue,
    isThreadStatusSettled,
    cardInvolvesPerson,
} from './evidence-read.js';

const THREAD_SETTLEMENT_ACTION_RE = /(?:撕毁|毁掉|烧毁|查明|水落石出|真相大白|兑现|履行|完成|达成|结束|了结|放弃|作废|取消|解决|破案|揭穿|落幕|消散|已了)/;

const EVIDENCE_STOP_TOKENS = new Set([
    '已经', '目前', '现在', '曾经', '正在', '这里', '那里', '这个', '那个', '自己', '他们', '她们', '我们', '你们',
    '因为', '所以', '但是', '不过', '如果', '虽然', '或者', '还是', '可能', '大概', '似乎', '好像', '其实', '确实',
    '明确', '确认', '原文', '楼层', '记录', '说法', '冲突', '现状', '不是', '没有', '已经', '可以', '应该', '需要',
    '转移', '改为', '变成', '成为', '依然', '仍然', '还是', '一直', '一起', '之后', '之前', '附近', '时候', '地方',
]);

export function extractCitedFloors(rawText = '') {
    const source = String(rawText || '');
    if (!source) return [];
    const found = new Set();
    const rangeRe = /第\s*(\d+)\s*(?:[—–\-~至到]\s*(\d+)\s*)?楼/g;
    let match;
    while ((match = rangeRe.exec(source))) {
        const a = Number(match[1]);
        if (Number.isInteger(a) && a >= 0) found.add(a);
        if (match[2] != null) {
            const b = Number(match[2]);
            if (Number.isInteger(b) && b >= 0) found.add(b);
        }
    }
    const plainFloorRe = /(\d+)\s*楼/g;
    while ((match = plainFloorRe.exec(source))) {
        const n = Number(match[1]);
        if (Number.isInteger(n) && n >= 0) found.add(n);
    }
    const hashFloorRe = /(?:^|[^\w])#(\d+)(?!\w)/g;
    while ((match = hashFloorRe.exec(source))) {
        const n = Number(match[1]);
        if (Number.isInteger(n) && n >= 0) found.add(n);
    }
    return [...found].sort((a, b) => a - b);
}

export function normalizeEvidenceList(evidence = null, evidenceFloors = null) {
    const byFloor = new Map();
    for (const raw of Array.isArray(evidence) ? evidence : []) {
        if (Number.isInteger(raw) && raw >= 0) {
            if (!byFloor.has(raw)) byFloor.set(raw, { floor: raw, text: '', reason: '' });
            continue;
        }
        if (!raw || typeof raw !== 'object') continue;
        const floor = Number(raw.floor);
        if (!Number.isInteger(floor) || floor < 0) continue;
        const prev = byFloor.get(floor);
        const textVal = String(raw.text || '').trim();
        const reasonVal = String(raw.reason || '').trim();
        if (!prev) {
            byFloor.set(floor, {
                floor,
                text: textVal,
                reason: reasonVal,
                ...(typeof raw.textHash === 'string' && raw.textHash ? { textHash: raw.textHash } : {}),
                ...(typeof raw.swipeKey === 'string' && raw.swipeKey ? { swipeKey: raw.swipeKey } : {}),
            });
        } else {
            if (!prev.text && textVal) prev.text = textVal;
            if (!prev.textHash && typeof raw.textHash === 'string' && raw.textHash) prev.textHash = raw.textHash;
            if (!prev.swipeKey && typeof raw.swipeKey === 'string' && raw.swipeKey) prev.swipeKey = raw.swipeKey;
            if (reasonVal && !prev.reason.includes(reasonVal)) prev.reason = prev.reason ? `${prev.reason}；${reasonVal}` : reasonVal;
        }
    }
    for (const rawFloor of Array.isArray(evidenceFloors) ? evidenceFloors : []) {
        const floor = Number(rawFloor);
        if (Number.isInteger(floor) && floor >= 0 && !byFloor.has(floor)) {
            byFloor.set(floor, { floor, text: '', reason: '' });
        }
    }
    return [...byFloor.values()].sort((a, b) => a.floor - b.floor);
}

export function conflictRelatedFloors(conflict, card = null) {
    const floors = new Set();
    if (Number.isInteger(conflict?.floorTo) && conflict.floorTo >= 0) floors.add(conflict.floorTo);
    for (const f of card?.floors || []) if (Number.isInteger(f) && f >= 0) floors.add(f);
    const asOfFloor = card?.asOf?.[conflict?.field];
    if (Number.isInteger(asOfFloor) && asOfFloor >= 0) floors.add(asOfFloor);
    const evFloor = card?.fieldEvidence?.[conflict?.field]?.floor;
    if (Number.isInteger(evFloor) && evFloor >= 0) floors.add(evFloor);
    return floors;
}

export function matchConflictEvidence(conflict, card = null, evidence = null) {
    const list = normalizeEvidenceList(evidence);
    if (!conflict || !list.length) return [];
    const related = conflictRelatedFloors(conflict, card);
    const conflictName = String(conflict.name || '').trim();
    const conflictNameLower = conflictName.toLowerCase();
    return list.filter(item => {
        if (related.has(item.floor)) return true;
        if (conflictName && item.reason && item.reason.includes(conflictName)) return true;
        if (item.text) {
            if (card && cardMentions(card, item.text) > 0) return true;
            if (conflictNameLower.length >= 2 && item.text.toLowerCase().includes(conflictNameLower)) return true;
        }
        return false;
    });
}

export function evidenceGroundingTokens(rawValue = '') {
    const clean = String(rawValue || '')
        .toLowerCase()
        .replace(/【[^】]*】/g, ' ')
        .replace(/第\s*\d+\s*楼/g, ' ')
        .replace(/[\s，。！？、：；“”"'（）()【】\[\]《》<>·・\-—_\/|｜]+/g, ' ')
        .trim();
    if (!clean) return [];
    const tokens = new Set();
    for (const chunk of clean.split(' ')) {
        if (!chunk) continue;
        if (/^[a-z0-9_]+$/i.test(chunk)) {
            if (chunk.length >= 3 || (/^\d+$/.test(chunk) && chunk.length >= 2)) tokens.add(chunk);
            continue;
        }
        if (chunk.length === 1) continue;
        for (let i = 0; i <= chunk.length - 2; i++) {
            const bg = chunk.slice(i, i + 2);
            if (!EVIDENCE_STOP_TOKENS.has(bg)) tokens.add(bg);
        }
    }
    return [...tokens];
}

export const NEGATION_EVIDENCE_RE = /(?:从未|从没|从不|并未|并没|并没有|没有|没能|没去|没在|没把|没拿|没搬|没来|没离开|并非|不是|绝非|绝不|决不|不再|不会|不可能|压根没|根本没|根本不|否认|矢口否认|辟谣|绝无此事|子虚乌有|纯属谣言|胡说|胡扯|瞎说|谎称|假装|假扮|伪装|实则并未|并非如此)/;
export const UNCERTAIN_EVIDENCE_RE = /(?:据说|听说|传闻|传言|谣传|风传|有人说|坊间传|路人说|路人胡乱传言|似乎|好像|仿佛|或许|也许|大概|可能|恐怕|估计|猜测|怀疑|以为|误以为|如果|假如|要是|倘若|万一|假设|若非|若是|一旦|倘使|难道|是否|是不是)/;
const PROSPECTIVE_EVIDENCE_RE = /(?:打算|想要|准备(?:明天|明日|次日|明早|明晚|后天|今晚|今夜|改天|改日|稍后|待会儿|把|将|交|递|送|给|还|搬|去|走|回|前往|离开)|决定(?:明天|明日|次日|明早|明晚|后天|今晚|今夜|改天|改日|稍后|待会儿|要|把|将|交|递|送|给|还|搬|去|走|回|前往)|约定(?:明天|明日|次日|明早|明晚|后天|今晚|今夜|改天|改日|把|将|交|递|送|给|还)|明天|明日|明早|明晚|后天|改天|改日|来日|日后|以后再|到时候|稍后再?|待会儿再?|将要|将在|将于|即将|\b(?:tomorrow|next\s+time|plan(?:s|ned|ning)?\s+to|intend(?:s|ed)?\s+to|decide[ds]?\s+to|will\s+(?:give|hand|pass|return|move|go))\b)/i;
const EVIDENCE_PLAN_EXEC_PREFIX_RE = /(?:按照|按着|按|依照|依|照着?|如|原|依原|按原|执行|完成|落实|实施)$/;
const EVIDENCE_PROSPECTIVE_PLAN_RE = /计划(?:着|要|把|将|交|递|送|给|还|搬|去|走|回|前往|离开|明天|明日|次日|明早|明晚|后天|今晚|今夜|改天|改日|稍后|待会儿)/g;
function isProspectiveEvidenceClause(clause) {
    const raw = String(clause || '');
    if (!raw) return false;
    if (PROSPECTIVE_EVIDENCE_RE.test(raw)) return true;
    EVIDENCE_PROSPECTIVE_PLAN_RE.lastIndex = 0;
    let m;
    while ((m = EVIDENCE_PROSPECTIVE_PLAN_RE.exec(raw))) {
        const before = raw.slice(Math.max(0, m.index - 4), m.index).trim();
        if (!EVIDENCE_PLAN_EXEC_PREFIX_RE.test(before)) return true;
    }
    return false;
}
function isUncertainEvidenceClause(clause) {
    return UNCERTAIN_EVIDENCE_RE.test(clause) || isProspectiveEvidenceClause(clause);
}
export const REALITY_CONTRAST_RE = /(?:其实|实则|实际上|事实上|真相是|但实际上|然而实际上|不过实际上|却是|却早已)/;
const JOINT_ACTOR_LINK_RE = /^[\s、]*(?:与|和|同|跟|及|以及|带着|携|拉着|扶着|陪着|陪同|并肩|一起|共同|一道)[\s、]*$/;
export const QUESTION_ENDING_RE = /[？?]\s*$|吗[。！？!?\s]*$/;

export function splitEvidenceSentences(textValue = '') {
    return (String(textValue || '').match(/[^。！？!?；;\n]+[。！？!?；;\n]?/g) || [])
        .map(s => s.trim())
        .filter(Boolean);
}

function splitEvidenceClauses(sentence = '') {
    return String(sentence || '')
        .split(/[，,、：:]+/)
        .map(s => s.trim())
        .filter(Boolean);
}

export function cardNameList(card, fallbackName = '') {
    const names = [];
    if (card) {
        if (card.name) names.push(String(card.name).trim());
        for (const a of card.aliases || []) if (String(a || '').trim()) names.push(String(a).trim());
    } else if (fallbackName) {
        names.push(String(fallbackName).trim());
    }
    return [...new Set(names.filter(n => n.length >= 2))];
}

function lastMentionRangeBefore(clauseLower, names, limitPos) {
    let best = null;
    for (const rawName of names) {
        const needle = rawName.toLowerCase();
        let idx = clauseLower.indexOf(needle);
        while (idx >= 0 && idx < limitPos) {
            if (!best || idx > best.start) best = { start: idx, end: idx + needle.length };
            idx = clauseLower.indexOf(needle, idx + 1);
        }
    }
    return best;
}

export function clauseMentionsTarget(clause, card, conflictName) {
    if (!clause) return false;
    if (card && cardMentions(card, clause) > 0) return true;
    if (card?.kind === 'relationship') {
        const effPair = effectiveFieldValue(card, '双方');
        if (effPair) {
            const pair = effPair.split(/[、，,与和跟&×↔—–\-\/\s]+/).map(s => s.trim()).filter(s => s.length >= 2);
            const lower = clause.toLowerCase();
            if (pair.length >= 2 && pair.every(name => lower.includes(name.toLowerCase()))) return true;
        }
    }
    const nameLower = String(conflictName || '').trim().toLowerCase();
    return nameLower.length >= 2 && clause.toLowerCase().includes(nameLower);
}

function clauseMentionsOtherPerson(clause, card, otherCards = []) {
    if (!clause || !otherCards.length) return false;
    for (const other of otherCards) {
        if (!other || other.id === card?.id || other.kind !== 'person') continue;
        if (cardMentions(other, clause) > 0) return true;
    }
    return false;
}

export function verifySnippetGrounding({ snippetText = '', card = null, openItem = null, nextVal = '', excludeFromTokens = '', allCards = [] } = {}) {
    const rawSnippet = String(snippetText || '').trim();
    if (!rawSnippet) return { ok: null, code: 'no_text' };
    const trimmed = String(nextVal || '').replace(/【[^】]*】/g, '').trim();
    const trimmedLower = trimmed.toLowerCase();
    if (!trimmedLower) return { ok: false, code: 'ungrounded_accept' };

    const allNextTokens = evidenceGroundingTokens(trimmedLower);
    const excludeTokenSet = new Set(evidenceGroundingTokens(excludeFromTokens || ''));
    const deltaTokens = allNextTokens.filter(tok => !excludeTokenSet.has(tok));
    const targetTokens = deltaTokens.length ? deltaTokens : allNextTokens;
    const minTokenHits = targetTokens.length >= 3 ? 2 : 1;

    const claimIsNegative = NEGATION_EVIDENCE_RE.test(trimmed);
    const claimIsUncertain = UNCERTAIN_EVIDENCE_RE.test(trimmed);
    const targetNames = cardNameList(card, openItem?.name);
    const otherPeople = (Array.isArray(allCards) ? allCards : []).filter(c => c && c.kind === 'person' && c.id !== card?.id);
    const otherNames = otherPeople.flatMap(p => cardNameList(p));

    const matchValueInClause = clause => {
        const lower = clause.toLowerCase();
        if (trimmedLower.length >= 2) {
            const exactPos = lower.indexOf(trimmedLower);
            if (exactPos >= 0) return { hit: true, pos: exactPos };
        }
        if (targetTokens.length) {
            let hits = 0;
            let earliestPos = Infinity;
            for (const tok of targetTokens) {
                const pos = lower.indexOf(tok);
                if (pos >= 0) {
                    hits += 1;
                    if (pos < earliestPos) earliestPos = pos;
                }
            }
            if (hits >= minTokenHits) return { hit: true, pos: earliestPos };
            return { hit: false, pos: -1 };
        }
        if (trimmedLower.length === 1) {
            const pos = lower.indexOf(trimmedLower);
            if (pos >= 0) return { hit: true, pos };
        }
        return { hit: false, pos: -1 };
    };

    const sentences = splitEvidenceSentences(rawSnippet);
    let sawNegatedOrUncertain = false;
    let sawEntityMismatch = false;
    let prevSentenceHadTarget = false;

    for (const sentence of sentences) {
        const sentenceIsQuestion = QUESTION_ENDING_RE.test(sentence);
        const clauses = splitEvidenceClauses(sentence);
        let activeSubjectIsTarget = false;
        let sentenceMatchedTarget = false;
        // Hearsay and conditional scope ("据说，...", "如果...，她就会...") persist across commas in the same sentence
        // unless explicitly broken by a reality-contrast pivot ("其实 / 实则 / 事实上").
        let sentenceUncertainScope = false;

        for (let i = 0; i < clauses.length; i++) {
            const clause = clauses[i];
            const clauseLower = clause.toLowerCase();
            if (REALITY_CONTRAST_RE.test(clause)) {
                sentenceUncertainScope = false;
            } else if (isUncertainEvidenceClause(clause)) {
                sentenceUncertainScope = true;
            }

            const mentionsTarget = clauseMentionsTarget(clause, card, openItem?.name);
            const mentionsOther = !mentionsTarget && clauseMentionsOtherPerson(clause, card, otherPeople);

            if (mentionsTarget) {
                activeSubjectIsTarget = true;
                sentenceMatchedTarget = true;
            } else if (mentionsOther) {
                activeSubjectIsTarget = false;
            } else if (i === 0 && prevSentenceHadTarget && /^(?:他|她|它|其|此人|这人|对方)/.test(clause)) {
                activeSubjectIsTarget = true;
            }

            const valueMatch = matchValueInClause(clause);
            if (!valueMatch.hit) continue;

            // Check multi-entity actor proximity inside the same clause:
            // e.g. "林晚目送沈砚搬入城东药铺" -> 沈砚 is the direct actor before "搬入", NOT 林晚!
            // Joint actions ("林晚与沈砚一起搬入...") remain bound to both.
            let actorBelongsToOther = false;
            if (card?.kind === 'person' && otherNames.length && valueMatch.pos > 0) {
                const otherBefore = lastMentionRangeBefore(clauseLower, otherNames, valueMatch.pos);
                if (otherBefore) {
                    const targetBefore = lastMentionRangeBefore(clauseLower, targetNames, valueMatch.pos);
                    if (!targetBefore) {
                        actorBelongsToOther = true;
                    } else if (otherBefore.start > targetBefore.start) {
                        const between = clause.slice(targetBefore.end, otherBefore.start).trim();
                        if (!JOINT_ACTOR_LINK_RE.test(between)) actorBelongsToOther = true;
                    }
                }
            }

            // Entity binding: clause must target this card (or inherit subject in same sentence / direct pronoun continuation),
            // or for non-person cards (item/place/thread/rule) allow sentence-level mention of the card or holder.
            const entityBound = !actorBelongsToOther && (
                activeSubjectIsTarget
                || (card && card.kind !== 'person' && (sentenceMatchedTarget || clauseMentionsTarget(sentence, card, openItem?.name)))
            );
            if (!entityBound && (card || openItem?.name)) {
                sawEntityMismatch = true;
                continue;
            }

            const clauseHasNegation = NEGATION_EVIDENCE_RE.test(clause);
            const clauseHasUncertain = isUncertainEvidenceClause(clause) || sentenceUncertainScope || sentenceIsQuestion;

            if (!claimIsNegative && clauseHasNegation) {
                sawNegatedOrUncertain = true;
                continue;
            }
            if (claimIsNegative && !clauseHasNegation) {
                sawNegatedOrUncertain = true;
                continue;
            }
            if (!claimIsUncertain && clauseHasUncertain) {
                sawNegatedOrUncertain = true;
                continue;
            }
            const excerpt = clip(sentence.length <= 56 ? sentence : clause, 56);
            return { ok: true, code: 'grounded', matchedClause: excerpt };
        }
        prevSentenceHadTarget = sentenceMatchedTarget;
    }

    if (sawNegatedOrUncertain) return { ok: false, code: 'negated_or_uncertain_evidence' };
    if (sawEntityMismatch) return { ok: false, code: 'entity_mismatch_evidence' };
    return { ok: false, code: 'ungrounded_accept' };
}

const DISTINCT_ROLE_GROUPS = [
    ['长女', '次女', '三女', '幼女', '小女'],
    ['长子', '次子', '三子', '幼子', '小儿'],
    ['长兄', '次兄', '兄长', '大哥', '二哥', '三哥', '哥哥', '弟弟', '小弟'],
    ['长姐', '次姐', '大姐', '二姐', '三姐', '姐姐', '妹妹', '小妹'],
    ['大少爷', '二少爷', '三少爷', '四少爷'],
    ['大小姐', '二小姐', '三小姐', '四小姐'],
    ['大师兄', '二师兄', '三师兄', '师兄', '师弟'],
    ['大师姐', '二师姐', '三师姐', '师姐', '师妹'],
    ['父亲', '母亲', '爸爸', '妈妈', '父王', '母后'],
    ['左护法', '右护法'],
];
const ALIAS_REL_RE = /^(?:马甲|别名|化名|真身|同人|同一人|分身|旧名|曾用名|alias|same_as)$/i;

/**
 * Returns true when two same-kind cards carry strong evidence of being distinct individuals rather than aliases
 * (e.g. an active relationship card connects them, explicit non-alias relation links them, or contrasting
 * kinship/ordinal titles like 「林家长女」 vs 「林家次女」).
 */
export function cardsLookDistinctEntities(a, b, allCards = []) {
    if (!a || !b || a.id === b.id) return false;
    const nameA = String(a.name || '').trim();
    const nameB = String(b.name || '').trim();
    if (nameA && nameB) {
        for (const group of DISTINCT_ROLE_GROUPS) {
            const tokA = group.find(tok => nameA.includes(tok));
            const tokB = group.find(tok => nameB.includes(tok));
            if (tokA && tokB && tokA !== tokB && nameA.replace(tokA, '') === nameB.replace(tokB, '')) {
                return true;
            }
        }
    }
    const relA = (a.relations || []).some(r => r && !ALIAS_REL_RE.test(String(r.rel || '').trim()) && cardMatchesName(b, r.target));
    const relB = (b.relations || []).some(r => r && !ALIAS_REL_RE.test(String(r.rel || '').trim()) && cardMatchesName(a, r.target));
    if (relA || relB) return true;
    if (a.kind === 'person' && b.kind === 'person' && Array.isArray(allCards)) {
        for (const c of allCards) {
            if (!c || c.kind !== 'relationship' || c.status === 'retired') continue;
            if (cardInvolvesPerson(a, c) && cardInvolvesPerson(b, c)) return true;
        }
    }
    return false;
}

export function verifyConflictResolution({ openItem, card = null, verdict = '', nextVal = '', reason = '', evidenceList = [], allCards = [] } = {}) {
    if (!openItem || !verdict) return { ok: false, code: 'invalid', message: '裁决信息不完整，已保留由你裁决' };
    if (!Array.isArray(evidenceList) || !evidenceList.length) {
        return { ok: false, code: 'no_evidence', message: `冲突「${openItem.name}·${openItem.field}」缺少原文证据核查，已保留由你裁决` };
    }
    const evidenceByFloor = new Map(evidenceList.map(item => [item.floor, item]));
    const citedFloors = extractCitedFloors(reason);
    const citedVerified = citedFloors.filter(f => evidenceByFloor.has(f));
    if (citedFloors.length && !citedVerified.length) {
        return { ok: false, code: 'cited_floor_not_in_evidence', message: `冲突「${openItem.name}·${openItem.field}」引用的楼层不在本次原文核查范围内，已保留由你裁决` };
    }
    const matchedAll = matchConflictEvidence(openItem, card, evidenceList);
    const matchedFloorSet = new Set(matchedAll.map(item => item.floor));
    let candidates;
    if (citedVerified.length) {
        candidates = citedVerified
            .map(f => evidenceByFloor.get(f))
            .filter(item => item && (matchedFloorSet.has(item.floor) || (item.text && card && cardMentions(card, item.text) > 0)));
        if (!candidates.length) {
            return { ok: false, code: 'irrelevant_evidence_floor', message: `冲突「${openItem.name}·${openItem.field}」引用的原文楼层与该卡片无关，已保留由你裁决` };
        }
    } else {
        if (!String(reason || '').trim() || !matchedAll.length) {
            return { ok: false, code: 'missing_conflict_evidence', message: `冲突「${openItem.name}·${openItem.field}」未附对应原文证据，已保留由你裁决` };
        }
        candidates = matchedAll;
    }
    // #02: Require actual raw-text snippets — bare floor numbers without prose can locate a floor, never auto-adjudicate.
    const candidateSnippets = candidates
        .filter(item => item && String(item.text || '').trim())
        .sort((a, b) => (a.floor ?? 0) - (b.floor ?? 0));
    if (!candidateSnippets.length) {
        return {
            ok: false,
            code: 'missing_evidence_text',
            message: `冲突「${openItem.name}·${openItem.field}」仅有楼层编号、缺少原文正文核验，已保留由你裁决`,
        };
    }
    // #01: Inspect the full union of cited AND all conflict-matched snippets (sorted chronologically) so a model
    // cannot cherry-pick an earlier floor to dismiss a real later floor or hide a strictly later contradiction.
    const inspectMap = new Map();
    for (const item of [...matchedAll, ...candidateSnippets]) {
        if (!item || !String(item.text || '').trim()) continue;
        if (!inspectMap.has(item.floor)) inspectMap.set(item.floor, item);
    }
    const textSnippets = [...inspectMap.values()].sort((a, b) => (a.floor ?? 0) - (b.floor ?? 0));
    const candidateFloorSet = new Set(candidateSnippets.map(item => item.floor));

    const targetSaysVal = verdict === 'accept' ? nextVal : openItem.says;
    const affirmSays = [];
    const negatedSays = [];
    const affirmCurrent = [];
    let bestAcceptFailCode = 'ungrounded_accept';
    const isItemOwnerConflict = card?.kind === 'item' && openItem?.field === '持有者';
    for (const item of textSnippets) {
        const saysCheck = isItemOwnerConflict
            ? verifyOwnershipTransferGrounding({ snippetText: item.text, card, from: openItem.current || '', to: targetSaysVal, allCards })
            : verifySnippetGrounding({ snippetText: item.text, card, openItem, nextVal: targetSaysVal, excludeFromTokens: openItem.current || '', allCards });
        if (saysCheck.ok === true) {
            affirmSays.push({ item, matchedClause: saysCheck.matchedClause || '' });
        } else {
            if (saysCheck.code === 'negated_or_uncertain_evidence' || saysCheck.code === 'ownership_counter_evidence') {
                negatedSays.push(item);
                if (candidateFloorSet.has(item.floor)) bestAcceptFailCode = saysCheck.code;
            } else if (saysCheck.code === 'entity_mismatch_evidence' && candidateFloorSet.has(item.floor) && bestAcceptFailCode === 'ungrounded_accept') {
                bestAcceptFailCode = saysCheck.code;
            }
        }
        if (openItem.current) {
            const currentCheck = isItemOwnerConflict
                ? verifyOwnershipTransferGrounding({ snippetText: item.text, card, from: targetSaysVal || '', to: openItem.current, allCards })
                : verifySnippetGrounding({ snippetText: item.text, card, openItem, nextVal: openItem.current, excludeFromTokens: targetSaysVal || '', allCards });
            if (currentCheck.ok === true) {
                affirmCurrent.push(item);
            }
        }
    }

    if (verdict === 'accept') {
        const citedAffirms = affirmSays.filter(a => candidateFloorSet.has(a.item.floor));
        if (!citedAffirms.length) {
            if (bestAcceptFailCode === 'negated_or_uncertain_evidence' || bestAcceptFailCode === 'ownership_counter_evidence') {
                return { ok: false, code: bestAcceptFailCode, message: `冲突「${openItem.name}·${openItem.field}」的原文包含否定、反证、传闻或假设表述，不能作为实锤自动结案，已保留由你裁决` };
            }
            if (bestAcceptFailCode === 'entity_mismatch_evidence') {
                return { ok: false, code: bestAcceptFailCode, message: `冲突「${openItem.name}·${openItem.field}」的原文片段未直接指向该卡片对象，未自动升为实锤，已保留由你裁决` };
            }
            return { ok: false, code: 'ungrounded_accept', message: `冲突「${openItem.name}·${openItem.field}」的原文片段未直接印证新说法，未自动升为实锤，已保留由你裁决` };
        }
        const latestAccept = citedAffirms.at(-1);
        // If a strictly later floor negated the new claim or re-affirmed the old state, keep open for user adjudication.
        const contradictedLater = negatedSays.some(n => (n.floor ?? -1) > (latestAccept.item.floor ?? -1))
            || affirmCurrent.some(c => (c.floor ?? -1) > (latestAccept.item.floor ?? -1));
        if (contradictedLater) {
            return { ok: false, code: 'accept_contradicted_later', message: `冲突「${openItem.name}·${openItem.field}」存在更晚楼层的相反或存疑原文，未自动升为实锤，已保留由你裁决` };
        }
        return { ok: true, verifiedFloor: latestAccept.item.floor, verifiedEvidence: latestAccept.item, matchedClause: latestAccept.matchedClause };
    }

    // Dismiss verification: whenever ANY inspected raw snippet affirmatively grounds openItem.says, never auto-dismiss.
    if (affirmSays.length) {
        return { ok: false, code: 'dismiss_contradicted_by_evidence', message: `冲突「${openItem.name}·${openItem.field}」的原文支持新说法（或跨楼存在新旧并列证据），已拦截驳回并保留由你裁决` };
    }
    const citedNegated = negatedSays.filter(n => candidateFloorSet.has(n.floor));
    const citedCurrent = affirmCurrent.filter(c => candidateFloorSet.has(c.floor));
    const dismissSupport = citedNegated.length ? citedNegated.at(-1) : (citedCurrent.length ? citedCurrent.at(-1) : null);
    if (dismissSupport) {
        return { ok: true, verifiedFloor: dismissSupport.floor, verifiedEvidence: dismissSupport };
    }
    return { ok: false, code: 'ungrounded_dismiss', message: `冲突「${openItem.name}·${openItem.field}」的原文不足以直接驳回新说法，已保留由你裁决` };
}

const OWNERSHIP_TRANSFER_RE = /(?:交给|交予|交到|交还|转交|递给|递予|送给|赠予|赠给|赠送|赐予|赐给|赏给|托付|交付|让给|留给|还给|退还|退回|归还|还回|归于|归给|归|属于|所有|归属|拿走|拿起|拿回|夺走|抢走|偷走|捡起|拾起|收下|收好|收入|收回|收起|收着|揣进|揣入|戴上|佩戴|佩在|握着|握在|攥在|拿着|持有|保管|掌管|执掌|占有|买下|购得|获得|拿到|得到|取走|带走|落入|落在|易主|转手|继承|接过|接下|给了|递了|送了|归了|拥有|贴身藏好|藏好|藏起|藏着|藏在|锁回|锁进|锁在|放回|留在|留着|带在身上|随身携带|随身带着|贴身带着|贴身佩戴|存放在|\b(?:give|gave|given|hand|handed|pass|passed|return|returned|belong|belongs|own|owns|owned|hold|holds|held|keep|keeps|kept|take|took|taken|receive|received|possess|possesses|custody)\b)/i;
const OWNERSHIP_GIVER_ARROW_RE = /(?:交给|交予|交到|交还给?|退还给?|退回给?|归还给?|还回给?|转交给?|递给|递予|送给|赠予|赠给|赠送给?|赐予|赐给|赏给|托付给?|交付给?|让给|留给|还给|给了|递了|送了|归于|归给|归)\s*(?:了)?/;
const OWNERSHIP_RETURN_ARROW_RE = /(?:交还给?|退还给?|退回给?|归还给?|还回给?|还给)/;
const OWNERSHIP_RECIPIENT_SELF_RE = /(?:拿走|拿起|拿回|夺走|抢走|偷走|捡起|拾起|收下|收好|收入|收回|收起|收着|揣进|揣入|戴上|佩戴|佩在|握着|握在|攥在|拿着|持有|保管|掌管|执掌|占有|买下|购得|获得|拿到|得到|取走|带走|继承|接过|接下|拥有|所有|归属|属于|贴身藏好|藏好|藏起|藏着|藏在|锁回|锁进|锁在|放回|留在|留着|带在身上|随身携带|随身带着|贴身带着|贴身佩戴|存放在|\b(?:own|owns|owned|hold|holds|held|keep|keeps|kept|take|took|taken|receive|received|possess|possesses|belong|belongs)\b)/i;
const OWNERSHIP_RETAIN_PREFIX_RE = /(?:仍然|依然|依旧|仍旧|还是|仍|一直|始终)/;
const OWNERSHIP_PAST_PREFIX_RE = /(?:原本|本来|原先|此前|以前|曾|曾经|过去)/;
const OWNERSHIP_RECLAIM_RE = /(?:收回|收了回去|收了回来|收归|拿回|拿了回去|取回|夺回|抢回|要回|放回原处|锁回|重新收好|物归原主)/;
const IMPLICIT_RETURN_TO_ORIGIN_RE = /(?:还(?:了)?回去|交还回去|退(?:了)?回去|放回原处|物归原主)/;
const DIRECTIONLESS_RETURN_RE = /(?:还回|退回|退还|归还)/;
const THIRD_PERSON_RECIPIENT_RE = /^(?:他|她|对方|原主|原本的主人|其)(?:们)?(?:手中|手里|手上|处)?(?=[，,。！？!?；;\s]|$)/;
const TEMPORARY_INSPECT_RE = /(?:递给|递予|交给|交予|借给|拿给)[^，,。！？!?；;\n]{0,12}(?:看|瞧|端详|端看|鉴赏|验看|一观|一眼|翻看|试戴|观摩)/;
const ITEM_PRONOUN_RE = /(?:它|此物|这件|那件|这枚|那枚|这把|那把|这块|那块|这只|那只|这支|那支)/;
const BA_OBJECT_RE = /(?:把|将)([^，,。！？!?；;\n]{1,22}?)(?:交给|交予|交到|交还|退还|退回|归还|还回|转交|递给|递予|送给|赠予|赠给|赠送|赐予|赐给|赏给|托付|交付|让给|留给|还给|给了|递了|送了|拿走|拿起|拿回|夺走|抢走|偷走|捡起|拾起|收下|收好|收回|收起|锁回|锁进|锁在|放回|藏好|藏起|贴身藏好|带走|取走|借给)/;
const ANOTHER_OBJECT_RE = /另一[把件枚块只支个条张份本颗串根面枚]?|别的|其他/;

function resolveOwnerNameVariants(ownerVal, allCards = []) {
    const clean = String(ownerVal || '').replace(/【[^】]*】/g, '').trim();
    if (!clean) return [];
    const card = Array.isArray(allCards) ? findCard(allCards, clean, 'person') : null;
    const names = card ? [clean, ...cardNameList(card)] : [clean];
    return [...new Set(names.filter(n => n.length >= 2))];
}

function textMentionsAnyName(haystack, names) {
    if (!haystack || !names.length) return false;
    const lower = String(haystack).toLowerCase();
    return names.some(n => lower.includes(n.toLowerCase()));
}

function nameAppearsAsPrepositionSource(clause, names) {
    if (!clause || !names.length) return false;
    for (const n of names) {
        if (new RegExp(`(?:从|自|向)${escapeRegExp(n)}(?:的)?(?:手中|手里|手心|怀里|怀中|袖中|身上|处|那儿|那里|旁|边)?`).test(clause)) {
            return true;
        }
    }
    return false;
}

function nameAppearsOutsidePrepositionSource(clause, names) {
    if (!clause || !names.length) return false;
    const stripped = names.reduce(
        (acc, n) => acc.replace(new RegExp(`(?:从|自|向)${escapeRegExp(n)}(?:的)?(?:手中|手里|手心|怀里|怀中|袖中|身上|处|那儿|那里|旁|边)?`, 'g'), ''),
        clause,
    );
    return textMentionsAnyName(stripped, names);
}

export function verifyOwnershipTransferGrounding({ snippetText = '', card = null, from = '', to = '', allCards = [] } = {}) {
    const rawSnippet = String(snippetText || '').trim();
    if (!rawSnippet) return { ok: false, code: 'no_live_floor_text' };
    const toNames = resolveOwnerNameVariants(to, allCards);
    if (!toNames.length) return { ok: false, code: 'ungrounded_ownership_transfer' };
    const fromNames = resolveOwnerNameVariants(from, allCards).filter(n => !toNames.some(t => normalizeName(t) === normalizeName(n)));
    const otherNames = (Array.isArray(allCards) ? allCards : [])
        .filter(c => c && c.kind === 'person')
        .flatMap(c => cardNameList(c))
        .filter(n => !toNames.some(t => normalizeName(t) === normalizeName(n)));
    const otherItemCards = (Array.isArray(allCards) ? allCards : [])
        .filter(c => c && c.kind === 'item' && c.id !== card?.id);

    const clauseMentionsOtherItem = clause => {
        if (ANOTHER_OBJECT_RE.test(clause)) return true;
        return otherItemCards.some(other => cardMentions(other, clause) > 0);
    };

    const sentences = splitEvidenceSentences(rawSnippet);
    let prevSentenceHadItem = false;
    let lastTransferToNew = null;
    let lastRetainedByOldOrder = -1;
    let lastNegatedToNewOrder = -1;

    const NON_PERSON_RECIPIENT_RE = /^(?:自己|本人|原处|原地|柜中|柜里|盒中|盒里|匣中|匣里|怀中|怀里|袖中|袖里|手中|手里|桌[上边旁]?|地上)$/;
    const IMPLICIT_TRANSFER_VERB_RE = /(?:交给|交予|交到|交还|转交|转手|递给|递予|送给|赠予|赠给|赠送|赐予|赐给|赏给|托付|交付|让给|留给|还给|退还|退回|归还|还回|给了|递了|送了|收回|收了回去|拿回|取回|物归原主|放回原处)/;

    for (let sIdx = 0; sIdx < sentences.length; sIdx++) {
        const sentence = sentences[sIdx];
        if (QUESTION_ENDING_RE.test(sentence)) continue;
        const mentionsItemInSentence = clauseMentionsTarget(sentence, card, card?.name);
        const sentBaMatch = BA_OBJECT_RE.exec(sentence);
        const sentBaPointsElsewhere = Boolean(
            sentBaMatch
            && !clauseMentionsTarget(String(sentBaMatch[1] || '').trim(), card, card?.name)
            && !(ITEM_PRONOUN_RE.test(String(sentBaMatch[1] || '')) && !ANOTHER_OBJECT_RE.test(String(sentBaMatch[1] || ''))),
        );
        const sentenceMentionsOther = sentBaPointsElsewhere || (!mentionsItemInSentence && clauseMentionsOtherItem(sentence));
        const implicitTransferContinuation = Boolean(
            !mentionsItemInSentence
            && prevSentenceHadItem
            && !sentenceMentionsOther
            && IMPLICIT_TRANSFER_VERB_RE.test(sentence),
        );
        const sentenceHasItem = mentionsItemInSentence
            || (prevSentenceHadItem && ITEM_PRONOUN_RE.test(sentence) && !sentenceMentionsOther)
            || implicitTransferContinuation;
        if (mentionsItemInSentence) prevSentenceHadItem = true;
        else if (sentenceMentionsOther) prevSentenceHadItem = false;
        else if (!sentenceHasItem) prevSentenceHadItem = false;
        if (!sentenceHasItem) continue;

        const clauses = splitEvidenceClauses(sentence);
        let sentenceUncertainScope = false;
        let activeItemBound = !mentionsItemInSentence && prevSentenceHadItem && (ITEM_PRONOUN_RE.test(clauses[0] || '') || implicitTransferContinuation);

        for (let cIdx = 0; cIdx < clauses.length; cIdx++) {
            const clause = clauses[cIdx];
            const order = sIdx * 1000 + cIdx;
            if (REALITY_CONTRAST_RE.test(clause)) {
                sentenceUncertainScope = false;
            } else if (isUncertainEvidenceClause(clause)) {
                sentenceUncertainScope = true;
            }

            // Clause-level object binding: prevent actions on another object in a sibling clause
            // (e.g. "沈砚把白玉佩锁回柜中，同时把另一把铜钥匙交给了林晚") from being attributed to THIS item!
            const mentionsThisItem = clauseMentionsTarget(clause, card, card?.name);
            const baMatch = BA_OBJECT_RE.exec(clause);
            if (mentionsThisItem) {
                if (baMatch) {
                    const objPhrase = String(baMatch[1] || '').trim();
                    activeItemBound = clauseMentionsTarget(objPhrase, card, card?.name)
                        || (ITEM_PRONOUN_RE.test(objPhrase) && !ANOTHER_OBJECT_RE.test(objPhrase));
                } else {
                    activeItemBound = true;
                }
            } else if (baMatch) {
                const objPhrase = String(baMatch[1] || '').trim();
                activeItemBound = clauseMentionsTarget(objPhrase, card, card?.name)
                    || (ITEM_PRONOUN_RE.test(objPhrase) && !ANOTHER_OBJECT_RE.test(objPhrase));
            } else if (clauseMentionsOtherItem(clause)) {
                activeItemBound = false;
            } else if (cIdx === 0 && prevSentenceHadItem && (ITEM_PRONOUN_RE.test(clause) || implicitTransferContinuation)) {
                activeItemBound = true;
            }

            if (sentenceUncertainScope || isUncertainEvidenceClause(clause)) continue;
            if (!activeItemBound) continue;

            const toIsSource = nameAppearsAsPrepositionSource(clause, toNames);
            const toAsNonSource = nameAppearsOutsidePrepositionSource(clause, toNames);
            const fromAsNonSource = fromNames.length > 0 && nameAppearsOutsidePrepositionSource(clause, fromNames);
            const negated = NEGATION_EVIDENCE_RE.test(clause);
            const hasTransferVerb = OWNERSHIP_TRANSFER_RE.test(clause);
            const arrowMatch = OWNERSHIP_GIVER_ARROW_RE.exec(clause);
            const beforeArrow = arrowMatch ? clause.slice(0, arrowMatch.index) : '';
            const afterArrow = arrowMatch ? clause.slice(arrowMatch.index + arrowMatch[0].length) : '';
            const cleanRecipient = afterArrow.trim().replace(/^[的了着过]+/, '').replace(/[。！？!?；;，,、\s]+.*$/, '').trim();
            const hasNonSelfRecipient = Boolean(cleanRecipient && !NON_PERSON_RECIPIENT_RE.test(cleanRecipient));
            const arrowToNew = !!(arrowMatch && textMentionsAnyName(afterArrow, toNames) && !textMentionsAnyName(afterArrow, fromNames));
            const arrowToOld = !!(arrowMatch && fromNames.length && textMentionsAnyName(afterArrow, fromNames) && !textMentionsAnyName(afterArrow, toNames));
            const arrowToOther = !!(arrowMatch && !arrowToNew && !arrowToOld && otherNames.length && textMentionsAnyName(afterArrow, otherNames));
            const arrowToPronoun = !!(arrowMatch && !arrowToNew && !arrowToOld && THIRD_PERSON_RECIPIENT_RE.test(afterArrow.trim()));
            const toIsGiver = !!(arrowMatch && textMentionsAnyName(beforeArrow, toNames));
            const isTempInspect = TEMPORARY_INSPECT_RE.test(clause);
            // Any directed non-temporary transfer away from `to` to ANY third-party recipient (even an uncarded newcomer)
            // invalidates `to` as the final holder based on action direction and sequence rather than card existence.
            const arrowAwayToAnyThirdParty = !!(
                arrowMatch
                && !isTempInspect
                && !arrowToNew
                && hasNonSelfRecipient
                && (toIsGiver || lastTransferToNew != null)
            );

            // Explicit negation of transfer / possession by `to`
            if (negated && toAsNonSource && hasTransferVerb) {
                lastNegatedToNewOrder = order;
                continue;
            }
            if (negated) continue;

            // Directionless return to origin ("还了回去 / 放回原处 / 物归原主", or bare "退还/还回" without an explicit recipient arrow to `to`).
            if (IMPLICIT_RETURN_TO_ORIGIN_RE.test(clause) || (DIRECTIONLESS_RETURN_RE.test(clause) && !arrowToNew)) {
                lastRetainedByOldOrder = order;
                continue;
            }

            // Explicit directed transfer AWAY from `to` or BACK to `from`:
            // e.g. "林晚随后把它还给了他", "林晚把白玉佩交还给了沈砚", "林晚转手交给了江舟" (carded or uncarded), or chained "随后转手交给了江舟".
            if (arrowToOld
                || (arrowToPronoun && (toIsGiver || (lastTransferToNew != null && OWNERSHIP_RETURN_ARROW_RE.test(arrowMatch[0]))))
                || (arrowToOther && !isTempInspect && (toIsGiver || lastTransferToNew != null))
                || arrowAwayToAnyThirdParty) {
                lastRetainedByOldOrder = order;
                continue;
            }

            // Explicit reclaim / lock-back ("又立即从林晚手中收回白玉佩" / "锁回柜中") invalidates any preceding handover
            // whenever `to` is the prepositional source ("从林晚手中"), or `to` is not the actor, or `from` is the actor.
            if (OWNERSHIP_RECLAIM_RE.test(clause) && (toIsSource || !toAsNonSource || fromAsNonSource)) {
                lastRetainedByOldOrder = order;
                continue;
            }

            // Explicit counter-evidence that old holder (`from`) still retains or received back the item
            if (fromAsNonSource && !OWNERSHIP_PAST_PREFIX_RE.test(clause)) {
                const retainedByOld = (OWNERSHIP_RETAIN_PREFIX_RE.test(clause) && (hasTransferVerb || /(?:手里|手中|身上|处|保管|留着)/.test(clause)))
                    || arrowToOld
                    || (!toAsNonSource && hasTransferVerb && OWNERSHIP_RECIPIENT_SELF_RE.test(clause));
                if (retainedByOld) {
                    lastRetainedByOldOrder = order;
                    continue;
                }
            }

            // Passing an item purely for temporary viewing/inspection ("递给林晚看了一眼") is NOT an ownership transfer.
            if (TEMPORARY_INSPECT_RE.test(clause)) continue;

            // Positive transfer / custody evidence for `to` (rejects passive observation like "看了一眼" and prepositional source "从林晚手中")
            if (toAsNonSource && hasTransferVerb) {
                let directedToNew = false;
                if (arrowMatch) {
                    if (arrowToNew) {
                        directedToNew = true;
                    } else if (/^(?:他|她|其|对方|自己)/.test(afterArrow.trim()) && !toIsGiver && OWNERSHIP_RECIPIENT_SELF_RE.test(beforeArrow)) {
                        directedToNew = true;
                    }
                } else if (OWNERSHIP_RECIPIENT_SELF_RE.test(clause)) {
                    directedToNew = true;
                }
                if (directedToNew) {
                    lastTransferToNew = {
                        order,
                        clause: clip(sentence.length <= 56 ? sentence : clause, 56),
                    };
                }
            }
        }
    }

    if (!lastTransferToNew) {
        return {
            ok: false,
            code: (lastRetainedByOldOrder >= 0 || lastNegatedToNewOrder >= 0) ? 'ownership_counter_evidence' : 'ungrounded_ownership_transfer',
        };
    }
    if (lastRetainedByOldOrder >= lastTransferToNew.order || lastNegatedToNewOrder >= lastTransferToNew.order) {
        return { ok: false, code: 'ownership_counter_evidence' };
    }
    return { ok: true, code: 'grounded_ownership_transfer', matchedClause: lastTransferToNew.clause };
}

export function verifyMilestoneGrounding({ card, field, from = '', to = '', ev = null, liveFloorText = '', allCards = [] } = {}) {
    // Strictly require program-read live chat prose for automatic sealing; never fall back to model-supplied quotes.
    const snippetText = String(liveFloorText || '').trim();
    if (!snippetText) return { ok: false, code: 'no_live_floor_text' };
    if (card?.kind === 'item' && field === '持有者') {
        return verifyOwnershipTransferGrounding({ snippetText, card, from, to, allCards });
    }
    const base = verifySnippetGrounding({
        snippetText,
        card,
        nextVal: to,
        excludeFromTokens: from,
        allCards,
    });
    if (base.ok === true) return base;
    // Thread settlement states like 「已了」 are normalized enum values whose source prose often describes
    // the settling event (e.g. 「撕毁了伪造的北境密信」) rather than containing the literal token 「已了」.
    if (card?.kind === 'thread' && field === '状态' && isThreadStatusSettled(to) && base.code === 'ungrounded_accept') {
        const resultVal = String(card.fields?.结果 || '').trim();
        if (resultVal) {
            const byResult = verifySnippetGrounding({ snippetText, card, nextVal: resultVal, excludeFromTokens: from, allCards });
            if (byResult.ok === true) return byResult;
        }
        const sentences = splitEvidenceSentences(snippetText);
        for (const sentence of sentences) {
            if (QUESTION_ENDING_RE.test(sentence) || NEGATION_EVIDENCE_RE.test(sentence) || UNCERTAIN_EVIDENCE_RE.test(sentence)) continue;
            const mentionsThread = clauseMentionsTarget(sentence, card, card.name)
                || evidenceGroundingTokens(card.fields?.内容 || '').some(tok => sentence.toLowerCase().includes(tok));
            if (mentionsThread && THREAD_SETTLEMENT_ACTION_RE.test(sentence)) {
                return { ok: true, code: 'grounded_thread_settlement', matchedClause: clip(sentence, 56) };
            }
        }
    }
    return base;
}


/**
 * Pure semantic source-content verification for 剧情事实 fields & evidence quotes.
 * Zero dependency on model.js / DOM / host so both model.js and evidence.js import it acyclically.
 *
 * Distinguishes:
 * - 'verbatim': direct quote/value match on cited floor without contradiction
 * - 'paraphrase': semantically grounded paraphrase on cited floor or cross-floor authorized batch
 * - 'unverified': cannot be semantically grounded in authorized batch sources (retains uncertainty)
 * - 'contradicted': cited floor out of batch, fabricated actor, repair/loan/inspect mistaken for ownership,
 *   post-breakup flashback / one-sided attitude masquerading as current relationship, or unverified rumor
 */

const VERIFY_STOP_BIGRAMS = new Set([
    '第0', '第1', '第2', '第3', '第4', '第5', '第6', '第7', '第8', '第9',
    '已经', '目前', '现在', '当时', '这里', '那里', '这个', '那个', '自己', '对方',
    '因为', '所以', '但是', '不过', '虽然', '如果', '然后', '接着', '随后', '并且',
    '没有', '不是', '不会', '不能', '可以', '应该', '需要', '知道', '发现', '认为',
    '觉得', '表示', '说道', '询问', '回答', '告诉', '地方', '时候', '事情', '问题',
]);

const SEMANTIC_SYNONYM_GROUPS = [
    ['交给', '交予', '交到', '递给', '递过', '托付', '交付', '收下', '保管', '贴身保管'],
    ['暂借', '借给', '借出', '借用', '借走'],
    ['归还', '还给', '交还', '退还', '还回', '取回'],
    ['送修', '修理', '修好', '维修'],
    ['查出', '查明', '发现', '对应', '翻开', '调查', '核查', '查验'],
    ['取消', '作废', '撤销', '放弃', '失效', '泡汤', '搁置'],
    ['分手', '断交', '绝交', '分开', '前任'],
    ['相恋', '恋人', '情侣', '恋爱', '交往'],
    ['暗恋', '单恋', '爱慕', '倾心', '单方面'],
    ['传闻', '谣传', '流言', '传言', '听说', '据说', '无人查证', '未经证实'],
    ['离开', '出发', '启程', '动身', '远行'],
    ['告知', '告诉', '透露', '坦白', '说明', '交代', '说漏嘴'],
];

const TEMP_REPAIR_OR_LOAN_RE = /(?:送去[^，,。！？!?]{0,14}(?:修理|维修|保养|修复)|送修|拿去修|暂借给?|借给|借出|借走)/;
const INSPECT_ONLY_RE = /(?:查出|查明|调查|查验|核查|翻开[^，,。！？!?]{0,10}档案|研究|鉴定时?|并未碰过|未碰过|只查|仅查)/;
const FLASHBACK_RELATION_RE = /(?:回忆起?|回想起?|想起|往事|当年|昔日|曾经|从前|三年前|多年前|几年前)/;
const PRESENT_RECONCILE_RE = /(?:如今复合|重新复合|复合了|重新在一起|和好如初|重归于好|再次相恋|(?:今天|今日|如今|现在|此刻|正式|终于)[^，,。！？!?]{0,14}(?:答应[^，,。！？!?]{0,12}在一起|确立(?:了)?(?:恋人|情侣|恋爱)关系|成为(?:了)?(?:恋人|情侣|伴侣)|在一起了|表白成功|相恋了)|确立(?:了)?(?:恋人|情侣|恋爱)关系)/;
const ONE_SIDED_ATTITUDE_RE = /(?:暗恋|单恋|单方面|一厢情愿|仍是普通|只是普通|并未在一起|并非恋人)/;
const NEGATED_RELATION_RE = /(?:绝非|并非|不是|不再是|算不上|谈不上|否认(?:是|两人是)?|强调[^，,。！？!?]{0,10}(?:绝非|并非|不是)|拒绝了?[^，,。！？!?]{0,12})[^，,。！？!?]{0,12}(?:恋人|情侣|爱人|伴侣|夫妻|男女朋友|相恋|交往|在一起)/;
const ROMANTIC_CURRENT_RE = /^(?:恋人|情侣|爱人|伴侣|男女朋友|热恋|相恋|正在交往)$/;
const UNVERIFIED_RUMOR_ONLY_RE = /(?:传闻|谣传|谣言|传言|流言|坊间传|街坊传|茶客.*(?:传|议论)|无人查证|未经证实|尚未证实)/;
const RUMOR_CONFIRMED_RE = /(?:证实|查实|确凿|铁证|亲眼看见|亲眼目睹|水落石出)/;
const RECEIVER_ASSERTION_RE = /(?:收下|拿到|获得|持有|接过|带走|拿走|接手|接管)/;
const DIRECTED_HANDOVER_RE = /([\u4e00-\u9fa5A-Za-z]{2,10}?)(?:把|将)[^，,。！？!?；;\n]{1,18}?(?:正式|亲手|郑重|当面|悄悄|直接)?(?:交给|交予|交到|递给|送给|赠予|赠给|托付给?|转交给?|转让给?|归还给?|还给)([\u4e00-\u9fa5A-Za-z]{2,10})/;
const DIRECTED_REPAIR_LOAN_RE = /([\u4e00-\u9fa5A-Za-z]{2,10}?)(?:把|将)[^，,。！？!?；;\n]{1,18}?(?:送去|拿去|交给|暂借给?|借给)([^，,。！？!?；;\n]{2,16}?)(?:修理|维修|保养|修复|看看|暂用|借用|用几天)/;

function selectRelevantSourceSegments(sourceText, claimCombined) {
    const sents = (String(sourceText || '').match(/[^。！？!?；;\n]+[。！？!?；;\n]?/g) || [])
        .map(s => s.trim())
        .filter(Boolean);
    if (sents.length <= 1) return String(sourceText || '').trim();
    const claimNorm = normVerifyText(claimCombined);
    const claimBi = verifyBigrams(claimNorm);
    if (!claimBi.size) return String(sourceText || '').trim();
    const scored = sents.map(sent => {
        const sNorm = normVerifyText(sent);
        const sBi = verifyBigrams(sNorm);
        let hits = 0;
        for (const bg of claimBi) if (sBi.has(bg)) hits++;
        return { sent, hits };
    });
    const maxHits = Math.max(...scored.map(x => x.hits));
    if (maxHits <= 0) return '';
    const minKeep = Math.max(1, Math.floor(maxHits * 0.5));
    return scored.filter(x => x.hits >= minKeep).map(x => x.sent).join('\n');
}

export const EVIDENCE_VERIFICATION_LEVELS = Object.freeze(['verbatim', 'paraphrase', 'unverified', 'contradicted']);

function normVerifyText(raw = '') {
    return String(raw || '')
        .normalize('NFKC')
        .toLowerCase()
        .replace(/第\s*\d+\s*楼/g, '')
        .replace(/【[^】]{0,16}】/g, '')
        .replace(/[^\p{L}\p{N}]+/gu, '')
        .trim();
}

function verifyBigrams(norm) {
    const out = new Set();
    if (!norm) return out;
    if (norm.length <= 2) {
        if (!VERIFY_STOP_BIGRAMS.has(norm)) out.add(norm);
        return out;
    }
    for (let i = 0; i < norm.length - 1; i++) {
        const bg = norm.slice(i, i + 2);
        if (!VERIFY_STOP_BIGRAMS.has(bg)) out.add(bg);
    }
    return out;
}

function hasSynonymOverlap(claimText, sourceText) {
    const c = String(claimText || '');
    const s = String(sourceText || '');
    for (const group of SEMANTIC_SYNONYM_GROUPS) {
        if (!group.some(w => c.includes(w))) continue;
        if (group.some(w => s.includes(w))) return true;
    }
    return false;
}

/**
 * Semantically verifies a model-produced field claim + evidence quote against authorized batch
 * floor texts (live prose + summaries).
 * Returns `{ status: 'verbatim' | 'paraphrase' | 'unverified' | 'contradicted', reason, verifiedFloor }`.
 */
export function verifyFieldEvidenceContent({
    card = null,
    kind = '',
    field = '',
    value = '',
    evidenceEntry = null,
    rawEvidence = null,
    authorizedFloorTexts = null,
    authorizedBatchText = '',
    strictBatchFloors = false,
    maxAuthorizedFloor = null,
    allCards = [],
} = {}) {
    const valStr = String(value || '').trim();
    const quoteStr = String(evidenceEntry?.quote || (typeof rawEvidence === 'string' ? rawEvidence : '') || '').trim();
    const citedFloor = Number.isInteger(evidenceEntry?.floor) ? evidenceEntry.floor : null;
    const floorMap = authorizedFloorTexts instanceof Map ? authorizedFloorTexts : new Map();
    const hasAuthorizedScope = floorMap.size > 0 || Boolean(String(authorizedBatchText || '').trim());
    if (!hasAuthorizedScope) {
        return { status: 'unverified', reason: 'no_authorized_material', verifiedFloor: null };
    }

    const explicitFloorMentioned = Boolean(
        (rawEvidence && typeof rawEvidence === 'object' && Number.isInteger(Number(rawEvidence.floor)) && rawEvidence.floor !== '' && rawEvidence.floor != null)
        || /第\s*\d+\s*楼/.test(quoteStr),
    );
    if (explicitFloorMentioned && citedFloor != null) {
        if (Number.isInteger(maxAuthorizedFloor) && citedFloor > maxAuthorizedFloor && !floorMap.has(citedFloor)) {
            return { status: 'contradicted', reason: `cited_floor_${citedFloor}_out_of_batch`, verifiedFloor: null };
        }
        if (strictBatchFloors && floorMap.size > 0 && !floorMap.has(citedFloor)) {
            return { status: 'contradicted', reason: `cited_floor_${citedFloor}_out_of_batch`, verifiedFloor: null };
        }
        if (!strictBatchFloors && !floorMap.has(citedFloor)) {
            return { status: 'unverified', reason: 'no_live_floor_text', verifiedFloor: null };
        }
    }

    const citedText = citedFloor != null ? String(floorMap.get(citedFloor) || '').trim() : '';
    const batchText = String(authorizedBatchText || [...floorMap.values()].join('\n')).trim();
    const checkTarget = citedText || batchText;
    if (!checkTarget) {
        return { status: 'unverified', reason: 'empty_source_text', verifiedFloor: null };
    }

    const knownPersonNames = [...new Set(
        (Array.isArray(allCards) ? allCards : [])
            .filter(c => c?.kind === 'person' && c.name)
            .flatMap(c => [c.name, ...(Array.isArray(c.aliases) ? c.aliases : [])])
            .map(s => String(s || '').trim())
            .filter(s => s.length >= 2),
    )];

    const effectiveKind = kind || card?.kind || '';
    const claimCombined = `${quoteStr} ${valStr}`.trim();
    const matchedSegments = selectRelevantSourceSegments(checkTarget, claimCombined);
    const relevantSegment = matchedSegments || (citedText ? citedText : '');

    // 1. Fabricated actor on cited floor (e.g. "第2楼 周伯收下钥匙" when 周伯 never appears on floor 2)
    if (citedText && quoteStr) {
        const cleanQuoteBody = quoteStr.replace(/^第\s*\d+\s*楼\s*[：:，,\s]*/, '').trim();
        const quotedKnownPeople = knownPersonNames.filter(n => cleanQuoteBody.includes(n));
        const subjMatch = /^([\u4e00-\u9fa5A-Za-z]{2,6}?)(?:收下|拿到|接过|持有|拿走|带走|买下|得到|说出|发现|查出|离开|前往|同意|取消|告诉|告知)/.exec(cleanQuoteBody);
        const quoteActors = [...new Set([
            ...quotedKnownPeople,
            ...(subjMatch && subjMatch[1] && !/^(?:自己|本人|对方|有人|众人|大家|他们|她们|我们)$/.test(subjMatch[1]) ? [subjMatch[1]] : []),
        ])];
        const missingActorsOnCited = quoteActors.filter(actor => !citedText.includes(actor));
        if (missingActorsOnCited.length > 0) {
            return {
                status: 'contradicted',
                reason: `actor_${missingActorsOnCited[0]}_absent_on_floor_${citedFloor}`,
                verifiedFloor: null,
            };
        }
    }

    // 2. Item 持有者 semantic guards (temporary repair/loan on BOTH new & existing cards,
    //    reversed giver/recipient direction, investigation-only, absent recipient)
    if (effectiveKind === 'item' && field === '持有者' && valStr) {
        const valNorm = valStr.replace(/（[^）]*）|\([^)]*\)/g, '').trim();
        const currentOwner = String(card?.fields?.['持有者'] || '').trim();
        const currentOwnerBase = currentOwner.replace(/（[^）]*）|\([^)]*\)/g, '').trim();
        if (TEMP_REPAIR_OR_LOAN_RE.test(relevantSegment) && !/(?:归还|还给|交还|取回|送给|赠予|卖给|转手转让)/.test(relevantSegment)) {
            if (currentOwnerBase && !valStr.includes(currentOwnerBase) && valNorm !== currentOwnerBase) {
                return { status: 'contradicted', reason: 'temporary_repair_or_loan_not_ownership_transfer', verifiedFloor: null };
            }
            // P1-4: Brand-new item cards sent for repair/loan MUST NOT assign the repair shop / borrower as pure owner!
            const rlMatch = DIRECTED_REPAIR_LOAN_RE.exec(relevantSegment);
            if (rlMatch) {
                const origOwner = String(rlMatch[1] || '').trim();
                const tempCustodian = String(rlMatch[2] || '').trim();
                const valMatchesCustodian = valNorm.length >= 2 && (tempCustodian.includes(valNorm) || valNorm.includes(tempCustodian));
                const valKeepsOrigOwner = origOwner.length >= 2 && valStr.includes(origOwner);
                if (valMatchesCustodian && !valKeepsOrigOwner) {
                    return { status: 'contradicted', reason: 'temporary_repair_or_loan_not_ownership_transfer', verifiedFloor: null };
                }
            }
        }
        // P1-3(a): Reversed giver vs recipient ("苏明月把青玉罗盘正式交给陆知行" -> cannot claim 持有者=苏明月!)
        const hoMatch = DIRECTED_HANDOVER_RE.exec(relevantSegment);
        if (hoMatch && valNorm.length >= 2) {
            const giver = String(hoMatch[1] || '').trim();
            const recipient = String(hoMatch[2] || '').trim();
            const isGiver = giver.includes(valNorm) || valNorm === giver;
            const isRecipient = recipient.includes(valNorm) || valNorm === recipient;
            const reclaimedByGiver = /(?:收回|拿回|取回|退还|还回|拒绝收下|未收下)/.test(relevantSegment);
            if (isGiver && !isRecipient && !reclaimedByGiver) {
                return { status: 'contradicted', reason: `holder_${valNorm}_is_giver_not_recipient`, verifiedFloor: null };
            }
        }
        if (citedText && valNorm.length >= 2 && !citedText.includes(valNorm)) {
            return { status: 'contradicted', reason: `holder_${valNorm}_absent_on_cited_floor`, verifiedFloor: null };
        }
        if (valNorm.length >= 2 && relevantSegment.includes(valNorm) && INSPECT_ONLY_RE.test(relevantSegment) && !RECEIVER_ASSERTION_RE.test(relevantSegment)
            && !new RegExp(`(?:交给|交予|递给|送给|托付|还给|归还)[^，,。！？!?]{0,6}${valNorm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(relevantSegment)) {
            return { status: 'contradicted', reason: `holder_${valNorm}_only_inspected_item`, verifiedFloor: null };
        }
    }

    // 3. Relationship 当前关系 semantic guards (negated relation, post-breakup flashback, one-sided feeling)
    if (effectiveKind === 'relationship' && field === '当前关系' && valStr) {
        // P1-3(b): Explicit negation in source ("强调两人绝非恋人" / "拒绝了...") cannot write affirmative "恋人"!
        if (ROMANTIC_CURRENT_RE.test(valStr) && NEGATED_RELATION_RE.test(relevantSegment) && !PRESENT_RECONCILE_RE.test(relevantSegment)) {
            return { status: 'contradicted', reason: 'negated_relationship_in_source', verifiedFloor: null };
        }
        if (FLASHBACK_RELATION_RE.test(relevantSegment) && !PRESENT_RECONCILE_RE.test(relevantSegment)) {
            const curRel = String(card?.fields?.['当前关系'] || '');
            if (/(?:分手|前任|决裂|冷战|陌生|敌对)/.test(curRel) || ROMANTIC_CURRENT_RE.test(valStr)) {
                return { status: 'contradicted', reason: 'flashback_romance_cannot_overwrite_current_relationship', verifiedFloor: null };
            }
        }
        if (ONE_SIDED_ATTITUDE_RE.test(relevantSegment) && ROMANTIC_CURRENT_RE.test(valStr) && !PRESENT_RECONCILE_RE.test(relevantSegment)) {
            return { status: 'contradicted', reason: 'one_sided_feeling_belongs_in_attitude', verifiedFloor: null };
        }
    }

    // 4. Clause-scoped unverified rumor guard (P1-5: only blocks when the relevant claim sentence itself is a rumor!)
    if (field !== '备注' && field !== '认知' && !/【(?:传闻|猜测|声称|推测)/.test(valStr)) {
        if (UNVERIFIED_RUMOR_ONLY_RE.test(relevantSegment) && !RUMOR_CONFIRMED_RE.test(relevantSegment)) {
            return { status: 'contradicted', reason: 'unverified_rumor_not_factual_state', verifiedFloor: null };
        }
    }

    // 5. Verbatim vs Paraphrase vs Unverified grounding
    const normSource = normVerifyText(checkTarget);
    const normBatch = normVerifyText(batchText);
    const normQuote = normVerifyText(quoteStr);
    const normVal = normVerifyText(valStr);

    if (normQuote.length >= 4) {
        if (normSource.includes(normQuote)) {
            return { status: 'verbatim', reason: 'quote_exact_match', verifiedFloor: citedFloor };
        }
        const qBi = verifyBigrams(normQuote);
        const sBi = verifyBigrams(normSource);
        let qHits = 0;
        for (const bg of qBi) if (sBi.has(bg)) qHits++;
        const qRatio = qBi.size ? qHits / qBi.size : 0;
        if (qBi.size >= 2 && qRatio >= 0.78) {
            return { status: 'verbatim', reason: 'quote_high_overlap', verifiedFloor: citedFloor };
        }
        const valBi = verifyBigrams(normVal);
        const combinedBi = new Set([...qBi, ...valBi]);
        const bBi = verifyBigrams(normBatch);
        let sHits = 0;
        let bHits = 0;
        for (const bg of combinedBi) {
            if (sBi.has(bg)) sHits++;
            if (bBi.has(bg)) bHits++;
        }
        const sRatio = combinedBi.size ? sHits / combinedBi.size : 0;
        const bRatio = combinedBi.size ? bHits / combinedBi.size : 0;
        const synCited = hasSynonymOverlap(claimCombined, checkTarget);
        const synBatch = hasSynonymOverlap(claimCombined, batchText);
        if ((sHits >= 2 && (sRatio >= 0.32 || synCited)) || (sHits >= 1 && synCited && normVal.length <= 12)) {
            return { status: 'paraphrase', reason: 'cited_floor_semantic_paraphrase', verifiedFloor: citedFloor };
        }
        if (!explicitFloorMentioned && bHits >= 3 && (bRatio >= 0.35 || synBatch)) {
            return { status: 'paraphrase', reason: 'cross_floor_batch_paraphrase', verifiedFloor: null };
        }
        if (sHits >= 2 && bHits >= 3 && bRatio >= 0.38) {
            return { status: 'paraphrase', reason: 'cross_floor_grounded_paraphrase', verifiedFloor: citedFloor };
        }
        return { status: 'unverified', reason: 'quote_not_grounded_in_source', verifiedFloor: null };
    }

    if (normVal.length >= 2) {
        if (normSource.includes(normVal) || normBatch.includes(normVal)) {
            return { status: 'verbatim', reason: 'value_exact_match', verifiedFloor: normSource.includes(normVal) ? citedFloor : null };
        }
        const vBi = verifyBigrams(normVal);
        const bBi = verifyBigrams(normBatch);
        let hits = 0;
        for (const bg of vBi) if (bBi.has(bg)) hits++;
        const ratio = vBi.size ? hits / vBi.size : 0;
        if ((hits >= 2 && (ratio >= 0.35 || hasSynonymOverlap(valStr, batchText))) || (hits >= 1 && hasSynonymOverlap(valStr, batchText) && normVal.length <= 10)) {
            return { status: 'paraphrase', reason: 'value_semantic_paraphrase', verifiedFloor: citedFloor };
        }
        return { status: 'unverified', reason: 'value_not_grounded_in_batch', verifiedFloor: null };
    }

    return { status: 'unverified', reason: 'empty_claim', verifiedFloor: null };
}

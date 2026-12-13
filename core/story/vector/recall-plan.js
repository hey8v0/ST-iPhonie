import { getMatchedPhrases } from './matched-phrases.js';
import { normalizeLexicalText, tokenizeBm25Text } from './bm25-index.js';
import { coversSummaryFloors, summaryFloorCoverage } from '../summary/source-metadata.js';

const score = item => Number(item.hybridScore ?? item.rerankScore ?? item.score ?? 0);
const compare = (a, b) => Number(!!b.guaranteed) - Number(!!a.guaranteed) || score(b) - score(a)
    || Number(b.embeddingScore ?? b.similarity ?? 0) - Number(a.embeddingScore ?? a.similarity ?? 0)
    || Number(b.messageId || 0) - Number(a.messageId || 0) || String(a.id).localeCompare(String(b.id));
const compareByRelevance = (a, b) => score(b) - score(a)
    || Number(b.embeddingScore ?? b.similarity ?? 0) - Number(a.embeddingScore ?? a.similarity ?? 0)
    || Number(!!b.guaranteed) - Number(!!a.guaranteed)
    || Number(b.messageId || 0) - Number(a.messageId || 0) || String(a.id).localeCompare(String(b.id));
function isWeakOnlyGroup(group, requireEvidence = false) {
    const fromHints = !!(group?.guaranteed || group?.factsHint || group?.causalHit || Number(group?.graphScore || 0) > 0);
    const textSupported = !!(group?.lexicalEvidence || group?.vectorEvidence);
    return (fromHints || requireEvidence) && !group?.graphRelation && !textSupported;
}
function groupEvidenceRank(group, threshold = 0.45, requireEvidence = false) {
    if (isWeakOnlyGroup(group, requireEvidence)) return 2;
    if (group?.graphRelation || group?.lexicalEvidence || group?.vectorEvidence || score(group) >= threshold) return 0;
    return 1;
}
const sourceKey = item => item.isFactMilestone
    ? `milestone:${item.id}`
    : (item.isSavedSummary || item.memoryHash ? `memory:${item.memoryHash || item.id}` : `floor:${item.messageId}`);
const normalText = text => String(text || '').normalize('NFKC').replace(/\s+/g, ' ').trim();

// A matched name, alias, or trigger (including its CJK bigrams) is still the same clue.
const weakQueryPhrases = '那天 那晚 那夜 那次 当时 当初 上次 以前 曾经 为什么 是什么 怎么 突然 记得吗 还记得 时候'.split(' ');
export function recallTextEvidence(query, hints = []) {
    let topic = normalizeLexicalText(query);
    const weak = [...new Set([...weakQueryPhrases, ...hints.map(normalizeLexicalText)])]
        .filter(phrase => phrase.length >= 2 && topic.includes(phrase))
        .sort((a, b) => b.length - a.length);
    for (const phrase of weak) topic = topic.replaceAll(phrase, ' ');
    const terms = new Set(tokenizeBm25Text(topic));
    return {
        hasTopic: terms.size > 0,
        matches: record => record.matchedTerms?.some(term => terms.has(term)) || false,
    };
}

// The closest sources for a named card enter the candidate list even with low similarity. Keep that boost bounded.
export function markNamedRecords(records, named, { perCard = 2, total = 3 } = {}) {
    let left = Math.max(0, total);
    const taken = new Set();
    for (const { name, floors } of named || []) {
        const wanted = new Set(floors);
        const onCard = records.filter(record => [record.messageId, ...(record.sourceMessageIds || [])].some(floor => wanted.has(Number(floor))))
            .sort((a, b) => Number(b.embeddingScore || 0) - Number(a.embeddingScore || 0));
        let picked = 0;
        for (const record of onCard) {
            if (left <= 0 || picked >= perCard) break;
            const key = sourceKey(record);
            if (taken.has(key)) continue;
            taken.add(key);
            record.guaranteed = name;
            picked++;
            left--;
        }
    }
    return records;
}

// One group per floor (or per saved summary): the floor's inline summary and its cleaned body travel together.
export function groupRecallCandidates(candidates, records, bodies, limit, config = {}, queries = [], options = {}) {
    const savedFloorSummaries = options?.savedFloorSummaries instanceof Map ? options.savedFloorSummaries : null;
    const related = new Map();
    for (const record of records) {
        const key = sourceKey(record);
        if (!related.has(key)) related.set(key, []);
        related.get(key).push(record);
    }
    const groups = new Map();
    for (const item of candidates) {
        const key = sourceKey(item);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(item);
    }
    const threshold = Math.max(0, Number(config?.rerankThreshold ?? 0.45));
    return [...groups.entries()].map(([key, matches]) => {
        const best = matches.slice().sort(compare)[0];
        const siblings = related.get(sourceKey(best)) || [];
        const independent = !!(best.isSavedSummary || best.memoryHash || best.isFactMilestone);
        const summary = matches.filter(r => r.kind === 'summary').sort(compare)[0]
            || siblings.find(r => r.kind === 'summary');
        const floorNo = Number(best.messageId);
        const savedFloorSummary = !independent && savedFloorSummaries && Number.isInteger(floorNo)
            ? savedFloorSummaries.get(floorNo)
            : null;
        const inlineSummaryText = String(summary?.text || best.summary || '').trim();
        const resolvedSummaryText = inlineSummaryText || String(savedFloorSummary?.text || '').trim();
        const bodyText = !independent && siblings.some(r => r.kind !== 'summary') ? String(bodies.get(floorNo) || '').trim() : '';
        const label = best.role === 'user' ? '用户' : best.isHidden ? '隐藏楼层' : '助手';
        const defaultFloorSummaryTitle = `${best.role === 'user' ? '用户摘要' : best.isHidden ? '隐藏摘要' : '助手摘要'} #${best.messageId}`;
        // A shared score for the floor must not promote unrelated prose over the
        // summary which actually contained the search clue.
        const bodyPhrases = bodyText ? getMatchedPhrases({ text: bodyText }, queries, []) : [];
        const direct = normalizeLexicalText(options.directQuery || '');
        const literalSummary = direct.length >= 2 && normalizeLexicalText(resolvedSummaryText).includes(direct)
            && !normalizeLexicalText(bodyText).includes(direct);
        const summaryOnlyMatch = !!(bodyText && resolvedSummaryText && (literalSummary ||
            (best.kind === 'summary' && !bodyPhrases.length && getMatchedPhrases({ text: resolvedSummaryText }, queries, []).length)));
        return { ...best, sourceGroup: key, rerankScore: score(best), score: score(best), matchedText: best.text,
            matchedChunks: matches.length,
            graphRelation: matches.some(record => record.graphRelation === true),
            lexicalEvidence: matches.some(record => record.lexicalEvidence === true),
            vectorEvidence: matches.some(record => record.vectorEvidence === true),
            bodyText, bodyTitle: `${label} #${best.messageId}`,
            bodyPhrases, summaryOnlyMatch,
            summaryText: resolvedSummaryText,
            summaryTitle: independent
                ? best.title
                : (inlineSummaryText ? defaultFloorSummaryTitle : (savedFloorSummary?.title || defaultFloorSummaryTitle)),
        };
    }).sort((a, b) => {
        const ra = groupEvidenceRank(a, threshold, false);
        const rb = groupEvidenceRank(b, threshold, false);
        if (ra !== rb) return ra - rb;
        return ra === 0 ? compareByRelevance(a, b) : compare(a, b);
    }).slice(0, limit);
}

// Companion summary is for inspection only. Only hit.text participates in injection.
export function recallDisplayDetails(hit) {
    if (hit.recallTier !== 'full') return {};
    const summary = String(hit.companionSummary || hit.summaryText || '').trim();
    return summary && summary !== hit.text ? { companionSummary: summary.slice(0, 1800) } : {};
}

const heading = '## 向量召回记忆\n';
export function recallHitHeader(hit) {
    const tier = hit.recallTier === 'full' ? '全文' : hit.recallTier === 'event' ? '整段' : '摘要';
    return `- 来源：${hit.title}（${tier}，重排 ${hit.rerankScore ?? hit.score ?? 0}，相似度 ${hit.similarity ?? 0}）\n`;
}
export function renderRecallPlan(hits) {
    return hits.length ? heading + hits.map(hit => recallHitHeader(hit) + hit.text).join('\n\n') : '';
}

export function recallLimits(config = {}) {
    const count = (value, fallback) => Math.max(0, Math.floor(Number(value ?? fallback)) || 0);
    const hasExplicitTopK = Number.isFinite(Number(config.topK)) && Number(config.topK) > 0;
    const topK = hasExplicitTopK ? Math.max(1, Math.min(20, Math.floor(Number(config.topK)))) : 0;
    const hasExplicitSummary = config.maxSummaryRecall !== undefined && config.maxSummaryRecall !== null;
    const hasExplicitFull = config.fullRecallCount !== undefined && config.fullRecallCount !== null;
    const explicitMode = hasExplicitSummary || hasExplicitFull;
    const maxSummary = hasExplicitSummary
        ? count(config.maxSummaryRecall, 4)
        : (topK || 4);
    const maxFull = hasExplicitFull
        ? count(config.fullRecallCount, 2)
        : (topK ? (topK >= 10 ? 3 : Math.min(2, topK)) : 2);
    const maxTotal = (!explicitMode && hasExplicitTopK) ? topK : Infinity;
    // Floor summaries are multi-hundred-char blocks: cap stricter than total Top-K, yet higher than full prose.
    // Historical milestones are ultra-short (~30-60 chars): allow a wider quota without crowding out floor summaries.
    const maxFloorSummary = explicitMode
        ? maxSummary
        : (topK ? (topK >= 14 ? 6 : topK >= 10 ? 5 : topK >= 6 ? 4 : Math.min(3, topK)) : maxSummary);
    const maxMilestone = explicitMode
        ? maxSummary
        : (topK ? (topK >= 12 ? 8 : topK >= 8 ? 5 : topK) : maxSummary);
    const rawMax = config.maxInjectChars ?? config.recallSafetyChars;
    const unlimited = rawMax === 0 || rawMax === '0';
    const maxCharsRaw = Number(rawMax ?? 26000);
    return {
        topK: topK || (maxSummary + maxFull),
        explicitMode,
        maxTotal,
        maxSummary,
        maxFloorSummary,
        maxMilestone,
        maxFull,
        threshold: Math.max(0, Number(config.rerankThreshold ?? .45)),
        cap: unlimited ? Infinity : Math.max(200, Number.isFinite(maxCharsRaw) && maxCharsRaw > 0 ? maxCharsRaw : 26000),
        maxEvents: count(config.eventRecallCount, 2),
    };
}

// Search chapters with explicit membership first, then legacy ranges. Prefer the narrowest match within each group.
function chaptersBySpecificity(events) {
    return events.map(event => ({ event, coverage: summaryFloorCoverage(event) }))
        .filter(chapter => chapter.coverage)
        .sort(({ coverage: a }, { coverage: b }) => Number(!!b.floors) - Number(!!a.floors)
            || (a.end - a.start) - (b.end - b.start));
}

// Summaries and full texts have their own counts. Nothing is cut: an item that would push the injection over the
// safety cap is left out whole (a full text first falls back to the floor's summary). A saved chapter (阶段或多次总结) is
// long, so it comes only when it matches well, with a count of its own. `events`: the saved chapters not injected every
// round; a floor that matches well, or that the line names, brings its chapter once.
export function selectRecallPlan(groups, config = {}, { isCurrent = () => true, events = [], causalLinks = [], causalPool = null, requireEvidence = false } = {}) {
    const { explicitMode, maxTotal, maxSummary, maxFloorSummary, maxMilestone, maxFull, threshold, cap, maxEvents } = recallLimits(config);
    const hits = [], seen = new Set();
    const expansionSeeds = new Set();
    const summaryFloor = Math.min(threshold * 0.58, 0.26);
    const maxWeak = Math.min(2, maxSummary);
    let summaries = 0, floorSummaries = 0, milestones = 0, fulls = 0, totalCore = 0, weakPicked = 0, chapters = 0, causalExpanded = 0;
    let topFloorScore = 0, topMilestoneScore = 0, used = heading.length;

    const entries = (groups || []).map(group => {
        const weakOnly = isWeakOnlyGroup(group, requireEvidence);
        return {
            group,
            weakOnly,
            rank: groupEvidenceRank(group, threshold, requireEvidence),
            decision: { ...group, recallTier: 'dropped', decisionReason: '' },
        };
    });
    const decisions = entries.map(entry => entry.decision);

    // Phase 1: strong evidence & grounded candidates claim slots first (by evidence rank then relevance, never input order)
    // and seed causal/chapter expansion.
    // Phase 3: name/trigger-only weak hints fill only the remaining summary slots and safety cap.
    const primaryEntries = entries
        .filter(entry => !entry.weakOnly)
        .sort((a, b) => a.rank - b.rank || compareByRelevance(a.group, b.group));
    const weakEntries = entries
        .filter(entry => entry.weakOnly)
        .sort((a, b) => compare(a.group, b.group));

    const evaluateEntry = (entry, { floorSummaryCap = maxFloorSummary, milestoneCap = maxMilestone } = {}) => {
        const { group, weakOnly, decision } = entry;
        if (decision.recallTier !== 'dropped') return;
        const drop = reason => { decision.decisionReason = reason; };
        if (!isCurrent(group)) { drop('来源已变化'); return; }
        const fromHints = !!(group.guaranteed || group.factsHint || group.causalHit || group.graphScore > 0);
        const textSupported = group.lexicalEvidence || group.vectorEvidence;
        const closeEnough = !!group.bodyText && !weakOnly
            && (group.rerankScore >= threshold || group.graphRelation
                || (fromHints && textSupported && !group.summaryText));
        const isChapter = !!group.isSavedSummary && ['stage', 'epic'].includes(group.summaryType);
        const strongChapter = isChapter && !weakOnly && (group.rerankScore >= threshold || !!group.guaranteed);
        const isMilestone = !!group.isFactMilestone;
        if (!isChapter && totalCore >= maxTotal) {
            drop(`已达最多召回条数上限 ${maxTotal} 条`);
            return;
        }
        if (weakOnly && (weakPicked >= maxWeak || hits.length >= 4)) {
            drop(hits.length >= 4 ? '已有足够明确命中，弱线索未再补充' : `弱线索摘要已满 ${maxWeak} 条`);
            return;
        }
        const bucketCount = isMilestone ? milestones : floorSummaries;
        const bucketCap = isMilestone ? milestoneCap : floorSummaryCap;
        let summaryCutoffReason = '';
        let summaryEligible = !!group.summaryText && summaries < maxSummary && bucketCount < bucketCap;
        if (!isChapter && !weakOnly && summaryEligible && !group.guaranteed && !group.graphRelation) {
            const gScore = Number(group.rerankScore ?? group.score ?? 0);
            // Floor summaries and short milestones use independent drop-off baselines so ultra-short high-scoring
            // milestones never crowd out or drop-off-kill normal floor summaries (and vice versa).
            const categoryPicked = isMilestone ? milestones : (fulls + floorSummaries);
            const categoryTopScore = isMilestone ? topMilestoneScore : topFloorScore;
            if (gScore < summaryFloor && !(categoryPicked < 2 && textSupported && gScore >= summaryFloor * 0.65)) {
                summaryEligible = false;
                summaryCutoffReason = '相关度偏低，未带入';
            } else if (categoryPicked >= 2 && categoryTopScore > 0 && gScore < threshold) {
                const dropOffFloor = Math.min(threshold, categoryTopScore * 0.58);
                if (gScore < dropOffFloor) {
                    summaryEligible = false;
                    summaryCutoffReason = '与高分命中差距较大，已截停';
                }
            }
        }
        const options = [];
        if (isChapter) { if (strongChapter && chapters < maxEvents) options.push('event'); }
        else {
            if (!group.summaryOnlyMatch && closeEnough && fulls < maxFull) options.push('full');
            if (summaryEligible) options.push('summary');
        }
        if (!options.length) {
            drop(isChapter ? (strongChapter ? `整段已满 ${maxEvents} 段` : '这段总结不够像')
                : !group.summaryText && !group.bodyText ? '没有可用内容'
                : !group.summaryText && seen.has(`text:${normalText(group.bodyText)}`) ? '相同内容已经带上'
                : summaryCutoffReason ? summaryCutoffReason
                : group.summaryText ? (isMilestone ? `历史里程碑已满 ${bucketCap} 条` : `摘要已满 ${Math.min(maxSummary, bucketCap)} 条`)
                : weakOnly ? '仅有名称、出场或触发等线索，正文未带入'
                : closeEnough ? `正文已满 ${maxFull} 条，这一楼没有摘要`
                : '这一楼没有摘要，正文又不够像');
            return;
        }
        let chosen = null, reason = '';
        for (const tier of options) {
            const text = tier === 'full' ? group.bodyText : group.summaryText;
            const norm = normalText(text);
            const identity = `${group.memoryHash ? group.sourceGroup : 'text'}:${norm}`;
            const textIdentity = `text:${norm}`;
            if (seen.has(identity) || seen.has(textIdentity)) { reason = '相同内容已经带上'; continue; }
            const hasDistinctSummary = !!group.summaryText && normalText(group.summaryText) !== norm;
            const summaryFallbackAllowed = tier === 'full' && maxSummary > 0 && hasDistinctSummary;
            const hit = { ...group, text, kind: tier === 'full' ? 'message' : 'summary', recallTier: tier,
                title: tier === 'full' ? group.bodyTitle : group.summaryTitle, truncated: false,
                ...(tier === 'full' ? {
                    summaryText: summaryFallbackAllowed ? group.summaryText : '',
                    summaryTitle: summaryFallbackAllowed ? (group.summaryTitle || group.title || `摘要 #${group.messageId}`) : '',
                    summaryFallbackAllowed,
                    maxSummaryRecall: maxSummary,
                } : {
                    maxSummaryRecall: maxSummary,
                }),
                ...(weakOnly ? { weakHintOnly: true } : {}),
                score: Number(group.rerankScore.toFixed(4)), rerankScore: Number(group.rerankScore.toFixed(4)),
                similarity: Number(Number(group.embeddingScore ?? group.similarity ?? 0).toFixed(4)),
            };
            const cost = (hits.length ? 2 : 0) + recallHitHeader(hit).length + text.length;
            if (used + cost > cap) { reason = `放不下：超过保险上限 ${cap} 字`; continue; }
            chosen = { hit, cost, identity, textIdentity };
            break;
        }
        if (!chosen) { drop(reason); return; }
        const { hit } = chosen;
        hit.decisionReason = hit.recallTier === 'event' ? '这段总结本身够像'
            : hit.recallTier === 'full' ? (group.graphRelation ? '明确关系路径支持，带正文' : '文本匹配支持，带正文')
            : !group.bodyText ? (group.isFactMilestone ? '历史里程碑按需召回' : (group.isSavedSummary || group.memoryHash ? '已存的总结' : '带摘要'))
            : group.summaryOnlyMatch ? '线索只在摘要中，带摘要'
            : weakOnly ? '仅有名称、出场或触发等线索，带已有摘要'
            : !closeEnough ? '没到带正文的程度，带摘要'
            : fulls >= maxFull ? `正文已满 ${maxFull} 条，带摘要`
            : '正文放不下或重复，带摘要';
        if (group.guaranteed) hit.decisionReason = `点名或触发「${group.guaranteed}」，列入候选；${hit.decisionReason}`;
        else if (Number(group.graphScore || 0) >= 0.25 && Number(group.embeddingScore ?? group.similarity ?? 0) < 0.22 && Number(group.lexicalScore || 0) < 0.1 && !hit.decisionReason.startsWith('图谱联想')) {
            hit.decisionReason = `图谱联想命中；${hit.decisionReason}`;
        }
        hit.preview = hit.text.slice(0, 220);
        seen.add(chosen.identity);
        seen.add(chosen.textIdentity);
        if (hit.recallTier === 'full' && group.summaryText) {
            seen.add(`text:${normalText(group.summaryText)}`);
        }
        used += chosen.cost;
        decision.recallTier = hit.recallTier; decision.decisionReason = hit.decisionReason; decision.truncated = false;
        if (weakOnly) decision.weakHintOnly = true;
        hits.push(hit);
        if (!weakOnly) {
            expansionSeeds.add(hit);
            const gScore = Number(group.rerankScore ?? group.score ?? 0);
            if (isMilestone) topMilestoneScore = Math.max(topMilestoneScore, gScore);
            else if (hit.recallTier !== 'event') topFloorScore = Math.max(topFloorScore, gScore);
        } else {
            weakPicked++;
        }
        if (hit.recallTier === 'full') { fulls++; totalCore++; }
        else if (hit.recallTier === 'event') chapters++;
        else {
            summaries++;
            totalCore++;
            if (isMilestone) milestones++;
            else floorSummaries++;
        }
    };

    if (!explicitMode && Number.isFinite(maxTotal)) {
        // Balanced 2-pass allocation: Pass 1a reserves fair room so high-scoring short milestones never starve
        // floor summaries (nor vice versa); Pass 1b lets either side spill into unused slots up to its hard cap.
        const nonFullRoom = Math.max(0, maxTotal - maxFull);
        const softFloorSummary = Math.min(maxFloorSummary, Math.max(2, Math.floor(nonFullRoom / 2)));
        const softMilestone = Math.min(maxMilestone, Math.max(2, Math.ceil(nonFullRoom / 2)));
        for (const entry of primaryEntries) {
            evaluateEntry(entry, { floorSummaryCap: softFloorSummary, milestoneCap: softMilestone });
        }
        if (totalCore < maxTotal) {
            for (const entry of primaryEntries) {
                evaluateEntry(entry, { floorSummaryCap: maxFloorSummary, milestoneCap: maxMilestone });
            }
        }
    } else {
        for (const entry of primaryEntries) evaluateEntry(entry);
    }

    // Phase 2: 2-hop causal expansion from strong evidence seeds before weak name-only hints take remaining budget.
    if (Array.isArray(causalLinks) && causalLinks.length && causalPool instanceof Map && (maxSummary > 0 || maxFull > 0)) {
        const hitFloors = new Set(hits.filter(h => expansionSeeds.has(h) && !h.memoryHash && !h.isSavedSummary && Number.isInteger(Number(h.messageId))).map(h => Number(h.messageId)));
        for (const hitFloor of [...hitFloors]) {
            if (causalExpanded >= 2) break;
            for (const link of causalLinks) {
                if (causalExpanded >= 2) break;
                if (!Array.isArray(link?.triggerFloors) || !link.triggerFloors.includes(hitFloor)) continue;
                for (const originFloor of link.originFloors || []) {
                    if (causalExpanded >= 2) break;
                    const floorNo = Number(originFloor);
                    if (!Number.isInteger(floorNo) || hitFloors.has(floorNo)) continue;
                    const candidate = causalPool.get(floorNo);
                    if (!candidate || !isCurrent(candidate)) continue;
                    const canSummary = !!candidate.summaryText && (summaries < maxSummary || (maxSummary > 0 && causalExpanded < 1));
                    const canFull = !canSummary && !!candidate.bodyText && fulls < maxFull;
                    if (!canSummary && !canFull) continue;
                    const tier = canSummary ? 'summary' : 'full';
                    const text = tier === 'full' ? candidate.bodyText : candidate.summaryText;
                    const identity = `text:${normalText(text)}`;
                    if (!text || seen.has(identity)) continue;
                    const baseScore = Number((candidate.rerankScore ?? candidate.score ?? 0.5).toFixed(4));
                    const item = {
                        ...candidate,
                        text,
                        kind: tier === 'full' ? 'message' : 'summary',
                        recallTier: tier,
                        causalExpansion: true,
                        ...(tier === 'full' ? { summaryText: '', summaryTitle: '', summaryFallbackAllowed: false } : {}),
                        maxSummaryRecall: maxSummary,
                        title: tier === 'full' ? candidate.bodyTitle : candidate.summaryTitle,
                        truncated: false,
                        score: baseScore,
                        rerankScore: baseScore,
                        similarity: Number(Number(candidate.embeddingScore ?? candidate.similarity ?? 0).toFixed(4)),
                        preview: text.slice(0, 220),
                        decisionReason: `因果扩展：「${link.name}」起因（由第 ${hitFloor} 楼追溯）`,
                    };
                    const cost = (hits.length ? 2 : 0) + recallHitHeader(item).length + text.length;
                    if (used + cost > cap) {
                        decisions.push({ ...item, recallTier: 'dropped', decisionReason: `放不下：超过保险上限 ${cap} 字` });
                        continue;
                    }
                    seen.add(identity);
                    hitFloors.add(floorNo);
                    used += cost;
                    causalExpanded++;
                    if (tier === 'full') fulls++; else summaries++;
                    hits.push(item);
                    const existingDecision = decisions.find(d => d.sourceGroup === item.sourceGroup);
                    if (existingDecision) Object.assign(existingDecision, item);
                    else decisions.push({ ...item });
                }
            }
        }
    }
    const chapterSources = hits.length && chapters < maxEvents ? chaptersBySpecificity(events) : [];
    for (const hit of [...hits]) {
        if (chapters >= maxEvents) break;
        if (!expansionSeeds.has(hit) || hit.memoryHash || hit.isSavedSummary || !(hit.guaranteed || hit.rerankScore >= threshold)) continue;
        const floor = summaryFloorCoverage({ sourceStart: hit.messageId, sourceEnd: hit.messageId });
        const event = chapterSources.find(chapter => coversSummaryFloors(chapter.coverage, floor))?.event;
        if (!event) continue;
        const sourceGroup = `memory:${event.hash}`, identity = `${sourceGroup}:${normalText(event.text)}`;
        if (seen.has(identity) || seen.has(`text:${normalText(event.text)}`)) continue;
        seen.add(identity);
        const item = { id: event.id, kind: 'summary', recallTier: 'event', messageId: event.messageId, memoryHash: event.hash, sourceGroup, isSavedSummary: true, summaryType: event.type,
            sourceMessageIds: event.sourceMessageIds, sourceStart: event.sourceStart, sourceEnd: event.sourceEnd, title: event.title, text: event.text, matchedText: event.text, preview: event.text.slice(0, 220),
            truncated: false, score: hit.rerankScore, rerankScore: hit.rerankScore, similarity: hit.similarity, decisionReason: `第 ${hit.messageId} 楼够像，带上它所在的整段` };
        const cost = (hits.length ? 2 : 0) + recallHitHeader(item).length + event.text.length;
        if (used + cost > cap) { decisions.push({ ...item, recallTier: 'dropped', decisionReason: `放不下：超过保险上限 ${cap} 字` }); continue; }
        used += cost;
        chapters++;
        hits.push(item);
        decisions.push({ ...item });
    }

    // Phase 3: weak name/trigger-only hints fill any remaining summary slots and safety budget.
    for (const entry of weakEntries) evaluateEntry(entry);

    hits.sort((a, b) => Number(a.messageId) - Number(b.messageId) || String(a.id).localeCompare(String(b.id)));
    return { hits, decisions, text: renderRecallPlan(hits) };
}

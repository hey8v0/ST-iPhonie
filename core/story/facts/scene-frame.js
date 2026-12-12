/**
 * Working-memory current scene frame (当前场景帧), derived locally with 0 LLM requests.
 * Extracts time, location, present characters, departed characters, and immediate state from recent
 * <bakemono> / structured summaries and the latest chat turns so silent characters in the room stay anchored
 * until the scene shifts or they leave. Pure: no DOM, no host, no persistence.
 */
import { cardMatchesName, cardMentions, clip, isSentChatMessage, isUserPersonaCard, resolvePlaceHierarchy } from './model.js';

const unknownValue = /^(?:未知|无|暂无|未说明|地点(?:\/状态)?|本[轮楼批]出现角色|在场角色|时间(?:\/时间跨度)?)$/;
const departureVerb = '(?:(?:先行|转身|起身|独自|已经|已|匆匆|推门|拂袖)?(?:离开|离去|走了|告别|告辞|退下|走出|前往|赶往|动身去|回房休息)|\\s+(?:has\\s+|had\\s+)?(?:left|departed|walked\\s+out|went\\s+away|stepped\\s+out|headed\\s+(?:out|to))\\b|(?:は|が)?[^，、。！？!?；;\\n]{0,8}(?:去った|出て行った|立ち去った|帰った|離れた|帰っていった))';
const locationArrivalCue = /(?:来到|抵达|赶到|走进|步入|踏入|回到|转往|潜入|留在|仍在|就在)([^\s，。！？；：“”"'、（）()]{2,18})/g;
const QUESTION_SENTENCE_RE = /[？?][”"'」』）)\s]*$|吗[。！？!?“”"'」』）)\s]*$|か[。！？!?“”"'」』）)\s]*$|有没有|是否|是不是|去了吗|来了吗|离开了吗|走了吗|在不在|见到.{0,12}了吗|^(?:did|does|has|have|is|are|was|were|where|when|why)\b/i;
const PAST_OR_HYPO_CLAUSE_RE = /(?:上次|以前|之前|从前|当初|当年|曾经|那次|那天|昨天|昨晚|前天|早先|回忆起?|想起|提到|说起|聊起|谈起|打听|听说|据说|传闻|如果|假如|要是|倘若|万一|打算去|准备去|计划去|明天去|改天去|\b(?:yesterday|last\s+time|earlier|before|ago|if|supposedly|rumor|heard\s+that)\b|昨日|昨夜|前回|以前|もし|噂では)/i;
const PRESENT_CONTRAST_RE = /(?:现在|如今|此刻|目前|眼下|今天|今日|今晚|仍在|还在|就在|一直坐|一直站|一直陪|一直待|一直留|一直跟|\b(?:now|today|currently|still|right\s+here)\b|今|今日|現在|今も)/i;
const PLACE_ARRIVAL_OR_STAY_PREFIX = '(?:来到|抵达|赶到|走进|步入|踏入|进入|回到|返回|转往|潜入|落脚|身处|位于|留在|待在|呆在|仍在|还在|就在|正身处|正留在|置身于|坐落在|推门进了|推门进入|踏进了|来到了|回到了|走进了|回了)';
const PLACE_NEG_OR_DEPART_PREFIX = '(?:离开|离去|走出|退出|逃离|远离|没去|没到|未去|未到|不去|不到|从未去|从未到|并非在|不在)';
const ABSENCE_VERB_PART = '(?:(?:今天|今日|今晚|现在|此刻|目前|暂时|还|依然|仍然|也|并|压根|根本|一直)?(?:没来|未来|不在场|不在此处|不在|没在|未到|还没来|还没到|未出现|缺席|没来过|失踪|早走了|已走)|\\s+(?:is\\s+not\\s+here|isn\'t\\s+here|didn\'t\\s+come|never\\s+showed\\s+up|is\\s+absent|isn\'t\\s+around)\\b|(?:は|が)?(?:来ていない|来なかった|不在|いない|居ない))';
const PRONOUN_ABSENCE_SENTENCE_RE = /^(?:他|她|对方|那人|此人)(?:今天|今日|今晚|现在|此刻|还|也|并|压根|根本)?(?:没来|未来|不在场|不在|没在|未到|还没来|还没到|未出现|缺席)|^(?:he|she|they)\s+(?:didn't\s+come|isn't\s+here|is\s+not\s+here|is\s+absent)/i;
const DIRECT_PRESENCE_VERB_PART = '(?:说道|问道|笑道|答道|冷笑|轻笑|苦笑|低声|轻声|沉声|冷声|点点头|点头|摇头|皱眉|挑眉|起身|站起|站着|坐下|坐着|走进|推门|抬头|低头|开口|回应|接话|伸手|递过|递给|拿起|举起|握住|靠在|倚着|惊呼|打断|插嘴|说|道|问|笑|叹|看|望|盯|瞥|\\s+(?:said|asked|replied|smiled|nodded|sat\\s+down|stood\\s+up|walked\\s+in|is\\s+sitting|is\\s+standing)\\b|(?:は|が)?(?:言った|尋ねた|笑った|頷いた|座っている|立っている|入ってきた))';
const NON_PRESENT_REF_PREFIX = '(?:上次|以前|之前|从前|当年|曾经|昨天|昨晚|听说|据说|传闻|提到|说起|聊起|谈起|想起|惦记|想念|打听|寻找|问起|没见到|没看见|没碰到|见到|看见|碰到|联系|通知|去找|去见|等|盼)';
const CONTINUATION_PRESENCE_CUE_RE = /(?:回来|折返|赶来|现身|推门进来|走进来|刚到|来了|坐在|站在|就在|陪在|跟在|在我身边|在身旁|在身边|在场|一直坐|一直站|一直陪|一直待|一直留|\b(?:returned|came\s+back|is\s+sitting|is\s+here|right\s+beside)\b|戻った|戻ってきた|隣に座って|ここにいる)/i;
const CONTINUATION_SUBJECT_PREFIX_RE = /^(?:但|但是|不过|可是|然而|却|而|她|他|对方|如今|现在|此刻|目前|眼下|今天|今日|今晚|已经|已|又|反而|倒|but\b|however\b|yet\b|today\b|now\b|でも|しかし|だが|今は|今日は)/i;

function cleanToken(value, max = 40) {
    const out = String(value ?? '').replace(/<[^>]+>/g, '').replace(/^[\s★☆【】\[\]()（）「」『』]+|[\s★☆【】\[\]()（）「」『』]+$/g, '').trim();
    if (!out || unknownValue.test(out)) return '';
    return clip(out, max);
}

function splitNames(raw) {
    const cleaned = String(raw || '')
        .replace(/^(?:本[轮楼批]出现角色|在场(?:人物|角色)?|出场(?:人物|角色)?|人物|角色)\s*[：:]\s*/, '')
        .trim();
    if (!cleaned || unknownValue.test(cleaned)) return [];
    return [...new Set(cleaned
        .split(/[、,，/／&\s]+/)
        .map(item => item.replace(/^[【\[（(「『]+|[】\]）)」』]+$/g, '').replace(/（[^）]*）|\([^)]*\)/g, '').trim())
        .filter(item => item.length >= 1 && item.length <= 24 && !unknownValue.test(item)))];
}

// Parses one structured summary block (<bakemono> header or Markdown bullet metadata) into { time, location, state, people }.
export function parseSummarySceneMeta(raw) {
    const source = String(raw || '').replace(/\r\n/g, '\n');
    if (!source.trim()) return null;
    let time = '', location = '', immediateState = '';
    const people = [];

    // 1. Classic <bakemono> slate header: 【☆『标题』★时间：深夜★青石镇客栈/对峙中|林晚、沈砚☆】
    const headerMatch = source.match(/【[^】\n]*『[^』\n]*』([^】\n]+)】/);
    if (headerMatch) {
        const segments = headerMatch[1].replace(/[☆】]+$/g, '').split('★').map(seg => seg.trim()).filter(Boolean);
        for (const seg of segments) {
            if (/^时间(?:\/时间跨度)?\s*[：:]/.test(seg)) {
                const val = cleanToken(seg.replace(/^时间(?:\/时间跨度)?\s*[：:]\s*/, ''), 40);
                if (val) time = val;
                continue;
            }
            if (/^(?:第?\s*\d+\s*[-–—~至到]?\s*\d*\s*楼|跨度|总跨度)/.test(seg)) continue;
            if (seg.includes('|')) {
                const [left, right] = seg.split('|');
                const locRaw = String(left || '').replace(/^(?:地点(?:\/状态)?|场景)\s*[：:]\s*/, '').trim();
                if (locRaw && !unknownValue.test(locRaw)) {
                    const [locPart, ...stateParts] = locRaw.split(/[\/／]/).map(s => s.trim()).filter(Boolean);
                    if (locPart && !unknownValue.test(locPart)) location = cleanToken(locPart, 32);
                    const stateJoined = stateParts.filter(s => !unknownValue.test(s)).join('·');
                    if (stateJoined) immediateState = cleanToken(stateJoined, 40);
                }
                for (const p of splitNames(right)) if (!people.includes(p)) people.push(p);
                continue;
            }
            if (/^(?:地点|场景)\s*[：:]/.test(seg)) {
                const val = cleanToken(seg.replace(/^(?:地点|场景)\s*[：:]\s*/, ''), 32);
                if (val) location = val;
            }
        }
    }

    // 2. Plain / generic summary metadata lines.
    for (const rawLine of source.split('\n')) {
        const line = rawLine.replace(/<[^>]+>/g, '').replace(/^(?:[-*•➤]|\d+[.、])\s*/, '').trim();
        if (!line) continue;
        let m;
        if (!time && (m = line.match(/^(?:当前)?时间(?:\/时间跨度)?\s*[：:]\s*(.+)$/))) {
            time = cleanToken(m[1], 40);
        } else if (!location && (m = line.match(/^(?:当前)?(?:地点|位置|场景)\s*[：:]\s*(.+)$/))) {
            location = cleanToken(m[1], 32);
        } else if ((m = line.match(/^(?:在场(?:人物|角色)?|本[轮楼批]出现角色)\s*[：:]\s*(.+)$/))) {
            for (const p of splitNames(m[1])) if (!people.includes(p)) people.push(p);
        } else if (!immediateState && (m = line.match(/^(?:即时状态|当前态势|气氛)\s*[：:]\s*(.+)$/))) {
            immediateState = cleanToken(m[1], 40);
        }
    }

    if (!time && !location && !people.length && !immediateState) return null;
    return { time, location, immediateState, people };
}

function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripSummaryTags(raw) {
    return String(raw || '')
        .replace(/<bakemono\b[^>]*>[\s\S]*?<\/bakemono\s*>/gi, ' ')
        .replace(/<summaryDraft\b[^>]*>[\s\S]*?<\/summaryDraft\s*>/gi, ' ')
        .replace(/<(?:thinking|think|reasoning)\b[^>]*>[\s\S]*?<\/(?:thinking|think|reasoning)\s*>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function splitProseSentences(prose) {
    return (String(prose || '').match(/(?:[^。！？!?；;\n.]+|\.(?!\s|$))+[。！？!?；;\n.]?/g) || [])
        .map(s => s.trim())
        .filter(Boolean);
}

function cardNameAlternation(card) {
    const names = [card.name, ...(card.aliases || [])]
        .map(s => String(s || '').trim())
        .filter(s => s.length >= 2)
        .sort((a, b) => b.length - a.length);
    return names.length ? `(?:${names.map(escapeRegExp).join('|')})` : '';
}

// Shared clause-level tense & question analyzer used across presence, absence, departure, and location paths.
function analyzeProseClauses(prose) {
    const sentences = splitProseSentences(prose);
    const clauses = [];
    let order = 0;
    for (let sentenceIdx = 0; sentenceIdx < sentences.length; sentenceIdx++) {
        const sentence = sentences[sentenceIdx];
        const isQuestion = QUESTION_SENTENCE_RE.test(sentence);
        const rawClauses = sentence.split(/[，,：:]+/).map(c => c.trim()).filter(Boolean);
        let pastOrHypoScope = false;
        for (const rawClause of rawClauses) {
            let text = rawClause;
            let hasPresentContrast = false;
            if (PRESENT_CONTRAST_RE.test(text)) {
                pastOrHypoScope = false;
                hasPresentContrast = true;
                const contrast = text.match(PRESENT_CONTRAST_RE);
                if (contrast && PAST_OR_HYPO_CLAUSE_RE.test(text.slice(0, contrast.index))) {
                    text = text.slice(contrast.index);
                }
            } else if (PAST_OR_HYPO_CLAUSE_RE.test(text)) {
                pastOrHypoScope = true;
            }
            clauses.push({
                order: order++,
                sentenceIdx,
                sentence,
                rawClause,
                text,
                isQuestion,
                pastOrHypoScope,
                hasPresentContrast,
            });
        }
    }
    return { sentences, clauses };
}

// Unified presence/departure/absence evaluator sharing the exact same clause-level tense & question rules.
// Later explicit present-tense presence/return cleanly overrides earlier absence or departure.
function evaluatePersonInProse(card, prose, allPersonCards = []) {
    if (!prose || !card) return { present: false, departed: false, absent: false };
    const alt = cardNameAlternation(card);
    if (!alt) return { present: false, departed: false, absent: false };
    const { sentences, clauses } = analyzeProseClauses(prose);
    const otherCards = (Array.isArray(allPersonCards) ? allPersonCards : []).filter(c => c && c !== card && c.name !== card.name);

    const departureRe = new RegExp(`${alt}${departureVerb}`, 'i');
    const directAbsenceRe = new RegExp(`${alt}[^，。！？!?；;\\n]{0,12}${ABSENCE_VERB_PART}`, 'i');
    const reenteredRe = new RegExp(`${alt}[^，。！？!?；;\\n]{0,12}(?:回来|折返|追上来|赶来|现身|推门进来|走进来|刚到|来了|\\s+(?:returned|came\\s+back|walked\\s+back\\s+in)\\b|(?:は|が)?(?:戻った|戻ってきた))`, 'i');
    const vocativeRe = new RegExp(`(?:^|[「『“"'（(])${alt}[，,！!]`, 'i');
    const directActionRe = new RegExp(`${alt}[^，。！？!?；;\\n]{0,8}${DIRECT_PRESENCE_VERB_PART}`, 'i');
    const arrivalPresenceRe = new RegExp(`(?:${alt}[^，。！？!?；;\\n]{0,10}(?:来到|走进|步入|推门|出现|现身|坐在|站在|就在|也在|陪在|跟在|迎上来|凑近|\\s+(?:entered|arrived|appeared|is\\s+here)\\b|(?:は|が)?(?:現れた|やってきた|ここにいる))|(?:与|和|同|跟)${alt}(?:并肩|同坐|对坐|一起在|正在))`, 'i');
    const nonPresentRefRe = new RegExp(`${NON_PRESENT_REF_PREFIX}[^，。！？!?；;\\n]{0,10}${alt}`, 'i');

    let lastDepartPos = -1;
    let lastAbsentPos = -1;
    let lastPresentPos = -1;
    let currentSentenceIdx = -1;
    let sentenceSubjectIsCard = false;

    for (const c of clauses) {
        if (c.sentenceIdx !== currentSentenceIdx) {
            currentSentenceIdx = c.sentenceIdx;
            sentenceSubjectIsCard = false;
        }
        const rawMentionsCard = cardMentions(card, c.rawClause) > 0;
        const mentionsCard = cardMentions(card, c.text) > 0;
        const mentionsOther = otherCards.some(other => cardMentions(other, c.text) > 0);
        if (rawMentionsCard && !mentionsOther) {
            sentenceSubjectIsCard = true;
        } else if (mentionsOther && !rawMentionsCard) {
            sentenceSubjectIsCard = false;
        }

        // Questions and past/hypothetical clauses never establish current departure or absence.
        if (c.pastOrHypoScope) continue;

        if (mentionsCard) {
            if (!c.isQuestion) {
                const depMatch = c.text.match(departureRe);
                if (depMatch) {
                    const before = c.text.slice(Math.max(0, depMatch.index - 12), depMatch.index);
                    if (!/(?:从未|并未|没有|不会|还没|[没未不]|(?:didn't|hasn't|hadn't|never|not)\s+)$/i.test(before)) {
                        lastDepartPos = c.order;
                        continue;
                    }
                }
                if (directAbsenceRe.test(c.text)) {
                    lastAbsentPos = c.order;
                    continue;
                }
            }
            if (nonPresentRefRe.test(c.text)) continue;
            // Direct vocative address, active narrative verb, explicit return/arrival in present tense counts as present.
            if (reenteredRe.test(c.text) || vocativeRe.test(c.text) || directActionRe.test(c.text) || arrivalPresenceRe.test(c.text)) {
                lastPresentPos = c.order;
                continue;
            }
            if (!c.isQuestion) {
                const nextSentence = c.sentenceIdx + 1 < sentences.length ? sentences[c.sentenceIdx + 1] : '';
                if (nextSentence && !QUESTION_SENTENCE_RE.test(nextSentence) && !PAST_OR_HYPO_CLAUSE_RE.test(nextSentence) && PRONOUN_ABSENCE_SENTENCE_RE.test(nextSentence)) {
                    continue;
                }
                lastPresentPos = c.order;
            }
        } else if (!c.isQuestion && sentenceSubjectIsCard && !mentionsOther
            && (c.hasPresentContrast || CONTINUATION_SUBJECT_PREFIX_RE.test(c.rawClause))
            && CONTINUATION_PRESENCE_CUE_RE.test(c.text)) {
            // Omitted-subject contrast clause in the same sentence, e.g. "林晚昨天没来，但今天一直坐在我身边。"
            lastPresentPos = c.order;
        }
    }

    // Cross-sentence pronoun absence right after a sentence mentioning `card`, e.g. "你上次见到林晚了吗？她今天没来。"
    for (let i = 0; i + 1 < sentences.length; i++) {
        if (cardMentions(card, sentences[i]) <= 0) continue;
        const next = sentences[i + 1];
        if (QUESTION_SENTENCE_RE.test(next) || PAST_OR_HYPO_CLAUSE_RE.test(next)) continue;
        if (!PRONOUN_ABSENCE_SENTENCE_RE.test(next)) continue;
        const nextClauseOrder = clauses.find(c => c.sentenceIdx === i + 1)?.order ?? (clauses.length + i);
        if (nextClauseOrder > lastAbsentPos) lastAbsentPos = nextClauseOrder;
    }

    const lastAwayPos = Math.max(lastDepartPos, lastAbsentPos);
    if (lastAwayPos >= 0 && lastAwayPos >= lastPresentPos) {
        return {
            present: false,
            departed: lastDepartPos >= lastAbsentPos && lastDepartPos >= 0,
            absent: lastAbsentPos > lastDepartPos,
        };
    }
    return { present: lastPresentPos >= 0, departed: false, absent: false };
}

function hasDepartedInProse(card, prose, allPersonCards = []) {
    return evaluatePersonInProse(card, prose, allPersonCards).departed;
}

function isExplicitlyAbsentInProse(card, prose, allPersonCards = []) {
    return evaluatePersonInProse(card, prose, allPersonCards).absent;
}

const FREE_TRAVEL_ARRIVAL_RE = /(?:来到|抵达|赶到|走进|步入|踏入|进入|潜入|转往|回到|返回|走进了|来到了|回到了|踏进了)([^\s，。！？!?；：“”"'、（）()]{2,18})/g;
const GENERIC_NON_PLACE_RE = /^(?:这里|那里|此处|那边|这边|其中|里面|外面|门外|门内|人群|黑暗|雨中|夜色|风雪|回忆|梦境|心里|心中|眼前|身后|身旁|身边|对方|自己|我们|他们|她们|状态|沉默|正题|话题|视线|目光|时候|瞬间|样子|空无一人|寂静无声|漆黑一片|昏暗无光|灯火通明|人声鼎沸)$/;

function stripPlaceTail(segment) {
    return String(segment || '')
        .replace(/^(?:这|那|一)(?:间|座|家|处|栋)(?=.{2,})/, '')
        .replace(/(?:里面?|内部?|之中|门口)?(?:张望|徘徊|驻足|打量|环顾|守候|等候|开始|发现|只见|看|望|找|坐|站|停|歇|等|后|时|了|着|去|来|取|拿|问|说|道).*$/, '')
        .replace(/[里内中]$/, '');
}

function cleanFreePlaceCandidate(raw) {
    const base = String(raw || '')
        .replace(/^了+/, '')
        .replace(/(?:的时候|的那一刻|的瞬间|的那天|的那晚|的那夜).*$/, '');
    let candidate = '';
    const deIdx = base.lastIndexOf('的');
    if (deIdx >= 0) {
        const afterDe = cleanToken(stripPlaceTail(base.slice(deIdx + 1)), 24);
        if (afterDe && afterDe.length >= 2 && !GENERIC_NON_PLACE_RE.test(afterDe)) {
            candidate = afterDe;
        } else {
            candidate = cleanToken(stripPlaceTail(base.slice(0, deIdx)), 24);
        }
    } else {
        candidate = cleanToken(stripPlaceTail(base), 24);
    }
    if (!candidate || candidate.length < 2 || GENERIC_NON_PLACE_RE.test(candidate)) return '';
    return candidate;
}

function hasPresentMentionInProse(card, prose, allPersonCards = []) {
    if (!prose || cardMentions(card, prose) <= 0) return false;
    return evaluatePersonInProse(card, prose, allPersonCards).present;
}

function detectNarrativeLocation(prose, placeCards = [], { hasExistingLocation = false } = {}) {
    if (!prose) return { location: '', strong: false };
    const placeMatchers = placeCards
        .map(place => ({ place, alt: cardNameAlternation(place) }))
        .filter(item => item.alt);
    let latestStrongLocation = '';
    let freeStayLocation = '';
    let fallbackBarePlace = '';

    const { clauses } = analyzeProseClauses(prose);
    for (const c of clauses) {
        if (c.isQuestion || c.pastOrHypoScope) continue;
        const clause = c.text;
        let bestPos = -1;
        let bestName = '';
        for (const { place, alt } of placeMatchers) {
            const stayRe = new RegExp(`${PLACE_ARRIVAL_OR_STAY_PREFIX}[^，。！？!?；;\\n]{0,10}${alt}`, 'g');
            const negRe = new RegExp(`${PLACE_NEG_OR_DEPART_PREFIX}[^，。！？!?；;\\n]{0,4}${alt}`);
            let m;
            while ((m = stayRe.exec(clause))) {
                const before = clause.slice(Math.max(0, m.index - 3), m.index);
                if (/(?:从未|并未|没有|并非|绝不|[没未不])$/.test(before)) continue;
                if (m.index >= bestPos) {
                    bestPos = m.index;
                    bestName = place.name;
                }
            }
            if (!bestName && !hasExistingLocation && cardMentions(place, clause) > 0 && !negRe.test(clause)) {
                fallbackBarePlace = place.name;
            }
        }
        // Explicit movement into a brand-new place without an existing place card ("我们走进灯塔") also updates scene location immediately!
        for (const m of clause.matchAll(FREE_TRAVEL_ARRIVAL_RE)) {
            const before = clause.slice(Math.max(0, m.index - 3), m.index);
            if (/(?:从未|并未|没有|并非|绝不|[没未不])$/.test(before)) continue;
            const cand = cleanFreePlaceCandidate(m[1]);
            if (!cand) continue;
            const matchedCard = placeCards.find(p => cardMatchesName(p, cand) || cand.includes(p.name));
            const resolved = matchedCard ? matchedCard.name : cand;
            if (m.index >= bestPos) {
                bestPos = m.index;
                bestName = resolved;
            }
        }
        if (bestName) {
            latestStrongLocation = bestName;
        } else if (!hasExistingLocation) {
            const match = [...clause.matchAll(locationArrivalCue)]
                .filter(m => !/(?:从未|并未|没有|并非|绝不|[没未不])$/.test(clause.slice(Math.max(0, m.index - 3), m.index)))
                .at(-1);
            if (match?.[1]) {
                const cand = cleanFreePlaceCandidate(match[1]);
                if (cand) freeStayLocation = cand;
            }
        }
    }

    if (latestStrongLocation) return { location: latestStrongLocation, strong: true };
    if (!hasExistingLocation && freeStayLocation) return { location: freeStayLocation, strong: true };
    if (!hasExistingLocation && fallbackBarePlace) return { location: fallbackBarePlace, strong: false };
    return { location: '', strong: false };
}

/**
 * Derives the working-memory Current Scene Frame with 0 API calls.
 * `summaries`: optional [{ floorEnd, text }] or raw strings for recent floors; inline <bakemono> inside `chat` is also scanned.
 */
export function deriveSceneFrame({ chat = [], summaries = [], facts = null, userName = '', clockTime = '', lookbackFloors = 6 } = {}) {
    const cards = (facts?.cards || []).filter(card => card.status === 'active');
    const personCards = cards.filter(card => card.kind === 'person');
    const placeCards = cards.filter(card => card.kind === 'place');

    const sentIndices = [];
    for (let i = Math.max(0, chat.length - lookbackFloors * 2); i < chat.length; i++) {
        if (isSentChatMessage(chat[i])) sentIndices.push(i);
    }
    const windowFloors = sentIndices.slice(-Math.max(2, lookbackFloors));
    const minFloor = windowFloors.length ? windowFloors[0] : Math.max(0, chat.length - lookbackFloors);

    // Collect structured scene snapshots in floor order (inline <bakemono> in chat + saved recent summaries).
    const snapshots = [];
    const byFloorSummary = new Map();
    for (const item of Array.isArray(summaries) ? summaries : []) {
        const floor = Number.isInteger(item?.floorEnd) ? item.floorEnd : Number.isInteger(item?.messageId) ? item.messageId : null;
        if (floor == null || floor < minFloor) continue;
        const meta = parseSummarySceneMeta(item.text || item.content || '');
        if (meta) byFloorSummary.set(floor, meta);
    }
    for (const floor of windowFloors) {
        const rawMes = String(chat[floor]?.mes || '');
        const inlineMeta = /<bakemono\b|『[^』]+』.*★/.test(rawMes) ? parseSummarySceneMeta(rawMes) : null;
        const meta = inlineMeta || byFloorSummary.get(floor) || null;
        if (meta) snapshots.push({ floor, ...meta });
    }
    for (const [floor, meta] of [...byFloorSummary.entries()].sort((a, b) => a[0] - b[0])) {
        if (!snapshots.some(item => item.floor === floor)) snapshots.push({ floor, ...meta });
    }
    snapshots.sort((a, b) => a.floor - b.floor);

    const latestTwoFloors = windowFloors.slice(-2);
    const latestProse = latestTwoFloors.map(floor => stripSummaryTags(chat[floor]?.mes || '')).filter(Boolean).join('\n');

    let time = '';
    let location = '';
    let immediateState = '';
    let anchorFloor = -1;
    let sceneChanged = false;
    const stickyPeople = new Set();

    for (const snap of snapshots) {
        if (snap.time) time = snap.time;
        if (snap.location) {
            if (location && snap.location !== location && !snap.location.includes(location) && !location.includes(snap.location)) {
                sceneChanged = true;
                stickyPeople.clear();
                immediateState = '';
            }
            location = snap.location;
            anchorFloor = snap.floor;
        }
        if (snap.immediateState) immediateState = snap.immediateState;
        for (const name of snap.people) stickyPeople.add(name);
    }

    // Check if the latest 2 turns' prose moved to or stayed at a place using explicit narrative evidence
    // (questions, past recalls, hypotheticals, and negations must not overwrite the current scene location).
    const latestSnapFloor = snapshots.at(-1)?.floor ?? -1;
    const postSnapFloors = latestTwoFloors.filter(floor => floor > latestSnapFloor);
    let postSnapProse = postSnapFloors.map(floor => stripSummaryTags(chat[floor]?.mes || '')).filter(Boolean).join('\n');
    let proseSceneChanged = false;
    const isSamePlace = (locA, locB) => {
        if (!locA || !locB) return false;
        const matched = placeCards.find(place => cardMatchesName(place, locB)) || null;
        return (matched && cardMatchesName(matched, locA)) || locA === locB || locA.includes(locB) || locB.includes(locA);
    };
    if (postSnapProse) {
        if (location) {
            const detected = detectNarrativeLocation(postSnapProse, placeCards, { hasExistingLocation: true });
            if (detected.location && !isSamePlace(location, detected.location) && detected.strong) {
                sceneChanged = true;
                proseSceneChanged = true;
                stickyPeople.clear();
                immediateState = '';
                location = detected.location;
                anchorFloor = postSnapFloors.at(-1) ?? anchorFloor;
            }
        } else if (postSnapFloors.length >= 2) {
            // No snapshot anchor yet: check each turn chronologically so moving between the last 2 turns still marks a transition.
            const prevText = stripSummaryTags(chat[postSnapFloors[0]]?.mes || '');
            const lastText = stripSummaryTags(chat[postSnapFloors[1]]?.mes || '');
            const prevDet = detectNarrativeLocation(prevText, placeCards, { hasExistingLocation: false });
            const lastDet = detectNarrativeLocation(lastText, placeCards, { hasExistingLocation: !!prevDet.location });
            if (prevDet.location && lastDet.location && lastDet.strong && !isSamePlace(prevDet.location, lastDet.location)) {
                sceneChanged = true;
                proseSceneChanged = true;
                stickyPeople.clear();
                immediateState = '';
                location = lastDet.location;
                anchorFloor = postSnapFloors[1];
                postSnapProse = lastText;
            } else {
                location = lastDet.location || prevDet.location || '';
            }
        } else {
            const detected = detectNarrativeLocation(postSnapProse, placeCards, { hasExistingLocation: false });
            if (detected.location) location = detected.location;
        }
    } else if (!location && latestProse) {
        const detected = detectNarrativeLocation(latestProse, placeCards, { hasExistingLocation: false });
        if (detected.location) location = detected.location;
    }

    if (!time && clockTime) {
        time = cleanToken(String(clockTime).replace(/^当前剧情时间[：:]\s*/, '').replace(/。.*$/, ''), 40);
    }

    // Resolve present & departed character cards (filtering out recalled/questioned/absent mentions).
    // After a scene transition (via snapshot OR prose), evaluate presence strictly from the transition floor onward
    // so characters left behind at the previous location are never pulled back in from an earlier floor.
    const presenceFloors = sceneChanged && anchorFloor >= 0
        ? latestTwoFloors.filter(floor => floor >= anchorFloor)
        : latestTwoFloors;
    const presenceProse = (proseSceneChanged && postSnapProse)
        ? postSnapProse
        : (presenceFloors.map(floor => stripSummaryTags(chat[floor]?.mes || '')).filter(Boolean).join('\n') || latestProse);
    const departedNames = [];
    const presentNames = [];
    const addPresent = name => { if (name && !presentNames.includes(name)) presentNames.push(name); };

    for (const card of personCards) {
        const inLatest = hasPresentMentionInProse(card, presenceProse, personCards);
        const inSticky = [...stickyPeople].some(name => cardMatchesName(card, name) || name.includes(card.name) || card.name.includes(name));
        const isUser = isUserPersonaCard(card, userName) && !!(latestProse || stickyPeople.size);
        if (!inLatest && !inSticky && !isUser) continue;
        if (!isUser) {
            const evalCheck = evaluatePersonInProse(card, postSnapProse || latestProse, personCards);
            if (evalCheck.departed || evalCheck.absent) {
                departedNames.push(card.name);
                continue;
            }
        }
        addPresent(card.name);
    }
    // Also keep raw names from structured summary headers even before their person card is consolidated!
    const norm = value => String(value || '').trim().toLowerCase().replace(/[\s·・•\-_.]/g, '');
    for (const rawName of stickyPeople) {
        const matchedCard = personCards.find(card => cardMatchesName(card, rawName));
        if (matchedCard) continue;
        const rn = norm(rawName);
        if (rn && presentNames.some(existing => {
            const en = norm(existing);
            return en === rn || (rn.length >= 2 && (en.includes(rn) || rn.includes(en)));
        })) continue;
        const checkProse = postSnapProse || latestProse;
        if (rawName.length >= 2) {
            const evalRaw = evaluatePersonInProse({ name: rawName, aliases: [] }, checkProse, personCards);
            if (evalRaw.departed || evalRaw.absent) continue;
        }
        addPresent(rawName);
    }

    const placeCard = location ? placeCards.find(place => cardMatchesName(place, location) || location.includes(place.name) || place.name.includes(location)) || null : null;
    const placeHierarchy = placeCard ? resolvePlaceHierarchy(placeCard, placeCards) : null;
    const locationPath = placeHierarchy?.depth ? placeHierarchy.pathText : location;

    return {
        time,
        location,
        locationPath,
        placeCardId: placeCard?.id || null,
        presentNames: presentNames.slice(0, 10),
        departedNames,
        immediateState,
        sceneChanged,
        anchorFloor,
        hasSignal: !!(time || location || presentNames.length || immediateState),
    };
}

export function formatSceneFrameLine(frame) {
    if (!frame?.hasSignal) return '';
    // Only render the compact header line when there is concrete spatial/temporal/state context or >=1 anchored character from structured metadata.
    if (!frame.location && !frame.time && !frame.immediateState) return '';
    const parts = [
        frame.time ? `时间 ${frame.time}` : '',
        frame.locationPath || frame.location ? `地点 ${frame.locationPath || frame.location}` : '',
        frame.presentNames?.length ? `在场 ${frame.presentNames.join('、')}` : '',
        frame.immediateState ? `态势 ${frame.immediateState}` : '',
    ].filter(Boolean);
    return parts.length ? `当前场景帧：${parts.join(' · ')}` : '';
}

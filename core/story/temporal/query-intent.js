/**
 * Natural Query-Intent Analyzer for Phase 3B Temporal State & Epistemic Recall.
 * Pure, zero-LLM, mobile-friendly: recognizes temporal, transition, epistemic, and
 * truth-verification intents from natural Chinese/English/Japanese phrasing without
 * requiring rigid sentence templates.
 */
import { normalizeName } from '../facts/model.js';
import { extractStoryTimeFromText } from '../facts/scene-frame.js';

export const QUERY_INTENTS = Object.freeze({
    CURRENT_STATE: 'current_state',
    ORIGIN_STATE: 'origin_state',
    INTERMEDIATE_STATE: 'intermediate_state',
    HISTORICAL_TIME: 'historical_time',
    STATE_TRANSITION: 'state_transition',
    CAUSE: 'cause',
    COMPARISON: 'comparison',
    WHO_KNOWS_WHAT: 'who_knows_what',
    FACT_CORRECTION: 'fact_correction',
    NORMAL_RP: 'normal_rp',
});

const CN_NUM_MAP = Object.freeze({
    零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
});

export function parseChineseOrArabicInt(raw = '') {
    const s = String(raw || '').trim();
    if (!s) return null;
    if (/^\d+$/.test(s)) return Number(s);
    let total = 0;
    let current = 0;
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (ch in CN_NUM_MAP) {
            current = CN_NUM_MAP[ch];
        } else if (ch === '十') {
            total += (current || 1) * 10;
            current = 0;
        } else if (ch === '百') {
            total += (current || 1) * 100;
            current = 0;
        } else if (ch === '千') {
            total += (current || 1) * 1000;
            current = 0;
        } else {
            return null;
        }
    }
    total += current;
    return Number.isFinite(total) && total >= 0 ? total : null;
}

const PERIOD_FRACTION = [
    [/(?:凌晨|子时|丑时)/, 0.1],
    [/(?:清晨|早晨|早上|寅时|卯时|晨)/, 0.25],
    [/(?:上午|辰时|巳时)/, 0.4],
    [/(?:中午|正午|午时)/, 0.5],
    [/(?:午后|下午|未时|申时)/, 0.65],
    [/(?:傍晚|黄昏|酉时)/, 0.78],
    [/(?:晚间|晚上|夜晚|戌时|晚)/, 0.88],
    [/(?:深夜|午夜|亥时|半夜)/, 0.96],
];

function periodOffset(text = '') {
    const s = String(text || '');
    for (const [re, off] of PERIOD_FRACTION) {
        if (re.test(s)) return off;
    }
    const clock = /(\d{1,2})[:：](\d{2})/.exec(s);
    if (clock) {
        const h = Math.min(23, Number(clock[1]) || 0);
        const m = Math.min(59, Number(clock[2]) || 0);
        return Number(((h * 60 + m) / 1440).toFixed(4));
    }
    return 0;
}

/**
 * Parses comparable numeric time rank ONLY within the same calendar scale so
 * unrelated formats ("第3日" vs "2025-05-17") are never falsely ordered against each other.
 */
export function parseStoryTimeRank(raw = '') {
    const s = String(raw || '').trim();
    if (!s) return null;
    const off = periodOffset(s);

    const ymdIso = /(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s);
    if (ymdIso) {
        const val = Number(ymdIso[1]) * 10000 + Number(ymdIso[2]) * 100 + Number(ymdIso[3]) + off;
        return { scale: 'ymd', value: val, label: ymdIso[0] };
    }
    const ymdCn = /(\d{2,4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/.exec(s);
    if (ymdCn) {
        const yr = Number(ymdCn[1]) < 100 ? 2000 + Number(ymdCn[1]) : Number(ymdCn[1]);
        const val = yr * 10000 + Number(ymdCn[2]) * 100 + Number(ymdCn[3]) + off;
        return { scale: 'ymd', value: val, label: ymdCn[0] };
    }
    const mdCn = /(\d{1,2}|[一二三四五六七八九十]{1,3})\s*月\s*(\d{1,2}|[一二三四五六七八九十]{1,3})\s*[日号]/.exec(s);
    if (mdCn) {
        const mo = parseChineseOrArabicInt(mdCn[1]);
        const dy = parseChineseOrArabicInt(mdCn[2]);
        if (mo != null && dy != null) {
            return { scale: 'md', value: mo * 100 + dy + off, label: mdCn[0] };
        }
    }
    // Custom / fictional calendar months (e.g. "霜月三日" vs "霜月十五日")
    const customMd = /([\u4e00-\u9fa5]{1,3}月)\s*(?:初)?(\d{1,2}|[一二三四五六七八九十]{1,3})\s*[日号]/.exec(s);
    if (customMd && !/^(?:本|下|上|每|这|那|几|个)月$/.test(customMd[1])) {
        const dy = parseChineseOrArabicInt(customMd[2]);
        if (dy != null) {
            return { scale: `custom_month:${customMd[1]}`, value: dy + off, label: customMd[0] };
        }
    }
    const dayCn = /第\s*(\d{1,4}|[一二三四五六七八九十百千]{1,6})\s*[天日]/.exec(s);
    if (dayCn) {
        const d = parseChineseOrArabicInt(dayCn[1]);
        if (d != null) return { scale: 'day', value: d + off, label: dayCn[0] };
    }
    const dayEn = /\bday\s*(\d{1,4})\b/i.exec(s);
    if (dayEn) {
        return { scale: 'day', value: Number(dayEn[1]) + off, label: dayEn[0] };
    }
    const yearsAgo = /(\d{1,3}|[一二三四五六七八九十两]{1,3})\s*年前/.exec(s);
    if (yearsAgo) {
        const y = parseChineseOrArabicInt(yearsAgo[1]);
        if (y != null) return { scale: 'past_rel', value: -y, label: yearsAgo[0] };
    }
    return null;
}

export function compareStoryTimeRanks(a, b) {
    if (!a || !b || a.scale !== b.scale) return null;
    if (Math.abs(a.value - b.value) < 1e-6) return 0;
    return a.value < b.value ? -1 : 1;
}

const CURRENT_CUE_RE = /(?:现在|如今|目前|眼下|此刻|现今|最终|最后|后来到底|到底在谁|现在在谁|现在归谁|现在属于谁|在谁手上|在谁手里|还在谁|还在不在|还算数吗|还算不算|算不算|还作数吗|作数吗|还能照旧吗|能照旧吗|还照旧吗|照旧吗|还按原计划|还有效吗|有效吗|还去吗|现在还有约|伤好了吗|好了没有|现在在哪|如今在哪|现在关系|目前关系|现状|最新状态|结局|最后落到|\b(?:currently|right now|nowadays|where is .* now|who has .* now|who holds|final state|current status|still on)\b|今は|現在)/i;
const ORIGIN_CUE_RE = /(?:最初|一开始|最早|起初|原本|本来|原先|原来|最开始|初次|第一次|头一次|当初是谁|最初是谁|最早是谁|源头|来历|最初在谁|最初关系|多久|多长时间|从什么时候(?:开始)?|什么时候(?:开始|做|准备|筹备|种|买|写|建|学|认识|见面|定制|制作)|何时(?:开始|种|做|准备|筹备)|\b(?:originally|at first|initially|first time|started out|in the beginning|how long|since when)\b|最初は|もともと|どのくらい)/i;
const MIDDLE_CUE_RE = /(?:中间(?:发生|经历|转给|转交|借给|怎么|有过)|中途|曾经(?:转给|交给|借给|落到|经过|寄存在|暂押)|后来转给过谁|转给过谁|转赠给过谁|借给过谁|经手过谁|转手给过谁|\b(?:in between|middle stage|passed to|along the way)\b)/i;
const HISTORICAL_TIME_CUE_RE = /(?:第\s*(?:\d+|[一二三四五六七八九十百千]+)\s*[天日周月年]|(?:\d{2,4}\s*年)?\s*(?:\d{1,2}|[一二三四五六七八九十]{1,3}|[\u4e00-\u9fa5]{1,3})\s*月\s*(?:初)?(?:\d{1,2}|[一二三四五六七八九十]{1,3})\s*[日号]|\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|(?:去年|前年|三年前|五年前|十年前|当年|那年|那晚|那天|那次|当时|彼时|早先|从前|在[^，,。！？!?]{1,10}(?:之时|之前|期间|的时候))|第\s*\d+\s*楼(?:时|的时候)?|\b(?:back then|on day \d+|that night|earlier when|at that time|before they)\b)/i;
const TRANSITION_CUE_RE = /(?:流转|经手|先后(?:经历)?|一路|一步步|历次|所有经过|全过程|变化过程|演变|怎么变成|怎么走到|怎么发展|如何变化|几经转手|转过几手|改过几次|改了几次|变过几次|换过几次|都经过了谁|经历过哪些|经历了哪些变化|完整经历|变化轨迹|从头到尾|完整经过|来龙去脉|哪几段|态度(?:是怎么|如何)?转折|怎么转折|\b(?:timeline|history of|how did .* change|step by step|all transitions|passed through|how many times)\b)/i;
const CAUSE_CUE_RE = /(?:为什么|为何|怎么会|原因|起因|缘由|怎么闹翻|为什么决裂|为什么反目|为什么消失|为什么会这样|为什么会变成|因何|导致|引发|源头是|\b(?:why did|what caused|reason for|because of)\b|なぜ|どうして)/i;
const COMPARISON_CUE_RE = /(?:以前和现在|前后对比|对比|相比当初|比以前|和当初相比|变化有多大|有什么不同|前后变化|从.*?变成|从.*?再到|\b(?:compare|before and after|compared to|used to .* now)\b)/i;
const WHO_KNOWS_CUE_RE = /(?:谁知道|知不知道|知道吗|是否知情|知情|隐瞒|瞒着|被瞒|蒙在鼓里|以为|误以为|以为.*?在哪|以为.*?是谁|有没有告诉|告诉了谁|谁揭开|谁发现了真相|认知|相信了什么|怎么看|\b(?:who knows|does .* know|unaware|secret|believes|thinks .* is|told .* about)\b|知っている|知らない)/i;
const FACT_CORRECTION_CUE_RE = /(?:到底是不是|真相是什么|真相|是真的吗|真的还是假的|谣言|传闻|谣传|流言|假话|撒谎|谎言|骗人|澄清|辟谣|揭穿|拆穿|证实|实锤|搞错了|记错了|误会|到底是谁|究竟是不是|其实是不是|\b(?:is it true|rumor|actually true|truth about|lied|debunked|clarified|misunderstanding)\b|本当は|噂)/i;
const ASKS_ABOUT_RUMOR_CONTENT_RE = /(?:传闻(?:里|中)?(?:怎么说|说了什么|是什么|传的什么)|谣言(?:怎么说|是什么|传了什么)|(?:大家|众人|街坊|矿工|船夫|茶客|盐工|路人)?(?:当初|之前)?(?:谣传|传言|议论|怎么传言)(?:了|过)?(?:什么|的)|(?:谣传|传言|误传)[^？?]{0,24}(?:什么|为什么|是因为|怎么)|茶客(?:怎么说|议论了什么)|外界传的什么|别人误传了什么|传言的|\b(?:what was the rumor|what did the rumor say|what were people gossiping)\b)/i;

const ATTR_HINT_PATTERNS = [
    ['holder', /(?:在谁手|谁拿着|谁持有|谁保管|落到谁|交给谁|借给谁|转给谁|捡走|偷走|拿走|归还|还给|遗失|弄丢|丢了|藏在哪|持有者)/],
    ['owner', /(?:归属|属于谁|主人是谁|所有权|原主|物主|谁的)/],
    ['location', /(?:在哪|去哪|位置|藏在|放在|留在|落在|找到|下落|地点|去向|搬去|住在|身处)/],
    ['condition', /(?:坏了|毁了|烧毁|碎了|修好|完好|损坏|破损|状态)/],
    ['relationship_status', /(?:关系|和好|复合|分手|决裂|反目|结盟|背叛|闹翻|冷战|疏离|恋人|挚友|敌对|婚约|相处)/],
    ['attitude', /(?:态度|怎么看|信任|怀疑|讨厌|喜欢|防备|提防|怨恨|原谅)/],
    ['injury', /(?:伤势|受伤|重伤|旧伤|的伤|伤好|好了没有|痊愈|康复|中毒|解毒|治好|昏迷|醒来|伤口)/],
    ['identity', /(?:身份|真实身份|职业|头衔|官职|卧底|冒充|伪装|真身)/],
    ['organization', /(?:组织|阵营|门派|帮派|加入|脱离|叛逃|效力)/],
    ['promise', /(?:约(?:定|好|的|在)|定好|承诺|计划|打算|答应|任务|兑现|取消|作废|违约|完成了吗|碰头|会面|见面|改期|改到|算不算|算数|作数|照旧|改过几次)/],
    ['secret', /(?:秘密|隐瞒|瞒着|知情|知道|真相|揭晓|坦白|偷听|蒙在鼓里)/],
];

const BELIEF_SUBJECT_RE = /([\u4e00-\u9fa5A-Za-z]{2,8}?)(?:现在|目前|如今|还|到底|究竟|是否|是不是|有没|有没有)?(?:知不知道|知道吗|是否知情|知情|知道|以为|误以为|相信|觉得|怀疑|被瞒|蒙在鼓里)/;
const BELIEF_SUBJECT_STOP = new Set([
    '现在', '目前', '如今', '到底', '究竟', '大家', '众人', '别人', '有人', '谁都', '我们', '你们', '他们', '她们',
    '到底谁', '究竟谁', '还有谁', '有没有', '是不是', '真的', '其实', '后来', '之前', '当初', '现在还', '请问',
]);

export function analyzeTemporalQueryIntent(queryText = '', { recentContext = '', scopedFacts = null, perspective = null } = {}) {
    const q = String(queryText || '').trim();
    const scores = {
        [QUERY_INTENTS.CURRENT_STATE]: 0,
        [QUERY_INTENTS.ORIGIN_STATE]: 0,
        [QUERY_INTENTS.INTERMEDIATE_STATE]: 0,
        [QUERY_INTENTS.HISTORICAL_TIME]: 0,
        [QUERY_INTENTS.STATE_TRANSITION]: 0,
        [QUERY_INTENTS.CAUSE]: 0,
        [QUERY_INTENTS.COMPARISON]: 0,
        [QUERY_INTENTS.WHO_KNOWS_WHAT]: 0,
        [QUERY_INTENTS.FACT_CORRECTION]: 0,
        [QUERY_INTENTS.NORMAL_RP]: 0.15,
    };

    if (CURRENT_CUE_RE.test(q)) scores[QUERY_INTENTS.CURRENT_STATE] += 1.0;
    if (ORIGIN_CUE_RE.test(q)) scores[QUERY_INTENTS.ORIGIN_STATE] += 1.15;
    if (MIDDLE_CUE_RE.test(q)) scores[QUERY_INTENTS.INTERMEDIATE_STATE] += 1.35;
    if (HISTORICAL_TIME_CUE_RE.test(q)) scores[QUERY_INTENTS.HISTORICAL_TIME] += 1.1;
    if (TRANSITION_CUE_RE.test(q)) scores[QUERY_INTENTS.STATE_TRANSITION] += 1.4;
    if (CAUSE_CUE_RE.test(q)) scores[QUERY_INTENTS.CAUSE] += 1.3;
    if (COMPARISON_CUE_RE.test(q)) scores[QUERY_INTENTS.COMPARISON] += 1.25;
    if (WHO_KNOWS_CUE_RE.test(q)) scores[QUERY_INTENTS.WHO_KNOWS_WHAT] += 1.2;
    if (FACT_CORRECTION_CUE_RE.test(q)) scores[QUERY_INTENTS.FACT_CORRECTION] += 1.15;

    // Disambiguate compound questions:
    // - "最初是谁的，现在在谁手里？" / "最初是谁借给我的，最后下落如何？" -> comparison / transition
    if (scores[QUERY_INTENTS.ORIGIN_STATE] > 0 && scores[QUERY_INTENTS.CURRENT_STATE] > 0) {
        scores[QUERY_INTENTS.COMPARISON] += 1.35;
        scores[QUERY_INTENTS.STATE_TRANSITION] += 0.5;
    }
    // - "转赠给了谁，最后丢在哪里？" -> transition/comparison covering both middle & final
    if (scores[QUERY_INTENTS.INTERMEDIATE_STATE] > 0 && scores[QUERY_INTENTS.CURRENT_STATE] > 0 && /(?:最后|最终|现在)/.test(q)) {
        scores[QUERY_INTENTS.STATE_TRANSITION] += 0.9;
    }
    // - "第3天时X在谁手里？" -> historical_time outweighs generic "在谁手里" current cue
    if (scores[QUERY_INTENTS.HISTORICAL_TIME] > 0 && !/(?:现在|如今|目前|此刻|眼下|最终|最后)/.test(q)) {
        scores[QUERY_INTENTS.HISTORICAL_TIME] += 0.55;
        scores[QUERY_INTENTS.CURRENT_STATE] *= 0.4;
    }
    // - "为什么会变成现在这样？" -> explicit cause question outweighs generic "现在"
    if (scores[QUERY_INTENTS.CAUSE] > 0 && /(?:为什么|为何|怎么会|因何)/.test(q)) {
        scores[QUERY_INTENTS.CAUSE] += 0.25;
    }
    // - "谁知情 / 以为..." -> who_knows_what
    if (scores[QUERY_INTENTS.WHO_KNOWS_WHAT] > 0 && /(?:以为|误以为|知不知道|知情|隐瞒|瞒着)/.test(q)) {
        scores[QUERY_INTENTS.WHO_KNOWS_WHAT] += 0.35;
    }
    // - Explicit rumor/truth verification questions -> fact_correction
    if (/(?:谣言|传闻|谣传|撒谎|谎言|假话|辟谣|澄清|真相|揭穿|到底是不是)/.test(q)) {
        scores[QUERY_INTENTS.FACT_CORRECTION] += 0.35;
    }
    // - Bare status inquiry ("钥匙呢？", "那枚玉佩下落如何？", "林晚怎么样了？") leans current_state,
    //   EXCEPT verbatim inscription/quote inquiries ("里面刻的是什么？", "她原话怎么说的？") which ask for a specific detail, not latest status!
    const isVerbatimDetailQuery = /(?:原话|怎么说的|怎么说来着|复述|一字不差|里面刻的是什么|刻的是什么|刻着什么|刻了什么字|刻的什么|写的是什么|写着什么|写了什么字|原文(?:是|怎么)|\b(?:exact words|engraved inside|what did .* say)\b)/i.test(q);
    if (!isVerbatimDetailQuery && /[？?]$|呢[？?]?$|吗[？?]?$|怎么样|如何|去哪|在哪|归谁|在谁/.test(q) && scores[QUERY_INTENTS.CURRENT_STATE] === 0
        && scores[QUERY_INTENTS.ORIGIN_STATE] === 0 && scores[QUERY_INTENTS.INTERMEDIATE_STATE] === 0
        && scores[QUERY_INTENTS.HISTORICAL_TIME] === 0 && scores[QUERY_INTENTS.STATE_TRANSITION] === 0) {
        scores[QUERY_INTENTS.CURRENT_STATE] += 0.65;
    }

    const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
    const primaryIntent = ranked[0][1] >= 0.45 ? ranked[0][0] : QUERY_INTENTS.NORMAL_RP;
    const secondaryIntents = ranked
        .slice(1)
        .filter(([, sc]) => sc >= 0.65)
        .map(([k]) => k);

    // Extract explicit story time / floor reference from query
    const extractedTime = extractStoryTimeFromText(q);
    const timeCueMatch = HISTORICAL_TIME_CUE_RE.exec(q);
    const targetStoryTime = extractedTime || (timeCueMatch ? timeCueMatch[0].trim() : '');
    const targetStoryTimeRank = parseStoryTimeRank(targetStoryTime || q);
    const floorRefMatch = /第\s*(\d+)\s*楼/.exec(q);
    const targetFloorRef = floorRefMatch ? Number(floorRefMatch[1]) : null;

    // Extract target entities from scoped fact cards + belief subject
    const targetEntityNames = [];
    const seenNorm = new Set();
    const addEntity = raw => {
        const clean = String(raw || '').trim();
        const norm = normalizeName(clean);
        if (!norm || clean.length < 2 || seenNorm.has(norm)) return;
        seenNorm.add(norm);
        targetEntityNames.push(clean);
    };
    const cards = Array.isArray(scopedFacts?.cards) ? scopedFacts.cards : [];
    const qLower = q.toLowerCase();
    for (const card of cards) {
        if (!card || card.kind === 'note' || !card.name) continue;
        const names = [card.name, ...(Array.isArray(card.aliases) ? card.aliases : [])];
        if (names.some(n => String(n || '').trim().length >= 2 && qLower.includes(String(n).trim().toLowerCase()))) {
            addEntity(card.name);
        }
    }

    // Target attribute hints
    const targetAttributeHints = [];
    for (const [attr, re] of ATTR_HINT_PATTERNS) {
        if (re.test(q)) targetAttributeHints.push(attr);
    }

    // Belief subject (e.g., "林晚知道吗？" -> "林晚")
    let targetBeliefSubject = '';
    const bm = BELIEF_SUBJECT_RE.exec(q);
    if (bm && bm[1]) {
        const cand = bm[1].replace(/^(?:请问|那|那么|其实|所以|但是|可是|现在|如今|目前)/, '').trim();
        if (cand.length >= 2 && !BELIEF_SUBJECT_STOP.has(cand)) {
            // Prefer exact match with known person card if substring matches
            const personCard = cards.find(c => c && c.kind === 'person'
                && [c.name, ...(c.aliases || [])].some(n => n && cand.includes(n)));
            targetBeliefSubject = personCard ? personCard.name : cand;
        }
    }
    if (!targetBeliefSubject && scores[QUERY_INTENTS.WHO_KNOWS_WHAT] > 0) {
        for (const card of cards) {
            if (card?.kind !== 'person') continue;
            if ([card.name, ...(card.aliases || [])].some(n => n && qLower.includes(String(n).toLowerCase()))) {
                targetBeliefSubject = card.name;
                break;
            }
        }
    }

    const perspectiveCharacter = String(perspective?.character || '').trim();
    const perspectiveMode = perspective?.mode === 'character' && perspectiveCharacter ? 'character' : 'omniscient';
    const asksAboutRumor = ASKS_ABOUT_RUMOR_CONTENT_RE.test(q);

    return {
        primaryIntent,
        secondaryIntents,
        scores,
        asksAboutRumor,
        asksAboutOrigin: primaryIntent === QUERY_INTENTS.ORIGIN_STATE || secondaryIntents.includes(QUERY_INTENTS.ORIGIN_STATE),
        asksAboutMiddle: primaryIntent === QUERY_INTENTS.INTERMEDIATE_STATE || secondaryIntents.includes(QUERY_INTENTS.INTERMEDIATE_STATE),
        asksAboutCause: primaryIntent === QUERY_INTENTS.CAUSE || secondaryIntents.includes(QUERY_INTENTS.CAUSE),
        asksAboutCurrent: primaryIntent === QUERY_INTENTS.CURRENT_STATE || secondaryIntents.includes(QUERY_INTENTS.CURRENT_STATE),
        asksAboutTransition: primaryIntent === QUERY_INTENTS.STATE_TRANSITION || primaryIntent === QUERY_INTENTS.COMPARISON || secondaryIntents.includes(QUERY_INTENTS.STATE_TRANSITION),
        asksAboutHistory: primaryIntent === QUERY_INTENTS.HISTORICAL_TIME || secondaryIntents.includes(QUERY_INTENTS.HISTORICAL_TIME),
        asksAboutBelief: primaryIntent === QUERY_INTENTS.WHO_KNOWS_WHAT || secondaryIntents.includes(QUERY_INTENTS.WHO_KNOWS_WHAT),
        asksAboutTruth: primaryIntent === QUERY_INTENTS.FACT_CORRECTION || secondaryIntents.includes(QUERY_INTENTS.FACT_CORRECTION),
        targetStoryTime,
        targetStoryTimeRank,
        targetFloorRef,
        targetEntityNames,
        targetAttributeHints,
        targetBeliefSubject,
        perspectiveMode,
        perspectiveCharacter,
        hasRecentContext: Boolean(String(recentContext || '').trim()),
    };
}

/**
 * Phase 5B: Structured Memory Expression & Temporal/Source Boundaries.
 *
 * Design principles:
 * - Build provenance-bearing structured memory items FIRST, then serialize concisely.
 * - Clearly distinguish current scene, ongoing facts, past experiences (summaries),
 *   historical verbatim excerpts, and open/pending matters; omit empty categories.
 * - Wrap historical verbatim excerpts in explicit start/end boundaries (`<history_excerpt>`)
 *   with 100% lossless escaping of pseudo-closing tags and frame markers (never mutating chat).
 * - Separate event occurrence time, recollection/flashback time, and current time;
 *   never derive days from floor counts; never let historical frames overwrite current scene.
 * - Never package summaries as direct verbatim quotes; never expose internal scoring numbers
 *   (`重排`/`相似度`) or internal `AM` identifiers to the generation model.
 * - Atomic clipping guard: never leave an unclosed tag or strip temporal/source qualifiers.
 * - Supports clean `'legacy'` mode for dev/test A/B comparison & rollback (without ever
 *   weakening Phase 5C POV or timeline isolation).
 *
 * Pure module: no DOM, no host, no persistence, 0 LLM requests, zero regex lookbehinds.
 */

export const EXPRESSION_MODES = Object.freeze({
    STRUCTURED: 'structured',
    LEGACY: 'legacy',
});

export const MEMORY_ITEM_CATEGORIES = Object.freeze({
    CURRENT_SCENE: 'current_scene',
    ONGOING_FACT: 'ongoing_fact',
    PAST_EXPERIENCE: 'past_experience',
    VERBATIM_EXCERPT: 'verbatim_excerpt',
    OPEN_MATTER: 'open_matter',
});

export const HISTORY_EXCERPT_OPEN = '<history_excerpt>';
export const HISTORY_EXCERPT_CLOSE = '</history_excerpt>';
export const XML_MEMORY_OPEN = '<剧情记忆>';
export const XML_MEMORY_CLOSE = '</剧情记忆>';
export const XML_CURRENT_SCENE_OPEN = '<当前场景>';
export const XML_CURRENT_SCENE_CLOSE = '</当前场景>';
export const XML_ONGOING_FACTS_OPEN = '<持续事实>';
export const XML_ONGOING_FACTS_CLOSE = '</持续事实>';
export const XML_RELATED_EXP_OPEN = '<相关经历>';
export const XML_RELATED_EXP_CLOSE = '</相关经历>';
export const XML_HISTORY_RAW_OPEN = '<历史原文>';
export const XML_HISTORY_RAW_CLOSE = '</历史原文>';
export const XML_OPEN_MATTERS_OPEN = '<未决事项>';
export const XML_OPEN_MATTERS_CLOSE = '</未决事项>';
export const HISTORY_RAW_INTRO = '以下为过去场景的原始记录，保留当时的叙述、人物对话、行为与情境。';
export const VECTOR_SECTION_HEADING = '## 向量召回记忆\n';
export const AMBIGUITY_GUARD_LINE = '（以下存在多条可能相关的历史记录，未能唯一对应，人物可按自身所知自然确认，无需强行下结论。）\n';

const STRUCTURAL_XML_TAG_NAMES = '(?:history_excerpt|剧情记忆|当前场景|持续事实|相关经历|历史原文|未决事项)';
const ESCAPED_STRUCTURAL_XML_RE = new RegExp(`&((?:amp;)*)lt;(\\/?${STRUCTURAL_XML_TAG_NAMES}(?=[\\s>/]|$))`, 'gi');
const RAW_STRUCTURAL_XML_RE = new RegExp(`<(\\/?${STRUCTURAL_XML_TAG_NAMES}(?=[\\s>/]|$))`, 'gi');
const UNESCAPE_STRUCTURAL_XML_RE = new RegExp(`&lt;(\\/?${STRUCTURAL_XML_TAG_NAMES}(?=[\\s>/]|$))`, 'gi');
const UNESCAPE_AMP_STRUCTURAL_XML_RE = new RegExp(`&((?:amp;)*)amp;lt;(\\/?${STRUCTURAL_XML_TAG_NAMES}(?=[\\s>/]|$))`, 'gi');

const FLASHBACK_CONTENT_RE = /(?:回忆起?|回想起?|想起(?:当年|从前|过去|去年|前年|昔日|曾经|那年|那晚|那天|往事)|翻出[^，,。！？!?]{0,12}(?:旧信|旧日记)|(?:旧信|旧日记)(?:中|里)(?:写着|记着)|多年前|三年前|五年前|十年前|回忆中|回忆里|倒叙|\b(?:flashback|remembered\s+when|recalled\s+how)\b)/i;
const PRESENT_ACTION_ANCHOR_RE = /(?:此刻|眼下|如今已|后来已|实际已|所以今天|随即|当即|单膝跪地|向[^，,。！？!?\n]{1,6}求婚|当场|今天决定|亲手把|亲手递)/;
const DREAM_CONTENT_RE = /(?:做了?(?:一个|个|场)?(?:噩梦|美梦|怪梦|长梦|梦)|梦里|梦中|梦境|惊醒后发现|从梦中惊醒|原来是一场梦|南柯一梦|\b(?:nightmare|in\s+a\s+dream|woke\s+up\s+from\s+a\s+dream)\b)/i;
const JOKE_OR_PLAY_RE = /(?:开玩笑(?:说|道)?|纯属戏言|只是戏言|戏言|玩笑话|逗(?:他|她|你)玩|戏中戏|排演时[^，,。！？!?\n]{0,16}假装|台词里假装|在舞台上假装|假装背叛|笑作一团|\b(?:just\s+joking|kidding|play-within-a-play)\b)/i;
const PLAN_UNCONFIRMED_RE = /(?:原计划|原本打算|打算(?:刻|送|去|买|给|交|藏|换)|准备(?:刻|送|去|买|给|交|藏|换|明天|明日|次日|之后)|计划(?:要|把|将|刻|送|去|在)|约定(?:明天|明日|次日|日后|之后|满月前|月底前)|承诺(?:日后|以后|会|将|一定)|答应(?:明天|明日|日后|以后|会|将)|\b(?:planned\s+to|intended\s+to|promised\s+to)\b)/i;
const PLAN_EXECUTED_OR_CANCELLED_RE = /(?:已经(?:刻|送|完成|兑现|归还|交付|取消|作废)|最后(?:实刻|实际|改刻|改为|只刻|取消|放弃)|实际(?:刻了|改刻|改为|去|交|送)|如约|按约|兑现(?:了)?|履行(?:了)?|取消(?:了)?|作废|毁约|没去成|改成了)/i;
const RUMOR_OR_SPEC_RE = /(?:【(?:推测|传闻)】|传闻|谣传|谣言|传言|未经证实|尚未证实|坊间传|道听途说|纯粹猜测|只是推测|疑似(?:被|遭|为|是))/;
const HEARSAY_CLAIM_RE = /(?:【自述】|口口声声|转述|听人说|听别人说|据[^，,。！？!?\n]{1,6}声称)/;
const REFUTED_RE = /(?:已被反驳|已被澄清|纯属谣言|子虚乌有|绝无此事|已推翻|证伪)/;
const DISPUTED_RE = /(?:存在争议|存在分歧|说法不一|尚未证实谁对)/;
const OPEN_MATTER_RE = /(?:未回收伏笔|未解|待办|尚未兑现|约定|承诺|期限|截止|待查|未了)/;
const EXPLICIT_TIME_IN_TITLE_RE = /(?:第[一二三四五六七八九十百千0-9]+[天日夜周月年]|(?:1\d|20)\d{2}年\d{1,2}月\d{1,2}日(?:\s*\d{1,2}:\d{2})?|(?:正|二|三|四|五|六|七|八|九|十|冬|腊|\d{1,2})月(?:初[一二三四五六七八九十]|十[一二三四五六七八九]|廿[一二三四五六七八九]?|三十|\d{1,2}[日号])|清明|谷雨|立春|立夏|立秋|立冬|夏至|冬至|中秋|除夕|初春|深秋|寒冬|盛夏|次日|翌日|当晚|清晨|午后|傍晚|深夜)/;
const INTERNAL_AM_ID_RE = /\bAM[-_#]?\d+\b/g;

const VERBATIM_FRAGMENT_AFTER_RE = /(?:后半句|下半句|下一句|后面那句|后半段)/;
const VERBATIM_FRAGMENT_BEFORE_RE = /(?:前半句|上一句|前面那句|前半段)/;
const VERBATIM_GENERIC_ANCHOR_RE = /^(?:那句话|这句话|那句|这句|原话|原句|原文|当时|原来|刚才|上次|之前|他|她|我|你|他们|她们|我们|你们|它|这个|那个)$/;
const VERBATIM_STRICT_ASK_RE = /(?:原话|原句|一字不差|逐字|后半句|下半句|下一句|前面那句|后面那句|前半句|上一句|整句话|全句|那句原话|\b(?:exact\s+words|full\s+quote|second\s+half)\b)/i;
const DIRECT_QUOTE_OR_SPEECH_RE = /[「『“"][^「」『』“”"\n]{2,}[」』”"]|"[^"\n]{3,}"|(?:说道|说|问|答|道|喊道|低声道|轻声道|叮嘱道|嘱咐道|写着|写道|写下|刻着|刻道|刻有|字条|纸条)[：:]\s*[^\n。！？!?]{2,}/;

const ATTRIB_PLACE_OR_MOD_SUFFIX_RE = /(?:广场|集市|码头|书社|茶馆|灯塔|医院|学校|车站|修理铺|事务所|办公室|实验室|研究所|委员会|俱乐部|科考队|小队|公会|商行|客栈|酒馆|茶楼|书院|别院|剧社|公园|大街|小巷|北堤|南巷|旧站|老站|城东|城西|城南|城北|村口|门口|里面|外面|上面|下面|前面|后面|旁边|附近|左右|之间|之后|之前|以前|以后|时候|时间|地点|地方|[铺店坊巷街馆楼阁院堂寺庙谷镇村厂社局署行府])$/;
const ATTRIB_NON_PERSON_RE = /^(?:原来|以前|之前|当初|当年|当时|目前|现在|如今|后来|最后|最近|刚才|刚刚|今天|昨天|明天|大家|众人|有人|别人|自己|我们|你们|他们|她们|那个|这个|哪个|什么|怎么|所有|全部|其他|另外|一直|曾经|已经|真的|确实|那件|那把|那枚|那块|那只|那张|那封|那份|小贩|孩子|掌柜|老板|伙计|路人|老人|少年|少女|女子|男子|夫人|先生|姑娘|老师|医生|师傅|店员|门卫|警卫|侍者|仆人|车夫|船夫|水手|士兵|守卫)$/;
const ATTRIB_OBJECT_STOP_RE = /^(?:东西|事情|地方|时候|样子|名字|话|原话|原文|消息|地址|时间|日期|结果|真相|原因|理由|问题|打算|计划|主意|反应|表情|声音|背影|心情|态度|习惯|关系|秘密|约定|承诺)$/;

function stripPunctAndEllipsis(text = '') {
    return String(text || '').replace(/[\s…\.·,，。！？!?；;：:、"'「」『』“”（）()\[\]【】—\-~～]/g, '').trim();
}

function isLiveVerbatimHit(hit) {
    return Boolean(
        hit
        && !hit.isDerivedStateChain
        && !hit.isSavedSummary
        && !hit.isFactMilestone
        && !hit.isEventProjection
        && (hit.recallTier === 'full' || hit.isSceneReadback === true),
    );
}

function extractVerbatimFragmentQuery(queryText = '', quotedSnippets = []) {
    const raw = String(queryText || '').trim();
    if (!raw) return null;
    const asksAfter = VERBATIM_FRAGMENT_AFTER_RE.test(raw);
    const asksBefore = !asksAfter && VERBATIM_FRAGMENT_BEFORE_RE.test(raw);
    if (!asksAfter && !asksBefore) return null;
    const direction = asksAfter ? 'after' : 'before';
    const dirLabel = asksAfter ? '后半句' : '前半句';

    // 1. Quoted anchor inside query ("「雾散以前」的后半句是什么？")
    for (const q of (Array.isArray(quotedSnippets) ? quotedSnippets : [])) {
        const cleanQ = String(q || '').replace(/[…\.·,，。！？!?\s]+$/g, '').trim();
        if (cleanQ.length >= 2 && !VERBATIM_GENERIC_ANCHOR_RE.test(cleanQ)) {
            return { anchor: cleanQ, direction, dirLabel };
        }
    }
    // 2. Leading unquoted clause before comma/particle + 后半句/前半句 ("雾散以前，后半句是什么？" / "陆沉说钟声停下前，后半句是什么？")
    const m = raw.match(/^(?:请问|那句|当时说的|原话里|原句里|还记得|关于)?\s*[「『“"]?([^，,。！？!?\n「」『』“”"]{2,28})[」』”"]?[，,、\s]*(?:的)?(?:后半句|下半句|下一句|后面那句|后半段|前半句|上一句|前面那句|前半段)/);
    if (m && m[1]) {
        const cleanAnchor = String(m[1])
            .replace(/^(?:请问|还记得|记不记得|你记得|关于|那句|这句|当时|当年|那天|那晚|之前|原来|此前)+/, '')
            .replace(/^[\u4e00-\u9fff]{1,4}(?:当时|当年|那天|那晚|此前|之前|临走前|临别时|轻声|低声|压低声音|曾|曾经)*(?:说的|说过的|说过|说|问的|问过|问|讲的|讲过|讲|道的|道|叮嘱的|叮嘱过|叮嘱|嘱咐的|嘱咐过|嘱咐|留下的|留下|写的|写过|写|念的|念过|念|提过的|提过)(?:的|那句|这句|一句)?/, '')
            .replace(/^(?:请问|那句|这句|当时|原来|记得|关于|原话里|原句里)+/, '')
            .replace(/[…\.·\s]+$/g, '')
            .trim();
        if (cleanAnchor.length >= 2 && !VERBATIM_GENERIC_ANCHOR_RE.test(cleanAnchor)) {
            return { anchor: cleanAnchor, direction, dirLabel };
        }
    }
    return null;
}

export function hasDirectQuoteOrSpeech(text = '') {
    return DIRECT_QUOTE_OR_SPEECH_RE.test(String(text || ''));
}

/**
 * Checks whether a summary/milestone text overlaps a verbatim quote anchor either verbatim
 * or via synonym/abbreviated paraphrase (e.g. anchor "钟声停下前" vs summary "钟声停前").
 */
export function matchesVerbatimAnchorText(text = '', anchor = '') {
    const src = String(text || '');
    const anc = String(anchor || '').trim();
    if (!src || !anc || anc.length < 2) return false;
    if (src.includes(anc)) return true;
    const cleanAnc = anc.replace(/[\s\p{P}\p{S}]/gu, '');
    if (cleanAnc.length < 3) return false;
    const bigrams = [];
    for (let i = 0; i <= cleanAnc.length - 2; i += 1) {
        const bg = cleanAnc.slice(i, i + 2);
        if (!bigrams.includes(bg)) bigrams.push(bg);
    }
    if (bigrams.length < 2) return false;
    let hits = 0;
    for (const bg of bigrams) {
        if (src.includes(bg)) hits += 1;
    }
    return hits >= 2 || (cleanAnc.length >= 4 && hits >= 1 && src.includes(cleanAnc[cleanAnc.length - 1]) && src.includes(cleanAnc.slice(0, 2)));
}

function collectHitFloors(list = []) {
    const floors = new Set();
    for (const hit of Array.isArray(list) ? list : []) {
        if (!hit) continue;
        if (Number.isInteger(Number(hit.messageId)) && Number(hit.messageId) >= 0) {
            floors.add(Number(hit.messageId));
        }
        for (const fl of (Array.isArray(hit.sourceFloors) ? hit.sourceFloors : [])) {
            if (Number.isInteger(Number(fl)) && Number(fl) >= 0) floors.add(Number(fl));
        }
        for (const fl of (Array.isArray(hit.sourceMessageIds) ? hit.sourceMessageIds : [])) {
            if (Number.isInteger(Number(fl)) && Number(fl) >= 0) floors.add(Number(fl));
        }
        if (Number.isInteger(Number(hit.sourceStart)) && Number.isInteger(Number(hit.sourceEnd))) {
            const st = Number(hit.sourceStart), en = Number(hit.sourceEnd);
            if (st >= 0 && en >= st && en - st <= 24) {
                for (let fl = st; fl <= en; fl += 1) floors.add(fl);
            }
        }
    }
    return floors;
}

function hasSubstantiveFragmentContinuation(text = '', anchor = '', direction = 'after') {
    const src = String(text || '');
    if (!src || !anchor) return false;
    let fromIdx = 0;
    while (fromIdx < src.length) {
        const idx = src.indexOf(anchor, fromIdx);
        if (idx < 0) break;
        fromIdx = idx + anchor.length;
        // Check if anchor sits inside a quote block first
        const beforeSlice = src.slice(Math.max(0, idx - 80), idx);
        const afterSlice = src.slice(idx + anchor.length, idx + anchor.length + 120);
        if (direction === 'after') {
            const stopMatch = afterSlice.match(/[」』”"。\n！？!?]/);
            const segment = stopMatch ? afterSlice.slice(0, stopMatch.index) : afterSlice.slice(0, 60);
            const cleaned = stripPunctAndEllipsis(segment);
            if (cleaned.length >= 2) return true;
        } else {
            const rev = beforeSlice.split('').reverse().join('');
            const stopMatch = rev.match(/[「『“"。\n！？!?]/);
            const segment = stopMatch ? beforeSlice.slice(beforeSlice.length - stopMatch.index) : beforeSlice.slice(-60);
            const cleaned = stripPunctAndEllipsis(segment);
            if (cleaned.length >= 2) return true;
        }
    }
    return false;
}

/**
 * Phase C (C-02): Verifies whether a verbatim quote request is backed by live unmodified prose.
 * - NEVER accepts a saved summary, state chain, or milestone as a verbatim quote.
 * - Detects edited/truncated quotes (e.g. "“雾散以前……”" missing its second half) and emits an
 *   explicit `无可靠原句` notice + identifies floors whose stale summaries must not masquerade as verbatim.
 */
export function verifyVerbatimQuoteEvidence({ queryText = '', hits = [], quotedSnippets = [] } = {}) {
    const raw = String(queryText || '').trim();
    const list = Array.isArray(hits) ? hits.filter(Boolean) : [];
    const frag = extractVerbatimFragmentQuery(raw, quotedSnippets);
    const verbatimHits = list.filter(isLiveVerbatimHit);

    if (frag) {
        const { anchor, direction, dirLabel } = frag;
        let foundAnchorInVerbatim = false;
        let verified = false;
        const anchorFloors = new Set();
        for (const hit of verbatimHits) {
            const text = String(hit.text || '');
            if (!text.includes(anchor)) continue;
            foundAnchorInVerbatim = true;
            for (const fl of collectHitFloors([hit])) anchorFloors.add(fl);
            if (hasSubstantiveFragmentContinuation(text, anchor, direction)) {
                verified = true;
                break;
            }
        }
        if (verified) {
            return { checked: true, verified: true, anchor, notice: '', staleSummaryFloors: [] };
        }
        // Include floors of ALL retrieved hits (including swiped live prose and non-verbatim summaries/milestones)
        // so stale summaries & milestones on edited/swiped floors are blocked from resurrecting deleted wording.
        for (const fl of collectHitFloors(list)) anchorFloors.add(fl);
        const foundAnchorInSummary = list.some(h => !isLiveVerbatimHit(h) && matchesVerbatimAnchorText(h.text || '', anchor));
        if (foundAnchorInVerbatim) {
            return {
                checked: true,
                verified: false,
                anchor,
                notice: `【原话核验】现存历史原文中仅保留「${anchor}……」片段，缺少可核实的${dirLabel}，当前无可靠原句，请如实说明无可靠原句，切勿凭空补全或借用旧摘要冒充原话。`,
                staleSummaryFloors: [...anchorFloors],
            };
        }
        if (foundAnchorInSummary) {
            return {
                checked: true,
                verified: false,
                anchor,
                notice: `【原话核验】现存历史原文中未找到「${anchor}」的可靠${dirLabel}（仅有旧摘要记录），当前无可靠原句，切勿将摘要改写为原话。`,
                staleSummaryFloors: [...anchorFloors],
            };
        }
        return {
            checked: true,
            verified: false,
            anchor,
            notice: `【原话核验】现存历史原文中未找到「${anchor}」对应的可靠${dirLabel}，当前无可靠原句，请如实说明无可靠原句，切勿凭空补全或借用旧摘要冒充原话。`,
            staleSummaryFloors: [...anchorFloors],
        };
    }

    // General strict verbatim ask ("原话是什么" / "一字不差"):
    // 1. If we have non-verbatim hits ONLY (zero live prose), summaries are NOT reliable verbatim quotes.
    // 2. If live prose hits exist, verify at least one contains a direct quote or speech record (not e.g.
    //    a swiped version where the character said nothing at all!).
    if (VERBATIM_STRICT_ASK_RE.test(raw) && list.length > 0) {
        if (verbatimHits.length === 0) {
            return {
                checked: true,
                verified: false,
                anchor: '',
                notice: '【原话核验】当前仅检索到历史摘要或转述记录，缺少对应场景的历史原文，无可靠原句，切勿给摘要加上引号冒充原话。',
                staleSummaryFloors: [...collectHitFloors(list)],
            };
        }
        const anyDirectQuote = verbatimHits.some(h => DIRECT_QUOTE_OR_SPEECH_RE.test(String(h.text || '')));
        if (!anyDirectQuote) {
            return {
                checked: true,
                verified: false,
                anchor: '',
                notice: '【原话核验】现存历史原文中未包含可核实的直接对话或原句引述，当前无可靠原句，请如实说明无可靠原句，切勿借用旧摘要冒充原话。',
                staleSummaryFloors: [...collectHitFloors(list)],
            };
        }
    }

    return { checked: false, verified: true, anchor: '', notice: '', staleSummaryFloors: [] };
}

const ATTRIB_ACTION_SYNONYM_MAP = [
    { key: '买', re: /(?:买|购|拍下|花钱买)/ },
    { key: '送', re: /(?:送|赠|转交|交给)/ },
    { key: '写', re: /(?:写|留信|记下|签)/ },
    { key: '刻', re: /(?:刻|雕|印)/ },
    { key: '藏', re: /(?:藏|埋|放进|塞进)/ },
    { key: '捡', re: /(?:捡|拾|发现)/ },
];

function isPlausiblePersonToken(token = '', knownPeopleSet = null, nonPersonCardSet = null) {
    const t = String(token || '').trim();
    if (!t || t.length < 2 || t.length > 4) return false;
    if (nonPersonCardSet && nonPersonCardSet.has(t)) return false;
    if (knownPeopleSet && knownPeopleSet.has(t)) return true;
    if (!/^[\u4e00-\u9fff]{2,3}$/.test(t)) return false;
    if (ATTRIB_NON_PERSON_RE.test(t) || ATTRIB_PLACE_OR_MOD_SUFFIX_RE.test(t)) return false;
    return true;
}

/**
 * Phase C (C-03): Detects false-attribution premises like "许晴的银哨是在哪儿买的？" when verified
 * historical evidence shows the object belongs to / was acted on by another person ("沈桥") and NOT
 * the queried person ("许晴"). Purely evidence-grounded, zero hardcoded names or items.
 */
export function detectPremiseAttributionCorrection({
    queryText = '',
    hits = [],
    knownPeople = [],
    nonPersonNames = [],
} = {}) {
    const raw = String(queryText || '').trim();
    const list = Array.isArray(hits) ? hits.filter(Boolean) : [];
    if (!raw || !list.length) return { detected: false, notice: '' };

    const knownPeopleSet = new Set((Array.isArray(knownPeople) ? knownPeople : []).map(n => String(n || '').trim()).filter(Boolean));
    const nonPersonCardSet = new Set((Array.isArray(nonPersonNames) ? nonPersonNames : []).map(n => String(n || '').trim()).filter(Boolean));

    // Match "<Person>的<Object>" paired with a question/provenance/action query
    const m = raw.match(/([\u4e00-\u9fff]{2,4})的(?:那[个件把枚块只张封份条串]?|这[个件把枚块只张封份条串]?)?([\u4e00-\u9fff]{2,6}?)(?=是在|在|被|由|有|吗|呢|怎么|哪|什么|谁|买|购|送|赠|写|刻|藏|留|给|收|放|从|落|归|到|[？?。！!，,\s]|$)/);
    if (!m) return { detected: false, notice: '' };
    const queriedPerson = String(m[1] || '').trim();
    const objectName = String(m[2] || '').trim();
    if (!objectName || objectName.length < 2 || ATTRIB_OBJECT_STOP_RE.test(objectName)) {
        return { detected: false, notice: '' };
    }
    if (!isPlausiblePersonToken(queriedPerson, knownPeopleSet, nonPersonCardSet)) {
        return { detected: false, notice: '' };
    }
    // Determine optional action cue in query (e.g. "买" in "是在哪儿买的")
    const restAfterObj = raw.slice((m.index || 0) + m[0].length);
    const matchedAction = ATTRIB_ACTION_SYNONYM_MAP.find(a => a.re.test(restAfterObj)) || null;

    // Inspect reliable evidence hits (live verbatim or state-chain; skip refuted/rumor/dream)
    const reliableHits = list.filter(h => {
        if (!h || !String(h.text || '').includes(objectName)) return false;
        const role = String(h.temporalRole || '');
        if (role === 'refuted' || role === 'rumor') return false;
        return isLiveVerbatimHit(h) || Boolean(h.isDerivedStateChain);
    });
    if (!reliableHits.length) return { detected: false, notice: '' };

    const objSentences = [];
    for (const hit of reliableHits) {
        const sents = String(hit.text || '').split(/[。！？!?\n]+/).map(s => s.trim()).filter(Boolean);
        for (const s of sents) {
            if (s.includes(objectName)) objSentences.push({ text: s, hit });
        }
    }
    if (!objSentences.length) return { detected: false, notice: '' };

    const actionSentences = matchedAction
        ? objSentences.filter(s => matchedAction.re.test(s.text))
        : [];
    const targetSentences = actionSentences.length ? actionSentences : objSentences;

    // Check whether queriedPerson is affirmatively confirmed as performing the asked action,
    // vs merely being a confirmed later gift/transfer recipient/holder while another actor performed the action!
    const negatedQueriedRe = new RegExp(`(?:不是|并非|并非是|而非|不是由)${escapeRegExpLiteral(queriedPerson)}`);
    const recipientHolderRe = new RegExp(`(?:(?:送给|赠给|转赠给?|转交给|交给|归|属于|留给|递给)[^，,。！？!?\\n]{0,6}${escapeRegExpLiteral(queriedPerson)}|${escapeRegExpLiteral(queriedPerson)}(?:持有|保管|收着|收下))`);
    const queriedIsConfirmedHolder = objSentences.some(({ text }) =>
        recipientHolderRe.test(text) && !negatedQueriedRe.test(text),
    );
    const queriedPerformedAction = targetSentences.some(({ text }) => {
        if (!text.includes(queriedPerson) || negatedQueriedRe.test(text)) return false;
        if (!matchedAction) return true;
        const clauses = text.split(/[，,；;]+/).map(c => c.replace(/^[^\n：:]{1,12}[：:]\s*/, '').trim()).filter(Boolean);
        return clauses.some(clause => {
            if (!matchedAction.re.test(clause)) return false;
            const qpIdx = clause.indexOf(queriedPerson);
            const actMatch = clause.match(matchedAction.re);
            return qpIdx >= 0 && actMatch && qpIdx < (actMatch.index ?? Infinity);
        });
    });
    if (queriedPerformedAction) return { detected: false, notice: '' };

    // Extract actual person from matching evidence sentence
    let actualPerson = '';
    for (const { text } of targetSentences) {
        // 1. Prefer knownPeople appearing before matchedAction/objectName
        const objIdx = text.indexOf(objectName);
        for (const p of knownPeopleSet) {
            if (p === queriedPerson) continue;
            const pIdx = text.indexOf(p);
            if (pIdx >= 0 && (objIdx < 0 || pIdx < objIdx)) {
                actualPerson = p;
                break;
            }
        }
        if (actualPerson) break;
        // 2. Fallback: extract clean 2-3 char Chinese subject before action/preposition verb in the same clause
        const clauses = text.split(/[，,；;]+/).map(c => c.replace(/^[^\n：:]{1,12}[：:]\s*/, '').trim()).filter(Boolean);
        for (const clause of clauses) {
            if (!clause.includes(objectName) && !(matchedAction && matchedAction.re.test(clause))) continue;
            const subjMatch = clause.match(/^(?:后来|随后|次日|当时|那天|当晚|起初|最初|其实|不过|但是|然而|听说)?\s*([\u4e00-\u9fff]{2,3})(?=(?:在|于|从|把|将|买|购|送|赠|写|刻|藏|留|捡|拾|拿|给|向|对|用|请|托|带|收|正|曾|亲手|自己))/);
            if (subjMatch && subjMatch[1] && subjMatch[1] !== queriedPerson) {
                const cand = subjMatch[1].trim();
                if (isPlausiblePersonToken(cand, knownPeopleSet, nonPersonCardSet)) {
                    actualPerson = cand;
                    break;
                }
            }
        }
        if (actualPerson) break;
    }

    if (!actualPerson || actualPerson === queriedPerson) {
        return { detected: false, notice: '' };
    }

    if (queriedIsConfirmedHolder && matchedAction) {
        return {
            detected: true,
            queriedPerson,
            actualPerson,
            objectName,
            clarificationOnly: true,
            notice: `【前提澄清】历史记录显示「${objectName}」虽已归「${queriedPerson}」持有/受赠，但当初${matchedAction.key}下它的是「${actualPerson}」，请依据下列历史原文如实说明来历。`,
        };
    }

    const actionDesc = matchedAction ? `${matchedAction.key}下或涉及` : '涉及';
    return {
        detected: true,
        queriedPerson,
        actualPerson,
        objectName,
        notice: `【前提核验】历史记录显示${actionDesc}「${objectName}」的是「${actualPerson}」（而非「${queriedPerson}」），请依据下列历史原文如实纠正前提，切勿顺着「${queriedPerson}的${objectName}」延续误判。`,
    };
}

export function resolveExpressionMode(configOrState = null) {
    const mode = configOrState?.memoryExpressionMode
        ?? configOrState?.expressionMode
        ?? configOrState?.vectorMemory?.memoryExpressionMode;
    return mode === EXPRESSION_MODES.LEGACY ? EXPRESSION_MODES.LEGACY : EXPRESSION_MODES.STRUCTURED;
}

function escapeRegExpLiteral(str = '') {
    return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeCustomMarkers(customMarkers = []) {
    if (!Array.isArray(customMarkers) || !customMarkers.length) return [];
    const seen = new Set();
    const out = [];
    for (const raw of customMarkers) {
        const m = String(raw || '').trim();
        if (!m || m.length < 3 || m === '{{memory}}' || seen.has(m)) continue;
        seen.add(m);
        out.push(m);
    }
    return out;
}

/**
 * 100% lossless escaping for historical excerpt content so pseudo-closing tags,
 * pseudo-section headings, pseudo item headers (`- 来源：`), or custom template delimiters
 * inside historical dialogue/prose can NEVER break out of `<history_excerpt>` or outer memory blocks,
 * without modifying saved chat.
 */
export function escapeHistoryExcerpt(raw = '', { customMarkers = [] } = {}) {
    let text = String(raw || '');
    if (!text) return '';
    // 1. Escape existing entity-like forms of our target markers so unescape is strictly bijective.
    text = text.replace(ESCAPED_STRUCTURAL_XML_RE, '&$1amp;lt;$2');
    text = text.replace(/&((?:amp;)*)#x3010;(剧情剪辑台[：:])/g, '&$1amp;#x3010;$2');
    text = text.replace(/(^|\n)&((?:amp;)*)#x2d;(\s*来源[：:])/g, '$1&$2amp;#x2d;$3');
    text = text.replace(/(^|\n)&((?:amp;)*)#x23;(#\s*(?:向量召回记忆|普通剧情摘要|阶段总结|剧情事实|主线与伏笔))/g, '$1&$2amp;#x23;$3');
    // 2. Neutralize literal opening/closing structural XML tags, outer frame markers, and pseudo section/item lines.
    text = text.replace(RAW_STRUCTURAL_XML_RE, '&lt;$1');
    text = text.replace(/【(剧情剪辑台[：:])/g, '&#x3010;$1');
    text = text.replace(/(^|\n)-(\s*来源[：:])/g, '$1&#x2d;$2');
    text = text.replace(/(^|\n)#(#\s*(?:向量召回记忆|普通剧情摘要|阶段总结|剧情事实|主线与伏笔))/g, '$1&#x23;$2');
    // 3. Neutralize any custom template boundary markers losslessly via first-char hex entity.
    for (const marker of normalizeCustomMarkers(customMarkers)) {
        const firstHex = marker.codePointAt(0).toString(16);
        const tailEsc = escapeRegExpLiteral(marker.slice(1));
        const existingRe = new RegExp(`&((?:amp;)*)#x${firstHex};(${tailEsc})`, 'g');
        text = text.replace(existingRe, `&$1amp;#x${firstHex};$2`);
        const litRe = new RegExp(escapeRegExpLiteral(marker), 'g');
        text = text.replace(litRe, `&#x${firstHex};${marker.slice(1)}`);
    }
    return text;
}

/**
 * Lossless inverse of `escapeHistoryExcerpt`.
 * Invariant: `unescapeHistoryExcerpt(escapeHistoryExcerpt(s, opts), opts) === s` for all strings `s`.
 */
export function unescapeHistoryExcerpt(escaped = '', { customMarkers = [] } = {}) {
    let text = String(escaped || '');
    if (!text) return '';
    for (const marker of [...normalizeCustomMarkers(customMarkers)].reverse()) {
        const firstHex = marker.codePointAt(0).toString(16);
        const tailEsc = escapeRegExpLiteral(marker.slice(1));
        const litRe = new RegExp(`&#x${firstHex};(${tailEsc})`, 'g');
        text = text.replace(litRe, `${marker[0]}$1`);
        const ampRe = new RegExp(`&((?:amp;)*)amp;#x${firstHex};(${tailEsc})`, 'g');
        text = text.replace(ampRe, `&$1#x${firstHex};$2`);
    }
    text = text.replace(UNESCAPE_STRUCTURAL_XML_RE, '<$1');
    text = text.replace(/&#x3010;(剧情剪辑台[：:])/g, '【$1');
    text = text.replace(/(^|\n)&#x2d;(\s*来源[：:])/g, '$1-$2');
    text = text.replace(/(^|\n)&#x23;(#\s*(?:向量召回记忆|普通剧情摘要|阶段总结|剧情事实|主线与伏笔))/g, '$1#$2');
    text = text.replace(UNESCAPE_AMP_STRUCTURAL_XML_RE, '&$1lt;$2');
    text = text.replace(/&((?:amp;)*)amp;#x3010;(剧情剪辑台[：:])/g, '&$1#x3010;$2');
    text = text.replace(/(^|\n)&((?:amp;)*)amp;#x2d;(\s*来源[：:])/g, '$1&$2#x2d;$3');
    text = text.replace(/(^|\n)&((?:amp;)*)amp;#x23;(#\s*(?:向量召回记忆|普通剧情摘要|阶段总结|剧情事实|主线与伏笔))/g, '$1&$2#x23;$3');
    return text;
}

/**
 * Strips internal AM-numbered IDs and redundant internal anchor noise from display titles
 * while preserving explicit dates, scene completeness labels, and user-meaningful titles.
 */
export function sanitizeDisplayTitle(rawTitle = '', fallback = '历史记录') {
    let title = String(rawTitle || '').replace(INTERNAL_AM_ID_RE, '').replace(/\s{2,}/g, ' ').trim();
    // Remove verbose `(锚点 #N)` suffix while keeping `#start-#end` / date / event title intact.
    title = title.replace(/（锚点\s*#\d+）/g, '').trim();
    return title || fallback;
}

/**
 * Extracts explicit in-story time if recorded; NEVER derives days/months from floor numbers.
 */
export function extractExplicitDisplayTime(hit = {}) {
    const direct = String(hit?.storyTime || hit?.time || '').trim();
    if (direct && !/^未知$/.test(direct)) return direct;
    const title = String(hit?.title || '');
    const mTitle = title.match(EXPLICIT_TIME_IN_TITLE_RE);
    if (mTitle) return mTitle[0];
    return '';
}

/**
 * Classifies a recall hit into structured provenance, temporal status, and verbatim eligibility.
 */
export function classifyHitExpressionMeta(hit = {}, options = {}) {
    const wantsVerbatimQuote = Boolean(options?.wantsVerbatimQuote);
    const rawText = String(hit?.text || '');
    const isStateChain = Boolean(hit?.isDerivedStateChain);
    const isSceneMulti = Boolean(hit?.isSceneReadback && Array.isArray(hit?.sourceFloors) && hit.sourceFloors.length > 1);
    const isVerbatim = !isStateChain && !hit?.isSavedSummary && !hit?.isFactMilestone && !hit?.isEventProjection
        && (hit?.recallTier === 'full' || hit?.isSceneReadback === true);
    const isChapter = Boolean(hit?.recallTier === 'event' || (hit?.isSavedSummary && ['stage', 'epic'].includes(hit?.summaryType)));

    let category = MEMORY_ITEM_CATEGORIES.PAST_EXPERIENCE;
    if (hit?.isOpenMatter) category = MEMORY_ITEM_CATEGORIES.OPEN_MATTER;
    else if (isStateChain) category = MEMORY_ITEM_CATEGORIES.ONGOING_FACT;
    else if (isVerbatim) category = MEMORY_ITEM_CATEGORIES.VERBATIM_EXCERPT;
    else if (hit?.isFactMilestone && OPEN_MATTER_RE.test(rawText) && !/已了|已兑现|已完成|已取消|已归还/.test(rawText)) {
        category = MEMORY_ITEM_CATEGORIES.OPEN_MATTER;
    }

    let tierLabel = '摘要';
    if (isStateChain) tierLabel = '状态链摘要';
    else if (isSceneMulti) tierLabel = hit.sceneComplete ? '场景回读·完整' : '场景回读·局部';
    else if (isVerbatim) tierLabel = '历史原文';
    else if (isChapter) tierLabel = '阶段摘要';
    else if (hit?.isFactMilestone) tierLabel = '历程记录';
    else if (hit?.isEventProjection) tierLabel = wantsVerbatimQuote ? '事件摘要·非原话' : '事件摘要';
    else if (wantsVerbatimQuote) tierLabel = '摘要·非原话';

    const temporalTag = String(hit?.temporalTag || '').trim();
    const temporalRole = String(hit?.temporalRole || '').trim();
    const temporalNote = String(hit?.temporalNote || '').trim();

    const unquotedText = rawText.replace(/[「『“"][^「」『』“”"\n]{1,180}[」』”"]/g, ' ');
    let temporalStatus = '';
    if (isStateChain) {
        temporalStatus = '状态演变';
    } else if (temporalTag === '已被反驳' || temporalRole === 'refuted' || REFUTED_RE.test(temporalTag)) {
        temporalStatus = '已被反驳';
    } else if (temporalTag === '状态存在争议' || temporalRole === 'disputed' || DISPUTED_RE.test(temporalTag)) {
        temporalStatus = '存在分歧';
    } else if (DREAM_CONTENT_RE.test(unquotedText)) {
        temporalStatus = '梦境片段，非现实事实';
    } else if (JOKE_OR_PLAY_RE.test(rawText)) {
        temporalStatus = '玩笑/假定，非现实事实';
    } else if (temporalTag === '尚未证实' || temporalRole === 'rumor' || RUMOR_OR_SPEC_RE.test(unquotedText)) {
        temporalStatus = '未证实';
    } else if (temporalTag === '角色认知' || temporalRole === 'belief' || HEARSAY_CLAIM_RE.test(unquotedText)) {
        temporalStatus = '角色转述';
    } else if (temporalTag === '已失效' || temporalRole === 'invalidated') {
        temporalStatus = '已失效';
    } else if (FLASHBACK_CONTENT_RE.test(unquotedText) && !PRESENT_ACTION_ANCHOR_RE.test(rawText)) {
        temporalStatus = '回忆片段，非当前状态';
    } else if (PLAN_UNCONFIRMED_RE.test(unquotedText) && !PLAN_EXECUTED_OR_CANCELLED_RE.test(rawText)) {
        temporalStatus = '当时计划，未确认落实';
    } else if (temporalTag === '历史状态' || temporalRole === 'historical' || temporalRole === 'origin' || temporalRole === 'intermediate') {
        temporalStatus = '此前状态，已更新';
    } else if (temporalTag === '当前有效' || temporalRole === 'current') {
        temporalStatus = '当前有效';
    } else if (isVerbatim) {
        temporalStatus = '此前情境';
    } else if (!extractExplicitDisplayTime(hit)) {
        temporalStatus = '此前';
    }

    const explicitTime = extractExplicitDisplayTime(hit);
    const sourceFloors = Array.isArray(hit?.sourceFloors) && hit.sourceFloors.length
        ? hit.sourceFloors.filter(Number.isInteger)
        : (Number.isInteger(Number(hit?.messageId)) && Number(hit.messageId) < Number.MAX_SAFE_INTEGER
            ? [Number(hit.messageId)]
            : []);

    const sourceTitle = sanitizeDisplayTitle(
        hit?.title,
        explicitTime ? `${explicitTime} 剧情记录` : '此前剧情记录',
    );

    // Compact temporal note only if it carries distinct information beyond the header tag.
    let compactNote = '';
    if (temporalNote && !isStateChain) {
        const redundant = temporalNote === '历史旧状态'
            || temporalNote === temporalStatus
            || temporalNote === temporalTag;
        if (!redundant) {
            compactNote = temporalNote.replace(INTERNAL_AM_ID_RE, '').trim();
        }
    }

    return {
        category,
        tierLabel,
        temporalStatus,
        explicitTime,
        timeLabel: explicitTime || '此前',
        isVerbatim,
        isStateChain,
        isSceneMulti,
        sourceTitle,
        sourceFloors,
        compactNote,
    };
}

/**
 * Builds structured, provenance-bearing memory items from raw recall hits before serialization.
 */
export function buildStructuredMemoryItems(hits = [], options = {}) {
    if (!Array.isArray(hits) || !hits.length) return [];
    return hits.filter(Boolean).map(hit => {
        const meta = classifyHitExpressionMeta(hit, options);
        return {
            id: String(hit.id || ''),
            memoryHash: String(hit.memoryHash || ''),
            sourceGroup: String(hit.sourceGroup || ''),
            ...meta,
            rawText: String(hit.text || '').trim(),
            hit,
        };
    });
}

export function formatStructuredHitHeader(item) {
    const tags = [item.tierLabel];
    if (item.isVerbatim && item.isSceneMulti) {
        tags.push('历史原文');
    }
    if (item.temporalStatus) {
        tags.push(item.temporalStatus);
    } else if (!item.isStateChain) {
        tags.push(item.timeLabel || '此前');
    }
    // Explicitly prevent historical frames from being inherited as current location/presence/injury/outfit/mood,
    // except when the item itself explicitly represents current valid state or state-evolution summary.
    if (!item.isStateChain && item.temporalStatus !== '当前有效' && (item.isVerbatim || item.temporalStatus.includes('此前状态') || item.temporalStatus.includes('回忆'))) {
        tags.push('不覆盖当前场景');
    }
    if (item.compactNote) {
        tags.push(item.compactNote);
    }
    return `- 来源：${item.sourceTitle}（${tags.join('，')}）\n`;
}

export function formatStructuredHit(item, options = {}) {
    const header = formatStructuredHitHeader(item);
    const escOpts = { customMarkers: options?.customTemplateMarkers || options?.customMarkers || [] };
    const body = item.isVerbatim
        ? `${HISTORY_EXCERPT_OPEN}\n${escapeHistoryExcerpt(item.rawText, escOpts)}\n${HISTORY_EXCERPT_CLOSE}`
        : escapeHistoryExcerpt(item.rawText, escOpts);
    return header + body;
}

const TRAILING_BROKEN_NEGATION_RE = /(?:绝不|不会|并不|并非|绝非|没有|并未|并没|未曾|切勿|不要|不能|不可|绝无|尚未|还没|不再|不是|从未|决不|绝|未|不|没)$/;

function trimSafeBoundary(rawSlice, fullText) {
    let clipped = String(rawSlice || '').trimEnd();
    // Avoid splitting an escape entity (`&lt;`, `&#x3010;`, `&#x2d;`, `&amp;`) in the middle.
    clipped = clipped.replace(/&(?:amp;|lt|#x[0-9a-fA-F]+)?[a-zA-Z0-9#]*$/, '').trimEnd();
    // Prefer snapping back to a clean sentence or clause boundary when available in the latter half.
    if (clipped.length < String(fullText || '').length) {
        const minKeep = Math.max(12, Math.floor(clipped.length * 0.55));
        let bestEnd = -1;
        for (let i = clipped.length - 1; i >= minKeep; i -= 1) {
            if (/[。！？!?\n；;]/.test(clipped[i])) { bestEnd = i + 1; break; }
        }
        if (bestEnd < 0) {
            for (let i = clipped.length - 1; i >= minKeep; i -= 1) {
                if (/[，,、]/.test(clipped[i])) { bestEnd = i; break; }
            }
        }
        if (bestEnd >= minKeep) {
            clipped = clipped.slice(0, bestEnd).trimEnd();
        } else if (TRAILING_BROKEN_NEGATION_RE.test(clipped)) {
            // Never end on a dangling negation word ("绝不…", "不会…") that flips or breaks polarity!
            clipped = clipped.replace(TRAILING_BROKEN_NEGATION_RE, '').replace(/[，,、；;：:\s]+$/, '').trimEnd();
        }
    }
    return clipped;
}

/**
 * Atomically clips a rendered structured entry if a strict outer cap is ever applied:
 * - NEVER strips the leading `- 来源：...` temporal/source qualifier line.
 * - NEVER leaves an unclosed `<history_excerpt>` without `</history_excerpt>`.
 * - Snaps to sentence/clause boundaries and avoids severing negation phrases.
 * - Returns `''` if the entry cannot preserve both qualifier and minimal meaningful content.
 */
export function clipStructuredEntryAtomically(renderedEntry = '', maxChars = Infinity) {
    const text = String(renderedEntry || '');
    if (!text) return '';
    if (!Number.isFinite(maxChars) || text.length <= maxChars) return text;
    const nl = text.indexOf('\n');
    if (nl < 0) return '';
    const header = text.slice(0, nl + 1);
    const body = text.slice(nl + 1);
    const isExcerpt = body.startsWith(`${HISTORY_EXCERPT_OPEN}\n`) && body.endsWith(`\n${HISTORY_EXCERPT_CLOSE}`);
    if (isExcerpt) {
        const inner = body.slice(HISTORY_EXCERPT_OPEN.length + 1, body.length - HISTORY_EXCERPT_CLOSE.length - 1);
        const overhead = header.length + HISTORY_EXCERPT_OPEN.length + 1 + 1 + HISTORY_EXCERPT_CLOSE.length + 1; // +1 for '…'
        const avail = maxChars - overhead;
        if (avail < 16) return '';
        const clipped = trimSafeBoundary(inner.slice(0, avail), inner);
        if (clipped.length < 12) return '';
        return `${header}${HISTORY_EXCERPT_OPEN}\n${clipped}…\n${HISTORY_EXCERPT_CLOSE}`;
    }
    const avail = maxChars - header.length - 1;
    if (avail < 16) return '';
    const clipped = trimSafeBoundary(body.slice(0, avail), body);
    if (clipped.length < 12) return '';
    return `${header}${clipped}…`;
}

/**
 * Legacy Phase 4 header/renderer retained ONLY for A/B comparison & safe rollback (`expressionMode: 'legacy'`).
 */
export function legacyRecallHitHeader(hit) {
    const tier = hit.isDerivedStateChain
        ? '状态链摘要'
        : (hit.isSceneReadback && Array.isArray(hit.sourceFloors) && hit.sourceFloors.length > 1
            ? (hit.sceneComplete ? '场景回读·完整' : '场景回读·局部')
            : (hit.recallTier === 'full' ? '全文' : hit.recallTier === 'event' ? '整段' : '摘要'));
    const temporalLabel = hit?.temporalTag && !hit.isDerivedStateChain ? `，${hit.temporalTag}` : '';
    return `- 来源：${hit.title}（${tier}${temporalLabel}，重排 ${hit.rerankScore ?? hit.score ?? 0}，相似度 ${hit.similarity ?? 0}）\n`;
}

export function legacyRecallHitTemporalPrefix(hit) {
    const note = String(hit?.temporalNote || '').trim();
    return note ? `> [状态说明] ${note}\n` : '';
}

export function renderSingleRecallHit(hit, options = {}) {
    if (!hit) return '';
    const mode = resolveExpressionMode(options);
    if (mode === EXPRESSION_MODES.LEGACY) {
        return legacyRecallHitHeader(hit) + legacyRecallHitTemporalPrefix(hit) + String(hit.text || '');
    }
    const item = buildStructuredMemoryItems([hit], options)[0];
    return item ? formatStructuredHit(item, options) : '';
}

export function partitionStructuredMemoryItems(items = []) {
    const eventItems = [];
    const linkItems = [];
    const verbatimItems = [];
    const openMatterItems = [];
    for (const item of items) {
        if (!item) continue;
        if (item.isVerbatim) {
            verbatimItems.push(item);
        } else if (item.category === MEMORY_ITEM_CATEGORIES.OPEN_MATTER) {
            openMatterItems.push(item);
        } else if (item.isStateChain || item.hit?.causalExpansion === true || item.hit?.graphRelation === true) {
            linkItems.push(item);
        } else {
            eventItems.push(item);
        }
    }
    return { eventItems, linkItems, verbatimItems, openMatterItems };
}

/**
 * Composes the modular XML + Markdown long-memory body (`{{memory}}`):
 * - `<当前场景>`: only when explicit story clock/scene text is present
 * - `<相关经历>`: only when summaries, recalled events (`### 此前发生的事件`), or causal/evolution links (`### 经历之间的联系`) exist
 * - `<历史原文>`: only when verbatim `<history_excerpt>` records exist
 * - `<未决事项>`: only when recalled open-matter items exist
 * Empty modules and sub-headings are strictly omitted; nothing is ever inferred to pad a section.
 */
export function composeStructuredLongMemory({
    summarySection = '',
    storySection = '',
    timeText = '',
    hits = null,
    rawVectorText = '',
    options = {},
} = {}) {
    const mode = resolveExpressionMode(options);
    const sumStr = String(summarySection || '').trim();
    const storyStr = String(storySection || '').trim();
    const timeStr = String(timeText || '').trim();
    const verbatimNotice = String(options?.verbatimNotice || '').trim();
    const premiseCorrectionNotice = String(options?.premiseCorrectionNotice || '').trim();
    if (mode === EXPRESSION_MODES.LEGACY) {
        const vecStr = Array.isArray(hits) && hits.length
            ? renderStructuredRecallPlan(hits, { ...options, expressionMode: EXPRESSION_MODES.LEGACY })
            : String(rawVectorText || '').trim();
        return [sumStr, storyStr, timeStr, verbatimNotice, premiseCorrectionNotice, vecStr].filter(Boolean).join('\n\n').trim();
    }

    const sections = [];
    if (timeStr) {
        sections.push(`${XML_CURRENT_SCENE_OPEN}\n${timeStr}\n${XML_CURRENT_SCENE_CLOSE}`);
    }

    const directEvents = [sumStr, storyStr].filter(Boolean);
    if (Array.isArray(hits) && hits.length) {
        const items = buildStructuredMemoryItems(hits, options);
        const { eventItems, linkItems, verbatimItems, openMatterItems } = partitionStructuredMemoryItems(items);
        const hasMultiFloorItem = items.some(it => Array.isArray(it?.sourceFloors) && it.sourceFloors.length >= 2);
        const ambiguityNote = options?.ambiguityStatus === 'ambiguous_multiple' && (items.length >= 2 || (items.length >= 1 && hasMultiFloorItem))
            ? AMBIGUITY_GUARD_LINE.trim()
            : '';
        let ambiguityPlaced = false;
        let premisePlaced = false;
        let verbatimPlaced = false;
        const takeAmbiguity = () => {
            if (!ambiguityNote || ambiguityPlaced) return '';
            ambiguityPlaced = true;
            return ambiguityNote;
        };

        const allEventBodies = [...directEvents, ...eventItems.map(it => formatStructuredHit(it, options))];
        const allLinkBodies = linkItems.map(it => formatStructuredHit(it, options));
        if (allEventBodies.length || allLinkBodies.length) {
            const relParts = [];
            if (premiseCorrectionNotice && !verbatimItems.length) {
                relParts.push(premiseCorrectionNotice);
                premisePlaced = true;
            }
            if (eventItems.length + linkItems.length >= 2 && verbatimItems.length < 2) {
                const amb = takeAmbiguity();
                if (amb) relParts.push(amb);
            }
            if (allEventBodies.length) {
                relParts.push(`### 此前发生的事件\n${allEventBodies.join('\n\n')}`);
            }
            if (allLinkBodies.length) {
                relParts.push(`### 经历之间的联系\n${allLinkBodies.join('\n\n')}`);
            }
            sections.push(`${XML_RELATED_EXP_OPEN}\n${relParts.join('\n\n')}\n${XML_RELATED_EXP_CLOSE}`);
        }
        if (verbatimItems.length) {
            const rawParts = [HISTORY_RAW_INTRO];
            if (verbatimNotice) {
                rawParts.push(verbatimNotice);
                verbatimPlaced = true;
            }
            if (premiseCorrectionNotice && !premisePlaced) {
                rawParts.push(premiseCorrectionNotice);
                premisePlaced = true;
            }
            const amb = takeAmbiguity();
            if (amb) rawParts.push(amb);
            rawParts.push(...verbatimItems.map(it => formatStructuredHit(it, options)));
            sections.push(`${XML_HISTORY_RAW_OPEN}\n${rawParts.join('\n\n')}\n${XML_HISTORY_RAW_CLOSE}`);
        } else if (verbatimNotice) {
            sections.push(`${XML_HISTORY_RAW_OPEN}\n${verbatimNotice}\n${XML_HISTORY_RAW_CLOSE}`);
            verbatimPlaced = true;
        }
        if (openMatterItems.length) {
            const openParts = [];
            if (premiseCorrectionNotice && !premisePlaced) {
                openParts.push(premiseCorrectionNotice);
                premisePlaced = true;
            }
            const amb = takeAmbiguity();
            if (amb) openParts.push(amb);
            openParts.push(...openMatterItems.map(it => formatStructuredHit(it, options)));
            sections.push(`${XML_OPEN_MATTERS_OPEN}\n${openParts.join('\n\n')}\n${XML_OPEN_MATTERS_CLOSE}`);
        }
        if (verbatimNotice && !verbatimPlaced) {
            sections.push(`${XML_HISTORY_RAW_OPEN}\n${verbatimNotice}\n${XML_HISTORY_RAW_CLOSE}`);
        }
        if (premiseCorrectionNotice && !premisePlaced) {
            sections.push(`${XML_RELATED_EXP_OPEN}\n${premiseCorrectionNotice}\n${XML_RELATED_EXP_CLOSE}`);
        }
        return sections.join('\n\n').trim();
    }

    const rawVec = String(rawVectorText || '').trim();
    if (rawVec) {
        const hasXmlBlock = /^<(?:相关经历|历史原文|未决事项|当前场景|持续事实)>/.test(rawVec);
        if (hasXmlBlock) {
            if (directEvents.length && rawVec.startsWith(`${XML_RELATED_EXP_OPEN}\n`)) {
                const closeIdx = rawVec.indexOf(`\n${XML_RELATED_EXP_CLOSE}`);
                if (closeIdx > 0) {
                    const existingInner = rawVec.slice(XML_RELATED_EXP_OPEN.length + 1, closeIdx);
                    const rest = rawVec.slice(closeIdx + XML_RELATED_EXP_CLOSE.length + 1).trim();
                    const mergedInner = existingInner.startsWith('### 此前发生的事件\n')
                        ? `### 此前发生的事件\n${directEvents.join('\n\n')}\n\n${existingInner.slice('### 此前发生的事件\n'.length)}`
                        : `### 此前发生的事件\n${directEvents.join('\n\n')}\n\n${existingInner}`;
                    sections.push(`${XML_RELATED_EXP_OPEN}\n${mergedInner}\n${XML_RELATED_EXP_CLOSE}`);
                    if (rest) sections.push(rest);
                    return sections.join('\n\n').trim();
                }
            }
            if (directEvents.length) {
                sections.push(`${XML_RELATED_EXP_OPEN}\n### 此前发生的事件\n${directEvents.join('\n\n')}\n${XML_RELATED_EXP_CLOSE}`);
            }
            sections.push(rawVec);
            return sections.join('\n\n').trim();
        }
        const strippedVec = rawVec.replace(/^## 向量召回记忆\n?/, '').trim();
        if (strippedVec.includes(HISTORY_EXCERPT_OPEN)) {
            if (directEvents.length) {
                sections.push(`${XML_RELATED_EXP_OPEN}\n### 此前发生的事件\n${directEvents.join('\n\n')}\n${XML_RELATED_EXP_CLOSE}`);
            }
            if (strippedVec) {
                sections.push(`${XML_HISTORY_RAW_OPEN}\n${HISTORY_RAW_INTRO}\n\n${strippedVec}\n${XML_HISTORY_RAW_CLOSE}`);
            }
            return sections.join('\n\n').trim();
        }
        const allEvents = [...directEvents, ...(strippedVec ? [strippedVec] : [])];
        if (allEvents.length) {
            sections.push(`${XML_RELATED_EXP_OPEN}\n### 此前发生的事件\n${allEvents.join('\n\n')}\n${XML_RELATED_EXP_CLOSE}`);
        }
        return sections.join('\n\n').trim();
    }

    if (directEvents.length) {
        sections.push(`${XML_RELATED_EXP_OPEN}\n### 此前发生的事件\n${directEvents.join('\n\n')}\n${XML_RELATED_EXP_CLOSE}`);
    }
    if (verbatimNotice) {
        sections.push(`${XML_HISTORY_RAW_OPEN}\n${verbatimNotice}\n${XML_HISTORY_RAW_CLOSE}`);
    }
    if (premiseCorrectionNotice) {
        sections.push(`${XML_RELATED_EXP_OPEN}\n${premiseCorrectionNotice}\n${XML_RELATED_EXP_CLOSE}`);
    }
    return sections.join('\n\n').trim();
}

export function renderStructuredRecallPlan(hits = [], options = {}) {
    if (!Array.isArray(hits) || !hits.length) return '';
    const mode = resolveExpressionMode(options);
    if (mode === EXPRESSION_MODES.LEGACY) {
        return VECTOR_SECTION_HEADING + hits.map(hit => renderSingleRecallHit(hit, { ...options, expressionMode: EXPRESSION_MODES.LEGACY })).join('\n\n');
    }
    return composeStructuredLongMemory({ hits, options });
}

/**
 * Composes an optional multi-section structured memory bundle using modular XML tags,
 * strictly omitting empty sections and never inferring facts to fill missing categories.
 */
export function formatStructuredMemoryBundle({
    currentScene = '',
    ongoingFacts = '',
    pastExperiences = [],
    experienceLinks = [],
    verbatimExcerpts = [],
    openMatters = [],
} = {}) {
    const sections = [];
    const sceneClean = String(currentScene || '').trim();
    if (sceneClean) sections.push(`${XML_CURRENT_SCENE_OPEN}\n${sceneClean}\n${XML_CURRENT_SCENE_CLOSE}`);
    const factsClean = String(ongoingFacts || '').trim();
    if (factsClean) sections.push(`${XML_ONGOING_FACTS_OPEN}\n${factsClean}\n${XML_ONGOING_FACTS_CLOSE}`);

    const expParts = [];
    const cleanExp = Array.isArray(pastExperiences) ? pastExperiences.map(x => String(x || '').trim()).filter(Boolean) : [];
    const cleanLinks = Array.isArray(experienceLinks) ? experienceLinks.map(x => String(x || '').trim()).filter(Boolean) : [];
    if (cleanExp.length) expParts.push(`### 此前发生的事件\n${cleanExp.join('\n\n')}`);
    if (cleanLinks.length) expParts.push(`### 经历之间的联系\n${cleanLinks.join('\n\n')}`);
    if (expParts.length) sections.push(`${XML_RELATED_EXP_OPEN}\n${expParts.join('\n\n')}\n${XML_RELATED_EXP_CLOSE}`);

    if (Array.isArray(verbatimExcerpts) && verbatimExcerpts.length) {
        const formatted = verbatimExcerpts
            .filter(Boolean)
            .map(item => (typeof item === 'string'
                ? `${HISTORY_EXCERPT_OPEN}\n${escapeHistoryExcerpt(item)}\n${HISTORY_EXCERPT_CLOSE}`
                : formatStructuredHit({
                    ...classifyHitExpressionMeta({ ...item, recallTier: 'full' }),
                    isVerbatim: true,
                    rawText: String(item.text || '').trim(),
                })));
        if (formatted.length) {
            sections.push(`${XML_HISTORY_RAW_OPEN}\n${HISTORY_RAW_INTRO}\n\n${formatted.join('\n\n')}\n${XML_HISTORY_RAW_CLOSE}`);
        }
    }
    const cleanOpen = Array.isArray(openMatters) ? openMatters.map(x => String(x || '').trim()).filter(Boolean) : [];
    if (cleanOpen.length) sections.push(`${XML_OPEN_MATTERS_OPEN}\n${cleanOpen.join('\n')}\n${XML_OPEN_MATTERS_CLOSE}`);
    return sections.join('\n\n');
}
